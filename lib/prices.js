// Last trade, so the calendar can tuck penny stocks away. Yahoo's chart
// endpoint is one symbol at a time, so results sit in memory for a warm
// function and in one `report_cache` row (`__prices`) for a cold one — a cold
// start used to fire up to 200 quote requests on every calendar load. Only
// tickers missing or past their TTL are fetched. A miss is null, and null is
// not a penny stock — a failed quote must not hide a company.

import assert from 'node:assert/strict';
import { readRow, writeRow } from './reportcache.js';
import { HOUR } from './quarters.js';

const TTL = 6 * HOUR;
const MISS_TTL = 15 * 60 * 1000;
const STORE_ID = '__prices';
const cache = new Map();
let stored = null; // the one read of STORE_ID per instance
let dirty = false;

// A cached quote is reusable while it is younger than its TTL. A miss expires
// sooner so a quote host that was briefly down gets asked again.
function isFresh(hit, now = Date.now()) {
  return !!hit && now - hit.at < (hit.price == null ? MISS_TTL : TTL);
}

// ponytail: one row, last writer wins. Two cold functions writing at once lose
// each other's new quotes, which only costs a refetch. Per-ticker rows if the
// calendar ever grows past a few hundred names.
function loadStored() {
  stored ||= readRow(STORE_ID)
    .then((row) => {
      for (const [t, hit] of Object.entries(row?.quotes || {})) {
        if (isFresh(hit) && !isFresh(cache.get(t))) cache.set(t, hit);
      }
    })
    .catch(() => {}); // fails open: a cold start just fetches
  return stored;
}

async function saveStored() {
  if (!dirty) return;
  dirty = false;
  const quotes = {};
  for (const [t, hit] of cache) if (isFresh(hit)) quotes[t] = hit;
  await writeRow(STORE_ID, { quotes });
}

async function quote(ticker) {
  const r = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=1d`,
    { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) },
  );
  if (!r.ok) return null;
  const j = await r.json();
  const p = j?.chart?.result?.[0]?.meta?.regularMarketPrice;
  return typeof p === 'number' && p > 0 ? p : null;
}

async function one(ticker) {
  const hit = cache.get(ticker);
  if (isFresh(hit)) return hit.price;
  let price = null;
  try { price = await quote(ticker); } catch { price = null; }
  // Finnhub writes class shares as BRK.B; Yahoo wants BRK-B.
  if (price == null && /[.-]/.test(ticker)) {
    const alt = ticker.includes('.') ? ticker.replace(/\./g, '-') : ticker.replace(/-/g, '.');
    try { price = await quote(alt); } catch { price = null; }
  }
  cache.set(ticker, { price, at: Date.now() });
  dirty = true;
  return price;
}

export async function pricesFor(tickers) {
  const list = [...new Set(tickers.map((t) => String(t || '').toUpperCase()).filter(Boolean))].slice(0, 200);
  const out = new Map();
  const queue = list.slice();
  const workers = Array.from({ length: Math.min(24, queue.length) }, async () => {
    while (queue.length) {
      const t = queue.shift();
      out.set(t, await one(t));
    }
  });
  await Promise.all(workers);
  return out;
}

export async function stampPrices(payload) {
  const tickers = [];
  for (const d of payload?.days || []) for (const e of d.entries || []) if (e.ticker) tickers.push(e.ticker);
  if (!tickers.length) return payload;
  await loadStored();
  // A slow quote host must not hold the calendar. Whatever came back inside
  // 5s is used; the rest stay null, which keeps them visible.
  await Promise.race([
    pricesFor(tickers),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  await saveStored();
  return {
    ...payload,
    days: payload.days.map((d) => ({
      ...d,
      entries: (d.entries || []).map((e) => ({
        ...e,
        price: e.price ?? cache.get(String(e.ticker).toUpperCase())?.price ?? null,
      })),
    })),
  };
}

if (process.argv[1]?.endsWith('prices.js')) {
  const now = Date.now(), h = HOUR;
  assert.ok(isFresh({ price: 12, at: now - 5 * h }, now) && !isFresh({ price: 12, at: now - 7 * h }, now), 'price TTL');
  assert.ok(isFresh({ price: null, at: now - 10 * 60e3 }, now) && !isFresh({ price: null, at: now - 20 * 60e3 }, now), 'miss TTL');
  assert.ok(!isFresh(undefined, now), 'absent is stale');
  console.log('prices.js OK');
}
