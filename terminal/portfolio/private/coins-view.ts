/**
 * The coins of the private balance as «Portfolio» draws them: every coin the private balance holds and every
 * coin of the wallet the ring takes, each under its name and logo, with its amount and worth — never a cut address.
 *
 * - SOL first, then the coins the private balance holds, then the wallet's coins it could hide — each group by worth.
 * - SOL is one coin under two names: the ring's (`RING_SOL`) and the portfolio's native position (`wallet:sol`); wrapped
 *   SOL is a token account of its own and is not offered (the ring keeps SOL natively).
 * - A wallet coin of the classic token program can be hidden; a Token-2022 coin stays open for now — which of its
 *   extensions the ring admits changes with the program's upgrades, so it is not guessed here.
 * - Decimals: the wallet's read, else the ring's known coins, else what was remembered at «Hide»; a coin with none is
 *   drawn without an amount to type — «Return» then takes it all back, and the wallet names it.
 *
 * Pure: the screen hands in what it read (`usePrivate`'s `held`, the portfolio's answer and market facts).
 */

import type { PortfolioResponse } from '@/lib/api/v1/contract';
import { RING_SOL } from '../../../lib/privacy/network.ts';
import { unitsOf, unitsText } from '../../../lib/privacy/payouts/check.ts';
import type { WalletNow } from '../../../lib/privacy/income/model.ts';
import { associatedAccount } from '../../../lib/privacy/income/hide.ts';

/** The classic SPL token program: its coins can go into the ring. */
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** The Token-2022 program: its coins are not offered to hide; a «Return» of one names it to the SDK. */
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
/** USDC as the ring and the site know it: its picture is kept with the site. */
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/** The portfolio's native SOL position, and the mint it names SOL by. */
const WALLET_SOL_ID = 'wallet:sol';
export const NATIVE_SOL = 'So11111111111111111111111111111111111111112';

/**
 * Coins whose vault the ring already has, with what they are (Helius docs, «Addresses», 27.11): no read is needed to
 * draw them, even when the wallet no longer holds any. Devnet's USDC is the test network's own.
 */
export const RING_COINS: Readonly<Record<string, Readonly<{ symbol: string; decimals: number }>>> = Object.freeze({
  [RING_SOL]: { symbol: 'SOL', decimals: 9 },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: 'USDC', decimals: 6 },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: 'USDT', decimals: 6 },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: 'JitoSOL', decimals: 9 },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: { symbol: 'JUP', decimals: 6 },
  '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU': { symbol: 'USDC', decimals: 6 },
});

/** What the ring takes once for a coin it has never held — its vault and registry entry, in lamports (devnet, 27.11: the
 * first «Hide» of a new coin cost 2 387 520 lamports, the next one 5 000 — `scripts/privacy/devnet-coins.mjs`). */
export const NEW_COIN_LAMPORTS = 2_382_520n;

/** That once-only charge as SOL text, rounded up to four places: «0.0024». */
export const NEW_COIN_SOL = String(Math.ceil(Number(NEW_COIN_LAMPORTS) / 100_000) / 10_000);

/** The most wallet coins offered to hide: the person's real coins, not a list of dust. */
export const MAX_OFFERED = 12;
/** A wallet coin worth less than this is dust and not offered. */
export const DUST_USD = 0.5;

/** What the market says of a coin: its symbol, name, logo and price (the portfolio's `fact`). */
export type CoinFact = Readonly<{ symbol: string | null; icon: string | null; price: number | null }> | null;

/** One coin of the wallet, as the portfolio read it. `program` — its token program; SOL's is none. */
export type WalletCoin = Readonly<{ mint: string; symbol: string | null; decimals: number | null; raw: bigint | null; usd: number | null; program: string | null }>;

export type PrivateCoin = Readonly<{
  /** The mint as the ring names it: `RING_SOL` for SOL. */
  mint: string;
  /** The mint the market and the logos know it by: SOL's is the native mint. */
  marketMint: string;
  symbol: string;
  decimals: number | null;
  /** Smallest units in the private balance. */
  hidden: bigint;
  /** Smallest units in the wallet, or null when the wallet holds none or was not read. */
  open: bigint | null;
  /** US dollars for one whole coin, when the market prices it. */
  price: number | null;
  /** The ring takes it from this wallet: SOL, or a coin of the classic token program the wallet holds. */
  canHide: boolean;
  /** Its token program when the wallet or the known coins say it; `native` for SOL. */
  program: 'native' | 'classic' | 'token2022' | 'unknown';
  /**
   * Where its picture may come from. `wallet` — the coin stands in the public wallet too, so asking for its logo tells
   * nobody anything new; `static` — a picture kept with the site (SOL, USDC); `letter` — a coin only the private balance
   * holds: no request names it to any route, it is drawn by its letter.
   */
  logo: 'wallet' | 'static' | 'letter';
}>;

/** The wallet's own coins from the portfolio's answer: native SOL under the ring's name for it; wrapped SOL left out. */
export function walletCoins(answer: Pick<PortfolioResponse, 'positions'> | null): WalletCoin[] {
  if (!answer) return [];
  const out = new Map<string, WalletCoin>();
  for (const position of answer.positions) {
    if (position.protocol !== 'wallet' || (position.kind !== 'coin' && position.kind !== 'lst')) continue;
    const token = position.tokens[0];
    if (!token) continue;
    const sol = position.id === WALLET_SOL_ID;
    if (!sol && token.mint === NATIVE_SOL) continue;
    const mint = sol ? RING_SOL : token.mint;
    if (out.has(mint)) continue;
    out.set(mint, { mint, symbol: token.symbol, decimals: token.decimals, raw: token.amountRaw === null ? null : BigInt(token.amountRaw), usd: token.usd, program: sol ? null : position.refs.program });
  }
  return [...out.values()];
}

/**
 * Her open wallet as income's «Hide» weighs it (`lib/privacy/income/model.ts` `WalletNow`), from the
 * portfolio's answer: native SOL, her wrapped SOL (where SOL proceeds land) and each coin with its token program.
 */
export function walletNowOf(answer: Pick<PortfolioResponse, 'positions'> | null, owner: string | null = null): WalletNow | null {
  if (!answer || !owner) return null;
  // Only her own associated wrapped SOL account is unwrapped by «Hide» (`lib/privacy/income/hide.ts`).
  const ownWrapped = associatedAccount(owner, NATIVE_SOL);
  let sol: bigint | null = null;
  let wrapped: bigint | null = null;
  const coins = new Map<string, { raw: bigint; program: string | null; decimals: number | null }>();
  for (const position of answer.positions) {
    if (position.protocol !== 'wallet' || (position.kind !== 'coin' && position.kind !== 'lst')) continue;
    const token = position.tokens[0];
    if (!token || token.amountRaw === null) continue;
    const raw = BigInt(token.amountRaw);
    if (position.id === WALLET_SOL_ID) sol = raw;
    else if (token.mint === NATIVE_SOL) {
      if (position.refs.account === ownWrapped) wrapped = (wrapped ?? 0n) + raw;
    }
    else if (!coins.has(token.mint)) coins.set(token.mint, { raw, program: position.refs.program, decimals: token.decimals });
  }
  return { sol, wrapped: wrapped ?? 0n, coins };
}

const short = (mint: string): string => `${mint.slice(0, 4)}…${mint.slice(-4)}`;

/** Worth in US dollars of `units` of a coin, or null when it cannot be told. */
export function worthOf(units: bigint, decimals: number | null, price: number | null): number | null {
  if (decimals === null || price === null || !(price >= 0)) return null;
  return (Number(units) / 10 ** decimals) * price;
}

/**
 * The coins to draw. `held` — the private balance (`usePrivate`'s `held`); `wallet` — `walletCoins`; `fact` — the market;
 * `walletRead` — whether the wallet's coins may be offered to hide (false on the test network: the portfolio reads mainnet);
 * `memory` — what the private balance remembered of a coin when it was hidden (`useRemembered`): a coin hidden in full no
 * longer stands in the wallet's read. Nothing is asked of another route about the private balance.
 */
export function privateCoins(
  held: readonly Readonly<{ mint: string; amount: bigint }>[],
  wallet: readonly WalletCoin[],
  fact: (mint: string) => CoinFact,
  walletRead = true,
  memory: (mint: string) => Readonly<{ symbol: string | null; decimals: number }> | null = () => null,
): PrivateCoin[] {
  const byMint = new Map(wallet.map((c) => [c.mint, c]));
  const coin = (mint: string, hidden: bigint): PrivateCoin => {
    const own = walletRead ? byMint.get(mint) : undefined;
    const known = RING_COINS[mint];
    const marketMint = mint === RING_SOL ? NATIVE_SOL : mint;
    const said = fact(marketMint);
    const kept = memory(mint);
    const decimals = own?.decimals ?? known?.decimals ?? kept?.decimals ?? null;
    const symbol = known?.symbol ?? own?.symbol ?? said?.symbol ?? kept?.symbol ?? short(mint);
    const open = own?.raw !== null && own?.raw !== undefined && own.raw > 0n ? own.raw : null;
    const program = mint === RING_SOL ? 'native' : own?.program === TOKEN_PROGRAM ? 'classic' : own?.program === TOKEN_2022 ? 'token2022' : own === undefined && known !== undefined ? 'classic' : 'unknown';
    // SOL, or a coin of the classic program the wallet holds; a Token-2022 coin or one the wallet does not name — not offered.
    const canHide = mint === RING_SOL || (own !== undefined && own.program === TOKEN_PROGRAM);
    const logo = mint === RING_SOL || mint === USDC_MINT ? 'static' : open !== null ? 'wallet' : 'letter';
    return { mint, marketMint, symbol, decimals, hidden, open, price: said?.price ?? null, canHide, program, logo };
  };
  const out: PrivateCoin[] = [];
  const solHidden = held.find((h) => h.mint === RING_SOL)?.amount ?? 0n;
  out.push(coin(RING_SOL, solHidden));
  const byWorth = (a: PrivateCoin, b: PrivateCoin) => (worthOf(b.hidden + (b.open ?? 0n), b.decimals, b.price) ?? -1) - (worthOf(a.hidden + (a.open ?? 0n), a.decimals, a.price) ?? -1);
  const hiddenCoins = held.filter((h) => h.mint !== RING_SOL && h.amount > 0n).map((h) => coin(h.mint, h.amount));
  out.push(...hiddenCoins.sort(byWorth));
  if (walletRead) {
    const seen = new Set(out.map((c) => c.mint));
    const offered = wallet
      .filter((c) => !seen.has(c.mint) && c.raw !== null && c.raw > 0n && (c.usd ?? 0) >= DUST_USD)
      .map((c) => coin(c.mint, 0n))
      .filter((c) => c.canHide)
      .sort(byWorth)
      .slice(0, MAX_OFFERED);
    out.push(...offered);
  }
  return out;
}

/** The private balance's worth in US dollars, or null unless every coin it holds is priced. */
export function hiddenWorth(coins: readonly PrivateCoin[]): number | null {
  let sum = 0;
  for (const c of coins) {
    if (c.hidden === 0n) continue;
    const worth = worthOf(c.hidden, c.decimals, c.price);
    if (worth === null) return null;
    sum += worth;
  }
  return sum;
}

/** Smallest units as the coin's text («0.05», «1200.5»); `null` decimals draws nothing. */
export function coinText(units: bigint, decimals: number | null): string | null {
  return decimals === null ? null : unitsText(units, decimals);
}

/** What a person typed as the coin's smallest units; null when it is not an amount the coin can hold. */
export function coinUnits(text: string, decimals: number | null): bigint | null {
  if (decimals === null) return null;
  // «.5» and «1.» read as people mean them, as the SOL field always did.
  const plain = text.trim().replace(',', '.').replace(/^\./, '0.').replace(/^(\d+)\.$/, '$1');
  return unitsOf(plain, decimals);
}
