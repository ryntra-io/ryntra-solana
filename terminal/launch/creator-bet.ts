import type { Liftoff } from '../../city/lib/launch/flow.ts';
import { MIN_STAKE_RAW, rawOfTyped, type CoinPick } from '../predict/pari/model.ts';

/**
 * Pure logic for a coin creator's one-tap graduation bet on Launch's success screen:
 * preset deadlines, matching stake-collection windows, availability gate, validation, and request body.
 * No React, no network — every rule is tested directly.
 */

export const CREATOR_BET_HORIZONS = [86_400, 259_200, 604_800, 1_209_600] as const;
export type CreatorHorizon = (typeof CREATOR_BET_HORIZONS)[number];

/** Default graduation deadline after launch: three days. */
export const DEFAULT_CREATOR_HORIZON: CreatorHorizon = 259_200;
/** Default stake pre-filled on «Yes» for one-tap opening: 10 USDC (editable, no upper cap). */
export const DEFAULT_CREATOR_STAKE = '10';

const COLLECT_FOR: Readonly<Record<CreatorHorizon, number>> = {
  86_400: 3_600,
  259_200: 21_600,
  604_800: 43_200,
  1_209_600: 86_400,
};

/** How long stakes are collected before trading starts, seconds — always within pm-AMM's 1 min–7 day window. */
export const collectSecondsFor = (horizon: CreatorHorizon): number => COLLECT_FOR[horizon];

/** The graduation deadline minute, unix seconds: the next clean UTC whole hour at or after `now + horizon`. */
export const deadlineAt = (now: number, horizon: CreatorHorizon): number => Math.ceil((now + horizon) / 3_600) * 3_600;

/**
 * Whether the one-tap graduation bet stands on Launch's success screen:
 * only for a confirmed mainnet curve launch, while the Predictions shelf and Ryntra's judge are on.
 */
export function creatorBetOpen(liftoff: Pick<Liftoff, 'network' | 'state'>, ryntra: boolean | null, predictOn: boolean): boolean {
  return liftoff.network === 'solana:mainnet' && liftoff.state === 'LAUNCHED' && ryntra === true && predictOn;
}

export type CreatorBetLack = 'coin' | 'coinMissing' | 'coinSol' | 'amount' | 'minimum';

/** What stands in the way of building the creator's graduation bet; null when ready. */
export function creatorBetLack(input: Readonly<{ amount: string; coin: CoinPick; lang: 'en' | 'uk' }>): CreatorBetLack | null {
  if (!input.coin.ok) return input.coin.lack;
  const amount = rawOfTyped(input.amount, input.coin.coin.decimals, input.lang);
  if (amount === null) return 'amount';
  if (amount < MIN_STAKE_RAW) return 'minimum';
  return null;
}

/** The `POST /api/predictions/pari/action` body for opening the creator's `graduated_by` bet on «Yes»; null when incomplete. */
export function creatorBetBody(
  input: Readonly<{
    owner: string;
    symbol: string;
    mint: string;
    launchTx?: string | null;
    horizon: CreatorHorizon;
    amount: string;
    coin: CoinPick;
    lang: 'en' | 'uk';
    now: number;
  }>,
): Record<string, unknown> | null {
  if (creatorBetLack(input) !== null || !input.coin.ok) return null;
  const asset = input.symbol.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,10}$/.test(asset)) return null;
  const raw = rawOfTyped(input.amount, input.coin.coin.decimals, input.lang);
  if (raw === null) return null;
  const launchTx = typeof input.launchTx === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(input.launchTx) ? input.launchTx : null;
  return {
    kind: 'open',
    owner: input.owner,
    template: {
      type: 'graduated',
      asset,
      mint: input.mint,
      ...(launchTx ? { launchTx } : {}),
      at: deadlineAt(input.now, input.horizon),
    },
    side: 'yes',
    amountRaw: raw.toString(),
    commitEnd: input.now + collectSecondsFor(input.horizon),
    collateral: input.coin.coin.mint,
    resolver: null,
    launchBy: 'ryntra',
    allowlist: [],
  };
}
