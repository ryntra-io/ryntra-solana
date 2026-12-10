// Run from repo root: node --test terminal/agents/futures/model.test.mjs
//
// The futures agent's ticket: the sentence said fills it; her numbers stand as she writes them, and only the protocol's
// lines stop it (Phoenix's least deposit, the market's most leverage, a stop and a take between 0 and 100 %); the body
// the review takes; and what a card of an agent at work says.
import assert from "node:assert/strict";
import test from "node:test";

import { FUT_AGENT } from "./words.ts";
import { DEFAULT_DRAFT, cardState, checkDraft, draftFromSaid, microOf, pnlPercent, pnlUsd, stoppable } from "./model.ts";
import { readFuturesAgent } from "./say.ts";

const OWNER = "8hrsauRqbRPzVtiDPCS9RndvtwhzgFtWFTyzteUbomUq";
const MARKET = { mark: 100, maxLeverage: 25 };

test("«торгуй SOL-PERP на 50 USDC з плечем 3» fills the ticket with these numbers; the rest is the ticket's own", () => {
  const draft = draftFromSaid(readFuturesAgent("торгуй SOL-PERP на 50 USDC з плечем 3"));
  assert.deepEqual(draft, { ...DEFAULT_DRAFT, symbol: "SOL", usd: "50", leverage: 3, stop: "5", take: "", side: "auto", days: 7 });
  assert.deepEqual(draftFromSaid(null), DEFAULT_DRAFT);
  assert.deepEqual(draftFromSaid(readFuturesAgent("trade BTC perp short with 200 at 10x stop 2% tp 6% for 3 days")), { ...DEFAULT_DRAFT, symbol: "BTC", usd: "200", leverage: 10, stop: "2", take: "6", side: "short", days: 3 });
});

test("TWAP draft validation builds timed review body and enforces protocol minimums", () => {
  const twapDraft = draftFromSaid(readFuturesAgent("лонг SOL частинами на 100 з плечем 3 за годину крок 5 хв"));
  assert.equal(twapDraft.mode, "twap");
  assert.equal(twapDraft.symbol, "SOL");
  assert.equal(twapDraft.side, "long");
  assert.equal(twapDraft.usd, "100");
  assert.equal(twapDraft.leverage, 3);
  assert.equal(twapDraft.intervalSeconds, 300);
  assert.equal(twapDraft.slices, 12);
  const ok = checkDraft(twapDraft, OWNER, MARKET);
  assert.equal(ok.issue, null);
  assert.equal(ok.perSliceUsd, 25);
  assert.equal(ok.body?.twap?.slices, 12);
  assert.equal(ok.body?.twap?.intervalSeconds, 300);
  assert.equal(ok.body?.termSeconds, 3_600);

  assert.equal(checkDraft({ ...twapDraft, slices: 1 }, OWNER, MARKET).issue, "slices");
  assert.equal(checkDraft({ ...twapDraft, intervalSeconds: 30 }, OWNER, MARKET).issue, "step");
  assert.equal(checkDraft({ ...twapDraft, usd: "2", leverage: 1, slices: 4 }, OWNER, MARKET).issue, "sliceSmall");
  assert.equal(checkDraft({ ...twapDraft, slices: 12, intervalSeconds: 600, termSeconds: 3_600 }, OWNER, MARKET).issue, "termShort");
  assert.equal(checkDraft({ ...twapDraft, priceLimit: "-5" }, OWNER, MARKET).issue, "priceLimit");
});

test("the body the review takes: micro-dollars, her leverage, her stop — the position she will see", () => {
  const check = checkDraft(draftFromSaid(readFuturesAgent("торгуй SOL-PERP на 50 USDC з плечем 3")), OWNER, MARKET);
  assert.equal(check.issue, null);
  assert.equal(check.positionUsd, 150);
  assert.deepEqual(check.body, { owner: OWNER, symbol: "SOL", margin: "50000000", leverage: 3, stopPercent: 5, takePercent: null, side: "auto", days: 7, smartAccount: null });
  assert.equal(check.stopUsd, null, "the agent decides the side: no stop price yet");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50", side: "long" }, OWNER, MARKET).stopUsd, 95);
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50", side: "short" }, OWNER, MARKET).stopUsd, 105);
});

test("no ceiling of ours: a million dollars at the market's most leverage is hers to sign", () => {
  const check = checkDraft({ ...DEFAULT_DRAFT, usd: "1000000", leverage: 25 }, OWNER, MARKET);
  assert.equal(check.issue, null);
  assert.equal(check.body.margin, "1000000000000");
  assert.equal(check.body.leverage, 25);
});

test("only the protocol's lines stop the ticket — each said in one line", () => {
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "0.5" }, OWNER, MARKET).issue, "amount");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50", leverage: 30 }, OWNER, MARKET).issue, "leverage");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50", leverage: 30 }, OWNER, MARKET).leverage, 25, "the slider stands at the market's most");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50", stop: "0" }, OWNER, MARKET).issue, "stop");
  /* Regression: the ticket held a floor of 0.1 % the server never had. */
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50", stop: "0.05" }, OWNER, MARKET).issue, null, "no floor of ours under her stop");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50", stop: "0.005" }, OWNER, MARKET).issue, "stop", "the server's two decimals");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50", take: "150" }, OWNER, MARKET).issue, "take");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50" }, OWNER, null).issue, "market");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "" }, OWNER, MARKET).body, null, "nothing typed: nothing to sign, nothing wrong");
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "" }, OWNER, MARKET).issue, null);
  assert.equal(checkDraft({ ...DEFAULT_DRAFT, usd: "50" }, null, MARKET).body, null, "no wallet: the action connects one");
  assert.equal(microOf("12.345678"), "12345678");
  assert.equal(microOf("0"), null);
  assert.equal(microOf("1e3"), null);
});

test("the card: where the agent stands, her result, and whether her stop may be pressed", () => {
  const card = { status: "working", position: { side: "long" }, pnlMicro: "-2500000", marginMicro: "50000000" };
  assert.equal(cardState(card), "working");
  assert.equal(cardState({ ...card, position: null }), "waiting");
  assert.equal(cardState({ ...card, status: "stopping" }), "stopping");
  assert.equal(cardState({ ...card, status: "stopping", position: null }), "returning");
  assert.equal(cardState({ ...card, status: "done" }), "done");
  assert.equal(pnlUsd(card), -2.5);
  assert.equal(pnlPercent(card), -5);
  assert.equal(pnlUsd({ pnlMicro: null }), null);
  assert.equal(stoppable(card), true);
  /* Regression: the button left the card once the stop was signed — with the agent's key away, her money had no way home. */
  assert.equal(stoppable({ status: "stopping" }), true);
  assert.equal(stoppable({ status: "returning" }), true);
  assert.equal(stoppable({ status: "done" }), false);
});

test("the words: the same keys in both languages; no promise of a result, no technical word", () => {
  assert.deepEqual(Object.keys(FUT_AGENT.en).sort(), Object.keys(FUT_AGENT.uk).sort());
  const text = JSON.stringify(Object.values(FUT_AGENT.en).concat(Object.values(FUT_AGENT.uk)).map((value) => (typeof value === "function" ? value("1", "SOL") : value)));
  assert.doesNotMatch(text, /\b(API|RPC|cron|devnet|endpoint|engine|JSON|moon|100x|guarantee|risk-free)\b|гарант|без ризику|двигун/i);
  assert.equal(FUT_AGENT.uk.days("1"), "1 день");
  assert.equal(FUT_AGENT.uk.days("7"), "7 днів");
  assert.equal(FUT_AGENT.uk.days("3"), "3 дні");
});

test("«Trade from the day's plan» as she types it: a risk above zero when on, a gap above 0 and under 100 %", async () => {
  const { planModeTyped } = await import("./model.ts");
  assert.deepEqual(planModeTyped(true, "25", "1"), { on: true, riskUsd: 25, gapPercent: 1 });
  assert.deepEqual(planModeTyped(true, "12,5", "0,5"), { on: true, riskUsd: 12.5, gapPercent: 0.5 });
  assert.deepEqual(planModeTyped(false, "", "2"), { on: false, riskUsd: null, gapPercent: 2 });
  assert.equal(planModeTyped(true, "", "1"), null, "on needs her risk");
  assert.equal(planModeTyped(true, "0", "1"), null);
  assert.equal(planModeTyped(false, "", "0"), null);
  assert.equal(planModeTyped(false, "", "100"), null);
});

test("«Trade from the day's plan» on the form: off by default; on — her risk and gap go with the start; a TWAP keeps its schedule", () => {
  const draft = { ...DEFAULT_DRAFT, usd: "50" };
  assert.equal(DEFAULT_DRAFT.plan, false, "off until she turns it on");
  assert.equal(draftFromSaid(readFuturesAgent("торгуй SOL-PERP на 50 USDC з плечем 3")).plan, false, "a sentence does not turn it on");
  assert.equal(checkDraft(draft, OWNER, MARKET).body.plan, undefined, "off: the start carries nothing of it");
  const on = checkDraft({ ...draft, plan: true, planRisk: "3", planGap: "0,5" }, OWNER, MARKET);
  assert.deepEqual(on.body.plan, { on: true, riskUsd: 3, gapPercent: 0.5 });
  assert.equal(on.body.stopPercent, 5, "her terms stay as she set them: the plan is not in a byte she signs");
  const noRisk = checkDraft({ ...draft, plan: true, planRisk: "" }, OWNER, MARKET);
  assert.equal(noRisk.issue, "plan");
  assert.equal(noRisk.body, null, "no start with the plan on and no risk named");
  assert.equal(checkDraft({ ...draft, plan: true, planRisk: "3", planGap: "100" }, OWNER, MARKET).issue, "plan");
  const twap = checkDraft({ ...draft, mode: "twap", termSeconds: 86_400, plan: true, planRisk: "3" }, OWNER, MARKET);
  assert.equal(twap.issue, null);
  assert.equal(twap.body.plan, undefined, "a TWAP enters by its schedule");
});
