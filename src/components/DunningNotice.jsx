// The dunning strip — the only place the app talks about a payment problem.
// Two states, both calm by design (docs/DUNNING.md): a failed renewal that
// Stripe is still retrying, and a lapsed subscription inside the 21-day
// window where previously generated briefs keep their full view. No
// countdown, no urgency theatre, no blame — cards expire.
//
// After the window closes the strip disappears: the person made their
// decision, and a permanent nag is noise, not information.

const fmt = (d) => new Date(d).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });

export default function DunningNotice({ billing, onPortal, onNav }) {
  const status = billing?.status;

  if (status === "past_due") {
    return (
      <div className="wrap" style={{ paddingTop: 16 }}>
        <div className="notice notice-warn" role="status">
          <span>
            <strong>Your last payment didn&rsquo;t go through.</strong> Cards expire. It
            happens. Stripe will retry, and Pro stays on while it does.
            To fix it now, update your card in Manage billing.
          </span>
          {billing?.manageable && (
            <button className="btn btn-q btn-sm" onClick={onPortal}>Manage billing</button>
          )}
        </div>
      </div>
    );
  }

  // Lapsed, inside the legacy-view window. The server is the authority on the
  // gate; this date only says what the banner says.
  if ((status === "unpaid" || status === "canceled") && billing?.legacyUntil
      && new Date(billing.legacyUntil).getTime() > Date.now()) {
    return (
      <div className="wrap" style={{ paddingTop: 16 }}>
        <div className="notice notice-warn" role="status">
          <span>
            <strong>Your Pro subscription has ended.</strong> Briefs you generated keep
            their full view until {fmt(billing.legacyUntil)}. After that they show the
            free view. Nothing is deleted. Resubscribing restores the full brief.
          </span>
          {status === "unpaid" && billing?.manageable
            ? <button className="btn btn-q btn-sm" onClick={onPortal}>Update card</button>
            : <button className="btn btn-q btn-sm" onClick={() => onNav("plans")}>Resubscribe</button>}
        </div>
      </div>
    );
  }

  return null;
}
