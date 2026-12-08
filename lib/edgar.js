// Every request this app makes to SEC EDGAR goes through here.
//
// SEC requires automated clients to name themselves with a contact address and
// throttles those that don't, so the header lives in one place.
import { DAY, HOUR } from './quarters.js';

const SEC_HEADERS = { 'User-Agent': 'Underline/1.0 you@example.com', 'Accept-Encoding': 'gzip' };

// These calls run in a burst of ~25 concurrent EDGAR requests, and a busy
// moment answers 403 (SEC's rate-limit code), 429 or 5xx. One retry inside the
// same deadline, so a slow SEC never costs more than `ms`. A 404 is an answer, not a busy moment: no retry.
async function get(url, { ms = 10_000, as = 'json', accept } = {}) {
  const signal = AbortSignal.timeout(ms);
  const headers = accept ? { ...SEC_HEADERS, Accept: accept } : SEC_HEADERS;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers, signal });
      if (r.ok) return as === 'json' ? await r.json() : await r.text();
      if (r.status !== 403 && r.status !== 429 && r.status < 500) return null;
      if (attempt) console.warn(`[edgar] ${r.status} ${url}`);
    } catch (e) {
      if (signal.aborted || attempt) { console.warn(`[edgar] ${e.name} ${url}`); return null; }
    }
    await new Promise((res) => setTimeout(res, 350));
  }
  return null;
}

/** JSON body, or null when SEC has nothing there or could not be reached. */
export const secJson = (url, opts) => get(url, { ...opts, as: 'json' });

// getMDA and the filing diff read the same primary document for every brief;
// this keeps that to one download.
// ponytail: flat clear at 8 URLs, an LRU if warm lambdas ever reuse more.
const _text = new Map();
/** Text body, or '' — same rules as secJson. */
export function secText(url, opts) {
  if (!_text.has(url)) {
    if (_text.size > 8) _text.clear();
    const p = get(url, { ...opts, as: 'text' }).then((t) => t ?? '');
    p.then((t) => { if (!t) _text.delete(url); });
    _text.set(url, p);
  }
  return _text.get(url);
}

/** Folder (or one document in it) for a filing in the EDGAR archive. */
export const archiveUrl = (cik, accNum, doc) =>
  `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${String(accNum).replace(/-/g, '')}${doc ? `/${doc}` : ''}`;

// ─── Tickers ─────────────────────────────────────────────────────────────────
// company_tickers.json maps every US-listed ticker to its CIK and legal name.
let _tickers = null, _tickersAt = 0, _tickersFlight = null;

/** Map of TICKER → { cik (10-digit), name (SEC legal name) }; null if SEC is down and nothing is cached. */
export async function tickerIndex() {
  if (_tickers && Date.now() - _tickersAt < HOUR) return _tickers;
  _tickersFlight ??= secJson('https://www.sec.gov/files/company_tickers.json').then((data) => {
    _tickersFlight = null;
    if (!data) return _tickers;
    _tickers = new Map(Object.values(data).filter((v) => v?.ticker).map((v) => [
      String(v.ticker).toUpperCase(),
      { cik: String(v.cik_str).padStart(10, '0'), name: v.title },
    ]));
    _tickersAt = Date.now();
    return _tickers;
  });
  return _tickersFlight;
}

// ─── Submissions ─────────────────────────────────────────────────────────────
/** `filings.recent` for a filer: parallel arrays, newest first. Null if unavailable. */
export async function submissions(cik) {
  const subs = await secJson(`https://data.sec.gov/submissions/CIK${cik}.json`);
  return subs?.filings?.recent ?? null;
}

/** Row `i` of `recent`, as the filing object every slice takes. */
export const filingAt = (recent, i) => ({
  accNum: recent.accessionNumber[i],
  date: recent.reportDate[i],
  form: recent.form[i],
  doc: recent.primaryDocument[i],
  filed: recent.filingDate[i],
});

/**
 * The newest filing whose period ended between `minDays` and `maxDays` before
 * `filing`'s, among `forms`. Last quarter's 10-Q, last year's 10-K, and so on.
 */
export function earlierFiling(recent, filing, { forms, minDays, maxDays }) {
  const at = new Date(filing.date).getTime();
  for (let i = 0; i < recent.form.length; i++) {
    if (!forms.includes(recent.form[i])) continue;
    const days = (at - new Date(recent.reportDate[i]).getTime()) / DAY;
    if (days > minDays && days < maxDays) return filingAt(recent, i);
  }
  return null;
}

// Tags first, then entities — decoding first would turn `&lt;br&gt;` into a
// tag and strip it, eating the text between it and the next real bracket.
//
// Filer documents are untrusted input. The old patterns rescanned to the end of
// the document for every unclosed <style>, <script> or '<', which is quadratic
// on a crafted filing. dropBlocks walks with indexOf instead, the tag pattern
// cannot cross another '<', and input is capped before any of it runs.
export const MAX_DOC_CHARS = 12_000_000;
export function dropBlocks(html, tag) {
  const lower = html.toLowerCase();
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let out = '';
  let at = 0;
  for (;;) {
    const i = lower.indexOf(open, at);
    if (i < 0) return out + html.slice(at);
    out += html.slice(at, i) + ' ';
    const j = lower.indexOf(close, i + open.length);
    if (j < 0) return out; // unclosed: the rest is inside the block
    at = j + close.length;
  }
}
export const stripHtml = (html) => dropBlocks(dropBlocks(String(html).slice(0, MAX_DOC_CHARS), 'style'), 'script')
  .replace(/<[^<>]*>/g, ' ')
  .replace(/&#(\d+);/g, (_, d) => (d === '160' ? ' ' : String.fromCharCode(+d)))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&apos;/g, "'")
  .replace(/\s{2,}/g, ' ')
  // Releases converted from a slide deck letter-space their headings:
  // Tesla's "O U T L O O K" matched no anchor, so the brief got the wrong page.
  .replace(/\b(?:[A-Z] ){2,}[A-Z]\b/g, (m) => m.replace(/ /g, ''))
  .trim();
