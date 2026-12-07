import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
}

// This endpoint exposes only the public breeds reference table. Use the anon key so
// the public-read RLS policy remains the security boundary instead of bypassing RLS.
const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')!
const supabase = createClient(supabaseUrl, supabaseAnonKey)

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)

  try {
    const url = new URL(req.url)
    const animalType = url.searchParams.get('animal_type')
    if (animalType && !['cattle', 'buffalo'].includes(animalType)) {
      return jsonResponse({ error: 'animal_type must be cattle or buffalo' }, 400)
    }

    let query = supabase.from('breeds').select('*').order('name')
    if (animalType) query = query.eq('animal_type', animalType)

    const { data: breeds, error } = await query
    if (error) {
      console.error('Failed to fetch public breed reference data', error.code)
      return jsonResponse({ error: 'Failed to fetch breeds' }, 500)
    }

    return jsonResponse({ success: true, breeds, total: breeds?.length || 0 })
  } catch (error) {
    console.error('Unexpected breeds lookup error', error instanceof Error ? error.name : 'unknown')
    return jsonResponse({ error: 'Unable to fetch breeds right now' }, 500)
  }
})
