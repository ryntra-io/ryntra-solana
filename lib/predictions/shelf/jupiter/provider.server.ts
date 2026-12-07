/**
 * Jupiter's Prediction Market API as a provider of the «Predictions» shelf.
 *
 * Reads — events, a market's page, a wallet's positions, whether trading is on — come through the server with Ryntra's
 * key. The bytes of a trade Jupiter builds only for the asker's own region (it refuses some regions; Ryntra blocks
 * none), so the person's browser asks for them (`request`), and the server reads what came back as untrusted — the
 * bytes, and nothing else of the answer but the fee and the payout it shows:
 *
 * 1. the market or the position is read again here — its price now, the contracts the person holds;
 * 2. the lookup tables are read from the chain, and the bytes pass the byte check (`check.ts`): the market the person
 *    chose, the side, buy or sell, the amount, the price bound of the person's slippage, no fewer contracts than the
 *    deposit pays for, the person's own accounts, Jupiter's vault and co-signer;
 * 3. the exact bytes run on mainnet without a signature, and what they move of the person's accounts is judged
 *    (`effects.ts`) — a buy takes exactly the amount, it reaches the order's escrow, and the person's account stays
 *    the person's own.
 *
 * Only then is there a ticket. The server never signs, holds or sends a trade the person did not sign.
 */

import { PublicKey, VersionedTransaction } from "@solana/web3.js";

import { failure, type PredictionFailure } from "../../failure.ts";
import type { PredictionEventSummary } from "../../model.ts";
import { blockHeight, loadedAddresses, readBalances, simulate, type Watch } from "../chain.server.ts";
import { judgeEffects } from "../effects.ts";
import type { FillState, Result, ShelfIntent, ShelfPage, ShelfPosition, ShelfProvider, ShelfRequest, ShelfTicket } from "../types.ts";
import { checkPredictionTransaction, marketHashOf, ownTokenAccount, priceBound, type Expect } from "./check.ts";
import {
  JUPITER_LABEL,
  JUPITER_MINIMUM_RAW,
  JUPITER_PREDICTION_API,
  JUPITER_PREDICTION_PROGRAM,
  JUPITER_PROVIDER_ID,
  JUPITER_RISK,
  JUPITER_SELL_FLOOR_BPS,
  ORDER_RENT_CEILING_LAMPORTS,
  PAY_MINTS,
  PRIORITY_CEILING_LAMPORTS,
  SIGNABLE_MS,
  USDC_MINT,
} from "./constants.ts";
import { eventOf, eventsOf, positionMarketHash, positionsOf, pricesOf } from "./map.ts";

const KEY_ENV = "RYNTRA_JUPITER_API_KEY";
const READ_MS = 10_000;
const LIST_TTL_MS = 20_000;
/** The network's base fee per signature, lamports; an order carries two. */
const BASE_FEE_LAMPORTS = 5_000n;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: Fetch = (url, init) => fetch(url, init);

/** Tests put their own reach here. */
export function setJupiterFetch(next: Fetch): void {
  fetchImpl = next;
}

async function read(path: string): Promise<Result<unknown>> {
  const key = process.env[KEY_ENV]?.trim();
  const bound = new AbortController();
  const timer = setTimeout(() => bound.abort(), READ_MS);
  try {
    const response = await fetchImpl(`${JUPITER_PREDICTION_API}${path}`, { headers: { accept: "application/json", ...(key ? { "x-api-key": key } : {}) }, signal: bound.signal, cache: "no-store" });
    const body = (await response.json().catch(() => null)) as unknown;
    if (response.status === 429) return failure("RATE_LIMITED", "The market feed is busy; try again in a moment.");
    if (response.status === 404 || (response.status === 400 && isObject(body) && /not_found/.test(String(body.code)))) return failure("NOT_FOUND", "No such market.");
    if (!response.ok || body === null) return failure("PROVIDER_UNAVAILABLE", "The market feed is unavailable right now.");
    return { ok: true, value: body };
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "The market feed is unavailable right now.");
  } finally {
    clearTimeout(timer);
  }
}

const lists = new Map<string, { at: number; value: readonly PredictionEventSummary[] }>();

async function markets(query: Readonly<{ category?: string | null; q?: string | null; limit?: number }>): Promise<Result<readonly PredictionEventSummary[]>> {
  const limit = Math.max(1, Math.min(100, Math.round(query.limit ?? 48)));
  const q = query.q?.trim().slice(0, 80) ?? "";
  const category = query.category?.trim().toLowerCase().replace(/[^a-z-]/g, "") ?? "";
  const params = new URLSearchParams(q ? { query: q, limit: String(limit) } : { filter: "trending", includeMarkets: "true", start: "0", end: String(limit), ...(category ? { category } : {}) });
  const path = q ? `/events/search?${params}` : `/events?${params}`;
  const hit = lists.get(path);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return { ok: true, value: hit.value };
  const answer = await read(path);
  if (!answer.ok) return answer;
  const value = eventsOf(answer.value);
  lists.set(path, { at: Date.now(), value });
  return { ok: true, value };
}

async function trading(): Promise<Result<boolean>> {
  const answer = await read("/trading-status");
  if (!answer.ok) return answer;
  return { ok: true, value: isObject(answer.value) && answer.value.trading_active === true };
}

async function page(eventId: string): Promise<Result<ShelfPage>> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(eventId)) return failure("NOT_FOUND", "No such market.");
  const [answer, on] = await Promise.all([read(`/events/${encodeURIComponent(eventId)}?includeMarkets=true`), trading()]);
  if (!answer.ok) return answer;
  const parsed = eventOf(answer.value);
  if (!parsed) return failure("NOT_FOUND", "No such market.");
  return {
    ok: true,
    value: {
      provider: JUPITER_PROVIDER_ID,
      event: parsed.event,
      prices: parsed.prices,
      pay: { mint: USDC_MINT, ...PAY_MINTS[USDC_MINT]! },
      minimumRaw: JUPITER_MINIMUM_RAW.toString(),
      trading: on.ok ? on.value : true,
      risk: JUPITER_RISK,
    },
  };
}

async function positions(owner: string): Promise<Result<readonly ShelfPosition[]>> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) return failure("VALIDATION_ERROR", "A wallet address is required.");
  const answer = await read(`/positions?${new URLSearchParams({ ownerPubkey: owner })}`);
  if (!answer.ok) return answer;
  return { ok: true, value: positionsOf(answer.value) };
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function request(intent: ShelfIntent): Result<ShelfRequest> {
  if (!ADDRESS.test(intent.owner)) return failure("VALIDATION_ERROR", "A wallet address is required.");
  if (intent.action === "buy") {
    if (!/^[1-9]\d*$/.test(intent.amountRaw)) return failure("VALIDATION_ERROR", "Enter an amount.");
    return {
      ok: true,
      value: {
        url: `${JUPITER_PREDICTION_API}/orders`,
        method: "POST",
        body: { ownerPubkey: intent.owner, marketId: intent.market, isYes: intent.side === "yes", isBuy: true, depositAmount: intent.amountRaw, depositMint: USDC_MINT },
      },
    };
  }
  if (!intent.position || !ADDRESS.test(intent.position)) return failure("VALIDATION_ERROR", "A position is required.");
  const at = `${JUPITER_PREDICTION_API}/positions/${intent.position}`;
  return intent.action === "sell"
    ? { ok: true, value: { url: at, method: "DELETE", body: { ownerPubkey: intent.owner } } }
    : { ok: true, value: { url: `${at}/claim`, method: "POST", body: { ownerPubkey: intent.owner } } };
}

/**
 * What the build answered, read: its bytes, and the fee it estimates for an order. The accounts and the market it names
 * are not read — the check works them out from the bytes and from what the person asked.
 */
type Built = Readonly<{ transaction: string; lastValidBlockHeight: number | null; fee: string | null }>;

const microUsd = (value: unknown): string | null => {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : str(value);
  return text && /^\d{1,18}$/.test(text) ? text : null;
};

function builtOf(fetched: unknown): Built | null {
  if (!isObject(fetched)) return null;
  const transaction = str(fetched.transaction);
  if (!transaction) return null;
  const meta = isObject(fetched.txMeta) ? fetched.txMeta : {};
  const height = typeof meta.lastValidBlockHeight === "number" ? meta.lastValidBlockHeight : null;
  return { transaction, lastValidBlockHeight: height, fee: isObject(fetched.order) ? microUsd(fetched.order.estimatedTotalFeeUsd) : null };
}

/** A simulation's refusal in the shelf's words. */
function simulationRefusal(logs: readonly string[]): PredictionFailure {
  const text = logs.join("\n");
  if (/insufficient funds|insufficient lamports|InsufficientFunds/i.test(text)) return failure("ORDER_REFUSED", "balance");
  if (/slippage|price/i.test(text)) return failure("QUOTE_EXPIRED", "moved");
  return failure("ORDER_REFUSED", "refused");
}

async function ticket(intent: ShelfIntent, fetched?: unknown): Promise<Result<ShelfTicket>> {
  const built = builtOf(fetched);
  if (!built) return failure("QUOTE_UNAVAILABLE", "unreadable");
  if (!ADDRESS.test(intent.owner)) return failure("VALIDATION_ERROR", "A wallet address is required.");
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Buffer.from(built.transaction, "base64"));
  } catch {
    return failure("QUOTE_UNAVAILABLE", "unreadable");
  }
  const isBuy = intent.action === "buy";

  // The lookup tables' addresses as the chain holds them: every key the bytes name is read, none taken on trust.
  let loaded;
  try {
    loaded = (await loadedAddresses(tx)).loaded;
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "network");
  }

  // 1 — what the person holds and the market's price, read again here.
  let expect: Expect;
  let payMint = USDC_MINT;
  if (intent.action === "claim") {
    if (!intent.position || !ADDRESS.test(intent.position)) return failure("VALIDATION_ERROR", "A position is required.");
    expect = { kind: "claim", owner: intent.owner, position: intent.position };
  } else {
    const market = await read(`/markets/${encodeURIComponent(intent.market)}`);
    if (!market.ok) return market;
    if (!isObject(market.value) || str(market.value.status) !== "open") return failure("ORDER_REFUSED", "closed");
    const prices = pricesOf(market.value);
    const price = isBuy ? (intent.side === "yes" ? prices.buyYes : prices.buyNo) : intent.side === "yes" ? prices.sellYes : prices.sellNo;
    if (price === null) return failure("QUOTE_UNAVAILABLE", "unpriced");
    let contracts: bigint | null = null;
    let held: Readonly<{ position: string; marketHash: string }> | null = null;
    if (!isBuy) {
      // The holding the person named, read here for this wallet: its contracts, its account, its market's hash.
      const answer = await read(`/positions?${new URLSearchParams({ ownerPubkey: intent.owner })}`);
      if (!answer.ok) return answer;
      const mine = positionsOf(answer.value).find((p) => p.id === intent.position && p.market === intent.market && p.side === intent.side);
      if (!mine) return failure("NOT_FOUND", "position");
      contracts = BigInt(mine.contractsMicro);
      held = { position: mine.id, marketHash: positionMarketHash(answer.value, mine.id) ?? marketHashOf(intent.market) };
      // A sell names the coin the position was paid in — the mint in the order's own place; the check holds it to a pay
      // coin and to the person's own account of it.
      const keys = [...tx.message.staticAccountKeys.map((key) => key.toBase58()), ...loaded.writable, ...loaded.readonly];
      const order = tx.message.compiledInstructions.find((ix) => keys[ix.programIdIndex] === JUPITER_PREDICTION_PROGRAM);
      const named = order ? keys[order.accountKeyIndexes[8] ?? -1] : undefined;
      payMint = named && PAY_MINTS[named] ? named : USDC_MINT;
    }
    expect = {
      kind: "order",
      owner: intent.owner,
      marketId: intent.market,
      isBuy,
      isYes: intent.side === "yes",
      payMint,
      depositRaw: isBuy ? BigInt(intent.amountRaw) : 0n,
      contractsMicro: contracts,
      // A buy: the price now and the person's slippage. A sell: Jupiter's own floor, or the person's slippage where wider.
      priceBound: priceBound(price, isBuy ? intent.slippageBps : Math.max(intent.slippageBps, JUPITER_SELL_FLOOR_BPS), isBuy),
      feeMicroUsd: isBuy ? BigInt(built.fee ?? "0") : 0n,
      held,
    };
  }

  // 2 — the bytes, checked against what the person asked.
  const checked = checkPredictionTransaction(built.transaction, loaded, expect);
  if (!checked.ok) return failure(checked.reason === "PRICE" ? "QUOTE_EXPIRED" : "ORDER_REFUSED", checked.reason === "PRICE" ? "moved" : `check:${checked.reason}`);
  const decoded = checked.decoded;
  if (intent.action === "claim" && decoded.payMint) payMint = decoded.payMint;

  // 3 — the exact bytes on mainnet, without a signature; what they move of the person's accounts.
  const watch: Watch = { owner: intent.owner, pay: ownTokenAccount(intent.owner, payMint), escrow: decoded.escrow };
  let simulated;
  let before;
  try {
    before = await readBalances(watch);
    simulated = await simulate(tx, watch);
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "network");
  }
  if (simulated.error) return simulationRefusal(simulated.logs);
  const signatures = BigInt(tx.message.header.numRequiredSignatures);
  const solCeiling = BASE_FEE_LAMPORTS * signatures + PRIORITY_CEILING_LAMPORTS + ORDER_RENT_CEILING_LAMPORTS;
  const owner = new PublicKey(intent.owner).toBuffer().toString("hex");
  const effects = judgeEffects(before, simulated.after, { action: intent.action, owner, depositRaw: expect.kind === "order" ? expect.depositRaw : 0n, solCeiling });
  if (!effects.ok) return failure("ORDER_REFUSED", `effects:${effects.reason}`);

  const pay = { mint: payMint, ...PAY_MINTS[payMint]! };
  return {
    ok: true,
    value: {
      provider: JUPITER_PROVIDER_ID,
      action: intent.action,
      side: intent.side,
      owner: intent.owner,
      event: intent.event,
      market: intent.market,
      transaction: built.transaction,
      lastValidBlockHeight: built.lastValidBlockHeight,
      pay,
      payRaw: isBuy ? decoded.depositRaw.toString() : null,
      contractsMicro: intent.action === "claim" ? null : decoded.contractsMicro.toString(),
      limitMicroUsd: intent.action === "claim" ? null : Number(decoded.limitMicroUsd),
      feeMicroUsd: intent.action === "claim" ? null : built.fee,
      payoutMicroUsd: isBuy ? decoded.contractsMicro.toString() : intent.action === "claim" ? effects.payDelta.toString() : null,
      track: decoded.order,
      simulated: { payDelta: effects.payDelta.toString(), solDelta: effects.solDelta.toString(), units: simulated.units },
      risk: JUPITER_RISK,
      note: null,
      at: Date.now(),
      signableMs: await signableFor(built.lastValidBlockHeight),
    },
  };
}

/** How long the bytes may still be signed: their blockhash's life as the chain counts it, never more than the shelf's own. */
async function signableFor(lastValid: number | null): Promise<number> {
  if (lastValid === null) return SIGNABLE_MS;
  try {
    const left = lastValid - (await blockHeight());
    return Math.max(0, Math.min(SIGNABLE_MS, left * 400));
  } catch {
    return SIGNABLE_MS;
  }
}

async function fill(track: string): Promise<Result<FillState>> {
  if (!ADDRESS.test(track)) return failure("VALIDATION_ERROR", "An order is required.");
  const answer = await read(`/orders/status/${track}`);
  if (!answer.ok) return answer.code === "NOT_FOUND" ? { ok: true, value: "pending" } : answer;
  const status = isObject(answer.value) ? str(answer.value.status) : null;
  return { ok: true, value: status === "filled" ? "filled" : status === "failed" ? "failed" : "pending" };
}

export const jupiterShelf: ShelfProvider = { id: JUPITER_PROVIDER_ID, label: JUPITER_LABEL, risk: JUPITER_RISK, trading, markets, page, positions, request, ticket, fill };
