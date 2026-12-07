import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const supabase = createClient(supabaseUrl, supabaseServiceKey)
const VALID_STATUSES = new Set(['pending', 'verified', 'rejected'])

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

function normalizeBreed(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 80) return undefined
  const normalized = value.trim().toLowerCase().replace(/\s+/g, '_')
  return /^[a-z][a-z0-9_]*$/.test(normalized) ? normalized : undefined
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
  const body = bodyValue as Record<string, unknown>

  const { record_id, manual_breed, final_breed, verification_status, notes, location_data, owner_details } = body
  if (typeof record_id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record_id)) {
    return jsonResponse({ error: 'record_id must be a valid UUID' }, 400)
  }

  const canVerify = ['admin', 'verifier'].includes(String(user.app_metadata?.role || '').toLowerCase())
  if (verification_status !== undefined && !canVerify) {
    return jsonResponse({ error: 'Only an authorized verifier can change verification status' }, 403)
  }
  if (verification_status !== undefined && !VALID_STATUSES.has(String(verification_status))) {
    return jsonResponse({ error: 'Invalid verification status' }, 400)
  }
  if (notes !== undefined && notes !== null &&
      (typeof notes !== 'string' || notes.length > 2000)) {
    return jsonResponse({ error: 'notes must be text with a maximum of 2000 characters' }, 400)
  }
  if (location_data !== undefined && location_data !== null && !isPlainObject(location_data)) {
    return jsonResponse({ error: 'location_data must be an object or null' }, 400)
  }
  if (owner_details !== undefined && owner_details !== null && !isPlainObject(owner_details)) {
    return jsonResponse({ error: 'owner_details must be an object or null' }, 400)
  }

  try {
    const { data: existingRecord, error: lookupError } = await supabase
      .from('animal_records')
      .select('id, animal_type')
      .eq('id', record_id)
      .eq('user_id', user.id)
      .maybeSingle()

    if (lookupError || !existingRecord) {
      return jsonResponse({ error: 'Record not found or access denied' }, 404)
    }

    const updateData: Record<string, unknown> = {}
    for (const [field, value] of [['manual_breed', manual_breed], ['final_breed', final_breed]] as const) {
      if (value === undefined) continue
      const normalized = normalizeBreed(value)
      if (normalized === undefined) return jsonResponse({ error: `${field} is invalid` }, 400)
      if (normalized !== null) {
        const { data: breed, error: breedError } = await supabase
          .from('breeds')
          .select('breed_code')
          .eq('breed_code', normalized)
          .eq('animal_type', existingRecord.animal_type)
          .maybeSingle()
        if (breedError || !breed) return jsonResponse({ error: `${field} is not a supported breed for this animal type` }, 400)
      }
      updateData[field] = normalized
    }

    if (verification_status !== undefined) {
      updateData.verification_status = verification_status
      updateData.verified_by = verification_status === 'pending' ? null : user.id
    }
    if (notes !== undefined) updateData.notes = notes
    if (location_data !== undefined) updateData.location_data = location_data
    if (owner_details !== undefined) updateData.owner_details = owner_details

    if (Object.keys(updateData).length === 0) {
      return jsonResponse({ error: 'No valid fields provided for update' }, 400)
    }

    const { data: updatedRecord, error } = await supabase
      .from('animal_records')
      .update(updateData)
      .eq('id', record_id)
      .eq('user_id', user.id)
      .select()
      .single()

    if (error || !updatedRecord) {
      console.error('Failed to update animal record', error?.code || 'unknown')
      return jsonResponse({ error: 'Failed to update animal record' }, 500)
    }

    return jsonResponse({ success: true, record: updatedRecord })
  } catch (error) {
    console.error('Unexpected record update error', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: 'Unable to update this record right now' }, 500)
  }
})
