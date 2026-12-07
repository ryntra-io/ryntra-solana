import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PROGRAM_FACTS, creationProblem, smallestDeposit } from "../../lib/predictions/pm-amm/action.ts";
import { actionRequestOf } from "../../lib/predictions/shelf/action-routes.server.ts";
import { shelfAt } from "../shell/shelves.ts";
import {
  BLANK_FORM,
  CREATE_PATH,
  END_AHEAD_SECONDS,
  QUESTION_LETTERS,
  SMALLEST_DEPOSIT_RAW,
  actionLine,
  actionRefusalLine,
  lettersOf,
  chanceOf,
  coinMoney,
  coinText,
  createIntent,
  createProblem,
  endOf,
  intentKey,
  isDollar,
  localField,
  mineSections,
  mineStep,
  moveText,
  numbersShown,
  ryntraShown,
  usdcText,
  payCoins,
  pendingText,
  quickLabel,
  percentOfBps,
  quickEnd,
  rentOf,
  shareUrl,
  solText,
} from "./actions.ts";
import { buildAction, signAndSend, ticketFresh } from "./flow.ts";
import { refusalLine } from "./model.ts";
import { createActionStore, setPredictDeps } from "./store.ts";
import { PREDICT } from "./words.ts";

/* What a wallet does on the shelf besides trading — a market created by anyone, liquidity, a result named: the form's
   own bounds (the program's, never Ryntra's), the request each action asks, the one flow from the ticket to the chain's
   word on a network and a wallet that are fakes, the figures a person reads, and every refusal in the shelf's words. */

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");
const OWNER = "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N";
const MARKET = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const w = PREDICT.en;
const form = (part = {}) => ({ ...BLANK_FORM, question: "Will it snow in Kyiv before December 10?", end: localField(NOW + 7 * 86_400_000), liquidity: "250", ...part });

function fakes(answers, log = []) {
  const respond = (status, body) => ({ status, json: async () => body });
  return {
    log,
    deps: {
      fetch: async (url, init) => {
        log.push(`${init?.method ?? "GET"} ${url}`);
        const answer = answers(url, init?.body ? JSON.parse(init.body) : null);
        return respond(answer[0], answer[1]);
      },
      sign: async () => ({ ok: true, signed: "SIGNED" }),
      now: () => 1_000,
      sleep: async () => {},
    },
  };
}

const TICKET = {
  provider: "pm-amm",
  action: "create",
  owner: OWNER,
  market: MARKET,
  transaction: "BYTES",
  blockhash: "H",
  lastValidBlockHeight: 1,
  units: 700_000,
  transactions: 1,
  pay: { mint: "U", symbol: "USDC", decimals: 6 },
  moves: { collateral: "-250000000", yes: "0", no: "0" },
  solLamports: "-35432260",
  rentLamports: "35377160",
  networkFeeLamports: "55100",
  facts: { question: "Q", openingBps: 5000, partBps: 1234 },
  program: PROGRAM_FACTS,
  terms: { kind: "create", owner: OWNER, market: MARKET, openingBps: 5000 },
  risk: { en: "risk", uk: "ризик" },
};

test("«Create a market» is a form of the shelf at its own address, behind the shelf's own switch", () => {
  assert.equal(CREATE_PATH, "/predictions/new");
  assert.equal(shelfAt(CREATE_PATH), "predict");
  const page = "app/(terminal)/predictions/new/page.tsx";
  assert.ok(existsSync(join(REPO, page)));
  assert.match(read(page), /if \(!shelfOn\("predict"\)\) notFound\(\);/);
  const screen = read("terminal/predict/create/CreateScreen.tsx");
  // A 2-column Studio (`kind="studio"`): form on the left + live MarketCard preview & creator tiles on the right.
  assert.match(screen, /<Page kind="studio" data-predict-create=""/);
  assert.match(screen, /<ActionBody side=\{side\}/);
  // The list's head leads to it, and with no market to trade it is the page's amber action.
  const list = read("terminal/predict/PredictScreen.tsx");
  assert.match(list, /<QuietLink size="s" href=\{CREATE_PATH\}/);
  assert.match(list, /<Action size="m" full=\{false\} onClick=\{\(\) => router\.push\(CREATE_PATH\)\}>/);
  // One amber action on the screen: at the head while the list has markets, by the line that says so while it has none.
  assert.match(list, /<CreateDoor w=\{w\} quiet=\{inviting\} \/>/);
  assert.match(list, /const inviting = nothing !== null;/);
  assert.match(list, /nothing === 'empty' \|\| nothing === 'invite' \? \(/, "an empty shelf sells the action, never a grey box");
});

test("the question is counted in letters, as a person counts it: the name holds 64 bytes, the memo the whole question", () => {
  assert.equal(QUESTION_LETTERS, 150);
  assert.equal(lettersOf("abc"), 3);
  assert.equal(lettersOf("сніг"), 4, "a Cyrillic letter is one letter");
  assert.equal(createProblem(form({ question: "я".repeat(33) }), NOW, 6, null), null, "33 Cyrillic letters — once over the name's 64 bytes — are a question");
  assert.equal(createProblem(form({ question: "я".repeat(150) }), NOW, 6, null), null);
  assert.equal(createProblem(form({ question: "я".repeat(151) }), NOW, 6, null), "questionLong");
  assert.equal(createProblem(form({ question: "a".repeat(151) }), NOW, 6, null), "questionLong", "the same count in any script");
  // The form says the same thing the program does, at the same edge.
  assert.equal(creationProblem("я".repeat(151), Math.floor(NOW / 1000) + 86_400, 5000, 1_000_000n, Math.floor(NOW / 1000))?.code, "QUESTION");
  assert.equal(creationProblem("я".repeat(150), Math.floor(NOW / 1000) + 86_400, 5000, 1_000_000n, Math.floor(NOW / 1000)), null);
  // The counter and its line speak letters; no byte is named on the screen.
  const screen = read("terminal/predict/create/CreateScreen.tsx");
  assert.match(screen, /w\.cCount\(String\(letters\), String\(QUESTION_LETTERS\)\)/);
  assert.match(screen, /problem === 'questionLong'\s*\? w\.cQuestionLong\(String\(QUESTION_LETTERS\)\)/);
  assert.equal(PREDICT.uk.cQuestionLong("150"), "Задовге — до 150 літер.");
  for (const lang of ["en", "uk"]) assert.doesNotMatch(`${PREDICT[lang].cQuestionLong("150")} ${PREDICT[lang].aQuestion}`, /byte|байт/i);
});

test("the form's bounds are the program's own: the end far enough ahead, the smallest deposit — and no cap on the amount", () => {
  assert.equal(END_AHEAD_SECONDS, 420);
  assert.equal(createProblem(form({ end: localField(NOW + 5 * 60_000) }), NOW, 6, null), "endNear");
  assert.equal(createProblem(form({ end: localField(NOW + 9 * 60_000) }), NOW, 6, null), null);
  assert.equal(SMALLEST_DEPOSIT_RAW, 1_000n);
  assert.equal(createProblem(form({ liquidity: "0.0009" }), NOW, 6, null), "liquiditySmall");
  assert.equal(createProblem(form({ liquidity: "0.001" }), NOW, 6, null), null);
  assert.equal(createProblem(form({ liquidity: "25000000" }), NOW, 6, null), null, "any amount the person names: Ryntra sets no ceiling");
  assert.equal(createProblem(form({ liquidity: "300" }), NOW, 6, 250_000_000n), "balance", "more than the wallet holds is said before the server says it");
  assert.equal(createProblem(form({ liquidity: "300" }), NOW, 6, null), null, "a balance not read stops nothing: the server has the last word");
  for (const part of [{ question: " " }, { end: "" }, { liquidity: "" }]) assert.equal(createProblem(form(part), NOW, 6, null), "missing");
  assert.equal(chanceOf("0"), 1);
  assert.equal(chanceOf("62"), 62);
  assert.equal(chanceOf("150"), 99);
  assert.equal(chanceOf("x"), null);
  // A quick end is a moment the date-and-time field holds, in the person's own zone.
  assert.equal(endOf(quickEnd("week", NOW)), new Date(NOW).setDate(new Date(NOW).getDate() + 7));
  assert.equal(endOf("soon"), null);
});

test("every action asks the shelf's route in the shape it reads: raw amounts as digits, the person's own figures", () => {
  const create = createIntent(OWNER, form({ chance: 62, rule: "  Yes if snow cover is recorded.  ", source: "" }), NOW, 6, null);
  assert.deepEqual(create, { action: "create", owner: OWNER, question: "Will it snow in Kyiv before December 10?", endsAt: new Date(NOW + 7 * 86_400_000).toISOString(), openingBps: 6200, liquidityRaw: "250000000", rule: "Yes if snow cover is recorded.", source: null });
  const asked = actionRequestOf(JSON.parse(JSON.stringify(create)));
  assert.equal(asked.action, "create");
  assert.equal(asked.liquidity, 250_000_000n);
  assert.equal(asked.openingBps, 6200);
  assert.equal(asked.endTs, Math.floor((NOW + 7 * 86_400_000) / 1000));
  assert.equal(createIntent(null, form(), NOW, 6, null), null, "no wallet, no ticket");
  assert.equal(createIntent(OWNER, form({ question: "я".repeat(151) }), NOW, 6, null), null, "a question past its letters asks for no ticket");
  assert.equal(createIntent(OWNER, form({ question: "я".repeat(40) }), NOW, 6, null).question, "я".repeat(40), "the whole question goes to the server; it cuts the name itself");
  const others = [
    { action: "add", owner: OWNER, market: MARKET, amountRaw: "100000000", slippageBps: 100 },
    { action: "withdraw", owner: OWNER, market: MARKET, shareBps: 5000 },
    { action: "residuals", owner: OWNER, market: MARKET },
    { action: "redeem", owner: OWNER, market: MARKET },
    { action: "resolve", owner: OWNER, market: MARKET, side: "no" },
    { action: "collect", owner: OWNER, market: MARKET },
  ];
  for (const intent of others) {
    const request = actionRequestOf(JSON.parse(JSON.stringify(intent)));
    assert.ok(request, intent.action);
    assert.equal(request.action, intent.action);
  }
  // A withdrawal redeems only the pairs it mints itself: tokens the wallet held before are never asked for here.
  assert.equal(actionRequestOf(others[1]).redeemHeld, false);
  assert.notEqual(intentKey(others[0]), intentKey({ ...others[0], slippageBps: 200 }), "another tolerance is another ticket");
});

test("an action's ticket walks the trade's own flow: built by the server, signed once, sent once to its own route", async () => {
  const { deps, log } = fakes((url) => (url.endsWith("/action") ? [200, { ticket: TICKET, seal: "SEAL", at: 5, signableMs: 45_000 }] : url.endsWith("/action/send") ? [200, { signature: "SIG" }] : [404, null]));
  const built = await buildAction(deps, createIntent(OWNER, form(), NOW, 6, null));
  assert.equal(built.ok, true);
  assert.equal(built.at, 1_000, "the ticket's age is counted on the person's own clock");
  assert.equal(built.signableMs, 45_000);
  assert.equal(ticketFresh(built, 30_000), true);
  assert.equal(ticketFresh(built, 40_000), false, "less than ten seconds of the bytes' life left: build again");
  let signed = 0;
  const sent = await signAndSend({ ...deps, sign: async (bytes) => (signed++, assert.equal(bytes, "BYTES"), { ok: true, signed: "S" }) }, built, "action/send");
  assert.deepEqual(sent, { kind: "sent", signature: "SIG" });
  assert.equal(signed, 1);
  assert.deepEqual(log, ["POST /api/predictions/shelf/action", "POST /api/predictions/shelf/action/send"]);
  // A refusal keeps the server's own line: the person reads why.
  const refused = await buildAction(fakes(() => [400, { error: { code: "VALIDATION_ERROR", reason: "The program takes a question of 1–64 bytes; this one is 66." } }]).deps, createIntent(OWNER, form(), NOW, 6, null));
  assert.deepEqual(refused, { ok: false, refusal: "refused", reason: "The program takes a question of 1–64 bytes; this one is 66." });
  assert.deepEqual(await buildAction(fakes(() => [503, { error: { code: "UNAVAILABLE", reason: "closed" } }]).deps, { action: "add", owner: OWNER, market: MARKET, amountRaw: "1000", slippageBps: 100 }), { ok: false, refusal: "stopped", reason: "closed" });
  assert.deepEqual(await buildAction(fakes(() => [200, { seal: "S" }]).deps, { action: "collect", owner: OWNER, market: MARKET }), { ok: false, refusal: "refused", reason: null });
});

test("the store: the form's ticket, the wallet's one signature, the chain's word — and an unclear send is never sent again", async () => {
  const intent = { action: "resolve", owner: OWNER, market: MARKET, side: "yes" };
  let sends = 0;
  let chain = "landed";
  const { deps, log } = fakes((url) => {
    if (url.endsWith("/action")) return [200, { ticket: { ...TICKET, action: "resolve" }, seal: "SEAL", signableMs: 45_000 }];
    if (url.endsWith("/action/send")) return (sends += 1), [200, { signature: "SIG", unclear: chain !== "landed" }];
    return [200, { chain, fill: null }];
  });
  let clock = Date.now();
  setPredictDeps(() => ({ ...deps, now: () => (clock += 30_000) }));
  try {
    const store = createActionStore();
    await store.getState().prepare(intent, intentKey(intent));
    assert.equal(store.getState().phase, "ready");
    assert.equal(store.getState().built.ticket.action, "resolve");
    await store.getState().confirm({ wallet: "W", address: OWNER });
    assert.deepEqual(store.getState().outcome, { kind: "done", signature: "SIG" });
    assert.equal(sends, 1);
    assert.ok(log.some((line) => line.startsWith("GET /api/predictions/shelf/status?signature=SIG&provider=pm-amm")));

    // No clear answer: the chain is asked by the signature, again on «Check again» — the bytes are not sent a second time.
    chain = "unknown";
    const unclear = createActionStore();
    await unclear.getState().prepare(intent, intentKey(intent));
    await unclear.getState().confirm({ wallet: "W", address: OWNER });
    assert.equal(unclear.getState().outcome.kind, "unknown");
    await unclear.getState().recheck();
    assert.equal(sends, 2, "one send for each ticket, none on a check");

    // Signed, and the server never answered: the same bytes once more, then the chain — the store offers no new ticket.
    chain = "unknown";
    let lostSends = 0;
    const wire = Buffer.from([1, ...Array.from({ length: 64 }, () => 7), 0x80]).toString("base64");
    setPredictDeps(() => ({
      ...fakes((url) => (url.endsWith("/action") ? [200, { ticket: { ...TICKET, action: "resolve" }, seal: "SEAL", signableMs: 45_000 }] : url.endsWith("/action/send") ? ((lostSends += 1), [503, null]) : [200, { chain, fill: null }])).deps,
      sign: async () => ({ ok: true, signed: wire }),
      now: () => (clock += 1_000),
    }));
    const lost = createActionStore();
    await lost.getState().prepare(intent, intentKey(intent));
    await lost.getState().confirm({ wallet: "W", address: OWNER });
    assert.equal(lost.getState().refusal, null, "no «nothing was sent» after a signature");
    assert.equal(lost.getState().outcome.kind, "unknown");
    assert.match(lost.getState().outcome.signature, /^[1-9A-HJ-NP-Za-km-z]{43,88}$/);
    assert.equal(lostSends, 2, "the same signed bytes twice at most, never a second signature");
    await lost.getState().recheck();
    assert.equal(lostSends, 2, "a check asks the chain only");

    // «Again» while the wallet is open does not drop what is being signed: the move finishes and says how.
    let release;
    const opened = new Promise((resolve) => (release = resolve));
    chain = "landed";
    setPredictDeps(() => ({
      ...fakes((url) => (url.endsWith("/action") ? [200, { ticket: { ...TICKET, action: "resolve" }, seal: "SEAL", signableMs: 45_000 }] : url.endsWith("/action/send") ? [200, { signature: "SIG" }] : [200, { chain, fill: null }])).deps,
      sign: async () => (await opened, { ok: true, signed: wire }),
      now: () => (clock += 1_000),
    }));
    const held = createActionStore();
    await held.getState().prepare(intent, intentKey(intent));
    const confirming = held.getState().confirm({ wallet: "W", address: OWNER });
    assert.equal(held.getState().phase, "wallet");
    held.getState().again();
    await held.getState().prepare({ ...intent, side: "no" }, intentKey({ ...intent, side: "no" }));
    assert.equal(held.getState().phase, "wallet", "neither «again» nor a new form drops the ticket in the wallet");
    assert.equal(held.getState().intent.side, "yes");
    release();
    await confirming;
    assert.deepEqual(held.getState().outcome, { kind: "done", signature: "SIG" });
    held.getState().again();
    assert.equal(held.getState().outcome, null, "once it has settled, «again» clears it");

    // A refusal leaves the server's line with the person, and nothing built.
    setPredictDeps(() => fakes(() => [422, { error: { code: "ORDER_REFUSED", reason: "The market has not ended yet." } }]).deps);
    const early = createActionStore();
    await early.getState().prepare(intent, intentKey(intent));
    assert.equal(early.getState().built, null);
    assert.equal(actionRefusalLine(w, early.getState().refusal, early.getState().reason, (r) => refusalLine(w, r, "", null)), w.aNotEnded);
  } finally {
    setPredictDeps(null);
  }
});

test("the program's own refusals read in the shelf's words, with their figures, in both languages", () => {
  const seconds = Math.floor(NOW / 1000);
  const said = (problem) => actionLine(w, problem.message);
  assert.equal(said(creationProblem("я".repeat(151), seconds + 86_400, 5000, 1_000_000n, seconds)), w.aQuestion);
  assert.equal(said(creationProblem("Q", seconds + 200, 5000, 1_000_000n, seconds)), w.aEndNear("7"));
  assert.equal(said(creationProblem("Q", seconds + 60 * 366 * 86_400, 5000, 1_000_000n, seconds)), w.aEndFar);
  assert.equal(said(creationProblem("Q", seconds + 86_400, 5000, 10n, seconds)), w.aSmallest("0.001 USDC"));
  assert.equal(said(creationProblem("Q‮", seconds + 86_400, 5000, 1_000_000n, seconds)), w.aText);
  assert.equal(actionLine(w, smallestDeposit({ decimals: 9, symbol: null })), w.aSmallest("0.000001"));
  const lines = {
    "Not enough SOL: a market's rent and the network fee take about 0.0357 SOL; this wallet has 0.0100.": w.aSol("0.0357", "0.0100"),
    "Not enough SOL for the network fee.": w.aSolFee,
    "Not enough balance for this amount.": w.rBalance,
    "The rule and the source take 706 bytes; 424 fit in the creation beside this question.": w.aMemo,
    "Only the wallet that created the market names its result.": w.aNotCreator,
    "The market already has its result.": w.aResolved,
    "The market has ended; it takes no more liquidity.": w.aNoMoreLiquidity,
    "The market has no result yet.": w.aNoResult,
    "Nothing left to collect on this market.": w.aNothing,
    "Nothing has been released to this position yet.": w.aNothingReleased,
    "This wallet has no liquidity on this market.": w.aNoLiquidity,
    "This wallet holds fewer pairs than that.": w.aNoPair,
    "The pool's price moved since this ticket; ask for a fresh one.": w.rMoved,
    "The program takes a classic SPL coin as a market's collateral.": w.aCoin,
    "The protocol has no fee account for this coin yet, so a market in it could not trade.": w.aCoinFee,
  };
  for (const [reason, line] of Object.entries(lines)) assert.equal(actionLine(w, reason), line, reason);
  assert.equal(actionLine(w, "signed:SEAL"), null);
  assert.equal(actionLine(PREDICT.uk, "The market has not ended yet."), PREDICT.uk.aNotEnded);
  // A cancelled wallet, a silent network and a stop keep the shelf's own lines whatever the server wrote.
  const word = (refusal) => refusalLine(w, refusal, "", null);
  assert.equal(actionRefusalLine(w, "cancelled", "anything", word), w.rCancelled);
  assert.equal(actionRefusalLine(w, "stopped", "closed", word), w.rStopped);
  assert.equal(actionRefusalLine(w, "refused", "something new", word), w.rRefused, "a line the shelf does not know is its plain refusal, never the server's raw words");
});

test("a market is paid in any coin of the wallet the protocol takes: USDC first, no list of Ryntra's", () => {
  const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const held = {
    tokens: new Map([
      ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", { spendableRaw: "1250000000", decimals: 6 }],
      [BONK, { spendableRaw: "90000000000", decimals: 5 }],
      [JUP, { spendableRaw: "0", decimals: 6 }],
      ["NoNameMint1111111111111111111111111111111111", { spendableRaw: "5", decimals: 0 }],
    ]),
    names: new Map([[BONK, { symbol: "BONK" }], [JUP, { symbol: "JUP" }]]),
  };
  const coins = payCoins(held);
  assert.deepEqual(
    coins.map((coin) => coin.symbol),
    ["USDC", "BONK", "NoNa…1111"],
    "USDC always first; a coin with nothing to spend is not offered; a coin with no name is offered by its short address",
  );
  // The quick amounts are in the coin the money is in.
  assert.equal(quickLabel("10", "USDC"), "$10");
  assert.equal(quickLabel("50", "SOL"), "50 SOL");
  assert.equal(quickLabel("100", "NoNa…1111"), "100");
  for (const file of ["terminal/predict/Liquidity.tsx", "terminal/predict/create/CreateScreen.tsx"]) {
    assert.match(read(file), /quickLabel\(id, (pay|coin)\.symbol\)/, `${file}: quick amounts follow the coin`);
    assert.doesNotMatch(read(file), /label: `\$\$\{id\}`/, `${file}: no quick amount is a dollar by default`);
  }
  assert.deepEqual(payCoins(null), [{ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 }], "no wallet read yet: USDC");
  // The coin's own decimals hold the amount; a coin that is not USDC is named in the request, USDC never is.
  const bonk = createIntent(OWNER, form({ liquidity: "25000.5" }), NOW, 5, 9_000_000_000n, BONK);
  assert.equal(bonk.liquidityRaw, "2500050000");
  assert.equal(bonk.collateral, BONK);
  assert.equal(actionRequestOf(JSON.parse(JSON.stringify(bonk))).collateral, BONK);
  assert.equal("collateral" in createIntent(OWNER, form(), NOW, 6, null, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), false);
  assert.equal(createIntent(OWNER, form({ liquidity: "25000.5" }), NOW, 5, 1_000n, BONK), null, "more than the wallet holds of that coin");
  assert.equal(isDollar("USDC"), true);
  assert.equal(isDollar("BONK"), false);
  // No coin is barred on the screen: the protocol's own refusal is said in one line.
  const screen = read("terminal/predict/create/CreateScreen.tsx");
  assert.match(screen, /payCoins\(holdings\)/);
  assert.match(screen, /createIntent\(owner, form, now, coin\.decimals, held, coin\.mint\)/);
});

test("a ticket's figures: what leaves and arrives, the rent and the network's cost — as the simulation measured them", () => {
  assert.equal(coinText("250000000", 6), "250");
  assert.equal(coinText(4_087_587n, 6), "4.087587");
  assert.equal(coinText("1840000000", 6, 2), "1,840");
  assert.equal(moveText("-250000000", 6, "USDC"), "−250 USDC");
  assert.equal(moveText("4087587", 6, "USDC"), "+4.08 USDC", "what arrives is cut, never rounded up");
  assert.equal(moveText("-100009000", 6, "USDC"), "−100.009 USDC", "what leaves is said to its last unit");
  assert.equal(moveText("4100", 6, null), "+0.0041", "an amount under a hundredth keeps its own places");
  assert.equal(moveText("0", 6, "USDC"), null, "nothing moved is no row, never a zero");
  assert.equal(solText("35377160"), "0.0354 SOL");
  assert.equal(solText("55100", 5), "0.00006 SOL");
  assert.deepEqual(rentOf(TICKET), { back: false, text: "0.0354 SOL" });
  assert.deepEqual(rentOf({ rentLamports: "-1900000" }), { back: true, text: "0.0019 SOL" });
  assert.equal(rentOf({ rentLamports: "0" }), null);
  assert.equal(percentOfBps(PROGRAM_FACTS.creatorFeeBps), "1%");
  assert.equal(percentOfBps(PROGRAM_FACTS.swapFeeBps), "2%");
  assert.equal(percentOfBps(1234), "12.34%");
  assert.equal(coinMoney("48200000", { symbol: "USDC", decimals: 6 }), "$48.20");
  assert.equal(coinMoney("48200000", { symbol: null, decimals: 6 }), null, "a coin with no name has no figure in money");
  assert.equal(coinMoney(null, { symbol: "USDC", decimals: 6 }), null);
  assert.equal(pendingText({ pending: { yes: "4128876", no: "5979999" } }, 6, "Yes", "No"), "4.12 Yes · 5.97 No");
  assert.equal(pendingText({ pending: { yes: "0", no: "0" } }, 6, "Yes", "No"), null);
});

test("before a signature the creator reads the honest facts: the fee's half, who names the result, the pool's own model, the risk", () => {
  const screen = read("terminal/predict/create/CreateScreen.tsx");
  for (const row of ["w.fLeaves", "w.fRent", "w.fNetwork", "w.fYourFee", "w.resultBy"]) assert.ok(screen.includes(`[${row},`), `${row} is a row of the review`);
  // The figures are the ticket's own: what the simulation moved, the program's fee split and its paper's expectation.
  assert.match(screen, /moveText\(ticket\.moves\.collateral, ticket\.pay\.decimals, ticket\.pay\.symbol\)/);
  assert.match(screen, /w\.fYourFeeValue\(pct\(ticket\.program\.creatorFeeBps\), pct\(ticket\.program\.swapFeeBps\)\)/);
  assert.match(screen, /<OneLine tone="warn" label=\{w\.fModelInfo\} line=\{w\.fModel\(pct\(model\.endValueBps\)\)\}>/);
  assert.match(screen, /<Note tone="plain">\{ticket\.risk\[lang\]\}<\/Note>/);
  // The model's figure is the paper's, for the opening it names — said as how the pool works, never as a promise.
  assert.equal(PROGRAM_FACTS.paperExpectation.exact, false);
  for (const lang of ["en", "uk"]) {
    assert.match(PREDICT[lang].fModelText1("50%"), /50%/);
    assert.match(PREDICT[lang].fModelText2, lang === "en" ? /not a forecast/ : /не прогноз/);
    // The model's line says it is an average, never a bound the person can count on.
    assert.match(PREDICT[lang].fModel("50%"), lang === "en" ? /on average, not a floor/ : /у середньому, не межа/);
  }
  // The liquidity's review says what a provider does not get: no share of the fee.
  const liquidity = read("terminal/predict/Liquidity.tsx");
  assert.match(liquidity, /\[w\.fLpFee, mode === 'add' \? say\(percentOfBps\(ticket\.program\.lpFeeBps\)\) : null\]/);
  assert.match(liquidity, /<p>\{w\.fLpFeeText\}<\/p>/);
  assert.equal(PROGRAM_FACTS.lpFeeBps, 0);
  assert.match(liquidity, /<Note tone="plain">\{shown\.risk\[lang\]\}<\/Note>/);
  // One signing flow for the shelf: the action screens take the store's tickets and write no send of their own.
  for (const file of ["create/CreateScreen.tsx", "Liquidity.tsx", "Creator.tsx"]) {
    const text = read(`terminal/predict/${file}`);
    assert.match(text, /use(Create|Pool|Creator)Ticket/);
    assert.doesNotMatch(text, /citySigner|signTransaction|fetch\(/, `${file}: signs and sends only through the shelf's flow`);
  }
  // A result is named only after it is acknowledged that it cannot be changed.
  assert.match(read("terminal/predict/Creator.tsx"), /disabled=\{busy \|\| !side \|\| !sure \|\| !shown\}/);
});

test("the numbers over the list are the chain's own: nothing the program's accounts do not hold is shown", () => {
  const numbers = { markets: { total: 10, open: 2, awaiting: 1, resolved: 7, empty: 0 }, creators: 3, providers: 3, collateral: [{ pay: { mint: "U", symbol: "USDC", decimals: 6 }, locked: "10686008", poolValue: "0", outstanding: "0" }], notOnChain: ["volume", "fees", "traders"] };
  assert.deepEqual(numbersShown(numbers), { open: 2, total: 10, held: "$10.69", creators: 3 });
  assert.equal(numbersShown({ ...numbers, collateral: [{ ...numbers.collateral[0], locked: "1840000000000" }] }).held, "$1.8M");
  assert.equal(numbersShown({ ...numbers, collateral: [] }).held, null, "no dollar pool read: no figure, never a zero");
  // The program's row says only what its accounts hold; volume and fees come from the transactions, in the band.
  const block = read("terminal/predict/Numbers.tsx").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(block.slice(0, block.indexOf("function ThroughRyntra")), /volume|fees|traders/i);
  for (const lang of ["en", "uk"]) for (const key of ["nOpen", "nTotal", "nHeld", "nCreators"]) assert.ok(PREDICT[lang][key]);
  // One row of figures of its own measure: it never stretches into a band across a wide screen.
  const sheet = read("terminal/predict/predict.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(sheet, /\.numbers \{\s*display: flex;\s*flex-wrap: wrap;/);
  assert.doesNotMatch(sheet.match(/\.number \{[^}]*\}/)[0], /flex: 1|width: 100%/);
});

test("the band through Ryntra: people and volume for the week, or all time when no one came this week; zero is no band", () => {
  const zero = { people: 0, actions: 0, trades: 0, volume: "0", traded: "0", staked: "0", fees: "0", added: "0", paid: "0", markets: 0, paris: 0, calls: 0, own: { actions: 0, traded: "0", staked: "0" } };
  const protocol = { people: 19, actions: 137, trades: 37, volume: "64880000", fees: "1300000" };
  const week = { ...zero, people: 3, actions: 5, trades: 4, volume: "1284500000", traded: "1102500000", staked: "182000000", fees: "22050000", protocol: { ...protocol, volume: "1530000000" } };
  const all = { ...week, people: 7, volume: "9840000000", protocol: { ...protocol, volume: "9840000000" } };
  const summary = (w, a, recent = []) => ({ cluster: "mainnet", observedAt: 1, newestAt: 1, complete: true, week: w, all: a, recent });
  // On mainnet today no one has acted through Ryntra: no band, not a band of zeros.
  assert.equal(ryntraShown(summary({ ...zero, protocol }, { ...zero, protocol })), null);
  const live = ryntraShown(summary(week, all, [{ signature: "S1", kind: "claim", at: 5, usdc: "10980240" }, { signature: "S2", kind: "pari-open", at: 4, usdc: "0" }]));
  assert.equal(live.window, "week");
  assert.equal(live.people, 3);
  assert.equal(live.volume, "$1.3K");
  assert.deepEqual(live.rows.find((r) => r.word === "viaShare"), { word: "viaShare", week: "83.95%", all: "100%" });
  assert.deepEqual(live.rows.find((r) => r.word === "viaFees"), { word: "viaFees", week: "$22.05", all: "$22.05" });
  assert.deepEqual(live.recent, [{ signature: "S1", kind: "kPayout", usd: "$10.98", at: 5 }, { signature: "S2", kind: "kPari", usd: "$0.00", at: 4 }]);
  const many = Array.from({ length: 8 }, (_, i) => ({ signature: `S${i}`, kind: "trade", at: 10 - i, usdc: "1000000" }));
  assert.equal(ryntraShown(summary(week, all, many)).recent.length, 5, "the «i» names the five newest; the answer and the script hold more");
  const before = ryntraShown(summary({ ...zero, protocol }, all));
  assert.equal(before.window, "all", "no one this week: the line says all time, never «0 people this week»");
  assert.equal(before.people, 7);
  assert.equal(before.rows.find((r) => r.word === "viaShare").week, "0%");
  assert.equal(ryntraShown(summary({ ...zero, protocol: { ...protocol, volume: "0" } }, all)).rows.find((r) => r.word === "viaShare").week, "—", "no trading at all: no share");
  assert.equal(usdcText("756902"), "$0.76");
  assert.equal(usdcText("1840000000000"), "$1.8M");
  for (const lang of ["en", "uk"]) for (const row of live.rows) assert.equal(typeof PREDICT[lang][row.word], "string", `${lang}.${row.word}`);
  for (const lang of ["en", "uk"]) for (const kind of ["kTrade", "kStake", "kCreate", "kAdd", "kWithdraw", "kPayout", "kPari", "kResult", "kOther"]) assert.ok(PREDICT[lang][kind], `${lang}.${kind}`);
  assert.deepEqual([1, 3, 5, 21].map((n) => PREDICT.uk.viaPeopleWord(n)), ["людина", "людини", "людей", "людина"]);
  assert.deepEqual([1, 2].map((n) => PREDICT.en.viaPeopleWord(n)), ["person", "people"]);
});

test("«My predictions» holds the wallet's own markets and its liquidity, each by what it asks first", () => {
  const position = { shares: "100", shareBps: 1000, pending: { yes: "0", no: "0" }, value: "5000000" };
  const row = (part) => ({ market: "M", question: "Q", phase: "open", endsAt: new Date(NOW).toISOString(), winner: null, yes: 0.5, created: false, vault: "1", position: null, holds: { yes: "0", no: "0", pairs: "0" }, can: { resolve: false, collect: false, withdraw: false, redeem: false }, ...part });
  const rows = [
    row({ market: "open", created: true }),
    row({ market: "waiting", created: true, phase: "closed", can: { resolve: true, collect: false, withdraw: false, redeem: false } }),
    row({ market: "lp", position, can: { resolve: false, collect: false, withdraw: true, redeem: false } }),
    row({ market: "paid", phase: "resolved", winner: "yes", position, can: { resolve: false, collect: true, withdraw: false, redeem: false } }),
    row({ market: "left", position: { ...position, shares: "0" } }),
  ];
  const sections = mineSections(rows);
  assert.deepEqual(sections.created.map((r) => r.market), ["waiting", "open"], "the market that waits for its creator's word stands first");
  assert.deepEqual(sections.liquidity.map((r) => r.market), ["paid", "lp"], "a position with nothing left in it is not liquidity");
  assert.equal(mineStep(rows[1]), "resolve");
  assert.equal(mineStep(rows[3]), "collect");
  assert.equal(mineStep(rows[2]), null, "a market still trading asks nothing of its provider");
  const mine = read("terminal/predict/MineScreen.tsx");
  assert.match(mine, /\{owner && hasMarkets \? <MineMarkets rows=\{ownRows\} \/> : null\}/);
  // What a creator earned is not on chain: no word and no column of it.
  for (const lang of ["en", "uk"]) for (const [key, value] of Object.entries(PREDICT[lang])) if (typeof value === "string") assert.doesNotMatch(value, /you('ve| have) earned|ти заробив/i, `${lang}.${key}`);
});

test("the pool's mechanism is named in one place — its «i» — and nothing the shelf says promises a result", () => {
  for (const lang of ["en", "uk"]) {
    for (const [key, value] of Object.entries(PREDICT[lang])) {
      const said = typeof value === "string" ? value : value(...Array.from({ length: value.length }, () => "x"));
      if (key !== "poolText1") assert.doesNotMatch(said, /pm-AMM/i, `${lang}.${key}: the mechanism's name stands only behind the pool's «i»`);
      assert.doesNotMatch(said, /\b(bps|PDA|RFQ)\b/, `${lang}.${key}`);
      assert.doesNotMatch(said, /profit|you will earn|заробиш|прибут/i, `${lang}.${key}`);
    }
    assert.match(PREDICT[lang].poolText1, /pm-AMM/);
    assert.ok(PREDICT[lang].poolText2.length < 90, "two plain sentences, no formula");
  }
  // A share names the question and the chance, and the market's own address — nothing of what it will do.
  assert.equal(w.shareText("Will it snow?", "62%"), "Will it snow? — Yes at 62% on Ryntra");
  assert.equal(PREDICT.uk.shareText("Чи випаде сніг?", "62%"), "Чи випаде сніг? — «Так» 62% на Ryntra");
  assert.equal(shareUrl("https://ryntra.io/", "/predictions/pm-amm/M"), "https://ryntra.io/predictions/pm-amm/M");
});
