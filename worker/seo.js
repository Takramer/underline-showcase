// What a request sees before any script runs.
//
// Every app page is the same index.html; React reads the URL and draws the
// view. That left every URL with the home page's title, description,
// canonical and text in its raw HTML. Google renders JavaScript and mostly
// recovered. Nearly everything else does not: GPTBot, OAI-SearchBot,
// ClaudeBot, PerplexityBot, link unfurlers and reader modes read the raw
// HTML only (Vercel/MERJ crawl-log study, Dec 2024), so to them every brief
// was the home page.
//
// This module decides, per path, what the raw HTML says:
//   - title, description, canonical, Open Graph and Twitter tags
//   - structured data (JSON-LD) that matches what the page shows
//   - the text inside #root, which React replaces on mount
//   - a noindex tag where there is nothing to index
//
// A brief's text is the cached brief, gated exactly as an anonymous reader is
// sent it (gateReport(report, false)), so the HTML never holds a Pro section
// and never says anything the rendered page does not. A brief that has not
// been built gets noindex and the plain shell; it is never generated here.
//
// The pure parts (route resolution, the HTML strings, the JSON-LD) take plain
// data and are checked by worker/selfcheck.js. HTMLRewriter is used only in
// rewritePage(), which runs inside the Worker.

import { SITE, PAGES, briefTitle, briefDescription, leadSentence, clip, finFigures } from '../lib/pages.js';
import { getGrade } from '../lib/grades.js';
import { GROUPS, FAQ } from '../lib/plancopy.js';
import { PLANS, PRICE, TICKER_RE, yearOk } from '../lib/plans.js';
import { gateReport } from '../lib/gate.js';
import { CACHE_VERSION, cacheKey } from '../lib/reportcache.js';
import { S1_VERSION } from '../lib/s1.js';
import { getServiceClient } from '../lib/supabase.js';

const ORG = `${SITE}/#org`;
const OG_IMAGE = `${SITE}/og.png`;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// JSON inside a <script> block: "</script>" in a string would end the block.
const ldJson = (graph) => JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');

// ─── Routes ─────────────────────────────────────────────────────────────────

const STATIC = Object.fromEntries(Object.entries(PAGES).filter(([, p]) => p.path).map(([name, p]) => [p.path, name]));

/** pathname → { kind: 'page', view } | { kind: 'brief', ticker, quarter, year } | { kind: 'ipo', cik } | null */
export function resolveRoute(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (STATIC[path]) return { kind: 'page', view: STATIC[path] };
  const ipo = /^\/ipo\/(\d{1,10})$/.exec(path);
  if (ipo) return { kind: 'ipo', cik: String(parseInt(ipo[1], 10)) };
  const m = /^\/brief\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
  if (m) {
    let ticker;
    try { ticker = decodeURIComponent(m[1]).toUpperCase(); } catch { return null; }
    const quarter = m[2].toUpperCase();
    const year = parseInt(m[3], 10);
    if (TICKER_RE.test(ticker) && /^Q[1-4]$/.test(quarter) && yearOk(year)) return { kind: 'brief', ticker, quarter, year };
  }
  return null;
}

const briefPath = (r) => `/brief/${encodeURIComponent(r.ticker)}/${r.quarter}/${r.year}`;

// ─── Reading the shared cache ───────────────────────────────────────────────
// Through the same service client every endpoint uses (lib/supabase.js),
// with a hard timeout. A first version called PostgREST itself, reading
// SUPABASE_URL and the service key raw from the Worker's env; on the live
// Worker every read came back unknown while /api/reports, on this client,
// worked. The client reads both through cleanKey(), which strips the paste
// artefacts this project has shipped before (a line break inside a key), and
// is the path already proven on this host. A slow or absent
// database must never hold up the page, so every failure is `undefined`
// (unknown) and the caller falls back to the generic page; only a clean
// empty answer is `null`.

async function query(db, build, ms = 1500) {
  if (!db) return undefined;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ error: { message: 'timeout' } }), ms); });
  try {
    const { data, error } = await Promise.race([build(db.from('report_cache')), late]);
    return error ? undefined : data;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The cached brief as an anonymous reader gets it, null if none, undefined if unknown. */
export async function cachedBrief(db, route) {
  const rows = await query(db, (t) => t.select('data, created_at').eq('id', cacheKey(route.ticker, route.quarter, route.year)).limit(1));
  if (rows === undefined) return undefined;
  const row = rows[0];
  // The app serves only the current version (getCachedReport); an older row
  // is a cache miss there, so it is one here too.
  if (!row?.data || row.data._v !== CACHE_VERSION) return null;
  return { report: gateReport(row.data, false), at: row.created_at };
}

/** The newest cached S-1 reading for a CIK: company and filing only. */
export async function cachedReading(db, cik) {
  const rows = await query(db, (t) => t.select('created_at, company:data->company, filing:data->filing')
    .like('id', `s1-${cik}-%-v${S1_VERSION}`).order('created_at', { ascending: false }).limit(1));
  if (rows === undefined) return undefined;
  return rows[0]?.company?.name ? rows[0] : null;
}

/** Every brief and reading the cache can serve now, for the sitemap. */
export async function cachedUrls(db) {
  const [briefs, readings] = await Promise.all([
    query(db, (t) => t.select('id, created_at, v:data->>_v').filter('id', 'match', '^[A-Z0-9.-]+-Q[1-4]-[0-9]{4}$')
      .order('created_at', { ascending: false }).limit(5000), 4000),
    query(db, (t) => t.select('id, created_at').like('id', `s1-%-v${S1_VERSION}`)
      .order('created_at', { ascending: false }).limit(2000), 4000),
  ]);
  if (briefs === undefined && readings === undefined) return undefined;
  const out = [];
  for (const r of briefs || []) {
    if (Number(r.v) !== CACHE_VERSION) continue;
    const m = /^(.+)-(Q[1-4])-(\d{4})$/.exec(r.id);
    if (m) out.push({ loc: briefPath({ ticker: m[1], quarter: m[2], year: m[3] }), lastmod: r.created_at });
  }
  const seen = new Set();
  for (const r of readings || []) {
    const cik = /^s1-(\d+)-/.exec(r.id)?.[1];
    if (!cik || seen.has(cik)) continue; // newest first, so the first is the current amendment
    seen.add(cik);
    out.push({ loc: `/ipo/${cik}`, lastmod: r.created_at });
  }
  return out;
}

// ─── Sitemap ────────────────────────────────────────────────────────────────
// No <priority> or <changefreq>: Google ignores both. <lastmod> only where it
// is the real time the content was written (Google uses it only when it is
// "consistently and verifiably accurate"), so the static pages carry none.

export function sitemapXml(extra = []) {
  const urls = Object.values(PAGES).filter((p) => p.path && p.index !== false).map((p) => ({ loc: p.path }));
  const iso = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
  const rows = [...urls, ...extra].map((u) => {
    const lm = u.lastmod && iso(u.lastmod);
    return `  <url><loc>${esc(SITE + (u.loc === '/' ? '/' : u.loc))}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ''}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`;
}

// ─── Structured data ────────────────────────────────────────────────────────

const organization = {
  '@type': 'Organization', '@id': ORG, name: 'Underline', url: `${SITE}/`,
  logo: `${SITE}/icon-512.png`, email: 'contact@underline.report',
};
const website = { '@type': 'WebSite', '@id': `${SITE}/#site`, url: `${SITE}/`, name: 'Underline', publisher: { '@id': ORG } };

const crumbs = (items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: SITE + path })),
});

// FAQPage is deliberately absent. Google stopped showing FAQ rich results in
// May 2026, and the old block listed a question the plans page did not show,
// which is structured data that does not match the page.
function pageGraph(view) {
  const page = PAGES[view];
  const url = SITE + (page.path === '/' ? '/' : page.path);
  const graph = [organization, website];
  if (view === 'home' || view === 'plans') {
    graph.push({
      '@type': 'WebApplication', name: 'Underline', url: `${SITE}/`, applicationCategory: 'FinanceApplication', operatingSystem: 'Web',
      description: 'Earnings briefs on US-listed companies, one quarter at a time, built from that quarter\'s own SEC filing, with every figure traceable to the filing.',
      publisher: { '@id': ORG },
      offers: [
        { '@type': 'Offer', name: 'Free', price: '0', priceCurrency: 'USD', description: `${PLANS.free.briefs} briefs a quarter, the Top Five, a watchlist of ${PLANS.free.watch} and this week's earnings calendar.` },
        { '@type': 'Offer', name: 'Pro, quarterly', price: String(PRICE.quarter), priceCurrency: 'USD', description: `${PLANS.pro.briefs} briefs a quarter, The Setup, six quarters of Hindsight, PDF export, an unlimited watchlist and briefs run the morning after a holding reports.` },
        { '@type': 'Offer', name: 'Pro, yearly', price: String(PRICE.year), priceCurrency: 'USD', description: 'The Pro plan billed once a year.' },
      ],
    });
  }
  if (view !== 'home') {
    graph.push({ '@type': 'WebPage', '@id': url, url, name: page.title, description: page.description, isPartOf: { '@id': `${SITE}/#site` } });
    graph.push(crumbs([['Underline', '/'], [page.title.replace(/ — Underline$/, ''), page.path]]));
  }
  return graph;
}

const toIso = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? undefined : d.toISOString(); };

function briefGraph(report, at) {
  const url = SITE + briefPath(report);
  const published = toIso(report.generatedAt) || toIso(at);
  return [organization, website, {
    '@type': ['Article', 'Report'],
    '@id': `${url}#brief`,
    headline: clip(leadSentence(report.summary) || briefTitle(report), 110),
    name: briefTitle(report).replace(/ — Underline$/, ''),
    description: briefDescription(report),
    url, mainEntityOfPage: url,
    image: OG_IMAGE,
    inLanguage: 'en-US',
    datePublished: published,
    dateModified: toIso(at) || published,
    // An organization, not a person: no human analyst wrote this, and
    // inventing one is what Google's guidance calls deception.
    author: { '@id': ORG },
    publisher: { '@id': ORG },
    about: { '@type': 'Corporation', name: report.company || report.ticker, tickerSymbol: report.ticker },
    ...(report.source?.url ? { isBasedOn: report.source.url } : {}),
    creditText: 'Written by a language model from the company\'s SEC filing and checked against it before publication.',
  }, crumbs([['Underline', '/'], ['Briefs', '/archive'], [`${report.ticker} ${report.quarter} ${report.year}`, briefPath(report)]])];
}

function readingGraph(reading, cik) {
  const url = `${SITE}/ipo/${cik}`;
  const name = reading.company.name;
  return [organization, website, {
    '@type': 'WebPage', '@id': url, url,
    name: `${name} ${reading.filing?.form || 'S-1'}`,
    description: readingDescription(reading),
    isPartOf: { '@id': `${SITE}/#site` },
    about: { '@type': 'Corporation', name, ...(reading.company.ticker ? { tickerSymbol: reading.company.ticker } : {}) },
    ...(reading.filing?.url ? { isBasedOn: reading.filing.url } : {}),
    dateModified: toIso(reading.created_at),
  }, crumbs([['Underline', '/'], ['IPO filings', '/ipo'], [name, `/ipo/${cik}`]])];
}

const readingDescription = (reading) => clip(`${reading.company.name}'s ${reading.filing?.form || 'S-1'} on SEC EDGAR, read from the prospectus itself: how much of the headline loss is an accounting mark, what the offer values the company at, and what changed between amendments.`);

// ─── The text inside #root ──────────────────────────────────────────────────
// Short, plain HTML styled by the .ul-static block in index.html. It is what a
// reader without JavaScript gets, so it says the true thing first.

const p = (t) => `<p>${esc(t)}</p>`;
const small = (t) => `<p><small>${t}</small></p>`;
const NOT_ADVICE = 'A brief describes what a company reported and grades the quarter. It is not investment advice, and the grade is a read on the quarter rather than a price target.';
const link = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
const nav = `<p><small>${link('/', 'Underline')} · ${link('/calendar', 'Earnings calendar')} · ${link('/ipo', 'IPO filings')} · ${link('/method', 'How a brief is built')} · ${link('/plans', 'Plans')}</small></p>`;

const SHELLS = {
  calendar: () => `<h1>Earnings calendar</h1>${p(PAGES.calendar.description)}${p('Each row is a company and the day it reports, marked before the open or after the close. Once its 10-Q or 10-K reaches the SEC, a brief can be built from it in about a minute. Free shows the week in front of you; Pro opens the four weeks either side.')}`,
  ipo: () => `<h1>IPO filings</h1>${p('A company going public files an S-1 (or an F-1 from abroad) with the SEC. Underline lists the newest registrations on EDGAR and reads each one from its own tables and footnotes.')}${p('The reading sets side by side what a prospectus prints apart: how much of a headline loss is a change in the fair value of the company\'s own notes rather than cash, what the price range values the company at, and which figures changed between one amendment and the next. Every figure is the filer\'s; no model writes any of it.')}`,
  method: () => `<h1>How a brief is built</h1>${p('The filing comes first. A model writes the prose, and a check holds every figure in it to the filing before you read it.')}
<h2>Every figure starts in the filing</h2>${p('A brief is one company and one quarter. Underline locates that quarter\'s 10-Q, or the 10-K that closes it, on SEC EDGAR. Revenue, margins, earnings per share, cash and free cash flow come from the XBRL data filed with it, each labelled with the period it covers. Guidance comes only from the earnings release the company filed on an 8-K; if there is none, the brief says "Not provided".')}
<h2>Some sections are measured, not written</h2>${p('A brief has seven sections: The quarter, The numbers, The business, What\'s next, Risks and red flags, The market, and Read further. The statements, key figures, valuation multiples, standing against other filers, guidance against results, flagged 8-K items, insider trades, risk language, what changed since the last filing, the company\'s other SEC filings, the price move, short interest, analyst targets and headlines are computed from source data. No model writes them.')}
<h2>What the model writes</h2>${p('The signal, segment notes, key risks, management signals, the forward outlook and the scorecard are written by a Claude model from Anthropic. It may not invent a number or a name, and news headlines are never written by the model.')}
<h2>The check every brief passes</h2>${p('Every money figure must be stated in the source or follow from two source numbers. Segment names must appear in the filing. Guidance is blocked when no earnings release was found. A brief that fails is written again once; anything that still fails is removed. The check stops invention; it does not make the analysis correct.')}
<h2>How the grade works</h2>${p('Five lines are graded out of 100: revenue quality, margin trajectory, the balance sheet, management credibility and forward visibility. The total maps to a letter from A+ to F that describes the quarter. Some lines are capped by arithmetic, such as inventory growing much faster than revenue. A grade is never recomputed, and it is not a recommendation.')}`,
  plans: () => {
    const rows = GROUPS.map(([group, items]) => `<h2>${esc(group)}</h2><ul>${items.map(([label, sub, free, pro]) => `<li><strong>${esc(label)}</strong>: Free, ${esc(free)}; Pro, ${esc(pro ?? 'every three months or once a year')}.${sub ? ` ${esc(sub)}` : ''}</li>`).join('')}</ul>`).join('');
    const faq = FAQ.map(([q, a]) => `<h3>${esc(q)}</h3>${p(a)}`).join('');
    return `<h1>Two plans</h1>${p(`Free is ${PLANS.free.briefs} briefs a quarter, and it does not expire. Pro is ${PLANS.pro.briefs} a quarter for $${PRICE.quarter}, or $${PRICE.year} a year.`)}${rows}<h2>Before you decide</h2>${faq}`;
  },
  legal: () => `<h1>Disclosures, terms and privacy</h1>${p('Underline is a publication. It writes about companies, not to you. Nothing in a brief is investment advice, and nobody outside our subscribers pays to be covered.')}${p('Underline asks for an email address to sign in and keeps the briefs you asked for. The full terms and privacy notice load with the page.')}${p('Contact: contact@underline.report')}`,
  archive: () => `<h1>Archive</h1>${p('The briefs you have generated, kept in your browser and, when you are signed in, in your account.')}`,
  watchlist: () => `<h1>Watchlist</h1>${p('The companies you follow. On Pro, a brief is waiting the morning after any of them reports.')}`,
  billing: () => `<h1>Billing</h1>${p('Your plan, what is left of this quarter\'s briefs, and the Stripe portal.')}`,
};

/** #root for a static view; null keeps index.html's home shell. */
export function pageBody(view) {
  const make = SHELLS[view];
  return make ? `<main class="ul-static">${make()}${small(esc(NOT_ADVICE))}${nav}</main>` : null;
}

export function briefBody(report, at) {
  const g = getGrade(report.score ?? report.scorecard?.total ?? 0);
  const fin = finFigures(report);
  const head = leadSentence(report.summary);
  const rest = String(report.summary || '').slice(head.length).trim();
  const list = (items) => `<ul>${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;
  const fw = report.forwardOutlook;
  const parts = [
    small(`${esc(report.company || report.ticker)} (${esc(report.ticker)}) · ${esc(report.quarter)} ${esc(report.year)} earnings brief${report.generatedAt ? ` · written ${esc(report.generatedAt)}` : ''}`),
    `<h1>${esc(head || briefTitle(report))}</h1>`,
    rest ? p(rest) : '',
    fin.length ? `<h2>Key financials</h2><table><thead><tr><th>Figure</th><th>Period</th><th>Reported</th><th>Year on year</th></tr></thead><tbody>${fin.map((f) => `<tr><th>${esc(f.label)}</th><td>${esc(f.note || '')}</td><td>${esc(f.value)}</td><td>${esc(f.change || '—')}</td></tr>`).join('')}</tbody></table>` : '',
    report.financialsNote ? p(report.financialsNote) : '',
    `<h2>Grade: ${esc(g.g)}, ${esc(report.score ?? report.scorecard?.total)} of 100 (${esc(g.label.toLowerCase())})</h2>`,
    report.scorecard?.breakdown?.length ? list(report.scorecard.breakdown.map((d) => `${d.label}: ${d.score}${d.reason ? `, ${d.reason}` : ''}`)) : '',
    p('The grade describes this quarter, not the stock. It is not a recommendation.'),
    report.segmentHighlights?.length ? `<h2>Segments</h2>${list(report.segmentHighlights.map((x) => `${x.name}: ${x.value}${x.change ? ` (${x.change})` : ''}. ${x.note || ''}`.trim()))}` : '',
    report.filings && (report.filings.events?.length || report.filings.families?.length)
      ? `<h2>Other SEC filings in the quarter</h2><ul>${[
          ...report.filings.events.map((e) => `<li>${esc(e.date)}: ${esc(e.labels.join('; '))} (8-K Item${e.items.length > 1 ? 's' : ''} ${esc(e.items.join(', '))}). ${e.quotes.map((q) => `“${esc(q.text)}” `).join('')}${link(e.url, 'Read the 8-K')}</li>`),
          ...report.filings.families.map((r) => `<li>${esc(r.label)}: ${r.count} (${esc(r.forms.join(', '))}), latest ${esc(r.latest.date)}. ${link(r.latest.url, 'Read the latest')}</li>`),
        ].join('')}</ul>`
      : '',
    report.keyRisks?.length ? `<h2>Key risks</h2>${list(report.keyRisks.map((r) => `${r.severity ? `${r.severity}: ` : ''}${r.text}`))}` : '',
    report.managementSignals?.length ? `<h2>Management signals</h2>${list(report.managementSignals)}` : '',
    fw?.consensusView || fw?.catalysts?.length ? `<h2>Forward outlook</h2>${fw.consensusView ? p(fw.consensusView) : ''}${fw.catalysts?.length ? list(fw.catalysts) : ''}` : '',
    report.deepDiveRecs?.length ? `<h2>Where to read further</h2>${list(report.deepDiveRecs.map((d) => `${d.form} · ${d.section}: ${d.reason}`))}` : '',
    report.source?.url
      ? `<h2>Source</h2><p>Built from ${esc(report.company || report.ticker)}'s ${esc(report.source.form)}${report.source.period ? ` for the period ended ${esc(report.source.period)}` : ''}${report.source.filed ? `, filed ${esc(report.source.filed)}` : ''}. ${link(report.source.url, 'Read the filing on SEC EDGAR')}.</p>`
      : p('Built from the company\'s own filing with the SEC.'),
    small(`The figures come from the filing. The prose is a language model's reading of it, checked against the filing before publication; the check blocks invented figures and does not catch a wrong conclusion. ${link('/method', 'How a brief is built')}. ${esc(NOT_ADVICE)}`),
    nav,
  ];
  return `<main class="ul-static">${parts.filter(Boolean).join('\n')}</main>`;
}

function readingBody(reading, cik) {
  const f = reading.filing || {};
  return `<main class="ul-static"><h1>${esc(reading.company.name)}: ${esc(f.form || 'S-1')}</h1>${p(readingDescription(reading))}${f.url ? `<p>${link(f.url, `Read the ${f.form || 'filing'}${f.filed ? ` filed ${f.filed}` : ''} on SEC EDGAR`)}.</p>` : ''}${small(`Every figure on this page is the filer's own, lifted from the prospectus. No model writes any of it. ${link('/ipo', 'More IPO filings')}.`)}${nav}</main>`;
}

// ─── Per-request decision ───────────────────────────────────────────────────

/**
 * What the HTML for this path should say. Returns null for a path that is not
 * an app page. Never throws: anything unknown falls back to the view's own
 * generic metadata. `db` is the service client; the self-check passes its own.
 */
export async function pageMeta(pathname, db = getServiceClient()) {
  const route = resolveRoute(pathname);
  if (!route) return null;

  if (route.kind === 'page') {
    const page = PAGES[route.view];
    return {
      title: page.title, description: page.description,
      canonical: SITE + (page.path === '/' ? '/' : page.path),
      noindex: page.index === false,
      ld: ldJson(pageGraph(route.view)),
      body: pageBody(route.view),
    };
  }

  if (route.kind === 'brief') {
    const canonical = SITE + briefPath(route);
    const hit = await cachedBrief(db, route);
    if (hit?.report) {
      return {
        title: briefTitle(hit.report), description: briefDescription(hit.report), canonical, type: 'article',
        ld: ldJson(briefGraph(hit.report, hit.at)),
        body: briefBody(hit.report, hit.at),
      };
    }
    const title = briefTitle({ ticker: route.ticker, quarter: route.quarter, year: route.year });
    return {
      title, canonical,
      description: `An earnings brief on ${route.ticker}'s ${route.quarter} ${route.year} quarter, built from its SEC filing.`,
      // Known absent: nothing to index, and the app will say so. Unknown (the
      // database did not answer): leave it indexable rather than drop a real
      // brief from search because of one slow read.
      noindex: hit === null,
      body: `<main class="ul-static"><h1>${esc(route.ticker)} ${esc(route.quarter)} ${esc(route.year)}</h1>${p(hit === null ? 'No brief has been built for this quarter yet. Open Underline to build one from the filing.' : 'An earnings brief built from the company\'s SEC filing.')}${nav}</main>`,
    };
  }

  // route.kind === 'ipo'
  const canonical = `${SITE}/ipo/${route.cik}`;
  const reading = await cachedReading(db, route.cik);
  if (reading) {
    return {
      title: `${reading.company.name} ${reading.filing?.form || 'S-1'} — Underline`,
      description: readingDescription(reading), canonical,
      ld: ldJson(readingGraph(reading, route.cik)),
      body: readingBody(reading, route.cik),
    };
  }
  return { title: PAGES.ipo.title, description: PAGES.ipo.description, canonical, body: pageBody('ipo') };
}

// ─── The rewrite (Workers runtime only) ─────────────────────────────────────

export const BEACON = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "0b7453a836604fa6b1a5c93d4a6fa220"}'></script>`;

export function rewritePage(response, meta) {
  const set = (attr, value) => ({ element(el) { el.setAttribute(attr, value); } });
  let rw = new HTMLRewriter()
    .on('title', { element(el) { el.setInnerContent(meta.title); } })
    .on('meta[name="description"]', set('content', meta.description))
    .on('meta[property="og:title"]', set('content', meta.title))
    .on('meta[property="og:description"]', set('content', meta.description))
    .on('meta[property="og:url"]', set('content', meta.canonical))
    .on('meta[property="og:type"]', set('content', meta.type || 'website'))
    .on('meta[name="twitter:title"]', set('content', meta.title))
    .on('meta[name="twitter:description"]', set('content', meta.description))
    .on('head', {
      element(el) {
        el.append(`<link rel="canonical" href="${esc(meta.canonical)}" />`, { html: true });
        if (meta.noindex) el.append('<meta name="robots" content="noindex" />', { html: true });
      },
    })
    // Cloudflare Web Analytics: no cookie, no fingerprint, token public by
    // design. Injected here, not in index.html, because the site is
    // registered for this Worker's hostname only; on the Vercel host the
    // beacon is refused (CORS) on every page view.
    .on('body', { element(el) { el.append(BEACON, { html: true }); } });
  if (meta.ld) rw = rw.on('script#ld', { element(el) { el.setInnerContent(meta.ld, { html: true }); } });
  if (meta.body) rw = rw.on('#root', { element(el) { el.setInnerContent(meta.body, { html: true }); } });
  const out = rw.transform(response);
  const res = new Response(out.body, out);
  // The HTML now varies by path and by what the cache holds; never let an
  // intermediary keep one path's copy for another.
  res.headers.set('cache-control', 'no-cache');
  if (meta.noindex) res.headers.set('x-robots-tag', 'noindex');
  return res;
}
