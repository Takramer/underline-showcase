// The plans table and its questions, as data. PlansView renders them, and
// worker/seo.js writes the same words into the /plans page's HTML for readers
// and crawlers that run no script, so the two cannot say different things.

import { PLANS, FIRST_YEAR } from "./plans.js";

// [label, sub, free, pro]
export const GROUPS = [
  ["Briefs", [
    ["Briefs you can generate", "A brief is one company, one quarter, built from that quarter's filing.", `${PLANS.free.briefs} a\u00a0quarter`, `${PLANS.pro.briefs} a\u00a0quarter`],
    ["The Top Five", "The five largest US companies, briefed by us each quarter.", "Included, free", "Included, free"],
    ["Failed generations", "If the filing can't be found or the brief can't be built.", "Never charged", "Never charged"],
    ["Quarters you can reach back to", `As far as SEC filings go, which starts in ${FIRST_YEAR}. The plan does not cut that shorter.`, `${FIRST_YEAR} onward`, `${FIRST_YEAR} onward`],
    ["Briefs kept in your archive", null, `Last ${PLANS.free.archive}`, `Last ${PLANS.pro.archive}`],
  ]],
  ["Inside a brief", [
    ["The written brief", "Signal, financials, segments, risks, management, news, and the scorecard.", "Included", "Included"],
    ["Forward outlook", "Guidance against consensus, and questions for the call.", "Included", "Included"],
    ["The Setup", "Three scenarios for next quarter, what would confirm each one, and what would move the grade.", "Pro only", "Included"],
    ["Hindsight", "Grades, revenue and what the stock did since each brief.", "This quarter only", "Six quarters"],
    ["Save any brief as a PDF", null, "No", "Yes"],
  ]],
  ["IPO filings", [
    ["The loss, line by line", "How much of an S‑1's headline loss is an accounting mark rather than cash, from the filing's own income statement.", "Included", "Included", true],
    ["Balance sheet, commitments and footnotes", "The capitalization table before and after the offering, payments due by year, and the filing's own sentences on debt, lock-ups and control.", "Pro only", "Included", true],
    ["Amendment redline", "Every figure and risk factor that changed between one S-1 filing and the next.", "Pro only", "Included", true],
  ]],
  ["Following companies", [
    ["Watchlist size", null, `Up to ${PLANS.free.watch}`, "Unlimited"],
    ["Briefs generated for you", "A brief waiting the morning after anything on your watchlist reports.", "No", "Auto\u00admatic"],
    ["Earnings calendar", "Free shows the week in front of you; Pro opens the four weeks either side.", "This week", "Nine weeks"],
  ]],
  ["Billing", [
    ["How you are charged", "Every three months, or once a year.", "Not charged", null],
    ["Cancelling", "Through Stripe's own portal. You keep access to the end of the period you paid for.", "Nothing to cancel", "Any time"],
    ["Payment handled by", null, "—", "Stripe"],
  ]],
];

export const FAQ = [
  [`Why ${PLANS.pro.briefs} and not unlimited?`,
    `Because a brief costs us money every time. Unlimited would mean charging more or writing worse ones. ${PLANS.pro.briefs} a quarter is four new companies a week for a whole season, and any brief already written, like the Top Five, is free to read and doesn't count.`],
  ["What happens if a brief fails?",
    "Nothing is deducted. The count only moves once a filing has been located and the brief has been written. A ticker that doesn't exist, a quarter the company never filed, or an outage on our side all cost you nothing."],
  ["Do you cover companies outside the US?",
    "Only if they file with the SEC, since that filing is what a brief is built from. Plenty of foreign companies do, because they list here too. A company traded only in London or Tokyo doesn't, so we can't cover it."],
  ["Is this investment advice?",
    "No. A brief describes what a company reported and grades the quarter. It doesn't tell you what to buy, and the grade is a read on the quarter rather than a price target."],
];
