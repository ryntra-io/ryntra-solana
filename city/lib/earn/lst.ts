/**
 * Liquid-staking tokens for SOL Staking and the arithmetic that keeps every figure in SOL: what one token is worth in
 * SOL, what a balance is worth, and the yield of the last epoch as a year's rate. The three core LSTs (JupSOL, INF,
 * JitoSOL) stay as top/fallback entries; verified LSTs discovered from Jupiter's `lst` tag are accepted alongside them.
 * Pure: the page, the server's feed and the tests import it alike. Nothing here invents a figure — a rate that was not
 * read is null, and a null is hidden on the screen, never drawn as a zero.
 */

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const LAMPORTS_PER_SOL = 1_000_000_000n;

export type CoreLstId = 'jupsol' | 'inf' | 'jitosol';
export type LstId = string;

export type Lst = Readonly<{
  id: LstId;
  symbol: string;
  mint: string;
  decimals: number;
  /** Whose staking it is, as the token's own maker names it. */
  maker: string;
  /**
   * Where its worth in SOL is read: an SPL stake pool account on chain (its total lamports over its token supply, and
   * the same two figures from the epoch before), Sanctum's public figures, or Jupiter's verified `lst` catalogue.
   */
  source: Readonly<{ kind: 'stake-pool'; pool: string }> | Readonly<{ kind: 'sanctum' }> | Readonly<{ kind: 'jupiter' }>;
}>;

export const LSTS: readonly Lst[] = [
  { id: 'jupsol', symbol: 'JupSOL', mint: 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', decimals: 9, maker: 'Jupiter', source: { kind: 'stake-pool', pool: '8VpRhuxa7sUUepdY3kQiTmX9rS5vx4WgaXiAnXq4KCtr' } },
  { id: 'inf', symbol: 'INF', mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', decimals: 9, maker: 'Sanctum', source: { kind: 'sanctum' } },
  { id: 'jitosol', symbol: 'JitoSOL', mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', decimals: 9, maker: 'Jito', source: { kind: 'stake-pool', pool: 'Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb' } },
];

export const LST_BY_MINT: ReadonlyMap<string, Lst> = new Map(LSTS.map((lst) => [lst.mint, lst]));

const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CLEAN_SYMBOL = /^[^\s\p{Cc}]{1,16}$/u;

export const isSolanaMint = (value: unknown): value is string => typeof value === 'string' && BASE58_MINT.test(value);

/** Verified LSTs discovered from the server's feed for the current session; core entries always win. */
const verifiedById = new Map<string, Lst>();
const verifiedByMint = new Map<string, Lst>();

/** Registers verified dynamic LSTs from the server's feed so stores and tickets resolve them by id or mint. */
export function registerVerifiedLsts(lsts: readonly Lst[]): void {
  for (const lst of lsts) {
    if (LST_BY_MINT.has(lst.mint) || LSTS.some((core) => core.id === lst.id)) continue;
    if (!isSolanaMint(lst.mint) || lst.mint === SOL_MINT) continue;
    verifiedById.set(lst.id, lst);
    verifiedByMint.set(lst.mint, lst);
  }
}

export function lstOf(id: string, extra?: readonly Lst[]): Lst | null {
  const core = LSTS.find((lst) => lst.id === id || lst.mint === id);
  if (core) return core;
  if (extra) {
    const found = extra.find((lst) => lst.id === id || lst.mint === id);
    if (found) return found;
  }
  return verifiedById.get(id) ?? verifiedByMint.get(id) ?? null;
}

export function lstByMint(mint: string, extra?: readonly Lst[]): Lst | null {
  const core = LST_BY_MINT.get(mint);
  if (core) return core;
  if (extra) {
    const found = extra.find((lst) => lst.mint === mint);
    if (found) return found;
  }
  return verifiedByMint.get(mint) ?? null;
}

export type LstRowMeta = Readonly<{
  id: string;
  mint?: string;
  symbol?: string;
  decimals?: number;
  maker?: string;
  verified?: boolean;
}>;

/** Builds the full verified LST catalogue: the three core LSTs first, then any verified LSTs carried by the feed. */
export function lstCatalogOf(rows?: readonly LstRowMeta[]): readonly Lst[] {
  if (!rows || rows.length === 0) return LSTS;
  const out: Lst[] = [...LSTS];
  const seen = new Set<string>(LSTS.map((lst) => lst.mint));
  for (const row of rows) {
    if (row.verified !== true) continue;
    if (!isSolanaMint(row.mint) || row.mint === SOL_MINT || seen.has(row.mint)) continue;
    if (typeof row.symbol !== 'string' || !CLEAN_SYMBOL.test(row.symbol.trim())) continue;
    if (typeof row.decimals !== 'number' || !Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 12) continue;
    const symbol = row.symbol.trim();
    const maker = typeof row.maker === 'string' && row.maker.trim().length > 0 ? row.maker.trim().slice(0, 40) : symbol;
    seen.add(row.mint);
    out.push({ id: row.id || row.mint, symbol, mint: row.mint, decimals: row.decimals, maker, source: { kind: 'jupiter' } });
  }
  return out;
}

/**
 * Parses verified LSTs from Jupiter Tokens v2 (`/tokens/v2/tag?query=lst`): strictly requires `isVerified === true`
 * and rejects tokens flagged suspicious (`audit.isSus`). Core LSTs stay in `LSTS` with their direct pool/Sanctum reads.
 */
export function parseJupiterLstTokens(raw: unknown, limit = 40): Lst[] {
  if (!Array.isArray(raw)) return [];
  const ranked: { lst: Lst; score: number; liquidity: number }[] = [];
  const seen = new Set<string>([SOL_MINT, ...LSTS.map((lst) => lst.mint)]);
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    if (row.isVerified !== true) continue;
    const audit = row.audit && typeof row.audit === 'object' ? (row.audit as Record<string, unknown>) : null;
    if (audit?.isSus === true) continue;
    const mint = row.id;
    if (!isSolanaMint(mint) || seen.has(mint)) continue;
    if (typeof row.symbol !== 'string') continue;
    const symbol = row.symbol.trim();
    if (!CLEAN_SYMBOL.test(symbol)) continue;
    const decimals = row.decimals;
    if (typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > 12) continue;
    const name = typeof row.name === 'string' ? row.name.replace(/\s+/g, ' ').trim() : '';
    const maker = name ? name.slice(0, 40) : symbol;
    const score = typeof row.organicScore === 'number' && Number.isFinite(row.organicScore) ? row.organicScore : 0;
    const liquidity = typeof row.liquidity === 'number' && Number.isFinite(row.liquidity) ? row.liquidity : 0;
    seen.add(mint);
    ranked.push({ lst: { id: mint, symbol, mint, decimals, maker, source: { kind: 'jupiter' } }, score, liquidity });
  }
  ranked.sort((a, b) => b.liquidity - a.liquidity || b.score - a.score || a.lst.symbol.localeCompare(b.lst.symbol));
  return ranked.slice(0, Math.max(0, limit)).map((entry) => entry.lst);
}

/**
 * What a token is worth in SOL, as two whole numbers so no float rounds it: `lamports` for every `supply` base units.
 * A stake pool states it as its total lamports over its token supply; Sanctum as the lamports one whole token is
 * worth (`supply` = 10^decimals).
 */
export type SolRate = Readonly<{ lamports: string; supply: string }>;

const DIGITS = /^\d{1,30}$/;

export function rateOf(lamports: bigint | string, supply: bigint | string): SolRate | null {
  const l = typeof lamports === 'bigint' ? lamports : DIGITS.test(lamports) ? BigInt(lamports) : -1n;
  const s = typeof supply === 'bigint' ? supply : DIGITS.test(supply) ? BigInt(supply) : -1n;
  if (l <= 0n || s <= 0n) return null;
  return { lamports: l.toString(), supply: s.toString() };
}

/** A balance of the token in lamports of SOL, rounded down; null for a malformed balance or no rate. */
export function lamportsOf(raw: bigint | string, rate: SolRate | null): bigint | null {
  if (!rate) return null;
  const amount = typeof raw === 'bigint' ? raw : DIGITS.test(raw) ? BigInt(raw) : null;
  if (amount === null || amount < 0n) return null;
  return (amount * BigInt(rate.lamports)) / BigInt(rate.supply);
}

/** SOL for one whole token, for reading only (1.0821 SOL). */
export function solPerToken(rate: SolRate | null, decimals = 9): number | null {
  if (!rate) return null;
  const value = (Number(rate.lamports) / Number(rate.supply)) * 10 ** decimals / 1e9;
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** The epochs in a year at the slot time the network actually kept lately. Null without a measured slot time. */
export function epochsPerYear(slotsPerEpoch: number, slotMs: number | null): number | null {
  if (!Number.isFinite(slotsPerEpoch) || slotsPerEpoch <= 0 || slotMs === null || !Number.isFinite(slotMs) || slotMs < 200 || slotMs > 2_000) return null;
  return (365.25 * 24 * 3_600_000) / (slotsPerEpoch * slotMs);
}

/** The largest change in a token's worth over one epoch that is still a yield and not a broken read: 1 %. */
const MAX_EPOCH_MOVE = 0.01;

/**
 * The yield of the last epoch as a year's rate, per cent: the token's worth in SOL now against the same at the epoch
 * before, compounded over the epochs of a year. A loss (a slashing) is a negative rate, said as it is. Null when
 * either side is missing or the move is past what an epoch of staking can be.
 */
export function epochApyPercent(now: SolRate | null, before: SolRate | null, perYear: number | null): number | null {
  if (!now || !before || perYear === null) return null;
  const a = Number(now.lamports) / Number(now.supply);
  const b = Number(before.lamports) / Number(before.supply);
  if (!(a > 0) || !(b > 0)) return null;
  const move = a / b - 1;
  if (!Number.isFinite(move) || Math.abs(move) > MAX_EPOCH_MOVE) return null;
  const apy = (Math.pow(1 + move, perYear) - 1) * 100;
  return Number.isFinite(apy) ? apy : null;
}

/** Lamports as SOL text: 1.2345 SOL, small sums with their significant digits, a sign when asked. */
export function solText(lamports: bigint | null, signed = false): string {
  if (lamports === null) return '—';
  const negative = lamports < 0n;
  const abs = negative ? -lamports : lamports;
  const value = Number(abs) / 1e9;
  const digits = value === 0 ? 0 : value >= 100 ? 2 : value >= 1 ? 4 : value >= 0.001 ? 5 : 7;
  const body = value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
  const sign = negative ? '−' : signed && abs > 0n ? '+' : '';
  return `${sign}${body}`;
}

/** A rate as the card writes it: 6.2 %. */
export function percentText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  return `${value < 0 ? '−' : ''}${abs.toFixed(abs >= 10 ? 1 : 2).replace(/\.?0+$/, '')}%`;
}
