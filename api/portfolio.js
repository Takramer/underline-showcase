export const config = { maxDuration: 10 };

import { endpoint } from '../lib/endpoint.js';
import { ownerFor, getUserId, presentedClientId } from '../lib/auth.js';
import { access } from '../lib/subscription.js';
import { PLANS, TICKER_RE, cleanTicker } from '../lib/plans.js';

const validTicker = (v) => {
  const t = cleanTicker(v);
  return TICKER_RE.test(t) ? t : null;
};

// Free plans follow up to ten companies. This was enforced only in the browser
// (App.handleToggleWatch stops at caps.watch), so a direct POST walked straight
// past it — unlike the report caps, which the rate limiter has always held
// server-side. Pro is uncapped, matching the plans page.
const FREE_WATCH_CAP = parseInt(process.env.FREE_WATCHLIST_SIZE || PLANS.free.watch, 10);

export default endpoint({ name: 'portfolio', methods: ['GET', 'POST', 'DELETE'], storage: true, fail: 'Storage error' }, async (req, res, supabase) => {
  const userId = await getUserId(req);
  const owner = ownerFor(userId, presentedClientId(req));
  if (!owner) return res.status(400).json({ error: 'Sign in or provide a valid clientId' });

  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('portfolio')
      .select('ticker')
      .eq('client_id', owner)
      .order('created_at', { ascending: true });
    if (error) throw error;
    res.setHeader('Cache-Control', 'no-store');
    return res.json((data || []).map((r) => r.ticker));
  }

  if (req.method === 'POST') {
    const ticker = validTicker(req.body?.ticker);
    if (!ticker) return res.status(400).json({ error: 'Missing/invalid ticker' });

    // Cap check before the write. Anonymous owners are treated as free —
    // there is no account to carry a subscription.
    const { pro } = await access(userId);
    if (!pro) {
      // One statement in Postgres: insert only when under the cap, or when
      // this ticker is already on the list. Parallel POSTs take an advisory
      // lock inside the function, so they cannot all pass a count check.
      const { data: added, error: addErr } = await supabase.rpc('add_portfolio_ticker', {
        p_client_id: owner,
        p_ticker: ticker,
        p_cap: FREE_WATCH_CAP,
      });
      if (addErr) throw addErr;
      if (!added) {
        return res.status(403).json({
          error: `Free plans follow up to ${FREE_WATCH_CAP} companies.`,
          cap: FREE_WATCH_CAP,
          upgrade: true,
        });
      }
      return res.json({ ok: true });
    }

    const { error } = await supabase
      .from('portfolio')
      .upsert({ client_id: owner, ticker }, { onConflict: 'client_id,ticker', ignoreDuplicates: true });
    if (error) throw error;
    return res.json({ ok: true });
  }

  if (req.method === 'DELETE') {
    const ticker = validTicker(req.body?.ticker);
    if (!ticker) return res.status(400).json({ error: 'Missing/invalid ticker' });
    const { error } = await supabase
      .from('portfolio')
      .delete()
      .eq('client_id', owner)
      .eq('ticker', ticker);
    if (error) throw error;
    return res.json({ ok: true });
  }
});
