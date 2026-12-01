/* Every budget on the shared account spends only its own. Every budget of her smart account stands on the
   same account of vault 0; what of it is one budget's is what she moved in for it less what its done trades spent, never
   more than the account holds — the same book her stop counts by. The book keeps its newest trades only: what
   those it let go spent is counted, and a count a build of before could have missed is not believed whole. Pure: no
   chain, no network, no key. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { createMemoryGuardStore } from "../guard/store.ts";
import { bookSpent, knowsFund, ownLeftOf, TRADES_KEPT, withTrade, writeEntry } from "./book.server.ts";
import { reconcile } from "./mission.ts";
import { BUDGET_PRESETS } from "./presets.ts";
import { agentBooks } from "./shared-vault.server.ts";
import { PublicKey } from "@solana/web3.js";

const ok = (at, spent = 10n) => ({ at, status: "ok", signature: `s${at}`, spentRaw: spent.toString(), receivedRaw: "1", reason: null });
const failed = (at) => ({ at, status: "failed", signature: null, spentRaw: "0", receivedRaw: null, reason: "x" });
const open = (at, spent = 10n) => ({ at, status: "failed", signature: `o${at}`, spentRaw: "0", receivedRaw: null, reason: "not confirmed in time", unsettledRaw: spent.toString(), validUntilHeight: 1 });

const owner = new PublicKey("CHnEasWWSrTbz5SSnhAhAutjpWLh5T62h8vaTeU46hxi");
const settings = new PublicKey("9APe5kgHDPP6yGACRibSjrp8B37ECVummmNWbaKu5XXn");
const budget = new PublicKey("E9wkNMZNaCmuCw52tXQ6xwVfktanqxjZMKokhCCRbsyE");
const policy = new PublicKey("AjUUb5gSWBJNsowz9jXWs8JTFQy1hRm2XRmL4Fh1W9nq");
const entryOf = (trades, extra = {}) => ({
  v: 1,
  cluster: "devnet",
  record: { owner: owner.toBase58(), settings: settings.toBase58(), vault: settings.toBase58(), policy: policy.toBase58(), budget: budget.toBase58(), perTrade: "10", perDay: "40", expiresAt: "9999999999" },
  fundRaw: "100",
  strategy: "steady",
  said: null,
  receiveMint: owner.toBase58(),
  status: "working",
  trades,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
/** A book written by `withTrade`, trade after trade, from an empty one. */
const grown = (trades, from = entryOf([])) => trades.reduce((entry, trade) => withTrade(entry, trade, trade.at), from);

test("its own is what she moved in for it less what its done trades spent — never more than the account holds", () => {
  const spentTwo = entryOf([ok(1), failed(2), ok(3)]);
  /* The account holds another budget's money beside it: only its own rest is its. */
  assert.equal(ownLeftOf(spentTwo, 500n), 80n);
  /* The account holds less than its book counts (money moved outside the book): no more than is there. */
  assert.equal(ownLeftOf(spentTwo, 50n), 50n);
  /* All of its own spent: nothing of the account is its, however much another budget keeps there. */
  assert.equal(ownLeftOf(entryOf([ok(1, 100n)]), 10_000n), 0n);
  assert.equal(ownLeftOf(entryOf([ok(1, 60n), ok(2, 60n)]), 10_000n), 0n, "spent past its own: nothing more");
  /* A trade on its way spends nothing yet: the pass reads it again before anything is bought. */
  assert.equal(ownLeftOf(entryOf([ok(1), open(2)]), 500n), 90n);
  assert.equal(ownLeftOf(spentTwo, null), null, "the account not read: not read");
});

test("one that knows no budget has the account, as ever", () => {
  const preset = entryOf([ok(1, BUDGET_PRESETS.small.perTrade)], { fundRaw: undefined, preset: "small" });
  assert.equal(knowsFund(preset), true);
  assert.equal(ownLeftOf(preset, 10n * BUDGET_PRESETS.small.budget), BUDGET_PRESETS.small.budget - BUDGET_PRESETS.small.perTrade);
  const unknown = entryOf([ok(1)], { fundRaw: undefined });
  assert.equal(knowsFund(unknown), false);
  assert.equal(ownLeftOf(unknown, 777n), 777n);
  assert.equal(knowsFund(entryOf([], { fundRaw: undefined, preset: "huge" })), false, "a preset no build knows is no budget");
});

test("a book that reaches its length counts what the trades it lets go spent — so it knows all it spent", () => {
  const short = grown(Array.from({ length: TRADES_KEPT - 1 }, (_, n) => ok(n + 1)));
  assert.equal(short.spentGoneRaw, undefined, "a book under its length lets nothing go");
  assert.deepEqual(bookSpent(short), { spent: BigInt(TRADES_KEPT - 1) * 10n, pending: 0n, whole: true, goneRaw: 0n });
  const full = withTrade(short, ok(TRADES_KEPT), TRADES_KEPT);
  assert.deepEqual([full.trades.length, full.spentGoneRaw, full.keptSinceAt], [TRADES_KEPT, "0", 1], "at its length the count starts — nothing let go yet");
  /* Past its length: the oldest trade goes, what it spent stays counted; a failed one let go spent nothing. */
  const mixed = grown([failed(TRADES_KEPT + 1), ok(TRADES_KEPT + 2, 7n)], withTrade(entryOf([failed(0), ...short.trades.slice(1)]), ok(TRADES_KEPT), TRADES_KEPT));
  assert.equal(mixed.trades.length, TRADES_KEPT);
  assert.equal(mixed.spentGoneRaw, "10", "the failed oldest spent nothing, the next one 10");
  assert.equal(mixed.keptSinceAt, mixed.trades[0].at);
  const all = [failed(0), ...short.trades.slice(1), ok(TRADES_KEPT), failed(TRADES_KEPT + 1), ok(TRADES_KEPT + 2, 7n)];
  const truth = all.reduce((sum, row) => sum + (row.status === "ok" ? BigInt(row.spentRaw) : 0n), 0n);
  assert.deepEqual(bookSpent(mixed), { spent: truth, pending: 0n, whole: true, goneRaw: 10n });
  /* Long after, the count still is every trade it made. */
  const long = grown(Array.from({ length: 450 }, (_, n) => ok(n + 1, 3n)));
  assert.deepEqual([long.trades.length, bookSpent(long).spent, bookSpent(long).whole], [TRADES_KEPT, 1350n, true]);
  assert.equal(ownLeftOf({ ...long, fundRaw: "2000" }, 10_000n), 650n);
  /* Its books add up past its length: no longer «unread» for a long book. */
  const counted = bookSpent(long);
  assert.equal(reconcile({ budgetRaw: 2000n, leftRaw: 650n, trades: long.trades, full: !counted.whole, goneRaw: counted.goneRaw }).state, "exact");
  assert.equal(reconcile({ budgetRaw: 2000n, leftRaw: 649n, trades: long.trades, full: !counted.whole, goneRaw: counted.goneRaw }).state, "off");
});

test("a book cut before the live migration counts on from now, marked short: never whole, short only by what went before", () => {
  const cut = entryOf(Array.from({ length: TRADES_KEPT }, (_, n) => ok(n + 100)));
  assert.equal(bookSpent(cut).whole, false);
  const next = withTrade(cut, ok(999), 999);
  assert.deepEqual([next.spentGoneRaw, next.goneShort, next.keptSinceAt], ["10", true, 101]);
  assert.deepEqual(bookSpent(next), { spent: 10n + BigInt(TRADES_KEPT) * 10n, pending: 0n, whole: false, goneRaw: 10n });
  /* Its books cannot prove the oldest trades: unread, never a mismatch it cannot see. */
  assert.equal(reconcile({ budgetRaw: 100_000n, leftRaw: 1n, trades: next.trades, full: !bookSpent(next).whole, goneRaw: 10n }).state, "unread");
  const later = grown(Array.from({ length: 300 }, (_, n) => ok(1_000 + n, 3n)), next);
  assert.equal(bookSpent(later).spent, BigInt(TRADES_KEPT + 1) * 10n + 900n);
  assert.equal(later.goneShort, true);
});

test("a rollback that lets trades go uncounted is seen: the count is not believed whole, so no false «mismatch» pauses it", () => {
  const counted = grown(Array.from({ length: TRADES_KEPT + 5 }, (_, n) => ok(n + 1)));
  assert.deepEqual([counted.spentGoneRaw, bookSpent(counted).whole], ["50", true]);
  const old = { ...counted, trades: [...counted.trades, ok(9_000), ok(9_001)].slice(-TRADES_KEPT) };
  const seen = bookSpent(old);
  assert.equal(seen.whole, false);
  /* What it adds is still only trades gone: a lower bound of what was spent, never more. */
  assert.equal(seen.spent, 50n + BigInt(TRADES_KEPT) * 10n);
  assert.ok(seen.spent < BigInt(TRADES_KEPT + 7) * 10n);
  assert.equal(reconcile({ budgetRaw: 10_000n, leftRaw: 1n, trades: old.trades, full: !seen.whole, goneRaw: seen.goneRaw }).state, "unread");
  /* This build counts on from there, marked short: never whole again, short only by the two the rollback let go. */
  const after = withTrade(old, ok(9_002), 9_002);
  assert.deepEqual([after.spentGoneRaw, after.keptSinceAt, after.goneShort, bookSpent(after).whole], ["60", after.trades[0].at, true, false]);
  const later = grown(Array.from({ length: 300 }, (_, n) => ok(10_000 + n)), after);
  const truth = BigInt(TRADES_KEPT + 5 + 2 + 1 + 300) * 10n;
  assert.equal(bookSpent(later).spent, truth - 20n, "short by the rollback's two trades — not by every trade after");
  assert.equal(ownLeftOf({ ...later, fundRaw: (truth + 5n).toString() }, 10_000n), 25n, "its own: at most what the rollback hid over the truth");
  assert.equal(bookSpent(later).whole, false);
});

test("her stop counts by the same book: a long budget's rest is known, not «unknown»", async () => {
  const store = createMemoryGuardStore();
  const long = grown(Array.from({ length: 450 }, (_, n) => ok(n + 1, 3n)), entryOf([], { fundRaw: "2000" }));
  await writeEntry(store, long);
  const books = agentBooks({ store, network: "devnet" });
  assert.deepEqual(await books({ owner, settings, account: budget, policy }), { fund: 2000n, spent: 1350n, pending: 0n, perTrade: 10n, whole: true });
  await writeEntry(store, entryOf(Array.from({ length: TRADES_KEPT }, (_, n) => ok(n + 1))));
  assert.equal((await books({ owner, settings, account: budget, policy })).whole, false);
});
