// Run from repo root: node --test lib/futures-agent/run.test.mjs
//
// The futures agent's pass, one move at a time, against a book in memory, a chain and a Phoenix that answer from the
// test, and a real ed25519 key: it opens with her legs, leaves by itself past her stop, brings the money home through
// the return policy and hands the key back. Every signature it gives is in the key's journal — the one its watchdog reads
// — and a build the bounds refuse, or the chain would refuse, is never signed or sent.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import { createMemoryGuardStore } from "../guard/store.ts";
import { agentJournal } from "../mandate/tick.server.ts";
import { readKnownAgentEvidence } from "../mandate/watchdog.server.ts";
import { stepData } from "../phoenix/orders.ts";
import { ed25519Valid } from "../solana/limits/trigger-tx.ts";
import { readV1 } from "../solana/v1-tx.ts";
import { futuresAccountsOf } from "./accounts.ts";
import { newRecord, openedJson, readRecord, recordKey } from "./record.ts";
import { futuresMinute, runOne } from "./run.server.ts";
import { futuresGate } from "./service.server.ts";

/* CoinGecko's price, as the price check before an entry reads it: here the market's own mark, read now. */
const withReference = (deps) => ({
  reference: async () => {
    const live = deps.live ? await deps.live() : null;
    const markUsd = live?.market?.markUsd;
    return markUsd ? { priceUsd: markUsd, at: deps.now(), source: "coingecko.price" } : null;
  },
  ...deps,
});
const runChecked = (record, deps) => runOne(record, withReference(deps));

const FIX = JSON.parse(readFileSync(new URL("./fixtures/phoenix.json", import.meta.url), "utf8"));
const human = new PublicKey(FIX.human);
const NOW_MS = 1_800_000_000_000;
const NOW = BigInt(NOW_MS / 1000);
const ENV = { RYNTRA_AGENT_MANDATE: "mainnet" };

/* The agent's key: a real ed25519 key, here only. */
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const agentKey = new PublicKey(publicKey.export({ format: "der", type: "spki" }).subarray(-32));
const key = { mode: "env", keyRef: null, sign: async (message) => new Uint8Array(sign(null, Buffer.from(message), privateKey)) };

const accounts = futuresAccountsOf(new PublicKey(FIX.settings), human, 1n, FIX.vaultIndex);
const terms = { human, agent: agentKey, symbol: "SOL", marginMicro: BigInt(FIX.margin), leverage: 3, stopPercent: 5, takePercent: 10, side: "long", expiresAt: NOW + 86_400n };
const agent = { terms, ...accounts };
const MARKET = { ...FIX.market, prevDayMarkUsd: FIX.market.markUsd * 0.98, maxLeverage: 25, active: true };

const ix = (json) => new TransactionInstruction({ programId: new PublicKey(json.programId), keys: json.keys.map((entry) => ({ pubkey: new PublicKey(entry.pubkey === FIX.agent ? agentKey.toBase58() : entry.pubkey), isSigner: entry.isSigner, isWritable: entry.isWritable })), data: Buffer.from(json.data, "base64") });
const FLIGHT = "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W";

/** Phoenix's SDK, as recorded: each step's instruction is the recorded one of its kind carrying exactly this step's bytes. */
function phoenix(over = {}) {
  const like = { market: ix(FIX.open.instructions[0]), positionConditional: ix(FIX.open.instructions[1]), cancelConditional: ix(FIX.close.instructions[1]) };
  return {
    market: async () => MARKET,
    builder: () => FIX.builder,
    flightRoot: async () => FIX.flightRoot,
    buildRegister: async () => null,
    sendRegister: async () => ({ ok: false, status: 0 }),
    deposit: async () => [],
    createConditional: async () => null,
    withdraw: async (_vault, amount) => {
      assert.equal(amount, 30_000_000n, "the recorded withdrawal is for $30");
      return FIX.withdraw.map(ix);
    },
    steps: async ({ steps }) =>
      steps.map((step) => {
        const template = like[step.ix];
        const data = template.programId.toBase58() === FLIGHT ? Buffer.concat([template.data.subarray(0, 8), Buffer.from(stepData(step))]) : Buffer.from(stepData(step));
        return new TransactionInstruction({ programId: template.programId, keys: template.keys, data });
      }),
    ...over,
  };
}

/** A chain that simulates and lands whatever it is given, and remembers what was sent. */
function chain(over = {}) {
  const sent = [];
  return {
    sent,
    accounts: async () => [],
    blockhash: async () => ({ blockhash: "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi", lastValidBlockHeight: 1 }),
    seconds: async () => NOW,
    simulate: async () => ({ err: null, units: 300_000, loaded: 2_000_000, logs: [] }),
    send: async (bytes) => {
      sent.push(bytes);
      return getBase58Decoder().decode(readV1(bytes).signatures[0]);
    },
    confirm: async () => "landed",
    ...over,
  };
}

const traderNow = (over = {}) => ({ delegate: "agent", swapLocked: true, collateralMicro: 50_000_000n, positionLots: 0n, entryUsd: null, conditionals: 0, conditionalIndexes: [], freeMicro: 50_000_000n, ...over });
const live = (trader, vaultUsdcMicro = 0n) => async () => ({ trader, market: MARKET, vaultUsdcMicro, traderThere: true });

async function setup(recordOver = {}) {
  const store = createMemoryGuardStore();
  const record = { ...newRecord(agent, NOW_MS - 60_000), ...recordOver };
  await store.collection("agentMandates").set(recordKey("mainnet", record.owner, accounts.policy.toBase58()), record);
  return { store, record, journal: agentJournal(() => store, () => undefined) };
}
const saved = async (store) => readRecord(await store.collection("agentMandates").get(recordKey("mainnet", human.toBase58(), accounts.policy.toBase58())));
const rows = async (store) => (await store.collection("agentSignatures").valuesWithPrefix("solana:mainnet:")).filter(Boolean);
const deps = (store, journal, over = {}) => ({ env: ENV, now: () => NOW_MS, chain: chain(), phoenix: phoenix(), store, key, journal, ...over });

const lots = BigInt(FIX.lots);
const openedAt = (stopUsd) => openedJson({ side: "long", lots, entryUsd: FIX.market.markUsd, stopUsd, takeUsd: FIX.market.markUsd * 1.1, at: NOW_MS - 30_000 });

test("no position: it opens long with her stop and take, signs, journals, sends — and the record keeps what it opened", async () => {
  const { store, record, journal } = await setup();
  const c = chain();
  const line = await runChecked(record, deps(store, journal, { chain: c, live: live(traderNow()) }));
  assert.deepEqual(line, { policy: accounts.policy.toBase58(), move: "open", outcome: "sent" });
  assert.equal(c.sent.length, 1);
  const read = readV1(c.sent[0]);
  assert.equal(read.view.payer, agentKey.toBase58(), "the agent pays its own fees");
  assert.ok(ed25519Valid(read.messageBytes, read.signatures[0], agentKey));
  assert.equal(read.view.instructions.filter((entry) => entry.programId === FLIGHT).length, 2, "the open and its legs, through Ryntra's builder");
  const after = await saved(store);
  assert.equal(after.opened.side, "long");
  assert.equal(BigInt(after.opened.lots), lots);
  assert.ok(after.opened.stopUsd < FIX.market.markUsd * 0.951 && after.opened.stopUsd > FIX.market.markUsd * 0.949);
  assert.equal(after.actions.at(-1).kind, "open");
  const journal_ = await rows(store);
  assert.equal(journal_.length, 1);
  assert.equal(journal_[0].outcome, "SIGNED");
  assert.equal(journal_[0].action, "futures:open");
  assert.equal(journal_[0].policy, accounts.policy.toBase58());
  /* The watchdog counts it as the agent's own: only a signature outside the journal wakes her. */
  const known = await readKnownAgentEvidence(store, "mainnet");
  assert.ok(known.signatures.has(after.actions.at(-1).signature));
});

test("past her stop with the position still there: the agent closes it itself, lifts the legs, and the money starts home", async () => {
  const { store, record, journal } = await setup({ opened: openedAt(FIX.market.markUsd * 1.01) });
  const c = chain();
  const line = await runChecked(record, deps(store, journal, { chain: c, live: live(traderNow({ positionLots: lots, conditionals: 1, conditionalIndexes: [1], freeMicro: 0n, entryUsd: FIX.market.markUsd })) }));
  assert.equal(line.move, "close");
  assert.equal(line.outcome, "sent");
  const after = await saved(store);
  assert.equal(after.status, "returning");
  assert.equal(after.closed.reason, "stop");
  const instructions = readV1(c.sent[0]).view.instructions;
  assert.equal(instructions.length, 2, "the reduce-only close and the lift of its TP/SL");
});

test("home: out of Phoenix and to her own USDC account through the return policy; then the key handed back — done", async () => {
  const { store, record, journal } = await setup({ status: "returning", opened: openedAt(1), closed: { at: NOW_MS, reason: "stop" } });
  const c = chain();
  assert.equal((await runChecked(record, deps(store, journal, { chain: c, live: live(traderNow({ freeMicro: 30_000_000n, collateralMicro: 30_000_000n })) }))).outcome, "sent");
  const home = readV1(c.sent[0]).view.instructions.filter((entry) => entry.programId === "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG");
  assert.equal(home.length, 1, "one execution of the return policy");
  let after = await saved(store);
  assert.equal(after.homeMicro, "30000000");
  assert.equal(after.actions.at(-1).kind, "withdraw");
  const c2 = chain();
  assert.equal((await runChecked(after, deps(store, journal, { chain: c2, live: live(traderNow({ freeMicro: 0n, collateralMicro: 0n })) }))).move, "handBack");
  after = await saved(store);
  assert.equal(after.status, "done");
  assert.equal((await rows(store)).filter((row) => row.outcome === "SIGNED").map((row) => row.action).join(","), "futures:withdraw,futures:handBack");
});

test("a build the bounds refuse is never signed or sent: its refusal is journaled", async () => {
  const { store, record, journal } = await setup();
  const c = chain();
  /* Another builder in Flight's head: not Ryntra's — the engine's own order check says no. */
  const stranger = phoenix({
    steps: async (input) => (await phoenix().steps(input)).map((instruction) => new TransactionInstruction({ ...instruction, keys: instruction.keys.map((entry, at) => (at === 2 && instruction.programId.toBase58() === FLIGHT ? { ...entry, pubkey: human } : entry)) })),
  });
  const line = await runChecked(record, deps(store, journal, { chain: c, phoenix: stranger, live: live(traderNow()) }));
  assert.equal(line.outcome, "refused");
  assert.equal(c.sent.length, 0);
  assert.equal((await saved(store)).opened, null);
});

test("a move the chain would refuse is never paid for: no signature, nothing sent", async () => {
  const { store, record, journal } = await setup();
  const c = chain({ simulate: async () => ({ err: { InstructionError: [0, { Custom: 1 }] }, units: null, loaded: null, logs: [] }) });
  const line = await runChecked(record, deps(store, journal, { chain: c, live: live(traderNow()) }));
  assert.equal(line.outcome, "failed");
  assert.equal(c.sent.length, 0);
  assert.equal((await rows(store)).length, 0);
  assert.match((await saved(store)).note, /chain would refuse/);
});

test("the emergency stop holds only a new position: a close past her stop goes whatever it says", async () => {
  const { store, record, journal } = await setup();
  const env = { ...ENV, RYNTRA_FUTURES_AGENT: "closed" };
  const held = await runChecked(record, deps(store, journal, { env, live: live(traderNow()) }));
  assert.deepEqual(held, { policy: accounts.policy.toBase58(), move: "open", outcome: "held", note: "paused" });
  const { store: store2, record: record2, journal: journal2 } = await setup({ opened: openedAt(FIX.market.markUsd * 1.01) });
  const line = await runChecked(record2, deps(store2, journal2, { env, live: live(traderNow({ positionLots: lots, conditionals: 1, conditionalIndexes: [1], freeMicro: 0n })) }));
  assert.equal(line.move, "close");
  assert.equal(line.outcome, "sent");
  assert.equal(futuresGate({ ...ENV, RYNTRA_PHOENIX_ORDERS: "closed" }).newPositions, false, "Phoenix's own stop holds new positions too");
  assert.equal(futuresGate({ ...ENV, RYNTRA_PHOENIX_ORDERS: "closed" }).newAgents, true);
});

test("another delegate on the vault's account — named by her, as only she can: the agent signs nothing", async () => {
  const { store, record, journal } = await setup();
  const c = chain();
  assert.deepEqual(await runChecked(record, deps(store, journal, { chain: c, live: live(traderNow({ delegate: "other" })) })), { policy: accounts.policy.toBase58(), move: "wait", outcome: "held", note: "notOurs" });
  assert.equal(c.sent.length, 0);
});

test("the minute's pass: closed gate or no key — it sits still and says why; otherwise each agent under its lease", async () => {
  const { store, journal } = await setup();
  assert.deepEqual(await futuresMinute(deps(store, journal, { env: {} })), { ok: false, reason: "closed", lines: [] });
  assert.deepEqual(await futuresMinute(deps(store, journal, { key: null })), { ok: false, reason: "no key", lines: [] });
  const answer = await futuresMinute(withReference(deps(store, journal, { live: live(traderNow()) })));
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.lines.map((line) => [line.move, line.outcome]), [["open", "sent"]]);
  /* The lease is given back: the next minute works it again. */
  assert.equal((await store.collection("agentMandates").valuesWithPrefix("fw:")).length, 0);
});

/* ------------------------------------------------------------- trading from the day's plan, and the price check */

const MARK = MARKET.markUsd;
const planOf = (over = {}) => ({ side: "long", entry: { low: MARK * 0.995, high: MARK * 1.005, mid: MARK }, stop: MARK * 0.97, target: MARK * 1.06, ...over });
const roundOf = (plan = planOf(), computedAt = NOW_MS - 60_000, symbol = "SOL") => async () => ({ computedAt, candidates: [{ symbol, plan }] });
const PLAN_ON = { on: true, riskUsd: 3, gapPercent: 1 };
const coingecko = (priceUsd, at = NOW_MS - 30_000) => async () => ({ priceUsd, at, source: "coingecko.price" });

test("from the day's plan: it enters inside the plan's zone with the plan's stop and target, sized from her risk, and journals why", async () => {
  const { store, record, journal } = await setup({ plan: PLAN_ON, terms: { ...newRecord(agent, NOW_MS).terms, side: "auto" } });
  const c = chain();
  const line = await runOne(record, deps(store, journal, { chain: c, live: live(traderNow()), plans: roundOf(), reference: coingecko(MARK * 1.002) }));
  assert.deepEqual(line, { policy: accounts.policy.toBase58(), move: "open", outcome: "sent" });
  const after = await saved(store);
  assert.equal(after.opened.stopUsd, MARK * 0.97, "the plan's stop, not her per cent");
  assert.equal(after.opened.takeUsd, MARK * 1.06, "the plan's target");
  /* $3 at a stop 3 % away is a $100 position — under the $145.50 her margin and leverage allow. */
  const positionUsd = (Number(after.opened.lots) / 10 ** MARKET.units.baseLotsDecimals) * MARK;
  assert.ok(positionUsd <= 100 && positionUsd > 95, `sized from her risk: ${positionUsd}`);
  const took = after.decisions.at(-1);
  assert.equal(took.verdict, "took");
  assert.equal(took.code, "TOOK");
  assert.equal(took.mode, "plan");
  assert.equal(took.round, NOW_MS - 60_000);
  assert.equal(took.figures.riskUsd.value, 3);
  assert.equal(took.figures.stop.value, MARK * 0.97);
  assert.equal(took.figures.coingecko.value, MARK * 1.002);
  assert.ok(Math.abs(took.figures.gapPercent.value - 0.1996) < 0.01);
});

test("started with the plan on: the record is made with it, and the very first pass enters from the plan — not by her own rule", async () => {
  const autoAgent = { ...agent, terms: { ...terms, side: "auto" } };
  const started = newRecord(autoAgent, NOW_MS - 30_000, PLAN_ON);
  assert.deepEqual(started.plan, PLAN_ON, "the plan mode is in the record from its first moment");
  assert.deepEqual(started.terms, newRecord(autoAgent, NOW_MS - 30_000).terms, "her terms are the same with the plan on or off");
  assert.equal(started.opened, null);
  assert.equal(newRecord(autoAgent, NOW_MS, { ...PLAN_ON, on: false }).plan, undefined, "off: nothing kept");
  const twapAgent = { ...agent, terms: { ...terms, twap: { slices: 4, intervalSeconds: 300, priceLimitUsd: null, slippageBps: 50 } } };
  assert.equal(newRecord(twapAgent, NOW_MS, PLAN_ON).plan, undefined, "a TWAP keeps its schedule");

  const store = createMemoryGuardStore();
  await store.collection("agentMandates").set(recordKey("mainnet", started.owner, accounts.policy.toBase58()), started);
  const journal = agentJournal(() => store, () => undefined);
  const c = chain();
  const line = await runOne(started, deps(store, journal, { chain: c, live: live(traderNow()), plans: roundOf(), reference: coingecko(MARK * 1.002) }));
  assert.deepEqual(line, { policy: accounts.policy.toBase58(), move: "open", outcome: "sent" });
  const after = await saved(store);
  assert.equal(after.decisions.length, 1, "the first decision of its life");
  assert.equal(after.decisions[0].mode, "plan");
  assert.equal(after.decisions[0].code, "TOOK");
  assert.equal(after.opened.stopUsd, MARK * 0.97, "the plan's stop, not her 5 %");

  /* The same start with no plan for its market: it waits for one instead of entering by its own rule. */
  const quiet = createMemoryGuardStore();
  await quiet.collection("agentMandates").set(recordKey("mainnet", started.owner, accounts.policy.toBase58()), started);
  const c2 = chain();
  const waited = await runOne(started, deps(quiet, agentJournal(() => quiet, () => undefined), { chain: c2, live: live(traderNow()), plans: async () => null, reference: coingecko(MARK) }));
  assert.equal(c2.sent.length, 0, "nothing sent without a plan");
  assert.notEqual(waited.outcome, "sent");
});

test("from the day's plan: no plan for its market, the price outside the zone, or the other side — it skips, says why, and looks again later", async () => {
  const cases = [
    { plans: async () => ({ computedAt: NOW_MS - 60_000, candidates: [] }), code: "NO_PLAN" },
    { plans: roundOf(planOf(), NOW_MS - 11 * 60_000), code: "PLAN_OLD" },
    { plans: roundOf(planOf({ entry: { low: MARK * 1.01, high: MARK * 1.02, mid: MARK * 1.015 } })), code: "OUTSIDE_ZONE" },
    { plans: roundOf(planOf({ side: "short", stop: MARK * 1.03, target: MARK * 0.94 })), code: "SIDE_DIFFERS" },
  ];
  for (const one of cases) {
    const { store, record, journal } = await setup({ plan: PLAN_ON });
    const c = chain();
    const line = await runOne(record, deps(store, journal, { chain: c, live: live(traderNow()), plans: one.plans, reference: coingecko(MARK) }));
    assert.deepEqual(line, { policy: accounts.policy.toBase58(), move: "open", outcome: "held", note: one.code });
    assert.equal(c.sent.length, 0, `${one.code}: nothing sent`);
    const after = await saved(store);
    assert.equal(after.decisions.at(-1).verdict, "skipped");
    assert.equal(after.decisions.at(-1).code, one.code);
    assert.ok(after.decisions.at(-1).figures.mark, "the numbers it stood on");
    /* The next minute it does not ask again: it looks again five minutes on. */
    const again = await runOne(after, deps(store, journal, { chain: c, now: () => NOW_MS + 60_000, live: live(traderNow()), plans: roundOf(), reference: coingecko(MARK) }));
    assert.equal(again.note, "lookingAgain");
  }
});

test("the price check, her own rule: a gap past her threshold — no entry, one line why", async () => {
  const { store, record, journal } = await setup();
  const c = chain();
  const line = await runOne(record, deps(store, journal, { chain: c, live: live(traderNow()), reference: coingecko(MARK * 1.02) }));
  assert.equal(line.note, "PRICE_GAP");
  assert.equal(c.sent.length, 0);
  const decision = (await saved(store)).decisions.at(-1);
  assert.equal(decision.code, "PRICE_GAP");
  assert.equal(decision.mode, "own");
});

test("the price check, her own rule: CoinGecko stale, silent or down — it enters as it did before the check, and the journal says nothing was there to check against", async () => {
  for (const [reference, why] of [
    [coingecko(MARK, NOW_MS - 6 * 60_000), "PRICE_STALE"],
    [async () => null, "PRICE_NONE"],
    [async () => {
      throw new Error("down");
    }, "PRICE_NONE"],
  ]) {
    const { store, record, journal } = await setup();
    const c = chain();
    const line = await runOne(record, deps(store, journal, { chain: c, live: live(traderNow()), reference }));
    assert.deepEqual(line, { policy: accounts.policy.toBase58(), move: "open", outcome: "sent" }, why);
    assert.equal(c.sent.length, 1);
    const after = await saved(store);
    const decision = after.decisions.at(-1);
    assert.equal(decision.verdict, "took");
    assert.equal(decision.code, "TOOK_UNCHECKED");
    assert.equal(decision.mode, "own");
    assert.equal(decision.figures.unchecked.source, why);
    /* A took is not a skip: the next minute it does not wait to look again. */
    assert.equal(after.note === "lookingAgain", false);
  }
});

test("the price check, from the day's plan: CoinGecko stale or silent — no entry, one line why; a close never waits for it", async () => {
  for (const [reference, code] of [
    [coingecko(MARK, NOW_MS - 6 * 60_000), "PRICE_STALE"],
    [async () => null, "PRICE_NONE"],
    [async () => {
      throw new Error("down");
    }, "PRICE_NONE"],
  ]) {
    const { store, record, journal } = await setup({ plan: PLAN_ON, terms: { ...newRecord(agent, NOW_MS).terms, side: "auto" } });
    const c = chain();
    const line = await runOne(record, deps(store, journal, { chain: c, live: live(traderNow()), plans: roundOf(), reference }));
    assert.equal(line.note, code);
    assert.equal(c.sent.length, 0);
    const decision = (await saved(store)).decisions.at(-1);
    assert.equal(decision.verdict, "skipped");
    assert.equal(decision.code, code);
    assert.equal(decision.mode, "plan");
  }
  /* Past her stop with no CoinGecko price at all: it closes anyway. */
  const { store, record, journal } = await setup({ opened: openedAt(FIX.market.markUsd * 1.01) });
  const c = chain();
  const line = await runOne(record, deps(store, journal, { chain: c, reference: async () => null, live: live(traderNow({ positionLots: lots, conditionals: 1, conditionalIndexes: [1], freeMicro: 0n, entryUsd: FIX.market.markUsd })) }));
  assert.equal(line.move, "close");
  assert.equal(line.outcome, "sent");
});
