// The keyed market-data sources: FMP, Finnhub, FRED, Alpha Vantage.
//
// Every one is supplementary. A missing key, a plan that doesn't cover the
// endpoint, a throttle or a timeout all come back as null, and the slice that
// asked for it degrades on its own. Null still has to say why, though: without
// the log line a blank Top Five reads the same whether the key is wrong, the
// plan doesn't cover the endpoint, or we're throttled.

async function getJson(source, url, ms) {
  const where = `${source} ${url.split('?')[0]}`; // the query string carries the key
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) { console.warn('[sources]', r.status, where); return null; }
    return await r.json();
  } catch (err) {
    console.warn('[sources]', err.name === 'TimeoutError' ? `timeout after ${ms}ms` : err.message, where);
    return null;
  }
}

const query = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)).toString();

// /api/v3/ answers 403 "Legacy Endpoint" for accounts that subscribed after
// 31 August 2025, even with a valid key, so everything reads /stable/.
// Comma-separated symbols are a premium parameter on this plan: one symbol per call.
export async function fmp(path, params = {}, ms = 8000) {
  const key = process.env.FMP_API_KEY;
  if (!key) return null;
  const d = await getJson('fmp', `https://financialmodelingprep.com/stable/${path}?${query({ ...params, apikey: key })}`, ms);
  // FMP also answers 200 with an error body.
  if (d?.['Error Message']) { console.warn('[sources] fmp', path, d['Error Message']); return null; }
  return d;
}

export async function finnhub(path, params = {}, ms = 8000) {
  const key = process.env.FINNHUB_API_KEY;
  return key ? getJson('finnhub', `https://finnhub.io/api/v1/${path}?${query({ ...params, token: key })}`, ms) : null;
}

/** Finnhub's earnings calendar rows between two YYYY-MM-DD days, or null. */
// One answer per window per instance per hour: the calendar, random pick and
// cron ask for the same windows over and over, and each call spends the shared
// Finnhub key that generate-report also depends on. A failed fetch is not cached.
// ponytail: per-instance Map capped at 50 windows; a shared cache if instances multiply.
const CAL = new Map();
export async function earningsCalendar(from, to, ms) {
  const key = `${from}|${to}`;
  const hit = CAL.get(key);
  if (hit && Date.now() - hit.at < 3600e3) return hit.rows;
  const j = await finnhub('calendar/earnings', { from, to }, ms);
  const rows = Array.isArray(j?.earningsCalendar) ? j.earningsCalendar : null;
  if (rows) {
    CAL.delete(key);
    if (CAL.size >= 50) CAL.delete(CAL.keys().next().value);
    CAL.set(key, { rows, at: Date.now() });
  }
  return rows;
}

/** FRED observations for one series, newest first, or null. */
export async function fred(series, params = {}, ms = 8000) {
  const key = process.env.FRED_API_KEY;
  if (!key) return null;
  const j = await getJson('fred', `https://api.stlouisfed.org/fred/series/observations?${query({ series_id: series, file_type: 'json', sort_order: 'desc', ...params, api_key: key })}`, ms);
  return j?.observations ?? null;
}

export async function alphaVantage(fn, params = {}, ms = 8000) {
  const key = process.env.ALPHA_VANTAGE_API_KEY;
  return key ? getJson('alphavantage', `https://www.alphavantage.co/query?${query({ function: fn, ...params, apikey: key })}`, ms) : null;
}
