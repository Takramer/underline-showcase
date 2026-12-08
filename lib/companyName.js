// SEC legal names arrive either already in title case ("Rubrik, Inc.") or in
// all caps ("VAIL RESORTS INC", "NORDIC AMERICAN TANKERS Ltd"). Only the
// all-caps form is rewritten, and short tokens stay put so "AAR" and "AT&T"
// are not lowercased.

const SUFFIX = {
  INC: 'Inc.',
  INCORPORATED: 'Inc.',
  CORP: 'Corp.',
  CORPORATION: 'Corporation',
  CO: 'Co.',
  LTD: 'Ltd.',
  PLC: 'plc',
  LP: 'LP',
  LLC: 'LLC',
};

export function prettyCompanyName(title) {
  if (!title) return null;
  let trimmed = String(title).replace(/\s+/g, ' ').trim().replace(/,\s*$/, '');
  // EDGAR appends a state of incorporation: "CORP /MA", "Corp. /DE/", "Inc. (DE)", "Inc./NV".
  trimmed = trimmed.replace(/\s*\/[A-Z]{2}\/?$/, '').replace(/\s+\([A-Z]{2}\)$/, '').trim();
  if (!trimmed) return null;
  // All caps but for a suffix ("NORDIC AMERICAN TANKERS Ltd") counts as all caps.
  const body = trimmed.split(' ').filter((w) => !SUFFIX[w.replace(/[.,]/g, '').toUpperCase()]).join(' ');
  if (body !== body.toUpperCase()) return trimmed;
  return trimmed.split(' ').map((word) => {
    const punct = /[.,]$/.test(word) ? word.slice(-1) : '';
    const bare = word.replace(/[.,]/g, '');
    const comma = punct === ',' ? ',' : '';
    if (SUFFIX[bare.toUpperCase()]) return SUFFIX[bare.toUpperCase()] + comma;
    if (bare.length <= 3 || /[^A-Za-z]/.test(bare)) return bare + punct;
    return bare.charAt(0) + bare.slice(1).toLowerCase() + punct;
  }).join(' ');
}

// Finnhub writes class shares as BRK.B; EDGAR writes BRK-B.
export function lookupCompanyName(map, ticker) {
  if (!map || !ticker) return null;
  const t = String(ticker).toUpperCase();
  const get = (k) => (map instanceof Map ? map.get(k) : map[k]) || null;
  return get(t) || get(t.replace(/\./g, '-')) || get(t.replace(/-/g, '.'));
}

// node lib/companyName.js
function demo() {
  const eq = (a, b) => { if (a !== b) throw new Error(`${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
  eq(prettyCompanyName('VAIL RESORTS INC'), 'Vail Resorts Inc.');
  eq(prettyCompanyName('NORDIC AMERICAN TANKERS Ltd'), 'Nordic American Tankers Ltd.');
  eq(prettyCompanyName('PVH Corp. /DE/'), 'PVH Corp.');
  eq(prettyCompanyName('Hormel Foods Corp. /DE/'), 'Hormel Foods Corp.');
  eq(prettyCompanyName('NIKE, Inc.'), 'Nike, Inc.');
  eq(prettyCompanyName('Rubrik, Inc.'), 'Rubrik, Inc.');
  eq(prettyCompanyName('AT&T INC.'), 'AT&T Inc.');
  eq(prettyCompanyName('BUILD-A-BEAR Workshop Inc.'), 'BUILD-A-BEAR Workshop Inc.');
  eq(prettyCompanyName('Inc. (DE)'), 'Inc.');
  console.log('companyName: ok');
}
if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) demo();
