/**
 * Tokenized stocks and ETFs through DFlow's market makers — the lane the terminal asks first for a stock against USDC,
 * beside its own swap engine and never inside it: the engine's route through pools (DFlow's and Jupiter's) stays the
 * fallback and every exit, untouched. What the lane does, in the order a trade goes:
 *
 * 1. **price** (`equitiesCandidate`) — DFlow's order for the person's wallet (a market maker quotes a taker: asked
 *    without a wallet DFlow answers with the pools' price), read for its price only, with Ryntra's fee in it, and held
 *    against the engine's own best by what the person gets for what she pays (`../sunrise/compete.ts`). The lane wins
 *    only where it pays her more after every fee;
 * 2. **order** (`equitiesOrder`) — the same order through the gate (`./gate.ts`: the bytes, then the effects of their
 *    simulation and the order program's own events), kept in the book under the hash of the message she signs;
 * 3. **send** (`equitiesExecute`) — her signed bytes, only where their message is one the book holds and her signature
 *    is on it, handed exactly as signed to where DFlow's answer said: its submit endpoint («the endpoint accepts only
 *    the transaction `/order` returned, plus the user's signature») or the deployment's own node;
 * 4. **status** (`equitiesStatus`) — an order filled in its own transaction is read from the chain; one that fills
 *    later from DFlow's `/order-status` and the chain (`./status.ts`).
 *
 * **When it takes part.** With DFlow's key in the server's environment (the spot lane's own, `RYNTRA_DFLOW_API_KEY`),
 * at once — open is the code's own state, `RYNTRA_DFLOW_EQUITIES=closed` is the emergency switch and removes this lane
 * alone. Inside the market makers' hours (`./hours.ts`), for a mint DFlow's `/equities` lists — the mint the person
 * opened, never «the first» of a ticker. Nobody is turned away by where a request comes from: the partner's own terms
 * are written in Ryntra's Terms, not in this code.
 *
 * **When it steps aside.** Outside the hours, for a pair it does not trade, on any refusal of DFlow's, on an answer
 * that is a route through pools, on an answer the gate does not pass, or a worse price: the same quiet «no candidate».
 * The person trades on the engine's route as before; nobody is stopped and no screen says why.
 *
 * **What cannot be proven before a trade, and what holds instead.**
 * - A fill in the same transaction: its simulation (signatures not verified) proves every effect on the chain as it
 *   stands now; it cannot prove that the market maker will co-sign («last look») — if it does not, DFlow says so and
 *   nothing was submitted; nor the chain a few seconds on — there the program reverts a fill below the order's terms.
 * - An order that fills later: the simulation proves the escrow — what it holds, who is refunded, who receives, the
 *   price, the fee account and rate, the last slot it may fill at. It cannot prove that the maker fills it. If it does
 *   not, the input returns to her: the order names her as the refunded wallet, and after its last slot anybody may
 *   close it. She cannot cancel it meanwhile — the order's facts say so before she signs (`settles`).
 *
 * **One order at a time.** DFlow: «Once a signature has been submitted, request a new order for the same trade only
 * after that signature is confirmed, failed, or past `lastValidBlockHeight`, because a late landing and a second order
 * would both execute.» A person with an order of the same pair on its way is told so in one line, and gets no new one.
 *
 * **The fee.** The table's rate for the issuer's stock (`lib/core/fee-policy.ts`), less the person's own discount, in
 * USDC — the input of a buy, the output of a sell — into the fee wallet's USDC account, which must exist and not be
 * frozen («the fill still executes and no fee is charged» otherwise): the lane reads it and takes no part without it.
 */

import { createHash } from "node:crypto";

import { getBase58Decoder } from "@solana/kit";
import { PublicKey } from "@solana/web3.js";

import { associatedTokenAccount } from "../../../attribution/ata.ts";
import { feeWalletOf } from "../../../attribution/registry.ts";
import { getGuardRuntime } from "../../../guard/runtime.ts";
import type { GuardStore } from "../../../guard/store.ts";
import {
  fetchDFlowEquities,
  fetchDFlowEquityOrder,
  fetchDFlowOrderStatus,
  resolveDFlowEquitiesEndpoint,
  submitDFlowEquityTransaction,
  type DFlowEquitiesEndpoint,
  type DFlowEquity,
  type DFlowEquityOrder,
} from "../../../solana/dflow.ts";
import { ed25519Valid } from "../../../solana/limits/trigger-tx.ts";
import { decodeCanonicalWireBase64, decodeSwapWire } from "../../../solana/swap-wire.ts";
import { FEE_POLICY_V2, FEE_RATES_BPS, USDC_MINT, discountedFeeBps, type FeeFlow } from "../../fee-policy.ts";
import { readRefereeDiscountBps } from "../../referee-discount.ts";
import { bestRoute, edgeBps, type RouteCandidate } from "../sunrise/compete.ts";
import { tokenAccountOf } from "../sunrise/gate.ts";
import { equityBytesVerdict, equityEffectsVerdict, type EquityAsk, type EquityTicket } from "./gate.ts";
import { equitiesRpc, simulateEquityOrder, type EquitiesRpc } from "./gate.server.ts";
import { rfqOpenAt } from "./hours.ts";
import { rfqEventsOf } from "./rfq-program.ts";
import { closedStandOf, escrowStandOf, fillEventOf, fillStandOf, shortfallOf, type EquityOrderLine, type EquityStand } from "./status.ts";

type Env = Readonly<Record<string, string | undefined>>;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RAW = /^[1-9]\d{0,38}$/;
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** DFlow's list of equities is read again after this long. */
const LIST_TTL_MS = 10 * 60_000;
/** The fee account is read again after this long; a failed read is not kept. */
const FEE_ACCOUNT_TTL_MS = 5 * 60_000;
/** A key DFlow does not serve equities to is left alone for this long. */
const NOT_ENABLED_MS = 10 * 60_000;
/** A price for the same wallet, pair and amount is asked of DFlow at most this often: each ask reaches the market makers. */
const PRICE_TTL_MS = 4_000;
/**
 * How long the ticket lets the wallet open on an order's bytes. DFlow states no life for a quote filled at once; a
 * maker «answers within 8 seconds» of a submission and an order's own deadline is «60 seconds after the quote by
 * default» — the bytes are offered for less than half of that.
 */
const ORDER_OFFER_MS = 25_000;
/** How long an order that fills later may take, for the ticket's patience: the deadline above, and its close after. */
const ESCROW_FILLS_WITHIN_MS = 60_000;
/** How long after a blockhash is first read as gone an unseen transaction is said to be over. */
const EXPIRY_SETTLES_MS = 5_000;
/** Solana's slot, for an estimate only. */
const SLOT_MS = 400;
/**
 * How long an order's opening transaction can still land after the order was built: its blockhash lives some 150
 * blocks, about a minute; past this, an order not seen on the chain never will be.
 */
const LANDING_HOLDS_MS = 120_000;
/** The transactions that closed an order are read at most this many at once. */
const CLOSING_READS = 5;

export const EQUITIES_VENUE = "equities" as const;

export type EquitiesDeps = Readonly<{
  env?: Env;
  /** DFlow's endpoints for a test; `undefined` reads the environment, `null` is no lane. */
  endpoint?: DFlowEquitiesEndpoint | null;
  fetchImpl?: typeof fetch;
  rpc?: EquitiesRpc;
  store?: GuardStore;
  now?: () => number;
}>;

type Lane = Readonly<{ endpoint: DFlowEquitiesEndpoint; fetchImpl?: typeof fetch }>;

let notEnabledUntil = 0;

const nowOf = (deps: EquitiesDeps) => (deps.now ?? Date.now)();
const rpcOf = (deps: EquitiesDeps) => deps.rpc ?? equitiesRpc();
const storeOf = (deps: EquitiesDeps) => deps.store ?? getGuardRuntime().store;

/** The lane where it takes part: DFlow's key in the environment and no emergency switch. Null — not there at all. */
export function equitiesLaneOf(deps: EquitiesDeps = {}): Lane | null {
  const endpoint = deps.endpoint === undefined ? resolveDFlowEquitiesEndpoint(deps.env ?? process.env) : deps.endpoint;
  if (!endpoint || nowOf(deps) < notEnabledUntil) return null;
  return { endpoint, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) };
}

/** For tests: what the module keeps between calls is let go. */
export function resetEquitiesLane(): void {
  notEnabledUntil = 0;
  listKept = null;
  feeAccountKept = null;
  prices.clear();
}

/* ------------------------------------------------------------------ which mints DFlow trades */

let listKept: Readonly<{ at: number; by: DFlowEquitiesEndpoint; equities: readonly DFlowEquity[]; byMint: ReadonlyMap<string, DFlowEquity> }> | null = null;

/** DFlow's equities, read at most every ten minutes; null — not read. The last good list stands while a read fails. */
export async function equitiesListed(lane: Lane, now: number): Promise<ReadonlyMap<string, DFlowEquity> | null> {
  if (listKept && listKept.by === lane.endpoint && now - listKept.at < LIST_TTL_MS) return listKept.byMint;
  const read = await fetchDFlowEquities(lane.endpoint, { fetchImpl: lane.fetchImpl }).catch(() => null);
  if (!read?.ok) {
    if (read?.code === "NOT_ENABLED") notEnabledUntil = now + NOT_ENABLED_MS;
    return listKept && listKept.by === lane.endpoint ? listKept.byMint : null;
  }
  listKept = { at: now, by: lane.endpoint, equities: read.equities, byMint: new Map(read.equities.map((equity) => [equity.mint, equity])) };
  return listKept.byMint;
}

/** Every mint DFlow lists for a ticker, one per issuer — all of them, in the list's order; never one chosen here. */
export function mintsOfTicker(equities: Iterable<DFlowEquity>, ticker: string): readonly DFlowEquity[] {
  const wanted = ticker.trim().toUpperCase();
  return [...equities].filter((equity) => equity.ticker === wanted);
}

export type EquityPair = Readonly<{ side: "buy" | "sell"; equity: DFlowEquity }>;

/**
 * The pair as this lane takes it: a mint DFlow lists against USDC, either way — the pair DFlow trades directly
 * («USDC to or from an equity mint»). Another coin against a stock «the order endpoint routes through USDC»: that
 * route's swap leg is the pools' business, so it stays on the engine's own route, which asks DFlow first too.
 */
export async function equityPair(lane: Lane, inputMint: string, outputMint: string, now: number): Promise<EquityPair | null> {
  const side = inputMint === USDC_MINT ? "buy" : outputMint === USDC_MINT ? "sell" : null;
  if (!side) return null;
  const listed = await equitiesListed(lane, now);
  const equity = listed?.get(side === "buy" ? outputMint : inputMint);
  return equity ? { side, equity } : null;
}

/* ------------------------------------------------------------------ the fee */

const PROVIDER_FLOWS: Readonly<Record<string, FeeFlow>> = { xstocks: "XSTOCK", backpack: "BACKPACK", ondo: "ONDO", prestocks: "PRESTOCK" };

/** The table's rate for an issuer's stock; an issuer the table does not name pays the standard rate every stock pays. */
export function equityFeeBps(provider: string): number {
  const flow = PROVIDER_FLOWS[provider];
  return flow ? FEE_POLICY_V2[flow].bps : FEE_RATES_BPS.standard;
}

let feeAccountKept: Readonly<{ at: number; owner: string; account: string; ready: boolean }> | null = null;

/**
 * Ryntra's fee account for this lane: the stocks fee wallet's USDC account, and whether the chain shows it as a live
 * token account of that wallet now. «If the account is missing, frozen, or holds another mint, the fill still executes
 * and no fee is charged» — so without it the lane takes no part. Read at most every five minutes; never created here.
 */
export async function equityFeeAccount(deps: EquitiesDeps = {}): Promise<Readonly<{ owner: string; account: string; ready: boolean }> | null> {
  const owner = feeWalletOf("stocks");
  if (!owner) return null;
  const now = nowOf(deps);
  if (feeAccountKept && feeAccountKept.owner === owner && now - feeAccountKept.at < FEE_ACCOUNT_TTL_MS) return feeAccountKept;
  const account = await associatedTokenAccount(owner, USDC_MINT);
  try {
    const [entry] = await rpcOf(deps).accounts([account]);
    const encoded = entry ? (Array.isArray(entry.data) ? entry.data[0] : entry.data) : null;
    const data = encoded ? new Uint8Array(Buffer.from(String(encoded), "base64")) : null;
    const view = entry && data ? tokenAccountOf({ owner: entry.owner, lamports: BigInt(entry.lamports), data }) : null;
    const ready = Boolean(entry && data && entry.owner === TOKEN_PROGRAM && view && view.mint === USDC_MINT && view.owner === owner && data[108] === 1);
    feeAccountKept = { at: now, owner, account, ready };
    return feeAccountKept;
  } catch {
    return null;
  }
}

type FeeTerms = Readonly<{ bps: number; account: string; owner: string; mode: "inputMint" | "outputMint" }>;

async function feeTermsOf(pair: EquityPair, person: string, deps: EquitiesDeps): Promise<FeeTerms | null> {
  const account = await equityFeeAccount(deps);
  if (!account?.ready) return null;
  const discount = await readRefereeDiscountBps(storeOf(deps), person, { env: deps.env }).catch(() => 0);
  return { bps: discountedFeeBps(equityFeeBps(pair.equity.provider), discount), account: account.account, owner: account.owner, mode: pair.side === "buy" ? "inputMint" : "outputMint" };
}

const askOf = (input: EquitiesTradeInput, person: string, fee: FeeTerms): EquityAsk => ({
  person,
  inputMint: input.inputMint,
  outputMint: input.outputMint,
  amountRaw: input.amountRaw,
  fee: fee.bps > 0 ? { bps: fee.bps, account: fee.account, owner: fee.owner, mint: USDC_MINT } : { bps: 0, account: null, owner: null, mint: null },
});

const ticketOf = (order: DFlowEquityOrder, fee: FeeTerms): EquityTicket => ({ kind: order.kind as EquityTicket["kind"], inAmountRaw: order.inAmountRaw, minOutRaw: order.minOutRaw, feeMode: fee.bps > 0 ? fee.mode : null });

/* ------------------------------------------------------------------ whether the lane is asked at all */

export type EquitiesTradeInput = Readonly<{ inputMint: string; outputMint: string; amountRaw: string }>;

/** Why the lane is not asked for a trade; null — it is. Each is the same quiet step aside to the person. */
export type LaneAside = "OFF" | "HOURS" | "PAIR" | "FEE_ACCOUNT" | "BAD_REQUEST";

type Asked = Readonly<{ lane: Lane; pair: EquityPair; fee: FeeTerms }>;

/**
 * The route's choice before DFlow is asked: the lane is there, inside the market makers' hours, for a pair it trades, with the fee account in place. Pure of any call to DFlow but the cached list.
 */
export async function laneAsked(input: EquitiesTradeInput, person: string, deps: EquitiesDeps = {}): Promise<Asked | Readonly<{ aside: LaneAside }>> {
  const lane = equitiesLaneOf(deps);
  if (!lane) return { aside: "OFF" };
  if (!ADDRESS.test(person) || !RAW.test(input.amountRaw) || !ADDRESS.test(input.inputMint) || !ADDRESS.test(input.outputMint)) return { aside: "BAD_REQUEST" };
  const now = nowOf(deps);
  if (!rfqOpenAt(now)) return { aside: "HOURS" };
  const pair = await equityPair(lane, input.inputMint, input.outputMint, now);
  if (!pair) return { aside: "PAIR" };
  const fee = await feeTermsOf(pair, person, deps);
  if (!fee) return { aside: "FEE_ACCOUNT" };
  return { lane, pair, fee };
}

/* ------------------------------------------------------------------ 1. price */

/** How an order settles, as codes and figures for the ticket: at once, or placed now and filled later. */
export type EquitySettles =
  | Readonly<{ mode: "now" }>
  | Readonly<{
      mode: "later";
      /** The person cannot cancel the order while it waits («The user cannot cancel it»). */
      cancellable: false;
      /** What is not filled comes back to her wallet («If it is not filled, the input is returned»). */
      unfilled: "returned";
      /** The last slot a market maker may fill it at, and about how long that is from now; null — not read. */
      fillBySlot: string | null;
      fillWithinMs: number | null;
    }>;

export type EquitiesCandidate = Readonly<{
  candidate: Readonly<{ venue: typeof EQUITIES_VENUE; inRaw: string; outRaw: string }>;
  /** Whether the market makers pay the person more than the engine's own route — and by how much, basis points. */
  wins: boolean;
  edgeBps: number | null;
  feeBps: number;
  midPriceUsd: null;
  midPriceAt: null;
  expiresAt: null;
  estimatedDurationMs: number | null;
  /** Whether this price settles at once or later — the order's own facts follow with its bytes. */
  settles: "now" | "later";
}>;

const prices = new Map<string, Readonly<{ at: number; order: DFlowEquityOrder | null }>>();

async function pricedOrder(asked: Asked, input: EquitiesTradeInput, person: string, deps: EquitiesDeps, fresh: boolean): Promise<DFlowEquityOrder | null> {
  const now = nowOf(deps);
  const key = `${person}|${input.inputMint}|${input.outputMint}|${input.amountRaw}|${asked.fee.bps}`;
  const kept = prices.get(key);
  if (!fresh && kept && now - kept.at < PRICE_TTL_MS) return kept.order;
  const answer = await fetchDFlowEquityOrder(
    { inputMint: input.inputMint, outputMint: input.outputMint, amountRaw: input.amountRaw, taker: person, fee: asked.fee.bps > 0 ? { bps: asked.fee.bps, account: asked.fee.account, mode: asked.fee.mode } : null },
    asked.lane.endpoint,
    { fetchImpl: asked.lane.fetchImpl },
  ).catch(() => null);
  if (answer && !answer.ok && answer.code === "NOT_ENABLED") notEnabledUntil = now + NOT_ENABLED_MS;
  /* A route through pools is no answer of a market maker's: that price is the spot lane's own. */
  const order = answer?.ok && answer.order.kind !== "pools" ? answer.order : null;
  if (prices.size > 500) prices.clear();
  prices.set(key, { at: now, order });
  return order;
}

/**
 * The market makers' price for the trade against the engine's own (`engine` — its quote's amounts; null — the engine
 * has none). Null — the lane takes no part: no wallet yet, not asked (`laneAsked`), no market maker's answer, bytes the
 * gate would refuse, or any refusal of DFlow's.
 */
export async function equitiesCandidate(
  input: EquitiesTradeInput & Readonly<{ person: string | null }>,
  engine: Readonly<{ inRaw: string; outRaw: string }> | null,
  deps: EquitiesDeps = {},
): Promise<EquitiesCandidate | null> {
  if (!input.person) return null;
  const asked = await laneAsked(input, input.person, deps);
  if ("aside" in asked) return null;
  const order = await pricedOrder(asked, input, input.person, deps, false);
  if (!order) return null;
  /* A price is shown only where its order's bytes read as an order the gate takes. */
  const bytes = equityBytesVerdict(order.transactionBase64, askOf(input, input.person, asked.fee), ticketOf(order, asked.fee));
  if (!bytes.ok) return null;
  /*
   * The route is chosen on what the bytes hold DFlow to, never on its word alone: a fill at once — no more than its
   * own price gives her; one that fills later — the least the gate lets its order give.
   */
  const held = bytes.wholeFillRaw ?? order.minOutRaw;
  const sure = BigInt(held) < BigInt(order.outAmountRaw) ? held : order.outAmountRaw;
  const mine: RouteCandidate = { venue: "sunrise", inRaw: order.inAmountRaw, outRaw: sure };
  const theirs: RouteCandidate | null = engine ? { venue: "engine", inRaw: engine.inRaw, outRaw: engine.outRaw } : null;
  const wins = bestRoute(theirs, mine) === mine;
  return {
    candidate: { venue: EQUITIES_VENUE, inRaw: order.inAmountRaw, outRaw: bytes.mode === "sync" ? sure : order.outAmountRaw },
    wins,
    edgeBps: wins ? edgeBps(mine, theirs) : null,
    feeBps: asked.fee.bps,
    midPriceUsd: null,
    midPriceAt: null,
    expiresAt: null,
    estimatedDurationMs: order.kind === "rfq-async" ? ESCROW_FILLS_WITHIN_MS : null,
    settles: order.kind === "rfq-async" ? "later" : "now",
  };
}

/* ------------------------------------------------------------------ the book */

export type EquityOrderRow = Readonly<{
  v: 1;
  key: string;
  person: string;
  inputMint: string;
  outputMint: string;
  /** What the person typed, what the order spends at most, what it gives, and the least it may give — raw. */
  askedRaw: string;
  paidRaw: string;
  getRaw: string;
  leastRaw: string;
  feeBps: number;
  feeAccount: string | null;
  ticker: string | null;
  provider: string;
  mode: "sync" | "async";
  /** Where the signed bytes go, as DFlow's answer said: its submit endpoint, or the deployment's own node. */
  through: "dflow" | "node";
  program: string;
  maker: string;
  order: string;
  accounts: readonly string[];
  blockhash: string;
  lastValidBlockHeight: string | null;
  lastFillableSlot: string | null;
  createdAt: number;
  /** The person's signed bytes and her signature — the transaction's id — kept before they go. */
  signed: string | null;
  signature: string | null;
  /** Whether the signed bytes were handed on: `no` — not yet; `maybe` — handed, the answer not known; `yes`. */
  relayed: "no" | "maybe" | "yes";
  /**
   * How many times the signed bytes were handed on. Each hand-over is first claimed under its number
   * (`relay:<key>:<n>`), so two reads of the status at once never hand the same bytes on twice.
   */
  relays: number;
  /** When its blockhash was first read as gone with the transaction not seen; null — never. */
  deadAt: number | null;
  /** What was last known of it; null — not sent yet. `end` — over with no trade, by this code. */
  sent: Readonly<{ at: number; status: string; done: boolean; orders: readonly EquityOrderLine[]; end: string | null }> | null;
  /** A fill that delivered less than the ticket's least for the part that filled, raw: kept for the record. */
  shortRaw: string | null;
}>;

/**
 * The way back from a wallet's address to its orders: one row per order she signed and that is not over yet,
 * `person:<address>:<key>`, written when she signs and removed when the order ends. An order she was only shown is
 * never in it, and no order on its way is ever pushed out by a newer one — each has a row of its own, so two signatures
 * at once never overwrite each other's.
 */
type PersonRow = Readonly<{ v: 1; key: string; at: number }>;
/** A hand-over of the signed bytes, claimed before it is made: `relay:<key>:<n>`. */
type RelayClaim = Readonly<{ v: 1; at: number }>;

const BOOK = "dflowEquityOrders" as const;
const ordersOf = (deps: EquitiesDeps) => storeOf(deps).collection<EquityOrderRow>(BOOK);
const peopleOf = (deps: EquitiesDeps) => storeOf(deps).collection<PersonRow>(BOOK);
const claimsOf = (deps: EquitiesDeps) => storeOf(deps).collection<RelayClaim>(BOOK);
const personPrefix = (person: string) => `person:${person}:`;
const personKey = (person: string, key: string) => `${personPrefix(person)}${key}`;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export type EquitiesFailure = Readonly<{ ok: false; code: string; reason: string }>;
const fail = (code: string, reason: string): EquitiesFailure => ({ ok: false, code, reason });

/** A wallet's signed orders that are not over, newest first. */
async function latestOf(person: string, deps: EquitiesDeps): Promise<readonly EquityOrderRow[]> {
  const pointers = await peopleOf(deps).valuesWithPrefix(personPrefix(person));
  const keys = [...new Set(pointers.filter((pointer) => pointer?.v === 1 && typeof pointer.key === "string").map((pointer) => pointer.key))];
  const rows = await Promise.all(keys.map((key) => ordersOf(deps).get(key)));
  return rows.filter((row): row is EquityOrderRow => Boolean(row && row.v === 1 && row.person === person)).sort((a, b) => b.createdAt - a.createdAt);
}

/** The order is over: it leaves its wallet's open orders. A failed removal leaves a row whose order reads as over. */
const unlist = (row: EquityOrderRow, deps: EquitiesDeps) => peopleOf(deps).delete(personKey(row.person, row.key)).catch(() => undefined);

const onItsWay = (row: EquityOrderRow): boolean => row.signed !== null && !row.sent?.done;

/* ------------------------------------------------------------------ 2. order */

export type EquitiesOrderAnswer = Readonly<{
  ok: true;
  key: string;
  /** The bytes the person's wallet signs, exactly as DFlow built them: a version-1 transaction. */
  transactionBase64: string;
  youPayRaw: string;
  youGetRaw: string;
  feeBps: number;
  expiresAt: string;
  estimatedDurationMs: number | null;
  filledInTransaction: boolean;
  programs: readonly string[];
  settles: EquitySettles;
}>;

/** The person's order: DFlow's answer for her wallet, through the gate; nothing is signed or sent here. */
export async function equitiesOrder(input: EquitiesTradeInput & Readonly<{ person: string }>, deps: EquitiesDeps = {}): Promise<EquitiesOrderAnswer | EquitiesFailure> {
  const asked = await laneAsked(input, input.person, deps);
  if ("aside" in asked) return fail(`EQUITIES_${asked.aside}`, "This route is not here now.");
  /*
   * An earlier order of this pair whose transaction is still on its way to the chain is let land first, so the same
   * money is never signed into two orders at once — for no longer than its blockhash can carry it. One already on the
   * chain, waiting for its fill, holds nothing back: its money is in its own account.
   */
  for (const earlier of await latestOf(input.person, deps)) {
    if (!onItsWay(earlier) || earlier.inputMint !== input.inputMint || earlier.outputMint !== input.outputMint) continue;
    if (nowOf(deps) - earlier.createdAt >= LANDING_HOLDS_MS) continue;
    const stands = await equitiesStatus({ key: earlier.key }, deps).catch(() => null);
    const landing = !stands || (stands.ok && !stands.done && !stands.orders.some((line) => line.status === "OPEN"));
    if (landing) return fail("EQUITIES_IN_FLIGHT", "An earlier order of this pair is still on its way.");
  }
  const order = await pricedOrder(asked, input, input.person, deps, true);
  if (!order) return fail("EQUITIES_NO_QUOTE", "No price from this route now.");
  const ask = askOf(input, input.person, asked.fee);
  const ticket = ticketOf(order, asked.fee);
  const bytes = equityBytesVerdict(order.transactionBase64, ask, ticket);
  if (!bytes.ok) return fail(`EQUITIES_${bytes.code}`, bytes.reason);
  const rpc = rpcOf(deps);
  const simulated = await simulateEquityOrder(order.transactionBase64!, bytes.accounts, rpc);
  if (!simulated.ok) return fail("EQUITIES_SIMULATION", simulated.reason);
  const verdict = equityEffectsVerdict({ accounts: simulated.accounts, inner: simulated.inner, ask, ticket, bytes });
  if (!verdict.ok) return fail(`EQUITIES_${verdict.code}`, verdict.reason);
  const effects = verdict.effects;

  const now = nowOf(deps);
  let settles: EquitySettles = { mode: "now" };
  if (effects.mode === "async") {
    const slot = await rpc.slot().catch(() => null);
    const left = slot !== null && effects.lastFillableSlot !== null ? Number(BigInt(effects.lastFillableSlot) - BigInt(slot)) : null;
    settles = { mode: "later", cancellable: false, unfilled: "returned", fillBySlot: effects.lastFillableSlot, fillWithinMs: left !== null && left > 0 ? left * SLOT_MS : null };
  }
  const key = sha256(bytes.messageBytes);
  const row: EquityOrderRow = {
    v: 1,
    key,
    person: input.person,
    inputMint: input.inputMint,
    outputMint: input.outputMint,
    askedRaw: input.amountRaw,
    paidRaw: effects.spentRaw,
    /* What she is shown: a fill at once — what the simulation credited; a later one — DFlow's figure, never above a whole fill at the order's price. */
    getRaw: effects.mode === "sync" ? effects.gotRaw : effects.wholeFillRaw !== null && BigInt(effects.wholeFillRaw) < BigInt(order.outAmountRaw) ? effects.wholeFillRaw : order.outAmountRaw,
    leastRaw: order.minOutRaw,
    feeBps: asked.fee.bps,
    feeAccount: asked.fee.bps > 0 ? asked.fee.account : null,
    ticker: order.underlyingTicker,
    provider: asked.pair.equity.provider,
    mode: effects.mode,
    through: order.submitEndpointRequired ? "dflow" : "node",
    program: bytes.program,
    maker: effects.maker,
    order: effects.order,
    accounts: bytes.accounts,
    blockhash: bytes.blockhash,
    lastValidBlockHeight: order.lastValidBlockHeight,
    lastFillableSlot: effects.lastFillableSlot,
    createdAt: now,
    signed: null,
    signature: null,
    relayed: "no",
    relays: 0,
    deadAt: null,
    sent: null,
    shortRaw: null,
  };
  /* The very bytes of an order she already signed are that order, never a second one: its row is not written over. */
  if ((await ordersOf(deps).get(key))?.signed) return fail("EQUITIES_IN_FLIGHT", "This order is already on its way.");
  /* Only the book holds an order she was shown; her wallet's list gets it once she signs. */
  await ordersOf(deps).set(key, row);
  return {
    ok: true,
    key,
    transactionBase64: order.transactionBase64!,
    youPayRaw: row.paidRaw,
    youGetRaw: row.getRaw,
    feeBps: row.feeBps,
    expiresAt: new Date(now + ORDER_OFFER_MS).toISOString(),
    estimatedDurationMs: effects.mode === "async" ? (settles.mode === "later" && settles.fillWithinMs !== null ? settles.fillWithinMs : ESCROW_FILLS_WITHIN_MS) : null,
    filledInTransaction: effects.mode === "sync",
    programs: [bytes.program],
    settles,
  };
}

/* ------------------------------------------------------------------ 3. send · 4. status */

export type EquitiesSendAnswer = Readonly<{
  ok: true;
  key: string;
  status: EquityStand["status"];
  done: boolean;
  txHash: string | null;
  orders: readonly EquityOrderLine[];
  shortRaw: string | null;
}>;

/** The signed bytes as Ryntra reviewed them: the same message, her signature on it, and nothing else filled in but hers. */
function signedOf(row: EquityOrderRow, signedBase64: unknown): Readonly<{ signature: string }> | Readonly<{ refused: string }> {
  if (typeof signedBase64 !== "string") return { refused: "No signed transaction." };
  const bytes = decodeCanonicalWireBase64(signedBase64);
  if (!bytes) return { refused: "The signed transaction is not canonical base64." };
  const decoded = decodeSwapWire(bytes);
  if (!decoded.ok) return { refused: "The signed transaction cannot be read." };
  if (sha256(decoded.wire.messageBytes) !== row.key) return { refused: "Not the transaction that was reviewed." };
  const signature = decoded.wire.signatures[row.person];
  if (!signature || signature.length !== 64 || !ed25519Valid(decoded.wire.messageBytes, signature, new PublicKey(row.person))) return { refused: "The wallet's signature is not on it." };
  /* She pays, so her signature is the transaction's id — known before a byte leaves. */
  return { signature: getBase58Decoder().decode(signature) };
}

const answerOf = (row: EquityOrderRow): EquitiesSendAnswer => ({
  ok: true,
  key: row.key,
  status: (row.sent?.status as EquityStand["status"] | undefined) ?? "UNKNOWN",
  done: row.sent?.done ?? false,
  txHash: row.signature,
  orders: row.sent?.orders ?? [],
  shortRaw: row.shortRaw,
});

async function keepStand(row: EquityOrderRow, stand: EquityStand, deps: EquitiesDeps): Promise<EquitiesSendAnswer> {
  const shortRaw = row.shortRaw ?? (stand.done ? shortfallOf(row, stand.orders[0]) : null);
  /* Once an order is seen on the chain it is never shown as less than that again. */
  const orders = stand.orders.length > 0 || stand.done ? stand.orders : (row.sent?.orders ?? []);
  const next: EquityOrderRow = { ...row, shortRaw, sent: { at: nowOf(deps), status: stand.status, done: stand.done, orders, end: null } };
  await ordersOf(deps).set(row.key, next);
  if (stand.done) await unlist(next, deps);
  return answerOf(next);
}

/** Over with no trade: kept, so the next order of the pair is free to go, and said by its code. */
async function keepEnd(row: EquityOrderRow, code: string, reason: string, deps: EquitiesDeps): Promise<EquitiesFailure> {
  await ordersOf(deps).set(row.key, { ...row, sent: { at: nowOf(deps), status: "ENDED", done: true, orders: [], end: code } });
  await unlist(row, deps);
  return fail(code, reason);
}

const ENDS: Readonly<Record<string, readonly [string, string]>> = {
  TRANSACTION_FAILED: ["EQUITIES_TRANSACTION_FAILED", "The order's transaction landed and failed: only the network fee moved."],
  TRANSACTION_EXPIRED: ["EQUITIES_TRANSACTION_EXPIRED", "The order's transaction did not land in its time. Nothing traded."],
};

/**
 * A transaction not seen whose blockhash is gone is over — said on the second such reading, a few seconds after the
 * first: a transaction that landed in the blockhash's last blocks shows at `confirmed` a moment later.
 */
async function endIfStillUnseen(row: EquityOrderRow, deps: EquitiesDeps): Promise<EquitiesSendAnswer | EquitiesFailure> {
  const now = nowOf(deps);
  if (row.deadAt !== null && now - row.deadAt >= EXPIRY_SETTLES_MS) return keepEnd(row, ENDS.TRANSACTION_EXPIRED![0], ENDS.TRANSACTION_EXPIRED![1], deps);
  if (row.deadAt === null) await ordersOf(deps).set(row.key, { ...row, deadAt: now });
  return answerOf(row);
}

/**
 * Claims the next hand-over of an order's signed bytes and writes it as «maybe handed» in one record — before a byte
 * leaves. Null: another read of the same order claimed it first, or nothing more may go; that one's answer stands.
 */
async function claimRelay(row: EquityOrderRow, signed: Readonly<{ signedBase64: string; signature: string }> | null, deps: EquitiesDeps): Promise<EquityOrderRow | null> {
  const attempt = (row.relays ?? 0) + 1;
  const won = await claimsOf(deps).insertIfAbsent(`relay:${row.key}:${attempt}`, { v: 1, at: nowOf(deps) }).catch(() => false);
  if (!won) return null;
  const going: EquityOrderRow = { ...row, ...(signed ? { signed: signed.signedBase64, signature: signed.signature } : {}), relayed: "maybe", relays: attempt };
  await ordersOf(deps).set(row.key, going);
  return going;
}

/**
 * One hand-over of the signed bytes — to DFlow's submit endpoint or the deployment's node, as the order's answer said —
 * already claimed and written as «maybe» (`claimRelay`). A refusal of the first hand-over is DFlow's word that nothing
 * was submitted; a refusal of a later one may only mean an earlier one was taken, so the chain is read instead.
 */
async function relay(going: EquityOrderRow, lane: Lane, deps: EquitiesDeps): Promise<EquitiesSendAnswer | EquitiesFailure> {
  const signed = going.signed!;
  const first = going.relays <= 1;
  const unclear = () => keepStand(going, { status: "UNKNOWN", done: false, orders: [] }, deps);
  if (going.through === "dflow") {
    const answer = await submitDFlowEquityTransaction(signed, lane.endpoint, { fetchImpl: lane.fetchImpl });
    if (answer.ok) return keepStand({ ...going, relayed: "yes" }, { status: "SUBMITTED", done: false, orders: [] }, deps);
    if (answer.code === "NOT_ENABLED") notEnabledUntil = nowOf(deps) + NOT_ENABLED_MS;
    /* Not taken this time: the very same bytes may be handed in again, under the next claim, when the status is asked. */
    if (answer.code === "BUSY") return keepStand({ ...going, relayed: "no" }, { status: "UNKNOWN", done: false, orders: [] }, deps);
    if (!first) return unclear();
    /*
     * An order that fills later opens with her signature alone: before a refusal is read as «nothing submitted», the
     * chain is asked once. Seen there, landed or failed, or not read — the status read says how it ended, not this.
     */
    if (going.mode === "async" && (answer.code === "REJECTED" || answer.code === "INVALID" || answer.code === "NOT_ENABLED")) {
      const fate = await rpcOf(deps).signature(going.signature!).catch(() => null);
      if (fate !== "unseen") return unclear();
    }
    switch (answer.code) {
      case "REJECTED":
        /* «If the maker rejects… Error, nothing was submitted.» */
        if (answer.reason === "blockhash_not_found") return keepEnd(going, "EQUITIES_TRANSACTION_EXPIRED", ENDS.TRANSACTION_EXPIRED![1], deps);
        if (answer.reason === "quote_expired") return keepEnd(going, "EQUITIES_QUOTE_EXPIRED", "The price stopped holding before the order was taken. Nothing traded.", deps);
        return keepEnd(going, "EQUITIES_ORDER_NOT_PLACED", "The order was not taken. Nothing traded.", deps);
      case "INVALID":
        return keepEnd(going, "EQUITIES_INVALID_TRANSACTION", "The signed order was not accepted. Nothing traded.", deps);
      case "NOT_ENABLED":
        return keepEnd(going, "EQUITIES_FORBIDDEN", "This route cannot take orders now. Nothing traded.", deps);
      default:
        return unclear();
    }
  }
  try {
    await rpcOf(deps).send(signed);
    return keepStand({ ...going, relayed: "yes" }, { status: "SUBMITTED", done: false, orders: [] }, deps);
  } catch {
    /* The node refused it at its own preflight, or did not answer: the chain says which — her signature is known. */
    return unclear();
  }
}

/** The person's signed order — only the one Ryntra reviewed, only with her signature on it, handed on once. */
export async function equitiesExecute(input: Readonly<{ key: unknown; signedBase64: unknown }>, deps: EquitiesDeps = {}): Promise<EquitiesSendAnswer | EquitiesFailure> {
  const lane = equitiesLaneOf(deps);
  const row = typeof input.key === "string" && /^[0-9a-f]{64}$/.test(input.key) ? await ordersOf(deps).get(input.key) : undefined;
  if (!row || row.v !== 1) return fail("EQUITIES_UNKNOWN", "Nothing to send here.");
  /* An order already handed on is never handed on by a second press: its status is read. */
  if (row.signed !== null) return equitiesStatus({ key: row.key }, deps);
  if (!lane) return fail("EQUITIES_OFF", "This route is not here.");
  const signed = signedOf(row, input.signedBase64);
  if ("refused" in signed) return fail("EQUITIES_SIGNED", signed.refused);
  /* Her wallet's list holds the order from the moment she signed it; then the one hand-over is claimed and written. */
  await peopleOf(deps).set(personKey(row.person, row.key), { v: 1, key: row.key, at: row.createdAt });
  const going = await claimRelay(row, { signedBase64: input.signedBase64 as string, signature: signed.signature }, deps);
  if (!going) {
    /* A second press with the same bytes while the first is on its way: the first one's record answers. */
    const now = await ordersOf(deps).get(row.key);
    return now && now.signed !== null ? answerOf(now) : fail("EQUITIES_UNKNOWN", "Nothing to send here.");
  }
  return relay(going, lane, deps);
}

/**
 * A landed transaction's `Fill` of this order, read from the chain; null — the node did not give it. The transaction
 * is read with its own accounts and lookup tables: the fill of an order placed earlier is a transaction of the market
 * maker's, not the one she signed.
 */
async function landedFill(row: EquityOrderRow, signature: string, deps: EquitiesDeps) {
  const inner = await rpcOf(deps).landedInner(signature).catch(() => null);
  return inner ? fillEventOf(rfqEventsOf(inner, [row.program]).orders, { id: row.order, person: row.person }) : null;
}

/**
 * An order that fills later, on the chain: placed while its fill window is open or its account still holds it. Past
 * `lastFillableSlot` with its account gone it is over, whatever DFlow says or does not — read from the transactions
 * that closed it, so a row is never left «placed» for good.
 */
async function placedOrClosed(row: EquityOrderRow, stand: EquityStand, deps: EquitiesDeps): Promise<EquitiesSendAnswer> {
  const rpc = rpcOf(deps);
  const slot = row.lastFillableSlot !== null ? await rpc.slot().catch(() => null) : null;
  if (slot === null || BigInt(slot) <= BigInt(row.lastFillableSlot!)) return keepStand(row, stand, deps);
  const held = await rpc.accounts([row.order]).catch(() => null);
  if (!held || held.length !== 1 || held[0] !== null) return keepStand(row, stand, deps);
  const history = await rpc.history(row.order).catch(() => null);
  if (!history) return keepStand(row, stand, deps);
  const closing: { signature: string; events: ReturnType<typeof rfqEventsOf>["orders"] }[] = [];
  for (const entry of history.filter((entry) => !entry.failed && entry.signature !== row.signature).slice(0, CLOSING_READS)) {
    const inner = await rpc.landedInner(entry.signature).catch(() => null);
    if (inner) closing.push({ signature: entry.signature, events: rfqEventsOf(inner, [row.program]).orders });
  }
  return keepStand(row, closedStandOf(closing, { id: row.order, openSignature: row.signature!, person: row.person }), deps);
}

/** Where an order stands: read from the chain, and for an order that fills later from DFlow too. Reads; hands the same bytes on again only where they were never taken. */
export async function equitiesStatus(input: Readonly<{ key: unknown }>, deps: EquitiesDeps = {}): Promise<EquitiesSendAnswer | EquitiesFailure> {
  const row = typeof input.key === "string" && /^[0-9a-f]{64}$/.test(input.key) ? await ordersOf(deps).get(input.key) : undefined;
  if (!row || row.v !== 1) return fail("EQUITIES_UNKNOWN", "No such order.");
  if (row.sent?.done) return row.sent.end ? fail(row.sent.end, "This order ended with no trade.") : answerOf(row);
  if (!row.signed || !row.signature) return fail("EQUITIES_UNKNOWN", "This order was never signed.");
  const rpc = rpcOf(deps);
  const lane = equitiesLaneOf(deps);
  const signature = row.signature;
  const [fate, alive] = await Promise.all([rpc.signature(signature).catch(() => null), rpc.blockhashValid(row.blockhash).catch(() => null)]);
  if (fate === null) return answerOf(row);

  if (fate === "unseen" && row.relayed === "no") {
    if (alive === false) return keepEnd(row, ENDS.TRANSACTION_EXPIRED![0], ENDS.TRANSACTION_EXPIRED![1], deps);
    if (!lane) return answerOf(row);
    /* The same bytes again, only under the next claim: a read of the status at the same moment hands nothing on. */
    const going = await claimRelay(row, null, deps);
    return going ? relay(going, lane, deps) : answerOf(row);
  }
  if (fate === "failed") return keepEnd(row, ENDS.TRANSACTION_FAILED![0], ENDS.TRANSACTION_FAILED![1], deps);

  if (row.mode === "sync") {
    if (fate === "unseen") {
      /* A blockhash whose life could not be read is taken as alive: «over» is said only on the chain's own word. */
      if (alive === false) return endIfStillUnseen(row, deps);
      return keepStand(row, { status: row.relayed === "yes" ? "SUBMITTED" : "UNKNOWN", done: false, orders: [] }, deps);
    }
    const stand = fillStandOf({ fate, blockhashAlive: true, relayed: true, fill: await landedFill(row, signature, deps) }, { id: row.order, signature });
    return "end" in stand ? keepEnd(row, ENDS[stand.end]![0], ENDS[stand.end]![1], deps) : keepStand(row, stand, deps);
  }

  const said = lane ? await fetchDFlowOrderStatus({ signature, lastValidBlockHeight: row.lastValidBlockHeight }, lane.endpoint, { fetchImpl: lane.fetchImpl }).catch(() => null) : null;
  const landedOpen: EquityStand = { status: "CONFIRMED", done: false, orders: [{ orderId: row.order, type: "escrow", status: "OPEN", details: { openTxHash: signature } }] };
  if (!said?.ok) {
    /* DFlow did not say: the chain's own word of the opening transaction stands. */
    if (fate === "landed") return placedOrClosed(row, landedOpen, deps);
    return alive === false ? endIfStillUnseen(row, deps) : answerOf(row);
  }
  const stand = escrowStandOf(said.status, { id: row.order, openSignature: signature, inputMint: row.inputMint });
  if ("end" in stand) {
    /*
     * «expired» and «failed» are DFlow's reading of the opening transaction; a transaction the chain shows landed is
     * neither, and one it shows failed ended above. Not seen: over only once its blockhash is gone — the chain's word.
     */
    if (fate === "landed") return placedOrClosed(row, landedOpen, deps);
    return alive === false ? endIfStillUnseen(row, deps) : answerOf(row);
  }
  if (!stand.done && fate === "landed") return placedOrClosed(row, stand.orders.length === 0 ? landedOpen : stand, deps);
  if (stand.done && stand.orders[0]?.details.fillTxHash) {
    /* What the fill delivered is the chain's to say where the node gives it: the `Fill` event that paid her. */
    const fill = await landedFill(row, stand.orders[0].details.fillTxHash, deps);
    if (fill) {
      const line = stand.orders[0];
      const chain: EquityOrderLine = { ...line, details: { ...line.details, deliveredAmountRaw: fill.outputAmount.toString(), ...(fill.refundAmount > 0n ? { returnedAmountRaw: fill.refundAmount.toString() } : {}) } };
      return keepStand(row, { ...stand, orders: [chain] }, deps);
    }
  }
  return keepStand(row, stand, deps);
}

/* ------------------------------------------------------------------ a wallet's orders that are not over */

/** An order of a wallet's that is on its way or placed and waiting: her money is in it, and it says where it stands. */
export type EquityOpenOrder = Readonly<{
  key: string;
  inputMint: string;
  outputMint: string;
  ticker: string | null;
  paidRaw: string;
  getRaw: string;
  /** `landing` — its transaction is on its way; `placed` — on the chain, waiting for its fill or its money back. */
  stage: "landing" | "placed";
  signature: string;
  at: number;
}>;

/** A wallet's orders that are signed and not over — read again now, so one that ended meanwhile is not listed. */
export async function equitiesOpenOrders(person: string, deps: EquitiesDeps = {}): Promise<readonly EquityOpenOrder[]> {
  if (!ADDRESS.test(person)) return [];
  const open: EquityOpenOrder[] = [];
  for (const row of (await latestOf(person, deps)).filter(onItsWay)) {
    const stands = await equitiesStatus({ key: row.key }, deps).catch(() => null);
    if (!stands?.ok || stands.done || !row.signature) continue;
    open.push({ key: row.key, inputMint: row.inputMint, outputMint: row.outputMint, ticker: row.ticker, paidRaw: row.paidRaw, getRaw: row.getRaw, stage: stands.orders.some((order) => order.status === "OPEN") ? "placed" : "landing", signature: row.signature, at: row.createdAt });
  }
  return open;
}

/* ------------------------------------------------------------------ a ticker with more than one issuer */

export type EquityProviderQuote = Readonly<{
  mint: string;
  provider: string;
  /** What the person gets of this issuer's token, raw, and as shares of the underlying where DFlow states it. */
  outRaw: string | null;
  shares: string | null;
  settles: "now" | "later" | null;
}>;

const decimalMore = (a: string, b: string): boolean => {
  const [ai, af = ""] = a.split(".");
  const [bi, bf = ""] = b.split(".");
  const width = Math.max(af.length, bf.length);
  return BigInt(ai! + af.padEnd(width, "0")) > BigInt(bi! + bf.padEnd(width, "0"));
};

/** The quotes of a ticker's issuers in an honest order: by shares of the underlying, most first; an issuer whose answer names no shares after those, as listed. Pure. */
export function providersInOrder(quotes: readonly EquityProviderQuote[]): readonly EquityProviderQuote[] {
  const comparable = quotes.filter((quote) => quote.shares !== null).sort((a, b) => (decimalMore(a.shares!, b.shares!) ? -1 : decimalMore(b.shares!, a.shares!) ? 1 : 0));
  return [...comparable, ...quotes.filter((quote) => quote.shares === null)];
}

/**
 * A ticker bought with USDC at every issuer DFlow lists for it — each mint asked the same amount for the same wallet,
 * none preferred. Their tokens are not the same unit (each issuer scales its own), so they are held together only by
 * shares of the underlying, where DFlow's answer states them.
 */
export async function equityProviderQuotes(input: Readonly<{ ticker: string; amountRaw: string; person: string }>, deps: EquitiesDeps = {}): Promise<readonly EquityProviderQuote[]> {
  const lane = equitiesLaneOf(deps);
  if (!lane || !RAW.test(input.amountRaw) || !ADDRESS.test(input.person)) return [];
  const listed = await equitiesListed(lane, nowOf(deps));
  const mints = listed ? mintsOfTicker(listed.values(), input.ticker) : [];
  const quotes = await Promise.all(
    mints.map(async (equity): Promise<EquityProviderQuote> => {
      const trade = { inputMint: USDC_MINT, outputMint: equity.mint, amountRaw: input.amountRaw };
      const asked = await laneAsked(trade, input.person, deps);
      const order = "aside" in asked ? null : await pricedOrder(asked, trade, input.person, deps, false);
      return { mint: equity.mint, provider: equity.provider, outRaw: order?.outAmountRaw ?? null, shares: order?.outAmountScaledUi ?? null, settles: order ? (order.kind === "rfq-async" ? "later" : "now") : null };
    }),
  );
  return providersInOrder(quotes);
}
