export const config = { maxDuration: 10 };

import { endpoint } from '../lib/endpoint.js';
import { ownerFor, getUserId, presentedClientId } from '../lib/auth.js';
import { access } from '../lib/subscription.js';
import { gateReport } from '../lib/gate.js';
import { KEEP_REPORTS, TICKER_RE, yearOk } from '../lib/plans.js';

// History cap per owner. Pro keeps far more than free; the server trims to the
// Pro ceiling and the UI shows a free user their own smaller limit, so a
// downgrade never silently destroys briefs the user already paid to generate.
const MAX = KEEP_REPORTS;

export default endpoint({ name: 'reports', methods: ['GET', 'POST', 'DELETE'], storage: true, fail: 'Storage error' }, async (req, res, supabase) => {
  const userId = await getUserId(req);
  const owner = ownerFor(userId, presentedClientId(req));
  if (!owner) return res.status(400).json({ error: 'Sign in or provide a valid clientId' });

  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('reports')
      .select('data')
      .eq('client_id', owner)
      .order('created_at', { ascending: false })
      .limit(MAX);
    if (error) throw error;
    res.setHeader('Cache-Control', 'no-store');
    // History rows saved while Pro hold the FULL brief. Serving them
    // verbatim would keep paid sections readable forever after a lapse, so
    // the same gate as the brief endpoints runs here: full for Pro or the
    // 21-day legacy window, free view after. Anonymous owners have no
    // subscription and their rows were stored gated already — the strip is
    // a no-op for them.
    const { full } = await access(userId);
    return res.json((data || []).map((r) => gateReport(r.data, full)));
  }

  if (req.method === 'POST') {
    const report = req.body?.report;
    if (!report?.id || typeof report !== 'object') return res.status(400).json({ error: 'Missing report.id' });
    // Minimal shape check at the trust boundary — the columns we key and
    // render history on must be sane, whatever else the blob carries.
    if (!TICKER_RE.test(String(report.ticker || ''))) return res.status(400).json({ error: 'Invalid report.ticker' });
    if (!['Q1', 'Q2', 'Q3', 'Q4'].includes(report.quarter)) return res.status(400).json({ error: 'Invalid report.quarter' });
    const yr = parseInt(report.year);
    if (!yearOk(yr)) return res.status(400).json({ error: 'Invalid report.year' });
    // Real reports are ~10-20KB; anything huge is Import-JSON abuse, not a brief.
    if (JSON.stringify(report).length > 300_000) return res.status(413).json({ error: 'Report too large' });

    const { error } = await supabase
      .from('reports')
      .upsert({ client_id: owner, report_id: String(report.id), data: report }, { onConflict: 'client_id,report_id' });
    if (error) throw error;

    // Best-effort history cap; don't fail the write if trimming errors.
    // (The query builder is a thenable without .catch(), so wrap in try/catch.)
    try { await supabase.rpc('trim_reports', { p_client_id: owner, p_keep: MAX }); } catch {}
    return res.json({ ok: true });
  }

  // Removing a brief. `all: true` clears the owner's whole archive — the
  // "delete everything you hold on me" half of a privacy request, and the
  // only way a user could get anything out of this table before now.
  if (req.method === 'DELETE') {
    const q = supabase.from('reports').delete().eq('client_id', owner);
    const reportId = req.body?.reportId;
    if (!req.body?.all) {
      if (!reportId) return res.status(400).json({ error: 'Pass reportId, or all: true' });
      q.eq('report_id', String(reportId));
    }
    const { error } = await q;
    if (error) throw error;
    return res.json({ ok: true });
  }
});
