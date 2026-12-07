import { test } from "node:test";
import assert from "node:assert/strict";

import { signatureOfWire } from "./flow.ts";
import { orderRows } from "./account.ts";
import { sizeView } from "./sizing.ts";
import { delegateFor, setOrderDelegate } from "./flag.ts";
import { boundWorse } from "./flow.ts";
import { collateralCheck, LOCKED, setExchangeEnv, ticketView, useExchange } from "./store.ts";
import { cancelBody, protectBody } from "./ticket.ts";
import { account, clock, collateralReview, figures, FILL, MARKETS, no, NO_ACCOUNT, ok, orderReview, OTHER, OWNER, scriptedEngine, SOL, wire } from "./test-fixtures.mjs";

const SIGNED = wire(9);
const SIGNATURE = signatureOfWire(SIGNED);
const CONNECTION = { wallet: "Phantom", address: OWNER };
const INITIAL = useExchange.getState();

function setup(script = {}, sign = async () => ({ ok: true, signed: SIGNED })) {
  const time = clock();
  const run = scriptedEngine({ markets: [ok(MARKETS)], funding: [no("PHOENIX_UNAVAILABLE")], account: [ok(account())], orderStates: [ok({ open: true, maxNotionalUsd: null, builder: false, builderBps: null })], collateralStates: [ok({ deposit: true, withdraw: true, maxMicro: null, maxDeposit: null, walletUsdc: "184000000" })], ...script });
  const refreshed = [];
  setExchangeEnv({ engine: run.engine, sign: () => sign, v1: () => false, now: time.now, sleep: time.sleep, refreshHoldings: (delays) => refreshed.push(delays), followMs: 8_000, followEveryMs: 4_000 });
  useExchange.setState(INITIAL, true);
  return { ...run, time, refreshed, st: () => useExchange.getState() };
}

async function opened(script) {
  const run = setup(script);
  run.st().follow(OWNER);
  run.st().show("SOL");
  await run.st().loadMarkets();
  await run.st().loadAccount();
  await run.st().loadGates();
  return run;
}

test("the window opens on the tower's market, from the dock on the last one, else Solana's own", async () => {
  const run = setup();
  run.st().show();
  assert.equal(run.st().open, true);
  assert.equal(run.st().symbol, "SOL");
  run.st().show("btc");
  await run.st().loadMarkets();
  // The listed spelling is taken once the markets arrive.
  assert.equal(run.st().symbol, "BTC");
  run.st().hide();
  run.st().show();
  assert.equal(run.st().symbol, "BTC");
});

test("another wallet starts from nothing: no account, gate, history or Review of the last one", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())] });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  assert.ok(run.st().pending);
  assert.equal(run.st().account.value.wallet, OWNER);
  run.st().follow(OTHER);
  assert.equal(run.st().owner, OTHER);
  assert.equal(run.st().account.value, null);
  assert.equal(run.st().orderStates, null);
  assert.equal(run.st().pending, null);
});

test("an account read of another wallet is never taken for this one's", async () => {
  const run = setup({ account: [ok({ ...account(), wallet: OTHER })] });
  run.st().follow(OWNER);
  await run.st().loadAccount();
  assert.equal(run.st().account.value, null);
  assert.equal(run.st().account.status, "failed");
});

test("the ticket's figures are shown only for the very question they answer", async () => {
  const run = await opened({ ticket: [ok(figures())] });
  run.st().setDraft({ side: "long", leverage: 5, size: { kind: "usd", text: "30" } });
  await run.st().readFigures();
  const view = ticketView(run.st());
  // $30 long at its worst price, $150.75: 199 lots of 0.001 SOL, worth $29.999 there.
  assert.equal(view.lots, 199n);
  assert.equal(view.figures.order.marginAtLeverageUsd, 15);
  assert.equal(run.routes("ticket")[0].args[0].sizeLots, "199");
  // Another size: the old figures are not this question's.
  run.st().setDraft({ size: { kind: "usd", text: "60" } });
  assert.equal(ticketView(run.st()).figures, null);
});

test("a share of the most asks the engine's most first, then the figures of that size", async () => {
  const run = await opened({ ticket: [ok(figures({ order: null })), ok(figures())] });
  run.st().setDraft({ side: "short", size: { kind: "share", percent: 50 } });
  await run.st().readFigures();
  const asked = run.routes("ticket").map((call) => call.args[0].sizeLots);
  assert.deepEqual(asked, [null, "6500"]);
  assert.equal(ticketView(run.st()).lots, 6500n);
});

test("while the trader's key opens, a share is of the account's own most — an empty account counts the wallet as before", async () => {
  const run = await opened({ ticket: [ok(figures({ order: null, maxLots: "13000", accountMaxLots: "4000" }))] });
  run.st().setDraft({ side: "short", size: { kind: "share", percent: 50 } });
  await run.st().readFigures();
  assert.equal(ticketView({ ...run.st(), keyOpens: false }).lots, 6500n, "the wallet signs: its USDC counts");
  assert.equal(ticketView({ ...run.st(), keyOpens: true }).lots, 2000n, "the key signs: the account alone");
  const empty = await opened({ ticket: [ok(figures({ order: null, maxLots: "13000", accountMaxLots: "0" }))] });
  empty.st().setDraft({ side: "short", size: { kind: "share", percent: 50 } });
  await empty.st().readFigures();
  assert.equal(ticketView({ ...empty.st(), keyOpens: true }).lots, 6500n, "nothing on the account: the wallet brings it");
});

test("an engine refusal of an open says so under the ticket and builds nothing", async () => {
  for (const [code, words] of [
    ["ACCOUNT_NEEDED", /No Phoenix account for this wallet\. Phoenix opens accounts by invite/],
    ["ORDERS_CLOSED", /New positions are paused for now — closing stays open/],
    ["CANARY_LIMIT", /Over the current limit/],
    ["TP_SIDE", /take profit is on the wrong side/],
    ["MARKET_GATED", /doesn’t take orders on this market/],
    // A code this release does not know: plain words, never the server's developer wording.
    ["SOMETHING_NEW", /^Not accepted right now\. Nothing was sent\.$/],
  ]) {
    const run = await opened({ reviewOrder: [no(code, "the engine's own words")] });
    run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
    await run.st().review(CONNECTION, { kind: "open" });
    assert.equal(run.st().pending, null, code);
    assert.equal(run.st().asking, null, code);
    assert.equal(run.st().phase, "idle");
    assert.match(run.st().notice.text, words, code);
  }
});

test("a refused close is said on its own card, with the engine's reason", async () => {
  const run = await opened({ reviewOrder: [no("NO_POSITION")] });
  await run.st().review(CONNECTION, { kind: "close", symbol: "SOL" }, { kind: "reduce", owner: OWNER, symbol: "SOL", size: "1", close: true });
  assert.deepEqual(run.st().asking, { kind: "close", symbol: "SOL" });
  assert.match(run.st().notice.text, /no position on this market/);
  run.st().back();
  assert.equal(run.st().asking, null);
});

test("the one amber tap signs the Review, and the account and the gates are read again after it", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())], submitOrder: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: [FILL] }], settled: true })] });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  assert.equal(run.routes("reviewOrder")[0].args[0].size, "199");
  const before = run.routes("account").length;
  await run.st().confirm(CONNECTION);
  assert.equal(run.st().phase, "done");
  assert.equal(run.st().result.receipt.outcome, "filled");
  assert.equal(run.st().pending, null);
  assert.ok(run.routes("account").length > before);
  assert.equal(run.routes("submitOrder").length, 1);
});

test("an open frees the ticket the moment it lands; Phoenix's record of the fill is read after it", async () => {
  const run = await opened({
    reviewOrder: [ok(orderReview())],
    submitOrder: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: null }], settled: true })],
    orderStatus: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: [FILL] }] })],
  });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  await run.st().confirm(CONNECTION);
  // Landed: the ticket is free at once and says the fill is being read — no wait for Phoenix's record.
  assert.equal(run.st().phase, "done");
  assert.equal(run.st().result.reading, true);
  assert.equal(run.st().result.receipt.outcome, "pending");
  for (let i = 0; i < 20 && run.st().result.reading; i += 1) await new Promise((done) => setTimeout(done, 0));
  assert.equal(run.st().result.reading, false);
  assert.equal(run.st().result.receipt.outcome, "filled");
  assert.equal(run.routes("submitOrder").length, 1, "never sent a second time");
});

test("the fill read after an open never writes over the next order's outcome", async () => {
  const run = await opened({
    reviewOrder: [ok(orderReview())],
    submitOrder: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: null }], settled: true })],
    orderStatus: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: [FILL] }] })],
  });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  await run.st().confirm(CONNECTION);
  run.st().back();
  for (let i = 0; i < 20; i += 1) await new Promise((done) => setTimeout(done, 0));
  assert.equal(run.st().result, null);
});

test("a Review too old to sign is built again and shown first; the wallet is not opened", async () => {
  let asked = 0;
  const run = await opened({ reviewOrder: [ok(orderReview()), ok(orderReview({ ticket: "order-ticket-2" }))] });
  setExchangeEnv({ sign: () => async () => ((asked += 1), { ok: true, signed: SIGNED }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  run.time.pass(25_000);
  await run.st().confirm(CONNECTION);
  assert.equal(asked, 0);
  assert.equal(run.st().pending.review.ticket, "order-ticket-2");
  assert.equal(run.st().notice.tone, "warn");
  assert.equal(run.routes("submitOrder").length, 0);
});

test("a wallet that says no keeps the Review to sign again; a relay's refusal ends it", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())], submitOrder: [no("ORDERS_CLOSED")] });
  setExchangeEnv({ sign: () => async () => ({ ok: false }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  await run.st().confirm(CONNECTION);
  assert.ok(run.st().pending);
  assert.match(run.st().notice.text, /wallet said no/);
  setExchangeEnv({ sign: () => async () => ({ ok: true, signed: SIGNED }) });
  await run.st().confirm(CONNECTION);
  assert.equal(run.st().pending, null);
  assert.match(run.st().notice.text, /New positions are paused/);
});

test("nothing closes the window while the wallet signs or the bytes are on their way", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())], submitOrder: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: [FILL] }], settled: true })] });
  let release;
  setExchangeEnv({ sign: () => () => new Promise((resolve) => (release = () => resolve({ ok: true, signed: SIGNED }))) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  const done = run.st().confirm(CONNECTION);
  assert.ok(LOCKED.has(run.st().phase));
  run.st().hide();
  run.st().follow(OTHER);
  assert.equal(run.st().open, true);
  assert.ok(run.st().pending);
  release();
  await done;
  // The bytes went out for the first wallet; its receipt is not shown to the wallet that took over.
  assert.equal(run.routes("submitOrder").length, 1);
  assert.equal(run.st().result, null);
  assert.equal(run.st().pending, null);
  assert.equal(run.st().phase, "idle");
});

test("nothing is left holding the window when the answer cannot be read", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())] });
  setExchangeEnv({ sign: () => async () => ({ ok: true, signed: "not base64 at all %%" }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  await run.st().confirm(CONNECTION);
  assert.equal(run.st().phase, "idle");
  assert.equal(run.routes("submitOrder").length, 0);
  // A wallet that never answers in time: the bytes are let go, and nothing is sent.
  setExchangeEnv({ sign: () => async () => ({ ok: false, timedOut: true }) });
  await run.st().confirm(CONNECTION);
  assert.equal(run.routes("submitOrder").length, 0);
  assert.equal(run.st().phase, "idle");
});

test("another market chosen while its Review is being built lets that Review go", async () => {
  let answer;
  const run = await opened({ reviewOrder: [() => new Promise((resolve) => (answer = resolve))] });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  const building = run.st().review(CONNECTION, { kind: "open" });
  run.st().choose("BTC");
  assert.equal(run.st().symbol, "BTC");
  assert.equal(run.st().phase, "idle");
  answer(ok(orderReview()));
  await building;
  assert.equal(run.st().pending, null);
});

test("a deposit: checked against the wallet and the first check, reviewed, signed, and the wallet's coins read again", async () => {
  const run = await opened({ reviewCollateral: [ok(collateralReview())], submitCollateral: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, usdcMoved: "-25000000" }], settled: true })] });
  run.st().openCollateral("deposit");
  run.st().setCollateralText("25");
  await run.st().reviewCollateral(CONNECTION);
  assert.deepEqual(run.routes("reviewCollateral")[0].args[0], { action: "deposit", owner: OWNER, amount: "25000000" });
  await run.st().confirm(CONNECTION);
  assert.equal(run.st().result.receipt.movedMicro, 25_000_000n);
  assert.equal(run.st().collateralForm, null);
  assert.deepEqual(run.refreshed, [[4_000, 12_000]]);
});

test("a collateral form holds to the engine's figures: at least $1, no more than the wallet, the account or the check", () => {
  const states = { deposit: true, withdraw: true, maxMicro: "5000000", maxDeposit: "5000000", walletUsdc: "3000000" };
  assert.equal(collateralCheck({ action: "deposit", text: "0.5" }, states, null).issue, "MIN");
  assert.equal(collateralCheck({ action: "deposit", text: "4" }, states, null).issue, "WALLET");
  assert.equal(collateralCheck({ action: "deposit", text: "2" }, states, null).issue, null);
  assert.equal(collateralCheck({ action: "deposit", text: "2" }, states, null).maxMicro, 3_000_000n);
  assert.equal(collateralCheck({ action: "withdraw", text: "10" }, states, 20_000_000n).issue, "CANARY");
  assert.equal(collateralCheck({ action: "withdraw", text: "30" }, { ...states, maxMicro: null }, 20_000_000n).issue, "WITHDRAWABLE");
  assert.equal(collateralCheck({ action: "withdraw", text: "1" }, states, 20_000_000n).maxMicro, 5_000_000n);
  assert.equal(collateralCheck({ action: "deposit", text: "" }, states, null).amount, null);
});

test("an account without Phoenix: the read says none, and the engine's gates answer what they answer", async () => {
  const run = await opened({ account: [ok(NO_ACCOUNT)], orderStates: [ok({ open: false, maxNotionalUsd: null, builder: false })] });
  assert.equal(run.st().account.value.state, "none");
  assert.equal(run.st().orderStates.open, false);
  // A gate that did not answer is never read as open.
  const silent = await opened({ orderStates: [no("NETWORK")] });
  assert.equal(silent.st().orderStates, null);
});

test("new TP/SL prices drop the Review of the old ones: what is signed is what is typed", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview({ kind: "protect", tif: null, sizeUnits: "0", tpUsd: 165, slUsd: 140 }))] });
  run.st().openProtect({ symbol: "SOL", side: "long", tp: "165", sl: "140" });
  await run.st().review(CONNECTION, { kind: "protect", symbol: "SOL" }, { kind: "protect", owner: OWNER, symbol: "SOL", tp: "16500", sl: "14000" });
  assert.equal(run.st().pending.intent.kind, "protect");
  run.st().setProtect({ tp: "170" });
  assert.equal(run.st().pending, null);
  assert.equal(run.st().protectForm.tp, "170");
});

test("bytes the wallet returns signed by another key than the connected one are never sent", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())], submitOrder: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: [FILL] }], settled: true })] });
  setExchangeEnv({ sign: () => async () => ({ ok: true, signed: wire(9, OTHER) }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  await run.st().confirm(CONNECTION);
  assert.equal(run.routes("submitOrder").length, 0);
  assert.equal(run.st().phase, "idle");
  assert.match(run.st().notice.text, /Not signed by this wallet\. Nothing was sent/);
});

const BOOK = { symbol: "SOL", slot: 1, asks: [{ price: 150.1, size: 2 }], bids: [{ price: 149.9, size: 1 }], observedAt: 1 };

test("the Book tab reads the open market's book; another market forgets the last one's levels", async () => {
  const run = await opened({ book: [ok(BOOK), no("PHOENIX_UNAVAILABLE")] });
  await run.st().loadBook();
  assert.deepEqual(run.routes("book").map((call) => call.args), [["SOL"]]);
  assert.equal(run.st().book.status, "ready");
  // A failed read keeps the last book with its own time, said as delayed.
  await run.st().loadBook();
  assert.equal(run.st().book.status, "failed");
  assert.equal(run.st().book.value.asks[0].price, 150.1);
  run.st().choose("BTC");
  assert.equal(run.st().book.value, null);
  run.st().setTab("book");
  assert.equal(run.st().tab, "book");
});

const CANDLES = (timeframe) => ({ symbol: "SOL", timeframe, last: [{ t: 1, o: 150, h: 151, l: 149, c: 150.5, v: 1, final: true }], mark: [], observedAt: 1 });

test("the chart reads the open market's bars at its interval; another interval or market starts again", async () => {
  const run = await opened({ candles: [ok(CANDLES("1h")), no("PHOENIX_UNAVAILABLE"), ok(CANDLES("4h"))] });
  await run.st().loadCandles();
  assert.deepEqual(run.routes("candles").map((call) => call.args), [["SOL", "1h"]]);
  assert.equal(run.st().candles.status, "ready");
  // A refused read keeps the last bars.
  await run.st().loadCandles();
  assert.equal(run.st().candles.status, "failed");
  assert.equal(run.st().candles.value.timeframe, "1h");
  run.st().setChartTimeframe("4h");
  assert.equal(run.st().chartTimeframe, "4h");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(run.routes("candles").at(-1).args, ["SOL", "4h"]);
  assert.equal(run.st().candles.value.timeframe, "4h");
  run.st().choose("BTC");
  assert.equal(run.st().candles.value, null);
});

test("the size's chip, slider and field stay one: a share writes its dollars, a typed sum moves the slider", async () => {
  const run = await opened({ ticket: [ok(figures({ order: null })), ok(figures())] });
  run.st().setDraft({ side: "long", size: { kind: "share", percent: 50 } });
  await run.st().readFigures();
  const view = ticketView(run.st());
  assert.equal(view.maxLots, "13000");
  assert.deepEqual(sizeView(run.st().draft, view.market, view.maxLots), { text: "979.87", percent: 50, chip: 50 });
  // The person types over the field: the sum is theirs, the slider follows it, the chip goes out.
  run.st().setDraft({ size: { kind: "usd", text: "490" } });
  assert.deepEqual(sizeView(run.st().draft, view.market, ticketView(run.st()).maxLots), { text: "490", percent: 25, chip: null });
  // The slider again: a share once more.
  run.st().setDraft({ size: { kind: "share", percent: 75 } });
  assert.equal(sizeView(run.st().draft, view.market, ticketView(run.st()).maxLots).chip, 75);
  // The leverage from the slider stays inside the market's range.
  run.st().setDraft({ leverage: 80 });
  assert.equal(run.st().draft.leverage, 20);
});

test("a cancel is a Review of the engine's own first, and only the one amber tap signs it", async () => {
  const cancelled = { results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: null }], settled: true };
  const run = await opened({ reviewOrder: [ok(orderReview({ kind: "cancel", tif: null, sizeUnits: "0", order: { side: "buy", sizeUnits: "1", priceUsd: 138 } }))], submitOrder: [ok(cancelled)], orderStatus: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: null }] })] });
  const [plain] = orderRows(run.st().account.value);
  await run.st().review(CONNECTION, { kind: "cancel", symbol: "SOL", leg: null }, cancelBody(OWNER, plain));
  assert.deepEqual(run.routes("reviewOrder")[0].args[0], { kind: "cancel", owner: OWNER, symbol: "SOL", order: "101" });
  assert.equal(run.st().pending.intent.kind, "cancel");
  assert.equal(run.routes("submitOrder").length, 0);
  await run.st().confirm(CONNECTION);
  assert.equal(run.routes("submitOrder").length, 1);
  assert.equal(run.st().result.receipt.outcome, "cancelled");
});

test("a position's TP/SL form: the typed prices become the engine's protect order, checked before any Review", async () => {
  const set = { results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: null }], settled: true };
  const run = await opened({ reviewOrder: [ok(orderReview({ kind: "protect", tif: null, sizeUnits: "0", tpUsd: 170, slUsd: 135 }))], submitOrder: [ok(set)], orderStatus: [ok({ results: [{ signature: SIGNATURE, state: "LANDED", reason: null, fills: null }] })] });
  run.st().openProtect({ symbol: "SOL", side: "long", tp: "165", sl: "140" });
  run.st().setProtect({ tp: "170", sl: "135" });
  const form = run.st().protectForm;
  assert.deepEqual([form.tp, form.sl], ["170", "135"]);
  const body = protectBody(OWNER, SOL, form.side, form.tp, form.sl);
  await run.st().review(CONNECTION, { kind: "protect", symbol: "SOL" }, body);
  assert.deepEqual(run.routes("reviewOrder")[0].args[0], { kind: "protect", owner: OWNER, symbol: "SOL", tp: "17000", sl: "13500" });
  await run.st().confirm(CONNECTION);
  assert.equal(run.st().result.receipt.outcome, "set");
  // Done: the form closes with the Review.
  assert.equal(run.st().protectForm, null);
});

/* ------------------------------------------------ an exit in one tap */

const CLOSE = { kind: "reduce", owner: OWNER, symbol: "SOL", size: "1", close: true, slippageBps: 50 };
const CLOSING = { kind: "close", symbol: "SOL" };
const ROW = "pos:0:SOL";
/** A close as the engine reviews it: a long of 4 SOL sold no worse than $149.25. */
const closeReview = (changes = {}) => orderReview({ kind: "reduce", side: "long", sizeLots: "4000", sizeUnits: "4", priceUsd: 149.25, notionalUsd: 600, ...changes });
const CLOSE_FILL = { sizeUnits: 4, priceUsd: 149.9, feeUsd: 0.21, realizedPnlUsd: 10.8, liquidity: "taker" };
const landedWith = (signature, fills) => ok({ results: [{ signature, state: "LANDED", reason: null, fills }], settled: true });

/** This device's key as the Futures screen hands it to the Exchange: OTHER's address signs and pays. */
function key({ opens = false, sign } = {}) {
  const heard = [];
  const delegate = { owner: OWNER, signer: OTHER, opens, sign: sign ?? (async () => ({ ok: true, signed: wire(9, OTHER) })), refused: (code) => heard.push(code) };
  setOrderDelegate(delegate);
  return { delegate, heard };
}
const KEY_SIGNATURE = signatureOfWire(wire(9, OTHER));

test("one tap: a row's close with a key that signs here is sent at once — no Review, no second button — and the table says what it filled", async (t) => {
  t.after(() => setOrderDelegate(null));
  const run = await opened({ reviewOrder: [ok(closeReview())], submitOrder: [landedWith(KEY_SIGNATURE, [CLOSE_FILL])] });
  key();
  const accountReads = run.routes("account").length;
  const stages = [];
  const stop = useExchange.subscribe((st) => {
    // Nothing of the Review is ever on screen: no card, no «asking», the ticket's phase untouched.
    assert.equal(st.pending, null);
    assert.equal(st.asking, null);
    assert.equal(st.phase, "idle");
    assert.equal(st.result, null);
    const stage = st.flights[ROW]?.stage ?? null;
    if (stages.at(-1) !== stage) stages.push(stage);
  });
  await run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  stop();
  assert.deepEqual(stages, ["building", "sending", "sent", null], "the row says where its exit is, then is free again");
  assert.equal(run.routes("reviewOrder").length, 1);
  assert.deepEqual(run.routes("reviewOrder")[0].args[0], { ...CLOSE, signer: OTHER, format: "v1" }, "the person's own tolerance, the key as its signer");
  assert.equal(run.routes("submitOrder").length, 1);
  const quick = run.st().quick;
  assert.equal(quick.ok, true);
  assert.deepEqual([quick.key, quick.receipt.outcome, quick.receipt.fills.sizeUnits, quick.receipt.fills.averageUsd, quick.receipt.fills.realizedPnlUsd], [ROW, "filled", 4, 149.9, 10.8]);
  assert.ok(run.routes("account").length > accountReads, "the positions are read again at once, not at the next beat");
});

test("one tap: a close whose record came back empty is never «nothing filled» — the position read after it decides, and nothing stays on its way", async (t) => {
  t.after(() => setOrderDelegate(null));
  const run = await opened({
    reviewOrder: [ok(closeReview()), ok(orderReview())],
    submitOrder: [landedWith(KEY_SIGNATURE, [])],
    orderStatus: [ok({ results: [{ signature: KEY_SIGNATURE, state: "LANDED", reason: null, fills: null, position: { units: 0, slot: 5 } }] }), landedWith(KEY_SIGNATURE, [CLOSE_FILL])],
  });
  key();
  await run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  const quick = run.st().quick;
  assert.notEqual(quick.receipt.outcome, "cancelled", "a real close read as «nothing filled» — never again");
  assert.deepEqual([quick.receipt.outcome, quick.receipt.fills?.sizeUnits], ["filled", 4]);
  assert.deepEqual(run.routes("orderStatus")[0].args, [OWNER, KEY_SIGNATURE, "SOL"]);
  assert.deepEqual(run.st().flights, {}, "nothing of the close is left on its way");
  assert.equal(run.st().phase, "idle");
  assert.equal(run.st().pending, null);
  // A new open is reviewed at once: nothing of the close holds it.
  setOrderDelegate(null);
  await run.st().review(CONNECTION, { kind: "open", symbol: "SOL" }, { kind: "open", owner: OWNER, symbol: "SOL", side: "long", type: "market", size: "200", slippageBps: 50 });
  assert.equal(run.routes("reviewOrder").length, 2);
  assert.notEqual(run.st().pending, null);
});

test("one tap: a second press while the first is on its way sends nothing", async (t) => {
  t.after(() => setOrderDelegate(null));
  const run = await opened({ reviewOrder: [ok(closeReview())], submitOrder: [landedWith(KEY_SIGNATURE, [CLOSE_FILL])] });
  let release;
  key({ sign: () => new Promise((resolve) => (release = () => resolve({ ok: true, signed: wire(9, OTHER) }))) });
  const first = run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  assert.equal(run.st().flights[ROW].stage, "building", "the row is taken from the press itself");
  await run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  await run.st().act(CONNECTION, CLOSING, { ...CLOSE, close: false, size: "2000" }, ROW);
  assert.equal(run.routes("reviewOrder").length, 1, "the −50% of a position being closed is not built either");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(run.st().flights[ROW].stage, "sending");
  release();
  await first;
  assert.equal(run.routes("reviewOrder").length, 1);
  assert.equal(run.routes("submitOrder").length, 1);
  assert.deepEqual(run.st().flights, {});
  // Once it is through the row takes a press again.
  key();
  await run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  assert.equal(run.routes("reviewOrder").length, 2);
  assert.equal(run.routes("submitOrder").length, 2);
});

test("the key's Review is built ahead while the person types — the tap takes it at once, no build; an old, another or a wallet's order is built anew", async (t) => {
  t.after(() => setOrderDelegate(null));
  const OPEN = { kind: "open", owner: OWNER, symbol: "SOL", side: "long", type: "market", size: "200", slippageBps: 50 };
  const run = await opened({ reviewOrder: [ok(orderReview({ ticket: "ahead-1" })), ok(orderReview({ ticket: "fresh-2" })), ok(orderReview({ ticket: "fresh-3" }))] });
  key({ opens: true });
  await run.st().prepare(CONNECTION, OPEN);
  assert.equal(run.routes("reviewOrder").length, 1);
  assert.deepEqual(run.routes("reviewOrder")[0].args[0], { ...OPEN, signer: OTHER, format: "v1" }, "built for the key");
  assert.deepEqual(run.routes("reviewOrder")[0].args[1], { ahead: true }, "counted in the window of the Reviews built ahead, never an action's");
  assert.equal(run.st().pending, null, "nothing on screen from a build ahead");
  /* Asked again at once for the same order: nothing more is built. */
  await run.st().prepare(CONNECTION, OPEN);
  assert.equal(run.routes("reviewOrder").length, 1);
  /* The tap: the very same order — the Review already built, no build on the tap. */
  run.time.pass(3_000);
  await run.st().review(CONNECTION, { kind: "open" }, OPEN);
  assert.equal(run.routes("reviewOrder").length, 1, "the tap built nothing");
  assert.equal(run.st().pending.review.ticket, "ahead-1");
  assert.equal(run.st().prepared, null, "taken once");
  /* Another size than the one built ahead: built anew on the tap. */
  useExchange.setState({ pending: null });
  run.time.pass(5_000);
  await run.st().prepare(CONNECTION, OPEN);
  await run.st().review(CONNECTION, { kind: "open" }, { ...OPEN, size: "300" });
  assert.equal(run.st().pending.review.ticket, "fresh-3", "a Review built ahead for another order is never sent");
  assert.equal(run.routes("reviewOrder").at(-1).args[1], undefined, "the tap's own build is an action");
  /* One built ahead and left too long: built anew. */
  useExchange.setState({ pending: null, prepared: { key: JSON.stringify({ ...OPEN, signer: OTHER, format: "v1" }), owner: OWNER, signer: OTHER, review: orderReview({ ticket: "stale" }), at: run.time.now() } });
  run.time.pass(13_000);
  const reviews = run.routes("reviewOrder").length;
  await run.st().review(CONNECTION, { kind: "open" }, OPEN);
  assert.equal(run.routes("reviewOrder").length, reviews + 1);
  assert.notEqual(run.st().pending.review.ticket, "stale");
  /* An order with margin from the wallet is the wallet's: never built ahead for the key. */
  useExchange.setState({ pending: null, prepared: null });
  run.time.pass(5_000);
  const before = run.routes("reviewOrder").length;
  await run.st().prepare(CONNECTION, { ...OPEN, deposit: "5000000" });
  assert.equal(run.routes("reviewOrder").length, before);
  /* No key that opens: nothing built ahead. */
  key({ opens: false });
  await run.st().prepare(CONNECTION, OPEN);
  assert.equal(run.routes("reviewOrder").length, before);
});

test("one tap: with no key that signs here a row's close opens the Review already built, for the wallet", async () => {
  setOrderDelegate(null);
  const run = await opened({ reviewOrder: [ok(closeReview())] });
  await run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  assert.deepEqual(run.st().flights, {});
  assert.equal(run.st().quick, null);
  assert.equal(run.st().phase, "idle");
  assert.equal(run.st().pending.review.ticket, "order-ticket-1", "the Review is on the card, built: one tap on «Sign in wallet» is all that is left");
  assert.equal(run.st().pending.body.signer, undefined);
  assert.equal(run.routes("reviewOrder").length, 1);
  assert.equal(run.routes("submitOrder").length, 0);
});

test("one tap: a key on an account without the lock signs the way out and never an open; margin from the wallet is the wallet's", async (t) => {
  t.after(() => setOrderDelegate(null));
  const { delegate } = key({ opens: false });
  assert.equal(delegateFor(OWNER, CLOSE), delegate);
  for (const kind of ["reduce", "protect", "cancel", "cancelAll", "cancelConditional"]) assert.equal(delegateFor(OWNER, { kind }), delegate, kind);
  assert.equal(delegateFor(OWNER, { kind: "open" }), null, "the wallet opens until the lock is set");
  assert.equal(delegateFor(OTHER, CLOSE), null, "another wallet's key signs nothing here");
  const locked = key({ opens: true }).delegate;
  assert.equal(delegateFor(OWNER, { kind: "open" }), locked);
  assert.equal(delegateFor(OWNER, { kind: "open", deposit: "5000000" }), null);
  // On the store: with the lock off, the ticket's open is built for the wallet and a close for the key.
  key({ opens: false });
  const run = await opened({ reviewOrder: [ok(orderReview()), ok(closeReview())] });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  assert.equal(run.routes("reviewOrder")[0].args[0].signer, undefined);
  run.st().back();
  await run.st().review(CONNECTION, CLOSING, CLOSE);
  assert.equal(run.routes("reviewOrder")[1].args[0].signer, OTHER);
});

test("one tap: a key the chain no longer names hands the exit to the wallet's Review at once; any other refusal is the table's one line", async (t) => {
  t.after(() => setOrderDelegate(null));
  const run = await opened({ reviewOrder: [no("DELEGATE_MISMATCH"), ok(closeReview())] });
  const { heard } = key();
  await run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  assert.deepEqual(heard, ["DELEGATE_MISMATCH"], "the switch hears it");
  assert.equal(run.routes("reviewOrder")[1].args[0].signer, undefined, "built again for the wallet, not for the key");
  assert.equal(run.st().pending.review.kind, "reduce");
  assert.deepEqual(run.st().flights, {});
  assert.equal(run.routes("submitOrder").length, 0);
  // Bytes the key would not sign are never forced: the wallet reads them on a Review of its own.
  const unsigned = await opened({ reviewOrder: [ok(closeReview())] });
  key({ sign: async () => ({ ok: false }) });
  await unsigned.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  assert.equal(unsigned.routes("reviewOrder")[1].args[0].signer, undefined);
  assert.ok(unsigned.st().pending);
  assert.equal(unsigned.routes("submitOrder").length, 0);
  // The book cannot fill it within the tolerance: nothing is sent and the line says why.
  const thin = await opened({ reviewOrder: [no("NOT_FILLABLE")] });
  key();
  await thin.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  assert.deepEqual([thin.st().quick.ok, thin.st().quick.code, thin.st().pending, thin.st().asking], [false, "NOT_FILLABLE", null, null]);
  assert.equal(thin.routes("submitOrder").length, 0);
});

test("one tap: the chain's word frees the row at once, and Phoenix's record of the fill is read after it", async (t) => {
  t.after(() => setOrderDelegate(null));
  const run = await opened({
    reviewOrder: [ok(closeReview())],
    submitOrder: [landedWith(KEY_SIGNATURE, null)],
    orderStatus: [ok({ results: [{ signature: KEY_SIGNATURE, state: "LANDED", reason: null, fills: null }] }), ok({ results: [{ signature: KEY_SIGNATURE, state: "LANDED", reason: null, fills: [CLOSE_FILL] }] })],
  });
  key();
  const seen = [];
  const stop = useExchange.subscribe((st) => {
    if (st.quick && seen.at(-1) !== `${st.quick.receipt.outcome}:${st.quick.reading}`) seen.push(`${st.quick.receipt.outcome}:${st.quick.reading}`);
  });
  await run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  stop();
  assert.deepEqual(seen, ["pending:true", "filled:false"], "«confirmed, reading the fill», then its figures");
  assert.equal(run.routes("submitOrder").length, 1, "never sent a second time");
  assert.equal(run.routes("orderStatus").length, 2);
});

test("one tap: bytes that aged before they left are built once more by themselves — and sent only on terms no worse", async (t) => {
  t.after(() => setOrderDelegate(null));
  const better = await opened({ reviewOrder: [ok(closeReview()), ok(closeReview({ ticket: "order-ticket-2", priceUsd: 149.4 }))], submitOrder: [no("TICKET_EXPIRED"), landedWith(KEY_SIGNATURE, [CLOSE_FILL])] });
  key();
  await better.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  assert.equal(better.routes("submitOrder").length, 2);
  assert.equal(better.routes("submitOrder")[1].args[0], "order-ticket-2");
  assert.equal(better.st().quick.receipt.outcome, "filled");
  const worse = await opened({ reviewOrder: [ok(closeReview()), ok(closeReview({ ticket: "order-ticket-2", priceUsd: 148.9 }))], submitOrder: [no("TICKET_EXPIRED")] });
  key();
  await worse.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  assert.equal(worse.routes("submitOrder").length, 1, "a lower floor is the person's to press again");
  assert.deepEqual([worse.st().quick.ok, worse.st().quick.code], [false, "PRICE_MOVED"]);
});

/* ------------------------------------- the wallet signs: one press is enough */

test("terms built again are worse only when the size changed or the price bound moved against the person", () => {
  const long = { kind: "reduce", side: "long", sizeLots: "4000", priceUsd: 149.25 };
  assert.equal(boundWorse(long, { ...long, priceUsd: 149.25 }), false);
  assert.equal(boundWorse(long, { ...long, priceUsd: 149.4 }), false, "a close of a long sells: a higher floor is better");
  assert.equal(boundWorse(long, { ...long, priceUsd: 149.24 }), true);
  const short = { kind: "reduce", side: "short", sizeLots: "4000", priceUsd: 150.75 };
  assert.equal(boundWorse(short, { ...short, priceUsd: 150.6 }), false, "a close of a short buys: a lower ceiling is better");
  assert.equal(boundWorse(short, { ...short, priceUsd: 150.76 }), true);
  assert.equal(boundWorse(long, { ...long, sizeLots: "3000" }), true, "another size is another order");
  assert.equal(boundWorse(long, { ...long, priceUsd: null }), true);
  assert.equal(boundWorse(long, { ...long, side: "short" }), true);
  const cancel = { kind: "cancel", side: "long", sizeLots: "0", priceUsd: null };
  assert.equal(boundWorse(cancel, cancel), false, "a cancel has no price to move");
  assert.equal(boundWorse({ kind: "open", side: "long", sizeLots: "200", priceUsd: 150.75 }, { kind: "open", side: "long", sizeLots: "200", priceUsd: 150.8 }), true, "an open buys");
});

test("the wallet signs a close: a Review that aged while it was read is built again and the wallet asked in the same press", async () => {
  setOrderDelegate(null);
  let asked = 0;
  const run = await opened({ reviewOrder: [ok(closeReview()), ok(closeReview({ ticket: "order-ticket-2", priceUsd: 149.3 }))], submitOrder: [landedWith(SIGNATURE, [CLOSE_FILL])] });
  setExchangeEnv({ sign: () => async () => ((asked += 1), { ok: true, signed: SIGNED }) });
  await run.st().act(CONNECTION, CLOSING, CLOSE, ROW);
  run.time.pass(25_000);
  await run.st().confirm(CONNECTION);
  assert.equal(asked, 1, "no second press for the same close");
  assert.equal(run.routes("submitOrder")[0].args[0], "order-ticket-2", "the fresh bytes are the ones signed");
  assert.equal(run.st().phase, "done");
  assert.equal(run.st().result.receipt.outcome, "filled");
});

test("the wallet signs a close: a floor that moved against the person is shown first, with one line and the button", async () => {
  setOrderDelegate(null);
  let asked = 0;
  const run = await opened({ reviewOrder: [ok(closeReview()), ok(closeReview({ ticket: "order-ticket-2", priceUsd: 148.9 }))] });
  setExchangeEnv({ sign: () => async () => ((asked += 1), { ok: true, signed: SIGNED }) });
  await run.st().review(CONNECTION, CLOSING, CLOSE);
  run.time.pass(25_000);
  await run.st().confirm(CONNECTION);
  assert.equal(asked, 0);
  assert.equal(run.st().phase, "idle");
  assert.equal(run.st().pending.review.priceUsd, 148.9);
  assert.equal(run.st().notice.tone, "warn");
  assert.equal(run.routes("submitOrder").length, 0);
});

test("the wallet signs a close: a wallet window that outlived the bytes is asked again by itself — a few times, never for good", async () => {
  setOrderDelegate(null);
  let asked = 0;
  const run = await opened({ reviewOrder: [ok(closeReview())], submitOrder: [landedWith(SIGNATURE, [CLOSE_FILL])] });
  setExchangeEnv({ sign: () => async () => ((asked += 1) < 3 ? { ok: false, timedOut: true } : { ok: true, signed: SIGNED }) });
  await run.st().review(CONNECTION, CLOSING, CLOSE);
  await run.st().confirm(CONNECTION);
  assert.equal(asked, 3, "the window that stayed hidden twice is raised a third time without a press");
  assert.equal(run.routes("reviewOrder").length, 3);
  assert.equal(run.routes("submitOrder").length, 1);
  assert.equal(run.st().result.receipt.outcome, "filled");
  // A wallet that never answers: after a few rounds the Review waits for the person, and nothing was sent.
  const silent = await opened({ reviewOrder: [ok(closeReview())] });
  let rounds = 0;
  setExchangeEnv({ sign: () => async () => ((rounds += 1), { ok: false, timedOut: true }) });
  await silent.st().review(CONNECTION, CLOSING, CLOSE);
  await silent.st().confirm(CONNECTION);
  assert.equal(rounds, 4, "the first ask and three more");
  assert.equal(silent.st().phase, "idle");
  assert.ok(silent.st().pending, "the Review stays to sign");
  assert.match(silent.st().notice.text, /Nothing was sent/);
  assert.equal(silent.routes("submitOrder").length, 0);
});

test("an open is never signed on terms the person did not read: its Review built again is always shown first", async () => {
  setOrderDelegate(null);
  let asked = 0;
  const run = await opened({ reviewOrder: [ok(orderReview()), ok(orderReview({ ticket: "order-ticket-2", priceUsd: 150.7 }))] });
  setExchangeEnv({ sign: () => async () => ((asked += 1), { ok: false, timedOut: true }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  await run.st().confirm(CONNECTION);
  assert.equal(asked, 1, "better terms or not, the wallet is not asked again by itself for an order that adds risk");
  assert.equal(run.st().pending.review.ticket, "order-ticket-2");
  assert.equal(run.st().notice.tone, "warn");
});

/* ------------------------------------------------------------------ A second transaction in the same approval */

const BET = wire(4);
const BET_SIGNED = wire(5);

test("the wallet signs the order and the bet in one approval; the order goes, the bet only comes back", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())], submitOrder: [landedWith(SIGNATURE, [FILL])] });
  const asked = [];
  setExchangeEnv({ sign: () => async () => assert.fail("never one at a time"), signMany: () => async (wires) => (asked.push(wires), { ok: true, signed: [SIGNED, BET_SIGNED] }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  let bet = null;
  await run.st().confirm(CONNECTION, { wire: BET, signed: (signed) => (bet = signed) });
  assert.equal(asked.length, 1, "one wallet window");
  assert.equal(asked[0].length, 2);
  assert.equal(asked[0][1], BET, "the bet after the order's own bytes");
  assert.equal(bet, BET_SIGNED);
  assert.equal(run.routes("submitOrder").length, 1);
  assert.deepEqual(run.routes("submitOrder")[0].args[1], [SIGNED], "only the order is sent here");
  assert.equal(run.st().phase, "done");
});

test("the wallet says no to the pair: nothing is sent, the Review stays", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())] });
  setExchangeEnv({ signMany: () => async () => ({ ok: false }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  let bet = null;
  await run.st().confirm(CONNECTION, { wire: BET, signed: (signed) => (bet = signed) });
  assert.equal(bet, null);
  assert.equal(run.routes("submitOrder").length, 0);
  assert.ok(run.st().pending);
  assert.match(run.st().notice.text, /Nothing was sent/);
});

test("a bet the wallet did not sign as itself stops the order before it is sent", async () => {
  const run = await opened({ reviewOrder: [ok(orderReview())] });
  setExchangeEnv({ signMany: () => async () => ({ ok: true, signed: [SIGNED, wire(5, OTHER)] }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  let bet = null;
  await run.st().confirm(CONNECTION, { wire: BET, signed: (signed) => (bet = signed) });
  assert.equal(bet, null);
  assert.equal(run.routes("submitOrder").length, 0);
});

test("with the trader's key the bet is the wallet's one window, asked first; then the key sends the order", async (t) => {
  t.after(() => setOrderDelegate(null));
  const run = await opened({ reviewOrder: [ok(orderReview())], submitOrder: [landedWith(KEY_SIGNATURE, [FILL])] });
  const order = [];
  key({ opens: true, sign: async () => (order.push("key"), { ok: true, signed: wire(9, OTHER) }) });
  setExchangeEnv({ sign: () => async (unsigned) => (order.push(`wallet:${unsigned === BET ? "bet" : "other"}`), { ok: true, signed: BET_SIGNED }), signMany: () => async () => assert.fail("no pair with a key") });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  assert.equal(run.st().pending.body.signer, OTHER);
  let bet = null;
  await run.st().confirm(CONNECTION, { wire: BET, signed: (signed) => (bet = signed) });
  assert.deepEqual(order, ["wallet:bet", "key"]);
  assert.equal(bet, BET_SIGNED);
  assert.equal(run.routes("submitOrder").length, 1);
});

test("with the trader's key, a «no» to the bet in the wallet sends nothing — not even the key's order", async (t) => {
  t.after(() => setOrderDelegate(null));
  const run = await opened({ reviewOrder: [ok(orderReview())] });
  let keySigned = 0;
  key({ opens: true, sign: async () => ((keySigned += 1), { ok: true, signed: wire(9, OTHER) }) });
  setExchangeEnv({ sign: () => async () => ({ ok: false }) });
  run.st().setDraft({ side: "long", size: { kind: "usd", text: "30" } });
  await run.st().review(CONNECTION, { kind: "open" });
  await run.st().confirm(CONNECTION, { wire: BET, signed: () => assert.fail("nothing signed") });
  assert.equal(keySigned, 0);
  assert.equal(run.routes("submitOrder").length, 0);
  assert.match(run.st().notice.text, /Nothing was sent/);
});
