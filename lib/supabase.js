// Shared server-side Supabase client (service-role key — bypasses RLS).
//
// Lives in /lib so Vercel never routes it as an endpoint. NEVER import this from
// client code: the service-role key must stay server-side only. Returns false if
// the env vars are absent so callers can degrade gracefully.

import { createClient } from '@supabase/supabase-js';
import { cleanKey } from './envkey.js';

let _client; // undefined = uninitialized, false = unconfigured, object = client

export function getServiceClient() {
  if (_client !== undefined) return _client;

  // cleanKey: a key pasted with a stray line break is illegal in a header and
  // fails every call with an error that names nothing. See lib/envkey.js.
  const url = cleanKey('SUPABASE_URL');
  const key = cleanKey('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) {
    console.warn('[supabase] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set.');
    return (_client = false);
  }
  return (_client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
}
