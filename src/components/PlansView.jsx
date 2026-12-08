import { Fragment, useState } from "react";
import NumberFlow from "@number-flow/react";
import { Segmented } from "./ui.jsx";
import Icon from "./Icon.jsx";
import { PLANS, PRICE, YEARLY_SAVING, renewalTerms } from "../../lib/plans.js";
import { GROUPS, FAQ } from "../../lib/plancopy.js";

export default function PlansView({ isPro, signedIn, onSignUp, onCheckout, billingErr }) {
  // Named billingCycle, not interval: `const [interval, setInterval]` shadows
  // window.setInterval for the whole component, so any later timer written in
  // here would call the state setter instead and fail in a confusing way.
  const [billingCycle, setBillingCycle] = useState("quarter");
  const [busy, setBusy] = useState(false);
  const yearly = billingCycle === "year";

  const go = async () => {
    setBusy(true);
    const redirecting = await onCheckout(billingCycle);
    if (!redirecting) setBusy(false); // keep disabled while the redirect runs
  };

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="ph-row">
          <div>
            <h1>Two plans</h1>
            <p>Free gives you {PLANS.free.briefs} briefs a quarter and never expires. Pro gives you {PLANS.pro.briefs}, enough to follow a whole list through earnings season.</p>
          </div>
          {/* "Yearly" and its chip are one inline run, so the chip sits on the word's baseline, not centred beside it. */}
          <Segmented
            label="Billing period" value={billingCycle} onChange={setBillingCycle}
            options={[["quarter", "Quarterly"], ["year", <span>Yearly <em data-optical="caps centered in chip">Save ${YEARLY_SAVING}</em></span>]]}
          />
        </div>
      </div>

      {billingErr && <div className="notice notice-err" style={{ marginTop: 16 }} role="alert">{billingErr}</div>}

      <table className="cmp">
        <colgroup><col /><col /><col className="c-pro" /></colgroup>
        <thead>
          <tr>
            <th />
            <th className="v">
              <div className="plan-name">Free</div>
              <div className="plan-price">$0 <span className="plan-unit">always</span></div>
              <p className="plan-note">Enough to follow a handful of companies through a season.</p>
              <div className="plan-cta">
                {/* A visitor has no plan yet: Free is something to start, not
                    something they already hold. */}
                {signedIn
                  ? <button className="btn btn-q btn-sm" disabled>{isPro ? "Downgrade at period end" : "Current plan"}</button>
                  : <button className="btn btn-out btn-sm" onClick={onSignUp}>Sign up free</button>}
              </div>
            </th>
            <th className="v">
              <div className="plan-name">Pro</div>
              <div className="plan-price">
                <span aria-hidden="true"><NumberFlow value={yearly ? PRICE.year : PRICE.quarter} prefix="$" /></span>
                <span className="sr-only">${yearly ? PRICE.year : PRICE.quarter}</span>{" "}<span className="plan-unit">{yearly ? "a year" : "a quarter"}</span>
              </div>
              <p className="plan-note">
                {/* Short on purpose: both notes fit two lines, so the buttons
                    line up. The saving is on the Yearly toggle; the renewal
                    terms are under the button. */}
                {yearly ? "One payment covers all four earnings seasons." : "Billed every three months."}
              </p>
              <div className="plan-cta">
                <button className="btn btn-sm" disabled={isPro || busy} onClick={go}>
                  {isPro ? "Current plan" : busy ? <>Opening Stripe <Icon name="working" className="micon-busy" /></> : "Go Pro"}
                </button>
              </div>
              {/* Under the button, so both plans' buttons stay on one line. */}
              {!isPro && <p className="plan-terms">{renewalTerms(billingCycle)}</p>}
            </th>
          </tr>
          {/* Narrow screens hide .plan-terms (half a column is too narrow for
              it), so the same terms run full width under both buttons. One of
              the two is display:none at any width: a screen reader hears it once. */}
          {!isPro && <tr className="plan-renew"><td colSpan={3}><p>{renewalTerms(billingCycle)}</p></td></tr>}
        </thead>
        <tbody>
          {GROUPS.map(([group, rows]) => (
            <Fragment key={group}>
              <tr className="grp-row"><td colSpan={3}><h3>{group}</h3></td></tr>
              {rows.map(([label, sub, free, pro]) => (
                <tr key={label}>
                  <td>
                    <span className="rowlab">{label}{sub && <span className="rowsub">{sub}</span>}</span>
                  </td>
                  <td className="v" data-label="Free"><span className={`val${free === "No" || free === "Pro only" ? " off" : ""}`}>{free}</span></td>
                  <td className="v" data-label="Pro"><span className="val on">{pro ?? (yearly ? "Once a year" : "Every 3\u00a0months")}</span></td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>

      <div className="faq">
        <div className="rule-head"><h2>Before you decide</h2></div>
        {FAQ.map(([q, a], i) => (
          <details key={q} open={i === 0}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </div>
  );
}
