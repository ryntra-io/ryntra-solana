/**
 * The «Predictions» shelf's providers: what every provider of prediction markets gives the terminal's shelf,
 * in Ryntra's own view models. The shelf reads markets, prices, tickets and positions through this boundary and the
 * list in `providers.server.ts` — never through a provider's SDK.
 *
 * Every provider here is wallet-signed: the person's own wallet signs each trade, what is bought sits under the
 * person's own key, and the server neither signs nor holds anything. A ticket is exact unsigned bytes that passed the
 * provider's byte check and a mainnet simulation, with the figures the person reads and the protocol's risk in one
 * line.
 *
 * Some providers build their bytes only for the person's own address on the internet (Jupiter answers by the asker's
 * region): for them `request()` names the call the person's browser makes, and the server checks and simulates what
 * came back. A provider that builds on the server answers `request()` with null.
 *
 * Shared by the server routes, the screens and the tests; nothing here reads the network.
 */

import type { PredictionFailure } from "../failure.ts";
import type { PredictionEvent, PredictionEventSummary } from "../model.ts";

export type Result<T> = Readonly<{ ok: true; value: T }> | PredictionFailure;

export type ShelfSide = "yes" | "no";
export type ShelfAction = "buy" | "sell" | "claim";

/** One line the person reads before signing, in both languages of the terminal. */
export type RiskLine = Readonly<{ en: string; uk: string }>;

/** What the person asks of a market: buy a side for an amount, sell a position, or take a winning position's payout. */
export type ShelfIntent = Readonly<{
  provider: string;
  owner: string;
  /** The event the market belongs to (its page's id). */
  event: string;
  market: string;
  action: ShelfAction;
  side: ShelfSide;
  /** A buy: what the person pays, raw units of the pay coin. A sell: contracts, in micro-contracts. A claim: "0". */
  amountRaw: string;
  /** How far the price may move against the person before the order is not filled, basis points; the person's own. */
  slippageBps: number;
  /** The position a sell or a claim is of, by its provider's own id. */
  position?: string | null;
}>;

/** The call the person's browser makes to the provider for the bytes, when the provider builds them only for the asker. */
export type ShelfRequest = Readonly<{ url: string; method: "POST" | "DELETE"; body: Readonly<Record<string, unknown>> }>;

/** The coin a provider is paid in. */
export type PayCoin = Readonly<{ mint: string; symbol: string; decimals: number }>;

/** A market's prices now, micro-USD per contract that pays $1: what buying and selling each side costs and fetches. */
export type MarketPrices = Readonly<{ buyYes: number | null; buyNo: number | null; sellYes: number | null; sellNo: number | null }>;

/** A market's page: the event with its markets, each market's prices, what it is paid in, and whether it trades now. */
export type ShelfPage = Readonly<{
  provider: string;
  event: PredictionEvent;
  prices: Readonly<Record<string, MarketPrices>>;
  pay: PayCoin;
  /** The protocol's own smallest order, raw units of the pay coin; null when it has none. Never Ryntra's. */
  minimumRaw: string | null;
  /** False when the provider says trading is paused now; the market still reads. */
  trading: boolean;
  risk: RiskLine;
}>;

export type PositionState = "open" | "closed" | "claimable" | "lost" | "claimed";

/** A person's holding of one side of one market. Figures in micro-USD; null where the provider gives none. */
export type ShelfPosition = Readonly<{
  provider: string;
  /** The provider's own id of the holding: an account on chain at one provider, a market and a side at another. */
  id: string;
  event: string;
  market: string;
  title: string;
  question: string | null;
  /** The event's own picture, where the provider gives one. */
  image: string | null;
  side: ShelfSide;
  contractsMicro: string;
  costMicroUsd: string | null;
  valueMicroUsd: string | null;
  pnlMicroUsd: string | null;
  /** What the holding pays if its side wins (or paid, once claimed). */
  payoutMicroUsd: string | null;
  state: PositionState;
  endsAt: string | null;
}>;

/** What the simulation on mainnet showed the bytes do to the person's own accounts, now. */
export type Simulated = Readonly<{
  /** The pay coin leaving (negative) or reaching (positive) the person's account, raw units. */
  payDelta: string;
  /** SOL leaving the person's wallet for the network fee and the order's accounts, lamports (negative); null when the provider's simulation does not report it. */
  solDelta: string | null;
  units: number | null;
}>;

/** Exact unsigned bytes for one trade, checked and simulated, with the figures the person reads. */
export type ShelfTicket = Readonly<{
  provider: string;
  action: ShelfAction;
  side: ShelfSide;
  owner: string;
  event: string;
  market: string;
  /** The unsigned transaction, base64. A provider may have added its own co-signature already. */
  transaction: string;
  lastValidBlockHeight: number | null;
  pay: PayCoin;
  /** A buy: what leaves the person's wallet, raw units. */
  payRaw: string | null;
  /** Contracts bought or sold, micro-contracts. */
  contractsMicro: string | null;
  /** The worst price the order accepts, micro-USD: the most a buy pays, the least a sell takes. */
  limitMicroUsd: number | null;
  /** The provider's fee for this trade, micro-USD, as it estimates it. */
  feeMicroUsd: string | null;
  /** What the contracts pay if the side wins (a buy) or pay now (a claim), micro-USD. */
  payoutMicroUsd: string | null;
  /** The order the provider fills after the bytes land, to follow; null when the trade settles in the transaction. */
  track: string | null;
  simulated: Simulated;
  risk: RiskLine;
  /** What the provider's own check of the signed bytes needs of this ticket, kept under its seal; null when it needs nothing. */
  note: string | null;
  /** When the server built the ticket, ms since the epoch, and how long its bytes may still be signed. */
  at: number;
  signableMs: number;
}>;

/** How an order a provider fills after the bytes land is going. */
export type FillState = "pending" | "filled" | "failed";

/** A ticket as its seal keeps it: who, what, on which market, and the provider's own note. */
export type Sealed = Readonly<{ provider: string; owner: string; action: ShelfAction; market: string; note: string | null }>;

/** Signed bytes a provider's own check let through: the bytes to send, and the person's signature on them. */
export type AcceptedBytes = Readonly<{ wire: Uint8Array; signature: string }>;

export type ShelfProvider = Readonly<{
  id: string;
  label: string;
  risk: RiskLine;
  /** Whether the provider takes trades now. */
  trading(): Promise<Result<boolean>>;
  markets(query: Readonly<{ category?: string | null; q?: string | null; limit?: number }>): Promise<Result<readonly PredictionEventSummary[]>>;
  page(eventId: string): Promise<Result<ShelfPage>>;
  positions(owner: string): Promise<Result<readonly ShelfPosition[]>>;
  /** The call the person's browser makes for the bytes; null when the server builds them itself. */
  request(intent: ShelfIntent): Result<ShelfRequest> | null;
  /** The ticket: the bytes built (or `fetched` from the provider by the browser) — checked and simulated on mainnet. */
  ticket(intent: ShelfIntent, fetched?: unknown): Promise<Result<ShelfTicket>>;
  /** How an order the provider fills is going, for providers that fill after the bytes land. */
  fill?(track: string): Promise<Result<FillState>>;
  /**
   * The provider's own check of the bytes a wallet handed back, where it has one: a wallet may add its own guards to a
   * transaction only the person signs, and the provider says which changes are those. `unsigned` is the ticket's own
   * bytes, already held to the seal. Without it the shelf takes only the ticket's message to the byte.
   */
  accept?(sealed: Sealed, unsigned: string, signed: string): Promise<Result<AcceptedBytes>>;
}>;

/** A market summary on the shelf, with the provider it comes from. */
export type ShelfSummary = Readonly<{ provider: string; label: string; summary: PredictionEventSummary }>;

export type { PredictionEvent, PredictionEventSummary };

/**
 * What a wallet does on pm-AMM besides trading — a market created, its result named, liquidity, a pair redeemed — and
 * the reads a screen shows them over: the request (`/action`), its ticket, and the pool, a wallet's own markets, the
 * program's numbers and its groups (`/pool`, `/mine`, `/numbers`, `/groups`).
 */
export type { ActionKind, ActionPay, ActionRequest, ActionTerms, PmAmmActionTicket } from "../pm-amm/action.ts";
export type { GroupLeg, GroupView, LpView, MineRow, Numbers, NumbersRow, PoolView } from "../pm-amm/pool.server.ts";
