import { useState } from "react";
import { supabase, isValidEmail, authMagicLink, authGoogle } from "../lib/api.js";
import { Modal, GoogleG } from "./ui.jsx";
import Icon from "./Icon.jsx";
import { PLANS } from "../../lib/plans.js";

// Why the modal opened decides its title and its one line of pitch. The form
// is the same for all three: a first email creates the account, a known one
// signs in.
const INTENTS = {
  signup: {
    title: "Create a free account",
    why: `Free gives you ${PLANS.free.briefs} briefs a quarter, a watchlist of ${PLANS.free.watch} companies and your last ${PLANS.free.archive} briefs kept. Already have an account? The same link signs you in.`,
  },
  login: { title: "Log in", why: null },
  pro: { title: "Sign in to go Pro", why: "Pro belongs to an account. You'll come back to the plans page." },
};

export default function AuthModal({ intent = "signup", onClose, onNav }) {
  const copy = INTENTS[intent] || INTENTS.signup;
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    setError(null);
    if (!isValidEmail(email)) { setError("Enter a valid email address."); return; }
    setLoading(true);
    try {
      const { error } = await authMagicLink(email);
      if (error) throw error;
      setSent(true);
    } catch (e) { setError(e?.message || "Something went wrong."); }
    finally { setLoading(false); }
  };

  const google = async () => {
    setError(null);
    setLoading(true); // shared busy flag — blocks double-firing the OAuth redirect
    try { const { error } = await authGoogle(); if (error) throw error; }
    catch (e) { setError(e?.message || "Google sign-in failed."); setLoading(false); }
    // on success the browser is navigating to Google — stay disabled
  };

  return (
    <Modal title={sent ? "Check your inbox" : copy.title} onClose={onClose} maxWidth={400}>
      <div className="modal-body">
        {!supabase ? (
          <p className="muted" style={{ lineHeight: 1.6 }}>Accounts aren't configured on this deployment yet.</p>
        ) : sent ? (
          <div className="notice notice-signal">
            We sent a sign-in link to <strong>{email}</strong>. Open it in this browser: the link only
            finishes signing in where you asked for it. You can close this window.
          </div>
        ) : (
          <>
            {copy.why && <p>{copy.why}</p>}
            <button className="btn btn-q btn-block" style={{ textTransform: "none", letterSpacing: 0, fontSize: 13 }} onClick={google} disabled={loading}>
              <GoogleG /> Continue with Google
            </button>
            <div className="auth-or" style={{ display: "flex", alignItems: "center", gap: 12, margin: "18px 0" }}>
              <div style={{ flex: 1, height: 1, background: "var(--line)" }} />
              <span className="faint" style={{ fontSize: "var(--fs-2xs)", letterSpacing: ".12em", textTransform: "uppercase" }}>or</span>
              <div style={{ flex: 1, height: 1, background: "var(--line)" }} />
            </div>
            <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
              <label className="field-label" htmlFor="auth-email">Email</label>
              <input
                id="auth-email" className="input" type="email" value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" inputMode="email"
                autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="send"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "auth-error" : undefined}
              />
              <div className="faint" style={{ fontSize: "var(--fs-2xs)", marginTop: 6 }}>No password to remember. We'll email you a link that signs you in once.</div>
              {error && <div id="auth-error" role="alert" style={{ fontSize: 12, color: "var(--neg)", marginTop: 12, lineHeight: 1.5 }}>{error}</div>}
              <button type="submit" className="btn btn-block" style={{ marginTop: 18 }} disabled={loading}>
                {loading ? <>Sending <Icon name="working" className="micon-busy" /></> : "Email me a link"}
              </button>
              {/* An account is created on this click, so what that means has to
                  be reachable from here — not only from a footer the modal covers. */}
              <div className="faint" style={{ fontSize: "var(--fs-2xs)", marginTop: 12, lineHeight: 1.5 }}>
                By continuing you agree to our{" "}
                <button type="button" className="linkish" onClick={() => { onClose(); onNav?.("legal"); }}>
                  privacy notice and terms
                </button>. We ask for an email and nothing else.
              </div>
            </form>
          </>
        )}
      </div>
    </Modal>
  );
}
