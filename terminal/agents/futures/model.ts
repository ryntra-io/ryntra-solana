/**
 * The futures agent's ticket and card, pure: the draft from the sentence said (`./say.ts`), what the ticket checks
 * before it asks the wallet, the body the review route takes, and what a card of an agent at work shows. Her numbers are
 * her own — the only lines that stop the ticket are the protocol's: Phoenix's least deposit, the market's most leverage,
 * a stop and a take between 0 and 100 % of the price.
 */

import type { FuturesAgentSay, FuturesAgentSide } from './say.ts';

export type AgentMode = 'auto' | 'twap';

export type Draft = Readonly<{
  mode: AgentMode;
  symbol: string;
  usd: string;
  leverage: number;
  stop: string;
  take: string;
  side: FuturesAgentSide;
  days: number;
  /** Optional explicit term in seconds for TWAP (e.g. 3600 = 1h); null uses `days`. */
  termSeconds: number | null;
  /** TWAP slice count (whole integer ≥ 2). */
  slices: number;
  /** TWAP interval between slices in seconds (whole integer ≥ 60). */
  intervalSeconds: number;
  /** Optional TWAP worst entry price cap in USD as typed. */
  priceLimit: string;
  /** «Trade from the day's plan» from the first entry: off unless she turns it on; one entry only, not a TWAP. */
  plan: boolean;
  /** Her risk per trade from the plan, dollars as typed. */
  planRisk: string;
  /** Her gap to CoinGecko's price, per cent as typed. */
  planGap: string;
}>;

export const DEFAULT_DRAFT: Draft = {
  mode: 'auto',
  symbol: 'SOL',
  usd: '',
  leverage: 3,
  stop: '5',
  take: '',
  side: 'auto',
  days: 7,
  termSeconds: null,
  slices: 8,
  intervalSeconds: 300,
  priceLimit: '',
  plan: false,
  planRisk: '',
  planGap: '1',
};
export const STOP_CHOICES = ['2', '3', '5', '10'] as const;
export const TAKE_CHOICES = ['', '5', '10', '20'] as const;
export const DAY_CHOICES = [1, 7, 30] as const;
export const TWAP_TERM_CHOICES_SECONDS = [3_600, 14_400, 86_400, 7 * 86_400] as const;
export const TWAP_SLICE_CHOICES = [4, 8, 12, 24] as const;
export const TWAP_STEP_CHOICES_SECONDS = [60, 300, 900, 3_600] as const;
/** Phoenix's least deposit, dollars: its own, not ours. */
export const MARGIN_MIN_USD = 1;
const OPEN_ROOM_FACTOR = 0.97;

/** Snaps a minimum TWAP schedule duration up to the nearest clean preset (or whole hour/day above 7d). */
export function snapTwapTerm(minSeconds: number): number {
  for (const preset of TWAP_TERM_CHOICES_SECONDS) {
    if (preset >= minSeconds) return preset;
  }
  if (minSeconds >= 86_400) return Math.ceil(minSeconds / 86_400) * 86_400;
  return Math.ceil(minSeconds / 3_600) * 3_600;
}

/** Localizes server/store refusal strings into clean user-facing copy in the active language. */
export function localizeAgentReason(
  reason: string,
  w: Readonly<{ errNoUsdc: string; errNoVault: string; errMarketGated: string; errSliceSmall: string; errRefused: string }>,
): string {
  const lower = reason.toLowerCase();
  if (lower.includes('less usdc') || lower.includes('no_usdc')) return w.errNoUsdc;
  if (lower.includes('vault') && lower.includes('in use')) return w.errNoVault;
  if (lower.includes('not taking new positions') || lower.includes('market_gated')) return w.errMarketGated;
  if (lower.includes('minimum order') || lower.includes('at least one dollar')) return w.errSliceSmall;
  return w.errRefused;
}

const plain = (value: number | null | undefined): string => (value === null || value === undefined ? '' : String(value));

/** The ticket as the sentence said it; what was not said keeps the ticket's own. */
export function draftFromSaid(said: FuturesAgentSay | null): Draft {
  if (!said) return DEFAULT_DRAFT;
  const isTwap = Boolean(said.twap);
  const slices = said.twap?.slices ?? DEFAULT_DRAFT.slices;
  const intervalSeconds = said.twap?.intervalSeconds ?? DEFAULT_DRAFT.intervalSeconds;
  const minRun = (slices - 1) * intervalSeconds + 300;
  const termSeconds =
    said.termSeconds ?? (isTwap && said.days === null ? snapTwapTerm(minRun) : null);
  return {
    mode: isTwap ? 'twap' : 'auto',
    symbol: said.symbol,
    usd: said.usd ?? '',
    leverage: said.leverage ?? DEFAULT_DRAFT.leverage,
    stop: said.stopPercent ? plain(said.stopPercent) : DEFAULT_DRAFT.stop,
    take: said.takePercent ? plain(said.takePercent) : '',
    side: said.side,
    days: said.days ?? DEFAULT_DRAFT.days,
    termSeconds,
    slices,
    intervalSeconds,
    priceLimit: said.twap?.priceLimitUsd ?? '',
    plan: DEFAULT_DRAFT.plan,
    planRisk: DEFAULT_DRAFT.planRisk,
    planGap: DEFAULT_DRAFT.planGap,
  };
}

export type Issue = 'amount' | 'leverage' | 'stop' | 'take' | 'market' | 'slices' | 'step' | 'sliceSmall' | 'termShort' | 'priceLimit' | 'plan' | null;

export type MarketNow = Readonly<{ mark: number | null; maxLeverage: number | null }>;

/** What the review route takes: micro-dollars as digits, per cents as numbers. */
export type ReviewBody = Readonly<{
  owner: string;
  symbol: string;
  margin: string;
  leverage: number;
  stopPercent: number;
  takePercent: number | null;
  side: FuturesAgentSide;
  days?: number;
  termSeconds?: number | null;
  twap?: Readonly<{
    slices: number;
    intervalSeconds: number;
    priceLimitUsd: number | null;
    slippageBps: number;
  }> | null;
  /** «Trade from the day's plan» from the first pass; absent — off, as before. Kept off-chain with the agent: no byte she signs carries it. */
  plan?: PlanModeJson | null;
  smartAccount: string | null;
}>;

export type DraftCheck = Readonly<{
  issue: Issue;
  /** The leverage the ticket stands at: hers, no higher than the market takes. */
  leverage: number;
  leverageMax: number;
  /** Dollars of the position at the mark: what she puts in times the leverage. */
  positionUsd: number | null;
  /** Estimated dollars per TWAP part; null in auto mode. */
  perSliceUsd: number | null;
  /** Her stop as a price at the mark, for the side the agent would take now — null for «the agent decides». */
  stopUsd: number | null;
  body: ReviewBody | null;
}>;

const percent = (text: string): number | null => {
  if (!text.trim()) return null;
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) ? value : NaN;
};
/* The server's own line (`lib/futures-agent/terms.ts` `percentOk`): above 0, under 100, at most two decimals — no floor of ours. */
const percentOk = (value: number | null) => value !== null && Number.isFinite(value) && value > 0 && value < 100 && Math.round(value * 100) === value * 100;

/** Dollars as micro-dollars, digits only; null for a sum that is not one. */
export function microOf(usd: string): string | null {
  const text = usd.trim().replace(',', '.');
  if (!/^\d{1,13}(\.\d{0,6})?$/.test(text)) return null;
  const [whole, part = ''] = text.split('.');
  const micro = BigInt(whole!) * 1_000_000n + BigInt((part + '000000').slice(0, 6));
  return micro > 0n ? micro.toString() : null;
}

export function checkDraft(draft: Draft, owner: string | null, market: MarketNow | null, smartAccount: string | null = null): DraftCheck {
  const leverageMax = Math.max(1, Math.floor(market?.maxLeverage ?? 25));
  const leverage = Math.min(Math.max(1, Math.round(draft.leverage)), leverageMax);
  const usd = Number(draft.usd.replace(',', '.'));
  const margin = microOf(draft.usd);
  const stop = percent(draft.stop);
  const take = percent(draft.take);
  const mark = market?.mark ?? null;
  const positionUsd = margin && Number.isFinite(usd) ? usd * leverage : null;
  const stopUsd = mark && percentOk(stop) && draft.side !== 'auto' ? mark * (1 + ((draft.side === 'long' ? -1 : 1) * stop!) / 100) : null;

  const isTwap = draft.mode === 'twap';
  const slices = Math.floor(draft.slices);
  const intervalSeconds = Math.floor(draft.intervalSeconds);
  const termSeconds = draft.termSeconds ?? draft.days * 86_400;
  const limitText = draft.priceLimit.trim().replace(',', '.');
  const limitNum = limitText ? Number(limitText) : null;
  const limitBad = isTwap && limitText !== '' && (!Number.isFinite(limitNum) || !(limitNum! > 0));
  const perSliceUsd = isTwap && positionUsd !== null && slices >= 2 ? positionUsd / slices : null;
  const minScheduleSeconds = isTwap && slices >= 2 && intervalSeconds >= 60 ? (slices - 1) * intervalSeconds + 60 : 0;
  /* The plan goes with one entry only: a TWAP keeps its own schedule. */
  const planOn = draft.plan && !isTwap;
  const plan = planOn ? planModeTyped(true, draft.planRisk, draft.planGap) : null;

  const issue: Issue = !market
    ? 'market'
    : draft.usd.trim() && (!margin || usd < MARGIN_MIN_USD)
      ? 'amount'
      : draft.leverage > leverageMax
        ? 'leverage'
        : !percentOk(stop)
          ? 'stop'
          : take !== null && !percentOk(take)
            ? 'take'
            : isTwap && (!Number.isSafeInteger(slices) || slices < 2)
              ? 'slices'
              : isTwap && (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 60)
                ? 'step'
                : limitBad
                  ? 'priceLimit'
                  : isTwap && positionUsd !== null && (positionUsd * OPEN_ROOM_FACTOR) / slices < MARGIN_MIN_USD
                    ? 'sliceSmall'
                    : isTwap && (!Number.isSafeInteger(termSeconds) || termSeconds < minScheduleSeconds)
                      ? 'termShort'
                      : planOn && !plan
                        ? 'plan'
                        : null;
  const ready = issue === null && owner !== null && margin !== null && usd >= MARGIN_MIN_USD;
  return {
    issue,
    leverage,
    leverageMax,
    positionUsd,
    perSliceUsd,
    stopUsd,
    body: ready
      ? {
          owner: owner!,
          symbol: draft.symbol,
          margin: margin!,
          leverage,
          stopPercent: stop!,
          takePercent: take,
          side: draft.side,
          ...(draft.termSeconds !== null ? { termSeconds: draft.termSeconds } : { days: draft.days }),
          ...(isTwap ? { twap: { slices, intervalSeconds, priceLimitUsd: limitNum, slippageBps: 50 } } : {}),
          ...(plan ? { plan } : {}),
          smartAccount,
        }
      : null,
  };
}

/* ---------------------------------------------------------------- the card */

export type AgentTwapJson = Readonly<{
  side?: 'long' | 'short' | null;
  slices: number;
  doneSlices: number;
  intervalSeconds: number;
  priceLimitUsd: number | null;
  slippageBps: number;
  lastSliceAt: number | null;
  nextSliceAt: number | null;
  pending: boolean;
}>;

/** An agent at work as the agents' read answers it (`lib/futures-agent/service.server.ts` `AgentCard`). */
export type AgentCardJson = Readonly<{
  key: string;
  policy: string;
  symbol: string;
  status: 'working' | 'stopping' | 'returning' | 'done';
  marginMicro: string;
  leverage: number;
  stopPercent: number;
  takePercent: number | null;
  side: FuturesAgentSide;
  expiresAt: number;
  createdAt: number;
  position: Readonly<{ side: 'long' | 'short'; sizeUnits: number; entryUsd: number | null; markUsd: number | null; stopUsd: number | null; takeUsd: number | null }> | null;
  pnlMicro: string | null;
  homeMicro: string;
  closed: Readonly<{ at: number; reason: string }> | null;
  note: string | null;
  smartAccount: string;
  twap?: AgentTwapJson | null;
  /** «Trade from the day's plan» and the price check's gap, as she set them; absent from an older answer — off. */
  plan?: PlanModeJson;
  /** The agent's journal of entries, newest first. */
  decisions?: readonly DecisionJson[];
}>;

export type PlanModeJson = Readonly<{ on: boolean; riskUsd: number | null; gapPercent: number }>;
export const PLAN_MODE_SHOWN_OFF: PlanModeJson = { on: false, riskUsd: null, gapPercent: 1 };

export type DecisionJson = Readonly<{
  at: number;
  verdict: 'took' | 'skipped';
  code: string;
  symbol: string;
  mode: 'plan' | 'own';
  figures: Readonly<Record<string, Readonly<{ value: number; source: string; at: number }>>>;
}>;

/** Her settings as typed: a risk above zero when the plan is on, a gap above 0 and under 100 %. Null — not yet. */
export function planModeTyped(on: boolean, risk: string, gap: string): PlanModeJson | null {
  const riskUsd = risk.trim() === '' ? null : Number(risk.replace(',', '.'));
  const gapPercent = Number(gap.replace(',', '.'));
  if (riskUsd !== null && !(Number.isFinite(riskUsd) && riskUsd > 0)) return null;
  if (on && riskUsd === null) return null;
  if (!(Number.isFinite(gapPercent) && gapPercent > 0 && gapPercent < 100)) return null;
  return { on, riskUsd, gapPercent };
}

export type CardState = 'waiting' | 'working' | 'stopping' | 'returning' | 'done';

/** Where the agent stands, as her card says it: working with a position, opening one, stopping, bringing money home, home. */
export function cardState(card: Pick<AgentCardJson, 'status' | 'position'>): CardState {
  if (card.status === 'done') return 'done';
  if (card.status === 'returning') return 'returning';
  if (card.status === 'stopping') return card.position ? 'stopping' : 'returning';
  return card.position ? 'working' : 'waiting';
}

/** Her profit or loss in dollars, signed; null when not read. */
export const pnlUsd = (card: Pick<AgentCardJson, 'pnlMicro'>): number | null => (card.pnlMicro !== null && /^-?\d+$/.test(card.pnlMicro) ? Number(card.pnlMicro) / 1e6 : null);
export const microUsd = (micro: string): number => (/^\d+$/.test(micro) ? Number(micro) / 1e6 : 0);
/** Her profit or loss against what she put in, per cent. */
export function pnlPercent(card: Pick<AgentCardJson, 'pnlMicro' | 'marginMicro'>): number | null {
  const pnl = pnlUsd(card);
  const margin = microUsd(card.marginMicro);
  return pnl === null || margin <= 0 ? null : (pnl / margin) * 100;
}
/**
 * Her stop stands on the card until the money is home: while the agent works, and while it is stopping or bringing the
 * money back — then the same button brings everything home by her own signature, whether the agent's key is there or not.
 */
export const stoppable = (card: Pick<AgentCardJson, 'status'>): boolean => card.status !== 'done';
