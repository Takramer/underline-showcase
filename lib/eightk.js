// 8-K red flags for the quarter.
//
// The submissions payload findFiling() already fetched lists every 8-K with the
// items it reports, so spotting a rare, serious event costs nothing. Only Item
// 5.02 needs the filing's text: it covers a CFO walking out and a routine bonus
// plan alike, so it is read and sorted before anything is flagged.
import { secText, archiveUrl, stripHtml, submissions } from './edgar.js';
import { isoDay } from './quarters.js';

const ITEMS = {
  '1.03': { label: 'Bankruptcy or receivership', severity: 'red' },
  '1.05': { label: 'Material cybersecurity incident', severity: 'red' },
  '3.01': { label: 'Delisting notice or listing-rule failure', severity: 'red' },
  '4.01': { label: 'Auditor changed', severity: 'red' },
  '4.02': { label: 'Past financial statements can no longer be relied on', severity: 'red' },
  '2.04': { label: 'Event that accelerates a debt obligation', severity: 'amber' },
  '2.05': { label: 'Exit or restructuring costs', severity: 'amber' },
  '2.06': { label: 'Material impairment', severity: 'amber' },
};

const OFFICER = /chief\s+(executive|financial|accounting|operating|legal|technology|revenue|commercial)\s+officer|\bpresident\b|general\s+counsel|\b(ceo|cfo|coo)\b/i;
const LEAVING = /\b(resign\w*|retire\w*|step(ped|ping)?\s+down|depart\w*|terminat\w*|separat\w*|will\s+not\s+stand\s+for\s+re-?election|leave\s+the\s+company)\b/i;

/**
 * Pure: sort a 5.02 filing's text. Exported for the self-check.
 * Returns { kind: 'officer'|'director'|'routine', quote }.
 */
function classify502(text) {
  // The item's own title ("Departure of Directors or Certain Officers; …")
  // and the cover page's checkbox list name every 8-K item; neither is news.
  const sentences = text
    .replace(/Departure of Directors or Certain Officers;[^.]*?Compensatory Arrangements of Certain Officers\.?/gi, ' ')
    .split(/(?<![\s(][A-Z]\.)(?<=[.!?])\s+/) // not after an initial: "Ajay K. Puri"
    .filter((s) => s.length > 30 && s.length < 600 && !/[☐☒]/.test(s));
  const leaving = sentences.filter((s) => LEAVING.test(s));
  const officer = leaving.find((s) => OFFICER.test(s));
  if (officer) return { kind: 'officer', quote: officer.trim() };
  if (leaving.length) return { kind: 'director', quote: leaving[0].trim() };
  return { kind: 'routine', quote: null };
}

const MAX_502 = 6; // bounded like insiders.js; anything not read is counted in `skipped`

/**
 * @param cik       zero-padded CIK
 * @param recent    submissions payload's filings.recent
 * @param periodEnd 'YYYY-MM-DD' end of the reported quarter
 * Returns { window, flags, routine, skipped } — flags is empty, not null, on a
 * clean quarter, because "nothing serious was filed" is itself worth saying.
 */
export async function getEightKFlags(cik, recent, periodEnd) {
  const end = new Date(periodEnd);
  if (isNaN(end) || !recent?.form) return null;
  const start = new Date(end); start.setDate(start.getDate() - 92);
  // Same tail as the insider slice: events filed in the weeks after quarter end
  // land before the 10-Q, and the reader of this brief has not seen them either.
  const cutoff = new Date(end); cutoff.setDate(cutoff.getDate() + 45);

  const flags = [];
  const fives = [];
  for (let i = 0; i < recent.form.length; i++) {
    if (!/^8-K/.test(recent.form[i])) continue;
    const filed = new Date(recent.filingDate[i]);
    if (filed < start || filed > cutoff) continue;
    const acc = recent.accessionNumber[i];
    const url = archiveUrl(cik, acc, recent.primaryDocument[i]);
    const items = String(recent.items[i] || '').split(',').map((s) => s.trim());
    for (const it of items) {
      if (ITEMS[it]) flags.push({ item: it, ...ITEMS[it], date: recent.filingDate[i], url, quote: null });
    }
    if (items.includes('5.02')) fives.push({ date: recent.filingDate[i], url });
  }

  const take = fives.slice(0, MAX_502);
  const read = await Promise.all(take.map(async (f) => {
    const html = await secText(f.url, { ms: 7000 });
    return html ? { ...f, ...classify502(stripHtml(html)) } : null;
  }));
  let routine = 0;
  for (const f of read) {
    if (!f) continue;
    if (f.kind === 'officer') flags.push({ item: '5.02', label: 'Senior officer leaving', severity: 'red', date: f.date, url: f.url, quote: f.quote });
    else if (f.kind === 'director') flags.push({ item: '5.02', label: 'Director leaving the board', severity: 'amber', date: f.date, url: f.url, quote: f.quote });
    else routine++;
  }

  flags.sort((a, b) => (a.severity === b.severity ? b.date.localeCompare(a.date) : a.severity === 'red' ? -1 : 1));
  return {
    window: `${isoDay(start)} – ${isoDay(cutoff)}`,
    flags,
    routine, // 5.02 filings that were pay plans or appointments
    skipped: fives.length - read.filter(Boolean).length,
  };
}

export function eightKContext(k) {
  if (!k) return null;
  if (!k.flags.length) return `8-K red-flag scan (${k.window}): no auditor change, restatement, officer departure, impairment, restructuring, cyber incident or listing notice filed.`;
  return `8-K red flags filed ${k.window}: ${k.flags.map((f) => `${f.date} Item ${f.item} — ${f.label}${f.quote ? ` ("${f.quote.slice(0, 220)}")` : ''}`).join('; ')}.`;
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  ok(classify502('On May 1, 2026, Jane Doe notified the Company of her decision to resign as Chief Financial Officer, effective June 30, 2026.').kind === 'officer', 'CFO resignation not red');
  ok(classify502('On May 1, 2026, John Roe informed the Board that he will not stand for re-election as a director at the annual meeting.').kind === 'director', 'director departure missed');
  ok(classify502('The Compensation Committee approved the 2026 bonus plan for the named executive officers of the Company today.').kind === 'routine', 'bonus plan flagged');

  for (const [name, cik, end] of [['NVDA', '0001045810', '2026-07-26'], ['AAPL', '0000320193', '2026-06-27'], ['TSLA', '0001318605', '2026-06-30']]) {
    const k = await getEightKFlags(cik, await submissions(cik), end);
    ok(k && Array.isArray(k.flags), `${name}: no result`);
    ok(k.flags.every((f) => f.url.startsWith('https://www.sec.gov/') && f.date && f.label), `${name}: malformed flag`);
    console.log(name, JSON.stringify({ ...k, flags: k.flags.map((f) => `${f.date} ${f.item} ${f.severity} ${f.label}${f.quote ? ` | ${f.quote.slice(0, 120)}` : ''}`) }, null, 1));
  }
  ok(await getEightKFlags('0001045810', { form: [] }, 'nope') === null, 'bad date should be null');
  console.log('eightk.js OK');
}

if (process.argv[1]?.endsWith('eightk.js')) demo().catch((e) => { console.error(e.message); process.exit(1); });
