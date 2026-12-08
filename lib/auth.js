// Server-side auth: verify a Supabase access token (JWT) from the Authorization
// header and resolve the storage owner. A verified user always wins over the
// client-supplied anonymous id, so a logged-in user's data can't be accessed by
// passing someone else's id — the identity comes from the signed token, not the body.

import { createHash, timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { cleanKey } from './envkey.js';

let _anon; // undefined = uninit, false = unconfigured, object = client

function anonClient() {
  if (_anon !== undefined) return _anon;
  const url = cleanKey('SUPABASE_URL');
  const key = cleanKey('SUPABASE_ANON_KEY');
  if (!url || !key) return (_anon = false);
  return (_anon = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
}

// Returns the authenticated user id, or null if the request is unauthenticated
// or the token is invalid/expired. Never throws.
// Memoized per request: limiter, owner resolution and the handler all ask.
const _uids = new WeakMap();
export function getUserId(req) {
  if (req && typeof req === 'object') {
    if (!_uids.has(req)) _uids.set(req, verifyUserId(req));
    return _uids.get(req);
  }
  return verifyUserId(req);
}
async function verifyUserId(req) {
  try {
    const h = req.headers.authorization; // Node lowercases header names
    if (!h || !h.startsWith('Bearer ')) return null;
    const token = h.slice(7).trim();
    if (!token) return null;
    const client = anonClient();
    if (!client) return null;
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user) return null;
    return data.user.id;
  } catch {
    return null;
  }
}

// An anonymous client id is a bearer capability: whoever presents it reads that
// browser's reports and portfolio. So it has to be long enough not to be guessed.
// Every id the client mints is a UUID (36 chars) or a `c-<ts>-<rand>` fallback
// (~25), so a 16-char floor rejects short/hand-typed ids without orphaning the
// history of anyone already using the app.
// ":" is reserved for server-minted namespaced keys — an anonymous id containing
// it (e.g. a forged "user:<uid>") is rejected, so the authenticated namespace is
// unreachable without a valid token.
export function cleanClientId(v) {
  const s = String(v || '').trim();
  if (s.length < 16 || s.length > 64) return null;
  if (s.includes(':')) return null;
  return s;
}

// Anonymous client id arrives on a header or in a JSON body. Not the query
// string — that capability was landing in access logs and Referer.
export function presentedClientId(req) {
  const raw = req?.headers?.['x-client-id'];
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (header != null && String(header).trim() !== '') return header;
  if (req?.body?.clientId != null) return req.body.clientId;
  return null;
}

// Constant-time secret compare. An empty expected secret fails closed.
// Hashing first keeps timingSafeEqual's equal-length requirement from
// short-circuiting on the length of the secret.
export function secretMatches(presented, expected) {
  if (typeof expected !== 'string' || expected.length === 0) return false;
  if (typeof presented !== 'string' || presented.length === 0) return false;
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

// The row-owner key: a verified user ("user:<uid>") takes precedence; otherwise
// the anonymous client_id capability. Null if neither is usable (caller 400s).
// Takes the user id rather than the request so a handler verifies the token once.
export function ownerFor(userId, rawClientId) {
  return userId ? `user:${userId}` : cleanClientId(rawClientId);
}
