import { Wordmark, NavLink } from "./ui.jsx";

// Shared footer. Signed out it offers an account and nothing else; Go Pro is
// for a signed-in free reader, and a Pro subscriber gets a link to manage the
// plan they already pay for.
export default function SiteFooter({ onNav, isPro, showUpgrade, signedIn, onSignIn, onSignOut, periodEnd }) {
  return (
    <footer className="foot no-print">
      <div className="foot-top">
        <div className="foot-brand">
          <button onClick={() => onNav("home")} aria-label="Underline, home"><Wordmark /></button>
          <p>Earnings briefs and IPO reads, written from each company's own filings.</p>
        </div>

        <div>
          <h6>Briefs</h6>
          <ul>
            {/* First: the page careful readers came looking for. */}
            <li><NavLink to="method" onNav={onNav}>How a brief is built</NavLink></li>
            <li><NavLink to="home" onNav={onNav}>Today</NavLink></li>
            <li><NavLink to="archive" onNav={onNav}>Archive</NavLink></li>
            <li><NavLink to="calendar" onNav={onNav}>Calendar</NavLink></li>
            <li><NavLink to="watchlist" onNav={onNav}>Watchlist</NavLink></li>
            <li><NavLink to="ipo" onNav={onNav}>IPO filings</NavLink></li>
          </ul>
        </div>

        <div>
          <h6>Account</h6>
          <ul>
            <li><NavLink to="plans" onNav={onNav}>Plans</NavLink></li>
            <li><NavLink to="billing" onNav={onNav}>Billing</NavLink></li>
            <li><NavLink to="legal" onNav={onNav}>Disclosures, terms, privacy</NavLink></li>
            <li><a href="mailto:contact@underline.report">Contact</a></li>
          </ul>
        </div>

        <div className="foot-cta">
          {isPro && <button className="btn btn-q" onClick={() => onNav("billing")}>Manage plan</button>}
          {showUpgrade && <button className="btn" onClick={() => onNav("plans")}>Go Pro</button>}
          <div className="row">
            {signedIn
              ? <button className="btn btn-q btn-sm" onClick={onSignOut}>Sign out</button>
              : <>
                  <button className="btn btn-q btn-sm" onClick={() => onSignIn("login")}>Log in</button>
                  <button className="btn btn-sm" onClick={() => onSignIn("signup")}>Sign up</button>
                </>}
          </div>
          {isPro && <small>Pro{periodEnd ? ` · renews ${periodEnd}` : ""}</small>}
        </div>
      </div>

      <div className="foot-legal">
        <p>
          Underline is a publication, not a registered investment adviser or broker-dealer. Briefs are
          impersonal research about a company's quarter, written by an AI model from that company's own
          SEC filing. IPO reads are lifted from the prospectus with no model. Nothing here is investment advice or a recommendation to buy or sell any security,
          no issuer pays for coverage, and investing carries risk of loss including your whole stake.
          Talk to a licensed financial advisor before you act on any of it.
        </p>
        <span className="copy">© {new Date().getFullYear()} Underline</span>
      </div>
    </footer>
  );
}
