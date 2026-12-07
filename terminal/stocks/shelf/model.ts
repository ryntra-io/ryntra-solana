/**
 * The Stocks shelf (`/stocks`) as data: every tokenized stock the stocks engine lists on Solana, from every
 * issuer it knows (xStocks · Backed Finance, Backpack Securities, Ondo Global Markets, PreStocks), with the state of its
 * exchange now, and the filters a person narrows it by — the issuer, the exchange open or closed, the companies before
 * their IPO, and a search. Pure: the screen draws it, the tests read it.
 *
 * Everything comes from the engine's one read of the universe (`GET /api/stocks/universe?shape=slim`, the server's warm
 * copy of `lib/stocks/universe.server.ts`): the price, the day's move, volume and depth are the venue's figures, the
 * exchange's state is the issuer's or the feed's own period. Nothing is guessed: a session whose next change has already
 * passed is no longer known (`liveSessionOf`), and the row says «—» rather than a state that may be wrong.
 */

import { STOCK_ISSUER_IDS, type StockIssuerId } from '../../../lib/stocks/representations.ts';
import { liveSessionOf, type SessionPeriod } from '../../../lib/stocks/session.ts';

/** Where the shelf reads: the engine's universe, in the shape a list draws. */
export const STOCKS_READ = '/api/stocks/universe?shape=slim';

/** How often the open shelf reads the universe again, ms — the server keeps its copy about as long. */
export const STOCKS_AGAIN_MS = 60_000;

/** Where the browser keeps the last rows it read, so the shelf's first frame is rows, not a skeleton (Seeker pass 02.12). */
export const STOCKS_KEPT_KEY = 'ryntra.stocks.shelf.v1';
/** How long kept rows may stand as the first frame while the fresh read comes: older ones wait for the read. */
export const STOCKS_KEPT_MS = 60 * 60_000;

/**
 * The rows kept from the last read, as the shelf draws them now — their exchange states judged again at `nowMs` — or
 * null: nothing kept, kept too long ago, or not the shape. They stand only until the fresh read answers.
 */
export function keptStocks(raw: unknown, nowMs: number): ShelfStock[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const at = (raw as { at?: unknown }).at;
  if (typeof at !== 'number' || !Number.isFinite(at) || at > nowMs || nowMs - at > STOCKS_KEPT_MS) return null;
  const stocks = stocksOf(raw, nowMs);
  return stocks && stocks.length > 0 ? stocks : null;
}

/** A row of the engine's slim universe, as much of it as the shelf reads; anything else in it is ignored. */
export type UniverseRow = Readonly<{
  mint: string;
  symbol: string;
  name: string;
  issuer: string;
  kind: string;
  tradable: boolean;
  icon: string | null;
  halted: boolean;
  price: number | null;
  change24h: number | null;
  period: string;
  volume: number | null;
  liquidity: number | null;
  sessionNextChangeAt: string | null;
}>;

/** The exchange of a row now: open, closed, not known — or none at all, for a company before its IPO. */
export type Exchange = 'open' | 'closed' | 'unknown' | 'preipo';

export type ShelfStock = Readonly<{
  mint: string;
  symbol: string;
  name: string;
  issuer: StockIssuerId;
  preIpo: boolean;
  price: number | null;
  change24h: number | null;
  volume: number | null;
  liquidity: number | null;
  icon: string | null;
  /** The issuer stopped trading in it: the row stays, marked, so a holder still finds it. */
  halted: boolean;
  exchange: Exchange;
}>;

const PERIODS: readonly SessionPeriod[] = ['market', 'extended', 'overnight', 'closed', 'unknown'];
const isIssuer = (value: string): value is StockIssuerId => (STOCK_ISSUER_IDS as readonly string[]).includes(value);
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * The exchange's state from the period the engine read and when it said it next changes. Only the regular session is
 * «open»: extended hours, the night and the weekend are «closed» — the regular session is not on (the pool page's own
 * rule, `lib/stocks/pool-facts.ts`). A period whose change has already passed is no longer known.
 */
export function exchangeOf(period: string, nextChangeAt: string | null, nowMs: number): Exclude<Exchange, 'preipo'> {
  const known: SessionPeriod = (PERIODS as readonly string[]).includes(period) ? (period as SessionPeriod) : 'unknown';
  const live = liveSessionOf({ period: known, exchangeOpen: known === 'market' ? true : known === 'unknown' ? null : false, nextChangeAt, exchange: null, source: 'issuer' }, nowMs);
  if (live.period === 'market') return 'open';
  if (live.period === 'extended' || live.period === 'overnight' || live.period === 'closed') return 'closed';
  return 'unknown';
}

/**
 * A row of the universe as the shelf shows it; null for one it does not: an issuer the engine does not name, or a token
 * whose issuer no longer offers it (redeemed, expired) — a halted one stays, marked.
 */
export function stockOf(row: UniverseRow, nowMs: number): ShelfStock | null {
  if (!row || typeof row.mint !== 'string' || !row.mint || typeof row.issuer !== 'string' || !isIssuer(row.issuer)) return null;
  const halted = row.halted === true;
  if (row.tradable === false && !halted) return null;
  const preIpo = row.kind === 'pre-ipo';
  return {
    mint: row.mint,
    symbol: typeof row.symbol === 'string' && row.symbol ? row.symbol : row.mint.slice(0, 4),
    name: typeof row.name === 'string' && row.name ? row.name : row.symbol,
    issuer: row.issuer,
    preIpo,
    price: finite(row.price),
    change24h: finite(row.change24h),
    volume: finite(row.volume),
    liquidity: finite(row.liquidity),
    icon: typeof row.icon === 'string' && row.icon.length > 0 && row.icon.length <= 2048 ? row.icon : null,
    halted,
    exchange: preIpo ? 'preipo' : exchangeOf(typeof row.period === 'string' ? row.period : 'unknown', row.sessionNextChangeAt ?? null, nowMs),
  };
}

/** The universe's answer as the shelf's rows; anything that is not a list of rows is no answer. */
export function stocksOf(body: unknown, nowMs: number): ShelfStock[] | null {
  const rows = body && typeof body === 'object' ? (body as { rows?: unknown }).rows : null;
  if (!Array.isArray(rows)) return null;
  const seen = new Set<string>();
  const out: ShelfStock[] = [];
  for (const row of rows as UniverseRow[]) {
    const stock = stockOf(row, nowMs);
    if (!stock || seen.has(stock.mint)) continue;
    seen.add(stock.mint);
    out.push(stock);
  }
  return out;
}

/* ------------------------------------------------------------------ filters */

export type IssuerTab = 'all' | StockIssuerId;
export const ISSUER_TABS: readonly IssuerTab[] = ['all', ...STOCK_ISSUER_IDS];

/** The exchange filter: every stock, the listed ones whose exchange is open or closed now, the companies before their IPO. */
export type StateFilter = 'all' | 'open' | 'closed' | 'preipo';
export const STATE_FILTERS: readonly StateFilter[] = ['all', 'open', 'closed', 'preipo'];

export type SortKey = 'volume' | 'price' | 'change' | 'liquidity';
export type Sort = Readonly<{ key: SortKey; down: boolean }>;
export const DEFAULT_SORT: Sort = { key: 'volume', down: true };

export type ShelfView = Readonly<{ issuer: IssuerTab; state: StateFilter; query: string; sort: Sort }>;
export const DEFAULT_VIEW: ShelfView = { issuer: 'all', state: 'all', query: '', sort: DEFAULT_SORT };

export function inIssuer(stock: ShelfStock, issuer: IssuerTab): boolean {
  return issuer === 'all' || stock.issuer === issuer;
}

export function inState(stock: ShelfStock, state: StateFilter): boolean {
  if (state === 'all') return true;
  if (state === 'preipo') return stock.preIpo;
  return stock.exchange === state;
}

const fold = (text: string): string => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * How well a stock answers the words typed: 0 — not at all; 3 — its ticker exactly; 2 — its ticker or a word of its
 * company begins with them; 1 — they stand anywhere in its ticker, company or the mint's address.
 */
export function matchOf(stock: ShelfStock, query: string): number {
  const q = fold(query);
  if (!q) return 1;
  const symbol = fold(stock.symbol);
  const name = fold(stock.name);
  if (symbol === q) return 3;
  if (symbol.startsWith(q) || name.startsWith(q) || name.split(/[\s.,·()-]+/).some((word) => word.startsWith(q))) return 2;
  if (symbol.includes(q) || name.includes(q) || stock.mint === query.trim()) return 1;
  return 0;
}

const valueOf = (stock: ShelfStock, key: SortKey): number | null => (key === 'volume' ? stock.volume : key === 'price' ? stock.price : key === 'change' ? stock.change24h : stock.liquidity);

/** Two stocks in the order of a sort: a figure the engine did not give stands last whichever way; a tie by the day's volume, then the ticker. */
export function compare(a: ShelfStock, b: ShelfStock, sort: Sort): number {
  const x = valueOf(a, sort.key);
  const y = valueOf(b, sort.key);
  if (x === null || y === null) {
    if (x !== y) return x === null ? 1 : -1;
  } else if (x !== y) return sort.down ? y - x : x - y;
  const vx = a.volume ?? -1;
  const vy = b.volume ?? -1;
  if (vx !== vy) return vy - vx;
  return a.symbol.localeCompare(b.symbol);
}

/** The rows a view shows, in its order: a search ranks the closest first, the sort orders each rank. */
export function shelfRows(stocks: readonly ShelfStock[], view: ShelfView): ShelfStock[] {
  const searching = fold(view.query).length > 0;
  const ranked = stocks
    .filter((stock) => inIssuer(stock, view.issuer) && inState(stock, view.state))
    .map((stock) => ({ stock, rank: searching ? matchOf(stock, view.query) : 1 }))
    .filter((entry) => entry.rank > 0);
  ranked.sort((a, b) => b.rank - a.rank || compare(a.stock, b.stock, view.sort));
  return ranked.map((entry) => entry.stock);
}

/** The issuers' tabs with their counts under the exchange filter: «All» always; an issuer with nothing — only while chosen. */
export function issuerTabs(stocks: readonly ShelfStock[], state: StateFilter, chosen: IssuerTab): Readonly<{ id: IssuerTab; count: number }>[] {
  const counted = stocks.filter((stock) => inState(stock, state));
  return ISSUER_TABS.flatMap((id) => {
    const count = counted.filter((stock) => inIssuer(stock, id)).length;
    const any = stocks.some((stock) => inIssuer(stock, id));
    return id === 'all' || any || id === chosen ? [{ id, count }] : [];
  });
}

/** The next sort when a column's head is pressed: the same column turns, another starts from its largest. */
export function sortBy(sort: Sort, key: SortKey): Sort {
  return sort.key === key ? { key, down: !sort.down } : { key, down: true };
}

/** What the shelf says when it has no rows to show: nothing read yet, the read failed, the engine has none, or the person's filters leave none. */
export type Nothing = 'reading' | 'failed' | 'none' | 'noMatch' | null;

export function nothingOf(status: 'reading' | 'ready' | 'failed', stocks: readonly ShelfStock[] | null, rows: readonly ShelfStock[]): Nothing {
  if (rows.length > 0) return null;
  if (!stocks) return status === 'failed' ? 'failed' : 'reading';
  return stocks.length === 0 ? 'none' : 'noMatch';
}

/** How many rows a desk and a phone show at first, and how many more each press adds. */
export const ROWS_FIRST = 60;
export const ROWS_PHONE = 30;
export const ROWS_MORE = 60;
