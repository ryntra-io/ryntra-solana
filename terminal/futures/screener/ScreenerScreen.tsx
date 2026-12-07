'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { create } from 'zustand';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { Level, MarketMetrics } from '@/lib/futures-brief/types';
import { TABLE_GAP, TABLE_PAD, fitColumns, tableTemplate } from '@/terminal/market/depth-view';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { SHELL } from '@/terminal/shell/words';
import { CoinLogo, Columns, Icon, Info, Page, PageHead, Quiet, Search, Segment, SourceCredit, Tabs, cx, priceText, usdText, useColumnSet } from '@/terminal/ui';
import { readBrief, useBrief } from '../brief/useBrief';
import { FuturesViews } from '../FuturesViews';
import { futuresHref, marketLogo } from '../market';
import { useWallet } from '@/city/lib/trade/wallet';
import { currentDaySymbols, useDayList } from '../today/day-list';
import { useDayWatch } from '../today/watch-sync';
import { TODAY } from '../today/words';
import { columnCell, depthCell, fundingCell, openInterestCell, openInterestChangeCell, priceCell, signedPercent, spanOf, usualSpan, volatilityCell, volumeCell, burstCell, changeCell, type CellText } from './cells';
import { startStarred, toggleStar, useStarred } from './starred';
import {
  DEFAULT_PREFS,
  MOVE_WINDOWS,
  PREFS_KEY,
  VIEWS,
  VIEW_IDS,
  columnOfSort,
  columnsOf,
  levelsShown,
  nextSort,
  parsePrefs,
  phoneColumn,
  phoneNamed,
  restLeft,
  restUntil,
  rowsOf,
  sessionShown,
  sortFor,
  sortMark,
  sortOfColumn,
  staleSince,
  tableStateOf,
  windowOf,
  type ColumnId,
  type MoveWindow,
  type Prefs,
  type Sort,
  type ViewId,
} from './view';
import { SCREENER } from './words';
import d from '@/terminal/market/depth.module.css';
import x from './screener.module.css';

/** Rows shown first, and how many more each «Show more» adds. */
const ROWS_FIRST = 30;
const ROWS_MORE = 30;
/** Bones while nothing is read: the table's own height. */
const BONES = 10;

/* ------------------------------------------------------------------ the view and sort kept on the device */

const usePrefs = create<{ prefs: Prefs; read: boolean }>(() => ({ prefs: DEFAULT_PREFS, read: false }));

function startPrefs(): void {
  if (usePrefs.getState().read) return;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(PREFS_KEY);
  } catch {
    /* Storage blocked: the default view. */
  }
  usePrefs.setState({ prefs: parsePrefs(raw), read: true });
}

function keepPrefs(prefs: Prefs): void {
  usePrefs.setState({ prefs, read: true });
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* Storage blocked: the choice holds for this visit. */
  }
}

/** The whole seconds of a short round's rest still ahead, counted down on screen; 0 — «Try again» may be pressed. */
function useRestLeft(until: number | null): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= until) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [until]);
  return now === 0 ? 0 : restLeft(until, now);
}

/** The arrow a sorted column carries: down, up, or both ways for a view's own order by size. */
const ARROW = { desc: '↓', asc: '↑', size: '↕' } as const;

/** A cell's figure in its tone; «—» where the engine read none. */
const Fig = ({ cell }: { cell: CellText }) => <span data-tone={cell.tone}>{cell.text}</span>;

/* ------------------------------------------------------------------ the screen */

/**
 * The futures screener: every Phoenix perpetual in one table — ready-made views (movers, volume burst, volatility,
 * funding, stocks and commodities, starred), each a sort, a filter and a set of columns switched in place. Every view
 * that ranks by a figure keeps every market: one the figure was not read for stands under those that have it, a dash in
 * its cell. A row opens trading for its market; its star keeps it in «Starred»; its quiet chevron opens its details.
 * Every figure is the brief engine's, read once a round for everyone.
 */
export function ScreenerScreen() {
  const w = useWords(SCREENER);
  const frame = useWords(SHELL);
  const lang = useLang();
  const narrow = useNarrow();
  const read = useBrief({ auto: true });
  const state = tableStateOf(read);
  const prefs = usePrefs((st) => st.prefs);
  const starredList = useStarred((st) => st.symbols);
  const starred = useMemo(() => new Set(starredList), [starredList]);
  const [columnSet, setColumnSet] = useColumnSet('futures-screener');
  const all = columnSet === 'all' && !narrow;
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(ROWS_FIRST);
  const [credit, setCredit] = useState(false);

  useEffect(() => {
    startPrefs();
    return startStarred();
  }, []);

  const view = prefs.view;
  const window = windowOf(view, prefs.window);
  const sort = sortFor(prefs, view);
  useEffect(() => setLimit(ROWS_FIRST), [view, query, sort.key, sort.dir, window]);

  const markets = useMemo(() => read.brief?.markets ?? [], [read.brief]);
  const rows = useMemo(() => rowsOf(markets, view, sort, starred, query, window), [markets, view, sort, starred, query, window]);
  const visible = rows.slice(0, limit);

  const choose = (next: ViewId) => keepPrefs({ ...prefs, view: next });
  const sortBy = (next: Sort) => keepPrefs({ ...prefs, sorts: { ...prefs.sorts, [view]: next } });
  /* Another move for «Movers»: the view ranks by it again, whatever column was sorted before. */
  const moveOver = (next: MoveWindow) => {
    const sorts = Object.fromEntries(Object.entries(prefs.sorts).filter(([id]) => id !== 'movers')) as Prefs['sorts'];
    keepPrefs({ ...prefs, window: next, sorts });
  };

  const tabs = VIEW_IDS.map((id) => ({
    id,
    label: w[id],
    icon: id === 'starred' ? <Icon name="star" size="s" /> : undefined,
    count: id === 'starred' && starredList.length && !narrow ? digits(String(starredList.length), lang) : undefined,
  }));

  const loading = state.kind === 'loading';
  const down = state.kind === 'failed';
  const partial = state.kind === 'partial';
  const searching = query.trim().length > 0;
  const staleAt = staleSince(read);
  const left = useRestLeft(restUntil(read));
  /* What was read is on screen whole; what is short of a full, fresh read is one quiet line over it, with the retry. */
  const note =
    staleAt !== null || partial ? (
      <span className={x.note} role="status" data-read-note={staleAt !== null ? 'stale' : 'partial'}>
        <span>{staleAt !== null ? w.stale(dateText(staleAt, { hour: '2-digit', minute: '2-digit' }, lang)) : w.partial}</span>
        <Quiet size="s" className={x.again} disabled={left > 0} onClick={() => void readBrief()}>
          {left > 0 ? w.againIn(digits(String(left), lang)) : w.again}
        </Quiet>
      </span>
    ) : null;
  /* What stands in place of rows when a view has none: never an empty table. */
  const none = loading || down || rows.length ? null : searching ? w.noMatch : view === 'starred' && !starredList.length ? w.noStarred : w.none;

  return (
    <Page kind="desk" grid className={d.page} data-screener="" data-state={state.kind}>
      <PageHead title={w.title} tabs={<FuturesViews bare />} mark={narrow ? null : note} />
      <section className={d.market} aria-label={w.table}>
        <div className={x.bar}>
          <Tabs bare label={w.views} value={view} onChange={choose} items={tabs} className={x.views} />
          {narrow ? <PhoneSort view={view} window={window} sort={sort} onSort={sortBy} /> : null}
        </div>
        <div className={x.tools}>
          {view === 'movers' ? <Segment className={cx(d.winSeg, x.seg)} label={w.window} value={window} onChange={moveOver} items={MOVE_WINDOWS.map((id) => ({ id, label: w[id === '5m' ? 'change5m' : id === '1h' ? 'change1h' : 'change24h'] }))} /> : null}
          <span className={x.grow} />
          <span className={x.find}>
            <Search value={query} onChange={setQuery} placeholder={w.search} />
          </span>
          {narrow ? null : <Columns value={columnSet} onChange={setColumnSet} label={frame.columns} main={frame.colsMain} all={frame.colsAll} />}
        </div>
        {narrow && note ? <div className={x.noteRow}>{note}</div> : null}

        <div className={d.tableBox}>
          {loading ? <Bones /> : null}
          {!loading && !down && rows.length ? (
            narrow ? (
              <PhoneRows rows={visible} column={phoneColumn(view, sort, window)} named={phoneNamed(view, sort, window)} />
            ) : (
              <DeskTable rows={visible} view={view} window={window} all={all} sort={sort} onSort={sortBy} onCredit={setCredit} />
            )
          ) : null}
          {down ? (
            <div className={d.none} role="status" data-down="">
              <span>{w.failed}</span>
              <Quiet size="s" onClick={() => void readBrief()}>
                {w.again}
              </Quiet>
            </div>
          ) : null}
          {none ? (
            <div className={d.none} role="status">
              <span>{none}</span>
              {searching ? (
                <Quiet size="s" onClick={() => setQuery('')}>
                  {w.clear}
                </Quiet>
              ) : null}
            </div>
          ) : null}
        </div>
        {narrow ? null : <SourceCredit row shown={credit && !loading && !down && rows.length > 0} className={x.credit} />}
        {rows.length > limit ? (
          <Quiet className={d.more} onClick={() => setLimit((was) => was + ROWS_MORE)}>
            {w.showMore}
          </Quiet>
        ) : null}
      </section>
    </Page>
  );
}

/** The table's height while nothing is read: its head and rows of bones. */
function Bones() {
  return (
    <div className={x.bones} aria-busy="true">
      <div className={x.boneHead} />
      {Array.from({ length: BONES }, (_, index) => (
        <div key={index} className={x.bone}>
          <span className={d.shimmer} />
          <span className={d.shimmer} />
          <span className={d.shimmer} />
          <span className={d.shimmer} />
          <span className={d.shimmer} />
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ the desk's table */

type Column = Readonly<{
  id: ColumnId | 'n' | 'fold' | 'star';
  sort: ColumnId | null;
  head: string;
  info?: ReactNode;
  min: number;
  grow: number;
  rank: number;
  end?: boolean;
  mid?: boolean;
  cell: (market: MarketMetrics, index: number) => ReactNode;
}>;

/** The table's own width, followed as the window or the panels change. */
function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const take = () => setWidth(el.clientWidth);
    take();
    const seen = new ResizeObserver(take);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [ref, width];
}

/** The width every column of a table needs at its least: what «Columns: All» keeps, sliding inside its panel when the panel is narrower. */
const leastWidth = (columns: readonly Column[]): number => TABLE_PAD + columns.reduce((sum, column) => sum + column.min, 0) + TABLE_GAP * Math.max(0, columns.length - 1);

type DeskProps = {
  rows: readonly MarketMetrics[];
  view: ViewId;
  window: MoveWindow;
  all: boolean;
  sort: Sort;
  onSort: (sort: Sort) => void;
  /** Whether the other exchanges' figures are on screen now — the source's credit stands under the table only then. */
  onCredit: (shown: boolean) => void;
};

function DeskTable({ rows, view, window, all, sort, onSort, onCredit }: DeskProps) {
  const w = useWords(SCREENER);
  const lang = useLang();
  const router = useRouter();
  const [box, width] = useWidth<HTMLDivElement>();
  const [open, setOpen] = useState<string | null>(null);
  const preset = VIEWS[view];
  const sizeUsd = rows.find((market) => market.depth)?.depth?.sizeUsd ?? null;
  const size = sizeUsd === null ? '' : usdText(sizeUsd, lang);
  const span = (ms: number | null) => {
    const of = spanOf(ms);
    return of ? (of.unit === 'min' ? w.minutes : w.hours)(digits(String(of.count), lang)) : null;
  };
  const usual = span(usualSpan(rows));
  const venues = rows.some((market) => market.fundingVsVenues);

  const sortedColumn = columnOfSort(sort.key, window);
  /* The column the table is in order of always stands — also one sorted while every column was on show. */
  const main = columnsOf(view, all, window);
  const shown = main.includes(sortedColumn) ? main : [...main, sortedColumn];
  const mark = sortMark(sort);
  /* When the table is too narrow for a view's columns the last of them go first; the sorted one never does. */
  const rankOf = (id: ColumnId) => (id === sortedColumn ? 0.9 : 1 + shown.indexOf(id));
  const change = (id: 'change5m' | 'change1h' | 'change24h', over: MoveWindow): Column => ({
    id,
    sort: id,
    head: w[id],
    min: 70,
    grow: 0.7,
    rank: rankOf(id),
    end: true,
    cell: (market) => <Fig cell={changeCell(market, over, lang)} />,
  });
  const every: Record<ColumnId, Column> = {
    market: {
      id: 'market',
      sort: 'market',
      head: w.market,
      min: 176,
      grow: 1.6,
      rank: 0,
      cell: (market) => (
        <Link className={d.rowLink} href={futuresHref(market.symbol)} aria-label={w.trade(market.symbol)} onClick={(event) => event.stopPropagation()}>
          <MarketWords market={market} />
        </Link>
      ),
    },
    price: { id: 'price', sort: 'price', head: w.price, min: 96, grow: 0.9, rank: rankOf('price'), end: true, cell: (market) => <b className={d.price}>{priceCell(market, lang).text}</b> },
    change5m: change('change5m', '5m'),
    change1h: change('change1h', '1h'),
    change24h: change('change24h', '24h'),
    volume: { id: 'volume', sort: 'volume', head: w.volume, min: 92, grow: 0.8, rank: rankOf('volume'), end: true, cell: (market) => volumeCell(market, lang).text },
    burst: { id: 'burst', sort: 'burst', head: w.burstHead, info: w.burstInfo, min: 84, grow: 0.7, rank: rankOf('burst'), end: true, cell: (market) => burstCell(market, lang).text },
    volatility: { id: 'volatility', sort: 'volatility', head: w.volatilityHead, info: w.volatilityInfo, min: 132, grow: 0.7, rank: rankOf('volatility'), end: true, cell: (market) => volatilityCell(market, lang).text },
    oi: {
      id: 'oi',
      sort: 'oi',
      head: w.oi,
      info: usual ? w.oiInfoChange(usual) : w.oiInfo,
      min: 156,
      grow: 0.8,
      rank: rankOf('oi'),
      end: true,
      cell: (market) => {
        const moved = openInterestChangeCell(market, lang);
        const over = moved ? span(market.openInterestSpanMs) : null;
        return (
          <span className={x.two}>
            <span>{openInterestCell(market, lang).text}</span>
            {moved ? (
              <span className={x.sub} data-tone={moved.tone} title={over ? w.oiOver(over) : undefined}>
                {moved.text}
              </span>
            ) : null}
          </span>
        );
      },
    },
    funding: {
      id: 'funding',
      sort: 'funding',
      head: w.fundingHead,
      info: venues ? w.fundingInfoVenues : w.fundingInfo,
      min: 156,
      grow: 0.8,
      rank: rankOf('funding'),
      end: true,
      cell: (market) => {
        const ours = fundingCell(market, lang);
        const others = market.fundingVsVenues;
        return (
          <span className={x.two}>
            <span>{ours.text}</span>
            {others ? <span className={x.sub}>{w.others(signedPercent(others.medianAnnualPercent.value, lang))}</span> : null}
          </span>
        );
      },
    },
    depth: {
      id: 'depth',
      sort: 'depth',
      head: w.depthHead(size),
      info: w.depthInfo(size),
      min: 148,
      grow: 0.7,
      rank: rankOf('depth'),
      end: true,
      cell: (market) => {
        const depth = depthCell(market, lang);
        return depth.short ? <span className={x.short}>{w.bookShort}</span> : depth.text;
      },
    },
  };
  const table: Column[] = [
    { id: 'n', sort: null, head: w.n, min: 24, grow: 0, rank: 0.1, cell: (_market, index) => <span className={d.num}>{digits(String(index + 1), lang)}</span> },
    ...shown.map((id) => every[id]),
    {
      id: 'fold',
      sort: null,
      head: '',
      min: 28,
      grow: 0,
      rank: 0.5,
      mid: true,
      cell: (market) => (
        <button
          type="button"
          className={x.foldBtn}
          data-unfold-row=""
          aria-expanded={open === market.symbol}
          aria-label={w.open(market.symbol)}
          onClick={(event) => {
            event.stopPropagation();
            setOpen((was) => (was === market.symbol ? null : market.symbol));
          }}
        >
          <Icon name="chevron" size="s" />
        </button>
      ),
    },
    { id: 'star', sort: null, head: '', min: 28, grow: 0, rank: 0.6, mid: true, cell: (market) => <Star symbol={market.symbol} /> },
  ];
  /* «Main» fits the panel, the least needed columns leaving first; «All» keeps every column and slides inside the panel. */
  const columns = all ? table : width ? fitColumns(table, width) : table.filter((column) => column.rank <= 4);
  const template = tableTemplate(columns);

  const opened = open === null ? null : (rows.find((market) => market.symbol === open) ?? null);
  const venuesOn = (venues && columns.some((column) => column.id === 'funding')) || Boolean(opened?.fundingVsVenues);
  useEffect(() => {
    onCredit(venuesOn);
    return () => onCredit(false);
  }, [venuesOn, onCredit]);

  return (
    <div className={cx(d.scroll, all && x.slide)} ref={box}>
      <div role="table" aria-label={w.table} className={d.tbl} style={{ gridTemplateColumns: template, minWidth: all ? leastWidth(columns) : undefined }}>
        <div role="row" className={d.th}>
          {columns.map((column) => {
            const sorted = column.sort !== null && column.sort === sortedColumn;
            return (
              <span key={column.id} role="columnheader" className={d.cell} data-end={column.end ? '' : undefined} data-mid={column.mid ? '' : undefined} aria-sort={sorted ? (mark === 'size' ? 'other' : mark === 'asc' ? 'ascending' : 'descending') : undefined}>
                {column.sort ? (
                  <span className={x.head}>
                    {column.info ? (
                      <Info label={w.about(column.head)}>
                        <span className={x.tip}>{column.info}</span>
                      </Info>
                    ) : null}
                    <button
                      type="button"
                      className={cx(d.sort, x.sort)}
                      aria-label={w.sortBy(column.head)}
                      aria-pressed={sorted}
                      title={sorted && mark === 'size' ? w.bySize : undefined}
                      data-dir={sorted ? mark : undefined}
                      onClick={() => onSort(nextSort(sort, sortOfColumn(column.sort!), preset.sort))}
                    >
                      {column.head}
                    </button>
                  </span>
                ) : (
                  column.head
                )}
              </span>
            );
          })}
        </div>
        {rows.map((market, index) => (
          <Row key={market.symbol} market={market} index={index} columns={columns} open={open === market.symbol} onOpen={() => router.push(futuresHref(market.symbol))} />
        ))}
      </div>
    </div>
  );
}

function Row({ market, index, columns, open, onOpen }: { market: MarketMetrics; index: number; columns: readonly Column[]; open: boolean; onOpen: () => void }) {
  return (
    <>
      <div role="row" className={d.tr} data-open={open ? '' : undefined} onClick={onOpen}>
        {columns.map((column) => (
          <span key={column.id} role="cell" className={d.cell} data-end={column.end ? '' : undefined} data-mid={column.mid ? '' : undefined}>
            {column.cell(market, index)}
          </span>
        ))}
      </div>
      {open ? <Unfolded market={market} /> : null}
    </>
  );
}

/** A market's symbol and, under it, its name and its kind. */
function MarketWords({ market }: { market: MarketMetrics }) {
  const w = useWords(SCREENER);
  return (
    <span className={d.coin}>
      <CoinLogo src={marketLogo(market.symbol)} symbol={market.symbol} size="m" />
      <span className={d.coinWords}>
        <span className={d.coinSym}>
          <span className={d.sym}>{market.symbol}</span>
        </span>
        <span className={cx(d.coinSub, x.nameSub)}>
          {market.name && market.name.toUpperCase() !== market.symbol.toUpperCase() ? `${market.name} · ` : ''}
          {w[market.assetClass]}
        </span>
      </span>
    </span>
  );
}

function Star({ symbol }: { symbol: string }) {
  const w = useWords(SCREENER);
  const on = useStarred((st) => st.symbols.includes(symbol.toUpperCase()));
  return (
    <button
      type="button"
      className={d.star}
      data-star=""
      aria-pressed={on}
      aria-label={on ? w.unstar(symbol) : w.star(symbol)}
      onClick={(event) => {
        event.stopPropagation();
        toggleStar(symbol);
      }}
    >
      <Icon name="star" size="s" />
    </button>
  );
}

/* ------------------------------------------------------------------ a row opened */

function LevelLine({ level }: { level: Level }) {
  const w = useWords(SCREENER);
  const lang = useLang();
  return (
    <span className={x.level}>
      <span>{w[level.method]}</span>
      <b>{priceText(level.price.value, lang)}</b>
      {level.method === 'swing_cluster' ? <span>{w.touches(digits(String(level.touches), lang))}</span> : null}
    </span>
  );
}

/** A row's way onto the day's list — the one «Today» keeps: pinned, taken off, or told the list is full. */
function ForToday({ symbol }: { symbol: string }) {
  const t = useWords(TODAY);
  const lang = useLang();
  const day = useDayList();
  const [full, setFull] = useState(false);
  const pinned = day.has(symbol);
  const onToggle = () => {
    const res = day.toggle(symbol);
    setFull(res.full);
    if (!res.full) {
      const owner = useWallet.getState().connection?.address;
      if (owner) void useDayWatch.getState().syncAfterToggle(owner, lang, currentDaySymbols);
    }
  };
  return (
    <span className={cx(x.group, x.day)}>
      <Quiet size="s" aria-pressed={pinned} onClick={onToggle} data-day-pin={symbol}>
        {pinned ? <Icon name="check" size="s" /> : null}
        {pinned ? t.onToday : t.forToday}
      </Quiet>
      {full ? (
        <span className={x.sub} role="status">
          {t.dayFull}
        </span>
      ) : null}
    </span>
  );
}

/**
 * A row opened: the session of a market that keeps hours, the market's levels as figures, the hour behind its burst,
 * its funding on each other exchange, and the way onto the day's list. Nothing else.
 */
function Unfolded({ market }: { market: MarketMetrics }) {
  const w = useWords(SCREENER);
  const lang = useLang();
  const { support, resistance } = levelsShown(market);
  const session = sessionShown(market);
  const when = (at: number) => dateText(at, { weekday: 'short', hour: '2-digit', minute: '2-digit' }, lang);
  const last = market.volumeRatio1h ? market.volume1hUsd : null;
  const usual = market.volumeRatio1h ? market.volumeUsualHourUsd : null;
  const venues = market.fundingVsVenues;
  return (
    <div role="row" className={x.unfold}>
      <span role="cell" className={x.unfoldBody}>
        {session ? (
          <span className={x.group}>
            <span className={x.session} data-open={session.open === true && !session.paused ? '' : undefined}>
              {session.paused ? w.paused : session.open === true ? w.marketOpen : session.open === false ? w.marketClosed : null}
            </span>
            {session.nextAt !== null && !session.paused ? <span className={x.sub}>{session.open ? w.closesAt(when(session.nextAt)) : w.opensAt(when(session.nextAt))}</span> : null}
            {session.earningsAt !== null ? <span className={x.sub}>{w.earnings(dateText(session.earningsAt, { day: 'numeric', month: 'short' }, lang))}</span> : null}
          </span>
        ) : null}
        {support.length || resistance.length ? (
          <>
            {resistance.length ? (
              <span className={x.group}>
                <span className={x.kick}>{w.resistance}</span>
                {resistance.slice(0, 3).map((level, index) => (
                  <LevelLine key={`r${index}`} level={level} />
                ))}
              </span>
            ) : null}
            {support.length ? (
              <span className={x.group}>
                <span className={x.kick}>{w.support}</span>
                {support.slice(0, 3).map((level, index) => (
                  <LevelLine key={`s${index}`} level={level} />
                ))}
              </span>
            ) : null}
          </>
        ) : (
          <span className={x.group}>
            <span className={x.kick}>{w.levels}</span>
            <span className={x.sub}>{w.noLevels}</span>
          </span>
        )}
        {last && usual ? (
          <span className={x.group}>
            <span className={x.kick}>{w.burstHead}</span>
            <span className={x.level}>{w.burstRow(usdText(last.value, lang), usdText(usual.value, lang))}</span>
          </span>
        ) : null}
        {venues ? (
          <span className={x.group} data-venues="">
            <span className={x.kick}>{w.venues}</span>
            {venues.each.map((row) => (
              <span key={row.venue} className={x.level}>
                <span>{row.venue}</span>
                <b>
                  {row.approximate ? '≈' : ''}
                  {signedPercent(row.annualPercent.value, lang)}
                </b>
              </span>
            ))}
            {venues.each.some((row) => row.approximate) ? (
              <Info label={w.aboutApproximate}>
                <span className={x.tip}>{w.approximate}</span>
              </Info>
            ) : null}
          </span>
        ) : null}
        <ForToday symbol={market.symbol} />
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ the phone */

const PHONE_SORT_COLUMNS: readonly ColumnId[] = ['market', 'price', 'change5m', 'change1h', 'change24h', 'volume', 'burst', 'volatility', 'oi', 'funding', 'depth'];

/** A column's name at its shortest: beside a phone row's figure and on the phone's sort. */
function useShortName(): (id: ColumnId) => string {
  const w = useWords(SCREENER);
  return (id) => (id === 'volume' ? w.shortVolume : id === 'burst' ? w.shortBurst : id === 'volatility' ? w.shortVolatility : id === 'oi' ? w.shortOi : id === 'funding' ? w.shortFunding : id === 'depth' ? w.shortDepth : w[id]);
}

/** The phone's sort: one quiet button with the order on screen, a short menu of the columns under it. */
function PhoneSort({ view, window, sort, onSort }: { view: ViewId; window: MoveWindow; sort: Sort; onSort: (sort: Sort) => void }) {
  const w = useWords(SCREENER);
  const short = useShortName();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const preset = VIEWS[view];
  const current = columnOfSort(sort.key, window);
  const arrow = ARROW[sortMark(sort)];
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    globalThis.addEventListener('pointerdown', outside);
    globalThis.addEventListener('keydown', key);
    return () => {
      globalThis.removeEventListener('pointerdown', outside);
      globalThis.removeEventListener('keydown', key);
    };
  }, [open]);
  const name = (id: ColumnId) => (id === 'burst' ? w.burstHead : id === 'volatility' ? w.volatilityHead : id === 'funding' ? w.fundingHead : id === 'depth' ? w.depthHead('').trim() : w[id]);
  return (
    <div className={cx(d.pop, x.phoneSort)} ref={box}>
      <Quiet size="s" aria-haspopup="menu" aria-expanded={open} aria-label={`${w.sort}: ${name(current)}`} onClick={() => setOpen((was) => !was)}>
        {short(current)} {arrow}
      </Quiet>
      {open ? (
        <div className={`${d.menu} ${x.sortMenu}`} role="menu" aria-label={w.sort}>
          {PHONE_SORT_COLUMNS.map((id) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={current === id}
              className={d.menuItem}
              onClick={() => {
                onSort(nextSort(sort, sortOfColumn(id), preset.sort));
                setOpen(false);
              }}
            >
              {name(id)}
              {current === id ? ` ${arrow}` : ''}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A phone's rows: the market, its price and the figure the list is in order of. The sort over the list names that
 * figure, so a row does not repeat it; a row names its figure only when the list stands in another order — by name or
 * by price — and the figure is the view's own.
 */
function PhoneRows({ rows, column, named }: { rows: readonly MarketMetrics[]; column: ColumnId; named: boolean }) {
  const w = useWords(SCREENER);
  const short = useShortName();
  const lang = useLang();
  const router = useRouter();
  return (
    <div className={d.phoneList} role="list" aria-label={w.table}>
      {rows.map((market) => {
        const cell = columnCell(market, column, lang);
        return (
          <div key={market.symbol} role="listitem" className={d.phoneRow} onClick={() => router.push(futuresHref(market.symbol))}>
            <Link className={d.rowLink} href={futuresHref(market.symbol)} aria-label={w.trade(market.symbol)} onClick={(event) => event.stopPropagation()}>
              <MarketWords market={market} />
            </Link>
            <span className={d.phoneFig}>
              <b className={d.price}>{priceCell(market, lang).text}</b>
              <span className={x.phoneLine} data-phone-figure={column}>
                {named ? <span className={x.sub}>{short(column)}</span> : null}
                {cell.short ? <span className={x.short}>{w.bookShort}</span> : <Fig cell={cell} />}
              </span>
            </span>
            <Star symbol={market.symbol} />
          </div>
        );
      })}
    </div>
  );
}
