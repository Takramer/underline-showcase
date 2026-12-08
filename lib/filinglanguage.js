// EDGAR full-text search (efts.sec.gov) — free, un-keyed, covers 2001→present.
//
// The MD&A already goes to Claude, so re-reading this quarter's words adds
// nothing. What the filing text alone cannot tell you is whether a risk is NEW.
// "Supply chain disruption" in a 10-Q is boilerplate if it has been there for
// four years and a signal if it appeared this quarter. That comparison is one
// extra query per theme.
import { secJson } from './edgar.js';

// Generic enough to apply to any filer; each is a phrase that means something
// specific when it shows up for the first time.
const THEMES = [
  'material weakness',
  'going concern',
  'goodwill impairment',
  'supply chain disruption',
  'export control',
  'cybersecurity incident',
  'tariff',
  'restructuring plan',
];

const RECENT_MONTHS = 12;
import { isoDay as iso } from './quarters.js';

async function count(cik, phrase, from, to) {
  const p = new URLSearchParams({ q: `"${phrase}"`, ciks: cik });
  if (from) { p.set('dateRange', 'custom'); p.set('startdt', from); p.set('enddt', to); }
  const j = await secJson(`https://efts.sec.gov/LATEST/search-index?${p}`, { ms: 7000 });
  return j && { total: j.hits?.total?.value ?? 0, latest: j.hits?.hits?.[0]?._source?.file_date ?? null };
}

/**
 * Which risk phrases appear in this filer's history, and which are new.
 * @param cik zero-padded CIK string
 * @param asOf 'YYYY-MM-DD' — the reported period end
 */
export async function getFilingLanguage(cik, asOf) {
  const end = new Date(asOf);
  if (isNaN(end)) return null;
  const recentStart = new Date(end);
  recentStart.setMonth(recentStart.getMonth() - RECENT_MONTHS);

  // Two batches rather than 16 parallel requests — SEC asks for <10/sec and
  // there is no reason to spend the goodwill.
  const run = (fn) => Promise.all(THEMES.map(fn));
  const allTime = await run((t) => count(cik, t));
  const recent = await run((t) => count(cik, t, iso(recentStart), iso(end)));

  const themes = [];
  for (let i = 0; i < THEMES.length; i++) {
    const all = allTime[i];
    const rec = recent[i];
    if (!all || all.total === 0) continue;
    const recentTotal = rec?.total ?? 0;
    themes.push({
      phrase: THEMES[i],
      allTime: all.total,
      recent: recentTotal,
      // Present now, absent from everything filed before the window.
      emerging: recentTotal > 0 && all.total === recentTotal,
      // Long-standing language that has gone quiet.
      dormant: recentTotal === 0,
      latest: all.latest,
    });
  }
  if (!themes.length) return null;

  themes.sort((a, b) => (b.emerging - a.emerging) || (b.recent - a.recent) || (b.allTime - a.allTime));
  return { window: `${iso(recentStart)} – ${asOf}`, themes };
}

/** One line per theme for the Claude context block. */
export function languageContext(lang) {
  if (!lang?.themes?.length) return null;
  const parts = lang.themes.slice(0, 6).map((t) =>
    t.emerging ? `"${t.phrase}" is NEW — ${t.recent} filing(s) in the last year and none before`
      : t.dormant ? `"${t.phrase}" appeared ${t.allTime}x historically but not in the last year`
      : `"${t.phrase}": ${t.recent} of ${t.allTime} filings in the last year`);
  return `SEC full-text history of risk language in this company's own filings:\n${parts.join('\n')}`;
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  const l = await getFilingLanguage('0001045810', '2026-04-30');
  ok(l, 'no filing language for NVDA');
  ok(l.themes.length > 0, 'no themes matched');
  for (const t of l.themes) {
    ok(t.allTime >= t.recent, `${t.phrase}: recent (${t.recent}) exceeds all-time (${t.allTime})`);
    ok(!(t.emerging && t.dormant), `${t.phrase} cannot be both emerging and dormant`);
  }
  console.log(JSON.stringify(l, null, 1));
  console.log('---\n' + languageContext(l));

  ok((await getFilingLanguage('0001045810', 'nope')) === null, 'bad date should be null');
  console.log('filinglanguage.js OK');
}

if (process.argv[1]?.endsWith('filinglanguage.js')) demo();
