import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const supabase = createClient(supabaseUrl, supabaseServiceKey)

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function getBearerToken(req: Request) {
  const header = req.headers.get('Authorization') || ''
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match?.[1]?.trim() || null
}

function isOwnedImagePath(path: unknown, userId: string): path is string {
  if (typeof path !== 'string' || path.length > 512) return false
  const escapedUserId = userId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escapedUserId}/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\\.(?:jpe?g|png|webp)$`, 'i').test(path)
}

function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
      bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a &&
      bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  const accessToken = getBearerToken(req)
  if (!accessToken) return jsonResponse({ error: 'Authentication required' }, 401)

  const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken)
  if (authError || !user) return jsonResponse({ error: 'Invalid or expired access token' }, 401)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON' }, 400)
  }

  const { image_path, animal_id, animal_type } = body
  if (!isOwnedImagePath(image_path, user.id)) {
    return jsonResponse({ error: 'image_path must reference an image uploaded to your own folder' }, 400)
  }
  if (typeof animal_id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(animal_id)) {
    return jsonResponse({ error: 'animal_id is invalid' }, 400)
  }
  if (animal_type !== 'cattle' && animal_type !== 'buffalo') {
    return jsonResponse({ error: 'animal_type must be cattle or buffalo' }, 400)
  }

  try {
    const startTime = Date.now()

    // Only read objects from this user's folder in the private animal-images bucket.
    // Arbitrary URLs are deliberately not accepted (prevents SSRF and public URL bypasses).
    const { data: imageBlob, error: downloadError } = await supabase.storage
      .from('animal-images')
      .download(image_path)

    if (downloadError || !imageBlob) {
      console.warn('Image download failed for authenticated user', user.id)
      return jsonResponse({ error: 'Image not found or access denied' }, 404)
    }
    if (imageBlob.size === 0 || imageBlob.size > MAX_IMAGE_BYTES) {
      return jsonResponse({ error: 'Image must be between 1 byte and 10 MB' }, 413)
    }

    const bytes = new Uint8Array(await imageBlob.arrayBuffer())
    const detectedMime = detectImageMime(bytes)
    if (!detectedMime || !ALLOWED_MIME_TYPES.has(detectedMime)) {
      return jsonResponse({ error: 'Only valid JPEG, PNG and WebP images are supported' }, 415)
    }
    if (imageBlob.type && imageBlob.type !== detectedMime) {
      return jsonResponse({ error: 'Image content does not match its declared file type' }, 415)
    }

    // TODO(issue #2): replace this temporary response with real model inference.
    // These values are intentionally retained here so this security-only change does
    // not silently change the existing product behavior.
    const predictions = animal_type === 'cattle'
      ? [
          { breed: 'gir', confidence: 0.85 },
          { breed: 'sahiwal', confidence: 0.12 },
          { breed: 'jersey_cross', confidence: 0.03 },
        ]
      : [
          { breed: 'murrah', confidence: 0.78 },
          { breed: 'nili_ravi', confidence: 0.15 },
          { breed: 'surti', confidence: 0.07 },
        ]

    const topPrediction = predictions[0]
    const processingTime = Date.now() - startTime

    const { data: animalRecord, error: recordError } = await supabase
      .from('animal_records')
      .upsert({
        user_id: user.id,
        animal_id,
        animal_type,
        predicted_breed: topPrediction.breed,
        confidence_score: topPrediction.confidence,
        // Store the private Storage object path, never a public URL.
        image_url: image_path,
        verification_status: 'pending',
      }, { onConflict: 'animal_id,user_id' })
      .select()
      .single()

    if (recordError || !animalRecord) {
      console.error('Failed to save animal record', recordError?.code || 'unknown')
      return jsonResponse({ error: 'Failed to save animal record' }, 500)
    }

    const { error: logError } = await supabase
      .from('breed_predictions')
      .insert({
        animal_record_id: animalRecord.id,
        image_url: image_path,
        predicted_breeds: predictions,
        model_version: 'mock-v1',
        processing_time_ms: processingTime,
      })

    if (logError) {
      console.error('Failed to save prediction history', logError.code)
      return jsonResponse({ error: 'Failed to save prediction history' }, 500)
    }

    return jsonResponse({
      success: true,
      animal_record_id: animalRecord.id,
      predictions,
      top_prediction: topPrediction,
      processing_time_ms: processingTime,
    })
  } catch (error) {
    console.error('Unexpected classification error', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: 'Unable to process this image right now' }, 500)
  }
})
