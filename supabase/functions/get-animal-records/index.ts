import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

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

function parseOwnedImagePath(value: unknown, userId: string): string | null {
  if (typeof value !== 'string' || value.length === 0) return null

  // New records store the Storage object path directly.
  if (value.startsWith(`${userId}/`)) return isSafeOwnedPath(value, userId) ? value : null

  // Older records stored getPublicUrl() output. Convert only URLs from this project
  // and this bucket, and only when the object belongs to the authenticated user.
  try {
    const parsed = new URL(value)
    const projectHost = new URL(supabaseUrl).host
    const prefix = '/storage/v1/object/public/animal-images/'
    if (parsed.host !== projectHost || !parsed.pathname.startsWith(prefix)) return null
    const objectPath = decodeURIComponent(parsed.pathname.slice(prefix.length))
    return isSafeOwnedPath(objectPath, userId) ? objectPath : null
  } catch {
    return null
  }
}

function isSafeOwnedPath(path: string, userId: string) {
  const parts = path.split('/')
  return parts.length === 2 &&
    parts[0] === userId &&
    parts[1].length > 0 &&
    !parts[1].includes('..') &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:jpe?g|png|webp)$/i.test(parts[1])
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'GET' && req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  const accessToken = getBearerToken(req)
  if (!accessToken) return jsonResponse({ error: 'Authentication required' }, 401)

  const { data: { user }, error: authError } = await supabase.auth.getUser(accessToken)
  if (authError || !user) return jsonResponse({ error: 'Invalid or expired access token' }, 401)

  let body: Record<string, unknown> = {}
  if (req.method === 'POST') {
    let bodyValue: unknown
    try {
      bodyValue = await req.json()
    } catch {
      return jsonResponse({ error: 'Request body must be valid JSON' }, 400)
    }
    if (!bodyValue || typeof bodyValue !== 'object' || Array.isArray(bodyValue)) {
      return jsonResponse({ error: 'Request body must be a JSON object' }, 400)
    }
    body = bodyValue as Record<string, unknown>
  }

  const url = new URL(req.url)
  const getParam = (key: string) => body[key] ?? url.searchParams.get(key)
  const status = getParam('status')
  const animalType = getParam('animal_type')
  const rawLimit = getParam('limit')
  const rawOffset = getParam('offset')
  const limit = rawLimit === null || rawLimit === undefined ? 50 : Number(rawLimit)
  const offset = rawOffset === null || rawOffset === undefined ? 0 : Number(rawOffset)

  if (status !== null && status !== undefined && !['pending', 'verified', 'rejected'].includes(String(status))) {
    return jsonResponse({ error: 'Invalid status filter' }, 400)
  }
  if (animalType !== null && animalType !== undefined && !['cattle', 'buffalo'].includes(String(animalType))) {
    return jsonResponse({ error: 'Invalid animal_type filter' }, 400)
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 100000) {
    return jsonResponse({ error: 'limit must be 1-100 and offset must be a non-negative integer' }, 400)
  }

  try {
    let query = supabase
      .from('animal_records')
      .select(`
        *,
        breed_predictions (
          predicted_breeds,
          model_version,
          processing_time_ms,
          created_at
        )
      `, { count: 'exact' })
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (status) query = query.eq('verification_status', String(status))
    if (animalType) query = query.eq('animal_type', String(animalType))

    const { data: records, error, count } = await query
    if (error) {
      console.error('Failed to fetch records', error.code)
      return jsonResponse({ error: 'Failed to fetch animal records' }, 500)
    }

    const recordsWithSignedImages = await Promise.all((records || []).map(async (record) => {
      const objectPath = parseOwnedImagePath(record.image_url, user.id)
      if (!objectPath) return { ...record, image_url: null }

      const { data: signed, error: signingError } = await supabase.storage
        .from('animal-images')
        .createSignedUrl(objectPath, 60 * 60)

      if (signingError || !signed?.signedUrl) {
        console.warn('Unable to sign an owned animal image', record.id)
        return { ...record, image_url: null }
      }
      return { ...record, image_url: signed.signedUrl }
    }))

    const total = count || 0
    return jsonResponse({
      success: true,
      records: recordsWithSignedImages,
      pagination: {
        total,
        limit,
        offset,
        has_more: total > offset + limit,
      },
    })
  } catch (error) {
    console.error('Unexpected records error', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: 'Unable to fetch animal records right now' }, 500)
  }
})
