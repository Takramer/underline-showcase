// Peer ranking from SEC XBRL "frames" — free, un-keyed, same source as the rest
// of the EDGAR backbone. One request per tag returns that metric for every US
// filer in a calendar period, so a company can be ranked against the whole
// market for a few hundred KB.
import { revenue } from './money.js';
import { HOUR } from './quarters.js';
import { secJson } from './edgar.js';
import { TAGS } from './edgarfacts.js';

// Filers tag the same line item differently: NVDA reports `Revenues`, Intel only
// reports `RevenueFromContractWithCustomerExcludingAssessedTax`. Query one tag
// and the frame silently omits half the market — merging the synonyms took the
// CY2025Q1 revenue universe from 1,931 companies to 4,194. Same list, same
// order as the brief's own revenue line, so a bank's top line counts here too.
const SYNONYMS = { rev: TAGS.revenue, gp: TAGS.gross, ni: ['NetIncomeLoss'] };

// Frames are ticker-independent: the CY2025Q1 revenue frame is the same response
// for every report generated in that quarter. Cache per warm invocation.
const _frames = new Map();
const TTL = 6 * HOUR;

async function frame(tag, period) {
  const key = `${tag}:${period}`;
  const hit = _frames.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit.data;
  // A period SEC has not assembled yet 404s, the same null as a failed call;
  // neither is cached, so a busy moment can't hide the frame for six hours.
  const data = (await secJson(`https://data.sec.gov/api/xbrl/frames/us-gaap/${tag}/USD/${period}.json`, { ms: 12_000 }))?.data;
  if (!data) return [];
  if (_frames.size > 24) _frames.clear();
  _frames.set(key, { data, t: Date.now() });
  return data;
}

// cik -> value, first synonym to report a company wins; later ones fill gaps only.
async function merged(group, period) {
  const out = new Map();
  for (const tag of SYNONYMS[group]) {
    for (const d of await frame(tag, period)) {
      if (!out.has(d.cik) && Number.isFinite(d.val)) out.set(d.cik, d.val);
    }
  }
  return out;
}

const pctile = (value, pool) => {
  const below = pool.reduce((n, v) => n + (v < value ? 1 : 0), 0);
  return Math.round((below / pool.length) * 100);
};

const median = (sorted) => sorted[Math.floor(sorted.length / 2)];

const fmtPct = (v) => `${(v * 100).toFixed(1)}%`;

/**
 * Rank one filer against every other filer that reported the same period.
 * Returns null rather than throwing — this is a supplementary slice, like every
 * other non-EDGAR-backbone source in the pipeline.
 *
 * @param cik     zero-padded CIK string (as getCIK returns it)
 * @param quarter 'Q1'|'Q2'|'Q3'|'Q4'
 * @param year    calendar year of the reporting period
 */
export async function getPeerContext(cik, quarter, year) {
  const n = parseInt(cik, 10);
  const period = `CY${year}${quarter}`;

  const [rev, gp, ni] = await Promise.all([
    merged('rev', period),
    merged('gp', period),
    merged('ni', period),
  ]);
  // Two kinds of frame are too thin to rank against and both look valid at a
  // glance: a quarter SEC has not finished assembling (~830 filers), and every
  // Q4 (~860), which is structurally sparse because calendar-year filers report
  // Q4 inside the 10-K as a full year rather than a discrete quarter. A complete
  // quarter carries ~3,800–4,200. Below that the universe is a self-selected
  // sample, so drop the section rather than present a biased percentile.
  if (rev.size < 2000) return null;

  const myRev = rev.get(n);
  if (myRev == null || myRev <= 0) return null;

  const metrics = [];

  // Absolute scale. Coarse on its own, but it sets the frame for the margins.
  const revPool = [...rev.values()];
  const revSorted = [...revPool].sort((a, b) => a - b);
  metrics.push({
    label: 'Revenue',
    value: revenue(myRev),
    percentile: pctile(myRev, revPool),
    median: revenue(median(revSorted)),
    universe: revPool.length,
  });

  // Margins are scale-free, so these are the comparisons that actually mean
  // something — "bigger than 99% of filers" is true of every megacap.
  const ratio = (label, num) => {
    const pool = [];
    let mine = null;
    for (const [c, r] of rev) {
      const v = num.get(c);
      if (v == null || r <= 0) continue;
      const m = v / r;
      if (m < -10 || m > 10) continue; // junk from tiny/odd denominators
      pool.push(m);
      if (c === n) mine = m;
    }
    if (mine == null || pool.length < 50) return;
    metrics.push({
      label,
      value: fmtPct(mine),
      percentile: pctile(mine, pool),
      median: fmtPct(median([...pool].sort((a, b) => a - b))),
      universe: pool.length,
    });
  };

  ratio('Gross margin', gp);
  ratio('Net margin', ni);

  return { period, metrics };
}

// ─── self-check ───────────────────────────────────────────────────────────────
export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  const nvda = await getPeerContext('0001045810', 'Q1', 2025);
  ok(nvda, 'no peer context for NVDA CY2025Q1');
  ok(nvda.metrics.length >= 2, `expected revenue + margins, got ${nvda.metrics.length}`);
  for (const m of nvda.metrics) {
    ok(m.percentile >= 0 && m.percentile <= 100, `${m.label} percentile out of range: ${m.percentile}`);
    ok(m.universe >= 50, `${m.label} universe too small: ${m.universe}`);
  }
  const rev = nvda.metrics.find((m) => m.label === 'Revenue');
  ok(rev.percentile >= 95, `NVDA should be top-tier by revenue, got p${rev.percentile}`);
  const gm = nvda.metrics.find((m) => m.label === 'Gross margin');
  ok(gm && gm.percentile >= 70, `NVDA gross margin should rank high, got ${gm && gm.percentile}`);
  console.log('NVDA CY2025Q1:', JSON.stringify(nvda, null, 1));

  // an unknown CIK must degrade to null, not throw
  ok((await getPeerContext('0009999999', 'Q1', 2025)) === null, 'unknown CIK should be null');
  // a period SEC has not assembled must degrade to null
  ok((await getPeerContext('0001045810', 'Q1', 2031)) === null, 'future period should be null');

  console.log('peers.js OK');
}

if (process.argv[1]?.endsWith('peers.js')) demo();
