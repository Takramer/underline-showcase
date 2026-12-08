// Reads a secret from the environment the way a person pastes one.
//
// A key copied out of a dashboard often arrives with a trailing line break, a
// space, or wrapped in quotes. Each of those makes the value illegal inside an
// HTTP header, and the failure it causes names none of this: every database
// call dies with "TypeError: Invalid header value", the rate limiter fails
// open, the cache silently stops caching, and nothing says which setting is
// wrong. (10 Nov 2026: exactly that, on the first Cloudflare deploy.)
//
// So: trim what is harmless to trim, and when the value still cannot be a key,
// say so once, by name, describing the problem without printing the secret.

const warned = new Set();

/** The cleaned value, or null when it is missing or cannot be a key. */
export function cleanKey(name, env = process.env) {
  const raw = env[name];
  if (typeof raw !== 'string') return null;
  // Whitespace and one layer of quotes are paste artefacts, never part of a
  // key. That goes for whitespace in the MIDDLE too: no JWT or API key
  // contains a space, a tab, a line break or a zero-width character, so one
  // found inside is a wrapped line or a double-click that caught a gap, and
  // removing it restores the key. (The first live case was a 41-character
  // secret saved as 42.)
  const value = raw.trim().replace(/^(["'`])(.*)\1$/s, '$2').replace(/[\s\u200B-\u200D\uFEFF]+/g, '');
  if (!value) return null;
  // Printable ASCII with no spaces is everything a JWT or an API key can hold.
  const bad = value.match(/[^\x21-\x7E]/g);
  if (bad) {
    if (!warned.has(name)) {
      warned.add(name);
      const why = /[•●∙·*]{4,}/.test(value) || bad.some((c) => '•●∙·'.includes(c))
        ? 'it looks like the masked dots were copied instead of the revealed value'
        : 'it has characters a key cannot contain';
      console.error(`[env] ${name} is set but unusable: ${why} (${value.length} characters, ${bad.length} invalid). Paste the value again.`);
    }
    return null;
  }
  return value;
}

export function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  const env = (v) => ({ K: v });
  ok(cleanKey('K', env('abc.DEF-123_xyz')) === 'abc.DEF-123_xyz', 'a clean key passes through');
  ok(cleanKey('K', env('  eyJabc\n')) === 'eyJabc', 'a trailing line break is trimmed');
  ok(cleanKey('K', env('"eyJabc"')) === 'eyJabc' && cleanKey('K', env("'eyJabc'\n")) === 'eyJabc', 'wrapping quotes are removed');
  ok(cleanKey('K', env('')) === null && cleanKey('K', env('   ')) === null && cleanKey('K', {}) === null, 'missing is null');
  const quiet = console.error; const said = []; console.error = (m) => said.push(m);
  try {
    ok(cleanKey('MASKED', { MASKED: '••••••••••••' }) === null, 'masked dots are not a key');
    ok(cleanKey('SPLIT', { SPLIT: 'eyJabc\ndef' }) === 'eyJabcdef' && cleanKey('SPLIT', { SPLIT: 'sb_secret_ab cd\u200Bef' }) === 'sb_secret_abcdef', 'whitespace inside a key is a paste artefact and is removed');
    ok(cleanKey('ODD', { ODD: 'eyJabc\u00e9def' }) === null, 'a non-ASCII character is not a key');
    ok(cleanKey('MASKED', { MASKED: '••••••••••••' }) === null && said.length === 2, 'each bad setting is reported once, not per request');
    ok(/masked dots/.test(said[0]) && /cannot contain/.test(said[1]), `messages should name the cause: ${said.join(' | ')}`);
    ok(!said.join(' ').includes('eyJabc'), 'the message must never print the value');
  } finally { console.error = quiet; }
  console.log('envkey.js OK');
}

if (typeof process !== 'undefined' && process.argv?.[1]?.endsWith('/envkey.js')) demo();
