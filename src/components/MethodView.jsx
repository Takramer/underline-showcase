// How a brief is built. The page a careful reader (and a search engine
// deciding whether to trust a finance page written partly by a model) looks
// for: where each figure comes from, what the model writes and what it is not
// allowed to, the check every brief passes, and what the grade means.
//
// Like LegalView, it describes what the code does. Keep it true when the
// pipeline changes: api/generate-report.js (sources), lib/brief.js (the
// prompt's rules), lib/verify.js (the check), lib/desk.js (grade ceilings).
// worker/seo.js carries a plain-HTML copy of the headings and first lines for
// readers and crawlers without JavaScript; edit both together.

import { NavLink } from "./ui.jsx";

const CONTACT = "contact@underline.report";

const SECTIONS = [
  ["Every figure starts in the filing", [
    "A brief is one company and one quarter. Before a model writes anything, Underline locates that quarter's 10-Q, or the 10-K that closes it, on the SEC's EDGAR system and reads it directly.",
    "Revenue, margins, earnings per share, cash and free cash flow come from the XBRL data filed with it. Each figure carries the period it covers. A three-month figure and a nine-month figure can end on the same day, so a margin is only ever one period's profit over the same period's revenue.",
    "The written context is the filing's own management's discussion and analysis, its segment note, and the earnings release the company filed on an 8-K. Guidance comes only from that release. If the company published none, the brief says “Not provided”.",
  ]],
  ["Some sections are measured, not written", [
    "A brief has seven sections: The quarter, The numbers, The business, What's next, Risks and red flags, The market, and Read further. Each one says under its title who is speaking in it. These parts are computed from source data and drawn as bars or tables; no model writes them. In The numbers: the statements, the key figures, valuation multiples at the close on the filing date, and standing against every US filer for the same period. In What's next: what management guided against what the filing reports. In Risks and red flags: flagged 8-K items, open-market insider trades (grants and option exercises are left out), risk language, what changed since the last filing, and the company's other filings, each 8-K quoted in the filer's own words. In The market: the price move, short interest, analyst targets and headlines.",
    "Two of them are kept out of the model's prompt on purpose. The price move around the release is shown beside the grade to test it, so the grade must not see it. Valuation multiples beside a grade would read as a call on the stock.",
  ]],
  ["What the model writes", [
    "The signal, the notes on segments, key risks, management signals, the forward outlook and the scorecard are written by a Claude model from Anthropic, reading the material above.",
    "Its instructions forbid inventing a number or a name. Segments come from the filer's segment note or are left empty. No company, product or competitor may appear unless the filing names it. News headlines are never written by the model; they come from a news feed with a link to the source, or the section is left out.",
  ]],
  ["The check every brief passes", [
    "A prompt can only ask, so each brief is checked against the exact text the model was given. Every money figure must be stated in the source or follow from two source numbers (a difference, a sum, a ratio, a percentage change). Segment names must appear in the filing. Guidance is blocked when no earnings release was found, and a summary whose revenue direction contradicts the data is blocked.",
    "A brief that fails is written again once with the problems named. Anything that still fails is removed rather than published.",
    "That check stops invention. It does not make the analysis correct. A model can read a real number and draw a wrong conclusion from it. Each brief links the filing it was built from and names the sections worth reading yourself.",
  ]],
  ["How the grade works", [
    "The scorecard grades five lines out of 100: revenue quality, margin trajectory, the balance sheet, management credibility and forward visibility. The total maps to a letter from A+ to F that describes the quarter, from “Exceptional quarter” to “Deteriorating quarter”. The model grades; measured checks on the filing’s own figures (street against GAAP earnings, receivables, inventory, margins, dilution) cap a line, and the total, when the figures do not support a high grade.",
    "Some limits are arithmetic, not judgement. If inventory grows much faster than revenue, or operating margin falls year on year, the line that covers it is capped whatever the model thought.",
    "A grade is a statement about one quarter. It is never recomputed later, and it is not a price target or a recommendation to buy or sell.",
  ]],
  ["One brief per quarter, the same for everyone", [
    "A brief is generated once for each company and quarter, stored, and served to every reader who asks for it. Pro adds sections to the same brief; it does not change what the brief says. Nobody pays to be covered.",
    "Coverage reaches back to 2009, as far as XBRL data goes on EDGAR. A company that does not file with the SEC cannot be covered.",
  ]],
];

export default function MethodView({ onNav }) {
  return (
    <div className="wrap">
      <div className="page-head">
        <div className="ph-row">
          <div>
            <h1>How a brief is built</h1>
            <p>
              The filing comes first. A model writes the prose, and a check holds every figure in it
              to the filing before you read it.
            </p>
          </div>
        </div>
      </div>

      <article className="method">
        {SECTIONS.map(([heading, paras]) => (
          <section key={heading}>
            <h2>{heading}</h2>
            {paras.map((p) => <p key={p}>{p}</p>)}
          </section>
        ))}
        <section>
          <h2>When a brief is wrong</h2>
          <p>
            Write to <a href={`mailto:${CONTACT}`}>{CONTACT}</a> with the company and quarter. A person
            reads it. The terms, the privacy notice and the full disclosures are on
            the <NavLink to="legal" onNav={onNav}>disclosures page</NavLink>.
          </p>
        </section>
      </article>
    </div>
  );
}
