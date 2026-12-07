import { create } from 'zustand';
import { dollarsFromMicro, MIN_COLLATERAL_MICRO } from '../../../lib/phoenix/collateral-model.ts';
import type { HistoryKind } from '../../../lib/phoenix/history.ts';
import { symbolKey, type FuturesBook, type FuturesCandles, type FuturesFunding, type FuturesMarket, type FuturesMarkets } from '../../../lib/phoenix/market-data.ts';
import type { OrderRelay, PerpSide } from '../../../lib/phoenix/orders-model.ts';
import { scaleReviewWiresOk } from '../../../lib/phoenix/scale-check.ts';
import { MAX_SIGNABLE_WINDOW_MS } from '../../../lib/solana/blockhash-life.ts';
import { walletSignsV1 } from '../../../lib/solana/wallet.client.ts';
import { citySigner } from '../app-bridge/route.ts';
import { wordsNow } from '../i18n/dict.ts';
import type { AccountRead } from './account.ts';
import { closingOnlyNow, delegateFor, orderDelegateFor, walletMarginNow } from './flag.ts';
import {
  createExchangeEngine,
  type CollateralBody,
  type CollateralReview,
  type CollateralStates,
  type ExchangeEngine,
  type History,
  type OrderBody,
  type OrderReview,
  type OrderStates,
  type TicketFigures,
  type TicketQuery,
} from './engine.ts';
import { boundWorse, checkCollateral, checkOrder, collateralReceipt, expectsFills, fillsRead, followOrder, orderReceipt, pacedReview, relayOrder, reviewFresh, sendCollateral, walletSignature, type CollateralReceipt, type OrderReceipt, type SignMany, type SignOne } from './flow.ts';
import { clampLeverage } from './markets.ts';
import { AGAIN, refusalWords } from './refusals.ts';
import { CHART_DEFAULT, type ChartTimeframe } from './candles.ts';
import { draftFor, draftIssue, feeBpsOf, figuresKeyOf, maxKeyOf, microOf, newDraft, openBody, sizeLotsOf, ticketQuery, type Draft, type DraftIssue } from './ticket.ts';
import { EX_NOTICES } from './words.ts';

/**
 * The Exchange's state: which market is open, Phoenix's markets and the funding now, the connected wallet's account,
 * what the engine's gates let it do, the ticket and the engine's figures for it, the one Review on screen, and where
 * an action is. A Review is built only from a tap and every figure the person signs is on it before the one amber
 * tap; a tap on a Review too old to sign builds it again and shows it first.
 */

export type Connection = Readonly<{ wallet: string; address: string }>;

/** The phone's tabs; on a desk the ticket stands beside the other four. */
export type Tab = 'trade' | 'book' | 'positions' | 'orders' | 'history';

export type Phase = 'idle' | 'reviewing' | 'wallet' | 'sending' | 'done';
export const BUSY: ReadonlySet<Phase> = new Set(['reviewing', 'wallet', 'sending']);
/** What holds the window in place: a signature in the wallet or bytes on their way. A Review being built is a read. */
export const LOCKED: ReadonlySet<Phase> = new Set(['wallet', 'sending']);

/** What a Review is of, so the card can name it. */
export type Intent =
  | Readonly<{ kind: 'open' }>
  | Readonly<{ kind: 'scale' }>
  | Readonly<{ kind: 'close'; symbol: string }>
  | Readonly<{ kind: 'protect'; symbol: string }>
  | Readonly<{ kind: 'cancel'; symbol: string; leg: 'tp' | 'sl' | null }>
  | Readonly<{ kind: 'cancelAll'; symbol: string }>
  | Readonly<{ kind: 'deposit' | 'withdraw' }>;

export type Pending =
  | Readonly<{ kind: 'order'; intent: Intent; owner: string; body: OrderBody; review: OrderReview; at: number }>
  | Readonly<{ kind: 'collateral'; intent: Intent; owner: string; body: CollateralBody; review: CollateralReview; at: number }>;

export type Result =
  /** `reading` — the order landed and Phoenix's record of its fill is still being read: the ticket is free meanwhile. */
  | Readonly<{ kind: 'order'; intent: Intent; owner: string; review: OrderReview; receipt: OrderReceipt; reading?: boolean }>
  | Readonly<{ kind: 'collateral'; intent: Intent; owner: string; review: CollateralReview; receipt: CollateralReceipt }>;

/**
 * An exit sent in one tap from its own row (the device's key signs it): where it is. `building` — the engine builds and
 * checks the bytes; `sending` — the key signs them; `sent` — they are with the relay, on their way to the chain.
 */
export type Flight = Readonly<{ token: number; intent: Intent; stage: 'building' | 'sending' | 'sent' }>;

/**
 * What the last one-tap exit came to, said in one line by the table it was pressed in: the chain's and Phoenix's word
 * (`receipt`; `landed` — the chain confirmed it; `reading` — Phoenix's record of the fill is still being asked, and the
 * line will get its figures), or the code of why nothing was sent.
 */
export type Quick = Readonly<{ token: number; key: string; intent: Intent; owner: string }> &
  (Readonly<{ ok: true; review: OrderReview; receipt: OrderReceipt; landed: boolean; reading: boolean }> | Readonly<{ ok: false; code: string }>);

/** One line under the figures: a fresh Review to read again, or why nothing happened. */
export type Notice = Readonly<{ tone: 'warn' | 'error'; text: string; again: boolean }>;

/**
 * One more transaction the wallet signs in the same approval as the order: the bet beside a perp. It is only
 * signed here, never sent: `signed` hands its signed bytes back the moment the wallet answers, and the caller sends them
 * after the order lands. With the trader's key the order needs no wallet, so the wallet signs this alone, first — a «no»
 * there sends nothing at all. Bytes not signed by the connected wallet stop the order before it is sent.
 */
export type Cosign = Readonly<{ wire: string; signed: (signedWire: string) => void }>;

type Read<T> = Readonly<{ status: 'idle' | 'loading' | 'ready' | 'failed'; value: T | null; at: number | null }>;
const IDLE = { status: 'idle', value: null, at: null } as const;

export type CollateralForm = Readonly<{ action: 'deposit' | 'withdraw'; text: string }>;
export type ProtectForm = Readonly<{ symbol: string; side: PerpSide; tp: string; sl: string }>;

export type ExchangeEnv = Readonly<{
  engine: ExchangeEngine;
  sign: (connection: Connection) => SignOne;
  signMany?: (connection: Connection) => SignMany;
  /** Whether this wallet signs v1 transactions: the engine then builds that format. */
  v1: (connection: Connection) => boolean;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** After a move of collateral: the wallet's coins are read again, for an RPC that lags. */
  refreshHoldings: (delaysMs?: readonly number[]) => void;
  followMs?: number;
  followEveryMs?: number;
}>;

/** How long the wallet is waited for: the longest life of a Review's bytes, and a little more. */
const WALLET_WAIT_MS = MAX_SIGNABLE_WINDOW_MS + 10_000;

const browserEnv = (): ExchangeEnv => ({
  engine: createExchangeEngine(),
  sign: (connection) => async (unsigned) => {
    // A wallet that never answers would hold the window for good: past the bytes' life an answer can no longer be sent.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ ok: false; timedOut: true }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, timedOut: true }), WALLET_WAIT_MS);
    });
    const asked = citySigner
      .signTransaction({ wallet: connection.wallet, address: connection.address, unsignedWireBase64: unsigned, chain: 'solana:mainnet' })
      .then((signed) => (signed.ok ? { ok: true as const, signed: signed.signedWireBase64 } : { ok: false as const }));
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  },
  signMany: (connection) => async (unsigned) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ ok: false; timedOut: true }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, timedOut: true }), WALLET_WAIT_MS);
    });
    const asked = citySigner
      .signTransactions({ wallet: connection.wallet, address: connection.address, unsignedWireBase64: unsigned, chain: 'solana:mainnet' })
      .then((signed) => (signed.ok ? { ok: true as const, signed: signed.signedWireBase64 } : { ok: false as const }));
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  },
  v1: (connection) => {
    try {
      return walletSignsV1(connection.wallet);
    } catch {
      return false;
    }
  },
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  refreshHoldings: () => {},
});

let env: ExchangeEnv | null = null;
const exchangeEnv = (): ExchangeEnv => (env ??= browserEnv());

/** Tests and the layer put their own reach here. */
export function setExchangeEnv(next: Partial<ExchangeEnv>): void {
  env = { ...exchangeEnv(), ...next };
}

/** The market the dock opens on before any other was chosen. */
export const DEFAULT_SYMBOL = 'SOL';

/** The markets are read again after this long, when someone asks for them. */
export const MARKETS_FRESH_MS = 60_000;

type Store = {
  open: boolean;
  symbol: string | null;
  tab: Tab;
  picking: boolean;
  markets: Read<FuturesMarkets>;
  funding: Read<FuturesFunding>;
  /** The open market's order book, while its tab is on screen. */
  book: Read<FuturesBook>;
  /** The open market's bars at the chart's interval, while the chart is on screen. */
  candles: Read<FuturesCandles>;
  chartTimeframe: ChartTimeframe;
  /** The wallet every read below is for; another wallet starts from nothing. */
  owner: string | null;
  account: AccountRead;
  orderStates: OrderStates | null;
  collateralStates: CollateralStates | null;
  historyKind: HistoryKind;
  history: Read<History>;
  draft: Draft;
  figures: Readonly<{ key: string; value: TicketFigures; at: number }> | null;
  figuresRead: 'idle' | 'loading' | 'failed';
  /** The engine's most for the question without its size: with the wallet's USDC, and on the account alone. */
  maxFor: Readonly<{ key: string; maxLots: string | null; accountMaxLots?: string | null; at: number }> | null;
  /** The action a Review is being built for, or was refused for: the card names it while it waits or says no. */
  asking: Intent | null;
  pending: Pending | null;
  phase: Phase;
  result: Result | null;
  notice: Notice | null;
  collateralForm: CollateralForm | null;
  protectForm: ProtectForm | null;
  /** The exits on their way in one tap, by the row they were pressed in: a row in flight takes no second press. */
  flights: Readonly<Record<string, Flight>>;
  /** What the last one-tap exit came to. */
  quick: Quick | null;
  /** True while «Check again» is polling transaction status on-chain. */
  rechecking: boolean;
  /**
   * A Review of the ticket's open built ahead for the trader's key while the person types: the tap takes it at
   * once — only for this very order, this wallet and key, and only while it is young — so the tap only signs and sends.
   */
  prepared: Readonly<{ key: string; owner: string; signer: string; review: OrderReview; at: number }> | null;

  show: (symbol?: string | null) => void;
  /** Close, unless a signature or a send holds the window. */
  hide: () => void;
  setTab: (tab: Tab) => void;
  setPicking: (on: boolean) => void;
  choose: (symbol: string) => void;
  loadMarkets: (force?: boolean) => Promise<void>;
  loadFunding: () => Promise<void>;
  loadBook: () => Promise<void>;
  loadCandles: () => Promise<void>;
  setChartTimeframe: (timeframe: ChartTimeframe) => void;
  /** The wallet the reads are for: another one forgets the last one's account, gates, history and Review. */
  follow: (owner: string | null) => void;
  loadAccount: () => Promise<void>;
  loadGates: () => Promise<void>;
  setHistoryKind: (kind: HistoryKind) => void;
  loadHistory: () => Promise<void>;
  setDraft: (patch: Partial<Draft>) => void;
  readFigures: () => Promise<void>;
  /**
   * Build the Review of an order — the ticket's open, or a position's close, TP/SL or a cancel. `wallet` — for the
   * wallet's own signature, whatever key is named: the way an exit takes when the key could not sign it.
   */
  review: (connection: Connection, intent: Intent, body?: OrderBody | null, options?: Readonly<{ wallet?: boolean }>) => Promise<void>;
  /** The ticket's open built ahead for the trader's key (`prepared`): nothing is signed or sent; another wallet's never kept. */
  prepare: (connection: Connection, body: OrderBody) => Promise<void>;
  /**
   * An exit from its own row — a close, a cut, a cancel, a stop: with a device key that signs here it goes at once, one
   * press and no Review screen — built and checked by the engine exactly as a Review is, signed by the key, sent once;
   * the row says where it is and the table what it came to. Without such a key it is the Review's, for the wallet.
   * `key` names the row: a second press while its exit is on its way sends nothing.
   */
  act: (connection: Connection, intent: Intent, body: OrderBody, key: string) => Promise<void>;
  /** The last one-tap exit's line, let go. */
  dismissQuick: () => void;
  /**
   * The one amber tap: sign what the Review shows, or build it again when it is too old to sign. `cosign` — a second
   * transaction the same wallet approval signs (`Cosign`); only an order's Review takes one.
   */
  confirm: (connection: Connection, cosign?: Cosign | null) => Promise<void>;
  /** Ask the chain again about an action whose outcome it has not said yet. Reading only. */
  recheck: () => Promise<void>;
  /** Away from a Review or an outcome, back to the ticket. */
  back: () => void;
  openCollateral: (action: 'deposit' | 'withdraw' | null) => void;
  setCollateralText: (text: string) => void;
  reviewCollateral: (connection: Connection) => Promise<void>;
  openProtect: (form: ProtectForm | null) => void;
  setProtect: (patch: Partial<Pick<ProtectForm, 'tp' | 'sl'>>) => void;
};

let marketsTicket = 0;
let fundingTicket = 0;
let bookTicket = 0;
let candlesTicket = 0;
let accountTicket = 0;
let gatesTicket = 0;
let historyTicket = 0;
let figuresTicket = 0;
let reviewTicket = 0;
/** The order a Review is being built ahead for: one at a time, never twice for the same order. */
let preparing: string | null = null;
/** A Review built ahead is taken by the tap only this young: a market order's worst price stays near the mark. */
export const PREPARED_MS = 12_000;
/** And built again this often while it stands — not sooner. */
export const PREPARE_EVERY_MS = 10_000;
/** Never two builds ahead closer than this, whatever the order: a size the mark moves a lot at a time is not built each beat. */
const PREPARE_GAP_MS = 4_000;
let preparedLast = -Infinity;
/** The order as the key sends it: what a Review built ahead is kept under. */
const preparedKey = (body: OrderBody): string => JSON.stringify(body);
let flightToken = 0;
let checking = false;
let marketsRead: Promise<void> | null = null;

/** The market whose window is open, from the markets read. */
export function currentMarket(st: Pick<Store, 'symbol' | 'markets'>): FuturesMarket | null {
  if (!st.symbol) return null;
  const key = symbolKey(st.symbol);
  return st.markets.value?.markets.find((market) => symbolKey(market.symbol) === key) ?? null;
}

export type TicketView = Readonly<{
  market: FuturesMarket | null;
  /** The order's size in base lots, from what is typed or the share of the engine's most. */
  lots: bigint | null;
  query: TicketQuery | null;
  /** The engine's figures for exactly this question; null while they are being read or the question changed. */
  figures: TicketFigures | null;
  /** The engine's most for this question without its size. */
  maxLots: string | null;
  issue: DraftIssue | null;
}>;

/** The ticket as it stands now, and the engine's figures only when they answer this very question. */
/** The wallet's USDC the order may bring as margin: where the screen asks for it and the deposit gate is open. */
export function walletMicroOf(states: CollateralStates | null | undefined): bigint | null {
  if (!walletMarginNow() || !states?.deposit || !states.walletUsdc || !/^\d+$/.test(states.walletUsdc)) return null;
  return BigInt(states.walletUsdc);
}

/**
 * `keyOpens` — the trader's key opens for this wallet now: a share and «Max» are of the account's own free
 * collateral, so the order goes by the key without the wallet's window; an empty account counts the wallet's USDC as
 * before, the wallet signing the margin it brings. Absent — the key the Exchange is wired to now.
 */
export function ticketView(st: Pick<Store, 'symbol' | 'markets' | 'owner' | 'draft' | 'figures' | 'maxFor' | 'orderStates'> & Partial<Pick<Store, 'collateralStates'>> & Readonly<{ keyOpens?: boolean }>): TicketView {
  const market = currentMarket(st);
  if (!market) return { market: null, lots: null, query: null, figures: null, maxLots: null, issue: null };
  const fee = feeBpsOf(market, st.orderStates?.builderBps);
  const wallet = walletMicroOf(st.collateralStates);
  const base = ticketQuery(st.owner, market, st.draft, null, fee, wallet);
  const most = base && st.maxFor?.key === maxKeyOf(base) ? st.maxFor : null;
  const keyOpens = st.keyOpens ?? (st.owner ? orderDelegateFor(st.owner)?.opens === true : false);
  const own = most?.accountMaxLots;
  const maxLots = most === null ? null : keyOpens && typeof own === 'string' && /^\d+$/.test(own) && BigInt(own) > 0n ? own : most.maxLots;
  const lots = sizeLotsOf(st.draft, market, maxLots);
  const query = ticketQuery(st.owner, market, st.draft, lots, fee, wallet);
  const figures = query && st.figures?.key === figuresKeyOf(query) ? st.figures.value : null;
  return { market, lots, query, figures, maxLots, issue: draftIssue(st.draft, market, lots) };
}

/** What a collateral form may move, and why not, by the engine's figures: its least, the wallet, the account, the check. */
export type CollateralCheck = Readonly<{ amount: bigint | null; issue: 'MIN' | 'WALLET' | 'WITHDRAWABLE' | 'CANARY' | null; maxMicro: bigint | null }>;

export function collateralCheck(form: CollateralForm, states: CollateralStates | null, withdrawableMicro: bigint | null): CollateralCheck {
  const amount = microOf(form.text);
  const wallet = states?.walletUsdc && /^\d+$/.test(states.walletUsdc) ? BigInt(states.walletUsdc) : null;
  const canary = states?.maxMicro && /^\d+$/.test(states.maxMicro) ? BigInt(states.maxMicro) : null;
  const room = form.action === 'deposit' ? wallet : withdrawableMicro;
  const maxMicro = room === null ? canary : canary === null ? room : room < canary ? room : canary;
  if (amount === null) return { amount, issue: null, maxMicro };
  if (amount < MIN_COLLATERAL_MICRO) return { amount, issue: 'MIN', maxMicro };
  if (form.action === 'deposit' && wallet !== null && amount > wallet) return { amount, issue: 'WALLET', maxMicro };
  if (form.action === 'withdraw' && withdrawableMicro !== null && amount > withdrawableMicro) return { amount, issue: 'WITHDRAWABLE', maxMicro };
  if (canary !== null && amount > canary) return { amount, issue: 'CANARY', maxMicro };
  return { amount, issue: null, maxMicro };
}

export const maxText = (micro: bigint | null): string => (micro === null ? '' : dollarsFromMicro(micro));

/* The moments' words, read in the language of the moment they are said (`words.ts`). */
const LOST = () => wordsNow(EX_NOTICES).lost;
const OLD = () => wordsNow(EX_NOTICES).old;
const AGED = () => wordsNow(EX_NOTICES).aged;
const BROKEN = () => wordsNow(EX_NOTICES).broken;
/** After an action the account is read again at once and once more this much later, for Phoenix's record to catch up. */
const AFTER_MS = 6_000;
/** After a one-tap exit the account is read at once and again at these beats: the row shows the chain's word, not the next slow poll's. */
const QUICK_AFTER_MS = [1_500, AFTER_MS] as const;
/** How often Phoenix's record is asked for a one-tap exit's fill once the chain confirmed it. */
const QUICK_FOLLOW_MS = 1_500;
/** A one-tap exit whose bytes aged before they left is built once more by itself; then it is the person's press. */
const QUICK_ROUNDS = 2;
/**
 * A Review of an exit that aged — while it was read, or while the wallet's window waited — is built again and goes on to
 * the signature by itself this many times, as long as its terms did not move against the person; then it is shown first.
 */
const SELF_RENEWALS = 3;

// The engine's own message is for developers: a person reads the code's words (`refusals.ts`).
const refusal = (code: string): Notice => ({ tone: 'error', text: refusalWords(code), again: AGAIN.has(code) || /^HTTP_5\d\d$/.test(code) });

/** Verifies every unsigned Scale transaction in the browser against user-originated body + public market catalog. */
function scaleWiresTrusted(st: Pick<Store, 'markets' | 'orderStates'>, owner: string, payer: string, body: OrderBody, review: OrderReview): boolean {
  if (body.kind !== 'scale' && review.kind !== 'scale') return true;
  if (body.kind !== 'scale' || review.kind !== 'scale') return false;
  const market = st.markets.value?.markets.find((entry) => symbolKey(entry.symbol) === symbolKey(body.symbol)) ?? null;
  const states = st.orderStates;
  const builder = states ? (states.builder ? (states.builderAddress ?? undefined) : null) : undefined;
  const depositMicro = body.deposit && /^\d+$/.test(body.deposit) ? BigInt(body.deposit) : 0n;
  return scaleReviewWiresOk(review, {
    owner,
    payer,
    side: body.side,
    tif: body.tif ?? 'gtc',
    reduceOnly: body.reduceOnly === true,
    depositMicro,
    rungs: body.orders.map((o) => ({ priceTicks: o.price, sizeLots: o.size })),
    orderbook: market?.orderbook ?? null,
    spline: market?.spline ?? null,
    builder,
  }).ok;
}

export const useExchange = create<Store>((set, get) => ({
  open: false,
  symbol: null,
  tab: 'trade',
  picking: false,
  markets: IDLE,
  funding: IDLE,
  book: IDLE,
  candles: IDLE,
  chartTimeframe: CHART_DEFAULT,
  owner: null,
  account: IDLE,
  orderStates: null,
  collateralStates: null,
  historyKind: 'trades',
  history: IDLE,
  draft: newDraft(),
  figures: null,
  figuresRead: 'idle',
  maxFor: null,
  asking: null,
  pending: null,
  phase: 'idle',
  result: null,
  notice: null,
  collateralForm: null,
  protectForm: null,
  flights: {},
  quick: null,
  rechecking: false,
  prepared: null,

  show: (symbol) => {
    const st = get();
    // From a tower: its market. From the dock: the market last open, else Solana's own.
    const want = symbol ?? st.symbol ?? DEFAULT_SYMBOL;
    if ((!st.symbol || symbolKey(want) !== symbolKey(st.symbol)) && !LOCKED.has(st.phase)) get().choose(want);
    set({ open: true, picking: false, tab: symbol ? 'trade' : get().tab });
    void get().loadMarkets();
  },
  hide: () => {
    if (LOCKED.has(get().phase)) return;
    reviewTicket += 1;
    set({ open: false, picking: false, asking: null, pending: null, result: null, notice: null, collateralForm: null, protectForm: null, phase: 'idle' });
  },
  setTab: (tab) => set({ tab }),
  setPicking: (picking) => set({ picking }),
  choose: (symbol) => {
    // A Review being built for the last market is let go; only a signature holds the market in place.
    if (LOCKED.has(get().phase)) return;
    const st = get();
    const market = st.markets.value?.markets.find((entry) => symbolKey(entry.symbol) === symbolKey(symbol)) ?? null;
    reviewTicket += 1;
    set({
      symbol: market?.symbol ?? symbol,
      picking: false,
      draft: market ? draftFor(market, st.draft) : newDraft(),
      figures: null,
      figuresRead: 'idle',
      maxFor: null,
      asking: null,
      pending: null,
      result: null,
      notice: null,
      phase: 'idle',
      funding: IDLE,
      book: IDLE,
      candles: IDLE,
      protectForm: null,
    });
    bookTicket += 1;
    candlesTicket += 1;
    void get().loadFunding();
  },

  loadMarkets: async (force) => {
    const st = get();
    if (!force && st.markets.status === 'ready' && st.markets.at !== null && exchangeEnv().now() - st.markets.at < MARKETS_FRESH_MS) return;
    // One read at a time: a tower card and the window asking together share it.
    if (marketsRead) return marketsRead;
    const ticket = ++marketsTicket;
    set({ markets: { ...st.markets, status: st.markets.value ? st.markets.status : 'loading' } });
    marketsRead = exchangeEnv()
      .engine.markets()
      .then((answer) => {
        if (ticket !== marketsTicket) return;
        if (!answer.ok || !Array.isArray(answer.value.markets)) {
          // A refused read keeps the last markets on screen with their own time, marked as delayed.
          set((now) => ({ markets: { ...now.markets, status: 'failed' } }));
          return;
        }
        set({ markets: { status: 'ready', value: answer.value, at: exchangeEnv().now() } });
        settleChoice();
      })
      .finally(() => {
        marketsRead = null;
      });
    return marketsRead;
  },

  loadFunding: async () => {
    const symbol = get().symbol;
    if (!symbol) return;
    const ticket = ++fundingTicket;
    const answer = await exchangeEnv().engine.funding(symbol);
    if (ticket !== fundingTicket || get().symbol !== symbol) return;
    set(answer.ok ? { funding: { status: 'ready', value: answer.value, at: exchangeEnv().now() } } : (now) => ({ funding: { ...now.funding, status: 'failed' } }));
  },

  loadBook: async () => {
    const symbol = get().symbol;
    if (!symbol) return;
    const ticket = ++bookTicket;
    const answer = await exchangeEnv().engine.book(symbol);
    if (ticket !== bookTicket || get().symbol !== symbol) return;
    // A refused read keeps the last book on screen with its own time; the tab then says it is delayed.
    set(answer.ok && Array.isArray(answer.value?.bids) && Array.isArray(answer.value?.asks) ? { book: { status: 'ready', value: answer.value, at: exchangeEnv().now() } } : (now) => ({ book: { ...now.book, status: 'failed' } }));
  },

  loadCandles: async () => {
    const { symbol, chartTimeframe } = get();
    if (!symbol) return;
    const ticket = ++candlesTicket;
    const answer = await exchangeEnv().engine.candles(symbol, chartTimeframe);
    if (ticket !== candlesTicket || get().symbol !== symbol || get().chartTimeframe !== chartTimeframe) return;
    // A refused read keeps the last bars on screen; the chart draws only a read of its own market and interval.
    set(answer.ok && Array.isArray(answer.value?.last) ? { candles: { status: 'ready', value: answer.value, at: exchangeEnv().now() } } : (now) => ({ candles: { ...now.candles, status: 'failed' } }));
  },

  setChartTimeframe: (chartTimeframe) => {
    if (get().chartTimeframe === chartTimeframe) return;
    candlesTicket += 1;
    set({ chartTimeframe, candles: IDLE });
    void get().loadCandles();
  },

  follow: (owner) => {
    if (get().owner === owner) return;
    accountTicket += 1;
    gatesTicket += 1;
    historyTicket += 1;
    figuresTicket += 1;
    const st = get();
    // A Review or an outcome of the last wallet is not this one's; one under a signature stays to its end.
    const keep = LOCKED.has(st.phase);
    if (!keep) reviewTicket += 1;
    set({
      owner,
      account: IDLE,
      orderStates: null,
      collateralStates: null,
      history: IDLE,
      figures: null,
      figuresRead: 'idle',
      maxFor: null,
      // Another wallet's exits on their way are not this one's rows: they end on the chain, unseen here.
      flights: {},
      quick: null,
      prepared: null,
      ...(keep ? {} : { asking: null, pending: null, result: null, notice: null, phase: 'idle' as const, collateralForm: null, protectForm: null }),
    });
  },

  loadAccount: async () => {
    const owner = get().owner;
    if (!owner) return;
    const ticket = ++accountTicket;
    set((now) => ({ account: { ...now.account, status: now.account.value ? now.account.status : 'loading' } }));
    const answer = await exchangeEnv().engine.account(owner);
    if (ticket !== accountTicket || get().owner !== owner) return;
    if (answer.ok && answer.value && answer.value.wallet === owner) set({ account: { status: 'ready', value: answer.value, at: exchangeEnv().now() } });
    // A failed read keeps the last account on screen with its own time; the health then says the data is old.
    else set((now) => ({ account: { ...now.account, status: 'failed' } }));
  },

  loadGates: async () => {
    const owner = get().owner;
    if (!owner) return;
    const ticket = ++gatesTicket;
    const engine = exchangeEnv().engine;
    const [orders, collateral] = await Promise.all([engine.orderStates(owner), engine.collateralStates(owner)]);
    if (ticket !== gatesTicket || get().owner !== owner) return;
    // An answer that did not come is never read as «open»: the gate stays as it was, closed until the engine says so.
    set((now) => ({ orderStates: orders.ok ? orders.value : now.orderStates, collateralStates: collateral.ok ? collateral.value : now.collateralStates }));
  },

  setHistoryKind: (historyKind) => {
    if (historyKind === get().historyKind) return;
    historyTicket += 1;
    set({ historyKind, history: IDLE });
    void get().loadHistory();
  },
  loadHistory: async () => {
    const { owner, historyKind } = get();
    if (!owner) return;
    const ticket = ++historyTicket;
    set((now) => ({ history: { ...now.history, status: now.history.value ? now.history.status : 'loading' } }));
    const answer = await exchangeEnv().engine.history(owner, historyKind, null);
    if (ticket !== historyTicket || get().owner !== owner || get().historyKind !== historyKind) return;
    set(answer.ok ? { history: { status: 'ready', value: answer.value, at: exchangeEnv().now() } } : (now) => ({ history: { ...now.history, status: 'failed' } }));
  },

  setDraft: (patch) => {
    const st = get();
    if (BUSY.has(st.phase)) return;
    const market = currentMarket(st);
    const draft = { ...st.draft, ...patch };
    const leverage = market ? clampLeverage(draft.leverage, market.maxLeverage) : draft.leverage;
    // A new choice drops a Review of the old one: what is signed is always what the ticket shows.
    const dropPending = st.pending?.kind === 'order' && (st.pending.intent.kind === 'open' || st.pending.intent.kind === 'scale');
    if (dropPending) reviewTicket += 1;
    set({
      /* Another order type starts from its own time in force; TP/SL go with either. */
      draft: { ...draft, leverage, tif: patch.type !== undefined && patch.type !== st.draft.type ? null : draft.tif },
      ...(dropPending ? { pending: null } : {}),
      notice: null,
    });
  },

  readFigures: async () => {
    const owner = get().owner;
    if (!owner) return;
    const engine = exchangeEnv().engine;
    let view = ticketView(get());
    if (!view.market || !view.query) return;
    const ticket = ++figuresTicket;
    // A share of the most needs the most first: the question without its size.
    if (get().draft.size.kind === 'share' && view.maxLots === null) {
      const base = { ...view.query, sizeLots: null };
      set({ figuresRead: 'loading' });
      const most = await engine.ticket(base);
      if (ticket !== figuresTicket) return;
      if (!most.ok) return set({ figuresRead: 'failed' });
      set({ maxFor: { key: maxKeyOf(base), maxLots: most.value.maxLots, accountMaxLots: most.value.accountMaxLots ?? null, at: exchangeEnv().now() }, figures: { key: figuresKeyOf(base), value: most.value, at: exchangeEnv().now() } });
      view = ticketView(get());
      if (!view.query || view.query.sizeLots === null) return set({ figuresRead: 'idle' });
    }
    const query = view.query!;
    set({ figuresRead: 'loading' });
    const answer = await engine.ticket(query);
    if (ticket !== figuresTicket) return;
    if (!answer.ok) return set({ figuresRead: 'failed' });
    const at = exchangeEnv().now();
    set({ figures: { key: figuresKeyOf(query), value: answer.value, at }, maxFor: { key: maxKeyOf(query), maxLots: answer.value.maxLots, accountMaxLots: answer.value.accountMaxLots ?? null, at }, figuresRead: 'idle' });
  },

  review: async (connection, intent, given, options) => {
    const st = get();
    if (BUSY.has(st.phase)) return;
    // Closing out: nothing new opens from the city, whatever asks.
    if (closingOnlyNow() && intent.kind === 'open') return;
    if (closingOnlyNow() && intent.kind === 'scale' && !(given?.kind === 'scale' && given.reduceOnly)) return;
    let body: OrderBody | null = given ?? null;
    if (!body && intent.kind === 'open') {
      const view = ticketView(st);
      body = view.market ? openBody(connection.address, view.market, st.draft, view.lots, exchangeEnv().v1(connection)) : null;
    }
    if (!body) return;
    // The trader's delegate signs it — never an order that brings margin from the wallet: that one is the
    // wallet's. An exit goes by the key whatever the account's swap lock says; an open only on a locked account.
    const delegate = options?.wallet ? null : delegateFor(connection.address, body);
    if (delegate) body = { ...body, signer: delegate.signer, format: 'v1' };
    // Built ahead for the key while the person typed: the very same order, young — no build on the tap.
    const ready = get().prepared;
    const now = exchangeEnv().now();
    if (delegate && ready && ready.owner === connection.address && ready.signer === delegate.signer && ready.key === preparedKey(body) && now - ready.at <= PREPARED_MS && reviewFresh(ready.review, ready.at, now)) {
      ++reviewTicket;
      return set({ phase: 'idle', asking: null, notice: null, result: null, prepared: null, pending: { kind: 'order', intent, owner: connection.address, body, review: ready.review, at: ready.at } });
    }
    const ticket = ++reviewTicket;
    set({ phase: 'reviewing', asking: intent, notice: null, result: null, pending: null });
    const run = exchangeEnv();
    const still = () => ticket === reviewTicket;
    let answer = await pacedReview(() => run.engine.reviewOrder(body!), run.sleep, still);
    if (ticket !== reviewTicket) return;
    // The chain no longer names the key (another app, a «Stop» elsewhere, its SOL spent): built again for the wallet.
    if (!answer.ok && body.signer && answer.failure.code.startsWith('DELEGATE_')) {
      delegate?.refused(answer.failure.code);
      const { signer: _signer, ...walletBody } = body;
      body = (exchangeEnv().v1(connection) ? walletBody : (({ format: _format, ...rest }) => rest)(walletBody)) as OrderBody;
      answer = await pacedReview(() => run.engine.reviewOrder(body!), run.sleep, still);
      if (ticket !== reviewTicket) return;
    }
    // A refused open or scale is said under the ticket it came from; any other on the card of its own action.
    if (!answer.ok) return set({ phase: 'idle', asking: intent.kind === 'open' || intent.kind === 'scale' ? null : intent, notice: refusal(answer.failure.code) });
    set({ phase: 'idle', asking: null, pending: { kind: 'order', intent, owner: connection.address, body, review: answer.value, at: exchangeEnv().now() } });
  },

  prepare: async (connection, given) => {
    const st = get();
    const owner = connection.address;
    if (st.owner !== owner || BUSY.has(st.phase) || st.pending || given.kind !== 'open' || closingOnlyNow()) return;
    // Only what the key signs by itself: never an order that brings margin from the wallet.
    const delegate = delegateFor(owner, given);
    if (!delegate) return;
    const body = { ...given, signer: delegate.signer, format: 'v1' } as OrderBody;
    const key = preparedKey(body);
    const run = exchangeEnv();
    const ready = st.prepared;
    if (preparing !== null || run.now() - preparedLast < PREPARE_GAP_MS || (ready && ready.key === key && ready.owner === owner && run.now() - ready.at < PREPARE_EVERY_MS)) return;
    preparing = key;
    preparedLast = run.now();
    try {
      const answer = await run.engine.reviewOrder(body, { ahead: true });
      const now = get();
      // A wallet, a key or a Review that changed meanwhile: what was built is not kept.
      if (now.owner !== owner || now.pending || BUSY.has(now.phase) || orderDelegateFor(owner)?.signer !== delegate.signer) return;
      // A refusal is the tap's to say, on the build it makes itself; nothing is shown from here.
      set({ prepared: answer.ok ? { key, owner, signer: delegate.signer, review: answer.value, at: run.now() } : null });
    } finally {
      if (preparing === key) preparing = null;
    }
  },

  reviewCollateral: async (connection) => {
    const st = get();
    const form = st.collateralForm;
    if (!form || BUSY.has(st.phase) || (closingOnlyNow() && form.action === 'deposit')) return;
    const withdrawable = st.account.value?.margin?.withdrawableMicro;
    const check = collateralCheck(form, st.collateralStates, typeof withdrawable === 'string' && /^\d+$/.test(withdrawable) ? BigInt(withdrawable) : null);
    if (check.amount === null || check.issue) return;
    const body: CollateralBody = { action: form.action, owner: connection.address, amount: check.amount.toString(), ...(exchangeEnv().v1(connection) ? { format: 'v1' as const } : {}) };
    const intent: Intent = { kind: form.action };
    const ticket = ++reviewTicket;
    set({ phase: 'reviewing', asking: intent, notice: null, result: null, pending: null });
    const run = exchangeEnv();
    const answer = await pacedReview(() => run.engine.reviewCollateral(body), run.sleep, () => ticket === reviewTicket);
    if (ticket !== reviewTicket) return;
    if (!answer.ok) return set({ phase: 'idle', asking: intent, notice: refusal(answer.failure.code) });
    set({ phase: 'idle', asking: null, pending: { kind: 'collateral', intent, owner: connection.address, body, review: answer.value, at: exchangeEnv().now() } });
  },

  confirm: async (connection, cosign) => {
    const st = get();
    const first = st.pending;
    if (!first || BUSY.has(st.phase) || first.owner !== connection.address) return;
    const run = exchangeEnv();
    let pending: Pending = first;
    const extra = first.kind === 'order' && cosign ? cosign : null;
    /** The second transaction as the wallet signed it, once it has; it goes on only beside an order that was sent. */
    let cosigned: string | null = null;
    /*
     * An exit — a close, a cut, a cancel, TP/SL; never an order that adds risk, never a move of collateral — whose
     * Review aged is built again and goes on to the signature by itself: the person pressed once and is not made to
     * press again for the same order. Terms that moved against them (`boundWorse`) are shown first, as every other
     * rebuilt Review is.
     */
    const selfRenews = pending.kind === 'order' && pending.body.kind !== 'open' && !(pending.body.kind === 'scale' && !pending.body.reduceOnly);
    let renewals = 0;
    /** The Review built again: the fresh one to go on with by itself, or null — it is on screen for the person, or refused. */
    const rebuild = async (text: string): Promise<Pending | null> => {
      const was = pending;
      const ticket = ++reviewTicket;
      set({ phase: 'reviewing', notice: null });
      const still = () => ticket === reviewTicket;
      const again = was.kind === 'order' ? await pacedReview(() => run.engine.reviewOrder(was.body), run.sleep, still) : await pacedReview(() => run.engine.reviewCollateral(was.body), run.sleep, still);
      if (ticket !== reviewTicket) return null;
      if (!again.ok) {
        set({ phase: 'idle', pending: null, asking: was.intent, notice: refusal(again.failure.code) });
        return null;
      }
      const next = { ...was, review: again.value, at: run.now() } as Pending;
      const quiet = selfRenews && renewals < SELF_RENEWALS && was.kind === 'order' && next.kind === 'order' && !boundWorse(was.review, next.review);
      if (!quiet) {
        set({ phase: 'idle', pending: next, notice: { tone: 'warn', text, again: false } });
        return null;
      }
      renewals += 1;
      set({ pending: next });
      return next;
    };
    // The wallet said no: the same Review stays to sign again. Any other refusal ends this Review.
    const refused = (code: string) => set({ phase: 'idle', ...(code === 'WALLET_REFUSED' ? {} : { pending: null, asking: pending.intent }), notice: refusal(code) });
    let result: Result;
    /** An order that landed before Phoenix wrote its fill: its record is read after the ticket is free. */
    let fillsLater: Readonly<{ relay: OrderRelay; deps: Parameters<typeof followOrder>[3] }> | null = null;
    for (;;) {
      // A Review too old to sign never opens the wallet: it is built again first — and shown first, unless it is an exit
      // whose terms did not move against the person.
      if (!reviewFresh(pending.review, pending.at, run.now())) {
        const next = await rebuild(OLD());
        if (!next) return;
        pending = next;
        continue;
      }
      // A delegate's Review is signed by the device's key, not the wallet; gone meanwhile — built again.
      const signer = pending.kind === 'order' ? (pending.body.signer ?? null) : null;
      const delegate = signer ? orderDelegateFor(connection.address) : null;
      if (signer && delegate?.signer !== signer) return set({ phase: 'idle', pending: null, asking: pending.intent, notice: refusal('DELEGATE_MISMATCH') });
      // Verify every unsigned scale transaction locally in the browser against user-originated body before opening the wallet.
      if (pending.kind === 'order' && (pending.body.kind === 'scale' || pending.review.kind === 'scale')) {
        if (!scaleWiresTrusted(get(), connection.address, signer ?? connection.address, pending.body, pending.review)) return refused('SIGNED_MISMATCH');
      }
      const ticket = ++reviewTicket;
      set({ phase: 'wallet', notice: null });
      let signed = false;
      const walletSign = run.sign(connection);
      const walletMany = run.signMany ? run.signMany(connection) : null;
      /** The wallet's bytes of the second transaction: kept only when they are the connected wallet's own signature. */
      const take = (wire: string | undefined): boolean => {
        if (!extra || wire === undefined || walletSignature(wire, connection.address) === null) return false;
        cosigned = wire;
        extra.signed(wire);
        return true;
      };
      // The trader's key signs the order: the wallet's one window is the second transaction's, asked first.
      if (extra && delegate && cosigned === null) {
        const alone = await walletSign(extra.wire).catch(() => ({ ok: false as const }));
        if (ticket !== reviewTicket) return;
        if (!alone.ok) return refused('WALLET_REFUSED');
        if (!take(alone.signed)) return refused('NOT_SIGNED');
      }
      // The wallet signs the order: the second transaction rides in the same approval, after the order's own bytes.
      const both = extra && !delegate;
      const signAll: SignMany = async (wires) => {
        if (walletMany) {
          const answer = await walletMany([...wires, extra!.wire]);
          if (!answer.ok) return answer;
          if (answer.signed.length !== wires.length + 1 || !take(answer.signed[wires.length])) return { ok: false };
          return { ok: true, signed: answer.signed.slice(0, wires.length) };
        }
        // A reach that signs one at a time: the order's bytes, then the second transaction's.
        const out: string[] = [];
        for (const wire of [...wires, extra!.wire]) {
          const one = await walletSign(wire);
          if (!one.ok) return one;
          out.push(one.signed);
        }
        if (!take(out[wires.length])) return { ok: false };
        return { ok: true, signed: out.slice(0, wires.length) };
      };
      const deps = {
        engine: run.engine,
        sign: delegate
          ? delegate.sign
          : both
            ? async (wire: string) => {
                const answer = await signAll([wire]);
                return answer.ok ? { ok: true as const, signed: answer.signed[0]! } : answer;
              }
            : walletSign,
        ...(delegate ? {} : both ? { signMany: signAll } : walletMany ? { signMany: walletMany } : {}),
        now: run.now,
        sleep: run.sleep,
        followMs: run.followMs,
        followEveryMs: run.followEveryMs,
        onSigned: () => {
          signed = true;
          set({ phase: 'sending' });
        },
      };
      try {
        if (pending.kind === 'order') {
          const sent = await relayOrder(pending.review, pending.at, connection.address, deps, signer ?? connection.address);
          if (ticket !== reviewTicket) return;
          // Another wallet took over while this one signed: nothing of this Review or its receipt is shown to it.
          if (get().owner !== pending.owner) return set({ phase: 'idle', asking: null, pending: null, result: null, notice: null });
          if (sent.kind === 'aged') {
            const next = await rebuild(AGED());
            if (!next) return;
            pending = next;
            continue;
          }
          if (sent.kind === 'refused') return refused(sent.code);
          // The chain's word first, at the quick beat: the ticket is free the moment the order lands, as an exit's row is;
          // Phoenix writes its record of the fill a few seconds later, and that is read with the ticket already free.
          const quick = { ...deps, followEveryMs: run.followEveryMs ?? QUICK_FOLLOW_MS };
          const relay = await followOrder(sent.relay, connection.address, false, quick, pending.review.symbol);
          if (ticket !== reviewTicket) return;
          if (get().owner !== pending.owner) return set({ phase: 'idle', asking: null, pending: null, result: null, notice: null });
          const first = relay.results[0];
          const reading = expectsFills(pending.review) && first?.state === 'LANDED' && !fillsRead(first);
          if (reading) fillsLater = { relay, deps: quick };
          result = { kind: 'order', intent: pending.intent, owner: pending.owner, review: pending.review, receipt: orderReceipt(pending.review, relay), ...(reading ? { reading: true } : {}) };
        } else {
          const sent = await sendCollateral(pending.review, pending.at, connection.address, deps);
          if (ticket !== reviewTicket) return;
          if (get().owner !== pending.owner) return set({ phase: 'idle', asking: null, pending: null, result: null, notice: null });
          if (sent.kind === 'aged') {
            await rebuild(AGED());
            return;
          }
          if (sent.kind === 'refused') return refused(sent.code);
          result = { kind: 'collateral', intent: pending.intent, owner: pending.owner, review: pending.review, receipt: collateralReceipt(sent.relay) };
        }
      } catch {
        // Nothing is ever left holding the window. Once the wallet signed, what happened is the chain's to say: the
        // positions and the history show it; the same Review is not offered again.
        if (ticket !== reviewTicket) return;
        return set({ phase: 'idle', pending: signed ? null : pending, asking: signed ? pending.intent : null, notice: { tone: 'error', text: signed ? LOST() : BROKEN(), again: false } });
      }
      break;
    }
    const done = pending;
    set({ phase: 'done', pending: null, result, collateralForm: null, protectForm: null, prepared: null });
    // What changed is read again: the account now and once more a little later, the gates and the wallet's coins.
    void get().loadAccount();
    void get().loadGates();
    void run.sleep(AFTER_MS).then(() => {
      if (get().owner === done.owner) void get().loadAccount();
    });
    if (done.kind === 'collateral') run.refreshHoldings([4_000, 12_000]);
    if (fillsLater) {
      const signature = result.receipt.signature;
      const settle = (relay: OrderRelay | null) => {
        const now = get().result;
        // The person moved on (another order, another wallet): this record is the table's to show, not the ticket's.
        if (now?.kind !== 'order' || now.receipt.signature !== signature) return;
        set({ result: { ...now, receipt: relay ? orderReceipt(now.review, relay) : now.receipt, reading: false } });
      };
      void followOrder(fillsLater.relay, done.owner, true, fillsLater.deps, result.kind === 'order' ? result.review.symbol : undefined).then(
        (relay) => {
          settle(relay);
          if (get().owner === done.owner) void get().loadAccount();
        },
        () => settle(null),
      );
    }
  },

  act: async (connection, intent, given, key) => {
    const owner = connection.address;
    // Only the way out, and only with a key that signs here: anything else is read on the Review first.
    const addsRisk = given.kind === 'open' || (given.kind === 'scale' && !given.reduceOnly);
    const delegate = addsRisk ? null : delegateFor(owner, given);
    if (!delegate) return get().review(connection, intent, given);
    // One exit a row at a time: a second press while the first is on its way sends nothing.
    if (get().flights[key]) return;
    const run = exchangeEnv();
    const token = ++flightToken;
    const mine = () => get().flights[key]?.token === token;
    const stage = (next: Flight['stage']) => {
      if (mine()) set((now) => ({ flights: { ...now.flights, [key]: { token, intent, stage: next } } }));
    };
    /** The row is free again; what the exit came to is the table's line. Another wallet's screen hears nothing of it. */
    const land = (quick: Quick | null) => {
      if (!mine()) return;
      set((now) => {
        const { [key]: _gone, ...flights } = now.flights;
        return { flights, ...(quick ? { quick } : {}) };
      });
    };
    const failed = (code: string) => land({ token, key, intent, owner, ok: false, code });
    /**
     * The key could not sign this one after all: the wallet's Review, built at once — the exit is never left waiting.
     * While the ticket holds another signature, the row says why instead.
     */
    const toWallet = (code: string) => {
      if (BUSY.has(get().phase)) return failed(code);
      land(null);
      return get().review(connection, intent, given, { wallet: true });
    };
    const reread = () => {
      if (get().owner !== owner) return;
      void get().loadAccount();
      for (const ms of QUICK_AFTER_MS) {
        void run.sleep(ms).then(() => {
          if (get().owner === owner) void get().loadAccount();
        });
      }
    };
    set((now) => ({ flights: { ...now.flights, [key]: { token, intent, stage: 'building' } }, quick: now.quick?.key === key ? null : now.quick }));
    const body = { ...given, signer: delegate.signer, format: 'v1' } as OrderBody;
    let signed = false;
    try {
      let read: OrderReview | null = null;
      for (let round = 0; round < QUICK_ROUNDS; round += 1) {
        const answer = await pacedReview(() => run.engine.reviewOrder(body), run.sleep, mine);
        if (!mine()) return;
        if (!answer.ok) {
          // The chain no longer names the key, or its SOL is spent: the switch hears it, and the wallet signs instead.
          if (answer.failure.code.startsWith('DELEGATE_')) {
            delegate.refused(answer.failure.code);
            return toWallet(answer.failure.code);
          }
          return failed(answer.failure.code);
        }
        const review = answer.value;
        const at = run.now();
        if (!scaleWiresTrusted(get(), owner, delegate.signer, body, review)) return failed('SIGNED_MISMATCH');
        // Built a second time because the first bytes aged: sent by itself only on terms no worse than the first's.
        if (read && boundWorse(read, review)) return failed('PRICE_MOVED');
        read ??= review;
        stage('sending');
        const sent = await relayOrder(
          review,
          at,
          owner,
          {
            engine: run.engine,
            sign: delegate.sign,
            now: run.now,
            sleep: run.sleep,
            onSigned: () => {
              signed = true;
              stage('sent');
            },
          },
          delegate.signer,
        );
        if (!mine()) return;
        if (sent.kind === 'aged') continue;
        if (sent.kind === 'refused') {
          // Bytes the key does not sign are never forced: the wallet reads and signs them on a Review of its own.
          if (sent.code === 'WALLET_REFUSED' || sent.code === 'NOT_SIGNED') return toWallet('DELEGATE_MISMATCH');
          return failed(sent.code);
        }
        const fills = expectsFills(review);
        const receipt = orderReceipt(review, sent.relay);
        const landed = receipt.landed;
        // The chain's word is in: the row is free and the account is read again at once, not at the next beat.
        if (receipt.outcome !== 'pending') {
          land({ token, key, intent, owner, ok: true, review, receipt, landed, reading: false });
          return reread();
        }
        if (landed) {
          land({ token, key, intent, owner, ok: true, review, receipt, landed: true, reading: true });
          reread();
        }
        // Not seen on the chain yet, or landed and Phoenix's record of the fill still to come: asked until it is known.
        const relay = await followOrder(sent.relay, owner, fills, { engine: run.engine, sign: delegate.sign, now: run.now, sleep: run.sleep, followMs: run.followMs, followEveryMs: QUICK_FOLLOW_MS }, review.symbol);
        const finalReceipt = orderReceipt(review, relay);
        const final: Quick = { token, key, intent, owner, ok: true, review, receipt: finalReceipt, landed: finalReceipt.landed, reading: false };
        if (landed) {
          // The line the table already shows gets its figures; a newer exit's line is never written over.
          if (get().quick?.token === token) set({ quick: final });
        } else {
          land(final);
        }
        return reread();
      }
      return failed('TICKET_EXPIRED');
    } catch {
      // Once the key signed, what happened is the chain's to say: the positions show it; nothing is sent again.
      if (signed) reread();
      return failed(signed ? 'LOST' : 'BROKEN');
    }
  },

  dismissQuick: () => set({ quick: null }),

  recheck: async () => {
    const result = get().result;
    if (!result || BUSY.has(get().phase) || !result.receipt.signature || checking) return;
    // One read at a time: taps on «Check again» never stack against the status route's limit.
    checking = true;
    set({ rechecking: true });
    try {
      const engine = exchangeEnv().engine;
      const signature = result.receipt.signature;
      if (result.kind === 'order') {
        const state = result.receipt.outcome === 'pending' && !result.receipt.landed ? ('UNKNOWN' as const) : ('LANDED' as const);
        const seed = result.receipt.batches?.length
          ? result.receipt.batches.map((entry) => ({ signature: entry.signature, state: entry.state, reason: entry.reason, fills: entry.fills ?? null }))
          : [{ signature, state, reason: null, fills: null }];
        const relay = await checkOrder({ results: seed, settled: false }, result.owner, engine, result.review.symbol);
        if (get().result === result) set({ result: { ...result, receipt: orderReceipt(result.review, relay) } });
      } else {
        const relay = await checkCollateral({ results: [{ signature, state: 'UNKNOWN', reason: null }], settled: false }, engine);
        if (get().result === result) set({ result: { ...result, receipt: collateralReceipt(relay) } });
      }
    } finally {
      checking = false;
      set({ rechecking: false });
    }
    void get().loadAccount();
  },

  back: () => {
    if (BUSY.has(get().phase)) return;
    reviewTicket += 1;
    set({ asking: null, pending: null, result: null, notice: null, phase: 'idle' });
  },

  openCollateral: (action) => {
    if (BUSY.has(get().phase) || (closingOnlyNow() && action === 'deposit')) return;
    set({ collateralForm: action ? { action, text: '' } : null, pending: get().pending?.kind === 'collateral' ? null : get().pending, notice: null });
  },
  setCollateralText: (text) => {
    const form = get().collateralForm;
    if (!form || BUSY.has(get().phase)) return;
    set({ collateralForm: { ...form, text }, ...(get().pending?.kind === 'collateral' ? { pending: null } : {}), notice: null });
  },

  openProtect: (protectForm) => {
    if (BUSY.has(get().phase)) return;
    set({ protectForm, notice: null });
  },
  setProtect: (patch) => {
    const form = get().protectForm;
    if (!form || BUSY.has(get().phase)) return;
    // New prices drop a Review of the old ones, as the ticket's and the collateral form's do: what is signed is what is typed.
    const stale = get().pending?.intent.kind === 'protect';
    if (stale) reviewTicket += 1;
    set({ protectForm: { ...form, ...patch }, notice: null, ...(stale ? { pending: null } : {}) });
  },
}));

/** The market chosen before the list came takes the listed spelling and a draft that fits its leverage. */
function settleChoice(): void {
  const after = useExchange.getState();
  const market = currentMarket(after);
  if (!market) return;
  if (market.symbol !== after.symbol) useExchange.setState({ symbol: market.symbol });
  const leverage = clampLeverage(after.draft.leverage, market.maxLeverage);
  if (after.draft.leverage !== leverage) useExchange.setState({ draft: { ...after.draft, leverage } });
}
