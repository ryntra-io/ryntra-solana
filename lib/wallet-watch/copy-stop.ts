/**
 * «Повторюй за гаманцем» with money: the copy's own stop, the pure half. Until now a copy left a coin only with
 * its leader: a leader that kept a dying coin kept hers too, until her own «Stop». Her rule, picked on the ticket and
 * kept by the server with the record of her review: **a coin worth so much less than her copy paid for it is sold, whole,
 * and the copy does not buy it again**. The money half — the quote, the sale under the sale's policy she signed — is
 * `./copy-money.server.ts` `stopTurn`.
 *
 * Nothing new is asked of the chain: a copy's buys already keep what the vault holds of a coin within the coin's day of
 * sales (`./copy-money.ts`), so the whole of a coin leaves under the sale's policy of its group, into her own
 * account, through the same routes and under the same fee and slippage ceilings as every sale of the copy.
 *
 * What the rule is judged by, each a figure of the chain or the copy's own book — never an estimate:
 * - **what the coin cost her** — the copy's own buys of it that landed (`CopyOrder.amountRaw`, all she paid, Ryntra's fee
 *   in it) less what its sales carried out, folded from the copy's orders once each (`foldOrders`, by the moment of the
 *   last order folded: orders settle in the order they were built — none is built while one is on its way);
 * - **what it is worth now** — the venue's own quote of exactly the coins the stop would sell (`CopyVenue.worth`), asked
 *   within the agent's pace on Jupiter (`../mandate/pace.ts`).
 *
 * Kept apart from the copy's row (`copyStopKey`, never under `copy-money:<cluster>:`): the row's shape does not change, so
 * a release rolled back still reads every copy — and runs it as before, without the stop. The stop's own orders stand in
 * the row among the copy's (`stopOrderKey`): the coin's day, the order on its way and her «Stop» count them as any sale.
 *
 * Pure: no clock unless given, no network.
 */

import { z } from "zod";

import { costAfterSale, EXIT_BOUNDS } from "../mandate/exit.ts";
import { COPY_COINS_MAX } from "../mandate/terms.ts";
import type { CopyOrder } from "./copy-money.ts";

/** The stops the ticket offers, percent under what the copy paid; 0 — no stop. Any whole percent of the rule's bounds is taken. */
export const COPY_STOPS = [0, 15, 25, 35] as const;
/** The ticket's own: a quarter under her price — a coin that only breathes stays, one that falls goes. */
export const COPY_STOP_DEFAULT = 25;

/** The rule's bounds, percent — the agent's own stop's (`../mandate/exit.ts` `EXIT_BOUNDS`). */
export const COPY_STOP_PCT = Object.freeze({ min: EXIT_BOUNDS.stopBps.min / 100, max: EXIT_BOUNDS.stopBps.max / 100 });

/** Her stop as the rule's basis points; null — none, or not a stop the engine runs. */
export function copyStopBps(pct: number | null | undefined): number | null {
  if (pct === null || pct === undefined || pct === 0) return null;
  return Number.isInteger(pct) && pct >= COPY_STOP_PCT.min && pct <= COPY_STOP_PCT.max ? pct * 100 : null;
}

/**
 * Her stop as she types it on the ticket: nothing, or 0 — none; a whole percent within the rule's bounds — that percent;
 * anything else — null, and the ticket says the bounds. The chips beside the field only fill it: the figure is hers.
 */
export function copyStopTyped(text: string): number | null {
  const typed = text.trim().replace(/%$/u, "").trim();
  if (!typed || /^0+$/u.test(typed)) return 0;
  if (!/^\d{1,2}$/u.test(typed)) return null;
  const pct = Number(typed);
  return pct >= COPY_STOP_PCT.min && pct <= COPY_STOP_PCT.max ? pct : null;
}

/** Where a copy's stop is kept: by network and the buy's policy — beside its row, never read as one. */
export const copyStopKey = (cluster: string, policy: string) => `copy-money-stop:${cluster}:${policy}`;
/** Every stop of a network: the prefix the screen's list reads once. */
export const copyStopPrefix = (cluster: string) => `copy-money-stop:${cluster}:`;

/** The key of an order the stop built: no leader's trade behind it. A leader's key starts with a signature — never so. */
export const stopOrderKey = (mint: string, nowMs: number) => `stop:${mint}:${nowMs}`;
export const isStopOrder = (order: Pick<CopyOrder, "key">): boolean => order.key.startsWith("stop:");

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RAW = /^\d{1,20}$/;

/** What the copy holds of one coin by its own book: the coins its buys brought, and what they cost her, lamports. */
const CoinSchema = z.object({
  unitsRaw: z.string().regex(RAW),
  costRaw: z.string().regex(RAW),
  /** A buy landed whose receipt did not read: the units are not all known — the vault's own balance is taken instead. */
  loose: z.literal(true).optional(),
});
export type CopyStopCoin = z.infer<typeof CoinSchema>;

/** A stop's sale that the chain or the signer said no to, in a row: how many, and when the last. */
const TrySchema = z.object({ n: z.number().int().positive(), at: z.number() });

/** One coin the stop sold: public facts only — what the drive tells her, and the card of the trade. */
const SoldSchema = z.object({
  mint: z.string().regex(BASE58),
  at: z.number(),
  soldRaw: z.string().regex(RAW),
  /** What reached her wallet, lamports; null — not read. */
  gotRaw: z.string().regex(RAW).nullable(),
  /** What the sold coins had cost her, lamports. */
  costRaw: z.string().regex(RAW),
  signature: z.string().max(100).nullable(),
});
export type CopyStopSale = z.infer<typeof SoldSchema>;

/** The stop's sales kept, newest last. */
export const COPY_STOP_SALES_KEPT = 20;

const RecordSchema = z.object({
  schema: z.literal("ryntra.wallet-watch.copy-stop"),
  version: z.number().int().positive(),
  cluster: z.enum(["devnet", "mainnet"]),
  owner: z.string().regex(BASE58),
  policy: z.string().regex(BASE58),
  /** Her rule: a coin worth this much less than it cost is sold, basis points of its cost. */
  stopBps: z.number().int().min(EXIT_BOUNDS.stopBps.min).max(EXIT_BOUNDS.stopBps.max),
  /** The moment, ms, of the last order of the copy folded in; 0 — none yet. */
  foldedAt: z.number().nonnegative(),
  coins: z.record(z.string().regex(BASE58), CoinSchema),
  /** The coins her stop sold: the copy does not buy them again. */
  out: z.array(z.string().regex(BASE58)).max(COPY_COINS_MAX),
  tries: z.record(z.string().regex(BASE58), TrySchema),
  /** Since when a coin's worth, or its sale's route, does not read, ms — a stop never sells blind, and she is told. */
  blind: z.record(z.string().regex(BASE58), z.number()),
  sold: z.array(SoldSchema).max(COPY_STOP_SALES_KEPT),
  updatedAt: z.string(),
});
export type CopyStopRecord = z.infer<typeof RecordSchema>;

export const parseCopyStop = (value: unknown): CopyStopRecord | null => {
  const parsed = RecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

/** The stop of a copy she just signed, as the server keeps it from her review on. */
export function newCopyStop(input: Readonly<{ cluster: "devnet" | "mainnet"; owner: string; policy: string; stopBps: number; nowIso: string }>): CopyStopRecord {
  return RecordSchema.parse({ schema: "ryntra.wallet-watch.copy-stop", version: 1, cluster: input.cluster, owner: input.owner, policy: input.policy, stopBps: input.stopBps, foldedAt: 0, coins: {}, out: [], tries: {}, blind: {}, sold: [], updatedAt: input.nowIso });
}

/* ------------------------------------------------------------- the copy's orders → what each coin cost */

const without = <T>(map: Readonly<Record<string, T>>, key: string): Record<string, T> => {
  const { [key]: _gone, ...rest } = map;
  return rest;
};

/**
 * The record with every order of the copy since `foldedAt` folded in, oldest first, up to the first still on its way: a
 * buy that landed adds what she paid and the coins it brought; a sale that landed takes the sold coins' share of the cost
 * out; a stop's sale that landed puts its coin out for good and is kept for the drive; one refused or failed counts a try.
 * A miss is nothing. The same record back when nothing is new — a fold is safe to ask every minute.
 */
export function foldOrders(record: CopyStopRecord, orders: readonly CopyOrder[], nowIso: string): CopyStopRecord {
  const fresh = orders.filter((order) => order.status !== "missed" && order.at > record.foldedAt).sort((a, b) => a.at - b.at);
  if (!fresh.length || fresh[0]!.status === "sent") return record;
  let { foldedAt, coins, out, tries, sold, blind } = record;
  for (const order of fresh) {
    if (order.status === "sent") break;
    foldedAt = order.at;
    const stop = isStopOrder(order);
    if (order.status !== "ok") {
      if (stop) tries = { ...tries, [order.mint]: { n: (tries[order.mint]?.n ?? 0) + 1, at: order.at } };
      continue;
    }
    const was = coins[order.mint] ?? { unitsRaw: "0", costRaw: "0" };
    const units = BigInt(was.unitsRaw);
    const cost = BigInt(was.costRaw);
    if (order.side === "buy") {
      const got = order.receivedRaw === null ? null : BigInt(order.receivedRaw);
      coins = { ...coins, [order.mint]: { unitsRaw: (units + (got ?? 0n)).toString(), costRaw: (cost + BigInt(order.amountRaw)).toString(), ...(was.loose || got === null ? { loose: true as const } : {}) } };
      continue;
    }
    const gone = BigInt(order.amountRaw);
    /*
     * A stop's sale takes the whole position out — unless the coin's day let only a part of it go (`withinRoom`): then the
     * part's share of the cost leaves, the rest stays under the stop, and the coin is not out yet. With a receipt unread
     * (`loose`) the book does not know the whole, and a stop's sale is taken as all of it.
     */
    const whole = stop ? was.loose === true || gone >= units : false;
    /* The share of the cost that leaves with the coins sold: of the coins the book knows. */
    const base = units > gone ? units : gone;
    const left = whole ? 0n : costAfterSale(cost, base, gone);
    const rest = whole || gone >= units ? 0n : units - gone;
    /*
     * A coin whose receipt is unread stays in the record after the leader's sale, whatever the book's count says: the
     * vault may hold more of it than the book knew. With no cost left to judge by, the stop cannot see it — and says so
     * (`stopBlindOf`), never drops it in silence.
     */
    coins = rest > 0n || (was.loose && !whole) ? { ...coins, [order.mint]: { unitsRaw: rest.toString(), costRaw: left.toString(), ...(was.loose ? { loose: true as const } : {}) } } : without(coins, order.mint);
    if (stop) {
      if (whole) out = out.includes(order.mint) ? out : [...out, order.mint].slice(-COPY_COINS_MAX);
      tries = without(tries, order.mint);
      sold = [...sold, { mint: order.mint, at: order.at, soldRaw: order.amountRaw, gotRaw: order.receivedRaw, costRaw: (cost - left).toString(), signature: order.signature }].slice(-COPY_STOP_SALES_KEPT);
    }
  }
  /* A coin the copy no longer holds has no price to be blind to and no sale to try: its marks go with it. */
  for (const mint of Object.keys(blind)) if (!coins[mint]) blind = without(blind, mint);
  for (const mint of Object.keys(tries)) if (!coins[mint]) tries = without(tries, mint);
  return { ...record, foldedAt, coins, out, tries, sold, blind, updatedAt: nowIso };
}

/* ------------------------------------------------------------- the decision */

/**
 * What the stop would sell of a coin, and what those coins cost her: the copy's own coins by its book, never more than the
 * vault holds now (`heldRaw`, the chain's figure) — with a receipt unread (`loose`), all the vault holds against all the
 * book paid. Null — the copy holds none of it, or its cost is not known: no stop on a figure not read.
 */
export function stopPosition(coin: CopyStopCoin | undefined, heldRaw: bigint): Readonly<{ amount: bigint; cost: bigint }> | null {
  if (!coin || heldRaw <= 0n) return null;
  const units = BigInt(coin.unitsRaw);
  const cost = BigInt(coin.costRaw);
  if (cost <= 0n) return null;
  if (coin.loose) return { amount: heldRaw, cost };
  if (units <= 0n) return null;
  return heldRaw >= units ? { amount: units, cost } : { amount: heldRaw, cost: (cost * heldRaw) / units };
}

/**
 * A coin the vault holds whose cost the book cannot judge by: a receipt never read, then a sale that took the known cost
 * out. No stop on it — and she is told so, as a price not read (`blind`).
 */
export const stopBlindOf = (coin: CopyStopCoin | undefined, heldRaw: bigint): boolean => coin !== undefined && coin.loose === true && BigInt(coin.costRaw) <= 0n && heldRaw > 0n;

/** The record with a coin's tries forgotten: the rule no longer calls for a sale, so an old «no» spaces nothing. */
export function withoutTries(record: CopyStopRecord, mint: string, nowMs: number): CopyStopRecord {
  if (record.tries[mint] === undefined) return record;
  return { ...record, tries: without(record.tries, mint), updatedAt: new Date(nowMs).toISOString() };
}

/**
 * The copy's orders with a landed buy's unread receipt filled in from what the vault holds of the coin beyond what the
 * book knows (`heldOf`): the chain's own figure of what that buy brought. Only where it is the one order of the coin not
 * folded yet — the fold runs every minute before any new order, so that is the buy just settled; anything else is left
 * as it is, and folds as a receipt unread.
 */
export function withReceipts(record: CopyStopRecord, orders: readonly CopyOrder[], heldOf: ReadonlyMap<string, bigint>): readonly CopyOrder[] {
  const fresh = orders.filter((order) => order.status !== "missed" && order.at > record.foldedAt);
  return orders.map((order) => {
    if (order.side !== "buy" || order.status !== "ok" || order.receivedRaw !== null || order.at <= record.foldedAt) return order;
    if (fresh.filter((one) => one.mint === order.mint).length !== 1) return order;
    const held = heldOf.get(order.mint);
    const known = record.coins[order.mint];
    if (held === undefined || known?.loose) return order;
    const brought = held - BigInt(known?.unitsRaw ?? "0");
    return brought > 0n ? { ...order, receivedRaw: brought.toString() } : order;
  });
}

/** The part of a position the coin's day still lets out now (`room`): its coins, and their share of the cost. */
export function withinRoom(position: Readonly<{ amount: bigint; cost: bigint }>, room: bigint): Readonly<{ amount: bigint; cost: bigint }> | null {
  if (room <= 0n) return null;
  return room >= position.amount ? position : { amount: room, cost: (position.cost * room) / position.amount };
}

/** Her rule: the coins are worth `stopBps` of their cost less than she paid, or lower — the agent's own stop's arithmetic. */
export const stopFires = (worth: bigint, cost: bigint, stopBps: number): boolean => cost > 0n && worth * 10_000n <= cost * BigInt(10_000 - stopBps);

/**
 * After a stop's sale the chain or the signer refused, when it is tried again: the next minute, three times — a fall runs
 * past a route's 1 % and a fresh route sells; then every ten minutes, three times; then every hour. It never stops trying
 * — a stop not sold is a loss she did not choose — and never pays the network every minute to hear «no».
 */
export function stopTryDue(tried: Readonly<{ n: number; at: number }> | undefined, nowMs: number): boolean {
  if (!tried) return true;
  const wait = tried.n < 3 ? 60_000 : tried.n < 6 ? 10 * 60_000 : 60 * 60_000;
  return nowMs - tried.at >= wait;
}

/** Tries in a row after which she is told the stop does not sell (`../agent-drive`): once, at the third. */
export const COPY_STOP_TELL_AT = 3;
/** A coin's worth unread this long while the stop stands over it: she is told once — the agent's own (`EXIT_UNREAD_MS`). */
export const COPY_STOP_BLIND_MS = 30 * 60_000;

/** The copy's coins in the order a minute's stop looks at them: from a place that moves on every minute, so none waits behind the same others. */
export function stopRound<T>(coins: readonly T[], nowMs: number): readonly T[] {
  if (coins.length < 2) return coins;
  const start = Math.floor(nowMs / 60_000) % coins.length;
  return [...coins.slice(start), ...coins.slice(0, start)];
}

/** The record with a coin's blindness marked from now, or cleared; the same record when nothing changes. */
export function withBlind(record: CopyStopRecord, mint: string, blind: boolean, nowMs: number): CopyStopRecord {
  const has = record.blind[mint] !== undefined;
  if (blind === has) return record;
  return { ...record, blind: blind ? { ...record.blind, [mint]: nowMs } : without(record.blind, mint), updatedAt: new Date(nowMs).toISOString() };
}
