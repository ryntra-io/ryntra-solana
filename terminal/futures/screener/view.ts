import type { AssetClass, Level, MarketMetrics } from '../../../lib/futures-brief/types.ts';

/**
 * The futures screener on screen: which markets a view keeps, how a column sorts them, which columns a view shows and
 * what state the table is in. Every figure is the brief engine's (`lib/futures-brief`, `GET /api/solana/futures/brief`);
 * nothing here adds one — a figure the engine did not read stays null and the screen writes «—».
 *
 * Pure: the screen and the tests read it as it is.
 */

/* ------------------------------------------------------------------ views */

export type ViewId = 'movers' | 'burst' | 'volatility' | 'funding' | 'stocks' | 'starred';
export const VIEW_IDS: readonly ViewId[] = ['movers', 'burst', 'volatility', 'funding', 'stocks', 'starred'];
export const isViewId = (value: unknown): value is ViewId => typeof value === 'string' && (VIEW_IDS as readonly string[]).includes(value);
export const DEFAULT_VIEW: ViewId = 'movers';

export type MoveWindow = '5m' | '1h' | '24h';
export const MOVE_WINDOWS: readonly MoveWindow[] = ['5m', '1h', '24h'];
export const isMoveWindow = (value: unknown): value is MoveWindow => typeof value === 'string' && (MOVE_WINDOWS as readonly string[]).includes(value);
/** The move «Movers» ranks by until a person picks another: the day's, read for every market. */
export const DEFAULT_WINDOW: MoveWindow = '24h';

export type ColumnId = 'market' | 'price' | 'change5m' | 'change1h' | 'change24h' | 'volume' | 'burst' | 'volatility' | 'oi' | 'funding' | 'depth';
/** Every column, in the order the table stands them. */
export const COLUMN_IDS: readonly ColumnId[] = ['market', 'price', 'change5m', 'change1h', 'change24h', 'volume', 'burst', 'volatility', 'oi', 'funding', 'depth'];

export type SortKey = 'symbol' | 'price' | 'change5m' | 'change1h' | 'change24h' | 'moveSize' | 'volume' | 'burst' | 'volatility' | 'oi' | 'funding' | 'fundingSize' | 'depth';
const SORT_KEYS: readonly SortKey[] = ['symbol', 'price', 'change5m', 'change1h', 'change24h', 'moveSize', 'volume', 'burst', 'volatility', 'oi', 'funding', 'fundingSize', 'depth'];
export type Sort = Readonly<{ key: SortKey; dir: 'asc' | 'desc' }>;

/** The column a sort key stands under: the size of a move under its window's move, the size of funding under funding. */
export function columnOfSort(key: SortKey, window: MoveWindow): ColumnId {
  if (key === 'symbol') return 'market';
  if (key === 'moveSize') return changeColumn(window);
  if (key === 'fundingSize') return 'funding';
  return key;
}

export const changeColumn = (window: MoveWindow): ColumnId => (window === '5m' ? 'change5m' : window === '1h' ? 'change1h' : 'change24h');

/** The sort key a column's head sorts by: the figure as it reads, with its sign. */
export const sortOfColumn = (column: ColumnId): SortKey => (column === 'market' ? 'symbol' : column);

/** A sort by a figure's size whichever its sign — a view's own order, never a head's first tap. */
export const bySize = (key: SortKey): boolean => key === 'moveSize' || key === 'fundingSize';

/**
 * How a sorted column's head reads: `size` — the biggest either way first (a view's own order of moves or funding);
 * `desc` and `asc` — by the figure with its sign.
 */
export const sortMark = (sort: Sort): 'size' | 'asc' | 'desc' => (bySize(sort.key) ? 'size' : sort.dir);

/**
 * A view: a ready-made sort, filter and set of columns. `window` — the move the view reads (its change column); for
 * «Movers» the person picks it (`windowOf`). `keep` — which markets it shows: a view that ranks by a figure keeps every
 * market, and one whose figure was not read stands after those that have it, a dash in its cell — it is never left
 * out. `main` — the columns of «Columns: Main». `figure` — the view's own column, the phone's figure beside the price.
 */
export type View = Readonly<{
  id: ViewId;
  window: MoveWindow;
  sort: Sort;
  keep: (market: MarketMetrics, starred: ReadonlySet<string>) => boolean;
  main: readonly ColumnId[];
  figure: ColumnId;
}>;

/** Markets that follow a calendar: stocks, commodities, currencies and whatever else Phoenix lists with hours. */
const SESSION_CLASSES: ReadonlySet<AssetClass> = new Set(['equity', 'commodity', 'fx', 'other']);

const every = () => true;

export const VIEWS: Readonly<Record<ViewId, View>> = {
  movers: {
    id: 'movers',
    window: DEFAULT_WINDOW,
    sort: { key: 'moveSize', dir: 'desc' },
    keep: every,
    main: ['market', 'price', 'change24h', 'volume', 'oi', 'funding'],
    figure: 'change24h',
  },
  burst: {
    id: 'burst',
    window: '5m',
    sort: { key: 'burst', dir: 'desc' },
    keep: every,
    main: ['market', 'price', 'change5m', 'burst', 'volume', 'oi'],
    figure: 'burst',
  },
  volatility: {
    id: 'volatility',
    window: '24h',
    sort: { key: 'volatility', dir: 'desc' },
    keep: every,
    main: ['market', 'price', 'change24h', 'volatility', 'volume', 'depth'],
    figure: 'volatility',
  },
  funding: {
    id: 'funding',
    window: '24h',
    sort: { key: 'fundingSize', dir: 'desc' },
    keep: every,
    main: ['market', 'price', 'change24h', 'funding', 'oi', 'volume'],
    figure: 'funding',
  },
  stocks: {
    id: 'stocks',
    window: '24h',
    sort: { key: 'volume', dir: 'desc' },
    keep: (market) => SESSION_CLASSES.has(market.assetClass),
    main: ['market', 'price', 'change24h', 'volume', 'oi', 'funding'],
    figure: 'change24h',
  },
  starred: {
    id: 'starred',
    window: '24h',
    sort: { key: 'volume', dir: 'desc' },
    keep: (market, starred) => starred.has(market.symbol.toUpperCase()),
    main: ['market', 'price', 'change1h', 'change24h', 'volume', 'burst', 'oi', 'funding'],
    figure: 'change24h',
  },
};

/** The move a view reads: «Movers» by the person's own choice, every other view by its preset. */
export const windowOf = (view: ViewId, chosen: MoveWindow | null | undefined): MoveWindow => (view === 'movers' ? (chosen ?? DEFAULT_WINDOW) : VIEWS[view].window);

/**
 * The columns a view shows: its main ones, or every column with «Columns: All». The view's own move always stands: with
 * the hour or five minutes picked in «Movers», that column joins the main ones before the day's.
 */
export function columnsOf(view: ViewId, all: boolean, window: MoveWindow = VIEWS[view].window): readonly ColumnId[] {
  if (all) return COLUMN_IDS;
  const main = VIEWS[view].main;
  const own = changeColumn(window);
  if (main.includes(own)) return main;
  const at = main.findIndex((column) => column === 'change5m' || column === 'change1h' || column === 'change24h');
  return [...main.slice(0, Math.max(at, 2)), own, ...main.slice(Math.max(at, 2))];
}

/** The figure a phone's row shows beside the price: the sorted column's, or the view's own when the order is by name or price. */
export function phoneColumn(view: ViewId, sort: Sort, window: MoveWindow): ColumnId {
  const sorted = columnOfSort(sort.key, window);
  if (sorted !== 'market' && sorted !== 'price') return sorted;
  return view === 'movers' ? changeColumn(window) : VIEWS[view].figure;
}

/**
 * Whether a phone's row names its figure. The sort over the list names the figure the list is in order of, and the
 * move's own choice names the move: a row repeats neither. It names its figure only when the list stands by name or by
 * price and the figure is the view's own.
 */
export function phoneNamed(view: ViewId, sort: Sort, window: MoveWindow): boolean {
  const column = phoneColumn(view, sort, window);
  return !column.startsWith('change') && columnOfSort(sort.key, window) !== column;
}

/* ------------------------------------------------------------------ figures */

/** A market's funding a year, per cent: the running hour's rate where Phoenix states it, else the last settled one. */
export function fundingOf(market: Pick<MarketMetrics, 'fundingNowAnnualPercent' | 'fundingAnnualPercent'>): number | null {
  return market.fundingNowAnnualPercent?.value ?? market.fundingAnnualPercent?.value ?? null;
}

/** A move over a window, a fraction; null when not read. */
export function moveOf(market: Pick<MarketMetrics, 'move5m' | 'move1h' | 'move24h'>, window: MoveWindow): number | null {
  const figure = window === '5m' ? market.move5m : window === '1h' ? market.move1h : market.move24h;
  return figure?.value ?? null;
}

/**
 * What a market order of the book's size costs against the mid on the dearer side, a fraction, and whether the visible
 * book fills it; null without a book.
 */
export function depthCost(market: Pick<MarketMetrics, 'depth'>): { cost: number; complete: boolean; sizeUsd: number } | null {
  const depth = market.depth;
  if (!depth) return null;
  const sides = [depth.buy, depth.sell].filter((side) => side !== null);
  if (!sides.length) return null;
  const cost = Math.max(...sides.map((side) => side.slippage.value));
  return { cost, complete: sides.every((side) => side.complete), sizeUsd: depth.sizeUsd };
}

/** The figure a sort key ranks a market by; null when it was not read, and for a book that cannot fill the size. */
export function sortValue(market: MarketMetrics, key: SortKey, window: MoveWindow): number | null {
  switch (key) {
    case 'symbol':
      return null;
    case 'price':
      return market.price?.value ?? null;
    case 'change5m':
      return moveOf(market, '5m');
    case 'change1h':
      return moveOf(market, '1h');
    case 'change24h':
      return moveOf(market, '24h');
    case 'moveSize': {
      const move = moveOf(market, window);
      return move === null ? null : Math.abs(move);
    }
    case 'volume':
      return market.volume24hUsd?.value ?? null;
    case 'burst':
      return market.volumeRatio1h?.value ?? null;
    case 'volatility':
      return market.volatilityDay?.value ?? null;
    case 'oi':
      return market.openInterestUsd?.value ?? null;
    case 'funding':
      return fundingOf(market);
    case 'fundingSize': {
      const funding = fundingOf(market);
      return funding === null ? null : Math.abs(funding);
    }
    case 'depth': {
      const depth = depthCost(market);
      return depth === null || !depth.complete ? null : depth.cost;
    }
  }
}

/**
 * Where a market stands before its figure is compared: 0 — the figure was read; 1 — a book was read and cannot fill
 * the size (told on screen, no figure to rank); 2 — not read. The order of these never turns with the column's.
 */
function tierOf(market: MarketMetrics, key: SortKey, value: number | null): 0 | 1 | 2 {
  if (value !== null) return 0;
  return key === 'depth' && depthCost(market) !== null ? 1 : 2;
}

/**
 * What ranks the markets a figure was not read for, among themselves — a figure read for every market: the day's move,
 * either way, under a shorter move and under volatility; the day's volume under everything else.
 */
function standIn(market: MarketMetrics, key: SortKey, window: MoveWindow): number | null {
  const moves = key === 'change5m' || key === 'change1h' || key === 'volatility' || (key === 'moveSize' && window !== '24h');
  if (!moves) return null;
  const day = moveOf(market, '24h');
  return day === null ? null : Math.abs(day);
}

/**
 * The order after a tap on a column's head: a new column ranks from the top by the figure with its sign (a name and a
 * book's cost from the low end), the same one turns round, then back to the view's own. A view's own order by size —
 * the biggest move or funding either way — is never what a tap gives: it reads differently on the head (`sortMark`).
 */
export function nextSort(sort: Sort, key: SortKey, viewSort: Sort): Sort {
  const first = key === 'symbol' || key === 'depth' ? 'asc' : 'desc';
  if (sort.key !== key) return { key, dir: first };
  return sort.dir === first ? { key, dir: first === 'asc' ? 'desc' : 'asc' } : viewSort;
}

const busier = (a: MarketMetrics, b: MarketMetrics) => (b.volume24hUsd?.value ?? -1) - (a.volume24hUsd?.value ?? -1) || a.symbol.localeCompare(b.symbol, 'en');

/**
 * The markets sorted. Figures not read always stand last, whichever way the column sorts; among themselves they go by
 * what was read for every market (`standIn`), then the busier first. Ties go to the busier market.
 */
export function sortRows(markets: readonly MarketMetrics[], sort: Sort, window: MoveWindow): MarketMetrics[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  if (sort.key === 'symbol') return [...markets].sort((a, b) => sign * a.symbol.localeCompare(b.symbol, 'en'));
  return [...markets].sort((a, b) => {
    const x = sortValue(a, sort.key, window);
    const y = sortValue(b, sort.key, window);
    const tier = tierOf(a, sort.key, x) - tierOf(b, sort.key, y);
    if (tier !== 0) return tier;
    if (x === null || y === null) {
      const p = standIn(a, sort.key, window);
      const q = standIn(b, sort.key, window);
      if (p === q) return busier(a, b);
      if (p === null || q === null) return p === null ? 1 : -1;
      return q - p;
    }
    if (x === y) return busier(a, b);
    return sign * (x < y ? -1 : 1);
  });
}

/** Whether a market answers a search: its symbol or its name, case-blind. */
export function matches(market: Pick<MarketMetrics, 'symbol' | 'name'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return market.symbol.toLowerCase().includes(q) || (market.name ?? '').toLowerCase().includes(q);
}

/** A view's rows: the markets it keeps that answer the search, in the order on screen. */
export function rowsOf(markets: readonly MarketMetrics[], view: ViewId, sort: Sort, starred: ReadonlySet<string>, query = '', window: MoveWindow = VIEWS[view].window): MarketMetrics[] {
  const preset = VIEWS[view];
  return sortRows(
    markets.filter((market) => preset.keep(market, starred) && matches(market, query)),
    sort,
    window,
  );
}

/** The levels a row opens to: supports under the price and resistances over it, the nearest first. */
export function levelsShown(market: Pick<MarketMetrics, 'levels' | 'price'>): { support: Level[]; resistance: Level[] } {
  const price = market.price?.value ?? null;
  const distance = (level: Level) => (price === null ? 0 : Math.abs(level.price.value - price));
  const nearest = (a: Level, b: Level) => distance(a) - distance(b);
  return {
    support: market.levels.filter((level) => level.role === 'support').sort(nearest),
    resistance: market.levels.filter((level) => level.role === 'resistance').sort(nearest),
  };
}

/**
 * The session a row's disclosure tells: a crypto market trades around the clock and tells none; a stock, a currency or a
 * commodity says whether its underlying market is open now, when that changes next and, for a company, its next report.
 * `paused` — Phoenix itself does not trade the market now.
 */
export function sessionShown(market: Pick<MarketMetrics, 'assetClass' | 'session'>): { open: boolean | null; nextAt: number | null; earningsAt: number | null; paused: boolean } | null {
  const paused = market.session.state !== 'trading';
  if (market.assetClass === 'crypto') return paused ? { open: null, nextAt: null, earningsAt: null, paused } : null;
  return { open: market.session.underlyingOpen, nextAt: market.session.nextTransitionAt, earningsAt: market.session.nextEarningsAt, paused };
}

/* ------------------------------------------------------------------ the table's state */

/** What the screen read: the brief's answer as the route sends it, and the state of the read. */
export type BriefAnswer = Readonly<{
  markets: readonly MarketMetrics[];
  verdict: Readonly<{ code: 'STAND_ASIDE' | 'NOT_ENOUGH_READ' }> | null;
  coverage: Readonly<{ enough: boolean }>;
  retryAfterSeconds?: number | null;
  computedAt?: number;
}>;

/** `receivedAt` — this browser's clock when the answer on screen came, ms. */
export type ReadState = Readonly<{ status: 'idle' | 'reading' | 'ready' | 'failed'; brief: BriefAnswer | null; receivedAt?: number | null }>;

/**
 * The table's state: `loading` — nothing read yet (the table's height holds bones); `failed` — nothing came and the
 * read failed (one line and «Try again»); `partial` — the engine read too little of the market this round: every row
 * stands with what was read, under a quiet «not everything was read» and a retry, never as a quiet market; `live` — a
 * full read. A read that fails after one that came keeps the one that came on screen (`staleSince` says since when).
 */
export type TableState = Readonly<{ kind: 'loading' } | { kind: 'failed' } | { kind: 'partial'; retryAfterSeconds: number | null } | { kind: 'live' }>;

export function tableStateOf(read: ReadState): TableState {
  const brief = read.brief;
  if (!brief) return read.status === 'failed' ? { kind: 'failed' } : { kind: 'loading' };
  if (brief.verdict?.code === 'NOT_ENOUGH_READ' || !brief.coverage.enough) {
    const seconds = brief.retryAfterSeconds;
    return { kind: 'partial', retryAfterSeconds: typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null };
  }
  return { kind: 'live' };
}

/**
 * The rows on screen are an earlier read's — the newest read failed: the time that read was counted at, ms (the
 * engine's own, else this browser's when it came); null while the rows are the newest read's, or there are none.
 */
export function staleSince(read: ReadState): number | null {
  if (read.status !== 'failed' || !read.brief) return null;
  const at = read.brief.computedAt;
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : (read.receivedAt ?? null);
}

/**
 * Until when a short round rests, by this browser's clock, ms: asking sooner brings the same answer, so «Try again»
 * waits it out. Null — nothing to wait for.
 */
export function restUntil(read: ReadState): number | null {
  const state = tableStateOf(read);
  if (state.kind !== 'partial' || state.retryAfterSeconds === null || typeof read.receivedAt !== 'number') return null;
  return read.receivedAt + state.retryAfterSeconds * 1000;
}

/** The whole seconds of a rest still ahead; 0 — over, or none. */
export const restLeft = (until: number | null, now: number): number => (until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000)));

/** A brief as it came over the wire: one with a list of markets, else null. */
export function briefOf(body: unknown): BriefAnswer | null {
  if (!body || typeof body !== 'object') return null;
  const value = body as Partial<BriefAnswer>;
  if (!Array.isArray(value.markets) || !value.coverage || typeof value.coverage !== 'object') return null;
  return value as BriefAnswer;
}

/* ------------------------------------------------------------------ kept on the device */

/** Where this browser keeps the view on screen, each view's own sort and the move «Movers» reads. */
export const PREFS_KEY = 'ryntra.terminal.futures.screener.v1';

export type Prefs = Readonly<{ view: ViewId; sorts: Readonly<Partial<Record<ViewId, Sort>>>; window: MoveWindow }>;
export const DEFAULT_PREFS: Prefs = { view: DEFAULT_VIEW, sorts: {}, window: DEFAULT_WINDOW };

const isSort = (value: unknown): value is Sort => {
  if (!value || typeof value !== 'object') return false;
  const sort = value as Record<string, unknown>;
  return (SORT_KEYS as readonly unknown[]).includes(sort.key) && (sort.dir === 'asc' || sort.dir === 'desc');
};

/** The kept choice as it is read back; anything that does not read is the default. */
export function parsePrefs(raw: string | null | undefined): Prefs {
  if (!raw) return DEFAULT_PREFS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_PREFS;
  }
  if (!value || typeof value !== 'object') return DEFAULT_PREFS;
  const kept = value as Record<string, unknown>;
  const sorts: Partial<Record<ViewId, Sort>> = {};
  if (kept.sorts && typeof kept.sorts === 'object') {
    for (const [view, sort] of Object.entries(kept.sorts as Record<string, unknown>)) if (isViewId(view) && isSort(sort)) sorts[view] = { key: sort.key, dir: sort.dir };
  }
  return { view: isViewId(kept.view) ? kept.view : DEFAULT_VIEW, sorts, window: isMoveWindow(kept.window) ? kept.window : DEFAULT_WINDOW };
}

/** A view's sort: the person's own for it, else the view's preset. */
export const sortFor = (prefs: Prefs, view: ViewId): Sort => prefs.sorts[view] ?? VIEWS[view].sort;
