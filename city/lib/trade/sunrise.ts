import { verifyAsync } from '@noble/ed25519';
import { getBase58Decoder, getBase58Encoder } from '@solana/kit';
import { decodeSwapWireBase64 } from '../../../lib/solana/swap-wire.ts';
import { wordsNow } from '../i18n/dict.ts';
import { postJson, type EngineFailure, type EngineResult, type FetchLike, type Timers } from './engine.ts';
import type { SignResult } from './flow.ts';
import type { Side } from './tiles.ts';
import { EXCHANGE } from './words.ts';

/**
 * A stock at the exchange's price, through Sunrise, from the card. The card's own trades go through the swap
 * engine (`flow.ts` → `/api/solana/swap/**`), where Ryntra sends the signed bytes itself. Sunrise's `rfq-fill` cannot go
 * that way: its docs send a signed transaction only to Sunrise's `POST /v1/execute` («Don't broadcast it yourself»), and
 * a buy only opens an order on the chain — a solver fills it seconds later. So this is the card's second lane, beside the
 * engine and never inside it, through the door of `lib/core/venues/sunrise/lane.server.ts` (`/api/stocks/sunrise`):
 *
 * 1. **price** — after the engine priced a USDC ↔ stock pair, the door's `quote` holds Sunrise's `rfq-fill` against the
 *    engine's own amounts; the card trades through Sunrise only when `wins` (it pays the person more, after every fee);
 * 2. **order** — the door's `order` for the connected wallet: the bytes its gate reviewed, a version-1 transaction, kept
 *    in its book under the hash of the message; the card shows what the person pays and gets;
 * 3. **sign** — the wallet signs those bytes exactly as returned (the wallet's own `signTransaction`, the path every v1
 *    transaction of Ryntra takes); what comes back is checked here: the same message, and nothing but the person's own
 *    valid signature added (`signedCheck`). A wallet that changed anything is refused before a byte leaves;
 * 4. **send** — the door's `execute`, written down first in this tab (`SunriseRecords`), so a reload reads it back;
 * 5. **follow** — the door's `status` about every two seconds — the same execute request again, as the docs ask — until
 *    Sunrise says `done`: filled, partly filled (the rest came back) or not filled (nothing traded, the money is back).
 *    After a 5xx or no answer the same request is sent again; a new quote is never signed over it.
 *
 * Nothing here holds a key, builds a transaction or decides a price: the door and Sunrise do; this only asks and shows.
 */

/** The door of the Sunrise lane. */
export const SUNRISE_DOOR = '/api/stocks/sunrise';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
/** Coins that are never a stock: the door is not asked for them. */
const NOT_STOCKS: ReadonlySet<string> = new Set([
  USDC_MINT,
  'So11111111111111111111111111111111111111112',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);

const RAW = /^[1-9]\d{0,38}$/;
const KEY = /^[0-9a-f]{64}$/;

/* ------------------------------------------------------------------ what the door answers */

/**
 * The door's `quote`: an exchange lane's price for the trade against the engine's (`lane.server.ts`,
 * `SunriseCandidate`). `venue` — whose door gave it (`exchange-door.ts` holds the two together); `settles` — where a
 * door says it before the order is built: at once, or placed now and filled later.
 */
export type SunriseCandidateBody = Readonly<{
  candidate: Readonly<{ venue: 'sunrise' | 'equities'; inRaw: string; outRaw: string }>;
  settles?: 'now' | 'later';
  wins: boolean;
  edgeBps: number | null;
  feeBps: number;
  midPriceUsd: string | null;
  midPriceAt: string | null;
  expiresAt: string | null;
  estimatedDurationMs: number | null;
}>;

/** The door's `order` (`SunriseOrderAnswer`): the bytes the wallet signs, unchanged, and what the person pays and gets. */
export type SunriseOrderBody = Readonly<{
  ok: true;
  key: string;
  transactionBase64: string;
  youPayRaw: string;
  youGetRaw: string;
  feeBps: number;
  expiresAt: string | null;
  estimatedDurationMs: number | null;
  filledInTransaction: boolean;
  programs: readonly string[];
  /** How the order settles, as its door states it — the facts of an order that fills later, for the one line before the signature. */
  settles?: OrderSettles;
}>;

/**
 * How an order settles: at once in the transaction the person signs, or placed now and filled later — then she cannot
 * cancel it meanwhile, what is not filled comes back to her wallet, and `fillWithinMs` is about how long it may wait.
 */
export type OrderSettles =
  | Readonly<{ mode: 'now' }>
  | Readonly<{ mode: 'later'; cancellable: false; unfilled: 'returned'; fillBySlot: string | null; fillWithinMs: number | null }>;

export type SunriseOrderStatus = 'PENDING' | 'OPEN' | 'FILLED' | 'PARTIALLY_FILLED' | 'CANCELLED' | 'REFUNDED' | 'FAILED';

export type SunriseOrderRow = Readonly<{
  orderId: string;
  type: string;
  status: SunriseOrderStatus | (string & {});
  details: Readonly<{
    openTxHash?: string;
    fillTxHash?: string;
    cancelTxHash?: string;
    refundTxHash?: string;
    deliveredAmountRaw?: string;
    returnedAmountRaw?: string;
  }>;
}>;

/** The door's `execute` and `status` (`SunriseSendAnswer`): where the order stands, as Sunrise last said. */
export type SunriseSendBody = Readonly<{
  ok: true;
  key: string;
  /** `SUBMITTED` — landing; `CONFIRMED` — landed, the order is open; `UNKNOWN` — Sunrise did not answer this time. */
  status: string;
  done: boolean;
  txHash: string | null;
  orders: readonly SunriseOrderRow[];
  shortRaw: string | null;
}>;

/** `person` — the connected wallet, where a door prices for a wallet (the market makers' lane); Sunrise's door is asked without it. */
export type SunriseQuoteAsk = Readonly<{ inputMint: string; outputMint: string; amountRaw: string; engine: Readonly<{ inRaw: string; outRaw: string }> | null; person?: string | null }>;

export type SunriseDoor = Readonly<{
  quote: (input: SunriseQuoteAsk) => Promise<EngineResult<Readonly<{ candidate: SunriseCandidateBody | null }>>>;
  order: (input: Readonly<{ inputMint: string; outputMint: string; amountRaw: string; person: string }>) => Promise<EngineResult<SunriseOrderBody>>;
  execute: (input: Readonly<{ key: string; signedBase64: string }>) => Promise<EngineResult<SunriseSendBody>>;
  status: (input: Readonly<{ key: string }>) => Promise<EngineResult<SunriseSendBody>>;
}>;

/** How long each of the door's answers may take: an order is simulated, a send waits for Sunrise a few seconds. */
export const SUNRISE_TIMEOUT_MS = { quote: 6_000, order: 15_000, execute: 35_000, status: 20_000 } as const;

const DEFAULT_TIMERS: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export function createSunriseDoor(fetchImpl: FetchLike = (url, init) => fetch(url, init), options: Readonly<{ timers?: Timers }> = {}): SunriseDoor {
  const timers = options.timers ?? DEFAULT_TIMERS;
  const post = <T>(body: unknown, ms: number) => postJson<T>(fetchImpl, SUNRISE_DOOR, body, ms, timers);
  return {
    quote: ({ inputMint, outputMint, amountRaw, engine }) => post({ action: 'quote', inputMint, outputMint, amountRaw, engine }, SUNRISE_TIMEOUT_MS.quote),
    order: (input) => post({ action: 'order', ...input }, SUNRISE_TIMEOUT_MS.order),
    execute: (input) => post({ action: 'execute', ...input }, SUNRISE_TIMEOUT_MS.execute),
    status: (input) => post({ action: 'status', ...input }, SUNRISE_TIMEOUT_MS.status),
  };
}

/* ------------------------------------------------------------------ which trades ask, and what an answer is */

/** A pair the door may price: USDC against a coin that can be a stock, either way. Sunrise's own list decides the rest. */
export function exchangePair(inputMint: string, outputMint: string): boolean {
  if (inputMint === USDC_MINT) return !NOT_STOCKS.has(outputMint);
  if (outputMint === USDC_MINT) return !NOT_STOCKS.has(inputMint);
  return false;
}

/** The stock of an exchange pair: the coin that is not USDC. */
export function stockOf(inputMint: string, outputMint: string): string {
  return inputMint === USDC_MINT ? outputMint : inputMint;
}

/** The door's candidate as the card trusts it: two whole amounts, a whole fee; anything else is no candidate. */
export function candidateOf(value: unknown): SunriseCandidateBody | null {
  const body = value && typeof value === 'object' ? (value as Partial<SunriseCandidateBody>) : null;
  const pair = body?.candidate;
  if (!body || !pair || !RAW.test(String(pair.inRaw)) || !RAW.test(String(pair.outRaw)) || typeof body.wins !== 'boolean') return null;
  if (typeof body.feeBps !== 'number' || !Number.isInteger(body.feeBps) || body.feeBps < 0 || body.feeBps > 100) return null;
  return body as SunriseCandidateBody;
}

function orderOf(value: unknown): SunriseOrderBody | null {
  const body = value && typeof value === 'object' ? (value as Partial<SunriseOrderBody>) : null;
  if (!body || body.ok !== true || typeof body.key !== 'string' || !KEY.test(body.key) || typeof body.transactionBase64 !== 'string') return null;
  if (!RAW.test(String(body.youPayRaw)) || !RAW.test(String(body.youGetRaw))) return null;
  if (typeof body.feeBps !== 'number' || !Number.isInteger(body.feeBps) || body.feeBps < 0 || body.feeBps > 100) return null;
  return body as SunriseOrderBody;
}

/**
 * Whether fresh bytes are no worse than the order the person read, so the wallet may open on them in the same press:
 * the same pair, no more paid than shown, a price per coin no lower, and Ryntra's fee no higher.
 */
export function sunriseNoWorse(shown: SunriseOrderBody, fresh: SunriseOrderBody): boolean {
  if (fresh.feeBps > shown.feeBps) return false;
  const paid = [BigInt(shown.youPayRaw), BigInt(fresh.youPayRaw)] as const;
  const got = [BigInt(shown.youGetRaw), BigInt(fresh.youGetRaw)] as const;
  if (paid[1] > paid[0]) return false;
  return got[1] * paid[0] >= got[0] * paid[1];
}

/** Sunrise's quote lives about ten seconds; when its time cannot be read on this clock, that is what it is given. */
export const SUNRISE_LIFE_MS = 10_000;
/** The wallet opens on bytes only while this much of their time is left; older ones are built again at the press. */
export const SUNRISE_WALLET_MIN_MS = 6_000;
/** A wallet answering on the last second still counts, by this much. */
const SUNRISE_WALLET_GRACE_MS = 1_500;

/** When the order's price stops holding, on this browser's clock. */
export function sunriseDeadline(order: Pick<SunriseOrderBody, 'expiresAt'>, receivedAt: number): number {
  const at = order.expiresAt ? Date.parse(order.expiresAt) : Number.NaN;
  const left = at - receivedAt;
  // A time already past or far off is a clock apart from Sunrise's: the quote's own life from when it arrived.
  return Number.isFinite(left) && left > 0 && left <= 60_000 ? at : receivedAt + SUNRISE_LIFE_MS;
}

/* ------------------------------------------------------------------ the wallet's answer */

export type SignedCheck = Readonly<{ ok: true; signature: string }> | Readonly<{ ok: false; code: 'SIGNED_UNREADABLE' | 'WALLET_CHANGED' | 'SIGNATURE_MISSING' | 'SIGNATURE_INVALID' }>;

const same = (a: Uint8Array | null | undefined, b: Uint8Array | null | undefined) => {
  const left = a ?? new Uint8Array(64);
  const right = b ?? new Uint8Array(64);
  return left.length === right.length && left.every((byte, at) => byte === right[at]);
};

/**
 * The wallet's answer held to the bytes it was given: the very same message, every other signer's slot as it was, and
 * the person's own signature — valid over that message — added. Anything else is another transaction: refused, never
 * sent. Returns the transaction's signature (the person pays, so hers is its id).
 */
export async function signedCheck(
  unsignedBase64: string,
  signedBase64: string,
  person: string,
  verify: (signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array) => Promise<boolean> = (signature, message, publicKey) => verifyAsync(signature, message, publicKey),
): Promise<SignedCheck> {
  const given = decodeSwapWireBase64(unsignedBase64);
  const back = decodeSwapWireBase64(signedBase64);
  if (!given.ok || !back.ok) return { ok: false, code: 'SIGNED_UNREADABLE' };
  if (!same(given.wire.messageBytes, back.wire.messageBytes)) return { ok: false, code: 'WALLET_CHANGED' };
  const signers = Object.keys(given.wire.signatures);
  if (!signers.includes(person) || Object.keys(back.wire.signatures).join() !== signers.join()) return { ok: false, code: 'WALLET_CHANGED' };
  for (const signer of signers) if (signer !== person && !same(given.wire.signatures[signer], back.wire.signatures[signer])) return { ok: false, code: 'WALLET_CHANGED' };
  const signature = back.wire.signatures[person];
  if (!signature || signature.length !== 64 || signature.every((byte) => byte === 0)) return { ok: false, code: 'SIGNATURE_MISSING' };
  let valid = false;
  try {
    valid = await verify(signature, back.wire.messageBytes, Uint8Array.from(getBase58Encoder().encode(person)));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, code: 'SIGNATURE_INVALID' };
  return { ok: true, signature: getBase58Decoder().decode(signature) };
}

/** The bytes the door gave, read before they reach a wallet: a version-1 message the person pays for and signs. */
function bytesFitFor(order: SunriseOrderBody, person: string): boolean {
  const decoded = decodeSwapWireBase64(order.transactionBase64);
  return decoded.ok && decoded.wire.version === 1 && decoded.wire.staticAccounts[0] === person && person in decoded.wire.signatures;
}

/* ------------------------------------------------------------------ where an order stands */

/** What the person traded, as Sunrise says it: `link` is the transaction to show — the fill's, else the order's. */
export type SunriseFill = Readonly<{
  link: string;
  inputMint: string;
  outputMint: string;
  /** What left the wallet for good; null when Sunrise did not say. */
  inputRaw: string | null;
  /** What arrived; null when Sunrise did not say. */
  outputRaw: string | null;
  /** What came back of the input: the rest of a partial fill, or all of it on an order not filled. */
  returnedRaw: string | null;
  partial: boolean;
}>;

/** Where an order stands: `landing` — on its way; `open` — on the chain, waiting for a solver; then its end. */
export type SunriseStand =
  | Readonly<{ kind: 'landing' }>
  | Readonly<{ kind: 'open' }>
  | Readonly<{ kind: 'filled'; fill: SunriseFill }>
  | Readonly<{ kind: 'returned'; fill: SunriseFill }>;

const sum = (values: readonly (string | undefined)[]): bigint | null => {
  let total = 0n;
  let any = false;
  for (const value of values) {
    if (typeof value !== 'string' || !/^\d{1,39}$/.test(value)) continue;
    total += BigInt(value);
    any = true;
  }
  return any ? total : null;
};

/** The trade an order was: its pair and the figures the person was shown. */
export type SunriseTrade = Readonly<{ signature: string; inputMint: string; outputMint: string; youPayRaw: string; youGetRaw: string }>;

/** An answer of the door's `execute` or `status`, read: done or not, and what came of it. */
export function standOf(sent: SunriseSendBody, trade: SunriseTrade): SunriseStand {
  if (!sent.done) return sent.status === 'CONFIRMED' || sent.orders.some((order) => order.status === 'OPEN') ? { kind: 'open' } : { kind: 'landing' };
  const filled = sent.orders.filter((order) => order.status === 'FILLED' || order.status === 'PARTIALLY_FILLED');
  const base = { inputMint: trade.inputMint, outputMint: trade.outputMint };
  if (filled.length > 0 || sent.orders.length === 0) {
    // Done with no order listed: a sale that filled as its order opened, as the docs say a sale does.
    const delivered = sum(filled.map((order) => order.details.deliveredAmountRaw));
    const returned = sum(filled.map((order) => order.details.returnedAmountRaw));
    const partial = filled.some((order) => order.status === 'PARTIALLY_FILLED') || (returned !== null && returned > 0n);
    const paid = BigInt(trade.youPayRaw);
    return {
      kind: 'filled',
      fill: {
        ...base,
        link: filled.find((order) => order.details.fillTxHash)?.details.fillTxHash ?? sent.txHash ?? trade.signature,
        inputRaw: returned === null ? (partial ? null : trade.youPayRaw) : returned < paid ? (paid - returned).toString() : null,
        outputRaw: delivered !== null ? delivered.toString() : partial ? null : trade.youGetRaw,
        returnedRaw: returned !== null && returned > 0n ? returned.toString() : null,
        partial,
      },
    };
  }
  // Cancelled, refunded or never opened: no trade, and the input is in the wallet — the docs say the three alike.
  const order = sent.orders[0]!;
  const returned = sum(sent.orders.map((entry) => entry.details.returnedAmountRaw));
  return {
    kind: 'returned',
    fill: {
      ...base,
      link: order.details.cancelTxHash ?? order.details.refundTxHash ?? order.details.openTxHash ?? sent.txHash ?? trade.signature,
      inputRaw: null,
      outputRaw: null,
      returnedRaw: returned !== null && returned > 0n ? returned.toString() : trade.youPayRaw,
      partial: false,
    },
  };
}

/* ------------------------------------------------------------------ the record of a sent order */

/** An order signed and handed to the door: kept in this tab before it goes, so a reload reads it back by its key. */
export type SunriseRecord = Readonly<{
  schema: 'ryntra.sunrise.order';
  v: 1;
  key: string;
  taker: string;
  signature: string;
  /** The same signed bytes, sent again only if the door never received them. */
  signedBase64: string;
  inputMint: string;
  outputMint: string;
  youPayRaw: string;
  youGetRaw: string;
  estimatedDurationMs: number | null;
  at: number;
}>;

export type SunriseRecords = Readonly<{ read: () => SunriseRecord | null; write: (record: SunriseRecord) => void; clear: () => void }>;

const RECORD_KEY = 'ryntra.sunrise.order.v1';

export function parseSunriseRecord(text: string | null): SunriseRecord | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<SunriseRecord>;
    if (value.schema !== 'ryntra.sunrise.order' || value.v !== 1 || typeof value.key !== 'string' || !KEY.test(value.key)) return null;
    if (typeof value.taker !== 'string' || typeof value.signature !== 'string' || typeof value.signedBase64 !== 'string') return null;
    if (typeof value.inputMint !== 'string' || typeof value.outputMint !== 'string' || !RAW.test(String(value.youPayRaw)) || !RAW.test(String(value.youGetRaw))) return null;
    return value as SunriseRecord;
  } catch {
    return null;
  }
}

export const browserSunriseRecords: SunriseRecords = {
  read: () => {
    try {
      return parseSunriseRecord(window.sessionStorage.getItem(RECORD_KEY));
    } catch {
      return null;
    }
  },
  write: (record) => {
    try {
      window.sessionStorage.setItem(RECORD_KEY, JSON.stringify(record));
    } catch {
      // Without storage the door's book still holds the order under its key.
    }
  },
  clear: () => {
    try {
      window.sessionStorage.removeItem(RECORD_KEY);
    } catch {
      // Nothing to clear.
    }
  },
};

/* ------------------------------------------------------------------ the flow */

export type SunriseIntent = Readonly<{ side: Side; inputMint: string; outputMint: string; amountRaw: string; taker: string }>;

export type SunrisePhase = 'preparing' | 'wallet' | 'sending' | 'open' | 'checking';

export type SunriseDeps = Readonly<{
  door: SunriseDoor;
  sign: (unsignedWireBase64: string) => Promise<SignResult>;
  records: SunriseRecords;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  walletDeadline?: (ms: number) => Readonly<{ done: Promise<void>; cancel: () => void }>;
  onPhase?: (phase: SunrisePhase) => void;
  verify?: (signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array) => Promise<boolean>;
}>;

export type SunrisePrepared =
  | Readonly<{ kind: 'ready'; order: SunriseOrderBody; receivedAt: number }>
  /** Sunrise takes no part in this trade now: the card trades on the engine's route, as always. */
  | Readonly<{ kind: 'aside'; code: string }>
  /** An earlier order of this pair is still on its way: no second one is built — neither here nor on the engine's route. */
  | Readonly<{ kind: 'refused'; code: string; message: string }>;

export type SunriseOutcome =
  | SunrisePrepared
  /** Fresh figures to read before the wallet opens; nothing was signed or sent. */
  | Readonly<{ kind: 'review'; order: SunriseOrderBody; receivedAt: number; note: string }>
  | Readonly<{ kind: 'refused'; code: string; message: string }>
  | Readonly<{ kind: 'cancelled'; message: string }>
  | Readonly<{ kind: 'filled'; fill: SunriseFill }>
  | Readonly<{ kind: 'returned'; fill: SunriseFill }>
  /** The order's transaction landed and failed: only the network fee moved. */
  | Readonly<{ kind: 'failed'; signature: string }>
  /** Nothing was traded and nothing can be now. */
  | Readonly<{ kind: 'nothing'; message: string }>
  /** Not known yet — `open`: the order stands at the exchange. Kept: the next press reads it again, never sends anew. */
  | Readonly<{ kind: 'unknown'; signature: string; message: string; open: boolean }>;

/** How often the order is asked after, as the docs' own loop does. */
export const SUNRISE_FOLLOW_EVERY_MS = 2_000;
/** How long the card follows an order before it says «not known yet» and keeps it for the next press. */
export function followFor(estimatedDurationMs: number | null): number {
  const estimate = typeof estimatedDurationMs === 'number' && Number.isFinite(estimatedDurationMs) ? estimatedDurationMs : 0;
  return Math.min(180_000, Math.max(60_000, estimate * 3));
}

function timerDeadline(ms: number): Readonly<{ done: Promise<void>; cancel: () => void }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return { done, cancel: () => clearTimeout(timer) };
}

/** A wallet that cannot sign a version-1 transaction (a hardware key behind an extension, an older wallet). */
export function walletRefusedV1(reason: string): boolean {
  return /unsupported.*version|version.*not.*support|transaction version|v1.*not.*support|ledger/i.test(reason);
}

/** The person's order through the door, read before any wallet sees it. Any refusal of Sunrise's steps aside quietly. */
export async function prepareSunrise(intent: SunriseIntent, deps: SunriseDeps): Promise<SunrisePrepared> {
  deps.onPhase?.('preparing');
  const answer = await deps.door.order({ inputMint: intent.inputMint, outputMint: intent.outputMint, amountRaw: intent.amountRaw, person: intent.taker });
  // An earlier order of the pair still landing steps aside too: the engine's route serves this one.
  if (!answer.ok) return { kind: 'aside', code: answer.failure.code };
  const order = orderOf(answer.value);
  if (!order) return { kind: 'aside', code: 'SUNRISE_ANSWER' };
  // Never more than was typed; the door's gate holds it too.
  if (BigInt(order.youPayRaw) > BigInt(intent.amountRaw) || !bytesFitFor(order, intent.taker)) return { kind: 'aside', code: 'SUNRISE_BYTES' };
  return { kind: 'ready', order, receivedAt: deps.now() };
}

/** Fresh figures after the price stopped holding: shown, never signed by themselves. */
async function lateReview(intent: SunriseIntent, deps: SunriseDeps): Promise<SunriseOutcome> {
  const fresh = await prepareSunrise(intent, deps);
  return fresh.kind === 'ready' ? { kind: 'review', order: fresh.order, receivedAt: fresh.receivedAt, note: wordsNow(EXCHANGE).late } : fresh;
}

/**
 * The press over the order on the card. Bytes with enough time left go to the wallet at once; older ones are built
 * fresh first and go to the wallet only when they are no worse than what is shown — else the fresh figures are shown.
 */
export async function confirmSunrise(args: Readonly<{ intent: SunriseIntent; order: SunriseOrderBody; receivedAt: number }>, deps: SunriseDeps): Promise<SunriseOutcome> {
  if (sunriseDeadline(args.order, args.receivedAt) - deps.now() >= SUNRISE_WALLET_MIN_MS) return signAndSend(args.intent, args.order, args.receivedAt, deps);
  const fresh = await prepareSunrise(args.intent, deps);
  if (fresh.kind !== 'ready') return fresh;
  if (!sunriseNoWorse(args.order, fresh.order)) return { kind: 'review', order: fresh.order, receivedAt: fresh.receivedAt, note: wordsNow(EXCHANGE).moved };
  return signAndSend(args.intent, fresh.order, fresh.receivedAt, deps);
}

async function signAndSend(intent: SunriseIntent, order: SunriseOrderBody, receivedAt: number, deps: SunriseDeps): Promise<SunriseOutcome> {
  const w = wordsNow(EXCHANGE);
  const wire = order.transactionBase64;
  const deadline = sunriseDeadline(order, receivedAt);
  deps.onPhase?.('wallet');
  const wait = (deps.walletDeadline ?? timerDeadline)(Math.max(0, deadline - deps.now()) + SUNRISE_WALLET_GRACE_MS);
  const signed = await Promise.race([deps.sign(wire), wait.done.then(() => 'TIMED_OUT' as const)]);
  wait.cancel();
  if (signed === 'TIMED_OUT') return lateReview(intent, deps);
  if (!signed.ok) return walletRefusedV1(signed.reason || '') ? { kind: 'aside', code: 'WALLET_NO_V1' } : { kind: 'cancelled', message: signed.reason || w.noSign };

  // Sunrise takes these bytes exactly as it built them: a wallet that changed anything signed another transaction.
  const check = await signedCheck(wire, signed.signedWireBase64, intent.taker, deps.verify);
  if (!check.ok) return { kind: 'refused', code: check.code, message: check.code === 'WALLET_CHANGED' ? w.walletChanged : w.checkFailed };
  // The quote no longer holds: Sunrise would refuse it. Nothing is sent; fresh figures are shown.
  if (deps.now() > deadline + SUNRISE_WALLET_GRACE_MS) return lateReview(intent, deps);

  // Written down before the send: from here on an unclear answer is read back by its key, never signed again.
  const record: SunriseRecord = {
    schema: 'ryntra.sunrise.order',
    v: 1,
    key: order.key,
    taker: intent.taker,
    signature: check.signature,
    signedBase64: signed.signedWireBase64,
    inputMint: intent.inputMint,
    outputMint: intent.outputMint,
    youPayRaw: order.youPayRaw,
    youGetRaw: order.youGetRaw,
    estimatedDurationMs: order.estimatedDurationMs,
    at: deps.now(),
  };
  deps.records.write(record);
  deps.onPhase?.('sending');
  const sent = await deps.door.execute({ key: order.key, signedBase64: signed.signedWireBase64 });
  return followSunrise(record, deps, sent);
}

/*
 * Two doors speak here, each with its own first word: Sunrise's (`SUNRISE_`) and the market makers' lane's
 * (`EQUITIES_`, `lib/core/venues/dflow-equities/lane.server.ts`). A code means the same whichever door said it.
 */
const laneCode = (code: string): string => code.replace(/^EQUITIES_/, 'SUNRISE_');
/** The market makers' door: an earlier order of the same pair may still land or fill, so no new one is built. */
export const ORDER_IN_FLIGHT = 'EQUITIES_IN_FLIGHT';

/* The order can't go through as signed (the docs' `422`s, and bytes that do not match the quote): nothing traded. */
const CANNOT_GO = /^SUNRISE_(INSUFFICIENT_SOL|INSUFFICIENT_BALANCE|SIMULATION_FAILED|TRANSACTION_EXPIRED|INVALID_TRANSACTION)$/;
/* Refused before it was sent (the docs' `409`s): nothing traded — but only while Sunrise has not said it took the order. */
const REFUSED_BEFORE_SENT = /^SUNRISE_(QUOTE_EXPIRED|PRICE_MOVED|ORDER_NOT_PLACED|MARKET_CLOSED|TRADING_PAUSED|NO_LIQUIDITY)$/;
/* Sunrise turned the request itself away: before the signed bytes ever reached it, nothing traded. */
const REQUEST_REFUSED = /^SUNRISE_(INVALID_REQUEST|UNAUTHORIZED|FORBIDDEN|GEO_BLOCKED|ADDRESS_BLOCKED|TRADING_HALTED|INVALID_TOKEN|TOKEN_NOT_SUPPORTED|PAYLOAD_TOO_LARGE)$/;
/*
 * No answer, or not one that says anything: the same request is sent again. `410 execution_expired` is among them — it
 * says Sunrise stopped tracking the execute, not that nothing traded («check the transaction before placing another
 * trade»): the door reads the order by its transaction, and the card never says «nothing traded» on it.
 */
const ASK_AGAIN = /^(TIMEOUT|NETWORK|HTTP_5\d\d|SUNRISE_RATE_LIMITED|SUNRISE_VERIFICATION_RATE_LIMITED|SUNRISE_INTERNAL_ERROR|SUNRISE_BAD_GATEWAY|SUNRISE_SERVICE_UNAVAILABLE|SUNRISE_EXECUTE_STATUS_UNKNOWN|SUNRISE_EXECUTION_EXPIRED|RATE_LIMITED)$/;

/** Whether the signed bytes may have reached Sunrise by this answer of the door's `execute`: any but a refusal before. */
const mayHaveGone = (answer: EngineResult<SunriseSendBody>): boolean => answer.ok || ASK_AGAIN.test(laneCode(answer.failure.code));

/**
 * An order handed to the door, followed to its end: the door's `status` every two seconds — the same execute request
 * again — until Sunrise says `done`. `first`: the answer of the send itself, when this follows one. A door that never
 * received the signed bytes is given the very same bytes again; a new quote is never signed here. Reads only.
 */
export async function followSunrise(record: SunriseRecord, deps: SunriseDeps, first?: EngineResult<SunriseSendBody>): Promise<SunriseOutcome> {
  const w = wordsNow(EXCHANGE);
  const trade: SunriseTrade = { signature: record.signature, inputMint: record.inputMint, outputMint: record.outputMint, youPayRaw: record.youPayRaw, youGetRaw: record.youGetRaw };
  const until = deps.now() + followFor(record.estimatedDurationMs);
  /* Whether Sunrise has said it took the order: after that, a refusal of a later ask is no news of the order. */
  let taken = false;
  /*
   * Whether the signed bytes may have reached Sunrise: after the send's own answer, as it says; read back after a reload,
   * yes until the door says it never received them. While they may have, only Sunrise's own word says «nothing traded».
   */
  let reached = first ? mayHaveGone(first) : true;
  let open = false;
  let resent = 0;
  let answer = first ?? null;
  if (!first) deps.onPhase?.('checking');
  for (;;) {
    if (answer) {
      if (answer.ok) {
        const sent = answer.value;
        if (sent.status !== 'UNKNOWN') taken = true;
        const stand = standOf(sent, trade);
        if (stand.kind === 'filled' || stand.kind === 'returned') {
          deps.records.clear();
          return stand;
        }
        if (stand.kind === 'open' && !open) {
          open = true;
          deps.onPhase?.('open');
        }
      } else {
        const outcome = refusalOutcome(answer.failure, record, taken, reached, w);
        if (outcome) return outcome;
      }
    }
    if (deps.now() >= until) return { kind: 'unknown', signature: record.signature, message: open ? w.stillOpen : w.notKnown, open };
    await deps.sleep(SUNRISE_FOLLOW_EVERY_MS);
    answer = await deps.door.status({ key: record.key });
    // The door holds the order but never received its signed bytes: the very same bytes, at most a few times.
    if (!answer.ok && laneCode(answer.failure.code) === 'SUNRISE_UNKNOWN' && !taken && resent < 3) {
      resent += 1;
      // The door says it never relayed them: until this send answers, they have not reached Sunrise.
      reached = false;
      answer = await deps.door.execute({ key: record.key, signedBase64: record.signedBase64 });
      if (mayHaveGone(answer)) reached = true;
      if (!answer.ok && laneCode(answer.failure.code) === 'SUNRISE_UNKNOWN') return { kind: 'unknown', signature: record.signature, message: w.cantRead, open: false };
    }
  }

  function refusalOutcome(failure: EngineFailure, entry: SunriseRecord, took: boolean, gone: boolean, words: typeof w): SunriseOutcome | null {
    const code = laneCode(failure.code);
    if (code === 'SUNRISE_TRANSACTION_FAILED') {
      deps.records.clear();
      return { kind: 'failed', signature: entry.signature };
    }
    // «Nothing traded» only on Sunrise's own word of it, or where the signed bytes never reached Sunrise at all.
    const refusedBefore = !gone && (REQUEST_REFUSED.test(code) || code === 'SUNRISE_SIGNED' || code === 'SUNRISE_OFF' || code === 'NOT_FOUND');
    if (CANNOT_GO.test(code) || (!took && REFUSED_BEFORE_SENT.test(code)) || refusedBefore) {
      deps.records.clear();
      return code === 'SUNRISE_SIGNED' ? { kind: 'refused', code: failure.code, message: words.checkFailed } : { kind: 'nothing', message: words.notTraded };
    }
    if (ASK_AGAIN.test(code) || code === 'SUNRISE_UNKNOWN') return null;
    // Anything else once the bytes may have reached Sunrise says nothing of the order: asked again until the time runs out.
    return took || gone ? null : { kind: 'unknown', signature: entry.signature, message: words.cantRead, open: false };
  }
}
