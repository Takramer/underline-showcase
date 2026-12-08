// Letter grades for a brief's scorecard total.
//
// `tone` is what the brief page puts on <html data-tone>, so the whole page
// takes the color of its own verdict. Bands: green holds through B, ochre
// through C, red for D and F.
// ⚠️ The label describes THE QUARTER, never an action. It used to read
// "Strong Buy" / "Buy" / "Weak Buy" / "Caution" / "Extreme Caution" — a
// recommendation to trade a named security, printed for money, on every brief,
// while the footer three inches below said Underline gives no recommendations.
// Whichever of those two a reader believed, the other one was a
// misrepresentation, and the contradiction is what a claim would be built on.
//
// A letter grade on a company's quarter is analysis and is fine. "Strong Buy"
// is advice. Keep every label in this table a statement about the three months
// the brief covers; if a new label would answer "what should I do", it is the
// wrong label.
//
// Lives in lib/ so the browser (src/lib/companies.js re-exports it) and the
// Worker (worker/seo.js) read one table.

export function getGrade(s) {
  if (s>=95) return {g:"A+",label:"Exceptional quarter", c:"var(--pos)",  tone:"up"};
  if (s>=90) return {g:"A", label:"Exceptional quarter", c:"var(--pos)",  tone:"up"};
  if (s>=87) return {g:"A−",label:"Strong quarter",      c:"var(--pos)",  tone:"up"};
  if (s>=83) return {g:"B+",label:"Strong quarter",      c:"var(--pos)",  tone:"up"};
  if (s>=77) return {g:"B", label:"Solid quarter",       c:"var(--pos)",  tone:"up"};
  if (s>=73) return {g:"B−",label:"Solid quarter",       c:"var(--pos)",  tone:"up"};
  if (s>=70) return {g:"C+",label:"Mixed quarter",       c:"var(--warn)", tone:"warn"};
  if (s>=65) return {g:"C", label:"Mixed quarter",       c:"var(--warn)", tone:"warn"};
  if (s>=60) return {g:"C−",label:"Mixed quarter",       c:"var(--warn)", tone:"warn"};
  if (s>=57) return {g:"D+",label:"Weak quarter",        c:"var(--neg)",  tone:"down"};
  if (s>=50) return {g:"D", label:"Weak quarter",        c:"var(--neg)",  tone:"down"};
  if (s>=47) return {g:"D−",label:"Weak quarter",        c:"var(--neg)",  tone:"down"};
  return       {g:"F", label:"Deteriorating quarter",    c:"var(--neg)",  tone:"down"};
}
