import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";

import { createMemoryGuardStore } from "../../guard/store.ts";
import { DriveSettingsChangeSchema, driveSettingsOf, incomeHiddenOf, keepDriveSettings, keepIncomeHidden, settingsView } from "../../agent-drive/settings.ts";
import { alongside } from "./along.ts";
import { bookIncome, claimIncome, copyIncome, newestIncome } from "./arrivals.server.ts";
import { ATA_PROGRAM, associatedAccount, incomeStep, reopenInstruction, unwrapInstruction } from "./hide.ts";
import { CLASSIC_TOKEN, HIDDEN_COINS_MAX, INCOME_WINDOW_MS, SOL_RESERVE, WRAPPED_SOL, incomePrivate, isIncomeItem, mergeHidden, nextHiddenUntil, pendingIncome, readHiddenUntil } from "./model.ts";
import { readIncomeAnswer } from "./read.client.ts";

const OWNER = "4EotVUjoPNgsBtTd82vAZMiey6Uw9uQgX4fVgkgxzFmS";
const OTHER = "3WAjyrF65J4mLUm4eaPKtwYRiqT6t1N3WhAwwheyZpw3";
const MET = "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL";
const T22 = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const NOW = Date.UTC(2026, 10, 27, 12);
const HOUR = 3_600_000;

const item = (over) => ({ id: `i${Math.random()}`, source: "exit", mint: WRAPPED_SOL, raw: "100000000", at: NOW - HOUR, ...over });
const wallet = (over = {}) => ({ sol: 1_000_000_000n, wrapped: 0n, coins: new Map(), ...over });

test("income goes private by her word, else by the terminal's one switch", () => {
  assert.equal(incomePrivate(null, true), true);
  assert.equal(incomePrivate(undefined, false), false);
  assert.equal(incomePrivate(false, true), false, "her «off» stands over the switch");
  assert.equal(incomePrivate(true, false), true, "her «on» stands over the switch");
});

test("SOL income: the wrapped SOL account first, then native SOL above the fee reserve — never more than came in", () => {
  // A sale landed 0.1 SOL as wrapped SOL; the account holds 0.12 (an older 0.02 too): all of it is unwrapped, 0.1 goes in.
  const [one] = pendingIncome([item()], wallet({ wrapped: 120_000_000n }), { hiddenUntil: {}, now: NOW });
  assert.deepEqual(one, { kind: "sol", mint: WRAPPED_SOL, raw: 100_000_000n, unwrap: 120_000_000n, sources: ["exit"], until: NOW - HOUR });
  // The account was emptied by hand: the rest comes from native SOL, keeping the reserve for the fees.
  const [two] = pendingIncome([item()], wallet({ sol: SOL_RESERVE + 40_000_000n, wrapped: 50_000_000n }), { hiddenUntil: {}, now: NOW });
  assert.equal(two.raw, 90_000_000n);
  assert.equal(two.unwrap, 50_000_000n);
  // Nothing but the reserve: nothing is offered.
  assert.deepEqual(pendingIncome([item()], wallet({ sol: SOL_RESERVE, wrapped: 0n }), { hiddenUntil: {}, now: NOW }), []);
  // The wallet was not read: nothing is offered.
  assert.deepEqual(pendingIncome([item()], { sol: null, wrapped: null, coins: new Map() }, { hiddenUntil: {}, now: NOW }), []);
});

test("arrivals add up by coin, with every source once, in the sources' order", () => {
  const items = [item({ source: "copy", raw: "10" }), item({ source: "grid", raw: "20" }), item({ source: "copy", raw: "30", at: NOW - 2 * HOUR }), item({ source: "creator", raw: "40" })];
  const [sol] = pendingIncome(items, wallet({ wrapped: 1_000n }), { hiddenUntil: {}, now: NOW });
  assert.equal(sol.raw, 100n);
  assert.deepEqual(sol.sources, ["grid", "copy", "creator"]);
  assert.equal(sol.until, NOW - HOUR);
});

test("a coin goes as itself, only of the classic token program, only what the wallet still holds", () => {
  const coins = new Map([
    [MET, { raw: 7n, program: CLASSIC_TOKEN, decimals: 6 }],
    [T22, { raw: 99n, program: TOKEN_2022, decimals: 6 }],
  ]);
  const got = pendingIncome([item({ source: "dca", mint: MET, raw: "10" }), item({ source: "dca", mint: T22, raw: "10" })], wallet({ coins }), { hiddenUntil: {}, now: NOW });
  assert.deepEqual(got, [{ kind: "coin", mint: MET, raw: 7n, unwrap: 0n, sources: ["dca"], until: NOW - HOUR }]);
  // A coin the wallet holds none of: nothing.
  assert.deepEqual(pendingIncome([item({ source: "dca", mint: OTHER, raw: "10" })], wallet({ coins }), { hiddenUntil: {}, now: NOW }), []);
});

test("what she already put away, an arrival past the window or in the future, is not offered again", () => {
  const items = [item({ at: NOW - HOUR, raw: "5" }), item({ at: NOW - 3 * HOUR, raw: "7" }), item({ at: NOW - INCOME_WINDOW_MS - 1, raw: "11" }), item({ at: NOW + HOUR, raw: "13" })];
  const [sol] = pendingIncome(items, wallet({ wrapped: 1_000n }), { hiddenUntil: { [WRAPPED_SOL]: NOW - 2 * HOUR }, now: NOW });
  assert.equal(sol.raw, 5n);
  // The SOL mark does not hide a coin's income.
  const coins = new Map([[MET, { raw: 50n, program: CLASSIC_TOKEN, decimals: 6 }]]);
  const both = pendingIncome([...items, item({ source: "dca", mint: MET, raw: "9", at: NOW - 3 * HOUR })], wallet({ wrapped: 1_000n, coins }), { hiddenUntil: { [WRAPPED_SOL]: NOW }, now: NOW });
  assert.deepEqual(both.map((p) => p.mint), [MET]);
});

test("the mark only goes up, keeps the newest coins, and reads nothing but coins to times", () => {
  let mark = {};
  mark = nextHiddenUntil(mark, MET, 10);
  mark = nextHiddenUntil(mark, MET, 5);
  assert.equal(mark[MET], 10);
  for (let i = 0; i < HIDDEN_COINS_MAX + 5; i += 1) mark = nextHiddenUntil(mark, new PublicKey(new Uint8Array(32).fill(i + 1)).toBase58(), 100 + i);
  assert.equal(Object.keys(mark).length, HIDDEN_COINS_MAX);
  assert.equal(mark[MET], undefined, "the oldest coin falls out first");
  assert.deepEqual(readHiddenUntil({ [MET]: 3, nope: 4, [OTHER]: "5", [WRAPPED_SOL]: -1 }), { [MET]: 3 });
  assert.deepEqual(readHiddenUntil([1, 2]), {});
  // A read that started before a «Hide» landed never brings that income back: per coin, the later mark stands.
  assert.deepEqual(mergeHidden({ [MET]: 5, [WRAPPED_SOL]: 9 }, { [MET]: 7, [WRAPPED_SOL]: 1 }), { [MET]: 7, [WRAPPED_SOL]: 9 });
  assert.deepEqual(readHiddenUntil(null), {});
});

test("an arrival reads only with a known source, a coin's address and a positive amount", () => {
  assert.ok(isIncomeItem(item()));
  for (const bad of [item({ source: "gift" }), item({ mint: "x" }), item({ raw: "0" }), item({ raw: "-1" }), item({ raw: "1.5" }), item({ at: Number.NaN }), item({ id: "" }), null, 7]) assert.equal(isIncomeItem(bad), false);
  const answer = readIncomeAnswer({ owner: OWNER, incomePrivate: "yes", hiddenUntil: { [MET]: 1 }, items: [item(), { nope: 1 }] });
  assert.equal(answer.owner, OWNER);
  assert.equal(answer.incomePrivate, null);
  assert.equal(answer.items.length, 1);
  assert.equal(readIncomeAnswer({ items: "no" }), null);
});

const entry = (over = {}) => ({
  v: 1,
  cluster: "devnet",
  record: { owner: OWNER, settings: OTHER, vault: OTHER, policy: "P1", budget: OTHER, perTrade: "1", perDay: "1", expiresAt: "1" },
  strategy: "steady",
  said: null,
  receiveMint: MET,
  status: "working",
  trades: [],
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

test("the agent's book: a regular buy's coins and every sale's proceeds — only what the chain confirmed", () => {
  const trades = [
    { at: 1, status: "ok", signature: "b1", spentRaw: "5", receivedRaw: "70", reason: null },
    { at: 2, status: "failed", signature: "b2", spentRaw: "5", receivedRaw: "70", reason: "x" },
    { at: 3, status: "ok", signature: "b3", spentRaw: "5", receivedRaw: null, reason: null },
    { at: 4, status: "ok", signature: "b4", spentRaw: "5", receivedRaw: "70", unsettledRaw: "5", reason: null },
  ];
  const sales = [
    { at: 5, why: "half", status: "ok", signature: "s1", soldRaw: "1", gotRaw: "300", costRaw: "1" },
    { at: 6, why: "grid", status: "ok", signature: "s2", soldRaw: "1", gotRaw: "400", costRaw: "1" },
    { at: 7, why: "signal", status: "ok", signature: "s3", soldRaw: "1", gotRaw: "500", costRaw: "1" },
    { at: 8, why: "stop", status: "ok", signature: "s4", soldRaw: "1", gotRaw: "600", costRaw: "1", unsettled: true },
    { at: 9, why: "fade", status: "refused", signature: null, soldRaw: "1", gotRaw: null, costRaw: "1" },
  ];
  const got = bookIncome([entry({ trades, sales })]);
  assert.deepEqual(got, [
    { id: "buy:P1:b1", source: "dca", mint: MET, raw: "70", at: 1 },
    { id: "sale:P1:s1", source: "exit", mint: WRAPPED_SOL, raw: "300", at: 5 },
    { id: "sale:P1:s2", source: "grid", mint: WRAPPED_SOL, raw: "400", at: 6 },
    { id: "sale:P1:s3", source: "signal", mint: WRAPPED_SOL, raw: "500", at: 7 },
  ]);
  // The agent that keeps what it buys in her vault: its buys never reached her wallet.
  const held = entry({ trades, sales: [], record: { ...entry().record, held: MET, salePolicy: OTHER, heldDaily: "100" } });
  assert.deepEqual(bookIncome([held]), []);
});

test("copies: only her own sales that the chain confirmed, in the budget's token", () => {
  const row = (owner, orders) => ({ owner, mandate: { policy: "C1", budgetMint: WRAPPED_SOL }, orders });
  const order = (over) => ({ key: "k", side: "sell", mint: MET, at: 10, leaderAt: 1, dayN: 0, amountRaw: "1", status: "ok", signature: "c1", receivedRaw: "250", reason: null, ...over });
  const got = copyIncome([row(OWNER, [order(), order({ side: "buy", signature: "c2" }), order({ status: "sent", signature: "c3" }), order({ receivedRaw: null, signature: "c4" })]), row(OTHER, [order({ signature: "c5" })])], OWNER);
  assert.deepEqual(got, [{ id: "copy:C1:c1", source: "copy", mint: WRAPPED_SOL, raw: "250", at: 10 }]);
});

test("creator fees: what her wallet's account of the pair received, once each, newest first", () => {
  const rows = [
    { signature: "f1", at: "2026-11-20T10:00:00.000Z", receivedRaw: "900", pair: { mint: WRAPPED_SOL } },
    { signature: "f2", at: null, receivedRaw: "900", pair: { mint: WRAPPED_SOL } },
    { signature: "f3", at: "2026-11-21T10:00:00.000Z", receivedRaw: "0", pair: { mint: WRAPPED_SOL } },
  ];
  const got = claimIncome(rows);
  assert.deepEqual(got, [{ id: "claim:f1", source: "creator", mint: WRAPPED_SOL, raw: "900", at: Date.parse("2026-11-20T10:00:00.000Z") }]);
  const twice = newestIncome([...got, ...got, item({ id: "x", at: Date.parse("2026-11-25T10:00:00.000Z") })]);
  assert.deepEqual(twice.map((i) => i.id), ["x", "claim:f1"]);
});

test("one tap for SOL income unwraps her own wrapped SOL account and opens it again at her cost, she the only signer", () => {
  const ata = getAssociatedTokenAddressSync(new PublicKey(WRAPPED_SOL), new PublicKey(OWNER), true).toBase58();
  assert.equal(associatedAccount(OWNER, WRAPPED_SOL), ata);
  const close = unwrapInstruction(OWNER);
  assert.equal(close.programAddress, CLASSIC_TOKEN);
  assert.deepEqual([...close.data], [9], "the token program's CloseAccount");
  assert.deepEqual(close.accounts, [{ address: ata, role: 1 }, { address: OWNER, role: 1 }, { address: OWNER, role: 3 }]);
  // Opened again at once, paid by her: the agent's next sale finds it, and the agent's key pays no rent for her.
  const reopen = reopenInstruction(OWNER);
  assert.equal(reopen.programAddress, ATA_PROGRAM);
  assert.equal(ATA_PROGRAM, "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  assert.deepEqual([...reopen.data], [1], "CreateIdempotent");
  assert.deepEqual(reopen.accounts.map((a) => [a.address, a.role]), [[OWNER, 3], [ata, 1], [OWNER, 0], [WRAPPED_SOL, 0], ["11111111111111111111111111111111", 0], [CLASSIC_TOKEN, 0]]);
  const sol = incomeStep({ kind: "sol", mint: WRAPPED_SOL, raw: 5n, unwrap: 7n, sources: ["exit"], until: 1 }, OWNER);
  assert.deepEqual({ amount: sol.amount, mint: sol.mint, setup: sol.setup.map((i) => i.programAddress) }, { amount: 5n, mint: undefined, setup: [CLASSIC_TOKEN, ATA_PROGRAM] });
  assert.equal(incomeStep({ kind: "sol", mint: WRAPPED_SOL, raw: 5n, unwrap: 0n, sources: ["exit"], until: 1 }, OWNER).setup.length, 0, "no account to close");
  const coin = incomeStep({ kind: "coin", mint: MET, raw: 3n, unwrap: 0n, sources: ["dca"], until: 1 }, OWNER);
  assert.deepEqual({ amount: coin.amount, mint: coin.mint, setup: coin.setup.length }, { amount: 3n, mint: MET, setup: 0 });
});

const input = { wallet: "Phantom", address: OWNER, unsignedWireBase64: ["A", "B"], chain: "solana:devnet" };

test("alongside: the step's own transactions signed first and handed back untouched; the deposit kept for after", async () => {
  const asked = [];
  const sign = async (i) => {
    asked.push(i.unsignedWireBase64);
    return { ok: true, signedWireBase64: i.unsignedWireBase64.map((w) => `${w}*`) };
  };
  const sent = [];
  const along = alongside(sign, async () => "D", async (signed, unsigned) => (sent.push([signed, unsigned]), { signature: "s", slot: 1n }));
  assert.deepEqual(await along.sign(input), { ok: true, signedWireBase64: ["A*", "B*"] });
  assert.deepEqual(asked, [["A", "B", "D"]], "one approval for the three");
  assert.deepEqual(await along.send(), { signature: "s", slot: 1n });
  assert.deepEqual(sent, [["D*", "D"]], "the wallet's answer is checked against what it was asked");
  assert.equal(await along.send(), null, "sent once");
});

test("alongside never holds up the step: no deposit, a failed build, a wallet that will not sign the two", async () => {
  const plain = async (i) => ({ ok: true, signedWireBase64: i.unsignedWireBase64.map((w) => `${w}*`) });
  for (const build of [async () => null, async () => Promise.reject(new Error("gate"))]) {
    const asked = [];
    const along = alongside(async (i) => (asked.push(i.unsignedWireBase64), plain(i)), build, async () => ({ signature: "s", slot: 1n }));
    assert.deepEqual(await along.sign(input), { ok: true, signedWireBase64: ["A*", "B*"] });
    assert.deepEqual(asked, [["A", "B"]]);
    assert.equal(await along.send(), null);
  }
  // The wallet refuses the three (a wallet that cannot sign the ring's version, or her «no»): the step alone, once more.
  const asked = [];
  const picky = async (i) => (asked.push(i.unsignedWireBase64), i.unsignedWireBase64.length === 3 ? { ok: false, reason: "no" } : plain(i));
  const along = alongside(picky, async () => "D", async () => ({ signature: "s", slot: 1n }));
  assert.deepEqual(await along.sign(input), { ok: true, signedWireBase64: ["A*", "B*"] });
  assert.deepEqual(asked, [["A", "B", "D"], ["A", "B"]]);
  assert.equal(await along.send(), null);
  // A wallet that throws on the three is the same.
  const thrower = alongside(async (i) => (i.unsignedWireBase64.length === 3 ? Promise.reject(new Error("v1")) : plain(i)), async () => "D", async () => ({ signature: "s", slot: 1n }));
  assert.deepEqual(await thrower.sign(input), { ok: true, signedWireBase64: ["A*", "B*"] });
  // A deposit that fails to land is no failure of the step.
  const lost = alongside(plain, async () => "D", async () => Promise.reject(new Error("expired")));
  await lost.sign(input);
  assert.equal(await lost.send(), null);
  // A deposit not ready within its deadline is left out: the step goes alone, at once.
  const asked2 = [];
  const slow = alongside(async (i) => (asked2.push(i.unsignedWireBase64.length), plain(i)), () => new Promise((resolve) => setTimeout(() => resolve("D"), 500)), async () => ({ signature: "s", slot: 1n }), 50);
  const t0 = Date.now();
  await slow.sign(input);
  assert.ok(Date.now() - t0 < 400, "the stop does not wait for the deposit");
  assert.deepEqual(asked2, [2]);
});

test("her word on income and her mark are kept beside her notification switches, never overwriting them", async () => {
  const store = createMemoryGuardStore();
  assert.equal(settingsView(await driveSettingsOf(store, OWNER)).incomePrivate, null, "until she says, the switch «Private» decides");
  assert.equal(settingsView(await driveSettingsOf(store, OWNER)).owner, OWNER, "the view names whose settings they are");
  assert.ok(DriveSettingsChangeSchema.safeParse({ incomePrivate: true }).success);
  assert.ok(DriveSettingsChangeSchema.safeParse({ incomePrivate: null }).success);
  assert.ok(!DriveSettingsChangeSchema.safeParse({ incomeHiddenUntil: { [MET]: 1 } }).success, "the mark moves only through a landed «Hide»");
  await keepDriveSettings(store, OWNER, { topics: { sold: false }, incomePrivate: true }, NOW);
  await keepIncomeHidden(store, OWNER, WRAPPED_SOL, NOW - HOUR, NOW);
  await keepIncomeHidden(store, OWNER, WRAPPED_SOL, NOW - 2 * HOUR, NOW);
  const kept = await driveSettingsOf(store, OWNER);
  assert.equal(kept.topics.sold, false);
  assert.equal(kept.incomePrivate, true);
  assert.deepEqual(incomeHiddenOf(kept), { [WRAPPED_SOL]: NOW - HOUR }, "a mark never goes back");
  await keepDriveSettings(store, OWNER, { telegram: false }, NOW);
  const again = await driveSettingsOf(store, OWNER);
  assert.equal(again.incomePrivate, true, "another change keeps her word on income");
  assert.deepEqual(incomeHiddenOf(again), { [WRAPPED_SOL]: NOW - HOUR });
  await assert.rejects(keepIncomeHidden(store, OWNER, "nope", 1, NOW));
  await assert.rejects(keepIncomeHidden(store, OWNER, MET, NOW + 2 * 60_000, NOW), "a mark is of an arrival already seen");
});

test("the engine is untouched: no deposit is built on the server, the policies name no ring program", () => {
  const read = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
  const arrivals = read("lib/privacy/income/arrivals.server.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.doesNotMatch(arrivals, /buildDeposit|\bsign\(|signTransaction|sendTransaction|writeEntry|changeCopyRow|\.set\(/, "the arrivals only read");
  for (const path of ["lib/mandate/terms.ts", "lib/mandate/signer.server.ts", "lib/grid-auto/terms.ts", "lib/grid-auto/judge.ts"]) assert.doesNotMatch(read(path), /lib\/privacy|@heliuslabs|buildDeposit/, path);
  const route = read("app/api/v1/privacy/income/route.ts");
  assert.match(route, /requireWalletProof\(request, "mutation"\)/, "only the proven wallet marks its own");
  assert.match(route, /requireWalletProof\(request, "read"\);\s+if \(!proof\.ok\) return proof\.response;\s+const owner = proof\.address;/, "only the proven wallet reads its own income");
  assert.doesNotMatch(route, /searchParams/, "no wallet is named by the caller");
  // The stop's deposit goes only to the keys open in this browser, and only on her word read for this very wallet.
  const along = read("terminal/agents/income-along.ts");
  assert.match(along, /openPrivateBook\(connection\.address\)/);
  assert.match(along, /kept\.value\.owner !== connection\.address\) return null/);
  assert.match(read("lib/privacy/income/along.ts"), /recipient: deposit\.book\.keys\.address\(\)/);
  // The stop's own transactions go out as they were: the deposit rides only through the signer the stop already takes.
  const stop = read("city/lib/bots/mandate-sign.ts");
  assert.match(stop, /export async function tapStop\(who: Who, record: MandateRecord, deps: Readonly<\{ sign\?: SignMany \}> = \{\}\)/);
  assert.match(stop, /const result = await stopAgent\(who, record, deps\);/);
});
