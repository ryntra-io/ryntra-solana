// Run from repo root: node --test lib/predictions/judge/judge.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { graduatedRule, priceRule, readMemo } from "../rule/rule.ts";
import {
  DBC_PROGRAM_ID,
  gradVerdictOf,
  INIT_VIRTUAL_POOL_DISCS,
  initCurveIn,
  MIGRATE_METEORA_DAMM_DISC,
  MIGRATION_DAMM_V2_DISC,
  migrationProofIn,
  selectMigrationCandidates,
} from "./graduation.ts";
import { barAt, checkAt, NO_BAR_AFTER_SECONDS, priceText, verdictOf } from "./read.ts";
import { rentMemo, readRentMemo } from "./memo.ts";
import { judgeRule } from "./read.server.ts";

const at = Date.UTC(2026, 11, 8, 22, 0, 0) / 1000;
const rule = priceRule({ asset: "SOL", kind: "price_above", threshold: "140.00", at });
const bar = (c, final = true, t = (at - 60) * 1000) => ({ t, c, final });

test("the bar is the one that closes at the rule's minute — never the market's end", () => {
  const bars = [bar(139, true, (at - 240) * 1000), bar(141.2), bar(138, true, at * 1000)];
  assert.equal(barAt(bars, at).c, 141.2);
  assert.equal(barAt([bar(141, true, (at - 240) * 1000)], at), null);
});

test("the check is CoinGecko's point nearest the minute, within five minutes", () => {
  assert.equal(checkAt([[(at - 290) * 1000, 140.5], [(at + 10) * 1000, 141.1], [(at + 400) * 1000, 150]], at), 141.1);
  assert.equal(checkAt([[(at + 400) * 1000, 150]], at), null);
});

test("a result when both sources say the same side within the gap", () => {
  const v = verdictOf(rule, { bar: bar(141.2), check: 141.1, now: at + 120 });
  assert.deepEqual(v, { kind: "result", side: "yes", price: "141.2", check: "141.1", bar: at });
  assert.equal(verdictOf(rule, { bar: bar(139.5), check: 139.4, now: at + 120 }).side, "no");
});

test("no result when the sources say different sides, or are further apart than the rule allows", () => {
  assert.equal(verdictOf(rule, { bar: bar(140.1), check: 139.9, now: at + 120 }).reason, "SIDES_DIFFER");
  assert.equal(verdictOf(rule, { bar: bar(150), check: 146, now: at + 120 }).reason, "GAP");
});

test("waiting is not a verdict: too early, the bar not final, a source silent — until the late mark, then no result", () => {
  assert.equal(verdictOf(rule, { bar: null, check: null, now: at + 30 }).reason, "TOO_EARLY");
  assert.equal(verdictOf(rule, { bar: bar(141, false), check: 141, now: at + 120 }).reason, "NOT_FINAL");
  assert.equal(verdictOf(rule, { bar: null, check: 141, now: at + 120 }).reason, "NO_BAR_YET");
  assert.equal(verdictOf(rule, { bar: bar(141), check: null, now: at + 120 }).reason, "NO_CHECK_YET");
  assert.equal(verdictOf(rule, { bar: null, check: 141, now: at + NO_BAR_AFTER_SECONDS }).kind, "none");
  assert.equal(verdictOf(rule, { bar: bar(141), check: null, now: at + NO_BAR_AFTER_SECONDS }).reason, "NO_CHECK");
});

test("a source that did not answer is not «no result», however late: only an answer of «none» is final", async () => {
  const late = at + NO_BAR_AFTER_SECONDS + 60;
  assert.deepEqual(verdictOf(rule, { bar: null, check: null, now: late, barDown: true }), { kind: "wait", reason: "NO_BAR_YET" });
  assert.deepEqual(verdictOf(rule, { bar: bar(141), check: null, now: late, checkDown: true }), { kind: "wait", reason: "NO_CHECK_YET" });
  const down = { ok: false };
  const answered = (value) => ({ ok: true, value });
  const ask = (barRead, checkRead) => judgeRule(rule, late, { bar: async () => barRead, check: async () => checkRead });
  assert.equal((await ask(down, answered(141))).kind, "wait", "Phoenix silent (429, timeout): wait");
  assert.equal((await ask(answered(bar(141)), down)).kind, "wait", "CoinGecko silent: wait");
  assert.equal((await ask(answered(null), answered(141))).reason, "NO_BAR", "Phoenix answered: no such bar — final");
  assert.equal((await ask(answered(bar(141)), answered(null))).reason, "NO_CHECK", "CoinGecko answered: no point — final");
  assert.equal((await ask(answered(bar(141.2)), answered(141.1))).kind, "result");
});

test("prices go into the memo as plain decimals", () => {
  assert.equal(priceText(141.2), "141.2");
  assert.equal(priceText(0.00001234), "0.00001234");
  assert.equal(priceText(0), null);
  assert.equal(priceText(Number.NaN), null);
});

test("the rent memo names its pari and reads back; it is not one of the rule's memos", () => {
  const vault = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  assert.equal(rentMemo(vault), `ryntra:rent:1|v=${vault}`);
  assert.equal(readRentMemo(rentMemo(vault)), vault);
  assert.equal(readMemo(rentMemo(vault)), null);
  assert.throws(() => rentMemo("0OIl"), /base58/);
});

/* ------------------------------------------------------------------ graduated_by */

const MINT = "KiteMint11111111111111111111111111111111111";
const CURVE = "KiteCurve1111111111111111111111111111111111";
const DAMM_POOL = "DammPool11111111111111111111111111111111111";
const QUOTE = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SIG = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const gradRule = graduatedRule({ asset: "KITE", mint: MINT, curve: CURVE, at });

const padAccounts = (map, len) => Array.from({ length: len }, (_, i) => map[i] ?? "11111111111111111111111111111111");

test("graduation proofs: initCurveIn and migrationProofIn verify DBC program, discriminator, curve, mint and pool", () => {
  for (const disc of INIT_VIRTUAL_POOL_DISCS) {
    const tx = {
      signature: SIG,
      blockTime: at - 3600,
      err: null,
      instructions: [{ programId: DBC_PROGRAM_ID, accounts: padAccounts({ 3: MINT, 5: CURVE }, 10), data: disc }],
    };
    assert.equal(initCurveIn(tx, MINT), CURVE);
    assert.equal(initCurveIn(tx, QUOTE), null);
    assert.equal(initCurveIn({ ...tx, err: { InstructionError: [0, "Custom"] } }, MINT), null);
  }

  /* DAMM v2 migration proof (accounts[0]=virtualPool, accounts[4]=pool, accounts[13]=baseMint). */
  const v2Tx = {
    signature: SIG,
    blockTime: at - 120,
    err: null,
    instructions: [
      { programId: "11111111111111111111111111111111", accounts: [], data: Uint8Array.from([1]) },
      { programId: DBC_PROGRAM_ID, accounts: padAccounts({ 0: CURVE, 4: DAMM_POOL, 13: MINT, 14: QUOTE }, 16), data: MIGRATION_DAMM_V2_DISC },
    ],
  };
  assert.deepEqual(migrationProofIn(v2Tx, { curve: CURVE, mint: MINT, dammPool: DAMM_POOL }), { at: at - 120, signature: SIG, pool: DAMM_POOL });
  assert.equal(migrationProofIn(v2Tx, { curve: CURVE, mint: MINT, dammPool: "WrongPool1111111111111111111111111111111111" }), null);
  assert.equal(migrationProofIn(v2Tx, { curve: "WrongCurve111111111111111111111111111111111", mint: MINT }), null);
  assert.equal(migrationProofIn(v2Tx, { curve: CURVE, mint: QUOTE }), null);
  assert.equal(migrationProofIn({ ...v2Tx, err: "fail" }, { curve: CURVE, mint: MINT }), null);
  assert.equal(migrationProofIn({ ...v2Tx, blockTime: null }, { curve: CURVE, mint: MINT }), null);

  /* DAMM v1 migration proof (accounts[0]=virtualPool, accounts[4]=pool, accounts[7]=tokenAMint, accounts[8]=tokenBMint). */
  const v1Tx = {
    signature: SIG,
    blockTime: at,
    err: null,
    instructions: [
      { programId: DBC_PROGRAM_ID, accounts: padAccounts({ 0: CURVE, 4: DAMM_POOL, 7: QUOTE, 8: MINT }, 12), data: MIGRATE_METEORA_DAMM_DISC },
    ],
  };
  assert.deepEqual(migrationProofIn(v1Tx, { curve: CURVE, mint: MINT, dammPool: DAMM_POOL }), { at, signature: SIG, pool: DAMM_POOL });
});

test("gradVerdictOf and judgeRule: graduated on time -> yes, after deadline or unmigrated -> no, chain down -> wait", async () => {
  /* Too early (< at + 60): always wait. */
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "graduated", at: at - 10, signature: SIG }, now: at + 59 }), { kind: "wait", reason: "TOO_EARLY" });

  /* Graduated at or before deadline -> yes. */
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "graduated", at, signature: SIG }, now: at + 60 }), { kind: "result", side: "yes", grad: true, at, tx: SIG });
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "graduated", at: at - 300, signature: SIG }, now: at + 120 }), { kind: "result", side: "yes", grad: true, at: at - 300, tx: SIG });

  /* Graduated strictly after deadline -> no with late proof. */
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "graduated", at: at + 1, signature: SIG }, now: at + 120 }), { kind: "result", side: "no", grad: false, by: at, at: at + 1, tx: SIG });

  /* Not graduated: only «no» once finalized chain time >= rule.at; wait if chain time lags behind wall clock. */
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "not_graduated", checkedAt: at - 1 }, now: at + 120 }), { kind: "wait", reason: "NOT_FINAL" });
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "not_graduated", checkedAt: at }, now: at + 120 }), { kind: "result", side: "no", grad: false, by: at, at: null, tx: null });

  /* Chain down never becomes «no result», however late. */
  const late = at + NO_BAR_AFTER_SECONDS + 60;
  assert.deepEqual(gradVerdictOf(gradRule, { fact: null, now: late, down: true }), { kind: "wait", reason: "CHAIN_DOWN" });
  assert.deepEqual(await judgeRule(gradRule, late, { graduation: async () => ({ ok: false }) }), { kind: "wait", reason: "CHAIN_DOWN" });

  /* Migrated without located tx waits until late mark, then no result; invalid curve is no result. */
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "migrated_no_tx" }, now: at + 120 }), { kind: "wait", reason: "NO_TX_YET" });
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "migrated_no_tx" }, now: late }), { kind: "none", reason: "NO_TX", price: null, check: null });
  assert.deepEqual(gradVerdictOf(gradRule, { fact: { state: "invalid_curve" }, now: at + 120 }), { kind: "none", reason: "NO_CURVE", price: null, check: null });

  /* judgeRule dispatch for graduated_by. */
  const yes = await judgeRule(gradRule, at + 120, { graduation: async () => ({ ok: true, value: { state: "graduated", at: at - 5, signature: SIG } }) });
  assert.deepEqual(yes, { kind: "result", side: "yes", grad: true, at: at - 5, tx: SIG });
  const no = await judgeRule(gradRule, at + 120, { graduation: async () => ({ ok: true, value: { state: "not_graduated", checkedAt: at + 30 } }) });
  assert.deepEqual(no, { kind: "result", side: "no", grad: false, by: at, at: null, tx: null });
});

test("selectMigrationCandidates defeats pre-graduation PDA poisoning and post-migration spam", () => {
  const finishTs = at - 500;
  /* Solana returns newest-first: 30 post-migration spam txs, real migration right after finishTs, 1 failed tx, 6 pre-grad poison txs. */
  const spam = Array.from({ length: 30 }, (_, i) => ({ signature: `spam-${30 - i}`, err: null, blockTime: finishTs + 60 + (30 - i) }));
  const migration = { signature: "real-migration", err: null, blockTime: finishTs + 2 };
  const failed = { signature: "failed-tx", err: { InstructionError: [0, "Custom"] }, blockTime: finishTs + 1 };
  const prePoison = Array.from({ length: 6 }, (_, i) => ({ signature: `poison-${6 - i}`, err: null, blockTime: finishTs - 120 - i }));
  const ordered = selectMigrationCandidates([...spam, migration, failed, ...prePoison], finishTs);
  assert.equal(ordered[0], "real-migration", "migration lands first, bypassing all 30 post-migration spam txs");
  assert.ok(!ordered.includes("failed-tx"), "failed txs dropped");
  assert.ok(!ordered.some((s) => s.startsWith("poison-")), "pre-graduation readonly PDA poisoning dropped");
});
