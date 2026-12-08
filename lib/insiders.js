// Insider activity from SEC Form 4, and >5% holder activity from Schedule 13D/13G.
// ⚠️ EDGAR renamed those forms in December 2024: "SC 13G" is now "SCHEDULE 13G".
// Matching only the old names counted every stake disclosed since then as none.
// Both come out of the submissions payload `findFiling()` already fetches, so
// the only new cost is one small XML per Form 4 (~5KB each).
import { fixed } from './money.js';
import { secText, archiveUrl, submissions } from './edgar.js';
import { isoDay } from './quarters.js';

// Most Form 4 rows are compensation plumbing, not a view on the stock. Only P
// and S are open-market decisions; grants, option exercises, tax withholding and
// gifts say nothing about what an insider thinks the shares are worth. Lumping
// them together is how free tools end up reporting "$40M of insider selling"
// when it was a vesting event.
const OPEN_MARKET = { P: 'buy', S: 'sell' };
const ROUTINE = { A: 'award', M: 'option exercise', F: 'tax withholding', G: 'gift', C: 'conversion', X: 'option exercise', D: 'disposition to issuer' };

const MAX_FETCH = 14; // bounded on purpose — see `truncated` in the return value

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
const decode = (s) => s.replace(/&(#?\w+);/g, (m, e) => ENTITIES[e] ?? m);

const one = (xml, tag) => {
  const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? decode(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : null;
};
const num = (xml, tag) => {
  const v = one(xml, tag);
  const n = v == null ? NaN : parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

function parseForm4(xml) {
  const name = one(xml, 'rptOwnerName');
  const title = one(xml, 'officerTitle');
  const role = one(xml, 'isDirector') === '1' ? 'Director'
    : title || (one(xml, 'isOfficer') === '1' ? 'Officer' : 'Insider');

  const txns = [];
  for (const block of xml.match(/<nonDerivativeTransaction>[\s\S]*?<\/nonDerivativeTransaction>/g) ?? []) {
    const code = one(block, 'transactionCode');
    const shares = num(block, 'transactionShares');
    const price = num(block, 'transactionPricePerShare');
    const ad = one(block, 'transactionAcquiredDisposedCode');
    const date = one(block, 'transactionDate');
    if (!code || shares == null) continue;
    txns.push({ code, shares, price: price ?? 0, disposed: ad === 'D', date, name, role });
  }
  return txns;
}

const fmt$ = (v) => (Math.abs(v) >= 1e6 ? `$${fixed(v / 1e6, 1)}M` : `$${Math.round(v / 1e3)}K`);

/**
 * @param cik      zero-padded CIK string
 * @param recent   recent from the submissions payload
 * @param periodEnd 'YYYY-MM-DD' end of the reported quarter
 * Returns null when nothing was filed in the window — a supplementary slice,
 * like every other non-backbone source here.
 */
export async function getInsiderActivity(cik, recent, periodEnd) {
  const end = new Date(periodEnd);
  if (isNaN(end)) return null;
  const start = new Date(end);
  start.setDate(start.getDate() - 92);
  // Form 4 is due two business days after the trade, and 13D/G land later still,
  // so the filing window runs past quarter end to catch the tail.
  const fileCutoff = new Date(end);
  fileCutoff.setDate(fileCutoff.getDate() + 45);
  const inWindow = (d) => d >= start && d <= fileCutoff;

  const form4 = [];
  let majorHolderFilings = 0;
  for (let i = 0; i < recent.form.length; i++) {
    const filed = new Date(recent.filingDate[i]);
    if (!inWindow(filed)) continue;
    const f = recent.form[i];
    if (f === '4') form4.push({ acc: recent.accessionNumber[i].replace(/-/g, ''), doc: recent.primaryDocument[i] });
    // Filed BY a >5% beneficial owner of this company. (13F-HR in these results
    // is the opposite relationship — it is this company disclosing what IT owns.)
    else if (/^(SC|SCHEDULE) 13[DG]/.test(f)) majorHolderFilings++;
  }
  if (!form4.length && !majorHolderFilings) return null;

  const take = form4.slice(0, MAX_FETCH);
  // primaryDocument points at the XSL-rendered view (`xslF345X06/foo.xml`);
  // the raw XML sits at the same path without that prefix.
  const xmls = await Promise.all(take.map(({ acc, doc }) =>
    secText(archiveUrl(cik, acc, doc.split('/').pop()), { ms: 7000, accept: 'application/xml' })));
  const read = xmls.filter(Boolean);

  const txns = read.flatMap(parseForm4)
    .filter((t) => !t.date || (new Date(t.date) >= start && new Date(t.date) <= end));

  const open = { buys: 0, sells: 0, buyValue: 0, sellValue: 0 };
  const actors = new Map();
  let routine = 0;

  for (const t of txns) {
    const side = OPEN_MARKET[t.code];
    if (!side) { if (ROUTINE[t.code]) routine++; continue; }
    const value = t.shares * t.price;
    if (side === 'buy') { open.buys++; open.buyValue += value; }
    else { open.sells++; open.sellValue += value; }
    const k = `${t.name}|${side}`;
    const prev = actors.get(k) ?? { name: t.name, role: t.role, action: side, value: 0 };
    prev.value += value;
    actors.set(k, prev);
  }

  const net = open.buyValue - open.sellValue;
  const hasOpen = open.buys + open.sells > 0;

  return {
    window: `${isoDay(start)} – ${periodEnd}`,
    form4Count: form4.length,
    // Surfaced rather than silently swallowed: a company with 60 Form 4s in a
    // quarter is only summarised from the first 14.
    truncated: form4.length - read.length,
    openMarket: hasOpen ? {
      buys: open.buys,
      sells: open.sells,
      buyValue: fmt$(open.buyValue),
      sellValue: fmt$(open.sellValue),
      net: `${net >= 0 ? '+' : '−'}${fmt$(Math.abs(net))}`,
      netPositive: net >= 0,
    } : null,
    routineCount: routine,
    topActors: [...actors.values()]
      .sort((a, b) => b.value - a.value)
      .slice(0, 4)
      .map((a) => ({ ...a, value: fmt$(a.value) })),
    majorHolderFilings,
  };
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  const recent = await submissions('0001045810');

  const a = await getInsiderActivity('0001045810', recent, '2026-04-30');
  ok(a, 'no insider activity for NVDA around Apr 2026');
  ok(a.form4Count > 0, 'expected Form 4s in the window');
  ok(a.routineCount >= 0 && Number.isInteger(a.routineCount), 'bad routine count');
  ok(a.topActors.every((t) => t.name && t.value), 'actor missing name/value');
  if (a.openMarket) {
    ok(a.openMarket.buys + a.openMarket.sells > 0, 'openMarket present but empty');
    ok(/^[+−]\$/.test(a.openMarket.net), `net not formatted: ${a.openMarket.net}`);
  }
  console.log('NVDA:', JSON.stringify(a, null, 1));

  // a window with nothing in it must degrade to null, not throw
  ok((await getInsiderActivity('0001045810', recent, '1999-01-31')) === null, 'empty window should be null');
  ok((await getInsiderActivity('0001045810', recent, 'not-a-date')) === null, 'bad date should be null');

  console.log('insiders.js OK');
}

if (process.argv[1]?.endsWith('insiders.js')) demo();
