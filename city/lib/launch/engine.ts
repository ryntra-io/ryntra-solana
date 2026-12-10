import type {
  LaunchAdvancedConfigSubmitRequest,
  LaunchAdvancedConfigSubmitResponse,
  LaunchBuildRequest,
  LaunchBuildResponse,
  LaunchClaimBuildResponse,
  LaunchClaimReviewResponse,
  LaunchClaimSubmitRequest,
  LaunchClaimSubmitResponse,
  LaunchCrewsResponse,
  LaunchEarlyAccessBuildRequest,
  LaunchEarlyAccessBuildResponse,
  LaunchEarlyAccessListResponse,
  LaunchEarlyAccessSubmitRequest,
  LaunchEarlyAccessSubmitResponse,
  LaunchFlowResponse,
  LaunchMarketResponse,
  LaunchMarketsResponse,
  LaunchMetadataRequest,
  LaunchMetadataResponse,
  LaunchPresetsResponse,
  LaunchStockPairBuildRequest,
  LaunchStockPairBuildResponse,
  LaunchStockPairResponse,
  LaunchSubmitRequest,
  LaunchSubmitResponse,
  LaunchSurvivalResponse,
  LaunchTradeBuildRequest,
  LaunchTradeBuildResponse,
  LaunchTradeQuoteRequest,
  LaunchTradeQuoteResponse,
  LaunchTradeSubmitRequest,
  LaunchTradeSubmitResponse,
  LaunchWalletResponse,
} from '../../../lib/api/v1/contract.ts';

/**
 * The city's line to Ryntra's Launch engine: the same `/api/v1/launch` routes every Ryntra client calls, on the same
 * origin. The city never builds, signs or counts anything itself — it hands the engine what the creator typed, hands the
 * wallet the bytes the engine built, and shows what the engine answers.
 */

export type Network = 'solana:devnet' | 'solana:mainnet';

/** An engine answer: its data, or the contract's error code and the engine's own words. */
export type Answer<T> = Readonly<{ ok: true; data: T }> | Readonly<{ ok: false; code: string; message: string }>;

/** What a read of the launches asks for: where the page starts, how long it is, and whose launches. */
export type MarketsAsk = Readonly<{ offset?: number; limit?: number; creator?: string }>;

export interface LaunchEngine {
  presets(): Promise<Answer<LaunchPresetsResponse>>;
  metadata(body: LaunchMetadataRequest): Promise<Answer<LaunchMetadataResponse>>;
  build(body: LaunchBuildRequest): Promise<Answer<LaunchBuildResponse>>;
  submit(body: LaunchSubmitRequest): Promise<Answer<LaunchSubmitResponse>>;
  /** One page of the list (contract 1.114.0): 500 rows at most; `next` names the page after it. `creator` — one wallet's launches alone. */
  markets(ask?: MarketsAsk): Promise<Answer<LaunchMarketsResponse>>;
  survival(): Promise<Answer<LaunchSurvivalResponse>>;
  crews(): Promise<Answer<LaunchCrewsResponse>>;
  market(token: string): Promise<Answer<LaunchMarketResponse>>;
  /** 1.89.0: who bought the launch and how — the launch slot, the bundles, the creator's strip, the independent buyers. */
  flow(token: string): Promise<Answer<LaunchFlowResponse>>;
  /* A buy or a sale of a launch, on its curve or in its pool — the same routes as every Ryntra client (contract 1.27.0). */
  tradeQuote(token: string, body: LaunchTradeQuoteRequest): Promise<Answer<LaunchTradeQuoteResponse>>;
  tradeBuild(token: string, body: LaunchTradeBuildRequest): Promise<Answer<LaunchTradeBuildResponse>>;
  tradeSubmit(token: string, body: LaunchTradeSubmitRequest): Promise<Answer<LaunchTradeSubmitResponse>>;
  /** What a wallet holds of the token and its pair currency, read from the chain now. */
  holdings(token: string, wallet: string): Promise<Answer<LaunchWalletResponse>>;
  /* The creator's «Забрати»: what waits, the transactions to sign, the receipt (contract 1.29.0, 1.73.0). */
  claimReview(token: string, wallet: string): Promise<Answer<LaunchClaimReviewResponse>>;
  claimBuild(token: string, wallet: string): Promise<Answer<LaunchClaimBuildResponse>>;
  claimSubmit(token: string, body: LaunchClaimSubmitRequest): Promise<Answer<LaunchClaimSubmitResponse>>;
  /* Early access — the creation's three transactions and their send. */
  earlyBuild(body: LaunchEarlyAccessBuildRequest): Promise<Answer<LaunchEarlyAccessBuildResponse>>;
  earlySubmit(body: LaunchEarlyAccessSubmitRequest): Promise<Answer<LaunchEarlyAccessSubmitResponse>>;
  /** A creator's own early-access launches, newest first — optional: an engine stand-in may not keep them. */
  earlyMine?(creator: string): Promise<Answer<LaunchEarlyAccessListResponse>>;
  /*
   * «Paired with a stock» — the stocks a coin may pair with now, the config of one
   * such launch the creator signs first, and its send (`advanced/config/submit`); the launch on it is an ordinary
   * «Розширений» `build` that names the config. Optional: an engine stand-in may not serve them.
   */
  stockPairs?(): Promise<Answer<LaunchStockPairResponse>>;
  stockPairBuild?(body: LaunchStockPairBuildRequest): Promise<Answer<LaunchStockPairBuildResponse>>;
  configSubmit?(body: LaunchAdvancedConfigSubmitRequest): Promise<Answer<LaunchAdvancedConfigSubmitResponse>>;
}

/**
 * The contract the city reads: since 1.50.0 a busy hour is `LAUNCH_BUSY` and since 1.73.0 a changed pair currency is
 * `LAUNCH_QUOTE_PAUSED`, rather than a pause.
 */
export const API_HEADERS = { 'content-type': 'application/json', 'X-Ryntra-API': '1', 'X-Ryntra-API-Version': '1.73.0' } as const;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A token or wallet that is not an address is never put into a path. */
const refused = <T>(): Promise<Answer<T>> => Promise.resolve({ ok: false, code: 'VALIDATION_ERROR', message: '' });

/** One call to the engine on the same origin: its answer, or its error code. A network failure or an answer that is not the engine's reads as `UNAVAILABLE`, never as data. */
export function engineCall(fetcher: typeof fetch) {
  return async function call<T>(path: string, init?: RequestInit): Promise<Answer<T>> {
    try {
      const response = await fetcher(path, { cache: 'no-store', ...init, headers: { ...API_HEADERS, ...(init?.headers ?? {}) } });
      const body = (await response.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown } } | null;
      if (!response.ok || !body) {
        const code = typeof body?.error?.code === 'string' ? body.error.code : 'UNAVAILABLE';
        const message = typeof body?.error?.message === 'string' ? body.error.message : '';
        return { ok: false, code, message };
      }
      return { ok: true, data: body as T };
    } catch {
      return { ok: false, code: 'UNAVAILABLE', message: '' };
    }
  };
}

/** The list's query: only what was asked, whole numbers only. */
function marketsQuery(ask: MarketsAsk | undefined): string {
  const query = new URLSearchParams();
  if (ask?.offset !== undefined && Number.isInteger(ask.offset) && ask.offset > 0) query.set('offset', String(ask.offset));
  if (ask?.limit !== undefined && Number.isInteger(ask.limit) && ask.limit > 0) query.set('limit', String(ask.limit));
  if (ask?.creator) query.set('creator', ask.creator);
  const text = query.toString();
  return text ? `?${text}` : '';
}

/**
 * Every launch on Ryntra, or every one of a creator's: the list has no end of Ryntra's, so it is read a page
 * after a page until `next` says there is none. Each page must move forward — an engine that names a page it already
 * gave ends the read —, and a page that fails ends it with what came, `next` still naming where it stopped.
 */
export async function allMarkets(engine: Pick<LaunchEngine, 'markets'>, ask: Pick<MarketsAsk, 'creator'> = {}): Promise<Answer<LaunchMarketsResponse>> {
  const first = await engine.markets(ask);
  if (!first.ok) return first;
  const rows = [...first.data.markets];
  let next = first.data.next ?? null;
  let at = 0;
  while (next !== null && next > at) {
    at = next;
    const page = await engine.markets({ ...ask, offset: next });
    if (!page.ok) break;
    rows.push(...page.data.markets);
    next = page.data.next ?? null;
  }
  /* The list is in the data's own order, read again every half a minute: a row that moved between two pages stands once. */
  const seen = new Set<string>();
  const markets = rows.filter((row) => (seen.has(row.token) ? false : (seen.add(row.token), true)));
  return { ok: true, data: { ...first.data, markets, next } };
}

/** The engine over HTTP. */
export function httpEngine(fetcher: typeof fetch = (input, init) => fetch(input, init)): LaunchEngine {
  const call = engineCall(fetcher);
  const post = <T>(path: string, body: unknown) => call<T>(path, { method: 'POST', body: JSON.stringify(body) });
  return {
    presets: () => call('/api/v1/launch/presets'),
    metadata: (body) => post('/api/v1/launch/metadata', body),
    build: (body) => post('/api/v1/launch/build', body),
    submit: (body) => post('/api/v1/launch/submit', body),
    markets: (ask) => (ask?.creator !== undefined && !BASE58.test(ask.creator) ? refused() : call(`/api/v1/launch/markets${marketsQuery(ask)}`)),
    survival: () => call('/api/v1/launch/survival'),
    crews: () => call('/api/v1/launch/crews'),
    market: (token) => (BASE58.test(token) ? call(`/api/v1/launch/${token}/market`) : refused()),
    flow: (token) => (BASE58.test(token) ? call(`/api/v1/launch/${token}/flow`) : refused()),
    tradeQuote: (token, body) => (BASE58.test(token) ? post(`/api/v1/launch/${token}/trade/quote`, body) : refused()),
    tradeBuild: (token, body) => (BASE58.test(token) ? post(`/api/v1/launch/${token}/trade/build`, body) : refused()),
    tradeSubmit: (token, body) => (BASE58.test(token) ? post(`/api/v1/launch/${token}/trade/submit`, body) : refused()),
    holdings: (token, wallet) => (BASE58.test(token) && BASE58.test(wallet) ? call(`/api/v1/launch/${token}/wallet/${wallet}`) : refused()),
    claimReview: (token, wallet) => (BASE58.test(token) && BASE58.test(wallet) ? call(`/api/v1/launch/${token}/claim/review?wallet=${wallet}`) : refused()),
    claimBuild: (token, wallet) => (BASE58.test(token) && BASE58.test(wallet) ? post(`/api/v1/launch/${token}/claim/build`, { wallet }) : refused()),
    claimSubmit: (token, body) => (BASE58.test(token) ? post(`/api/v1/launch/${token}/claim/submit`, body) : refused()),
    earlyBuild: (body) => post('/api/v1/launch/early-access/build', body),
    earlySubmit: (body) => post('/api/v1/launch/early-access/submit', body),
    earlyMine: (creator) => (BASE58.test(creator) ? call(`/api/v1/launch/early-access?creator=${creator}`) : refused()),
    stockPairs: () => call('/api/v1/launch/stock-pair'),
    stockPairBuild: (body) => post('/api/v1/launch/stock-pair/build', body),
    configSubmit: (body) => post('/api/v1/launch/advanced/config/submit', body),
  };
}
