import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'
import { detectImageMime, isOwnedImagePath, MAX_IMAGE_BYTES } from '../_shared/imageValidation.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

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
  const match = (req.headers.get('Authorization') || '').match(/^Bearer\s+(.+)$/i)
  return match?.[1]?.trim() || null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  const accessToken = getBearerToken(req)
  if (!accessToken) return jsonResponse({ error: 'Authentication required' }, 401)

  const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken)
  if (authError || !user) return jsonResponse({ error: 'Invalid or expired access token' }, 401)

  let bodyValue: unknown
  try {
    bodyValue = await req.json()
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON' }, 400)
  }
  if (!bodyValue || typeof bodyValue !== 'object' || Array.isArray(bodyValue)) {
    return jsonResponse({ error: 'Request body must be a JSON object' }, 400)
  }

  const { image_path, animal_id, animal_type } = bodyValue as Record<string, unknown>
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
    // Only read objects from this user's folder in the private bucket. Arbitrary URLs
    // are not accepted, preventing server-side request forgery and public URL bypasses.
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
    // This security change deliberately does not alter the current mock predictions.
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
      // The record has already been saved; do not report total failure and trigger
      // client-side image deletion. Prediction history can be repaired separately.
      console.error('Failed to save prediction history', logError.code)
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
