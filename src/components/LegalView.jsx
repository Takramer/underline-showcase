// Disclosures, terms, privacy, and how to reach a human. There was none of
// this: the app took an email address and a card and said nothing about
// either. Stripe expects a merchant to publish terms and a contact route, and
// a paying user looks for them before handing anything over.
//
// Plain English on purpose. It describes what the code actually does — the
// tables in `reports` / `portfolio` / `subscriptions`, the third parties the
// app calls (the brief pipeline and the calendar's Yahoo prices), the deletion
// endpoint, the verification pass. Keep it true when the code changes. A term
// that stops being true is worse than no term: it is a written
// misrepresentation with a date on it.
//
// ⚠️ OPERATOR IS A NATURAL PERSON. Every liability clause below caps a
// *contract* claim. A tort claim, a securities claim, or a statutory claim
// goes at the person named here. Forming an LLC and changing this one line
// removes more personal exposure than every clause in this file put together.
// See ../../../LEGAL_POSTURE.md §7 item 1 (workspace root).
//
// ponytail: not lawyer-reviewed, and it makes no claim to be. It is an honest
// description of the system plus the standard consumer-SaaS liability
// architecture; before real revenue it wants a solicitor's eye — particularly
// the publisher's-exclusion position in Disclosures §1.

import { PLANS, PRICE, KEEP_REPORTS } from "../../lib/plans.js";

const OPERATOR = "Thomas Kramer";
// The arbitration seat, the small-claims court, and the venue for anything
// that escapes arbitration. Change it only if the operator moves.
const STATE = "North Carolina";
const CONTACT = "contact@underline.report";
const UPDATED = "23 November 2026";

// The securities document. Underline publishes analysis of named companies for
// money, which is the exact activity the Investment Advisers Act regulates —
// so what keeps it lawful is the publisher's exclusion, and what keeps the
// exclusion available is everything in §1 and §2 staying true. Impersonal,
// same brief to everyone, quarterly cadence set by the filing calendar, and
// nobody paying for coverage. Break any of those and this section is fiction.
const DISCLOSURES = [
  ["Underline is a publication, not an adviser", [
    `${OPERATOR} is not registered as an investment adviser or a broker-dealer with the SEC, with any state securities regulator, or with FINRA, and Underline is not operated as one.`,
    "Underline publishes impersonal research about public companies. Every brief is written about a company's quarter, not about you. It is the same brief for every reader — generated once, cached, and served to anyone who asks for it. It is not tailored to your finances, your holdings, your goals, or your risk tolerance, and Underline does not know any of them.",
    "A brief is not investment advice, not a recommendation, not a solicitation or offer to buy or sell any security, and not an assessment that any security is suitable for you. The letter grade describes how the company performed in the three months the brief covers. It is not a price target, not a buy or sell instruction, and not a credit rating of any kind.",
    "Talk to a licensed financial advisor who knows your circumstances before you act on anything you read here.",
  ]],
  ["Who pays for what", [
    "Subscribers pay for Underline. Nobody else does.",
    "No company, promoter, shareholder, or investor-relations firm pays anything to be covered, to be covered favourably, or to appear in the Top Five — and none ever will. There is no sponsored coverage, no paid placement, and no advertising anywhere in the product.",
    "There are no affiliate arrangements with any broker, exchange, or data provider. Underline earns nothing when you trade, so it has no reason to want you to trade.",
    `${OPERATOR} personally invests and may hold positions in companies Underline covers. He receives nothing from anyone for their coverage, the ticker and quarter are chosen by you or by the filing calendar, and every figure in a brief is checked against the company's own filing before it is printed.`,
  ]],
  ["A brief is written by an AI model", [
    "The measured sections — key financials, peer standing, insider activity, risk-language history, the analyst snapshot — come straight from source data and are not generated. The written sections are a large language model's reading of the filing.",
    "Every brief is checked before you see it: money figures must be stated in the source filing or derivable from two figures that are, segment names must appear in the filing's own segment note, and guidance is blocked unless the company published an earnings release. What fails is stripped rather than printed.",
    "That check stops invention. It does not make the analysis correct. A model can read a real number and draw a wrong conclusion from it, and no automated check catches that. Every brief points you at the exact filing sections it was built from — check anything you plan to act on.",
  ]],
  ["Where the numbers come from, and how they can be wrong", [
    "Financials come from the company's own XBRL filings with the SEC. Prices, estimates, ratings and news come from Financial Modeling Prep, Finnhub, Alpha Vantage and FRED. Macro data comes from the Federal Reserve. Short interest comes from FINRA. Closing prices around an earnings release, the closing price behind a brief's valuation multiples, and the calendar's last trade prices used to hide stocks under $5, come from Yahoo Finance.",
    "All of it is supplied by third parties, as is. It can be late, revised, restated, incomplete, or simply wrong, and a data slice that fails is marked missing rather than guessed at. Nobody in that chain — including Underline — warrants that any figure is accurate.",
    "Estimates and price targets are other analysts' opinions, reproduced. They are not Underline's view and they are frequently wrong.",
  ]],
  ["Investing loses money", [
    "Buying shares in a public company carries a substantial risk of loss, including the loss of everything you put in. A good quarter is not a good investment, and a company can report an exceptional quarter and fall the next day.",
    "Past performance does not indicate future results. Nothing in a brief is a prediction, a projection, or a promise of any return.",
    "Only invest money you can afford to lose entirely.",
  ]],
  ["Eligibility", [
    "Underline is for people 18 or over. It is published from the United States, covers US-listed companies filing with the SEC, and is not directed at any jurisdiction where publishing it would require a licence or registration that is not held. Whether reading or paying for it is lawful where you are is your call to make.",
  ]],
];

const TERMS = [
  ["Who you are agreeing with", [
    `Underline is built and run by ${OPERATOR}, one person, working alone. There is no company and no support team. These terms are an agreement between you and him.`,
    "You must be at least 18 to hold an account. One account per person.",
  ]],
  ["What you're buying", [
    `Pro is $${PRICE.quarter} every three months, or $${PRICE.year} a year, charged by Stripe. Billing is quarterly because earnings are. Prices are exclusive of sales tax, which is added at checkout where it applies.`,
    `Pro includes ${PLANS.pro.briefs} briefs a quarter. It is not unlimited, and the plans page says so — a brief costs real money each time it is written.`,
    "Cancel whenever you like, through Stripe's portal. You keep Pro until the end of the period you have already paid for. We do not refund part-periods, and cancelling doesn't delete anything.",
    "If a brief can't be built, nothing is deducted from your allowance and you are not charged for it.",
  ]],
  ["What a brief is, and isn't", [
    "A brief is analysis of one company's quarter, built from that company's own filing with the SEC and written by an AI model. The full position is in the Disclosures above, and it governs: a brief is impersonal research, not investment advice, not a recommendation, and not a solicitation to buy or sell anything.",
    "Source data can be wrong, late, or missing, and a model can misread a filing. Check anything that matters against the filing itself — every brief points you at the exact sections.",
  ]],
  ["Using the service", [
    "Don't script it, resell or republish the briefs, or try to get round the rate limits — they exist because each brief has a real cost, not to be annoying. Don't share an account, don't scrape the site, and don't use it for anything unlawful.",
    "We can suspend an account that does. If we do it without cause, you get the rest of your period back.",
    "The code, design, name and brief templates belong to Underline. A brief is licensed to you to read, print and quote from with attribution — not to republish whole or to resell.",
  ]],
  ["The service is provided as it is", [
    "UNDERLINE IS PROVIDED “AS IS” AND “AS AVAILABLE”, WITHOUT WARRANTY OF ANY KIND. To the fullest extent the law allows, all warranties are disclaimed — express, implied and statutory, including merchantability, fitness for a particular purpose, title and non-infringement.",
    "There is no promise that the site will be up, that any brief will be accurate or complete, that a defect will be fixed, or that reading Underline will make or save you money. One person maintains this. It will sometimes be down and it will sometimes be wrong.",
  ]],
  ["Limits on what can be claimed", [
    "No liability for investment losses. Underline is not liable for any investment loss, missed gain, tax, or decision you made after reading a brief — however caused.",
    "No indirect damages. Not liable for indirect, incidental, special, consequential, exemplary or punitive damages, or for lost profits, lost opportunity or lost data, under any theory.",
    "A cap on everything else. Total liability for all claims taken together will not exceed the greater of what you paid Underline in the twelve months before the claim arose, or one hundred US dollars. For a free account, that is US$100.",
    `These limits are an essential part of the deal. Underline costs $${PRICE.quarter} a quarter; it is not priced to insure a portfolio and nothing about it suggests otherwise. They apply even if a remedy fails of its essential purpose.`,
    "What is not excluded: fraud, fraudulent misrepresentation, wilful misconduct, death or personal injury caused by negligence, and anything else the law forbids limiting. Nothing here waives, or purports to waive, any right you have under the federal securities laws or any state securities law that cannot lawfully be waived. Where a jurisdiction disallows one of these exclusions, it applies as far as it may and the rest stands.",
  ]],
  ["You cover claims your own conduct causes", [
    "You will defend and indemnify Underline against any third-party claim, loss or expense (including reasonable legal fees) arising from your investment decisions, your republishing or reselling of a brief, or your use of Underline in breach of these terms or of any law.",
  ]],
  ["Disputes — arbitration and class-action waiver", [
    "Read this. It affects how a dispute gets resolved and it gives up your right to a court and to a jury.",
    `Talk first: email ${CONTACT} describing the dispute and give it 30 days. Most things end here.`,
    `Anything unresolved after that is settled by final and binding individual arbitration, administered by the American Arbitration Association under its Consumer Arbitration Rules, before one arbitrator, seated in ${STATE} or held remotely at your election. The Federal Arbitration Act governs this section.`,
    "Either of us can bring a qualifying individual claim in small-claims court instead.",
    "No class actions. Claims may be brought only in your individual capacity, never as a plaintiff or class member in any class, collective, consolidated or representative proceeding, and the arbitrator may not consolidate claims. If that waiver is held unenforceable for a particular claim, that claim alone proceeds in court and the rest of this section survives. A court, not an arbitrator, decides whether this paragraph is enforceable.",
    `You can opt out. Email ${CONTACT} with the subject line ARBITRATION OPT-OUT within 30 days of first accepting these terms, from the address on your account. It costs nothing and changes nothing else.`,
    "Any claim must be brought within one year of arising, or it is barred — except where the law requires longer.",
  ]],
  ["Governing law", [
    `These terms are governed by the law of the State of ${STATE}, without regard to its conflict-of-laws rules, and by US federal law. Anything not sent to arbitration is brought exclusively in the state or federal courts there, and both of us consent to that.`,
    "Nothing here removes a protection of the consumer law where you live that cannot be removed by agreement.",
  ]],
  ["Changes, and the rest", [
    "If we change what a plan includes or what it costs, that takes effect at your next renewal, not mid-period, and we'll email you first. A material change to these terms is posted here with a new date.",
    "If part of these terms is unenforceable it is narrowed or severed and the rest stands. Not enforcing something is not giving it up. You may not assign this agreement; Underline may assign it to a successor. The disclosures, these terms and the privacy notice are the whole agreement between us.",
    `Questions, disputes, anything at all: ${CONTACT}.`,
  ]],
];

const PRIVACY = [
  ["What we keep", [
    "Your email address, if you make an account. It is how you sign in, and it is the only thing we ask for — there is no password, no name, no phone number.",
    "The briefs you generate, and the companies you follow. Both are stored against your account, or against a random id in your browser if you never sign in.",
    "Whether you have a Pro subscription, and when it renews.",
    "Server logs of requests, kept by Vercel, which include your IP address. We also count generated briefs against your IP so the free tier can't be reset with a fresh browser.",
  ]],
  ["What we never see", [
    "Your card. Stripe collects and holds payment details; Underline receives a customer reference and a subscription status, and nothing else.",
    "Your password. There isn't one. Signing in is a one-time link emailed to you, or Google.",
    "Anything about your actual holdings. A watchlist is a list of tickers you asked us to watch — we don't know whether you own any of them, and we don't ask.",
  ]],
  ["Who else touches your data", [
    "Supabase — hosts the database and sends the sign-in emails.",
    "Cloudflare — serves the site and most of the API.",
    "Vercel — writes briefs, reads S-1 filings and runs the morning watchlist job.",
    "Stripe — payments, only if you subscribe.",
    "Anthropic — writes the brief. The prompt contains the company's public filing, never anything about you.",
    "SEC EDGAR, FINRA, Financial Modeling Prep, Finnhub, Alpha Vantage and FRED — the data a brief is built from. These are asked about companies, never about you.",
    "Yahoo Finance — closing prices around each earnings release and on each filing date (for valuation multiples), and last trade prices for the calendar's under-$5 filter. It is asked about tickers, never about you.",
  ]],
  ["Why we hold it, and for how long", [
    "Your email exists so you can sign in. Your briefs and watchlist exist so the app can show them back to you. Billing identifiers exist so a subscription can start and stop. IP counts exist so one person can't run up the bill for everyone.",
    "Under the UK and EU GDPR that is performance of a contract for the account and the billing, and legitimate interests for the rate-limit counts and server logs — keeping a free tier standing. Nothing is used for profiling, automated decisions with legal effect, or marketing.",
    `Everything is kept until you delete it. Briefs cap at ${KEEP_REPORTS} per account and the oldest roll off after that. Rate-limit counters can hold your IP address; we delete each one about 90 days after its latest limit period began. Stripe keeps its own record of payments, because tax law requires it.`,
  ]],
  ["Where it is processed", [
    "Underline runs in the United States and every processor above stores data there. If you read it from the UK, the EU or anywhere else, your data is transferred to and processed in the US under the standard contractual clauses those processors publish.",
  ]],
  ["What we don't do", [
    "No advertising and no trackers. Visits are counted with Cloudflare Web Analytics, which sets no cookie and does not fingerprint your browser; it records the page, the referring site, and your browser and country, never who you are.",
    "We don't sell your data and we don't share it for cross-context behavioural advertising, as California defines both, and we haven't in the last twelve months. There is nothing for a Global Privacy Control signal to switch off.",
    "There is no cookie on this site that follows you anywhere else. Your sign-in session is stored in your browser; clearing site data signs you out.",
  ]],
  ["Deleting it, and your rights", [
    "Billing and usage has a Delete everything button. It removes your briefs, your watchlist and your account, and cancels any live subscription first so nothing keeps charging.",
    "It happens immediately and it cannot be undone. Stripe keeps its own record of payments already made, because it has to.",
    "If you are in the UK, the EU, California or anywhere else with statutory data rights, that button is the access, portability and erasure rights in working form — no fee, no delay, and using it never degrades what you get. For anything it doesn't cover, email us and it's done inside 30 days. You can also complain to your data protection authority, or in California to the Attorney General.",
    "If there is ever a breach affecting your data, you will be told by email without undue delay, and inside any deadline the law sets.",
  ]],
  ["Children", [
    "Underline is not for anyone under 18 and accounts are not knowingly created for them. If you believe a child has an account, email us and it will be removed.",
  ]],
  ["Changes and contact", [
    `If this notice changes in a way that affects what is collected or who receives it, it is posted here with a new date before it takes effect. Anything unclear, or you'd rather ask a person: ${CONTACT}.`,
  ]],
];

function Doc({ title, lede, sections, id }) {
  return (
    <section id={id} style={{ marginTop: 34 }}>
      <div className="rule-head"><h2>{title}</h2></div>
      <p className="lede" style={{ maxWidth: "62ch", marginTop: 14 }}>{lede}</p>
      {sections.map(([heading, points]) => (
        <div key={heading} style={{ marginTop: 26 }}>
          <h3 style={{ fontSize: 15, marginBottom: 10 }}>{heading}</h3>
          <ul className="reads" style={{ maxWidth: "70ch" }}>
            {points.map((p) => (
              <li key={p} style={{ display: "block", padding: "8px 0" }}>{p}</li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

export default function LegalView() {
  return (
    <div className="wrap">
      <div className="page-head">
        <div className="ph-row">
          <div>
            <h1>Disclosures, terms and privacy</h1>
            <p>What Underline is, what you are buying, and what we keep. Last updated {UPDATED}.</p>
          </div>
        </div>
      </div>

      <Doc
        id="disclosures"
        title="Disclosures"
        lede="Underline is a publication. It writes about companies, not to you — nothing in a brief is investment advice, and nobody outside our subscribers pays us a penny."
        sections={DISCLOSURES}
      />

      <Doc
        id="terms"
        title="Terms"
        lede="The short version: a brief describes a quarter, it is not advice, if we can't build one you aren't charged for it, and disputes go to individual arbitration rather than to court."
        sections={TERMS}
      />

      <Doc
        id="privacy"
        title="Privacy"
        lede="Underline asks for as little as it can get away with: an email address to sign in, and the briefs you asked us to write. That's the whole list."
        sections={PRIVACY}
      />

      <section style={{ marginTop: 34, marginBottom: 40 }}>
        <div className="rule-head"><h2>Contact</h2></div>
        <p className="lede" style={{ maxWidth: "62ch", marginTop: 14 }}>
          One address, read by a person: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>. Billing problems,
          a brief that looks wrong, a privacy request, or a company we can't find — all of it goes here.
        </p>
      </section>
    </div>
  );
}
