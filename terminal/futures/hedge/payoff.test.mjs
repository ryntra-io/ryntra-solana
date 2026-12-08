import assert from "node:assert/strict";
import test from "node:test";

import { perpAt, perpLeg, perpLegOpen, scenariosOf } from "./model.ts";
import { AXIS_CHARS, AXIS_PAD, axisUsd, betAsBuilt, builtPayoutUsd, endDecided, labelRows, payoffOf } from "./payoff.ts";
import { PAYOFF } from "./payoff-words.ts";

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

/** The value a broken line takes at `price`, from its points: straight between them; at a step, the given end. */
const valueAt = (points, price, end = "first") => {
  const same = points.filter((one) => one.price === price);
  if (same.length) return (end === "first" ? same[0] : same[same.length - 1]).usd;
  const i = points.findIndex((one) => one.price > price);
  const [a, b] = [points[i - 1], points[i]];
  return a.usd + ((b.usd - a.usd) * (price - a.price)) / (b.price - a.price);
};

const LONG = { position: "long", sizeUsd: 1_400, entry: 140, stop: null, liquidation: 110, target: null, entryRate: 0.0005, exitRate: 0.0005, builderBps: 2, closeBps: 2 };
const ABOVE_130 = { asset: "SOL", kind: "above", threshold: { usd: 130 }, touch: false };
const ABOVE_150 = { asset: "SOL", kind: "above", threshold: { usd: 150 }, touch: false };

const longCase = () => {
  const perp = perpLeg(LONG);
  const bet = { question: ABOVE_130, side: "no", mark: 140, stake: 85, wins: 100, approx: false };
  return { perp, bet, chart: payoffOf(perp, bet) };
};

test("the lines are broken left to right, the axis shows the line, the entry and the exit with room on both sides", () => {
  const { perp, chart } = longCase();
  assert.ok(chart);
  const span = 140 - 110;
  assert.ok(near(chart.lo, 110 - span * AXIS_PAD) && near(chart.hi, 140 + span * AXIS_PAD));
  for (const line of [chart.perp, chart.total]) {
    assert.equal(line[0].price, chart.lo);
    assert.equal(line[line.length - 1].price, chart.hi);
    for (let i = 1; i < line.length; i += 1) assert.ok(line[i].price >= line[i - 1].price, "left to right");
  }
  assert.ok(chart.low < 0 && chart.high > 0, "zero is inside the dollar axis");
  for (const point of [...chart.perp, ...chart.total]) assert.ok(point.usd >= chart.low && point.usd <= chart.high);
  assert.deepEqual(chart.marks.map((mark) => [mark.kind, mark.price]), [["entry", 140], ["line", 130], ["liquidation", 110]]);
  // Past the liquidation the perp was closed there: flat.
  assert.ok(near(valueAt(chart.perp, chart.lo), perpAt(perp, 110).usd));
});

test("the step stands exactly at the line, and nowhere else does the floor line leave the perp's slope", () => {
  const { bet, chart } = longCase();
  // A step worth a dollar or more: the bet's payout. (The exit's own is Ryntra's close fee, cents.)
  const steps = chart.total.filter((one, i) => i > 0 && one.price === chart.total[i - 1].price && Math.abs(one.usd - chart.total[i - 1].usd) >= 1);
  assert.equal(steps.length, 1, "one step");
  assert.equal(steps[0].price, 130, "at the line itself");
  const atLine = chart.total.filter((one) => one.price === 130);
  // Under the line the «No» wins (the line itself is not «above»); just over it, it is lost.
  assert.ok(near(atLine[0].usd - atLine[1].usd, bet.wins), "the step is the payout");
  // Parallel on both sides: the gap to the perp is the stake over the line, the payout less the stake under it.
  for (const price of [135, 140, 145, chart.hi]) assert.ok(near(valueAt(chart.total, price) - valueAt(chart.perp, price), -bet.stake), String(price));
  for (const price of [chart.lo, 105, 110, 120, 129]) assert.ok(near(valueAt(chart.total, price) - valueAt(chart.perp, price), bet.wins - bet.stake), String(price));
  assert.equal(chart.pays, "below");
});

test("the figures at the entry, the line and the exit are the outcomes table's", () => {
  const { perp, bet, chart } = longCase();
  const rows = scenariosOf(perp, bet);
  const row = (kind) => rows.find((one) => one.kind === kind);
  for (const [key, kind] of [["entry", "entry"], ["line", "line"], ["exit", "liquidation"]]) {
    assert.ok(near(chart.at[key].perp, row(kind).perp), `${key}: perp`);
    assert.ok(near(chart.at[key].total, row(kind).total), `${key}: total`);
  }
  // And the lines pass through them: the line's figure is the step's winning end.
  assert.ok(near(valueAt(chart.perp, 140), row("entry").perp));
  assert.ok(near(valueAt(chart.total, 140), row("entry").total));
  assert.ok(near(valueAt(chart.total, 130, "first"), row("line").total));
  assert.ok(near(valueAt(chart.total, 110, "first"), row("liquidation").total), "closed at the liquidation itself");
});

test("a short mirrors it: the step at a line over the entry, the bet paying above it", () => {
  const perp = perpLeg({ ...LONG, position: "short", liquidation: 170 });
  const bet = { question: ABOVE_150, side: "yes", mark: 140, stake: 85, wins: 100, approx: false };
  const chart = payoffOf(perp, bet);
  assert.equal(chart.pays, "above");
  assert.equal(chart.edge, ">");
  const steps = chart.total.filter((one, i) => i > 0 && one.price === chart.total[i - 1].price && Math.abs(one.usd - chart.total[i - 1].usd) >= 1);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].price, 150);
  const atLine = chart.total.filter((one) => one.price === 150);
  // At the line itself «above» is not yet true: the lower end first, the payout just over it.
  assert.ok(near(atLine[1].usd - atLine[0].usd, bet.wins));
  for (const price of [chart.lo, 135, 140, 149]) assert.ok(near(valueAt(chart.total, price) - valueAt(chart.perp, price), -bet.stake));
  for (const price of [151, 160, 170, chart.hi]) assert.ok(near(valueAt(chart.total, price) - valueAt(chart.perp, price), bet.wins - bet.stake));
  const rows = scenariosOf(perp, bet);
  assert.ok(near(chart.at.line.total, rows.find((one) => one.kind === "line").total));
  assert.ok(near(chart.at.exit.total, rows.find((one) => one.kind === "liquidation").total));
  // Mirror of the long: the same distances, the other way.
  const long = longCase().chart;
  assert.ok(near(chart.hi - 170, 110 - long.lo));
});

test("a stop nearer than the line, and a target inside the axis: the perp bends there, the floor line steps only at the line", () => {
  const perp = perpLeg({ ...LONG, stop: 135, target: 142 });
  const bet = { question: ABOVE_130, side: "no", mark: 140, stake: 85, wins: 100, approx: false };
  const chart = payoffOf(perp, bet);
  assert.equal(chart.marks[2].kind, "stop");
  assert.ok(near(valueAt(chart.perp, chart.lo), valueAt(chart.perp, 135, "first")), "flat past the stop");
  assert.ok(near(valueAt(chart.perp, chart.hi), perpAt(perp, 142).usd), "flat past the target");
  const big = chart.total.filter((one, i) => i > 0 && one.price === chart.total[i - 1].price && Math.abs(one.usd - chart.total[i - 1].usd) > 1);
  assert.deepEqual(big.map((one) => one.price), [130], "the only step worth a dollar is the bet's");
});

test("no line in dollars, or one a question about any moment already touched — no picture", () => {
  const perp = perpLeg(LONG);
  assert.equal(payoffOf(perp, { question: { asset: "SOL", kind: "above", threshold: { move: -0.05 }, touch: false }, side: "no", mark: 140, stake: 85, wins: 100, approx: false }), null);
  assert.equal(payoffOf(perp, { question: { asset: "SOL", kind: "below", threshold: { usd: 145 }, touch: true }, side: "yes", mark: 140, stake: 85, wins: 100, approx: false }), null);
});

test("names under the axis never cover each other: close ones go to another row, all stay inside", () => {
  // A phone's width: the entry and the line 20 apart, the exit far off.
  const rows = labelRows([{ x: 290, width: 60 }, { x: 270, width: 60 }, { x: 40, width: 80 }], 300);
  assert.notEqual(rows[0].row, rows[1].row);
  assert.equal(rows[2].row, 0);
  for (const [i, width] of [60, 60, 80].entries()) assert.ok(rows[i].left >= 0 && rows[i].left + width <= 300);
  const same = (a, b) => a.row === b.row;
  const boxes = [{ x: 290, width: 60 }, { x: 270, width: 60 }, { x: 40, width: 80 }];
  for (let i = 0; i < 3; i += 1)
    for (let j = i + 1; j < 3; j += 1)
      if (same(rows[i], rows[j])) assert.ok(rows[i].left + boxes[i].width <= rows[j].left || rows[j].left + boxes[j].width <= rows[i].left);
  assert.deepEqual(labelRows([{ x: 50, width: 40 }, { x: 150, width: 40 }], 300).map((one) => one.row), [0, 0], "apart — one row");
});

test("the words: one plain line, below for a long's floor and above for a short's, no promise", () => {
  for (const lang of ["en", "uk"]) {
    const w = PAYOFF[lang];
    const texts = ["<", "≤", ">", "≥"].map((edge) => w.headline(edge, "$130.00", "20:00", "$100.00", "$85.00"));
    for (const text of texts) {
      for (const part of ["$100.00", "$85.00", "20:00", "$130.00"]) assert.ok(text.includes(part), `${lang}: ${text}`);
      assert.ok(!/profit|guarantee|прибут|гарант|поверне|x\d/i.test(text), text);
    }
    assert.equal(new Set(texts).size, 4, `${lang}: four sides, four lines`);
  }
  const en = (edge) => PAYOFF.en.headline(edge, "$130.00", "20:00", "$100.00", "$85.00");
  const uk = (edge) => PAYOFF.uk.headline(edge, "$130.00", "20:00", "$100.00", "$85.00");
  assert.ok(en("<").includes("is below $130.00") && en(">").includes("is above $130.00"));
  assert.ok(en("≤").includes("at or below $130.00") && en("≥").includes("at or above $130.00"));
  assert.ok(uk("<").includes("буде нижче $130.00") && uk(">").includes("буде вище $130.00"));
  assert.ok(uk("≤").includes("не вище $130.00") && uk("≥").includes("не нижче $130.00"));
  assert.ok(uk("<").includes("ставка виплатить $100.00"));
});

test("the headline's side is the chart's edge: a long's «No» on «above» also wins at the line — «at or below»", () => {
  const { chart } = longCase();
  assert.equal(chart.edge, "≤");
  assert.ok(PAYOFF.en.headline(chart.edge, "$130.00", "20:00", "$100.00", "$85.00").includes("at or below $130.00"));
  // A short's «Yes» on «above» wins only past the line: strict.
  const short = payoffOf(perpLeg({ ...LONG, position: "short", liquidation: 170 }), { question: ABOVE_150, side: "yes", mark: 140, stake: 85, wins: 100, approx: false });
  assert.equal(short.edge, ">");
});

test("a line touched on the way pays on the path, not the end: no picture for «touch» or «reach»", () => {
  const perp = perpLeg(LONG);
  const bet = (question, side) => ({ question, side, mark: 140, stake: 85, wins: 100, approx: false });
  const touch = { asset: "SOL", kind: "below", threshold: { usd: 120 }, touch: true };
  const reach = { asset: "SOL", kind: "reach", threshold: { usd: 120 }, touch: true };
  const reachFlag = { asset: "SOL", kind: "reach", threshold: { usd: 120 }, touch: false };
  for (const question of [touch, reach, reachFlag]) {
    assert.equal(endDecided(question), false, JSON.stringify(question));
    for (const side of ["yes", "no"]) assert.equal(payoffOf(perp, bet(question, side)), null, `${question.kind} ${side}`);
  }
  assert.equal(endDecided(ABOVE_130), true);
  assert.equal(endDecided({ asset: "SOL", kind: "below", threshold: { usd: 120 }, touch: false }), true);
  assert.ok(payoffOf(perp, bet({ asset: "SOL", kind: "below", threshold: { usd: 120 }, touch: false }, "yes")));
});

test("once the ticket is built, the picture pays what the Review's row says — the simulation's payout, not the curve's", () => {
  const { perp, bet } = longCase();
  // The curve counted $100.00; the server's simulation found $96.47 (micro-dollars, as text).
  const built = betAsBuilt(bet, "96470000");
  assert.equal(builtPayoutUsd("96470000"), 96.47);
  assert.equal(built.wins, 96.47);
  assert.equal(built.stake, bet.stake);
  assert.equal(built.question, bet.question);
  assert.equal(bet.wins, 100, "the estimate is left as it was");
  const chart = payoffOf(perp, built);
  const atLine = chart.total.filter((one) => one.price === 130);
  assert.ok(near(atLine[0].usd - atLine[1].usd, 96.47), "the step is the built payout");
  assert.ok(near(chart.at.line.total - chart.at.line.perp, 96.47 - 85));
  // Before the ticket is built — or with no figure from it — the estimate stays, the very same object.
  for (const none of [null, undefined, "", "not a number", "-5"]) {
    assert.equal(betAsBuilt(bet, none), bet, String(none));
    assert.equal(builtPayoutUsd(none), null, String(none));
  }
  assert.equal(betAsBuilt(bet, "0").wins, 0, "a payout of nothing is still a figure");
});

test("the dollar axis shortens wide figures and never writes more than its gutter holds", () => {
  const cases = [
    [0, "$0"],
    [0.4, "$0"],
    [42, "+$42"],
    [-310, "−$310"],
    [-9_999, "−$9,999"],
    [10_000, "+$10k"],
    [-15_285, "−$15.3k"],
    [99_949, "+$99.9k"],
    [152_850, "+$153k"],
    [999_950, "+$1M"],
    [1_234_567, "+$1.2M"],
    [-15_300_000, "−$15.3M"],
    [-2_500_000_000, "−$2.5B"],
  ];
  for (const [value, text] of cases) assert.equal(axisUsd(value), text, String(value));
  for (let value = 1; value < 1e12; value *= 1.37) for (const sign of [1, -1]) assert.ok(axisUsd(sign * value).length <= AXIS_CHARS, `${sign * value}: ${axisUsd(sign * value)}`);
  // A position worth a million dollars: every figure the axis can write fits.
  const big = perpLeg({ ...LONG, sizeUsd: 1_000_000 });
  const chart = payoffOf(big, { question: ABOVE_130, side: "no", mark: 140, stake: 60_000, wins: 70_000, approx: false });
  for (const point of [...chart.perp, ...chart.total]) assert.ok(axisUsd(point.usd).length <= AXIS_CHARS, axisUsd(point.usd));
});

/* ------------------------------------------------------------------ no wallet: no Phoenix figures */

test("no wallet: the liquidation estimated from the leverage draws the picture, its exit marked as an estimate", async () => {
  const { liquidationEstimate } = await import("../../../lib/futures-brief/plan.ts");
  // SOL as Phoenix lists it: the first tier 25×, the maintenance half the initial margin; the ticket's 2×.
  const guess = liquidationEstimate("long", 140, 2, 25, 0.5);
  assert.ok(guess !== null && guess > 0 && guess < 140);
  const perp = perpLeg({ ...LONG, liquidation: guess, liquidationApprox: true });
  assert.ok(perp);
  assert.equal(perp.exitKind, "liquidation");
  assert.equal(perp.exitApprox, true);
  const chart = payoffOf(perp, { question: ABOVE_130, side: "no", mark: 140, stake: 85, wins: 100, approx: false });
  assert.ok(chart);
  const exit = chart.marks.find((one) => one.kind === "liquidation");
  assert.ok(exit && exit.approx === true && near(exit.price, guess));
  assert.ok(chart.at.exit, "the estimate's figures stand at the exit");
});

test("Phoenix's own liquidation is no estimate: no «≈» once the server's figure is in", () => {
  const perp = perpLeg(LONG);
  assert.equal(perp.exitApprox, undefined);
  const chart = payoffOf(perp, { question: ABOVE_130, side: "no", mark: 140, stake: 85, wins: 100, approx: false });
  assert.equal(chart.marks.find((one) => one.kind === "liquidation").approx, undefined);
  // A stop that comes first is the exit: an estimated liquidation behind it marks nothing.
  const stopped = perpLeg({ ...LONG, stop: 120, liquidation: 71, liquidationApprox: true });
  assert.equal(stopped.exitKind, "stop");
  assert.equal(stopped.exitApprox, undefined);
});

test("no exit to name: the picture is still drawn, to the floor, without a liquidation point", () => {
  assert.equal(perpLeg({ ...LONG, liquidation: null }), null, "the table's leg needs an exit");
  for (const position of ["long", "short"]) {
    const open = perpLegOpen({ ...LONG, position });
    assert.ok(open && open.exitOpen === true);
    const question = position === "long" ? ABOVE_130 : ABOVE_150;
    const side = position === "long" ? "no" : "yes";
    const chart = payoffOf(open, { question, side, mark: 140, stake: 85, wins: 100, approx: false });
    assert.ok(chart, position);
    assert.deepEqual(chart.marks.map((one) => one.kind), ["entry", "line"]);
    assert.equal(chart.at.exit, null);
    assert.ok(chart.lo < Math.min(140, chart.line) && chart.hi > Math.max(140, chart.line), "both named prices inside the axis");
    // Never closed on the way: the perp runs straight to both ends of the axis.
    for (const price of [chart.lo, chart.hi]) assert.equal(perpAt(open, price).closed, null);
  }
  assert.equal(perpLegOpen({ ...LONG, sizeUsd: null }), null);
});
