/**
 * The agent's round of a grid that runs by itself: collect what filled, place it again one level over on
 * the other side of the price. The grid's cycle, with no signature of the person.
 *
 * - A buy at level i that filled has bought the coin: it is collected into the vault and sold at level i + 1.
 * - A sell at level j that filled has been paid in the quote: collected, it buys again at level j − 1.
 * - An order whose every price is collected is closed in the same execution, its rent back into the vault.
 * - The maker's bonus stays in the vault, apart from the grid; the stop brings it home.
 *
 * **Nothing twice.** What the round is doing is written down before it is sent: the order it places (by its fresh
 * mint) or the prices it collects. The next round — after a restart, on another instance — first reads the chain for
 * that: the order stands, or the prices are collected — it happened; neither, and the blockhash it was sent with has
 * lived its life — it did not, and is built again. A round never builds while one it wrote may still land.
 *
 * **Her stop.** With a stop on the grid (`GridPassDeps.stop`), a price under it ends the round for good: every
 * order the grid holds is cancelled — what rests and what filled both come back into the vault — and closed, nothing is
 * placed again, and the round says `halted`. Nothing is sold: the grid's rules name no swap, so the coin the grid bought
 * stays in her vault, hers to take back with «Stop». A stop that sells needs a rule of its own and her approval of it.
 *
 * The chain's word is final: a send it refuses (the price moved; on a grid approved before 27.11, its day's limit
 * spent) leaves the grid as it was, and the next round tries again.
 */

import type { DlmmProClient } from "@meteora-ag/dlmm-pro-sdk";
import { calculateTransferFeeExcludedAmount, deriveLimitOrder } from "@meteora-ag/dlmm-pro-sdk";
import { getAssociatedTokenAddressSync, unpackMint } from "@solana/spl-token";
import BN from "bn.js";
import { PublicKey, type Keypair, type TransactionInstruction } from "@solana/web3.js";

import { closeInner, collectInner, gridExecute, placeInner } from "./build.server.ts";
import type { GridAuto } from "./enable.ts";
import { DLMM_PRO_PROGRAM_ID, GRID_ORDER_TICKS, TOKEN_2022_PROGRAM as TOKEN_2022, vaultAccountOf } from "./terms.ts";

/** How long a sent transaction may still land: a blockhash lives some 150 blocks — a minute, and a margin. */
export const GRID_PENDING_SECONDS = 90;

/**
 * How long a grid at rest goes without its orders read whole. A round whose full read found nothing to do reads
 * the pool alone after it (her stop needs the price every minute) while the price stays between the same two levels: an
 * order fills only as the price passes its level. Once in this long the orders are read whole all the same — a price that
 * crossed a level and came back between two rounds is seen by then.
 */
export const GRID_FULL_READ_SECONDS = 5 * 60;

type Side = "ask" | "bid";
/** Ticks with what each still has to rest, base units as text. */
type Queue = Readonly<Record<Side, Readonly<Record<string, string>>>>;

export type GridPassState = Readonly<{
  v: 1;
  /** The vault's orders the grid placed and has not closed. */
  orders: readonly Readonly<{ nftMint: string; side: Side }>[];
  /** What is to be placed: per side, per tick, how much. */
  queue: Queue;
  pending:
    | Readonly<{ kind: "place"; nftMint: string; side: Side; ticks: readonly Readonly<{ id: number; amount: string }>[]; signature: string | null; sentAt: number }>
    | Readonly<{ kind: "collect"; nftMint: string; tickIds: readonly number[]; close: boolean; then: Queue; signature: string | null; sentAt: number }>
    | null;
  /**
   * Her stop was reached and the round began taking the orders off. It stays so whatever the price does next:
   * a grid half taken off is never placed again from a queue it no longer has — every later round finishes the stop.
   */
  halting?: true;
  /**
   * The last full round found nothing to collect or place, with the price in this gap between the grid's levels
   * (`levelGapOf`), at this time (unix seconds). Rounds after it read the pool alone while the price stays in that gap.
   */
  quiet?: Readonly<{ gap: number; at: number }>;
}>;

export type GridBook = Readonly<{ read(key: string): Promise<GridPassState | null>; write(key: string, state: GridPassState): Promise<void> }>;

/** `cancelled` — her stop took an order off the pool; `halted` — her stop's work is done: no order stands, the round is over for good. */
export type PassLine = Readonly<{ did: "collected" | "placed" | "landed" | "waiting" | "nothing" | "refused" | "unknown" | "cancelled" | "halted"; side?: Side; order?: string; signature?: string | null; why?: string | null }>;

/** The chain refused the send: nothing landed, and the round may build again. Any other error leaves it unknown. */
export class GridSendRefused extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
    this.name = "GridSendRefused";
  }
}

export type GridPassDeps = Readonly<{
  client: DlmmProClient;
  grid: GridAuto;
  /** Unix seconds. */
  now: () => number;
  /** A fresh key for an order's NFT mint. */
  nftMint: () => Keypair;
  /** Signs (through the agent's judged signer) and sends; resolves with the signature once landed. */
  send: (instructions: readonly TransactionInstruction[], fresh: readonly Keypair[]) => Promise<string>;
  book: GridBook;
  /** The order of this NFT as the venue reads it; null — it is closed. */
  read: (nftMint: PublicKey) => Promise<OrderRead | null>;
  key?: string;
  /** Her stop — with the pool's price under this tick the round cancels every order and ends; absent — none. */
  stop?: Readonly<{ belowTick: number }>;
}>;

export const EMPTY_QUEUE: Queue = Object.freeze({ ask: Object.freeze({}), bid: Object.freeze({}) });
export const passKeyOf = (grid: GridAuto) => `g:${grid.cluster}:${grid.terms.human.toBase58()}:${grid.vaultIndex}`;
export const freshState = (queue: Queue = EMPTY_QUEUE): GridPassState => ({ v: 1, orders: [], queue, pending: null });

/** The grid's first orders: every level under the price buys `perLevel.y`, every one over it sells `perLevel.x`. */
export function firstQueue(levels: readonly number[], tickCurrent: number, perLevel: Readonly<{ x: bigint; y: bigint }>, tickSpacing: number): Queue {
  const bid: Record<string, string> = {};
  const ask: Record<string, string> = {};
  for (const tick of levels) {
    if (tick + tickSpacing <= tickCurrent && perLevel.y > 0n) bid[String(tick)] = perLevel.y.toString();
    else if (tick > tickCurrent + tickSpacing && perLevel.x > 0n) ask[String(tick)] = perLevel.x.toString();
  }
  return { ask, bid };
}

const addTo = (queue: Queue, side: Side, tick: number, amount: bigint): Queue => {
  if (amount <= 0n) return queue;
  const had = BigInt(queue[side][String(tick)] ?? "0");
  return { ...queue, [side]: { ...queue[side], [String(tick)]: (had + amount).toString() } };
};
const merge = (a: Queue, b: Queue): Queue => {
  let out = a;
  for (const side of ["ask", "bid"] as const) for (const [tick, amount] of Object.entries(b[side])) out = addTo(out, side, Number(tick), BigInt(amount));
  return out;
};
const takeFrom = (queue: Queue, side: Side, ticks: readonly Readonly<{ id: number; amount: string }>[]): Queue => {
  const next: Record<string, string> = { ...queue[side] };
  for (const tick of ticks) {
    const left = BigInt(next[String(tick.id)] ?? "0") - BigInt(tick.amount);
    if (left > 0n) next[String(tick.id)] = left.toString();
    else delete next[String(tick.id)];
  }
  return { ...queue, [side]: next };
};

/** An order as the venue reads it (`../core/venues/meteora-dlmm-pro/limit-orders.server.ts` `read`): each price's state and pay. */
export type OrderRead = Readonly<{
  ticks: readonly Readonly<{ tickId: number; state: "collected" | "resting" | "partial" | "filled"; proceedsRaw: string }>[];
  side: Side | null;
  /** The coin the maker's fee is in, and whether the referral's account in it can be paid now. */
  feeIn: string | null;
  referral: string | null;
  bonus: Readonly<{ referralPaid: boolean }>;
}>;

type TickRead = Readonly<{ tickId: number; isAsk: boolean; filled: boolean; collected: boolean; proceeds: bigint }>;

/** One round of one grid. */
export async function gridPass(deps: GridPassDeps): Promise<readonly PassLine[]> {
  const { client, grid, book } = deps;
  const key = deps.key ?? passKeyOf(grid);
  let state = (await book.read(key)) ?? freshState();
  const lines: PassLine[] = [];
  const save = async (next: GridPassState) => {
    state = next;
    await book.write(key, next);
  };

  /* 1 · what the last round may have left in flight. */
  if (state.pending) {
    const pending = state.pending;
    const fresh = deps.now() - pending.sentAt < GRID_PENDING_SECONDS;
    if (pending.kind === "place") {
      const stands = (await client.connection.getAccountInfo(deriveLimitOrder(new PublicKey(pending.nftMint), DLMM_PRO_PROGRAM_ID), "confirmed")) !== null;
      if (stands) {
        await save({ ...state, orders: [...state.orders, { nftMint: pending.nftMint, side: pending.side }], queue: takeFrom(state.queue, pending.side, pending.ticks), pending: null });
        lines.push({ did: "landed", side: pending.side, order: pending.nftMint, signature: pending.signature });
      } else if (fresh) return [{ did: "waiting", order: pending.nftMint, why: "a place may still land" }];
      else await save({ ...state, pending: null });
    } else {
      const read = await deps.read(new PublicKey(pending.nftMint));
      const ticks = read === null ? null : ticksOf(read);
      const done = ticks === null || pending.tickIds.every((id) => ticks.find((tick) => tick.tickId === id)?.collected !== false);
      if (done) {
        await save({ ...state, orders: ticks === null ? state.orders.filter((order) => order.nftMint !== pending.nftMint) : state.orders, queue: merge(state.queue, pending.then), pending: null });
        lines.push({ did: "landed", order: pending.nftMint, signature: pending.signature });
      } else if (fresh) return [{ did: "waiting", order: pending.nftMint, why: "a collect may still land" }];
      else await save({ ...state, pending: null });
    }
  }

  const levels = grid.terms.levels;
  const pool = await client.state.fetchPool(grid.terms.pool.address);
  const tickNow = pool.tickCurrentId;

  /*
   * Her stop: the price is under it — every order off the pool, what rests and what filled back into the
   * vault, the order closed with its rent; nothing placed again. An order the chain refuses to cancel now is tried on the
   * next round; once none stands the queue is emptied and the round says `halted`.
   */
  if (deps.stop && (state.halting === true || tickNow < deps.stop.belowTick)) {
    /* Written before the first order comes off: a price back over her stop a round later does not undo the stop. */
    if (!state.halting) await save({ ...state, halting: true });
    for (const order of [...state.orders]) {
      const nft = new PublicKey(order.nftMint);
      const read = await deps.read(nft);
      const ticks = read === null ? null : ticksOf(read);
      if (read === null || ticks === null) {
        await save({ ...state, orders: state.orders.filter((entry) => entry.nftMint !== order.nftMint) });
        continue;
      }
      const live = ticks.filter((tick) => !tick.collected).map((tick) => tick.tickId);
      const inner: TransactionInstruction[] = [];
      if (live.length) inner.push(...(await collectInner(client, grid, { nftMint: nft, tickIds: live, referralToken: referralFor(grid, read) })));
      inner.push(...(await closeInner(client, grid, { nftMint: nft })));
      await save({ ...state, pending: { kind: "collect", nftMint: order.nftMint, tickIds: live, close: true, then: EMPTY_QUEUE, signature: null, sentAt: deps.now() } });
      try {
        const signature = await deps.send([gridExecute(grid, inner)], []);
        await save({ ...state, orders: state.orders.filter((entry) => entry.nftMint !== order.nftMint), pending: null });
        lines.push({ did: "cancelled", side: order.side, order: order.nftMint, signature });
      } catch (error) {
        if (error instanceof GridSendRefused) {
          await save({ ...state, pending: null });
          lines.push({ did: "refused", order: order.nftMint, why: error.reason });
        } else {
          lines.push({ did: "unknown", order: order.nftMint, why: error instanceof Error ? error.message : String(error) });
          return lines;
        }
      }
    }
    if (!state.orders.length) {
      await save({ ...state, queue: EMPTY_QUEUE, pending: null });
      lines.push({ did: "halted", why: "the price is under her stop" });
    }
    return lines;
  }

  /*
   * A grid at rest: the last full round had nothing to do and the price has crossed none of its levels since —
   * no order of it can have filled, and nothing new can be placed. The round has read the pool for her stop above and ends
   * here, every order's read spared, until a level is crossed or `GRID_FULL_READ_SECONDS` pass.
   */
  const gap = levelGapOf(levels, tickNow, pool.tickSpacing);
  if (!lines.length && state.quiet && gap !== null && state.quiet.gap === gap && deps.now() - state.quiet.at < GRID_FULL_READ_SECONDS) {
    return [{ did: "nothing", why: "the price crossed no level" }];
  }
  /* A full read: the mark of rest is this round's to write again — nothing it saves on the way carries the old one. */
  const hadQuiet = Boolean(state.quiet);
  if (hadQuiet) state = { ...state, quiet: undefined };

  /* 2 · collect what filled, order by order; close an order emptied whole. */
  for (const order of [...state.orders]) {
    const nft = new PublicKey(order.nftMint);
    const read = await deps.read(nft);
    const ticks = read === null ? null : ticksOf(read);
    if (read === null || ticks === null) {
      await save({ ...state, orders: state.orders.filter((entry) => entry.nftMint !== order.nftMint) });
      continue;
    }
    const filled = ticks.filter((tick) => tick.filled && !tick.collected);
    const live = ticks.filter((tick) => !tick.collected);
    const closeToo = live.length === filled.length;
    if (!filled.length && live.length > 0) continue;
    let then: Queue = EMPTY_QUEUE;
    for (const tick of filled) {
      const at = levels.indexOf(tick.tickId);
      if (at < 0) continue;
      if (tick.isAsk && at > 0) then = addTo(then, "bid", levels[at - 1]!, tick.proceeds);
      if (!tick.isAsk && at < levels.length - 1) then = addTo(then, "ask", levels[at + 1]!, tick.proceeds);
    }
    const referralToken = referralFor(grid, read);
    const inner: TransactionInstruction[] = [];
    if (filled.length) inner.push(...(await collectInner(client, grid, { nftMint: nft, tickIds: filled.map((tick) => tick.tickId), referralToken })));
    if (closeToo) inner.push(...(await closeInner(client, grid, { nftMint: nft })));
    await save({ ...state, pending: { kind: "collect", nftMint: order.nftMint, tickIds: filled.map((tick) => tick.tickId), close: closeToo, then, signature: null, sentAt: deps.now() } });
    try {
      const signature = await deps.send([gridExecute(grid, inner)], []);
      await save({ ...state, orders: closeToo ? state.orders.filter((entry) => entry.nftMint !== order.nftMint) : state.orders, queue: merge(state.queue, then), pending: null });
      lines.push({ did: "collected", order: order.nftMint, signature });
    } catch (error) {
      if (error instanceof GridSendRefused) {
        await save({ ...state, pending: null });
        lines.push({ did: "refused", order: order.nftMint, why: error.reason });
      } else {
        lines.push({ did: "unknown", order: order.nftMint, why: error instanceof Error ? error.message : String(error) });
        return lines;
      }
    }
  }

  /*
   * 3 · place what waits, a side at a time: on its own side of the price, within the vault's coin. No cap on an order — only a grid approved before then still keeps its order's bound, which its policy holds.
   */
  for (const side of ["ask", "bid"] as const) {
    const mint = side === "ask" ? grid.terms.pool.mintX : grid.terms.pool.mintY;
    const program = side === "ask" ? grid.terms.pool.programX : grid.terms.pool.programY;
    const waiting = Object.entries(state.queue[side])
      .map(([tick, amount]) => ({ id: Number(tick), amount: BigInt(amount) }))
      .filter((tick) => (side === "ask" ? tick.id > tickNow : tick.id < tickNow) && tick.amount > 0n)
      .sort((a, b) => (side === "ask" ? a.id - b.id : b.id - a.id));
    if (!waiting.length) continue;
    /* With no cap, one order rests the first prices the program allows in it; the vault running short of them takes the side off. */
    const caps = grid.terms.caps;
    const bound = caps ? (side === "ask" ? caps.perOrder.x : caps.perOrder.y) : waiting.slice(0, GRID_ORDER_TICKS).reduce((sum, tick) => sum + tick.amount, 0n);
    const free = await balanceOf(client, vaultAccountOf(grid.vault, mint, program));
    /* What the vault can rest: all it holds, less the coin's own transfer fee on the way into the pool. */
    const restable = await withoutTransferFee(client, mint, program, free);
    const byBalance = restable < bound;
    let room = byBalance ? restable : bound;
    const ticks: { id: number; amount: bigint }[] = [];
    for (const tick of waiting.slice(0, GRID_ORDER_TICKS)) {
      if (room <= 0n) break;
      const amount = tick.amount < room ? tick.amount : room;
      ticks.push({ id: tick.id, amount });
      room -= amount;
    }
    if (!ticks.length) {
      lines.push({ did: "nothing", side, why: "the vault holds nothing to place" });
      continue;
    }
    const mintKey = deps.nftMint();
    const build = await placeInner(client, grid, { side, ticks, nftMint: mintKey.publicKey });
    /*
     * What the order takes off the queue: the amounts it rests — or, where the vault's coin ran out before the queue
     * did, the whole side: the vault has given what it had, and what is left of the queue would rest only dust.
     */
    const placed = byBalance ? Object.entries(state.queue[side]).map(([tick, amount]) => ({ id: Number(tick), amount })) : build.ticks.map((tick) => ({ id: tick.id, amount: tick.amount.toString() }));
    await save({ ...state, pending: { kind: "place", nftMint: mintKey.publicKey.toBase58(), side, ticks: placed, signature: null, sentAt: deps.now() } });
    try {
      const signature = await deps.send([gridExecute(grid, build.inner, [mintKey.publicKey])], [mintKey]);
      await save({ ...state, orders: [...state.orders, { nftMint: mintKey.publicKey.toBase58(), side }], queue: takeFrom(state.queue, side, placed), pending: null });
      lines.push({ did: "placed", side, order: mintKey.publicKey.toBase58(), signature });
    } catch (error) {
      if (error instanceof GridSendRefused) {
        await save({ ...state, pending: null });
        lines.push({ did: "refused", side, why: error.reason });
      } else {
        lines.push({ did: "unknown", side, why: error instanceof Error ? error.message : String(error) });
        return lines;
      }
    }
  }
  if (!lines.length) lines.push({ did: "nothing" });
  /* A full round with nothing to do, the price between two levels, marks the grid at rest; anything else clears the mark. */
  if (gap !== null && lines.every((line) => line.did === "nothing")) await save({ ...state, quiet: { gap, at: deps.now() } });
  else if (hadQuiet) await save(state);
  return lines;
}

/** What reaches the pool of `amount` sent from the vault: less the coin's transfer fee, for a Token-2022 coin that has one. */
async function withoutTransferFee(client: DlmmProClient, mint: PublicKey, program: PublicKey, amount: bigint): Promise<bigint> {
  if (amount <= 0n || !program.equals(TOKEN_2022)) return amount;
  const info = await client.connection.getAccountInfo(mint, "confirmed");
  if (!info) return 0n;
  const epoch = (await client.connection.getEpochInfo("confirmed")).epoch;
  return BigInt(calculateTransferFeeExcludedAmount(unpackMint(mint, info, info.owner), BigInt(epoch), new BN(amount.toString())).amount.toString());
}

async function balanceOf(client: DlmmProClient, account: PublicKey): Promise<bigint> {
  const info = await client.connection.getAccountInfo(account, "confirmed");
  return info && info.data.length >= 72 ? Buffer.from(info.data).readBigUInt64LE(64) : 0n;
}

/**
 * Which gap between the grid's levels the price stands in: how many levels lie under it. Null when it stands on
 * a level or within a tick spacing of one — an order there may be filling now, so the round reads it whole.
 */
export function levelGapOf(levels: readonly number[], tick: number, tickSpacing: number): number | null {
  let gap = 0;
  for (const level of levels) {
    if (Math.abs(tick - level) <= Math.max(tickSpacing, 1)) return null;
    if (level < tick) gap += 1;
  }
  return gap;
}

const ticksOf = (read: OrderRead): readonly TickRead[] =>
  read.ticks.map((tick) => ({ tickId: tick.tickId, isAsk: read.side === "ask", filled: tick.state === "filled", collected: tick.state === "collected", proceeds: BigInt(tick.proceedsRaw) }));

/**
 * The referral's account in the fee's coin — when the order names Ryntra's referral, the account can be paid now, and
 * the grid's policy names it; null — the collect names none, and the vault keeps the whole bonus.
 */
export function referralFor(grid: GridAuto, read: OrderRead): PublicKey | null {
  const referral = grid.terms.referral;
  if (!referral || !read.bonus.referralPaid || !read.feeIn || read.referral !== referral.owner.toBase58()) return null;
  const fee = new PublicKey(read.feeIn);
  const program = fee.equals(grid.terms.pool.mintX) ? grid.terms.pool.programX : grid.terms.pool.programY;
  const account = getAssociatedTokenAddressSync(fee, referral.owner, true, program);
  return referral.accounts.some((named) => named.equals(account)) ? account : null;
}
