/**
 * Stocks at the exchange's price through Sunrise: the lane Ryntra's terminal asks beside its own swap
 * engine. What it does, in the order a trade goes:
 *
 * 1. **price** (`sunriseCandidate`) — an `rfq-fill` quote for a stock against USDC, with Ryntra's fee in it; held
 *    against the engine's own best (Jupiter or DFlow) by what the person gets for what she pays (`./compete.ts`);
 * 2. **order** (`sunriseOrder`) — the same quote for the person's wallet, its transaction through the gate
 *    (`./gate.ts`: the quote as asked, the bytes, then the effects of their simulation), kept in the book under the
 *    hash of the message the person signs;
 * 3. **send** (`sunriseExecute`) — the person's signed bytes, only where their message is one the book holds and her
 *    signature is on it, handed to Sunrise's `POST /v1/execute` — the one way the docs allow («Don't broadcast it
 *    yourself»). Sunrise executes a signed transaction at most once; the same request is safe to send again;
 * 4. **status** (`sunriseStatus`) — that same request again until Sunrise says `done`, and a fill held to what the
 *    person was shown (`fillShortfallOf`).
 *
 * **When it takes part.** Only with a key in the server's environment (`SUNRISE_API_KEY`); then at once — open is the
 * code's own state, `RYNTRA_SUNRISE=closed` is the emergency switch. Without a key the lane is not there: no price, no
 * word on any screen.
 *
 * **When it steps aside.** Any refusal of Sunrise's — `geo_blocked`, `401`, `429`, a closed market, no quote, an answer
 * the gate does not pass — is the same quiet «no candidate»: the person trades on the engine's routes as before.
 * Ryntra blocks nobody by place and says nothing about it on a screen.
 *
 * **The fee.** The engine's own rate for the pair (`lib/core/fee-policy.ts`: a Backpack Securities stock against USDC
 * is the table's `AS_NOW` row) to the fee wallet named in the environment (`RYNTRA_SUNRISE_FEE_WALLET`; Ryntra's public
 * fee wallet `SOLANA_FEE_WALLET` when unnamed — `5tiD…` since 01.12; the lost `5sWC…` never), which Sunrise approves on
 * the key. The whole fee is Ryntra's — no venue keeps a share.
 */

import { createHash } from "node:crypto";

import { getBase58Decoder } from "@solana/kit";
import { PublicKey } from "@solana/web3.js";

import { SOLANA_FEE_WALLET, SOLANA_FEE_WALLET_2026_10 } from "../../../attribution/registry.ts";
import { getGuardRuntime } from "../../../guard/runtime.ts";
import type { GuardStore } from "../../../guard/store.ts";
import { ed25519Valid } from "../../../solana/limits/trigger-tx.ts";
import { decodeCanonicalWireBase64, decodeSwapWire } from "../../../solana/swap-wire.ts";
import { FEE_POLICY_V2, flowOfSides } from "../../fee-policy.ts";
import { createSunriseClient, type SunriseClient, type SunriseClientResult } from "./client.server.ts";
import { bestRoute, edgeBps, type RouteCandidate } from "./compete.ts";
import { fillShortfallOf, quoteRefusal, sunriseBytesVerdict, sunriseEffectsVerdict, type SunriseAsk } from "./gate.ts";
import { earningsGuard } from "./guards.ts";
import { simulateSunrise, sunriseRpc, type SunriseRpc } from "./gate.server.ts";
import { SUNRISE_BACKPACK_ISSUER, SUNRISE_RFQ_ROUTE, SUNRISE_USDC_MINT, type SunriseEarning, type SunriseExecuteData, type SunriseOrder, type SunriseQuote, type SunriseStockData, type SunriseStockFacts } from "./types.ts";

export type { SunriseStockFacts };

type Env = Readonly<Record<string, string | undefined>>;

export const SUNRISE_KEY_ENV = "SUNRISE_API_KEY";
export const SUNRISE_SWITCH_ENV = "RYNTRA_SUNRISE";
export const SUNRISE_FEE_WALLET_ENV = "RYNTRA_SUNRISE_FEE_WALLET";
/** Comma-separated programs a deployment knows as Sunrise's own; set, any other program is refused (`./gate.ts`). */
export const SUNRISE_PROGRAMS_ENV = "RYNTRA_SUNRISE_PROGRAMS";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RAW = /^[1-9]\d{0,38}$/;
/** The list of Sunrise's stocks is read again after this long. */
const STOCKS_TTL_MS = 10 * 60_000;
/** A stock's data (market cap, earnings, dividends) is read again after this long: Sunrise refreshes it about daily. */
const STOCK_DATA_TTL_MS = 30 * 60_000;
/** How many times one send asks Sunrise before it answers the person; the status asks again after. */
const EXECUTE_ATTEMPTS_PER_CALL = 3;

/** Ryntra's fee on a Backpack Securities stock against USDC: the engine's own table, the row it puts that pair in. */
export const SUNRISE_FEE_BPS = FEE_POLICY_V2[flowOfSides("DOLLAR", "OTHER_STOCK")].bps;

export type SunriseLane = Readonly<{
  client: SunriseClient;
  fee: Readonly<{ bps: number; recipient: string }>;
  programs: readonly string[];
}>;

/** The lane where it takes part: a key in the environment and no emergency switch. Null — not there at all. */
export function sunriseLaneOf(env: Env = process.env, client?: SunriseClient): SunriseLane | null {
  if (env[SUNRISE_SWITCH_ENV]?.trim().toLowerCase() === "closed") return null;
  const key = env[SUNRISE_KEY_ENV]?.trim();
  if (!key && !client) return null;
  const named = env[SUNRISE_FEE_WALLET_ENV]?.trim();
  /* The fee wallet of October (`5sWC…`) is lost — its key is gone: it is never a recipient, even where a deployment names it. */
  const recipient = named && ADDRESS.test(named) && named !== SOLANA_FEE_WALLET_2026_10 ? named : SOLANA_FEE_WALLET;
  const programs = (env[SUNRISE_PROGRAMS_ENV] ?? "").split(",").map((entry) => entry.trim()).filter((entry) => ADDRESS.test(entry));
  return { client: client ?? createSunriseClient({ apiKey: key }), fee: { bps: SUNRISE_FEE_BPS, recipient }, programs };
}

export type SunriseDeps = Readonly<{
  env?: Env;
  client?: SunriseClient;
  rpc?: SunriseRpc;
  store?: GuardStore;
  now?: () => number;
}>;

const laneOf = (deps: SunriseDeps) => sunriseLaneOf(deps.env ?? process.env, deps.client);
const nowOf = (deps: SunriseDeps) => (deps.now ?? Date.now)();

/* ------------------------------------------------------------------ which coins Sunrise trades */

let stocksKept: Readonly<{ at: number; mints: ReadonlySet<string>; key: SunriseClient }> | null = null;

/** The mints of Backpack Securities stocks Sunrise lists, read at most every ten minutes; null — not read. */
export async function sunriseStockMints(lane: SunriseLane, now: number): Promise<ReadonlySet<string> | null> {
  if (stocksKept && stocksKept.key === lane.client && now - stocksKept.at < STOCKS_TTL_MS) return stocksKept.mints;
  const read = await lane.client.listAllTokens({ issuer: SUNRISE_BACKPACK_ISSUER }).catch(() => null);
  if (!read?.ok) return stocksKept && stocksKept.key === lane.client ? stocksKept.mints : null;
  const mints = new Set(read.data.map((token) => token.address));
  stocksKept = { at: now, mints, key: lane.client };
  return mints;
}

/** The pair as Sunrise's `rfq-fill` takes it: a listed stock against USDC, either way. */
export async function sunrisePair(lane: SunriseLane, inputMint: string, outputMint: string, now: number): Promise<"buy" | "sell" | null> {
  const side = inputMint === SUNRISE_USDC_MINT ? "buy" : outputMint === SUNRISE_USDC_MINT ? "sell" : null;
  if (!side) return null;
  const stock = side === "buy" ? outputMint : inputMint;
  const mints = await sunriseStockMints(lane, now);
  return mints?.has(stock) ? side : null;
}

/* ------------------------------------------------------------------ 1. price */

export type SunriseTradeInput = Readonly<{ inputMint: string; outputMint: string; amountRaw: string }>;

function askOf(lane: SunriseLane, input: SunriseTradeInput, person: string): SunriseAsk {
  return { person, inputMint: input.inputMint, outputMint: input.outputMint, fromAmountRaw: input.amountRaw, fee: lane.fee, pinnedPrograms: lane.programs };
}

function quoteRequestOf(lane: SunriseLane, input: SunriseTradeInput, person: string | null) {
  return {
    fromToken: input.inputMint,
    toToken: input.outputMint,
    fromAmount: input.amountRaw,
    ...(person ? { fromAddress: person, toAddress: person } : {}),
    integratorFeeBps: lane.fee.bps,
    ...(lane.fee.bps > 0 ? { integratorFeeRecipientAddress: lane.fee.recipient } : {}),
  };
}

/** The `rfq-fill` quote among Sunrise's answer, as Ryntra asked it; null — none, or not as asked. */
async function rfqQuote(lane: SunriseLane, input: SunriseTradeInput, person: string | null): Promise<SunriseQuote | null> {
  const answer = await lane.client.getQuotes(quoteRequestOf(lane, input, person)).catch(() => null);
  if (!answer?.ok) return null;
  const quote = answer.data.quotes.find((entry) => entry.routeName === SUNRISE_RFQ_ROUTE) ?? null;
  if (!quote) return null;
  return quoteRefusal(quote, askOf(lane, input, person ?? "")) ? null : quote;
}

export type SunriseCandidate = Readonly<{
  candidate: RouteCandidate;
  /** Whether Sunrise pays the person more than the engine's own route — and by how much, basis points. */
  wins: boolean;
  edgeBps: number | null;
  feeBps: number;
  /** The exchange's mid price per share, when Sunrise gives one (weekdays 04:00–20:00 ET), and its time. */
  midPriceUsd: string | null;
  midPriceAt: string | null;
  expiresAt: string | null;
  estimatedDurationMs: number | null;
}>;

/**
 * Sunrise's price for the trade against the engine's own (`engine` — its quote's `inAmountRaw` and `outAmountRaw`; null
 * — the engine has none). Null — Sunrise takes no part: no key, not a pair it trades, or any refusal of its own.
 */
export async function sunriseCandidate(input: SunriseTradeInput, engine: Readonly<{ inRaw: string; outRaw: string }> | null, deps: SunriseDeps = {}): Promise<SunriseCandidate | null> {
  const lane = laneOf(deps);
  if (!lane || !RAW.test(input.amountRaw)) return null;
  if (!(await sunrisePair(lane, input.inputMint, input.outputMint, nowOf(deps)))) return null;
  const quote = await rfqQuote(lane, input, null);
  if (!quote) return null;
  const candidate: RouteCandidate = { venue: "sunrise", inRaw: quote.fromAmount, outRaw: quote.toAmount };
  const theirs: RouteCandidate | null = engine ? { venue: "engine", inRaw: engine.inRaw, outRaw: engine.outRaw } : null;
  const best = bestRoute(theirs, candidate);
  const buy = input.inputMint === SUNRISE_USDC_MINT;
  return {
    candidate,
    wins: best?.venue === "sunrise",
    edgeBps: best?.venue === "sunrise" ? edgeBps(candidate, theirs) : null,
    feeBps: lane.fee.bps,
    midPriceUsd: (buy ? quote.toTokenMidPriceUSD : quote.fromTokenMidPriceUSD) ?? null,
    midPriceAt: (buy ? quote.toTokenMidPriceAt : quote.fromTokenMidPriceAt) ?? null,
    expiresAt: quote.expiresAt ?? null,
    estimatedDurationMs: quote.estimatedDurationMs ?? null,
  };
}

/* ------------------------------------------------------------------ the book */

export type SunriseOrderRow = Readonly<{
  v: 1;
  key: string;
  person: string;
  inputMint: string;
  outputMint: string;
  /** What the person typed, and what the quote spends and gives — raw. */
  askedRaw: string;
  fromAmount: string;
  toAmount: string;
  feeBps: number;
  feeRecipient: string | null;
  quoteId: string;
  routeName: string;
  providerRequestId: string | null;
  expiresAt: string | null;
  createdAt: number;
  /** The person's signed bytes, kept before they go: the status sends the very same request again. */
  signed: string | null;
  /** What Sunrise said of it last; null — not sent yet. */
  sent: Readonly<{ at: number; status: string; done: boolean; txHash: string | null; orders: readonly SunriseOrder[] }> | null;
  /** A fill that delivered less than the person was shown, raw: kept for the record and the operator. */
  shortRaw: string | null;
}>;

const BOOK = "sunriseOrders" as const;
const bookOf = (deps: SunriseDeps) => (deps.store ?? getGuardRuntime().store).collection<SunriseOrderRow>(BOOK);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export type SunriseFailure = Readonly<{ ok: false; code: string; reason: string }>;
const fail = (code: string, reason: string): SunriseFailure => ({ ok: false, code, reason });

/* ------------------------------------------------------------------ 2. order */

export type SunriseOrderAnswer = Readonly<{
  ok: true;
  key: string;
  /** The bytes the person's wallet signs, exactly as Sunrise built them: a version-1 transaction. */
  transactionBase64: string;
  youPayRaw: string;
  youGetRaw: string;
  feeBps: number;
  expiresAt: string | null;
  estimatedDurationMs: number | null;
  /** Whether the coins come back in this same transaction (a sell, as a rule) or when a solver fills the order. */
  filledInTransaction: boolean;
  /** Programs beside the known ones the transaction calls — Sunrise's order program among them. */
  programs: readonly string[];
}>;

/** The person's order: Sunrise's quote for her wallet, through the gate; nothing is signed or sent here. */
export async function sunriseOrder(input: SunriseTradeInput & Readonly<{ person: string }>, deps: SunriseDeps = {}): Promise<SunriseOrderAnswer | SunriseFailure> {
  const lane = laneOf(deps);
  if (!lane) return fail("SUNRISE_OFF", "This route is not here.");
  if (!ADDRESS.test(input.person) || !RAW.test(input.amountRaw)) return fail("BAD_REQUEST", "The wallet or the amount is not one this route takes.");
  if (!(await sunrisePair(lane, input.inputMint, input.outputMint, nowOf(deps)))) return fail("SUNRISE_PAIR", "This route does not trade this pair.");
  const answer = await lane.client.getQuotes(quoteRequestOf(lane, input, input.person)).catch(() => null);
  if (!answer?.ok) return fail("SUNRISE_NO_QUOTE", "No price from this route now.");
  const quote = answer.data.quotes.find((entry) => entry.routeName === SUNRISE_RFQ_ROUTE);
  if (!quote) return fail("SUNRISE_NO_QUOTE", "No price from this route now.");
  const ask = askOf(lane, input, input.person);
  const asked = quoteRefusal(quote, ask);
  if (asked) return fail(`SUNRISE_${asked.code}`, asked.reason);
  const bytes = sunriseBytesVerdict(quote.unsignedTransaction, ask);
  if (!bytes.ok) return fail(`SUNRISE_${bytes.code}`, bytes.reason);
  const simulated = await simulateSunrise(quote.unsignedTransaction!, bytes.accounts, deps.rpc ?? sunriseRpc());
  if (!simulated.ok) return fail("SUNRISE_SIMULATION", simulated.reason);
  const effects = sunriseEffectsVerdict(simulated.accounts, ask, quote, bytes.networkFeeLamports);
  if (!effects.ok) return fail(`SUNRISE_${effects.code}`, effects.reason);
  const key = sha256(bytes.messageBytes);
  const row: SunriseOrderRow = {
    v: 1,
    key,
    person: input.person,
    inputMint: input.inputMint,
    outputMint: input.outputMint,
    askedRaw: input.amountRaw,
    fromAmount: quote.fromAmount,
    toAmount: quote.toAmount,
    feeBps: lane.fee.bps,
    feeRecipient: lane.fee.bps > 0 ? lane.fee.recipient : null,
    quoteId: quote.quoteId,
    routeName: quote.routeName,
    providerRequestId: quote.providerRequestId ?? null,
    expiresAt: quote.expiresAt ?? null,
    createdAt: nowOf(deps),
    signed: null,
    sent: null,
    shortRaw: null,
  };
  await bookOf(deps).set(key, row);
  return {
    ok: true,
    key,
    transactionBase64: quote.unsignedTransaction!,
    youPayRaw: quote.fromAmount,
    youGetRaw: quote.toAmount,
    feeBps: lane.fee.bps,
    expiresAt: quote.expiresAt ?? null,
    estimatedDurationMs: quote.estimatedDurationMs ?? null,
    filledInTransaction: effects.filledNow,
    programs: bytes.foreignPrograms,
  };
}

/* ------------------------------------------------------------------ 3. send · 4. status */

export type SunriseSendAnswer = Readonly<{
  ok: true;
  key: string;
  status: string;
  done: boolean;
  txHash: string | null;
  orders: readonly SunriseOrder[];
  /** The fill delivered less than the quote said: raw shortfall, recorded. */
  shortRaw: string | null;
}>;

/** The signed bytes as Ryntra reviewed them: the same message, the person's signature on it. */
function signedRefusal(row: SunriseOrderRow, signedBase64: unknown): string | null {
  if (typeof signedBase64 !== "string") return "No signed transaction.";
  const bytes = decodeCanonicalWireBase64(signedBase64);
  if (!bytes) return "The signed transaction is not canonical base64.";
  const decoded = decodeSwapWire(bytes);
  if (!decoded.ok) return "The signed transaction cannot be read.";
  if (sha256(decoded.wire.messageBytes) !== row.key) return "Not the transaction that was reviewed.";
  const signature = decoded.wire.signatures[row.person];
  if (!signature || !ed25519Valid(decoded.wire.messageBytes, signature, new PublicKey(row.person))) return "The wallet's signature is not on it.";
  return null;
}

function shortOf(row: SunriseOrderRow, data: SunriseExecuteData): string | null {
  for (const order of data.orders ?? []) {
    if (order.status !== "FILLED" && order.status !== "PARTIALLY_FILLED") continue;
    const short = fillShortfallOf(row, order.details ?? {});
    if (short !== null) return short.toString();
  }
  return null;
}

/** The hash of the order's transaction: the person's signature on it (she pays, so hers is the first), base58; null — unread. */
function txHashOf(signedBase64: string, person: string): string | null {
  const bytes = decodeCanonicalWireBase64(signedBase64);
  const decoded = bytes ? decodeSwapWire(bytes) : null;
  const signature = decoded?.ok ? decoded.wire.signatures[person] : undefined;
  return signature && signature.length === 64 && signature.some((byte) => byte !== 0) ? getBase58Decoder().decode(signature) : null;
}

/** The statuses after which an order changes no more (`recipes/order-status`): a fill, a partial fill, or no trade. */
const FINAL_ORDER = new Set(["FILLED", "PARTIALLY_FILLED", "CANCELLED", "REFUNDED", "FAILED"]);

async function keep(row: SunriseOrderRow, data: SunriseExecuteData, deps: SunriseDeps): Promise<SunriseSendAnswer> {
  const shortRaw = row.shortRaw ?? shortOf(row, data);
  const sent = { at: nowOf(deps), status: data.status, done: data.done === true, txHash: data.txHash ?? null, orders: data.orders ?? [] };
  await bookOf(deps).set(row.key, { ...row, sent, shortRaw });
  return { ok: true, key: row.key, status: sent.status, done: sent.done, txHash: sent.txHash, orders: sent.orders, shortRaw };
}

/**
 * Sunrise stopped tracking the execute (`410 execution_expired`): the order may have landed and filled — its own words,
 * «check the transaction on-chain before placing another trade». So it is never read as «nothing traded»: the orders
 * this transaction touched are read by its hash (`GET /v1/orders/{txHash}`); none listed, or no answer — not known yet.
 */
async function readByTransaction(row: SunriseOrderRow, signedBase64: string, lane: SunriseLane, deps: SunriseDeps): Promise<SunriseSendAnswer> {
  const txHash = txHashOf(signedBase64, row.person);
  const unknown: SunriseSendAnswer = { ok: true, key: row.key, status: "UNKNOWN", done: false, txHash: txHash ?? row.sent?.txHash ?? null, orders: row.sent?.orders ?? [], shortRaw: row.shortRaw };
  if (!txHash) return unknown;
  const read = await lane.client.getOrdersByTx(txHash).catch(() => null);
  if (!read?.ok || !Array.isArray(read.data.orders) || read.data.orders.length === 0) return unknown;
  const orders = read.data.orders;
  return keep(row, { status: "CONFIRMED", done: orders.every((order) => FINAL_ORDER.has(order.status)), txHash, orders }, deps);
}

async function relay(row: SunriseOrderRow, signedBase64: string, lane: SunriseLane, deps: SunriseDeps, attempts: number): Promise<SunriseSendAnswer | SunriseFailure> {
  const request = { quoteId: row.quoteId, routeName: row.routeName, ...(row.providerRequestId ? { providerRequestId: row.providerRequestId } : {}), signedTransaction: signedBase64 };
  const answer: SunriseClientResult<SunriseExecuteData> = await lane.client.pollExecute(request, { maxAttempts: attempts });
  if (!answer.ok) {
    /* A 5xx or no answer: the order may already be on its way — the person's status asks the same request again. */
    const unknown = answer.status >= 500 || answer.code === "network_error";
    if (unknown) return { ok: true, key: row.key, status: "UNKNOWN", done: false, txHash: row.sent?.txHash ?? null, orders: row.sent?.orders ?? [], shortRaw: row.shortRaw };
    if (answer.code === "execution_expired" || answer.status === 410) return readByTransaction(row, signedBase64, lane, deps);
    return fail(`SUNRISE_${answer.code.toUpperCase()}`, answer.message);
  }
  return keep(row, answer.data, deps);
}

/** The person's signed order, to Sunrise's execute — only the one Ryntra reviewed, only with her signature on it. */
export async function sunriseExecute(input: Readonly<{ key: unknown; signedBase64: unknown }>, deps: SunriseDeps = {}): Promise<SunriseSendAnswer | SunriseFailure> {
  const lane = laneOf(deps);
  if (!lane) return fail("SUNRISE_OFF", "This route is not here.");
  const row = typeof input.key === "string" ? await bookOf(deps).get(input.key) : undefined;
  if (!row || row.v !== 1) return fail("SUNRISE_UNKNOWN", "Nothing to send here.");
  const refused = signedRefusal(row, input.signedBase64);
  if (refused) return fail("SUNRISE_SIGNED", refused);
  /* Kept before it goes, so a person whose page closes reads it back by its key. */
  const kept: SunriseOrderRow = { ...row, signed: input.signedBase64 as string };
  await bookOf(deps).set(row.key, kept);
  return relay(kept, kept.signed!, lane, deps, EXECUTE_ATTEMPTS_PER_CALL);
}

/** Where an order stands: the same execute request again until Sunrise says `done` (safe — executed at most once). */
export async function sunriseStatus(input: Readonly<{ key: unknown }>, deps: SunriseDeps = {}): Promise<SunriseSendAnswer | SunriseFailure> {
  const lane = laneOf(deps);
  if (!lane) return fail("SUNRISE_OFF", "This route is not here.");
  const row = typeof input.key === "string" ? await bookOf(deps).get(input.key) : undefined;
  if (!row || row.v !== 1) return fail("SUNRISE_UNKNOWN", "No such order.");
  if (row.sent?.done) return { ok: true, key: row.key, status: row.sent.status, done: true, txHash: row.sent.txHash, orders: row.sent.orders, shortRaw: row.shortRaw };
  if (!row.signed) return fail("SUNRISE_UNKNOWN", "This order was never signed.");
  return relay(row, row.signed, lane, deps, 1);
}

/* ------------------------------------------------------------------ a stock's data, for the coin's page */



const stockDataKept = new Map<string, Readonly<{ at: number; facts: SunriseStockFacts | null; earnings: readonly SunriseEarning[] | null }>>();

/** What a stock's linked company data says, as the coin's page draws it; null — not given (no key, no data access, not a stock). */
export function stockFactsOf(stock: SunriseStockData | null | undefined): SunriseStockFacts | null {
  if (!stock || typeof stock.ticker !== "string") return null;
  const earnings = Array.isArray(stock.earnings) ? stock.earnings : [];
  const upcoming = earnings.at(-1)?.eps.reported === null ? earnings.at(-1)! : null;
  const reported = [...earnings].reverse().find((entry) => typeof entry.eps.reported === "number") ?? null;
  const dividend = Array.isArray(stock.dividends) ? stock.dividends.find((entry) => typeof entry.amountPerShare === "number" && typeof entry.exDividendDate === "string") ?? null : null;
  const marketCap = typeof stock.marketCap === "number" && Number.isFinite(stock.marketCap) && stock.marketCap > 0 ? stock.marketCap : null;
  return {
    ticker: stock.ticker,
    exchange: stock.exchange?.name ?? null,
    marketCapUsd: marketCap,
    nextEarnings: upcoming ? { reportDate: upcoming.reportDate, reportSession: upcoming.reportSession } : null,
    lastEarnings: reported ? { reportDate: reported.reportDate, eps: reported.eps.reported as number, surprisePercent: reported.eps.surprisePercent } : null,
    dividend: dividend ? { exDividendDate: dividend.exDividendDate, paymentDate: dividend.paymentDate ?? null, amountPerShare: dividend.amountPerShare } : null,
  };
}

/** A stock's company data from Sunrise, kept half an hour, with its earnings as Sunrise gave them; null — not given. */
async function stockDataOf(mint: string, deps: SunriseDeps): Promise<Readonly<{ facts: SunriseStockFacts | null; earnings: readonly SunriseEarning[] | null }> | null> {
  const lane = laneOf(deps);
  if (!lane || !ADDRESS.test(mint)) return null;
  const now = nowOf(deps);
  const kept = stockDataKept.get(mint);
  if (kept && now - kept.at < STOCK_DATA_TTL_MS) return kept;
  const read = await lane.client.getToken(mint).catch(() => null);
  if (!read?.ok) return kept ?? null;
  const stock = read.data.token.stock;
  const entry = { at: now, facts: stockFactsOf(stock), earnings: Array.isArray(stock?.earnings) ? stock.earnings : null };
  stockDataKept.set(mint, entry);
  return entry;
}

/** A stock's company data from Sunrise, for its coin's page; null — the lane is not here or gave none. */
export async function sunriseStockFacts(mint: string, deps: SunriseDeps = {}): Promise<SunriseStockFacts | null> {
  return (await stockDataOf(mint, deps))?.facts ?? null;
}

/**
 * Whether a stock's earnings release holds liquidity out of its pool now (`./guards.ts`, `earningsGuard`): the window
 * from half an hour before its report session to the session's end, while the report is not in. Null — not known (no
 * key, no stock data on the key): the keeper then goes by the exchange's hours and the dividend alone.
 */
export async function sunriseEarningsHold(mint: string, now: number, deps: SunriseDeps = {}): Promise<boolean | null> {
  const data = await stockDataOf(mint, deps);
  if (!data?.earnings) return null;
  return earningsGuard(data.earnings, now).kind === "hold";
}
