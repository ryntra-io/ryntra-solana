/**
 * Money that came to the open wallet while the terminal is private. The home page then shows one quiet «Hide» with the amount; one signature puts it into the private balance by the
 * same path «Hide» takes in «Portfolio», and the button goes quietly once it landed.
 *
 * What counts as arrived: what the open wallet can spend now above the amount it is counted from. That amount is the
 * wallet's own when the private home page first looked at it, and follows it down whenever the wallet spends — so only
 * money that came in since is offered, never what the person kept in the open on purpose before:
 * - a coin first read (a wallet the home page never looked at, or a read that once missed the coin) starts at what it
 *   holds now: nothing of it is offered;
 * - a «Return» from the private balance to the wallet lifts the amount by what came back (`returned`): money she took out
 *   herself is not offered back to her;
 * - a «Hide» that landed counts the coin from what the wallet held when it was asked (`hidden`): the read that follows
 *   lowers it by the network's fee, and nothing is offered twice;
 * - a memory not looked at for `SEEN_WINDOW_MS` starts again at the wallet as it is: money that came long ago she has
 *   long since used or moved.
 *
 * The coins: SOL and the dollars whose vault the ring already keeps (`coins-view.ts` `RING_COINS`) — the money people pay
 * each other; no first-time charge for a coin's place in the ring, so nothing more to say before the signature. One
 * button: the first coin of the list that has arrived; the next stands once it is hidden.
 *
 * Pure: the screen hands in what the open wallet can spend now and the memory it keeps in the sealed vault
 * (`HideArrived.tsx`).
 */

import { RING_SOL } from '../../../lib/privacy/network.ts';

export type ArrivalCoin = Readonly<{
  /** The coin as the ring names it: `RING_SOL` for SOL. */
  mint: string;
  symbol: string;
  decimals: number;
  /** Less than this — dust, a rent refund, a fee's change: not offered. Smallest units. */
  least: bigint;
}>;

/** USDC and USDT as the ring keeps them, and the test network's own USDC. */
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const USDC_TEST = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

/** The coins an arrival is offered for, in the order one button offers them. */
export const ARRIVAL_COINS: readonly ArrivalCoin[] = Object.freeze([
  { mint: RING_SOL, symbol: 'SOL', decimals: 9, least: 10_000_000n },
  { mint: USDC, symbol: 'USDC', decimals: 6, least: 1_000_000n },
  { mint: USDT, symbol: 'USDT', decimals: 6, least: 1_000_000n },
  { mint: USDC_TEST, symbol: 'USDC', decimals: 6, least: 1_000_000n },
]);

/** The coins other than SOL, as a wallet's read asks for them. */
export const ARRIVAL_TOKENS: readonly string[] = Object.freeze(ARRIVAL_COINS.filter((coin) => coin.mint !== RING_SOL).map((coin) => coin.mint));

/** What the open wallet can spend now, by the ring's name of each coin. A coin the read did not answer for is absent — unknown, never zero. */
export type OpenNow = ReadonlyMap<string, bigint>;

/**
 * The open wallet as the engine's holdings read gives it (`city/lib/trade/wallet.ts` `Holdings`, the main network): SOL
 * the wallet can spend — the fee reserve already kept back — and each token of the list. A token the read does not name
 * holds none of it when the read is whole, and is unknown when it came by halves.
 */
export function openOfHoldings(holdings: Readonly<{ sol: Readonly<{ spendableRaw: string }> | null; tokens: ReadonlyMap<string, Readonly<{ spendableRaw: string }>>; complete: boolean }>): OpenNow {
  const out = new Map<string, bigint>();
  if (holdings.sol && RAW.test(holdings.sol.spendableRaw)) out.set(RING_SOL, BigInt(holdings.sol.spendableRaw));
  for (const mint of ARRIVAL_TOKENS) {
    const held = holdings.tokens.get(mint);
    if (held && RAW.test(held.spendableRaw)) out.set(mint, BigInt(held.spendableRaw));
    else if (!held && holdings.complete) out.set(mint, 0n);
  }
  return out;
}

/**
 * The open wallet as the private balance's relay reads it (`lib/privacy/income/hide.ts` `walletNowOf`, the test
 * network): SOL above the network's fee reserve, and each token of the list — none where the wallet has no account of it.
 */
export function openOfWallet(wallet: Readonly<{ sol: bigint | null; coins: ReadonlyMap<string, Readonly<{ raw: bigint }>> }>, reserve: bigint): OpenNow {
  const out = new Map<string, bigint>();
  if (wallet.sol !== null) out.set(RING_SOL, wallet.sol > reserve ? wallet.sol - reserve : 0n);
  for (const mint of ARRIVAL_TOKENS) out.set(mint, wallet.coins.get(mint)?.raw ?? 0n);
  return out;
}

/** The memory of one wallet: when the private home page last looked, and per coin the amount arrivals count from. */
export type Seen = Readonly<{ at: number; from: Readonly<Record<string, string>> }>;

/** A memory older than this starts again at the wallet as it is. */
export const SEEN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** The most coins the memory keeps: the list's own. */
const KNOWN = new Set(ARRIVAL_COINS.map((coin) => coin.mint));

const RAW = /^\d{1,20}$/;

/** A memory as the vault hands it back; anything else is no memory. */
export function seenOf(value: unknown): Seen | null {
  const v = value as Seen | null;
  if (typeof v !== 'object' || v === null || !Number.isFinite(v.at) || v.at <= 0 || typeof v.from !== 'object' || v.from === null) return null;
  const from: Record<string, string> = {};
  for (const [mint, raw] of Object.entries(v.from)) if (KNOWN.has(mint) && typeof raw === 'string' && RAW.test(raw)) from[mint] = raw;
  return { at: v.at, from };
}

const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/**
 * The private home page looked at the open wallet: the memory as it stands after this look. A coin read for the first
 * time starts at what it holds; a coin the wallet now holds less of follows it down; a coin not read keeps its memory.
 */
export function lookedAt(seen: Seen | null, now: OpenNow, at: number): Seen {
  const fresh = seen !== null && at - seen.at <= SEEN_WINDOW_MS && at >= seen.at;
  const from: Record<string, string> = fresh ? { ...seen.from } : {};
  for (const coin of ARRIVAL_COINS) {
    const held = now.get(coin.mint);
    if (held === undefined) continue;
    const was = from[coin.mint];
    from[coin.mint] = (was === undefined ? held : min(BigInt(was), held)).toString();
  }
  return { at, from };
}

/** What one button offers now: the first coin of the list whose arrival reaches its least, and how much of it came. */
export type Arrival = Readonly<{ coin: ArrivalCoin; raw: bigint; held: bigint }>;

export function arrivalOf(seen: Seen | null, now: OpenNow): Arrival | null {
  if (!seen) return null;
  for (const coin of ARRIVAL_COINS) {
    const held = now.get(coin.mint);
    const was = seen.from[coin.mint];
    if (held === undefined || was === undefined) continue;
    const raw = held - BigInt(was);
    if (raw >= coin.least) return { coin, raw, held };
  }
  return null;
}

/**
 * A «Hide» of an arrival landed: the coin counts from what the wallet held when it was asked, so nothing is offered again
 * before the wallet is read anew; that read follows the wallet down by the network's fee.
 */
export function hidden(seen: Seen, arrival: Arrival): Seen {
  const was = seen.from[arrival.coin.mint];
  const from = was === undefined || BigInt(was) < arrival.held ? arrival.held.toString() : was;
  return { at: seen.at, from: { ...seen.from, [arrival.coin.mint]: from } };
}

/** A «Return» to the wallet landed: what came back is hers, not an arrival. `mint` — the ring's name; SOL when absent. */
export function returned(seen: Seen, mint: string | undefined, raw: bigint): Seen {
  const coin = mint ?? RING_SOL;
  const was = seen.from[coin];
  if (was === undefined || raw <= 0n) return seen;
  return { at: seen.at, from: { ...seen.from, [coin]: (BigInt(was) + raw).toString() } };
}
