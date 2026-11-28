/**
 * What the person's bots, agents and launches brought her, as her private pocket sees it: income that landed
 * in her open wallet and that one tap puts into her private balance.
 *
 * Where income lands is the engine's and is not changed here. A regular buy (DCA) lands the coin in her
 * wallet; the agent's exit, a budget grid's or a signal's sale, a copy's sale land what they got in her own account of
 * the budget's token (SOL as wrapped SOL); a launch's creator fees land in her wallet when she takes them. The agent's key
 * signs only inside her smart account's policies, and those name no ring program — so nothing deposits for her on its
 * own. What this file does: list what came in, and say how much of it one tap
 * can put away now — never more than her wallet still holds.
 *
 * Pure: the server hands in its books' rows (`arrivals.server.ts`), the screen the wallet's read.
 */

/** Where income came from — one word each on the screen. */
export const INCOME_SOURCES = ['dca', 'exit', 'grid', 'signal', 'copy', 'creator'] as const;
export type IncomeSource = (typeof INCOME_SOURCES)[number];

/** One arrival: a coin that landed in her wallet, base units, when, from what. `id` — the source's own, unique. */
export type IncomeItem = Readonly<{ id: string; source: IncomeSource; mint: string; raw: string; at: number }>;

/** The mint SOL proceeds land under: wrapped SOL in her own token account. The ring keeps SOL natively. */
export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';

/** How far back income is offered: older arrivals she has long since used or moved. */
export const INCOME_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** SOL left in the wallet for the network's fees after a «Hide» of SOL income, lamports. */
export const SOL_RESERVE = 5_000_000n;

/** The most arrivals one answer carries, the newest first. */
export const INCOME_ITEMS_MAX = 200;

const RAW = /^\d{1,20}$/;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** An arrival as the server may hand it: a known source, a coin's address, a positive amount, a time. */
export function isIncomeItem(value: unknown): value is IncomeItem {
  const v = value as IncomeItem | null;
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof v.id === 'string' &&
    v.id.length > 0 &&
    v.id.length <= 200 &&
    (INCOME_SOURCES as readonly string[]).includes(v.source) &&
    ADDRESS.test(v.mint) &&
    RAW.test(v.raw) &&
    BigInt(v.raw) > 0n &&
    Number.isFinite(v.at) &&
    v.at > 0
  );
}

/**
 * Whether income goes to the private pocket: her own word when she said one (`DriveSettings.incomePrivate`), else the
 * terminal's one switch «Private».
 */
export function incomePrivate(said: boolean | null | undefined, mode: boolean): boolean {
  return typeof said === 'boolean' ? said : mode;
}

/** What her open wallet holds now, as the screen read it: native SOL, wrapped SOL, and each coin with its token program. */
export type WalletNow = Readonly<{
  sol: bigint | null;
  wrapped: bigint | null;
  coins: ReadonlyMap<string, Readonly<{ raw: bigint; program: string | null; decimals: number | null }>>;
}>;

/** The classic token program: its coins go into the ring; a Token-2022 coin stays open for now. */
export const CLASSIC_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

/** One coin of income one tap puts away: SOL (from wrapped SOL and the wallet) or a coin, with where it came from. */
export type PendingIncome = Readonly<{
  /** `sol` — SOL proceeds and SOL fees; `coin` — a coin a regular buy brought. */
  kind: 'sol' | 'coin';
  /** The coin's mint as the market knows it (wrapped SOL's for SOL). */
  mint: string;
  /** What came in since the last «Hide» and is still in the wallet, base units. */
  raw: bigint;
  /** SOL only: the wrapped SOL account's whole balance, unwrapped into the wallet in the same signature (0 — none). */
  unwrap: bigint;
  /** Where it came from, the order of `INCOME_SOURCES`. */
  sources: readonly IncomeSource[];
  /** The newest arrival counted: a «Hide» that lands marks income up to here as put away. */
  until: number;
}>;

const ordered = (sources: Iterable<IncomeSource>): IncomeSource[] => {
  const set = new Set(sources);
  return INCOME_SOURCES.filter((s) => set.has(s));
};

/**
 * What one tap can put away: the arrivals after `hiddenUntil` and inside the window, by coin, each no more than her wallet
 * holds of it now. SOL counts wrapped SOL first (unwrapped in the same signature), then native SOL above the fee reserve.
 * A coin the wallet was not read for, or one of another token program than the classic, is not offered.
 */
export function pendingIncome(items: readonly IncomeItem[], wallet: WalletNow, opts: Readonly<{ hiddenUntil: HiddenUntil; now: number; windowMs?: number }>): PendingIncome[] {
  const since = opts.now - (opts.windowMs ?? INCOME_WINDOW_MS);
  const by = new Map<string, { raw: bigint; sources: IncomeSource[]; until: number }>();
  for (const item of items) {
    if (!isIncomeItem(item) || item.at > opts.now || item.at <= Math.max(since, opts.hiddenUntil[item.mint] ?? 0)) continue;
    const key = item.mint === WRAPPED_SOL ? WRAPPED_SOL : item.mint;
    const was = by.get(key) ?? { raw: 0n, sources: [], until: 0 };
    by.set(key, { raw: was.raw + BigInt(item.raw), sources: [...was.sources, item.source], until: Math.max(was.until, item.at) });
  }
  const out: PendingIncome[] = [];
  for (const [mint, got] of by) {
    if (mint === WRAPPED_SOL) {
      if (wallet.sol === null && wallet.wrapped === null) continue;
      const wrapped = wallet.wrapped ?? 0n;
      const native = wallet.sol ?? 0n;
      const unwrap = wrapped < got.raw ? wrapped : got.raw;
      const fromNative = got.raw - unwrap;
      const spare = native > SOL_RESERVE ? native - SOL_RESERVE : 0n;
      const raw = unwrap + (fromNative < spare ? fromNative : spare);
      if (raw > 0n) out.push({ kind: 'sol', mint, raw, unwrap: wrapped, sources: ordered(got.sources), until: got.until });
      continue;
    }
    const held = wallet.coins.get(mint);
    if (!held || held.program !== CLASSIC_TOKEN) continue;
    const raw = held.raw < got.raw ? held.raw : got.raw;
    if (raw > 0n) out.push({ kind: 'coin', mint, raw, unwrap: 0n, sources: ordered(got.sources), until: got.until });
  }
  // SOL first, then coins by amount's order of arrival.
  return out.sort((a, b) => (a.kind === b.kind ? b.until - a.until : a.kind === 'sol' ? -1 : 1));
}

/** Per coin (its mint as the arrivals name it), the newest arrival already put away, ms. */
export type HiddenUntil = Readonly<Record<string, number>>;

/**
 * The most coins the mark keeps, the newest first. Far more coins than a person's bots bring in the window; should a coin
 * still fall out, its income is offered again — and never more than her wallet holds of it.
 */
export const HIDDEN_COINS_MAX = 64;

/** A «Hide» of one coin's income landed: its arrivals up to `until` are put away; a mark never goes back. */
export function nextHiddenUntil(was: HiddenUntil, mint: string, until: number): HiddenUntil {
  const next: Record<string, number> = { ...was, [mint]: Math.max(was[mint] ?? 0, until) };
  const kept = Object.entries(next)
    .sort((a, b) => b[1] - a[1])
    .slice(0, HIDDEN_COINS_MAX);
  return Object.fromEntries(kept);
}

/** Two marks as one: per coin, the later. A mark read from the server never undoes one this screen just made. */
export function mergeHidden(a: HiddenUntil, b: HiddenUntil): HiddenUntil {
  let out: HiddenUntil = a;
  for (const [mint, at] of Object.entries(b)) out = nextHiddenUntil(out, mint, at);
  return out;
}

/** A mark as stored or sent: known coins' addresses to times, nothing else. */
export function readHiddenUntil(value: unknown): HiddenUntil {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [mint, at] of Object.entries(value as Record<string, unknown>)) {
    if (ADDRESS.test(mint) && typeof at === 'number' && Number.isFinite(at) && at >= 0) out[mint] = at;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]).slice(0, HIDDEN_COINS_MAX));
}
