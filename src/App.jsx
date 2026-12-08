import { useState, useEffect, useRef, Component } from "react";
import { flushSync } from "react-dom";
import {
  supabase, authSignOut, takeAuthReturn,
  loadReports, saveReports, loadPortfolio, savePortfolio, getClientId,
  loadCacheOwner, saveCacheOwner, rotateClientId,
  apiGetReports, apiSaveReport, apiGetPortfolio, apiAddTicker, apiRemoveTicker,
  apiBillingStatus, apiCheckout, apiBillingPortal, apiMarket, fetchRealReport, fetchCachedReport,
  apiDeleteAccount,
} from "./lib/api.js";
import { normalizeReport, getGrade } from "./lib/companies.js";
import { defaultQuarter } from "../lib/quarters.js";
import { PLANS, KEEP_REPORTS } from "../lib/plans.js";
import { pathFor, parsePath, matchesBrief, ipoPath } from "./lib/routes.js";
import { SITE, PAGES, briefTitle, briefDescription } from "../lib/pages.js";
import AppHeader from "./components/AppHeader.jsx";
import SiteFooter from "./components/SiteFooter.jsx";
import { Toaster, toast } from "sonner";
import { createPortal } from "react-dom";
import HomeView from "./components/HomeView.jsx";
import ReportView from "./components/ReportView.jsx";
import ArchiveView from "./components/ArchiveView.jsx";
import WatchlistView from "./components/WatchlistView.jsx";
import CalendarView from "./components/CalendarView.jsx";
import IpoView from "./components/IpoView.jsx";
import PlansView from "./components/PlansView.jsx";
import BillingView from "./components/BillingView.jsx";
import DunningNotice from "./components/DunningNotice.jsx";
import LegalView from "./components/LegalView.jsx";
import MethodView from "./components/MethodView.jsx";
import AuthModal from "./components/AuthModal.jsx";
import Icon from "./components/Icon.jsx";

// Last line of defense: a malformed report must not white-screen the app.
class ErrorBoundary extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="wrap" style={{ paddingTop: 40 }}>
        <div className="notice notice-err" role="alert">
          <div>
            <div style={{ fontWeight: 700, marginBottom: 3 }}>Something went wrong rendering this view.</div>
            <div>{String(this.state.err?.message || this.state.err)}</div>
            <button className="btn btn-q" style={{ marginTop: 12 }} onClick={() => { this.setState({ err: null }); this.props.onReset(); }}>
              <Icon name="arrowLeft" />Back to home
            </button>
          </div>
        </div>
      </div>
    );
  }
}

// Sets (or creates) one tag in <head>. The Worker writes these into the HTML
// for the URL a visitor lands on; this keeps them true as the reader moves
// between views without a reload.
function headTag(selector, make, attr, value) {
  let el = document.head.querySelector(selector);
  if (value == null) { el?.remove(); return; }
  if (!el) { el = make(); document.head.appendChild(el); }
  el.setAttribute(attr, value);
}
const linkTag = (rel) => () => Object.assign(document.createElement("link"), { rel });
const metaTag = (name) => () => Object.assign(document.createElement("meta"), { name });


const DARK_QUERY = "(prefers-color-scheme: dark)";
const readThemePref = () => {
  try { const t = localStorage.getItem("ul-theme"); return t === "light" || t === "dark" ? t : "system"; }
  catch { return "system"; }
};

// Swap the palette as one step. With View Transitions the page cross-fades as
// a single image; without, transitions are held off for the frame, or every
// hover fade on the page would run at once at its own speed.
function paintTheme(theme) {
  const root = document.documentElement;
  if (root.dataset.theme === theme) return;
  const set = () => {
    root.classList.add("theme-shift");
    root.dataset.theme = theme;
    document.querySelectorAll('meta[name="theme-color"]')
      .forEach((m) => { m.content = theme === "dark" ? "#0E0E0E" : "#F3EDE0"; }); // --canvas, as in theme.js
    void root.offsetWidth; // flush styles while transitions are off
    root.classList.remove("theme-shift");
  };
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!document.startViewTransition || still || document.hidden) return set();
  root.classList.add("vt-theme");
  document.startViewTransition(set).finished.finally(() => root.classList.remove("vt-theme"));
}

export default function App() {
  // Views come from the URL now, so a reload, a bookmark and a shared link all
  // land where they should. `pendingBrief` is the /brief/… identifiers waiting
  // to be resolved into a report — see the resolver effect below.
  const [{ view, pendingBrief, ipoCik }, setRoute] = useState(() => {
    const { view, brief, cik } = parsePath(window.location.pathname);
    return { view, pendingBrief: brief, ipoCik: cik || null };
  });
  const [reports, setReports] = useState(() => loadReports());
  const [current, setCurrent] = useState(null);
  const [randomPick, setRandomPick] = useState(null);
  const [portfolio, setPortfolio] = useState(() => loadPortfolio());
  const [clientId] = useState(getClientId);
  const [session, setSession] = useState(null);
  // Hydrate waits for the stored session, so its first run sees the real
  // identity instead of treating a signed-in user's cache as anonymous work.
  const [authReady, setAuthReady] = useState(!supabase);
  const [cacheOwner] = useState(loadCacheOwner);
  // false, or why the sign-in modal is open: "signup" | "login" | "pro".
  const [authOpen, setAuthOpen] = useState(false);
  // Dev only: /?plan=pro paints the app as a subscriber sees it, without a
  // Stripe round trip. import.meta.env.DEV is a build-time false in
  // production, so this branch is not in the shipped bundle.
  const [billing, setBilling] = useState(() => (
    import.meta.env.DEV && new URLSearchParams(window.location.search).get("plan") === "pro"
      ? { devPreview: true, plan: "quarterly", remaining: 38, limit: 50, periodEnd: new Date(Date.now() + 41 * 864e5).toISOString() }
      : null
  ));
  const [billingErr, setBillingErr] = useState(null);
  const [themePref, setThemePref] = useState(readThemePref);
  const [systemDark, setSystemDark] = useState(() => !!window.matchMedia?.(DARK_QUERY).matches);
  const theme = themePref === "system" ? (systemDark ? "dark" : "light") : themePref;
  // One /api/market fetch feeds shell tone and HomeView's market panel.
  // Home used to call the same endpoint again on every home paint.
  const [market, setMarket] = useState(null);
  const marketTone = market?.tone || null;
  // Penny stocks (last price under $5) stay off the calendar unless asked for.
  const [showPennies, setShowPennies] = useState(() => {
    try { return localStorage.getItem("ul-pennies") === "show"; } catch { return false; }
  });
  // null idle · "busy" · an error string. Only the open brief can be rebuilding.
  const [rebuild, setRebuild] = useState(null);
  const mainRef = useRef(null);
  const painted = useRef(false);

  const token = session?.access_token || null;
  const userId = session?.user?.id || null;
  // Boolean, not the truthy-string this used to evaluate to — it is passed
  // straight into `disabled` and `aria-*` props, which want a real boolean.
  const isPro = !!billing?.plan && billing.plan !== "free";
  // Lapsed subscriber inside the 21-day legacy window: the server serves their
  // briefs ungated, so the report VIEW renders as Pro. Quotas, caps and the
  // plans page still read the real (free) plan — the window widens the view
  // of existing briefs, nothing else.
  const legacyView = !!billing?.legacyUntil && new Date(billing.legacyUntil).getTime() > Date.now();
  const caps = isPro ? PLANS.pro : PLANS.free;
  // Go Pro is offered to a signed-in free reader only, and only once billing
  // has answered — before that a paying user would see it flash on every load.
  const showUpgrade = !!session && !!billing && !isPro;

  // ── theme ───────────────────────────────────────────────────────────────
  // What persists is the preference, not the theme it resolved to. Writing the
  // resolved theme back on every load (the old behaviour) froze whatever the
  // OS said on the first visit, so a reader on System never followed it again.
  useEffect(() => {
    const mq = window.matchMedia?.(DARK_QUERY);
    if (!mq) return;
    const onChange = (e) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  useEffect(() => { paintTheme(theme); }, [theme]);
  const chooseTheme = (pref) => {
    setThemePref(pref);
    document.querySelector('meta[name="color-scheme"]')
      ?.setAttribute("content", pref === "system" ? "light dark" : pref);
    try {
      if (pref === "system") localStorage.removeItem("ul-theme");
      else localStorage.setItem("ul-theme", pref);
    } catch {}
  };

  useEffect(() => {
    try { localStorage.setItem("ul-pennies", showPennies ? "show" : "hide"); } catch {}
  }, [showPennies]);

  // ── tone ────────────────────────────────────────────────────────────────
  // The whole surface takes one accent: the market's last full quarter, and a
  // brief's own grade while you are reading one. If the feed can't be read the
  // shell stays on the neutral tone rather than inventing a direction.
  useEffect(() => {
    let alive = true;
    apiMarket().then((m) => { if (alive && m) setMarket(m); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const tone = view === "report" && current ? getGrade(current.score).tone : (marketTone || "flat");
    document.documentElement.dataset.tone = tone;
    try { localStorage.setItem("ul-tone", tone); } catch {}
  }, [view, current, marketTone]);

  // data-plan drives the print PDF gate (:root[data-plan]). No CSS/JS reads
  // data-auth or .when-pro/.when-free — those leftovers were removed.
  // The legacy window is a view of briefs the reader already has, and Save as
  // PDF follows that view. Leaving data-plan on the real (free) plan printed
  // the upsell under a button that promised the brief.
  useEffect(() => {
    document.documentElement.dataset.plan = (isPro || legacyView) ? "pro" : "free";
  }, [isPro, legacyView]);

  // SPA view switches are invisible to assistive tech without this. The
  // canonical moves with the title: now that views have their own URLs, a
  // canonical frozen at "/" would tell every crawler they are all the home
  // page — the exact duplicate-content problem real URLs are meant to solve.
  useEffect(() => {
    const page = PAGES[view] || PAGES.home;
    document.title = view === "report" && current ? briefTitle(current) : page.title;
    headTag('link[rel="canonical"]', linkTag("canonical"), "href", SITE + (view === "ipo" ? ipoPath(ipoCik) : pathFor(view, current)));
    headTag('meta[name="description"]', metaTag("description"), "content",
      view === "report" && current ? briefDescription(current) : page.description || PAGES.home.description);
    // A brief's robots tag is the Worker's call: it alone knows whether the
    // shared cache holds that brief. Every other view decides here.
    if (view !== "report") headTag('meta[name="robots"]', metaTag("robots"), "content", page.index === false ? "noindex" : null);
    // Not on first paint: focus placed in <main> on load makes Tab start
    // there and reach the navigation last.
    if (painted.current) mainRef.current?.focus({ preventScroll: true });
    painted.current = true;
  }, [view, current, ipoCik]);

  const reportsRef = useRef(reports);     reportsRef.current = reports;
  const portfolioRef = useRef(portfolio); portfolioRef.current = portfolio;
  const tokenRef = useRef(token);         tokenRef.current = token;
  const prevUserRef = useRef("__init__");
  const cacheOwnerRef = useRef(cacheOwner);

  useEffect(() => { saveReports(reports); }, [reports]);
  useEffect(() => { savePortfolio(portfolio); }, [portfolio]);

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession()
      .then(({ data }) => setSession(data.session))
      .finally(() => setAuthReady(true));
    const { data: sub } = supabase.auth.onAuthStateChange((e, s) => {
      setSession(s);
      if (s) setAuthOpen(false);
      // A sign-in link lands on "/" (the one address Supabase accepts); put
      // the reader back on the page they signed in from.
      if (e === "SIGNED_IN" && window.location.pathname === "/") {
        const back = takeAuthReturn();
        if (back) {
          window.history.replaceState({}, "", back);
          const { view, brief, cik } = parsePath(window.location.pathname);
          setRoute({ view, pendingBrief: brief, ipoCik: cik || null });
        }
      }
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  // Hydrate from Supabase whenever identity changes; migrate local rows up.
  useEffect(() => {
    if (!authReady) return;
    let alive = true;
    const owner = userId || "anon";
    const first = prevUserRef.current === "__init__";
    // A real sign-in from an anonymous session carries the anonymous work up.
    // Switching straight from one account to another carries nothing.
    const justSignedIn = !first && !!userId && prevUserRef.current === null;
    prevUserRef.current = userId;
    // On load, local rows are only re-synced to the owner that wrote them.
    const migrate = first ? cacheOwnerRef.current === owner : justSignedIn;
    // Someone else's cache must not sit in state under this owner's marker
    // (a failed GET below would otherwise keep it there).
    if (first && cacheOwnerRef.current !== owner) {
      setReports([]);
      setPortfolio([]);
    }
    cacheOwnerRef.current = owner;
    saveCacheOwner(owner);
    (async () => {
      const tok = tokenRef.current;
      const [srvReports, srvPortfolio] = await Promise.all([
        apiGetReports(clientId, tok).catch(() => null),
        apiGetPortfolio(clientId, tok).catch(() => null),
      ]);
      if (!alive) return;
      if (Array.isArray(srvReports)) {
        const normalized = srvReports.map(normalizeReport);
        const ids = new Set(normalized.map((r) => r.id));
        const localOnly = migrate
          ? reportsRef.current.filter((r) => r.id && !ids.has(r.id)).map(normalizeReport)
          : [];
        localOnly.forEach((r) => apiSaveReport(clientId, r, tok).catch(() => {}));
        setReports([...localOnly, ...normalized].slice(0, KEEP_REPORTS));
        // localStorage paints first, and a /brief URL can keep that copy.
        // The signed-in GET is gated. Replace the open brief when it is the
        // same one, so a lapsed reader does not keep the full Hindsight.
        if (tok) {
          setCurrent((cur) => {
            if (!cur) return cur;
            return normalized.find((r) => matchesBrief(r, cur)) || cur;
          });
        }
      }
      if (Array.isArray(srvPortfolio)) {
        const set = new Set(srvPortfolio);
        const localOnly = migrate ? portfolioRef.current.filter((t) => !set.has(t)) : [];
        localOnly.forEach((t) => apiAddTicker(clientId, t, tok).catch(() => {}));
        setPortfolio([...srvPortfolio, ...localOnly]);
      }
    })();
    return () => { alive = false; };
  }, [clientId, userId, authReady]);

  // Billing follows the session; after a Stripe redirect the webhook can lag.
  useEffect(() => {
    if (!token) { setBilling((b) => (b?.devPreview ? b : null)); return; }
    let alive = true;
    const returned = new URLSearchParams(window.location.search).has("billing");
    if (returned) {
      // replaceState, not push: Stripe sent them here, so Back should go
      // wherever they were before checkout rather than back to "?billing=".
      // The path goes with it now that /billing is a real URL — dropping only
      // the query would leave the address bar disagreeing with the view.
      window.history.replaceState({}, "", "/billing");
      setView("billing");
    }
    // A failed read leaves `billing` null, which the whole UI reads as Free —
    // and now that PDF export and the calendar range are gated on that, one
    // blip takes paid features off a paying user until they reload. So a normal
    // load gets a second attempt. (After a Stripe return the ladder is longer,
    // because there we are waiting on the webhook, not on a flaky request.)
    const delays = returned ? [0, 2000, 5000, 10000] : [0, 3000];
    const timers = delays.map((d) => setTimeout(() => {
      apiBillingStatus(token).then((b) => {
        if (alive && (b.plan !== "free" || !returned || d === delays[delays.length - 1])) setBilling(b);
      }).catch(() => {});
    }, d));
    return () => { alive = false; timers.forEach(clearTimeout); };
  }, [token]);

  const handleCheckout = async (interval) => {
    if (!token) { setAuthOpen("pro"); return false; }
    setBillingErr(null);
    try {
      const { url } = await apiCheckout(token, interval);
      window.location.href = url;
      return true;
    } catch (e) { setBillingErr(e.message); return false; }
  };
  const handlePortal = async () => {
    setBillingErr(null);
    try {
      const { url } = await apiBillingPortal(token);
      window.location.href = url;
    } catch (e) { setBillingErr(e.message); }
  };

  // Cross-fade view swaps with the browser's own View Transitions. flushSync is
  // the price of admission: the API snapshots the DOM when the callback returns,
  // and React would otherwise still be holding the update. Browsers without the
  // API just switch, which is what happened before.
  const swap = (fn) => {
    if (!document.startViewTransition) return fn();
    document.startViewTransition(() => flushSync(fn));
  };

  // Kept so the existing setView("billing") call sites read the same. Every
  // view change goes through setRoute now, because the view and the pending
  // brief have to move together or a stale /brief/ URL resolves over the top
  // of the view you just switched to.
  const setView = (target) => setRoute({ view: target, pendingBrief: null });

  // pushState first, then render. Skips the push when the URL is already
  // right, so re-clicking the current nav item doesn't stack history entries
  // you then have to press Back through.
  const navigate = (path, apply) => {
    if (window.location.pathname !== path) window.history.pushState({}, "", path);
    swap(apply);
    window.scrollTo({ top: 0 });
  };

  const handleNav = (target) => {
    navigate(pathFor(target), () => {
      setBillingErr(null);
      setView(target);
    });
  };

  // One company's S-1 reading, or back to the list with no CIK.
  const openIpo = (cik) => {
    navigate(ipoPath(cik), () => setRoute({ view: "ipo", pendingBrief: null, ipoCik: cik ? String(parseInt(cik, 10)) : null }));
  };

  const openReport = (r) => {
    navigate(pathFor("report", r), () => {
      setCurrent(r);
      setView("report");
    });
  };

  // Open /brief/T/Q/Y by its identifiers (Archive's free briefs, home's Top
  // Five). The resolver reads the cache and never generates.
  const openBrief = (b) => navigate(pathFor("report", b), () => {
    // Drop a different brief still held, or it paints while this one loads.
    setCurrent((c) => (matchesBrief(c, b) ? c : null));
    setRoute({ view: "report", pendingBrief: b });
  });

  // Back and forward. The listener owns nothing but the URL → state direction;
  // pushState is only ever called by navigate() above.
  useEffect(() => {
    const onPop = () => {
      const { view, brief, cik } = parsePath(window.location.pathname);
      swap(() => setRoute({ view, pendingBrief: brief, ipoCik: cik || null }));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Resolve a /brief/… URL into a report: the one already open, then the local
  // archive, then the server's cache. Never generates — see the `cachedOnly`
  // branch in api/generate-report.js for why. A brief nobody has built yet
  // sends the reader home with the ask prefilled, so generating it stays their
  // decision and their quota.
  useEffect(() => {
    if (!pendingBrief) return;
    const done = () => setRoute((r) => ({ ...r, pendingBrief: null }));

    if (matchesBrief(current, pendingBrief)) return done();

    const local = reports.find((r) => matchesBrief(r, pendingBrief));
    if (local) { setCurrent(local); return done(); }

    let alive = true;
    fetchCachedReport(pendingBrief, token)
      .then((rep) => {
        if (!alive) return;
        setCurrent(normalizeReport(rep));
        done();
      })
      .catch(() => {
        if (!alive) return;
        // Same channel the "surprise me" button uses: lands on home with the
        // ticker, quarter and year filled in and the field focused.
        setRandomPick({ ...pendingBrief, why: "unbuilt" });
        window.history.replaceState({}, "", "/");
        setRoute({ view: "home", pendingBrief: null });
      });
    return () => { alive = false; };
  }, [pendingBrief, reports, current, token]);

  // The server spent (or refused) a brief; ask it for the new count so
  // "briefs left" doesn't stay at whatever it said on page load.
  const refreshBilling = () => {
    if (!token || billing?.devPreview) return;
    apiBillingStatus(token).then(setBilling).catch(() => {});
  };

  const handleGenerate = (report) => {
    refreshBilling();
    const norm = normalizeReport(report);
    // KEEP_REPORTS, matching hydration and what the server actually keeps.
    // Slicing to the free cap here meant a free user's list shrank to 20 on
    // generate and sprang back to 200 on the next reload — and the server
    // deliberately keeps the Pro ceiling for everyone so a downgrade never
    // destroys briefs someone already generated. Trimming local state to a
    // smaller number only lost rows the server still had.
    setReports((prev) => [norm, ...prev.filter((r) => r.id !== norm.id)].slice(0, KEEP_REPORTS));
    apiSaveReport(clientId, norm, token).catch((e) => console.warn("save report failed:", e.message));
    openReport(norm);
  };

  // A brief generated on the free plan is stored without The Setup — the server
  // strips it before it ever reaches the browser — and upgrading doesn't rewrite
  // what is already in the archive. So a Pro reader opening an old brief gets
  // the locked panel, correctly, for a section their plan includes. Rebuilding
  // fetches the full copy; the shared cache means that usually costs nothing.
  const handleRebuild = async () => {
    if (!current || rebuild === "busy") return;
    setRebuild("busy");
    try {
      handleGenerate(await fetchRealReport(current.ticker, current.quarter, current.year, token));
      setRebuild(null);
    } catch (e) {
      setRebuild(e.message || "Could not rebuild this brief.");
    }
  };
  useEffect(() => { setRebuild(null); }, [current?.id]);

  // One toggle for the whole app; the calendar, watchlist and brief all use it.
  //
  // Writes are optimistic. If the server *refuses* one (4xx — e.g. the free
  // watchlist cap, now enforced server-side too) the optimistic change is put
  // back, because state that the server rejected would vanish on the next
  // hydration anyway and look like the app lost it. A network failure is left
  // alone on purpose: localStorage is a working cache, and dropping the user's
  // ticker because the connection blipped is the worse outcome.
  //
  // Each change says what happened in a toast, since the control that made it
  // may be one row among forty.
  // Read through a ref: a toast's Undo runs later, with the list as it is then.
  const watchAdd = (t) => {
    const portfolio = portfolioRef.current;
    if (portfolio.includes(t)) return;
    if (portfolio.length >= caps.watch) {       // free plans stop at the cap
      toast("Free plans follow " + caps.watch + " companies.", { action: { label: "See Pro", onClick: () => handleNav("plans") } });
      return;
    }
    setPortfolio((p) => (p.includes(t) ? p : [...p, t]));
    apiAddTicker(clientId, t, token).catch((e) => {
      console.warn("add ticker failed:", e.message);
      if (!e.rejected) return;
      setPortfolio((p) => p.filter((x) => x !== t));
      toast.error(t + " was not added to your watchlist.");
    });
    toast(t + " is on your watchlist.");
  };
  const handleToggleWatch = (t) => {
    if (!portfolio.includes(t)) return watchAdd(t);
    setPortfolio((p) => p.filter((x) => x !== t));
    apiRemoveTicker(clientId, t, token).catch((e) => {
      console.warn("remove ticker failed:", e.message);
      if (!e.rejected) return;
      setPortfolio((p) => (p.includes(t) ? p : [...p, t]));
      toast.error(t + " was not removed from your watchlist.");
    });
    toast(t + " is off your watchlist.", { action: { label: "Undo", onClick: () => watchAdd(t) } });
  };

  // Erase everything, then land back on a blank app. The reload is the lazy
  // way to be certain nothing survives in memory: state, the Supabase session,
  // and the client id in localStorage all go with the page.
  const handleDeleteAccount = async () => {
    await apiDeleteAccount(clientId, token);
    try { await authSignOut(); } catch {}
    window.location.replace("/");
  };

  // Reload with a fresh anonymous id and an empty cache, the same way account
  // deletion does, so nothing from the signed-in session carries over.
  const handleSignOut = async () => {
    try { await authSignOut(); } catch {}
    rotateClientId();
    window.location.replace("/");
  };

  // The server owns the real count — /api/billing peeks the same rate-limit
  // bucket generate-report charges. null means it could not be read, and the
  // views show "—" rather than a zero nobody has actually spent down to.
  const quotaLeft = billing?.remaining ?? null;
  // The server's own limit wins: it reads the env vars that set the caps, so a
  // raised FREE_TIER_REPORTS_PER_MONTH takes effect without a redeploy of this
  // bundle. caps.briefs is the fallback for a failed read.
  const quotaCap = billing?.limit ?? caps.briefs;

  return (
    <div className="app-shell">
      <a className="skip" href="#main">Skip to content</a>
      <AppHeader
        view={view} onNav={handleNav}
        briefSaved={view === "report" && reports.some((r) => matchesBrief(r, current || pendingBrief))}
        signedIn={!!session} showUpgrade={showUpgrade} email={session?.user?.email}
        onSignIn={(intent) => setAuthOpen(intent || "signup")} onSignOut={handleSignOut}
        theme={theme} themePref={themePref} onTheme={chooseTheme}
        showPennies={showPennies} onPennies={setShowPennies}
      />

      <main id="main" ref={mainRef} tabIndex={-1} style={{ outline: "none" }}>
        <DunningNotice billing={billing} onPortal={handlePortal} onNav={handleNav} />
        <ErrorBoundary onReset={() => handleNav("home")}>
          {view === "home" && (
            <HomeView
              onGenerate={handleGenerate} onQuotaRefused={refreshBilling} reports={reports} onOpenReport={openReport}
              randomPick={randomPick} clearRandom={() => setRandomPick(null)}
              onNav={handleNav} token={token} market={market}
              watchlist={portfolio} onToggleWatch={handleToggleWatch}
              isPro={isPro} quotaLeft={quotaLeft} quotaCap={quotaCap}
              periodEnd={billing?.periodEnd ? new Date(billing.periodEnd).toLocaleDateString("en-US", { month: "long", day: "numeric" }) : null}
              signedIn={!!session} onSignIn={() => setAuthOpen(true)}
              showPennies={showPennies}
              onOpenBrief={openBrief}
            />
          )}
          {view === "report" && current && (
            <ReportView
              report={current} isPro={isPro || legacyView} onNav={handleNav}
              watching={portfolio.includes(current.ticker)} onToggleWatch={handleToggleWatch}
              rebuild={rebuild} onRebuild={handleRebuild}
              signedIn={!!session} onSignIn={() => setAuthOpen("signup")} market={market}
            />
          )}
          {/* Opening a /brief/ URL cold: the report is still being looked up.
              Without this the reader gets a blank page for the round trip. */}
          {view === "report" && !current && (
            <div className="wrap" style={{ paddingTop: 64, textAlign: "center" }}>
              <p style={{ color: "var(--ink-3)" }} role="status">
                {pendingBrief
                  ? `Opening ${pendingBrief.ticker} ${pendingBrief.quarter} ${pendingBrief.year}…`
                  : "Opening brief…"}
              </p>
            </div>
          )}
          {view === "archive" && (
            <ArchiveView
              reports={reports} onOpenReport={openReport} onNav={handleNav}
              watchlist={portfolio} cap={caps.archive} topFive={market?.topFive}
              onOpenBrief={openBrief}
            />
          )}
          {view === "watchlist" && (
            <WatchlistView
              watchlist={portfolio} reports={reports} onToggleWatch={handleToggleWatch}
              onAdd={handleToggleWatch} onNav={handleNav} onOpenReport={openReport}
              cap={isPro ? null : PLANS.free.watch}
            />
          )}
          {view === "calendar" && (
            <CalendarView
              watchlist={portfolio} onToggleWatch={handleToggleWatch} onNav={handleNav}
              token={token} isPro={isPro}
              watchCap={isPro ? null : PLANS.free.watch}
              showPennies={showPennies} onPennies={setShowPennies}
              onAsk={(ticker, date) => {
                // `why` and `date` let home say why it asks for last quarter.
                setRandomPick({ ticker, ...defaultQuarter(), why: "calendar", date });
                handleNav("home");
              }}
            />
          )}
          {view === "ipo" && (
            <IpoView cik={ipoCik} onOpen={openIpo} onNav={handleNav} token={token} />
          )}
          {view === "plans" && (
            <PlansView
              isPro={isPro} signedIn={!!session} onSignUp={() => setAuthOpen("signup")}
              onCheckout={handleCheckout} billingErr={billingErr}
            />
          )}
          {view === "billing" && (
            <BillingView
              session={session} billing={billing} isPro={isPro}
              onPortal={handlePortal} onNav={handleNav} onSignIn={() => setAuthOpen("login")}
              reports={reports} watchlist={portfolio}
              quotaLeft={quotaLeft} quotaCap={quotaCap} billingErr={billingErr}
              onDeleteAccount={handleDeleteAccount}
            />
          )}
          {view === "legal" && <LegalView />}
          {view === "method" && <MethodView onNav={handleNav} />}
        </ErrorBoundary>

        <div className="wrap">
          <SiteFooter
            onNav={handleNav} isPro={isPro} showUpgrade={showUpgrade} signedIn={!!session}
            onSignIn={(intent) => setAuthOpen(intent || "signup")} onSignOut={handleSignOut}
            periodEnd={billing?.periodEnd ? new Date(billing.periodEnd).toLocaleDateString("en-US", { day: "numeric", month: "short" }) : null}
          />
        </div>
      </main>

      {/* One quiet line in the bottom corner, gone in four seconds. Portaled
          to <body>: a live region inside the app's root stops Base UI from
          making the page behind a dialog inert, and Tab then walks out of it. */}
      {createPortal(<Toaster theme={theme} position="bottom-right" duration={4000} offset={20} />, document.body)}
      {authOpen && <AuthModal intent={authOpen} onClose={() => setAuthOpen(false)} onNav={handleNav} />}
    </div>
  );
}
