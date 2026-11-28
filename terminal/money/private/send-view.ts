/**
 * «Money → Send» in the private mode: the coins a private transfer may carry and the step the form is at.
 * The recipient is read as the open form reads it — an address, a `.sol` / `.skr` name, a contact — by the money logic
 * (`city/lib/money/recipient.ts`); what this module adds is the private side: only coins the private balance holds,
 * named without asking any route about them, and the steps up to «Send privately».
 *
 * Pure: the screen hands in what it read (`usePrivate`'s `held`, the money store's wallet, what «Hide» remembered).
 */

import { RING_SOL } from '../../../lib/privacy/network.ts';
import { RING_COINS, USDC_MINT, coinUnits } from '../../portfolio/private/coins-view.ts';

/** A coin of the wallet as the money store reads it — the fields this module needs. */
export type WalletAsset = Readonly<{ native: boolean; mint: string | null; symbol: string; decimals: number; icon: string | null }>;

export type SendCoin = Readonly<{
  /** As the ring names it: `RING_SOL` for SOL. */
  mint: string;
  symbol: string;
  decimals: number;
  /** Smallest units in the private balance. */
  hidden: bigint;
  /**
   * Its picture: `static` — kept with the site (SOL, USDC); `wallet` — the open wallet holds it too, so the wallet's own
   * picture tells nothing new; `letter` — only the private balance holds it: no route is asked.
   */
  logo: 'static' | 'wallet' | 'letter';
  icon: string | null;
}>;

const short = (mint: string): string => `${mint.slice(0, 4)}…${mint.slice(-4)}`;

/**
 * The coins a private transfer may carry: what the private balance holds, SOL first, then by amount held. A coin whose
 * decimals nobody can tell (received privately, never in this wallet, not remembered) is left out — an amount cannot be
 * typed in it; «Portfolio» returns it whole.
 */
export function sendCoins(
  held: readonly Readonly<{ mint: string; amount: bigint }>[],
  assets: readonly WalletAsset[],
  remembered: (mint: string) => Readonly<{ symbol: string | null; decimals: number }> | null = () => null,
): SendCoin[] {
  const out: SendCoin[] = [];
  for (const h of held) {
    if (h.amount <= 0n) continue;
    const asset = assets.find((a) => (a.native ? RING_SOL : a.mint) === h.mint);
    const known = RING_COINS[h.mint];
    const kept = remembered(h.mint);
    const decimals = asset?.decimals ?? known?.decimals ?? kept?.decimals ?? null;
    if (decimals === null) continue;
    const symbol = known?.symbol ?? asset?.symbol ?? kept?.symbol ?? short(h.mint);
    const logo = h.mint === RING_SOL || h.mint === USDC_MINT ? 'static' : asset ? 'wallet' : 'letter';
    out.push({ mint: h.mint, symbol, decimals, hidden: h.amount, logo, icon: logo === 'wallet' ? (asset?.icon ?? null) : null });
  }
  const weight = (c: SendCoin): number => (c.mint === RING_SOL ? Number.POSITIVE_INFINITY : Number(c.hidden) / 10 ** c.decimals);
  return out.sort((a, b) => weight(b) - weight(a));
}

/** How the recipient reads, as the money logic says it (`readRecipient` + the name's lookup). */
export type WhoRead = Readonly<{
  kind: 'empty' | 'problem' | 'address' | 'name' | 'request';
  /** The name's lookup, for a `.sol` / `.skr` name. */
  name?: 'RESOLVING' | 'FOUND' | 'NOT_FOUND' | 'UNAVAILABLE' | null;
}>;

export type SendStep =
  | 'who' // nothing typed, or not an address this form sends to
  | 'request' // a `solana:` request or a payment link: its coin and amount are the open form's
  | 'self' // the person's own address, typed or behind a name
  | 'finding' // a name being looked up
  | 'no-name' // a name nobody holds, or the lookup did not answer
  | 'check-whole' // a recipient that looks like one the person paid before: check the whole address once
  | 'check-new' // a recipient never paid before: check it once
  | 'amount' // the amount still to type, or not one the coin can hold
  | 'over' // more than the private balance holds of the coin
  | 'send'; // ready: one press, one signature

/**
 * The step the private form is at. `recipient` — the address the money logic resolved, or null; `lookalike`, `isNew`
 * and `accepted` — its guards, as the open form keeps them; `typed` — the amount as typed.
 */
export function sendStep(input: Readonly<{
  who: WhoRead;
  owner: string;
  recipient: string | null;
  /** The engine's check of the recipient said it cannot be paid (a program, a mint …). */
  refused?: boolean;
  lookalike: boolean;
  isNew: boolean;
  accepted: Readonly<{ lookalike: string | null; fresh: string | null }>;
  coin: SendCoin | null;
  typed: string;
}>): SendStep {
  const { who, recipient, coin } = input;
  if (who.kind === 'request') return 'request';
  if (who.kind === 'name' && who.name !== 'FOUND') return who.name === 'RESOLVING' || who.name === null || who.name === undefined ? 'finding' : 'no-name';
  if (who.kind === 'empty' || who.kind === 'problem' || !recipient || input.refused) return 'who';
  if (recipient === input.owner) return 'self';
  if (input.lookalike && input.accepted.lookalike !== recipient) return 'check-whole';
  if (input.isNew && input.accepted.fresh !== recipient) return 'check-new';
  const units = coin ? coinUnits(input.typed, coin.decimals) : null;
  if (!coin || units === null) return 'amount';
  if (units > coin.hidden) return 'over';
  return 'send';
}
