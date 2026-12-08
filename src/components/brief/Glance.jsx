import { Panel, GradeRow, MoneyRows, DollarRow, CashRows, WatchRows, moneyTop } from "./charts.jsx";

// The Glance: one screen that says what happened this quarter and whether it
// was good. It is one panel of rows under the headline, not the Full brief
// folded shut: the grade on its scale, revenue and profit against a year ago,
// where each revenue dollar went, cash in against cash out, and what the next
// filing settles. Nine figures at most are set as text (two amounts with
// their changes, the cents kept, cash in and out, one threshold and today's
// level against it); the rest, the score included, is drawn. A row with
// nothing to draw is left out.

export default function Glance({ score, lines, model }) {
  const { pairs, strip, cash } = model;
  const period = pairs[0]?.period || "";
  // Revenue and the bottom line: net income, or operating income where the brief has no net figure.
  const profit = pairs.find((p) => /^netIncome/i.test(p.key)) || pairs.find((p) => /^(operatingIncome|opIncome)$/i.test(p.key));
  const money = [pairs[0], profit].filter((p, i, a) => p && a.indexOf(p) === i);
  // One watch, with today's level under its bar: the first claim the next filing settles. Full lists them all.
  const watch = model.watch.filter((w) => w.op !== "guide").slice(0, 1);
  return (
    <Panel>
      <GradeRow score={score} lines={lines} />
      <MoneyRows rows={money} period={period} />
      {strip && <DollarRow strip={strip} />}
      {cash && <CashRows cash={cash} period={period} scale={moneyTop(money)} />}
      <WatchRows items={watch} />
    </Panel>
  );
}
