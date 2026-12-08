const fmt = (d) => (d ? new Date(d).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" }) : "—");

import { useState } from "react";
import EmptySkyline from "./EmptySkyline.jsx";
import { PLANS, PRICE } from "../../lib/plans.js";

export default function BillingView({
  session, billing, isPro, onPortal, onNav, onSignIn,
  reports, watchlist, quotaLeft, quotaCap, billingErr, onDeleteAccount,
}) {
  // Two-step, and the confirm word has to be typed. Irreversible and instant,
  // so a misplaced click must not be enough to do it.
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState(null);

  const runDelete = async () => {
    setDeleting(true); setDeleteErr(null);
    try { await onDeleteAccount(); }
    catch (e) { setDeleteErr(e.message || "Could not delete your data."); setDeleting(false); }
  };

  if (!session) {
    return (
      <div className="wrap">
        <div className="page-head"><h1>Billing and usage</h1></div>
        <div className="empty">
          <EmptySkyline />
          <h4>Sign in to see your plan</h4>
          <p>A subscription belongs to an account. Sign in and your plan and usage will be right here.</p>
          <button className="btn btn-sm" onClick={onSignIn}>Sign in</button>
        </div>
      </div>
    );
  }

  const used = quotaCap != null && quotaLeft != null ? quotaCap - quotaLeft : null;
  // A comped account is Pro without a Stripe customer behind it, so every
  // "manage in Stripe" route would dead-end on "No billing account yet".
  const manageable = billing?.manageable !== false;

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="ph-row">
          <div>
            <h1>Billing and usage</h1>
            <p>Stripe handles your payment details and cancellation, so your card number never reaches us.</p>
          </div>
        </div>
      </div>

      {billingErr && <div className="notice notice-err" style={{ marginTop: 16 }} role="alert">{billingErr}</div>}

      <div className="two">
        <main>
          {isPro ? (
            <div className="plan-card">
              <span className="cur">Current plan</span>
              <h2>Pro</h2>
              <div className="amt">
                {!manageable
                  ? "Complimentary · no charge"
                  : billing?.plan === "yearly" ? `$${PRICE.year} a year` : `$${PRICE.quarter} every 3 months`}
                {manageable && billing?.periodEnd && ` · ${billing.cancelAtPeriodEnd ? "ends" : "next charge"} ${fmt(billing.periodEnd)}`}
              </div>
              <dl className="grid">
                <div><dt>Status</dt><dd>{billing?.status || "active"}</dd></div>
                <div><dt>{manageable ? "Renews" : "Expires"}</dt><dd>{billing?.periodEnd ? fmt(billing.periodEnd) : "Never"}</dd></div>
                <div><dt>Briefs left</dt><dd>{quotaLeft ?? "—"}</dd></div>
              </dl>
              {manageable && (
                <div className="acts">
                  <button className="primary" onClick={onPortal}>Manage in Stripe</button>
                  <button onClick={onPortal}>Update card</button>
                </div>
              )}
            </div>
          ) : (
            <div className="plan-card neutral">
              <span className="cur">Current plan</span>
              <h2>Free</h2>
              <div className="amt">$0 · no card on file</div>
              <dl className="grid">
                <div><dt>Briefs left</dt><dd>{quotaLeft ?? "—"} of {quotaCap ?? PLANS.free.briefs}</dd></div>
                <div><dt>Watchlist</dt><dd>{watchlist.length} of {PLANS.free.watch}</dd></div>
                <div><dt>Archive</dt><dd>{reports.length} of {PLANS.free.archive}</dd></div>
              </dl>
              <div className="acts">
                <button className="primary" onClick={() => onNav("plans")}>
                  Compare plans
                </button>
              </div>
            </div>
          )}

          <div style={{ marginTop: 34 }}>
            <div className="rule-head"><h2>This quarter</h2></div>
            <div className="meter-row">
              <span>Briefs generated</span>
              <div className="tr"><i style={{ transform: `scaleX(${(quotaCap ? ((used || 0) / quotaCap) * 100 : 0) / 100})` }} /></div>
              <b>{used ?? "—"} / {quotaCap ?? "—"}</b>
            </div>
            <div className="meter-row">
              <span>Companies followed</span>
              {/* Pro has no cap, so there is no bar: a bar has to measure
                  something, and a track toward an invented hundred did not. */}
              {isPro
                ? <span aria-hidden="true" />
                : <div className="tr"><i style={{ transform: `scaleX(${Math.min(watchlist.length / PLANS.free.watch, 1)})` }} /></div>}
              <b>{watchlist.length}{isPro ? " · no cap" : ` / ${PLANS.free.watch}`}</b>
            </div>
            <div className="meter-row">
              <span>Briefs in archive</span>
              <div className="tr"><i style={{ transform: `scaleX(${(Math.min(reports.length / (isPro ? PLANS.pro : PLANS.free).archive, 1) * 100) / 100})` }} /></div>
              <b>{reports.length} / {(isPro ? PLANS.pro : PLANS.free).archive}</b>
            </div>
          </div>

          {isPro && manageable && (
            <div className="danger">
              <h3>Cancel Pro</h3>
              <p>
                You keep Pro to the end of the period you have already paid for. After that the
                account returns to Free and your archive stays where it is. Nothing is deleted.
              </p>
              <button className="btn btn-q btn-sm" onClick={onPortal}>Cancel in Stripe</button>
            </div>
          )}

          <div className="danger" style={{ marginTop: 26 }}>
            <h3>Delete everything</h3>
            <p>
              Removes your briefs, your watchlist and this account, and cancels any live
              subscription first so nothing keeps charging. It happens straight away and it cannot
              be undone. Stripe keeps its own record of payments already made.
            </p>
            {deleteErr && <div className="notice notice-err" style={{ marginBottom: 12 }} role="alert">{deleteErr}</div>}
            {!confirmDelete ? (
              <button className="btn btn-q btn-sm" onClick={() => setConfirmDelete(true)}>Delete my account and data</button>
            ) : (
              <>
                <label className="field-label" htmlFor="del-confirm">
                  Type <span className="mono">DELETE</span> to confirm
                </label>
                <input
                  id="del-confirm" className="input" value={typed} autoComplete="off"
                  onChange={(e) => setTyped(e.target.value)} style={{ maxWidth: 220 }}
                />
                <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
                  <button className="btn btn-q btn-sm" onClick={() => { setConfirmDelete(false); setTyped(""); }} disabled={deleting}>
                    Keep my account
                  </button>
                  <button className="btn btn-danger btn-sm" disabled={typed !== "DELETE" || deleting} onClick={runDelete}>
                    {deleting ? "Deleting…" : "Delete permanently"}
                  </button>
                </div>
              </>
            )}
          </div>
        </main>

        <aside>
          <div className="sbox">
            <h5>Account</h5>
            <div className="kv"><span>Signed in as</span><b style={{ fontSize: 12 }}>{session.user?.email}</b></div>
            <div className="kv"><span>Plan</span><b>{isPro ? "Pro" : "Free"}</b></div>
          </div>

          <div className="sbox" style={{ marginTop: 26 }}>
            <h5>Payment method</h5>
            {isPro && manageable
              ? <p className="faint" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                  Card details live with Stripe. Underline stores your subscription status and nothing else.
                </p>
              : isPro
                ? <p className="faint" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                    This account has Pro without a subscription, so there is nothing to pay and no card to keep.
                  </p>
                : <p className="faint" style={{ fontSize: 12.5 }}>No card on file.</p>}
            {isPro && manageable && <button className="btn btn-q btn-sm" style={{ marginTop: 12, width: "100%" }} onClick={onPortal}>Open Stripe portal</button>}
          </div>

          <div className="sbox" style={{ marginTop: 26 }}>
            <h5>Plan at a glance</h5>
            <div className="kv"><span>Briefs a quarter</span><b>{(isPro ? PLANS.pro : PLANS.free).briefs}</b></div>
            <div className="kv"><span>Watchlist</span><b>{isPro ? "Unlimited" : PLANS.free.watch}</b></div>
            <div className="kv"><span>Hindsight</span><b>{isPro ? "6 quarters" : "Current"}</b></div>
            <div className="kv"><span>The Setup</span><b>{isPro ? "Yes" : "No"}</b></div>
            <button className="btn btn-q btn-sm" style={{ marginTop: 12, width: "100%" }} onClick={() => onNav("plans")}>
              See full comparison
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
