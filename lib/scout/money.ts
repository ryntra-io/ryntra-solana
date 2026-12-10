/**
 * The Scout with money — her budget under one signature, the paper desk as its brain. She signs once: her day, her trade
 * and her term, any of them (`../mandate/terms.ts` `openCoins`); the agent then buys each coin the Scout takes after she
 * signed, at her trade, into the Scout's own vault of her smart account, and sells it as the Scout leaves it on paper — a
 * stop, half at twice the entry, the volume fading, the clock — every sale's money into her own wallet.
 *
 * Here: her record in the book, the mandate it stands for, and the next order — pure, so every rule has its test.
 *
 * - **Exits before entries.** A sale the desk made of a coin she holds goes first; a buy only when no sale waits.
 * - **One order a minute**, written down before it is sent (`./money.server.ts`): an order on its way is read back from the
 *   chain before anything else.
 * - **Her day is the chain's.** Her buys in the last day never pass her day's cap — the program refuses more anyway.
 * - **A coin is bought once**, and only while the desk's entry is fresh (`SCOUT_MONEY.buyLateMs`): never at a stale price.
 * - **A sale that failed is tried again**, a few times, minutes apart; whatever stays in her vault, her stop takes home.
 *
 * Pure and client-safe. Lamports travel as decimal strings.
 */

import { PublicKey } from "@solana/web3.js";

import type { Mandate } from "../mandate/human.ts";
import { SCOUT_VAULT_INDEX, slippageOfRecord, type MandateTerms } from "../mandate/terms.ts";
import type { ScoutDesk } from "./desk.ts";
import type { PaperPosition } from "./paper.ts";
import { SCOUT_EXIT } from "./rules.ts";

export const SCOUT_MONEY = Object.freeze({
  /** One order a minute — the cron's own. */
  orderEveryMs: 60_000,
  /** A desk's entry older than this is not bought: the price has moved on. */
  buyLateMs: 10 * 60_000,
  /** A sale that failed is tried again this long after, at most `saleTries` times in all. */
  saleRetryMs: 5 * 60_000,
  saleTries: 3,
  /** The least buy, lamports: under it the route costs more than the trade. */
  buyMinLamports: 1_000_000n,
  /** Her trades' slippage, basis points, when she picks none (hers to pick — `slippageOfRecord`). */
  slippageBps: 100,
  /** The orders her record keeps, the newest last. */
  ordersKept: 300,
  /** A coin the desk lost track of: sold once the Scout's own clock is past, with this margin. */
  lostAfterMs: SCOUT_EXIT.maxHoldMs + 30 * 60_000,
});

const DAY_MS = 86_400_000;

export type ScoutOrderStatus = "sent" | "ok" | "failed" | "refused";

export type ScoutOrder = Readonly<{
  /** `b:<mint>:<openedAt>` — the buy of a desk's entry; `s:<mint>:<openedAt>:<saleAt>` — a sale of it. */
  key: string;
  side: "buy" | "sell";
  mint: string;
  at: number;
  amountRaw: string;
  /** A sale's share of what her vault held of the coin, basis points. */
  shareBps?: number;
  status: ScoutOrderStatus;
  signature: string | null;
  validUntilHeight?: number;
  /** What landed: the coin's base units on a buy, lamports of her money on a sale. */
  receivedRaw: string | null;
  reason: string | null;
}>;

/** What her signature stands for, as the book keeps it: public addresses and numbers only. */
export type ScoutMoneyMandate = Readonly<{
  settings: string;
  vault: string;
  policy: string;
  policySeed: string;
  openSalePolicy: string;
  budget: string;
  budgetMint: string;
  perTrade: string;
  perDay: string;
  expiresAt: string;
  /** What her signature moved into the Scout's vault, lamports. */
  fund: string;
  feeWallet?: string;
  /** The slippage her policy holds, basis points as digits, when she picked another than 1 %; absent — 1 %. */
  slippageBps?: string;
}>;

export type ScoutMoneyRow = Readonly<{
  schema: "ryntra.scout.money";
  version: number;
  cluster: "mainnet";
  owner: string;
  status: "working" | "stopped";
  /** Her freeze: no new order. Her stop works under it. */
  frozen?: true;
  /** After her stop something of hers still stands on chain (or its read failed): «Take the rest» stays. */
  rest?: true;
  /** When her budget started, ms: only the desk's entries after it are hers. */
  since: number;
  mandate: ScoutMoneyMandate;
  orders: readonly ScoutOrder[];
  lastOrderAt?: number;
  createdAt: string;
  updatedAt: string;
}>;

export const scoutMoneyKey = (cluster: string, policy: string) => `money:${cluster}:${policy}`;
export const scoutMoneyPrefix = (cluster: string) => `money:${cluster}:`;

const DIGITS = /^\d{1,20}$/;
const isAddress = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  try {
    new PublicKey(value);
    return true;
  } catch {
    return false;
  }
};
const isDigits = (value: unknown): value is string => typeof value === "string" && DIGITS.test(value);

/** A stored value as her record, or null for anything that is not one. */
export function parseScoutMoneyRow(raw: unknown): ScoutMoneyRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<ScoutMoneyRow>;
  const m = r.mandate as Partial<ScoutMoneyMandate> | undefined;
  if (r.schema !== "ryntra.scout.money" || r.cluster !== "mainnet" || !Number.isInteger(r.version) || !isAddress(r.owner)) return null;
  if (r.status !== "working" && r.status !== "stopped") return null;
  if (!Number.isFinite(r.since) || !Array.isArray(r.orders) || !m) return null;
  for (const field of ["settings", "vault", "policy", "openSalePolicy", "budget", "budgetMint"] as const) if (!isAddress(m[field])) return null;
  for (const field of ["policySeed", "perTrade", "perDay", "expiresAt", "fund"] as const) if (!isDigits(m[field])) return null;
  if (m.feeWallet !== undefined && !isAddress(m.feeWallet)) return null;
  if (slippageOfRecord(m) === null) return null;
  return r as ScoutMoneyRow;
}

/** The mandate her record stands for, as the agent's signer and the chain judge it. */
export function scoutMandateOf(row: Pick<ScoutMoneyRow, "owner" | "mandate">, agent: PublicKey): Mandate {
  const m = row.mandate;
  const terms: MandateTerms = {
    human: new PublicKey(row.owner),
    agent,
    budgetMint: new PublicKey(m.budgetMint),
    perTrade: BigInt(m.perTrade),
    perDay: BigInt(m.perDay),
    slippageBps: slippageOfRecord(m) ?? SCOUT_MONEY.slippageBps,
    expiresAt: BigInt(m.expiresAt),
    venue: { kind: "jupiter" },
    openCoins: { vaultIndex: SCOUT_VAULT_INDEX },
    ...(m.feeWallet ? { feeWallet: new PublicKey(m.feeWallet) } : {}),
  };
  return {
    cluster: "mainnet",
    terms,
    settings: new PublicKey(m.settings),
    vault: new PublicKey(m.vault),
    policy: new PublicKey(m.policy),
    policySeed: BigInt(m.policySeed),
    budgetAccount: new PublicKey(m.budget),
    openSalePolicy: new PublicKey(m.openSalePolicy),
  };
}

/** Her record as a new budget writes it. */
export function scoutRowOf(input: Readonly<{ owner: string; mandate: Mandate; fund: bigint; nowMs: number }>): ScoutMoneyRow {
  const { mandate } = input;
  const iso = new Date(input.nowMs).toISOString();
  return {
    schema: "ryntra.scout.money",
    version: 1,
    cluster: "mainnet",
    owner: input.owner,
    status: "working",
    since: input.nowMs,
    mandate: {
      settings: mandate.settings.toBase58(),
      vault: mandate.vault.toBase58(),
      policy: mandate.policy.toBase58(),
      policySeed: mandate.policySeed.toString(),
      openSalePolicy: mandate.openSalePolicy!.toBase58(),
      budget: mandate.budgetAccount.toBase58(),
      budgetMint: mandate.terms.budgetMint.toBase58(),
      perTrade: mandate.terms.perTrade.toString(),
      perDay: mandate.terms.perDay.toString(),
      expiresAt: mandate.terms.expiresAt.toString(),
      fund: input.fund.toString(),
      ...(mandate.terms.feeWallet ? { feeWallet: mandate.terms.feeWallet.toBase58() } : {}),
      ...(mandate.terms.slippageBps !== SCOUT_MONEY.slippageBps ? { slippageBps: String(mandate.terms.slippageBps) } : {}),
    },
    orders: [],
    createdAt: iso,
    updatedAt: iso,
  };
}

export const buyKey = (position: Pick<PaperPosition, "mint" | "openedAt">) => `b:${position.mint}:${position.openedAt}`;
export const saleKey = (position: Pick<PaperPosition, "mint" | "openedAt">, saleAt: number | "lost") => `s:${position.mint}:${position.openedAt}:${saleAt}`;

/** The order on its way, if any: the one thing a turn does before anything else is read it back. */
export const unsettledOrder = (row: Pick<ScoutMoneyRow, "orders">): ScoutOrder | null => row.orders.find((order) => order.status === "sent" && order.signature !== null) ?? null;

/** Whether a new order may go now: one a minute. */
export const orderDue = (row: Pick<ScoutMoneyRow, "lastOrderAt">, nowMs: number): boolean => row.lastOrderAt === undefined || nowMs - row.lastOrderAt >= SCOUT_MONEY.orderEveryMs;

/** Her buys in the last day, lamports — sent or landed: what her day's cap has left counts them all. */
export function daySpent(row: Pick<ScoutMoneyRow, "orders">, nowMs: number): bigint {
  return row.orders.reduce((total, order) => (order.side === "buy" && (order.status === "ok" || order.status === "sent") && nowMs - order.at < DAY_MS ? total + BigInt(order.amountRaw) : total), 0n);
}

/** What her day's cap has left now. */
export function dayRoom(row: Pick<ScoutMoneyRow, "orders" | "mandate">, nowMs: number): bigint {
  const left = BigInt(row.mandate.perDay) - daySpent(row, nowMs);
  return left > 0n ? left : 0n;
}

/** The next order of her budget, or none: a sale of a coin she holds, else a buy of the desk's fresh entry. */
export type ScoutStep =
  | Readonly<{ kind: "sell"; key: string; mint: string; /** Of what her vault holds of the coin. */ shareBps: number; reason: string }>
  | Readonly<{ kind: "buy"; key: string; mint: string; symbol: string; amount: bigint }>;

/** The orders of one key, the newest last. */
const ordersOf = (row: Pick<ScoutMoneyRow, "orders">, key: string) => row.orders.filter((order) => order.key === key);

/** Whether a sale of this key is still to make now: never landed, tried fewer than `saleTries` times, the last a while ago. */
function saleDue(row: Pick<ScoutMoneyRow, "orders">, key: string, nowMs: number): boolean {
  const tries = ordersOf(row, key);
  if (tries.some((order) => order.status === "ok" || order.status === "sent")) return false;
  if (tries.length >= SCOUT_MONEY.saleTries) return false;
  const last = tries.at(-1);
  return !last || nowMs - last.at >= SCOUT_MONEY.saleRetryMs;
}

/**
 * The next order — exits first. For each coin she bought (a landed buy), each sale the desk made of that entry, in order:
 * half of what her vault holds at twice the entry, everything at the stop, the fade, the clock or an unread price. A coin
 * the desk no longer shows is sold whole once the Scout's own clock is past. Then a buy: the desk's newest open entry taken
 * after she started, still fresh, never bought before — at her trade, within what her day has left.
 */
export function nextScoutStep(row: ScoutMoneyRow, desk: Pick<ScoutDesk, "open" | "closed">, nowMs: number): ScoutStep | null {
  if (row.status !== "working") return null;
  const positions = new Map<string, PaperPosition>();
  for (const position of [...desk.open, ...desk.closed]) positions.set(buyKey(position), position);
  const landed = row.orders.filter((order) => order.side === "buy" && order.status === "ok");
  for (const buy of landed) {
    const position = positions.get(buy.key);
    if (!position) {
      const openedAt = Number(buy.key.split(":")[2]);
      const lost = saleKey({ mint: buy.mint, openedAt }, "lost");
      if (Number.isFinite(openedAt) && nowMs - openedAt >= SCOUT_MONEY.lostAfterMs && saleDue(row, lost, nowMs)) return { kind: "sell", key: lost, mint: buy.mint, shareBps: 10_000, reason: "time" };
      continue;
    }
    for (const sale of [...position.sales].sort((a, b) => a.at - b.at)) {
      if (sale.at < buy.at) continue;
      const key = saleKey(position, sale.at);
      if (!saleDue(row, key, nowMs)) continue;
      return { kind: "sell", key, mint: position.mint, shareBps: sale.reason === "half" ? 5_000 : 10_000, reason: sale.reason };
    }
  }
  const room = dayRoom(row, nowMs);
  const perTrade = BigInt(row.mandate.perTrade);
  const amount = perTrade < room ? perTrade : room;
  if (amount < SCOUT_MONEY.buyMinLamports) return null;
  if (nowMs >= Number(BigInt(row.mandate.expiresAt) * 1000n)) return null;
  const fresh = desk.open
    .filter((position) => position.closedAt === null && position.openedAt >= row.since && nowMs - position.openedAt <= SCOUT_MONEY.buyLateMs && ordersOf(row, buyKey(position)).length === 0)
    .sort((a, b) => b.openedAt - a.openedAt);
  const entry = fresh[0];
  return entry ? { kind: "buy", key: buyKey(entry), mint: entry.mint, symbol: entry.symbol, amount } : null;
}

/** Her orders with these added — the newest last, at most `ordersKept`. */
export function withOrders(row: ScoutMoneyRow, orders: readonly ScoutOrder[], nowIso: string): ScoutMoneyRow {
  const all = [...row.orders, ...orders];
  return { ...row, orders: all.slice(Math.max(0, all.length - SCOUT_MONEY.ordersKept)), updatedAt: nowIso };
}

/** What her budget did, as her screen shows it: lamports spent and brought back, coins held. */
export type ScoutMoneyView = Readonly<{
  policy: string;
  status: ScoutMoneyRow["status"];
  frozen: boolean;
  rest: boolean;
  perDay: string;
  perTrade: string;
  expiresAt: string;
  fund: string;
  spent: string;
  back: string;
  bought: number;
  /** The coins her vault holds now by the book: bought and not yet sold whole. */
  holding: readonly string[];
  /** The key of each buy that landed (`buyKey`): the screen lists these entries of the desk, and counts them. */
  buys: readonly string[];
}>;

export function scoutMoneyView(row: ScoutMoneyRow): ScoutMoneyView {
  let spent = 0n;
  let back = 0n;
  const held = new Set<string>();
  for (const order of row.orders) {
    if (order.status !== "ok") continue;
    if (order.side === "buy") {
      spent += BigInt(order.amountRaw);
      held.add(order.mint);
    } else {
      back += order.receivedRaw && DIGITS.test(order.receivedRaw) ? BigInt(order.receivedRaw) : 0n;
      if ((order.shareBps ?? 10_000) >= 10_000) held.delete(order.mint);
    }
  }
  return {
    policy: row.mandate.policy,
    status: row.status,
    frozen: row.frozen === true,
    rest: row.rest === true,
    perDay: row.mandate.perDay,
    perTrade: row.mandate.perTrade,
    expiresAt: row.mandate.expiresAt,
    fund: row.mandate.fund,
    spent: spent.toString(),
    back: back.toString(),
    bought: row.orders.filter((order) => order.side === "buy" && order.status === "ok").length,
    holding: [...held],
    buys: row.orders.filter((order) => order.side === "buy" && order.status === "ok").map((order) => order.key),
  };
}
