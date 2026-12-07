// Run from repo root: node --test lib/core/venues/dflow-equities/lane.test.mjs
//
// The equities lane from the route's choice to an order's end, on a stand for DFlow's HTTP and a stand for the node:
// the transactions are version-1 messages built here as DFlow's RFQ order program states them (`./testing.mjs`), the
// events and accounts are the program's own layouts. Nothing here reaches a network.
import assert from "node:assert/strict";
import test from "node:test";

import { getBase58Decoder } from "@solana/kit";

import { associatedTokenAccount } from "../../../attribution/ata.ts";
import { feeWalletOf } from "../../../attribution/registry.ts";
import { createMemoryGuardStore } from "../../../guard/store.ts";
import { DFLOW_EQUITIES_SUBMIT_URL, resolveDFlowEquitiesEndpoint } from "../../../solana/dflow.ts";
import { decodeSwapWireBase64 } from "../../../solana/swap-wire.ts";
import { FEE_POLICY_V2 } from "../../fee-policy.ts";
import {
  equitiesCandidate,
  equitiesExecute,
  equitiesLaneOf,
  equitiesOpenOrders,
  equitiesOrder,
  equitiesStatus,
  equityFeeBps,
  equityProviderQuotes,
  laneAsked,
  mintsOfTicker,
  providersInOrder,
  resetEquitiesLane,
} from "./lane.server.ts";
import { innerOf, landedAccountsOf, landedInnerOf } from "./gate.server.ts";
import { ORDER_EVENT_TYPES } from "./rfq-program.ts";
import { closedStandOf, escrowStandOf, fillStandOf, shortfallOf } from "./status.ts";
import { PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, USDC, cast, feeEvent, fresh, orderAccount, orderEvent, orderInstructions, signedBy, tokenAccount, wallet, wireOf } from "./testing.mjs";

const FEE_WALLET = feeWalletOf("stocks");
const FEE_ACCOUNT = await associatedTokenAccount(FEE_WALLET, USDC);
/* Wednesday 2 December 2026, 10:00 in New York: inside the market makers' window. */
const OPEN_HOURS = Date.parse("2026-12-02T10:00:00-05:00");
const SATURDAY = Date.parse("2026-12-05T10:00:00-05:00");
const SIGNATURE_OF_FILL = "3yJ3vn1n6YxUSQpBHkbHV8XbYVvxvBhKHkS8sFwcGgG6ENcCM8dUNCrbAwuFJqmhkj6oyfuzBN9D5yXTvZ8QGdbX";
const base58 = getBase58Decoder();

const AMOUNT = 50_000_000n;
const GROSS = 17_510_237_444n;
const FEE = 17_510_237n;
const NET = GROSS - FEE;

const rpcAccount = (state) => (state ? { owner: state.owner, lamports: Number(state.lamports), data: [Buffer.from(state.data).toString("base64"), "base64"] } : null);

/**
 * One trade's world: DFlow's answers and the node's, each bendable. `side` — `sell` at once (a fill in the same
 * transaction) or `buy` placed now and filled later.
 */
function scene({ side = "sell", bend = {}, env = {} } = {}) {
  resetEquitiesLane();
  const c = cast({ feeAccount: FEE_ACCOUNT, feeWallet: FEE_WALLET });
  const person = c.person.pubkey;
  const later = side === "buy";
  const amount = later ? 1_000_000_000n : AMOUNT;
  const built = later ? orderInstructions(c, { side: "buy", fill: false, amount, bend: bend.bytes ?? {} }) : orderInstructions(c, { bend: bend.bytes ?? {} });
  const wire = wireOf(c, built.instructions);
  const statics = decodeSwapWireBase64(wire).wire.staticAccounts;
  const other = fresh();
  const trade = later ? { inputMint: USDC, outputMint: c.stock, amountRaw: amount.toString() } : { inputMint: c.stock, outputMint: USDC, amountRaw: amount.toString() };
  const answer = later
    ? { inputMint: USDC, inAmount: amount.toString(), outputMint: c.stock, outAmount: "2834218", otherAmountThreshold: "2820047", minOutAmount: "2820047", slippageBps: 50, platformFee: { amount: "1000000", feeBps: 10, mode: "inputMint" }, priceImpactPct: "0", contextSlot: 1, executionMode: "async", transaction: wire, transactionVersion: "v1", submitEndpointRequired: bend.throughNode ? undefined : true, underlyingTicker: "AAPL", revertMint: USDC, outAmountScaledUi: "2.84148" }
    : { inputMint: c.stock, inAmount: amount.toString(), outputMint: USDC, outAmount: NET.toString(), otherAmountThreshold: NET.toString(), minOutAmount: NET.toString(), slippageBps: 0, platformFee: { amount: FEE.toString(), feeBps: 10, mode: "outputMint" }, priceImpactPct: "0", contextSlot: 1, executionMode: "sync", transaction: wire, transactionVersion: "v1", lastValidBlockHeight: 454_384_160, submitEndpointRequired: true, underlyingTicker: "AAPL", inAmountScaledUi: "50.026597" };

  const world = {
    orderAnswer: { status: 200, body: bend.answer ? bend.answer(answer) : answer },
    submit: { body: { jsonrpc: "2.0", id: 1, result: SIGNATURE_OF_FILL } },
    status: { status: 404, body: { code: "not_found", msg: "x" } },
    fate: "unseen",
    alive: true,
    slot: 476_372_550,
    feeAccountState: tokenAccount({ mint: USDC, owner: FEE_WALLET, amount: 12_742n }),
    landed: null,
    sendFails: false,
    simulationFails: false,
    now: OPEN_HOURS,
    orderHeld: true,
    history: [],
  };
  const calls = { equities: 0, order: [], submit: [], status: [], simulate: 0, send: [], landed: [], history: [] };
  const fetchImpl = async (url, init) => {
    const at = new URL(String(url));
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (at.href === DFLOW_EQUITIES_SUBMIT_URL) {
      calls.submit.push(JSON.parse(init.body).params[0]);
      if (world.submitGate) await world.submitGate;
      return json(world.submit.status ?? 200, world.submit.body);
    }
    if (at.pathname === "/equities") {
      calls.equities += 1;
      return json(200, [
        { ticker: "AAPL", mint: c.stock, provider: "backpack" },
        { ticker: "AAPL", mint: other, provider: "xstocks" },
      ]);
    }
    if (at.pathname === "/order") {
      calls.order.push(Object.fromEntries(at.searchParams));
      return json(world.orderAnswer.status, world.orderAnswer.body);
    }
    if (at.pathname === "/order-status") {
      calls.status.push(Object.fromEntries(at.searchParams));
      return json(world.status.status ?? 200, world.status.body);
    }
    return json(404, {});
  };

  const before = later
    ? { [person]: wallet(1_000_000_000), [c.personUsdc]: tokenAccount({ mint: USDC, owner: person, amount: 1_500_000_000n }) }
    : { [person]: wallet(1_000_000_000), [c.personStock]: tokenAccount({ mint: c.stock, owner: person, amount: 80_000_000n, program: TOKEN_2022_PROGRAM }) };
  const quotedIn = 999_000_000n;
  const quotedOut = 2_836_000n;
  const after = later
    ? {
        [person]: wallet(1_000_000_000n - 5_106_680n),
        [c.personUsdc]: tokenAccount({ mint: USDC, owner: person, amount: 1_500_000_000n - (bend.spent ?? amount) }),
        [c.vault]: tokenAccount({ mint: USDC, owner: c.order, amount }),
        [c.order]: orderAccount({ refundWallet: bend.refundTo ?? person, destinationWallet: person, maker: c.maker, inputMint: USDC, outputMint: c.stock, feeAccount: FEE_ACCOUNT, quotedIn, quotedOut, platformFeeUbps: 1000, flags: 1, lastFillableSlot: 476_372_700n }),
      }
    : {
        [person]: wallet(1_000_000_000n - 11_347n),
        [c.personStock]: tokenAccount({ mint: c.stock, owner: person, amount: 80_000_000n - (bend.spent ?? amount), program: TOKEN_2022_PROGRAM }),
        [c.personUsdc]: tokenAccount({ mint: USDC, owner: person, amount: bend.got ?? NET }),
        [FEE_ACCOUNT]: tokenAccount({ mint: USDC, owner: FEE_WALLET, amount: 12_742n + (bend.feePaid ?? FEE) }),
      };
  const base = { order: c.order, maker: c.maker, refundWallet: person, destinationWallet: person, inputMint: trade.inputMint, outputMint: trade.outputMint, quotedIn: later ? quotedIn : AMOUNT, quotedOut: later ? quotedOut : GROSS, platformFeeUbps: 1000 };
  const events = later
    ? [orderEvent({ ...base, eventType: ORDER_EVENT_TYPES.open, inputAmount: amount })]
    : [
        orderEvent({ ...base, eventType: ORDER_EVENT_TYPES.open, inputAmount: amount }),
        orderEvent({ ...base, eventType: ORDER_EVENT_TYPES.fill, inputAmount: amount, outputAmount: bend.got ?? NET, feeMint: USDC, feeAmount: FEE }),
        feeEvent({ account: bend.feeTo ?? FEE_ACCOUNT, mint: USDC, amount: FEE }),
      ];
  /* As `simulateTransaction` answers on mainnet: programs by address, the system's own call decoded with no data. */
  const innerOfEvents = (list) => [
    {
      index: 1,
      instructions: [
        { parsed: { info: { lamports: 2_235_200, newAccount: c.order, owner: c.program, source: person, space: 312 }, type: "createAccountAllowPrefund" }, program: "system", programId: SYSTEM_PROGRAM, stackHeight: 2 },
        ...list.map((data) => ({ programId: c.program, accounts: [c.order], data: base58.decode(data), stackHeight: 2 })),
      ],
    },
  ];
  const now = (address) => (address === FEE_ACCOUNT ? world.feeAccountState : (before[address] ?? null));
  const rpc = {
    accounts: async (addresses) => addresses.map((address) => (address === c.order ? (world.orderHeld ? rpcAccount(after[c.order]) : null) : rpcAccount(now(address)))),
    simulate: async (bytes, addresses) => {
      calls.simulate += 1;
      assert.equal(bytes, world.orderAnswer.body.transaction ?? wire, "the very bytes DFlow gave are simulated");
      if (world.simulationFails) return { err: { InstructionError: [1, "Custom"] }, accounts: null, inner: null };
      return { err: null, accounts: addresses.map((address) => rpcAccount(after[address] ?? now(address))), inner: bend.noEvents ? null : innerOfEvents(events) };
    },
    signature: async () => world.fate,
    blockhashValid: async () => world.alive,
    slot: async () => world.slot,
    landedInner: async (...args) => {
      calls.landed.push(args);
      return typeof world.landed === "function" ? world.landed(...args) : world.landed;
    },
    history: async (address) => {
      calls.history.push(address);
      return world.history;
    },
    send: async (bytes) => {
      calls.send.push(bytes);
      if (world.sendFails) throw new Error("preflight");
      return "sent";
    },
  };
  const store = createMemoryGuardStore();
  const deps = { env: { RYNTRA_DFLOW_API_KEY: "test-key", ...env }, fetchImpl, rpc, store, now: () => world.now };
  /* DFlow's next answer for the same trade: the same order, other bytes (another priority fee), as a fresh blockhash gives. */
  let rebuilt = 0n;
  const another = () => {
    rebuilt += 1n;
    world.orderAnswer = { status: 200, body: { ...world.orderAnswer.body, transaction: wireOf(c, built.instructions, 1_347n + rebuilt) } };
  };
  return { c, person, trade, wire, world, calls, deps, other, later, events, statics, another };
}

const signedOrder = async (s) => {
  const order = await equitiesOrder({ ...s.trade, person: s.person }, s.deps);
  assert.equal(order.ok, true, order.reason);
  return { order, signed: await signedBy(order.transactionBase64, s.c.person) };
};

/* ------------------------------------------------------------------ the route's choice */

test("the lane is there with DFlow's key and no switch; `closed` removes it and nothing else", () => {
  resetEquitiesLane();
  assert.equal(equitiesLaneOf({ env: {} }), null);
  assert.notEqual(equitiesLaneOf({ env: { RYNTRA_DFLOW_API_KEY: "k" } }), null);
  assert.equal(equitiesLaneOf({ env: { RYNTRA_DFLOW_API_KEY: "k", RYNTRA_DFLOW_EQUITIES: "closed" } }), null);
  assert.notEqual(equitiesLaneOf({ env: { RYNTRA_DFLOW_API_KEY: "k", RYNTRA_DFLOW_SPOT: "closed" } }), null);
  assert.equal(resolveDFlowEquitiesEndpoint({ RYNTRA_DFLOW_API_KEY: "k", RYNTRA_DFLOW_EQUITIES: "closed" }), null);
});

test("inside the hours, for a listed stock against USDC and a wallet, the market makers are asked — and win only where they pay more", async () => {
  const s = scene();
  const worse = { inRaw: AMOUNT.toString(), outRaw: (NET - 5_000_000n).toString() };
  const candidate = await equitiesCandidate({ ...s.trade, person: s.person }, worse, s.deps);
  assert.deepEqual(candidate.candidate, { venue: "equities", inRaw: AMOUNT.toString(), outRaw: NET.toString() });
  assert.equal(candidate.wins, true);
  assert.equal(candidate.edgeBps > 0, true);
  assert.equal(candidate.feeBps, FEE_POLICY_V2.BACKPACK.bps);
  assert.equal(candidate.settles, "now");
  /* DFlow was asked for the person's wallet, with Ryntra's fee into the fee wallet's USDC account — the output of a sale. */
  assert.deepEqual(s.calls.order[0], { inputMint: s.c.stock, outputMint: USDC, amount: AMOUNT.toString(), enableRfq: "true", transactionVersion: "v1", userPublicKey: s.person, platformFeeBps: "10", platformFeeMode: "outputMint", feeAccount: FEE_ACCOUNT });
  /* A price is nothing to simulate, and the same ask within seconds does not reach the market makers twice. */
  assert.equal(s.calls.simulate, 0);
  await equitiesCandidate({ ...s.trade, person: s.person }, worse, s.deps);
  assert.equal(s.calls.order.length, 1);

  /* The pools pay more, or the same: the pools' route stands. */
  const better = await equitiesCandidate({ ...s.trade, person: s.person }, { inRaw: AMOUNT.toString(), outRaw: (NET + 1n).toString() }, s.deps);
  assert.deepEqual([better.wins, better.edgeBps], [false, null]);
  const same = await equitiesCandidate({ ...s.trade, person: s.person }, { inRaw: AMOUNT.toString(), outRaw: NET.toString() }, s.deps);
  assert.equal(same.wins, false);
  /* With no price of the engine's own, the market makers' is the only one. */
  assert.equal((await equitiesCandidate({ ...s.trade, person: s.person }, null, s.deps)).wins, true);
});

test("the route is chosen on what the bytes hold DFlow to: a figure above the fill's own price never wins, nor is it shown", async () => {
  /* DFlow says ten USDC more than its fill's price gives her. */
  const s = scene({ bend: { answer: (answer) => ({ ...answer, outAmount: (NET + 10_000_000n).toString() }) } });
  const engine = { inRaw: AMOUNT.toString(), outRaw: (NET + 1n).toString() };
  const candidate = await equitiesCandidate({ ...s.trade, person: s.person }, engine, s.deps);
  assert.deepEqual([candidate.wins, candidate.candidate.outRaw], [false, NET.toString()]);
  /* An order that fills later: the least its order may give is what the route is chosen on. */
  const later = scene({ side: "buy" });
  const above = await equitiesCandidate({ ...later.trade, person: later.person }, { inRaw: "1000000000", outRaw: "2820048" }, later.deps);
  assert.equal(above.wins, false);
  const below = await equitiesCandidate({ ...later.trade, person: later.person }, { inRaw: "1000000000", outRaw: "2820046" }, later.deps);
  assert.equal(below.wins, true);
});

test("the lane steps aside in silence: outside the hours, a pair it does not trade, no wallet, the switch — never by where a request comes from", async () => {
  const weekend = scene();
  weekend.world.now = SATURDAY;
  assert.equal(await equitiesCandidate({ ...weekend.trade, person: weekend.person }, null, weekend.deps), null);
  assert.deepEqual(await laneAsked(weekend.trade, weekend.person, weekend.deps), { aside: "HOURS" });
  assert.equal(weekend.calls.order.length, 0);

  const s = scene();
  assert.equal(await equitiesCandidate({ ...s.trade, person: null }, null, s.deps), null, "a market maker quotes a wallet");
  assert.equal(await equitiesCandidate({ inputMint: fresh(), outputMint: USDC, amountRaw: "5", person: s.person }, null, s.deps), null, "a coin DFlow does not list");
  assert.equal(await equitiesCandidate({ inputMint: s.c.stock, outputMint: s.other, amountRaw: "5", person: s.person }, null, s.deps), null, "a stock against a stock");
  assert.equal(await equitiesCandidate({ inputMint: s.c.stock, outputMint: "So11111111111111111111111111111111111111112", amountRaw: "5", person: s.person }, null, s.deps), null, "a stock against SOL stays on the engine's route");
  assert.equal(s.calls.order.length, 0);

  const closed = scene({ env: { RYNTRA_DFLOW_EQUITIES: "closed" } });
  assert.equal(await equitiesCandidate({ ...closed.trade, person: closed.person }, null, closed.deps), null);
  assert.deepEqual([closed.calls.equities, closed.calls.order.length], [0, 0]);
});

test("no candidate on DFlow's refusal, a route through pools, bytes the gate refuses, or a fee account that is not there", async () => {
  const none = scene();
  none.world.orderAnswer = { status: 400, body: { code: "route_not_found", msg: "Route not found" } };
  assert.equal(await equitiesCandidate({ ...none.trade, person: none.person }, null, none.deps), null);

  const pools = scene({ bend: { answer: (answer) => ({ ...answer, underlyingTicker: undefined, submitEndpointRequired: undefined, routePlan: [] }) } });
  assert.equal(await equitiesCandidate({ ...pools.trade, person: pools.person }, null, pools.deps), null);

  const tampered = scene({ bend: { bytes: { destinationWallet: fresh() } } });
  assert.equal(await equitiesCandidate({ ...tampered.trade, person: tampered.person }, null, tampered.deps), null);

  const noFee = scene();
  noFee.world.feeAccountState = null;
  assert.equal(await equitiesCandidate({ ...noFee.trade, person: noFee.person }, null, noFee.deps), null);
  assert.deepEqual(await laneAsked(noFee.trade, noFee.person, noFee.deps), { aside: "FEE_ACCOUNT" });
  assert.equal(noFee.calls.order.length, 0, "without the fee account DFlow is not asked");
  const frozen = scene();
  frozen.world.feeAccountState = tokenAccount({ mint: USDC, owner: FEE_WALLET, amount: 1n, frozen: true });
  assert.deepEqual(await laneAsked(frozen.trade, frozen.person, frozen.deps), { aside: "FEE_ACCOUNT" });

  const notEnabled = scene();
  notEnabled.world.orderAnswer = { status: 404, body: { code: "not_found", msg: "x" } };
  assert.equal(await equitiesCandidate({ ...notEnabled.trade, person: notEnabled.person }, null, notEnabled.deps), null);
});

test("the table's rate for each issuer DFlow names, and the standard rate for one it does not", () => {
  assert.equal(equityFeeBps("backpack"), FEE_POLICY_V2.BACKPACK.bps);
  assert.equal(equityFeeBps("xstocks"), FEE_POLICY_V2.XSTOCK.bps);
  assert.equal(equityFeeBps("somebody-new"), 10);
});

/* ------------------------------------------------------------------ an order filled in its own transaction */

test("an order through the gate: the bytes as DFlow gave them, what she pays and gets, kept under the hash of its message", async () => {
  const s = scene();
  const order = await equitiesOrder({ ...s.trade, person: s.person }, s.deps);
  assert.equal(order.ok, true, order.reason);
  assert.equal(order.transactionBase64, s.wire);
  assert.deepEqual([order.youPayRaw, order.youGetRaw, order.feeBps, order.filledInTransaction], [AMOUNT.toString(), NET.toString(), 10, true]);
  assert.deepEqual(order.settles, { mode: "now" });
  assert.deepEqual(order.programs, [s.c.program]);
  assert.match(order.key, /^[0-9a-f]{64}$/);
  assert.equal(Date.parse(order.expiresAt) - OPEN_HOURS, 25_000);
  assert.equal(s.calls.simulate, 1);
  assert.equal(s.calls.submit.length + s.calls.send.length, 0, "nothing is sent by an order");
});

test("an order whose effects do not hold is refused with the gate's own code; a simulation that fails refuses too", async () => {
  const code = async (bend, prepare) => {
    const s = scene({ bend });
    prepare?.(s);
    const order = await equitiesOrder({ ...s.trade, person: s.person }, s.deps);
    assert.equal(order.ok, false);
    return order.code;
  };
  assert.equal(await code({ spent: AMOUNT + 9n }), "EQUITIES_INPUT_OVER_TICKET");
  assert.equal(await code({ got: NET - 1n }), "EQUITIES_OUTPUT_SHORT");
  assert.equal(await code({ feePaid: 0n }), "EQUITIES_FEE_MISSING");
  assert.equal(await code({ feeTo: fresh() }), "EQUITIES_FEE_ELSEWHERE");
  assert.equal(await code({ noEvents: true }), "EQUITIES_EVENTS_UNREAD");
  assert.equal(await code({ bytes: { refundWallet: fresh() } }), "EQUITIES_REFUND_NOT_PERSON");
  assert.equal(await code({ bytes: { feeRecipient: fresh() } }), "EQUITIES_FEE_ELSEWHERE");
  assert.equal(await code({}, (s) => (s.world.simulationFails = true)), "EQUITIES_SIMULATION");
  assert.equal(await code({}, (s) => (s.world.orderAnswer = { status: 400, body: { code: "route_not_found", msg: "x" } })), "EQUITIES_NO_QUOTE");
});

test("the send: only the reviewed message with her signature, handed to DFlow's submit endpoint exactly as signed, once", async () => {
  const s = scene();
  const { order, signed } = await signedOrder(s);
  /* The unsigned bytes, somebody else's signature, another transaction — none goes. */
  assert.equal((await equitiesExecute({ key: order.key, signedBase64: order.transactionBase64 }, s.deps)).code, "EQUITIES_SIGNED");
  assert.equal((await equitiesExecute({ key: order.key, signedBase64: await signedBy(order.transactionBase64, { pubkey: s.person, privateKey: cast().person.privateKey }) }, s.deps)).code, "EQUITIES_SIGNED");
  const another = scene();
  assert.equal((await equitiesExecute({ key: order.key, signedBase64: await signedBy(another.wire, another.c.person) }, s.deps)).code, "EQUITIES_SIGNED");
  assert.equal((await equitiesExecute({ key: "0".repeat(64), signedBase64: signed }, s.deps)).code, "EQUITIES_UNKNOWN");
  assert.equal(s.calls.submit.length, 0);

  const sent = await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  assert.deepEqual([sent.ok, sent.status, sent.done], [true, "SUBMITTED", false]);
  assert.deepEqual(s.calls.submit, [signed], "the submit endpoint got the signed bytes, byte for byte");
  assert.equal(s.calls.send.length, 0);
  assert.match(sent.txHash, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  /* A second press hands nothing on again: it reads where the order stands. */
  const again = await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  assert.equal(again.ok, true);
  assert.equal(s.calls.submit.length, 1);
});

test("a fill read back from the chain: landed — what its event says it delivered; landed and failed; never landed", async () => {
  const s = scene();
  const { order, signed } = await signedOrder(s);
  await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  assert.deepEqual([(await equitiesStatus({ key: order.key }, s.deps)).status, s.calls.status.length], ["SUBMITTED", 0], "a fill at once has no status at DFlow");
  s.world.fate = "landed";
  s.world.landed = s.events.slice(0, 2).map((data) => ({ program: s.c.program, data }));
  const filled = await equitiesStatus({ key: order.key }, s.deps);
  assert.deepEqual([filled.done, filled.status, filled.shortRaw], [true, "CONFIRMED", null]);
  assert.deepEqual(filled.orders, [{ orderId: s.c.order, type: "fill", status: "FILLED", details: { fillTxHash: filled.txHash, deliveredAmountRaw: NET.toString() } }]);
  /* Over: read from the book from now on. */
  s.world.fate = "unseen";
  assert.equal((await equitiesStatus({ key: order.key }, s.deps)).done, true);

  const failed = scene();
  const second = await signedOrder(failed);
  await equitiesExecute({ key: second.order.key, signedBase64: second.signed }, failed.deps);
  failed.world.fate = "failed";
  assert.equal((await equitiesStatus({ key: second.order.key }, failed.deps)).code, "EQUITIES_TRANSACTION_FAILED");

  const lost = scene();
  const third = await signedOrder(lost);
  await equitiesExecute({ key: third.order.key, signedBase64: third.signed }, lost.deps);
  lost.world.alive = false;
  assert.equal((await equitiesStatus({ key: third.order.key }, lost.deps)).ok, true, "a blockhash just gone is not yet the end");
  lost.world.now += 6_000;
  assert.equal((await equitiesStatus({ key: third.order.key }, lost.deps)).code, "EQUITIES_TRANSACTION_EXPIRED");
  assert.equal((await equitiesStatus({ key: third.order.key }, lost.deps)).code, "EQUITIES_TRANSACTION_EXPIRED");
});

test("the market maker's last look and the submit endpoint's other answers: nothing traded is said only where DFlow says nothing was submitted", async () => {
  const sendWith = async (submit) => {
    const s = scene();
    const { order, signed } = await signedOrder(s);
    s.world.submit = submit;
    return { s, order, answer: await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps) };
  };
  const rejected = (reason) => ({ body: { jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Transaction rejected", data: { reason } } } });
  assert.equal((await sendWith(rejected("declined"))).answer.code, "EQUITIES_ORDER_NOT_PLACED");
  assert.equal((await sendWith(rejected("quote_expired"))).answer.code, "EQUITIES_QUOTE_EXPIRED");
  assert.equal((await sendWith({ body: { jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Blockhash not found" } } })).answer.code, "EQUITIES_TRANSACTION_EXPIRED");
  assert.equal((await sendWith({ body: { jsonrpc: "2.0", id: 1, error: { code: -32003, message: "x" } } })).answer.code, "EQUITIES_INVALID_TRANSACTION");

  /* An unknown outcome: not «nothing traded» — her signature is read from the chain until the blockhash is gone. */
  const unknown = await sendWith({ status: 504, body: {} });
  assert.deepEqual([unknown.answer.ok, unknown.answer.status, unknown.answer.done], [true, "UNKNOWN", false]);
  unknown.s.world.fate = "landed";
  assert.equal((await equitiesStatus({ key: unknown.order.key }, unknown.s.deps)).done, true);
  assert.equal(unknown.s.calls.submit.length, 1, "bytes that may have gone are never handed in again");

  /* Not taken (a full window): the very same bytes are handed in again when the status is asked. */
  const busy = await sendWith({ status: 429, body: {} });
  assert.deepEqual([busy.answer.ok, busy.answer.status], [true, "UNKNOWN"]);
  busy.s.world.submit = { body: { jsonrpc: "2.0", id: 1, result: SIGNATURE_OF_FILL } };
  assert.equal((await equitiesStatus({ key: busy.order.key }, busy.s.deps)).status, "SUBMITTED");
  assert.deepEqual(busy.s.calls.submit[1], busy.s.calls.submit[0]);

  /* A key the submit endpoint does not take: nothing traded, and the lane is left alone for a while. */
  const forbidden = await sendWith({ status: 403, body: {} });
  assert.equal(forbidden.answer.code, "EQUITIES_FORBIDDEN");
  assert.equal(equitiesLaneOf(forbidden.s.deps), null);
  resetEquitiesLane();
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
const bookOf = (s) => s.deps.store.collection("dflowEquityOrders");

test("the hand-over: her signature and «maybe handed» are one record before a byte leaves; a read meanwhile hands nothing on again", async () => {
  const s = scene();
  const { order, signed } = await signedOrder(s);
  let release;
  s.world.submitGate = new Promise((resolve) => (release = resolve));
  const sending = equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  while (s.calls.submit.length === 0) await tick();
  /* The bytes are with DFlow now: the book already holds them, her signature and «maybe». */
  const row = await bookOf(s).get(order.key);
  assert.deepEqual([row.signed, row.relayed, row.relays, typeof row.signature], [signed, "maybe", 1, "string"]);
  /* The «Portfolio»'s poll and a second press at this very moment: each reads, neither hands the bytes on. */
  const [read, press] = await Promise.all([equitiesStatus({ key: order.key }, s.deps), equitiesExecute({ key: order.key, signedBase64: signed }, s.deps)]);
  assert.deepEqual([read.ok, read.done, press.ok, press.done], [true, false, true, false]);
  assert.equal(s.calls.submit.length, 1);
  release();
  assert.equal((await sending).status, "SUBMITTED");
  assert.equal(s.calls.submit.length, 1);
});

test("the same bytes again only under the next claim; a refusal of a later hand-over never says «nothing traded» — the chain does", async () => {
  const s = scene();
  const { order, signed } = await signedOrder(s);
  s.world.submit = { status: 429, body: {} };
  assert.equal((await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps)).status, "UNKNOWN");
  assert.equal((await bookOf(s).get(order.key)).relayed, "no");

  /* Two reads of the status at once after a full window: one hands the bytes in again, the other reads. */
  let release;
  s.world.submitGate = new Promise((resolve) => (release = resolve));
  s.world.submit = { body: { jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Transaction rejected", data: { reason: "declined" } } } };
  const both = Promise.all([equitiesStatus({ key: order.key }, s.deps), equitiesStatus({ key: order.key }, s.deps)]);
  while (s.calls.submit.length < 2) await tick();
  await tick();
  release();
  const answers = await both;
  assert.equal(s.calls.submit.length, 2, "one hand-over again, not two");
  /* The second hand-over was refused: the first may have been taken, so the order is not over — the chain decides. */
  for (const answer of answers) assert.deepEqual([answer.ok, answer.done], [true, false]);
  const kept = await bookOf(s).get(order.key);
  assert.deepEqual([kept.relayed, kept.relays, kept.sent.done], ["maybe", 2, false]);
  assert.equal((await equitiesStatus({ key: order.key }, s.deps)).ok, true);
  assert.equal(s.calls.submit.length, 2, "bytes that may have gone are never handed in again");
  s.world.fate = "landed";
  s.world.landed = s.events.slice(0, 2).map((data) => ({ program: s.c.program, data }));
  const filled = await equitiesStatus({ key: order.key }, s.deps);
  assert.deepEqual([filled.done, filled.orders[0].status], [true, "FILLED"]);
});

test("a wallet's list holds only the orders she signed, each in a row of its own: nothing she was only shown pushes an order on its way out", async () => {
  const s = scene({ side: "buy" });
  const listOf = () => bookOf(s).valuesWithPrefix(`person:${s.person}:`);
  const { order, signed } = await signedOrder(s);
  /* Built and shown, not signed: in the book, not in her list. */
  assert.deepEqual(await listOf(), []);
  assert.deepEqual(await equitiesOpenOrders(s.person, s.deps), []);
  await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  assert.deepEqual((await listOf()).map((entry) => entry.key), [order.key]);
  /* Twenty orders of hers that ended long ago, as other rows of the list: the one on its way is still listed. */
  for (let at = 0; at < 20; at += 1) await bookOf(s).set(`person:${s.person}:${at.toString(16).padStart(64, "0")}`, { v: 1, key: at.toString(16).padStart(64, "0"), at });
  assert.deepEqual((await equitiesOpenOrders(s.person, s.deps)).map((entry) => entry.key), [order.key]);
  /* While it lands, prices of other amounts are shown and never become orders that push it out. */
  for (let at = 0; at < 12; at += 1) assert.equal((await equitiesOrder({ ...s.trade, amountRaw: (1_000_000_000 + at).toString(), person: s.person }, s.deps)).code, "EQUITIES_IN_FLIGHT");
  assert.deepEqual((await equitiesOpenOrders(s.person, s.deps)).map((entry) => entry.key), [order.key]);
  /* Over: it leaves her list. */
  s.world.fate = "landed";
  s.world.status = { body: { status: "closed", inAmount: "0", outAmount: "0", reverts: [{ signature: SIGNATURE_OF_FILL, mint: USDC, amount: "1000000000" }] } };
  assert.equal((await equitiesStatus({ key: order.key }, s.deps)).done, true);
  assert.deepEqual(await equitiesOpenOrders(s.person, s.deps), []);
  assert.equal(await bookOf(s).get(`person:${s.person}:${order.key}`), undefined);
});

test("a landed transaction is read with its own accounts and its lookup tables' — the fill of an order placed earlier is the market maker's transaction", () => {
  const event = orderEvent({ eventType: ORDER_EVENT_TYPES.fill, order: fresh(), maker: fresh(), refundWallet: fresh(), destinationWallet: fresh(), inputMint: USDC, outputMint: fresh(), inputAmount: 5n, outputAmount: 7n });
  const own = [fresh(), fresh(), fresh()];
  const writable = [fresh()];
  const landed = {
    transaction: { message: { accountKeys: own } },
    meta: { err: null, loadedAddresses: { writable, readonly: [PROGRAM] }, innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 4, data: base58.decode(event) }] }] },
  };
  assert.deepEqual(landedAccountsOf(landed), [...own, ...writable, PROGRAM]);
  const inner = landedInnerOf(landed);
  assert.equal(inner.length, 1);
  assert.equal(inner[0].program, PROGRAM, "the program is found among the accounts its lookup table loaded");
  assert.deepEqual([...inner[0].data], [...event]);
  /* `jsonParsed` keys, a failed transaction, an answer without its accounts. */
  assert.deepEqual(landedAccountsOf({ transaction: { message: { accountKeys: own.map((pubkey) => ({ pubkey })) } }, meta: { err: null } }), own);
  assert.equal(landedInnerOf({ ...landed, meta: { ...landed.meta, err: { InstructionError: [0, "Custom"] } } }), null);
  assert.equal(landedInnerOf({ meta: landed.meta }), null);
  assert.equal(landedInnerOf(null), null);
});

/* ------------------------------------------------------------------ an order placed now and filled later */

test("an order that fills later says so before she signs: placed now, not hers to cancel, what is not filled comes back, and by when", async () => {
  const s = scene({ side: "buy" });
  const candidate = await equitiesCandidate({ ...s.trade, person: s.person }, null, s.deps);
  assert.equal(candidate.settles, "later");
  const order = await equitiesOrder({ ...s.trade, person: s.person }, s.deps);
  assert.equal(order.ok, true, order.reason);
  assert.equal(order.filledInTransaction, false);
  assert.deepEqual(order.settles, { mode: "later", cancellable: false, unfilled: "returned", fillBySlot: "476372700", fillWithinMs: 150 * 400 });
  assert.equal(order.estimatedDurationMs, 60_000);
  /* A buy pays Ryntra's fee in USDC on the input. */
  assert.equal(s.calls.order.at(-1).platformFeeMode, "inputMint");
  /* What she is shown is never above a whole fill at the order's own price. */
  assert.deepEqual([order.youPayRaw, order.youGetRaw], ["1000000000", "2834218"]);
});

test("an escrow that would give the money back to somebody else never reaches her wallet", async () => {
  const s = scene({ side: "buy", bend: { refundTo: fresh() } });
  const order = await equitiesOrder({ ...s.trade, person: s.person }, s.deps);
  assert.deepEqual([order.ok, order.code], [false, "EQUITIES_REFUND_NOT_PERSON"]);
});

test("placed, then filled or returned — read from DFlow's status and the chain; one order of a pair at a time; shown among the wallet's open orders", async () => {
  const s = scene({ side: "buy" });
  const { order, signed } = await signedOrder(s);
  const sent = await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  assert.deepEqual([sent.status, s.calls.submit.length, s.calls.send.length], ["SUBMITTED", 1, 0], "where DFlow's answer said: its submit endpoint");

  /* On its way: DFlow does not know it yet, the chain has not seen it. */
  assert.deepEqual((await equitiesOpenOrders(s.person, s.deps)).map((entry) => entry.stage), ["landing"]);
  /* Landed, and DFlow says open: placed. */
  s.world.fate = "landed";
  s.world.status = { body: { status: "open", inAmount: "0", outAmount: "0" } };
  const open = await equitiesStatus({ key: order.key }, s.deps);
  assert.deepEqual([open.status, open.done], ["CONFIRMED", false]);
  assert.deepEqual(open.orders, [{ orderId: s.c.order, type: "escrow", status: "OPEN", details: { openTxHash: open.txHash } }]);
  assert.equal(s.calls.status.at(-1).signature, open.txHash);
  const listed = await equitiesOpenOrders(s.person, s.deps);
  assert.deepEqual(
    listed.map((entry) => [entry.stage, entry.paidRaw, entry.getRaw, entry.inputMint, entry.outputMint, entry.ticker]),
    [["placed", "1000000000", "2834218", USDC, s.c.stock, "AAPL"]],
  );
  assert.deepEqual(await equitiesOpenOrders(fresh(), s.deps), []);

  /* On the chain and waiting for its fill, its money is in its own account: a second order of the pair is free to go. */
  s.another();
  assert.equal((await equitiesOrder({ ...s.trade, person: s.person }, s.deps)).ok, true);
  /* The very bytes of the order already signed are never a second order, and never write over the first. */
  s.world.orderAnswer = { status: 200, body: { ...s.world.orderAnswer.body, transaction: s.wire } };
  assert.equal((await equitiesOrder({ ...s.trade, person: s.person }, s.deps)).code, "EQUITIES_IN_FLIGHT");
  /* `pendingClose`: nothing more can fill and the money is not back yet — still placed. */
  s.world.status = { body: { status: "pendingClose", inAmount: "0", outAmount: "0" } };
  assert.equal((await equitiesStatus({ key: order.key }, s.deps)).orders[0].status, "OPEN");

  /* Closed with a fill and a part given back. */
  s.world.status = { body: { status: "closed", inAmount: "900000000", outAmount: "2550000", fills: [{ signature: SIGNATURE_OF_FILL, inputMint: USDC, inAmount: "900000000", outputMint: s.c.stock, outAmount: "2550000" }], reverts: [{ signature: SIGNATURE_OF_FILL, mint: USDC, amount: "100000000" }] } };
  const closed = await equitiesStatus({ key: order.key }, s.deps);
  assert.equal(closed.done, true);
  assert.deepEqual(closed.orders[0].status, "PARTIALLY_FILLED");
  assert.deepEqual(closed.orders[0].details, { openTxHash: closed.txHash, fillTxHash: SIGNATURE_OF_FILL, deliveredAmountRaw: "2550000", returnedAmountRaw: "100000000", refundTxHash: SIGNATURE_OF_FILL });
  assert.equal(closed.shortRaw, null, "nine tenths filled at no less than the ticket's least for nine tenths");
  assert.deepEqual(await equitiesOpenOrders(s.person, s.deps), []);
  /* Over: the next order of the pair is free to go. */
  s.world.fate = "unseen";
  s.another();
  assert.equal((await equitiesOrder({ ...s.trade, person: s.person }, s.deps)).ok, true);
});

test("not filled: the whole input comes back; a fill that delivered less than the ticket's least is written down", async () => {
  const s = scene({ side: "buy" });
  const { order, signed } = await signedOrder(s);
  await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  s.world.fate = "landed";
  s.world.status = { body: { status: "closed", inAmount: "0", outAmount: "0", reverts: [{ signature: SIGNATURE_OF_FILL, mint: USDC, amount: "1000000000" }] } };
  const back = await equitiesStatus({ key: order.key }, s.deps);
  assert.deepEqual([back.done, back.orders[0].status, back.orders[0].details.returnedAmountRaw], [true, "REFUNDED", "1000000000"]);

  const short = scene({ side: "buy" });
  const second = await signedOrder(short);
  await equitiesExecute({ key: second.order.key, signedBase64: second.signed }, short.deps);
  short.world.fate = "landed";
  short.world.status = { body: { status: "closed", inAmount: "1000000000", outAmount: "2820047", fills: [{ signature: SIGNATURE_OF_FILL, inputMint: USDC, inAmount: "1000000000", outputMint: short.c.stock, outAmount: "2820047" }] } };
  /* The chain's own `Fill` event says less arrived than DFlow's status did: the chain's figure is the one kept. */
  short.world.landed = [{ program: short.c.program, data: orderEvent({ eventType: ORDER_EVENT_TYPES.fill, order: short.c.order, maker: short.c.maker, refundWallet: short.person, destinationWallet: short.person, inputMint: USDC, outputMint: short.c.stock, inputAmount: 1_000_000_000n, outputAmount: 2_800_000n }) }];
  const filled = await equitiesStatus({ key: second.order.key }, short.deps);
  assert.deepEqual([filled.orders[0].status, filled.orders[0].details.deliveredAmountRaw, filled.shortRaw], ["FILLED", "2800000", "20047"]);
  /* The fill's own transaction, read by its signature alone — never with the opening transaction's accounts. */
  assert.deepEqual(short.calls.landed.at(-1), [SIGNATURE_OF_FILL]);
});

test("an order that fills later goes through the deployment's own node where DFlow's answer does not name the submit endpoint", async () => {
  const s = scene({ side: "buy", bend: { throughNode: true } });
  const { order, signed } = await signedOrder(s);
  const sent = await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  assert.deepEqual([sent.status, s.calls.send, s.calls.submit.length], ["SUBMITTED", [signed], 0]);
  /* A node that refused it at its preflight, or did not answer: not known — the chain says, by her signature. */
  const refusedByNode = scene({ side: "buy", bend: { throughNode: true } });
  refusedByNode.world.sendFails = true;
  const second = await signedOrder(refusedByNode);
  assert.equal((await equitiesExecute({ key: second.order.key, signedBase64: second.signed }, refusedByNode.deps)).status, "UNKNOWN");
  refusedByNode.world.alive = false;
  await equitiesStatus({ key: second.order.key }, refusedByNode.deps);
  refusedByNode.world.now += 6_000;
  assert.equal((await equitiesStatus({ key: second.order.key }, refusedByNode.deps)).code, "EQUITIES_TRANSACTION_EXPIRED");
  assert.equal(refusedByNode.calls.send.length, 1);
});

test("the switch closed mid-flight removes the lane, never the way back to an order already signed", async () => {
  const s = scene();
  const { order, signed } = await signedOrder(s);
  await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);
  const closed = { ...s.deps, env: { ...s.deps.env, RYNTRA_DFLOW_EQUITIES: "closed" } };
  assert.equal(equitiesLaneOf(closed), null);
  s.world.fate = "landed";
  const read = await equitiesStatus({ key: order.key }, closed);
  assert.deepEqual([read.ok, read.done, read.orders[0].status], [true, true, "FILLED"]);
  assert.equal((await equitiesOrder({ ...s.trade, person: s.person }, closed)).code, "EQUITIES_OFF");
});

/* ------------------------------------------------------------------ the status, purely */

test("an order's stand by DFlow's own statuses, each one", () => {
  const order = { id: "order", openSignature: "open", inputMint: USDC };
  const of = (status, more = {}) => escrowStandOf({ status, inAmountRaw: "0", outAmountRaw: "0", fills: [], reverts: [], ...more }, order);
  assert.deepEqual(of("pending"), { status: "SUBMITTED", done: false, orders: [] });
  assert.deepEqual(of("failed"), { end: "TRANSACTION_FAILED" });
  assert.deepEqual(of("expired"), { end: "TRANSACTION_EXPIRED" });
  assert.deepEqual(of("open").orders[0], { orderId: "order", type: "escrow", status: "OPEN", details: { openTxHash: "open" } });
  assert.deepEqual([of("pendingClose").done, of("pendingClose").orders[0].status], [false, "OPEN"]);
  const fill = { signature: "fill", inputMint: USDC, inAmountRaw: "10", outputMint: "stock", outAmountRaw: "7" };
  assert.deepEqual(of("closed", { fills: [fill] }).orders[0], { orderId: "order", type: "escrow", status: "FILLED", details: { openTxHash: "open", fillTxHash: "fill", deliveredAmountRaw: "7" } });
  assert.equal(of("closed", { fills: [fill, { ...fill, outAmountRaw: "3" }] }).orders[0].details.deliveredAmountRaw, "10");
  assert.equal(of("closed", { fills: [fill], reverts: [{ signature: "back", mint: USDC, amountRaw: "4" }] }).orders[0].status, "PARTIALLY_FILLED");
  assert.deepEqual(of("closed", { reverts: [{ signature: "back", mint: USDC, amountRaw: "10" }] }).orders[0], { orderId: "order", type: "escrow", status: "REFUNDED", details: { openTxHash: "open", returnedAmountRaw: "10", refundTxHash: "back" } });
  /* Something given back in another coin is not the input coming back. */
  assert.equal(of("closed", { fills: [fill], reverts: [{ signature: "back", mint: "other", amountRaw: "4" }] }).orders[0].status, "FILLED");
});

test("a fill at once by the chain's word; and what a fill owed and did not deliver", () => {
  const order = { id: "order", signature: "sig" };
  assert.deepEqual(fillStandOf({ fate: "failed", blockhashAlive: true, relayed: true, fill: null }, order), { end: "TRANSACTION_FAILED" });
  assert.deepEqual(fillStandOf({ fate: "unseen", blockhashAlive: false, relayed: true, fill: null }, order), { end: "TRANSACTION_EXPIRED" });
  assert.equal(fillStandOf({ fate: "unseen", blockhashAlive: true, relayed: true, fill: null }, order).status, "SUBMITTED");
  assert.equal(fillStandOf({ fate: "unseen", blockhashAlive: true, relayed: false, fill: null }, order).status, "UNKNOWN");
  assert.deepEqual(fillStandOf({ fate: "landed", blockhashAlive: true, relayed: true, fill: null }, order).orders[0], { orderId: "order", type: "fill", status: "FILLED", details: { fillTxHash: "sig" } });
  const part = fillStandOf({ fate: "landed", blockhashAlive: true, relayed: true, fill: { outputAmount: 60n, refundAmount: 40n } }, order).orders[0];
  assert.deepEqual([part.status, part.details.deliveredAmountRaw, part.details.returnedAmountRaw], ["PARTIALLY_FILLED", "60", "40"]);

  const ticket = { paidRaw: "100", leastRaw: "1000" };
  const line = (delivered, returned) => ({ orderId: "o", type: "fill", status: "FILLED", details: { deliveredAmountRaw: delivered, ...(returned ? { returnedAmountRaw: returned } : {}) } });
  assert.equal(shortfallOf(ticket, line("1000")), null);
  assert.equal(shortfallOf(ticket, line("990")), "10");
  assert.equal(shortfallOf(ticket, line("600", "40")), null, "six tenths filled owes six hundred");
  assert.equal(shortfallOf(ticket, line("590", "40")), "10");
  assert.equal(shortfallOf(ticket, undefined), null);
});

/* ------------------------------------------------------------------ a ticker at more than one issuer */

test("a ticker's issuers are all asked and none preferred: ordered by shares of the underlying, an answer without shares after them", async () => {
  const list = [
    { ticker: "AAPL", mint: "a", provider: "backpack" },
    { ticker: "AAPL", mint: "b", provider: "xstocks" },
    { ticker: "AMD", mint: "c", provider: "backpack" },
  ];
  assert.deepEqual(mintsOfTicker(list, "aapl").map((equity) => equity.mint), ["a", "b"]);
  assert.deepEqual(mintsOfTicker(list, "MSFT"), []);
  const ordered = providersInOrder([
    { mint: "a", provider: "backpack", outRaw: "2834218", shares: "2.8401", settles: "now" },
    { mint: "b", provider: "xstocks", outRaw: "282281963", shares: "2.84148", settles: "later" },
    { mint: "c", provider: "new", outRaw: "5", shares: null, settles: "now" },
  ]);
  /* The raw amounts are not the same unit — 2.84148 shares is more than 2.8401, whatever the tokens' decimals. */
  assert.deepEqual(ordered.map((quote) => quote.mint), ["b", "a", "c"]);

  const s = scene({ side: "buy" });
  const quotes = await equityProviderQuotes({ ticker: "AAPL", amountRaw: "1000000000", person: s.person }, s.deps);
  assert.deepEqual(quotes.map((quote) => quote.provider).sort(), ["backpack", "xstocks"]);
  assert.deepEqual(new Set(s.calls.order.map((call) => call.outputMint)), new Set([s.c.stock, s.other]));
  /* The other issuer's answer on this stand is for the first's mint, so it is refused as not what was asked — and listed as unanswered, not dropped. */
  assert.deepEqual(quotes.find((quote) => quote.mint === s.other), { mint: s.other, provider: "xstocks", outRaw: null, shares: null, settles: null });
  assert.equal(quotes.find((quote) => quote.mint === s.c.stock).shares, "2.84148");
});

test("the node's inner instructions are read in both its forms: the simulation's by address, a landed transaction's by index", () => {
  const event = base58.decode(orderEvent({ eventType: ORDER_EVENT_TYPES.open, order: fresh(), maker: fresh(), refundWallet: fresh(), destinationWallet: fresh(), inputMint: USDC, outputMint: fresh(), quotedIn: 1n, quotedOut: 1n, platformFeeUbps: 1000, inputAmount: 1n }));
  /* `simulateTransaction` on mainnet (read 2026-12-02): the system's call decoded with no data, the order program's by its address. */
  const simulated = [
    {
      index: 0,
      instructions: [
        { parsed: { info: { lamports: 2_235_200 }, type: "createAccountAllowPrefund" }, program: "system", programId: SYSTEM_PROGRAM, stackHeight: 2 },
        { parsed: { info: { mint: USDC }, type: "getAccountDataSize" }, program: "spl-token", programId: TOKEN_2022_PROGRAM, stackHeight: 2 },
        { programId: PROGRAM, accounts: [], data: event, stackHeight: 2 },
      ],
    },
  ];
  const read = innerOf(simulated, []);
  assert.deepEqual(read?.map((one) => one.program), [PROGRAM], "the decoded calls carry no event and are passed by; the order program's event stands");
  /* `getTransaction` in `json`: the program by its index among the transaction's accounts. */
  assert.deepEqual(innerOf([{ index: 0, instructions: [{ programIdIndex: 1, data: event }] }], [SYSTEM_PROGRAM, PROGRAM])?.map((one) => one.program), [PROGRAM]);
  /* What cannot be read is not read past: no program, an index outside the accounts, an undecoded call with no data. */
  assert.equal(innerOf([{ index: 0, instructions: [{ data: event }] }], [PROGRAM]), null);
  assert.equal(innerOf([{ index: 0, instructions: [{ programIdIndex: 5, data: event }] }], [PROGRAM]), null);
  assert.equal(innerOf([{ index: 0, instructions: [{ programId: PROGRAM }] }], []), null);
});

test("an earlier order holds the pair only while it lands: placed with DFlow silent, past its blockhash's life, or past its fill window — the next order goes, and the row is closed by the chain", async () => {
  const s = scene({ side: "buy" });
  s.world.status = { status: 404, body: { code: "not_found", msg: "x" } };
  const { order, signed } = await signedOrder(s);
  await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps);

  /* Landing: not seen, its blockhash alive — the same money is not signed into a second order yet. */
  assert.equal((await equitiesOrder({ ...s.trade, person: s.person }, s.deps)).code, "EQUITIES_IN_FLIGHT");
  /* Its node not answering holds it no longer than its blockhash can carry it. */
  s.world.now = OPEN_HOURS + 120_000;
  const broken = s.deps.rpc.signature;
  s.deps.rpc.signature = async () => {
    throw new Error("node down");
  };
  s.another();
  assert.equal((await equitiesOrder({ ...s.trade, person: s.person }, s.deps)).ok, true);
  s.deps.rpc.signature = broken;
  s.world.now = OPEN_HOURS;

  /* Landed, DFlow says nothing (404, then a 5xx, then a malformed answer): placed — and the next order goes. */
  s.world.fate = "landed";
  for (const status of [{ status: 404, body: {} }, { status: 503, body: {} }, { status: 200, body: { status: "who knows" } }]) {
    s.world.status = status;
    assert.deepEqual((await equitiesOpenOrders(s.person, s.deps)).map((entry) => entry.stage), ["placed"]);
    s.another();
    assert.equal((await equitiesOrder({ ...s.trade, person: s.person }, s.deps)).ok, true);
  }

  /* Past its fill window with its account still held (closing): still placed, nothing read of its history. */
  s.world.slot = 476_372_701;
  assert.deepEqual((await equitiesOpenOrders(s.person, s.deps)).map((entry) => entry.stage), ["placed"]);
  assert.equal(s.calls.history.length, 0);

  /* Its account gone: over, read from the transaction that closed it — the money back, by its `Expire` event. */
  const EXPIRY = "4".repeat(87);
  s.world.orderHeld = false;
  s.world.history = [{ signature: EXPIRY, failed: false }, { signature: order.key, failed: true }];
  s.world.landed = (signature) => (signature === EXPIRY ? [{ program: s.c.program, data: orderEvent({ eventType: ORDER_EVENT_TYPES.expire, order: s.c.order, maker: s.c.maker, refundWallet: s.person, destinationWallet: s.person, inputMint: USDC, outputMint: s.c.stock, inputAmount: 1_000_000_000n, refundAmount: 1_000_000_000n }) }] : null);
  const over = await equitiesStatus({ key: order.key }, s.deps);
  assert.equal(over.done, true);
  assert.deepEqual([over.orders[0].status, over.orders[0].details.returnedAmountRaw, over.orders[0].details.refundTxHash], ["REFUNDED", "1000000000", EXPIRY]);
  assert.deepEqual(s.calls.history, [s.c.order]);
  assert.deepEqual(await equitiesOpenOrders(s.person, s.deps), []);
  assert.equal(await bookOf(s).get(`person:${s.person}:${order.key}`), undefined);
});

test("an order closed on the chain with DFlow silent: its `Fill` says what arrived; no event read — over all the same", () => {
  const person = fresh();
  const id = fresh();
  const base = { order: id, maker: fresh(), refundWallet: person, destinationWallet: person, inputMint: USDC, outputMint: fresh() };
  const fill = { ...base, eventType: ORDER_EVENT_TYPES.fill, inputAmount: 900n, outputAmount: 25n, refundAmount: 100n };
  assert.deepEqual(closedStandOf([{ signature: "F", events: [fill] }], { id, openSignature: "O", person }), {
    status: "CONFIRMED",
    done: true,
    orders: [{ orderId: id, type: "escrow", status: "PARTIALLY_FILLED", details: { openTxHash: "O", fillTxHash: "F", deliveredAmountRaw: "25", returnedAmountRaw: "100", refundTxHash: "F" } }],
  });
  /* Another order's events, or a fill paid to somebody else, are not hers. */
  assert.deepEqual(closedStandOf([{ signature: "F", events: [{ ...fill, order: fresh() }, { ...fill, destinationWallet: fresh(), refundWallet: fresh() }] }], { id, openSignature: "O", person }), { status: "CONFIRMED", done: true, orders: [] });
});

test("an order that fills later is closed as «nothing traded» only on the chain's word: a refused first hand-over asks the chain once; DFlow's «failed» waits for the blockhash", async () => {
  const sendWith = async (submit, fate) => {
    const s = scene({ side: "buy" });
    const { order, signed } = await signedOrder(s);
    s.world.submit = submit;
    s.world.fate = fate;
    return { s, order, answer: await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps) };
  };
  const declined = { body: { jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Transaction rejected", data: { reason: "declined" } } } };
  /* Not on the chain: DFlow's refusal stands. */
  assert.equal((await sendWith(declined, "unseen")).answer.code, "EQUITIES_ORDER_NOT_PLACED");
  /* Opened on the chain all the same (a refusal, a malformed one, a key it does not take): placed, never «nothing traded». */
  for (const submit of [declined, { body: { jsonrpc: "2.0", id: 1, error: { code: -32003, message: "x" } } }, { status: 403, body: {} }]) {
    resetEquitiesLane();
    const landed = await sendWith(submit, "landed");
    assert.deepEqual([landed.answer.ok, landed.answer.done], [true, false]);
    landed.s.world.status = { body: { status: "open", inAmount: "0", outAmount: "0" } };
    assert.equal((await equitiesStatus({ key: landed.order.key }, landed.s.deps)).orders[0]?.status, "OPEN");
  }
  resetEquitiesLane();
  /* The node not answering: not «nothing traded» either. */
  const s = scene({ side: "buy" });
  const { order, signed } = await signedOrder(s);
  s.world.submit = declined;
  s.deps.rpc.signature = async () => {
    throw new Error("node down");
  };
  assert.deepEqual([(await equitiesExecute({ key: order.key, signedBase64: signed }, s.deps)).ok], [true]);

  /* DFlow says «failed» while the chain does not see it and its blockhash lives: on its way still. */
  const said = scene({ side: "buy" });
  const second = await signedOrder(said);
  await equitiesExecute({ key: second.order.key, signedBase64: second.signed }, said.deps);
  said.world.status = { body: { status: "failed", inAmount: "0", outAmount: "0" } };
  const still = await equitiesStatus({ key: second.order.key }, said.deps);
  assert.deepEqual([still.ok, still.done], [true, false]);
  /* Its blockhash gone, and still unseen a few seconds later: over, nothing traded. */
  said.world.alive = false;
  assert.equal((await equitiesStatus({ key: second.order.key }, said.deps)).ok, true);
  said.world.now += 6_000;
  assert.equal((await equitiesStatus({ key: second.order.key }, said.deps)).code, "EQUITIES_TRANSACTION_EXPIRED");
  /* The chain's own «failed» ends it at once. */
  const chain = scene({ side: "buy" });
  const third = await signedOrder(chain);
  await equitiesExecute({ key: third.order.key, signedBase64: third.signed }, chain.deps);
  chain.world.fate = "failed";
  assert.equal((await equitiesStatus({ key: third.order.key }, chain.deps)).code, "EQUITIES_TRANSACTION_FAILED");
});
