'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { Tower } from '@/city/lib/market/types';
import { EARN_OPEN } from '@/city/lib/earn/flag';
import { SOL_MINT } from '@/city/lib/earn/lst';
import { useProPier } from '@/city/lib/earn/pro-store';
import { useEarnData } from '@/city/lib/earn/store';
import { ladderSeen, useLadderSeen } from '@/city/lib/trade/ladder-seen';
import { TRADE_OPEN } from '@/city/lib/trade/gates';
import { useTrade } from '@/city/lib/trade/store';
import { useWallet } from '@/city/lib/trade/wallet';
import type { EarnPool } from '@/lib/earn-pools/model';
import { coinPriceIn, pairOf, tickerOf, type ProPoolRow } from '@/lib/pro-pools/model';
import { CoinFacts } from '@/terminal/coin/CoinFacts';
import { useCoinDepth } from '@/terminal/coin/CoinDepth';
import type { UnderTab } from '@/terminal/coin/CoinUnder';
import { EarnHereReads } from '@/terminal/coin/earn-here/EarnHereReads';
import { useDrawerReset, useEarnHere } from '@/terminal/coin/earn-here/store';
import { standIn } from '@/terminal/coin/coin-view';
import { CoinGlyph } from '@/terminal/coin/glyphs';
import { DESK } from '@/terminal/coin/desk-words';
import { bare } from '@/terminal/coin/parts';
import { PoolBook, Trades } from '@/terminal/coin/Tape';
import { USDC_LOGO, spotLogo } from '@/terminal/coin/staples';
import { readPools } from '@/terminal/coin/usePoolLayer';
import { useSpotMarket, useTape } from '@/terminal/coin/useCoinMarket';
import { COIN } from '@/terminal/coin/words';
import { useBins } from '@/terminal/earn/range/useBins';
import { FLOOR } from '@/terminal/earn/rows';
import { logoOf } from '@/terminal/market/depth-view';
import { partOf, useAddressTail } from '@/terminal/shell/address';
import { useMarket } from '@/terminal/shell/useMarket';
import { useDismiss } from '@/terminal/shell/useDismiss';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { setPoolKind } from '@/terminal/shell/pool-kind';
import { CoinLogo, Desk, DeskReset, Icon, Info, Page, Quiet, QuietLink, Tabs, Title, getDeskMemory, priceText, scaleOf, setDeskFolded, stepFigure, usdText, useDeskMemory } from '@/terminal/ui';
import { proLimitsWindow } from '@/lib/pro-limits/gate';
import { DLMM_STOCKS_SCREEN } from '@/terminal/stocks/dlmm/flag';
import { binsVenueOf, carriedTab, pairGroups, pairPools, poolHref, positionAdds, ticketFrameOf, ticketTabs, VENUE_MARK, VENUE_SHORT, type DeskPool, type PairPool } from './desk-pool';
import { Distribution } from './Distribution';
import { later, laterCode } from './later';
import { FILLS, FRAMED, TicketHold } from './ticket-frame';
import { distributionOf, pctOfBps, quoteFigure } from './pool-view';
import { usePositionWay } from './position-way';
import { useDeskPool } from './useDeskPool';
import { MineHere, useMineHere } from './MineHere';
import type { ProDay } from './pro-tape';
import { useProPools, type Read } from './usePro';
import { useProDay } from './useProTape';
import { POOL } from './words';
import u from '@/terminal/coin/coin.module.css';
import h from '@/terminal/coin/head.module.css';
import t from '@/terminal/coin/tape.module.css';
import p from './pool.module.css';
/* The styles of the desk's later parts stand in the page's first stylesheet: only their code comes later.
   A part's own stylesheet, loading beside its code, holds every update of the page until it is in (React waits for a
   stylesheet in flight before it shows anything new): the pool's head, its data come, would wait for the ticket's
   styles. `first-frame.test.mjs` keeps this list whole — every stylesheet a later part brings that the page does not. */
import '@/terminal/bots/bots.module.css';
import '@/terminal/coin/earn-here/earn-here.module.css';
import '@/terminal/coin/ladder/ladder.module.css';
import '@/terminal/coin/market.module.css';
import '@/terminal/earn/keeper/keeper.module.css';
import '@/terminal/earn/range/range.module.css';
import '@/terminal/earn/shape/shape.module.css';
import '@/terminal/stocks/private/private.module.css';
import '@/terminal/stocks/stocks.module.css';

/** The chart draws in the browser only: its engine is loaded with the screen, and the frame waits in its place. */
const CoinChart = dynamic(() => import('@/terminal/coin/CoinChart').then((m) => m.CoinChart), {
  ssr: false,
  loading: () => <div className={u.chartWait} aria-busy="true" />,
});

/*
 * The desk's other heavy parts come the chart's way: the ticket with its three tabs (Position · Limit · Swap,
 * with every form behind them), the tables under the chart and DLMM Pro's own trades and fills are each their own part
 * of the code, not the page's first. The page's first code is the frame, the head, the pool's read and its book: on a
 * slow phone it is alive seconds sooner. Each part's frame stands in its place meanwhile with the skeleton's sweep of
 * light (`PartWait`), and every part is asked for as soon as the page is alive (`warmDesk`), while the pool is still
 * read — so the desk comes whole, never a part after a part, and a part whose code is here stands at once, never its
 * frame first (`later.tsx`). A part whose code did not come says so in its own frame with one quiet «Try again»
 * (`PartFell`): the pool's page stays. The chart is not asked for early: its stylesheet (≈23 KB) would hold the head's
 * first show until it is in; it comes once the desk stands, as before.
 *
 * The book stays in the first code (≈19 KB of source, three modules): «Liquidity by price» over it takes the room the
 * book does not need, so a book that came later moved the bars' axis by its whole height the moment it stood (≈200 px).
 */
const sideCode = laterCode(() => import('./PoolSide'));
const underCode = laterCode(() => import('@/terminal/coin/CoinUnder'));
const tabsCode = laterCode(() => import('@/terminal/coin/MarketTabs'));
const proTapeCode = laterCode(() => import('./ProTape'));
const earnCode = laterCode(() => import('@/terminal/coin/earn-here/EarnHere'));

const PoolSide = later(sideCode, (m) => m.PoolSide, FRAMED);
const CoinUnder = later(underCode, (m) => m.CoinUnder, FILLS);
const MarketTrades = later(tabsCode, (m) => m.MarketTrades, FILLS);
const Holders = later(tabsCode, (m) => m.Holders, FILLS);
const Traders = later(tabsCode, (m) => m.Traders, FILLS);
const ProTrades = later(proTapeCode, (m) => m.ProTrades, FILLS);
const ProFills = later(proTapeCode, (m) => m.ProFills, FILLS);
/* The pick in the right column — Earn's own tickets, every form behind them: only «Take» or «Add» in the tables
   under the chart opens it, and their code (`CoinUnder`) brings Earn's with it, so it stands at once when asked for. */
const EarnPickPanel = later(earnCode, (m) => m.EarnPickPanel, FRAMED);

/**
 * Every later part, asked for at once: by the time the pool is read they are here. DLMM Pro's trades and fills too
 * (≈8 KB): a first tap on «Trades» or «Limits» never waits for its code; and Earn's pick — its code comes with the tables
 * under the chart anyway, so the first «Take» or «Add» stands at once, no frame first. A part that fails here is asked
 * again where it stands.
 */
function warmDesk(): void {
  for (const code of [sideCode, underCode, tabsCode, proTapeCode, earnCode]) void code.get().catch(() => undefined);
}

/**
 * The piers' lists — whether a position opens in the pool (`usePositionWay`) — read beside the pool's own read, not after
 * it: the desk comes knowing them, and the ticket's frame is chosen right as it comes. Both lists, the pool's
 * kind not known yet: each is read once and kept by its store (a read on its way is never asked twice).
 */
function warmWay(): void {
  void useProPier.getState().loadPiers();
  if (EARN_OPEN) void useEarnData.getState().loadPiers();
}

/** Whether a market buy or sale opens from the ticket: the Spot's own switch (`TICKET_OPEN` of `coin/Ticket.tsx`), read here without the ticket's code. */
const TICKET_OPEN = TRADE_OPEN;
/** Whether DLMM Pro's limit orders are drawn (`LADDER_OPEN` of the ladder's store), read here without the ladder's code. */
const LADDER_ON = proLimitsWindow(process.env.NEXT_PUBLIC_RYNTRA_CITY_PRO_LIMITS) !== null;
/** Whether a DLMM pool may be a stock's, whose ticket takes two coins (`useDlmmStockPool`), read without its code. */
const STOCK_MAYBE = DLMM_STOCKS_SCREEN !== 'off';

/**
 * A book that scrolls ends on a row's own edge: it is cut to the bottom of its last whole row in view, so no row stands
 * cut in half by its foot. A book whose rows all fit is left as it is.
 */
function snapBook(box: HTMLElement, rows: string = 'li, p'): void {
  // Where the person scrolled it stays: a box let out for the measure may clamp its scroll.
  const scrolled = box.scrollTop;
  box.style.maxHeight = '';
  const height = box.clientHeight;
  if (box.scrollHeight > height + 1) {
    // A row's box is in the window's pixels, the book's height in the frame's own (its scale on a big screen).
    const z = scaleOf(box);
    const top = box.getBoundingClientRect().top;
    let cut = 0;
    for (const row of box.querySelectorAll<HTMLElement>(rows)) {
      const bottom = (row.getBoundingClientRect().bottom - top) / z;
      if (bottom <= height + 0.5) cut = Math.max(cut, bottom);
    }
    if (cut > 0 && cut < height - 0.5) box.style.maxHeight = `${Math.ceil(cut)}px`;
  }
  box.scrollTop = scrolled;
}

/** Centers the pool's book on the active price row and snaps both edges to whole rows. */
function centerPoolBook(column: HTMLDivElement | null): void {
  const mid = column?.querySelector<HTMLElement>(`.${t.mid}`);
  const box = mid?.closest<HTMLElement>(`.${t.book}`);
  if (!mid || !box || box.scrollHeight <= box.clientHeight) return;
  const z = scaleOf(box);
  const top = box.getBoundingClientRect().top / z - box.scrollTop;
  const at = mid.getBoundingClientRect().top / z - top;
  const want = Math.max(0, at - (box.clientHeight - mid.offsetHeight) / 2);
  const first = box.querySelector<HTMLElement>('li');
  const rowHeight = first?.offsetHeight ?? 0;
  const from = first ? first.getBoundingClientRect().top / z - top : 0;
  box.scrollTop = rowHeight > 0 ? Math.max(0, from + Math.floor((want - from) / rowHeight) * rowHeight) : want;
  snapBook(box);
}

/**
 * Its scroller is the box around the table (`terminal/coin/MarketTabs.tsx`); again whenever
 * the bottom panel's height or its rows change (a new trade, another tab).
 */
function useSnapUnder(): (node: HTMLDivElement | null) => void {
  const [wrap, setWrap] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const panel = wrap?.parentElement;
    if (!wrap || !panel) return;
    let frame = 0;
    const snap = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = wrap.querySelector<HTMLElement>('[role="table"]')?.parentElement;
        if (box) snapBook(box, '[role="row"]');
      });
    };
    snap();
    const size = new ResizeObserver(snap);
    size.observe(panel);
    const rows = new MutationObserver(snap);
    rows.observe(wrap, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      rows.disconnect();
    };
  }, [wrap]);
  return setWrap;
}

/** The pools list's address. */
export const PRO_PATH = '/pro';
/** A pool's own page (`desk-pool.ts` names the tab it opens on). */
export { poolHref } from './desk-pool';

type ColumnTab = 'pool' | 'trades' | 'fills';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
/** The two dollars a pool may be priced in: its price is then the coin's dollar price itself. */
const DOLLAR_MINTS: ReadonlySet<string> = new Set([USDC_MINT, 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
/** The rows a group of the pair's pools shows before its «+N». */
const GROUP_ROWS = 5;

/**
 * A side of the pair's logo and the addresses to try after it, each once (SOL/USDC showed a «U»): USDC's own
 * picture, kept with the site (the engine's logo route answers nothing for it); the coin's own picture through the
 * engine; the engine's logo of a market coin (`/api/icon/<mint>`); the catalogue's logo by the coin's address. The
 * first that loads stands; none — the ticker's letter.
 */
function logosOf(mint: string, own: string | null): readonly string[] {
  const all = [mint === USDC_MINT ? USDC_LOGO : null, own, `/api/icon/${mint}`, spotLogo(mint)];
  return [...new Set(all.filter((src): src is string => Boolean(src)))];
}

/**
 * Any Meteora pool's own desk, the way Meteora lays a pool out and a trading desk reads it: the pair — with the other pools of the pair a tap away — its price and
 * the pool's figures on top, behind one «i» the rest; the coin's chart as the main area with the pool's own liquidity by
 * the price scale and the ticket's lines over the candles; beside it the pool — its liquidity by price, as Meteora
 * draws it, and its book — and the market's trades; on the right the ticket with Meteora's three tabs — Position ·
 * Limit · Swap (`PoolSide.tsx`); under the chart the person's own and the market's tables.
 *
 * A DLMM Pro pool, a DLMM pool and a DAMM v2 pool alike (`useDeskPool.ts`); a DAMM v2 pool has no bins, so no liquidity
 * by price. Every figure is the engine's. Nothing here trades by itself; each tab of the ticket is its own flow.
 */
export function PoolScreen({ address }: { address: string }) {
  // «Try again» reads the pool afresh: the reads under the page start over.
  const [turn, setTurn] = useState(0);
  const again = useCallback(() => setTurn((n) => n + 1), []);
  useEffect(() => {
    warmDesk();
    warmWay();
  }, []);
  return (
    <Page kind="desk" data-pool={address}>
      <PoolRead key={turn} address={address} onAgain={again} />
    </Page>
  );
}

function PoolRead({ address, onAgain }: { address: string; onAgain: () => void }) {
  const w = useWords(POOL);
  const read = useDeskPool(address);
  if (read.status === 'ready') return <PoolDesk key={read.value.address} pool={read.value} />;
  if (read.status === 'reading') return <PoolWait label={w.looking} />;
  return (
    <div className={u.lost} role="status">
      <Title as="p">{read.status === 'none' ? w.notFoundAny : w.failedPool}</Title>
      <span className={p.lostActs}>
        {/* A pool that did not read says so with one quiet «Try again», as the pools' list does — never a bare title. */}
        {read.status === 'failed' ? (
          <Quiet size="s" onClick={onAgain}>
            {w.again}
          </Quiet>
        ) : null}
        <QuietLink href="/earn" size="s">
          {w.toEarn}
        </QuietLink>
      </span>
    </div>
  );
}

/**
 * The pool's desk while it is read: the head's row and the desk's frames — the chart, the pool's column,
 * the ticket — where they will stand, the chart's sweep of light in each; the words only for a screen reader. On a
 * phone's first frame (on a slow phone, seconds before the page comes alive) a bare «Reading the pool…» stood on the dark.
 */
function PoolWait({ label }: { label: string }) {
  return (
    <div className={p.wait} role="status" aria-busy="true" aria-label={label}>
      <div className={p.waitHead} aria-hidden="true">
        <span className={p.waitPair} />
        <span className={p.waitLine} />
        <span className={p.waitLine} />
      </div>
      <div className={p.waitDesk} aria-hidden="true">
        <div className={p.waitBlock} />
        <div className={p.waitBlock} />
        <div className={p.waitBlock} />
      </div>
    </div>
  );
}

function PoolDesk({ pool }: { pool: DeskPool }) {
  const w = useWords(POOL);
  const c = useWords(COIN);
  const d = useWords(DESK);
  const pair = pairOf(pool);
  const mint = pair.coin.mint;
  const side = pair.coin.mint === pool.x.mint ? 'x' : 'y';
  const towers = useMarket().towers;
  const live = useMemo(() => towers.find((tower) => tower.id === mint) ?? null, [towers, mint]);
  const market = useSpotMarket(mint);
  const coin: Tower = useMemo(
    () => live ?? standIn({ mint, symbol: market?.symbol ?? tickerOf(pair.coin), name: market?.name ?? pair.coin.name ?? tickerOf(pair.coin), icon: market?.icon ?? pair.coin.icon, verified: market?.verified ?? pair.coin.verified ?? false }),
    // The market is read again every half minute: the coin is made again only when its name or logo changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live, mint, market?.symbol, market?.name, market?.icon, market?.verified],
  );
  const depth = useCoinDepth(mint);
  const tape = useTape(mint);
  const narrow = useNarrow();
  const connected = useWallet((st) => Boolean(st.connection));
  const [chartPrice, setChartPrice] = useState<number | null>(null);
  const [tab, setTab] = useState<UnderTab>('position');
  const [columnTab, setColumnTab] = useState<ColumnTab>('pool');
  const [wide, setWide] = useState(true);
  // A DLMM Pro pool's day — volume, fees, trades, filled limit orders — from the program's own trades.
  const day = useProDay(pool.pro ? pool.address : null);
  const solUsd = useMemo(() => towers.find((tower) => tower.id === SOL_MINT)?.price ?? null, [towers]);
  const binsVenue = binsVenueOf(pool.venue);
  const bins = useBins(binsVenue ?? 'dlmm', binsVenue ? pool.address : null);
  // The menu lights «DLMM Pro» only on a DLMM Pro pool, «Pools» on the others (QA 19.11 ніч, m16).
  useEffect(() => setPoolKind(pool.address, pool.venue === 'pro' ? 'pro' : 'other'), [pool.address, pool.venue]);

  // The coin's dollar price: the chart's own, else the market's, else the catalogue's.
  const usd = chartPrice ?? market?.price ?? pair.coin.usd;
  // DLMM Pro's pools, read once for the page: the pair's other pools beside its name, the pool a limit order rests in,
  // and the dollar price of the coin a pool is priced in (SOL) where the pool itself has no price to read (DAMM v2).
  const proPools = useProPools().read;
  const quoteUsd = useMemo(() => {
    const tower = towers.find((entry) => entry.id === pair.quote.mint);
    if (tower && tower.price > 0) return tower.price;
    if (pair.quote.usd !== null && pair.quote.usd > 0) return pair.quote.usd;
    if (proPools.status !== 'ready') return null;
    for (const row of proPools.value) for (const side of [row.x, row.y]) if (side.mint === pair.quote.mint && side.usd !== null && side.usd > 0) return side.usd;
    return null;
  }, [towers, pair.quote.mint, pair.quote.usd, proPools]);
  const sym = bare(coin.symbol);
  const logo = logoOf({ id: mint, icon: market?.icon ?? coin.icon ?? pair.coin.icon }) ?? `/api/icon/${mint}`;
  const ref = useMemo(() => ({ mint: coin.id, symbol: coin.symbol, name: coin.name, icon: coin.icon }), [coin.id, coin.symbol, coin.name, coin.icon]);
  const pin = useMemo(() => (binsVenue ? { venue: binsVenue, address: pool.address, side: side as 'x' | 'y' } : null), [binsVenue, pool.address, side]);
  // The pool's own price as its bins read it now, for the head: the first read named the pool, this one keeps it current.
  const binsPrice = bins.status === 'ready' && bins.value.price > 0 ? bins.value.price : null;
  const priced = useMemo(() => (binsPrice !== null ? { ...pool, price: binsPrice } : pool), [pool, binsPrice]);

  const pickTab = useCallback((next: UnderTab) => {
    setTab(next);
    if (getDeskMemory('pool').folded.bottom) setDeskFolded('pool', 'bottom', false);
  }, []);
  const onOrders = useCallback(() => pickTab('orders'), [pickTab]);

  const quote = tickerOf(pair.quote);
  // A pool that holds nothing yet: one line and the way in — its first position — in place of the bars and the book.
  const empty = useMemo(() => {
    if (!binsVenue || bins.status !== 'ready') return false;
    const view = distributionOf(bins.value, side);
    return !view || !view.columns.some((column) => column.share > 0);
  }, [binsVenue, bins, side]);
  // Whether the pool holds anything at all, as its head says it: the steps around its price may still hold nothing.
  const held = pool.tvlUsd !== null && pool.tvlUsd > 0;
  // The pool's book stands on its price: the rows over it and under it in view, whatever its height.
  const columnRef = useRef<HTMLDivElement>(null);
  const booked = bins.status === 'ready';
  const tapeFolded = useDeskMemory('pool').folded.tape;
  const wasTapeFolded = useRef(tapeFolded);
  // The box is held as state, not a ref: a column folded and opened again, or a desk turned phone, mounts a new box, and
  // its watch starts on that one.
  const [bookBox, setBookBox] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!booked || columnTab !== 'pool') return;
    const frame = requestAnimationFrame(() => centerPoolBook(columnRef.current));
    return () => cancelAnimationFrame(frame);
  }, [booked, columnTab, pool.address]);
  // When the side column unfolds after loading folded, center the book on the active price once layout becomes visible.
  useEffect(() => {
    const prev = wasTapeFolded.current;
    wasTapeFolded.current = tapeFolded;
    if (!prev || tapeFolded || !booked || columnTab !== 'pool') return;
    const frame = requestAnimationFrame(() => centerPoolBook(columnRef.current));
    return () => cancelAnimationFrame(frame);
  }, [tapeFolded, booked, columnTab]);
  // The column gives «Liquidity by price» the room the book does not need, so a tall desk has no gap over the book; a
  // short one scrolls the book, and its last row, cut by the column's edge, fades out as more to scroll — never a row
  // cut in half (2560 had ~120 px of nothing over the book, 1440 a row cut through).
  // The book's last row stands whole:
  // the book is as tall as the whole rows that fit, and the room left goes to «Liquidity by price» over it. Again when
  // the column's height changes; the column's own size is watched, never the book's, which this sets.
  useEffect(() => {
    const wrap = bookBox;
    const column = columnRef.current;
    if (!wrap || !column) return;
    const snap = () => {
      const box = wrap.querySelector<HTMLElement>(`.${t.book}`);
      if (box) snapBook(box);
    };
    snap();
    const size = new ResizeObserver(snap);
    size.observe(column);
    return () => size.disconnect();
  }, [bookBox]);
  useEffect(() => {
    const wrap = bookBox;
    if (!wrap) return;
    const mark = () => {
      const box = wrap.querySelector<HTMLElement>(`.${t.book}`);
      wrap.toggleAttribute('data-below', box !== null && box.scrollTop + box.clientHeight < box.scrollHeight - 2);
    };
    mark();
    // A scroll does not bubble: the column hears its book's on the way down.
    wrap.addEventListener('scroll', mark, true);
    const size = new ResizeObserver(mark);
    size.observe(wrap);
    const rows = new MutationObserver(mark);
    rows.observe(wrap, { childList: true, subtree: true });
    return () => {
      wrap.removeEventListener('scroll', mark, true);
      size.disconnect();
      rows.disconnect();
    };
  }, [bookBox]);
  const way = usePositionWay(pool);
  // The ticket's tabs as it will draw them, read without its code (`PoolSide.tsx` reads the same) — with the coin's
  // ladder as its store knows it: read on the coin's own page without a ladder, the ticket comes with no Limit
  // tab; read with one, the Limit tab comes with the ladder drawn.
  const named = partOf(useAddressTail(), 'tab');
  // The phone's frame is chosen as the desk comes, before the ticket stands: the coin's ladder as its store
  // knew it then, read once — the coin's page may leave its read on its way, and a frame that turned with it as it came
  // back moved the tables under the skeleton (410 → 558 / 435 px), or hid them; what it brings after this is the ticket's
  // own, as it comes. Whether a position opens here is read beside the pool's own read (`warmWay`): the desk comes knowing
  // it — before, the piers answered ≈200 ms after the desk came and its frame turned then (410 → 614 / 558 px).
  const [seen] = useState(() => ladderSeen(useLadderSeen.getState(), mint));
  const shapeOf = (stock: boolean) =>
    ticketTabs({
      venue: pool.venue,
      ladder: TICKET_OPEN && LADDER_ON && pool.venue === 'pro' && seen !== 'none',
      trade: TICKET_OPEN,
      adds: positionAdds({ way, stock, venue: pool.venue, empty: pool.tvlUsd === 0, named }),
      empty: pool.tvlUsd === 0,
    });
  // Whether the ticket stands at all: none — the trade closed and no position here — and neither the ticket nor its
  // frame stands, never a frame that comes and goes. A DLMM pool may be a stock's, whose ticket takes two coins: the
  // ticket reads that itself, so it stands there.
  const ticketOn = shapeOf(STOCK_MAYBE && pool.venue === 'dlmm').tabs.length > 0;
  // How its frame stands on a phone: as the ticket comes — on the tab it opens on, before its own read of a stock's
  // pool, which only the ticket asks (with its code), so nothing of it is read yet (an ordinary DLMM pool comes as one
  // swap, never with tabs). No tab then — no frame, on a desk too: a stock's ticket comes after its own read.
  const ticketFrame = ticketFrameOf({ ...shapeOf(false), named, way, venue: pool.venue, wallet: connected, ladder: seen === 'ladder' });
  const snapUnder = useSnapUnder();
  const book = binsVenue ? <PoolBook address={pool.address} venue={binsVenue} side={side} usd={usd} name={pair.name} bins={bins} /> : null;
  const marketTab = (which: 'market' | 'holders' | 'traders' | 'depth'): ReactNode =>
    which === 'market' ? <MarketTrades tape={tape} sym={sym} /> : which === 'holders' ? <Holders mint={mint} sym={sym} /> : which === 'traders' ? <Traders tape={tape} /> : book;
  const under = (extra: readonly ('market' | 'depth')[]) => <CoinUnder coin={coin} logo={logo} price={usd} tab={tab} onTab={pickTab} onSell={() => useTrade.getState().setSide('sell')} market={marketTab} extra={extra} />;
  const chart = (phone: boolean) => <CoinChart coin={coin} sym={sym} cap={null} trades={tape.trades} tradesStale={tape.stale} onHead={setChartPrice} phone={phone} pool={pin} />;
  // The person's own positions here: the card over the ticket, and their ranges over «Liquidity by price».
  const mineEntries = useMineHere(pool, solUsd);
  const mineRanges = useMemo(() => mineEntries.flatMap((entry) => (entry.range ? [entry.range] : [])), [mineEntries]);
  const mine = <MineHere entries={mineEntries} solUsd={solUsd} />;
  // «Take» in «My pools» puts the position's own ticket in the right column; its control gives the pool's back.
  const picked = useEarnHere((st) => st.open);
  useDrawerReset(mint);
  const ticket = (
    <div className={p.ticketCol}>
      {picked ? (
        <EarnPickPanel mint={mint} sym={sym} />
      ) : (
        <>
          {mine}
          {ticketOn ? <PoolSide pool={pool} coin={ref} usd={usd} pro={proPools} onOrders={onOrders} foot={<CoinFacts market={market} depth={depth} />} trade={TICKET_OPEN} frame={ticketFrame} /> : null}
        </>
      )}
    </div>
  );
  const column = (
    <div className={t.tape} ref={columnRef}>
      <div className={t.head}>
        <Tabs
          bare
          label={w.column}
          value={columnTab}
          onChange={setColumnTab}
          items={[
            { id: 'pool', label: w.column },
            { id: 'trades', label: w.trades },
            // A DLMM Pro pool's own filled limit orders and the bonus they took — Meteora shows none of it.
            ...(pool.pro ? [{ id: 'fills' as const, label: w.tabLimits }] : []),
          ]}
        />
      </div>
      {columnTab === 'pool' ? (
        <>
          {/* A tokenised stock's session is the ticket's, whole, over its limit and its swap — not a second, cut copy in this
              narrow column («Біржа відкрита · закриється…» stood twice on 1440). */}
          {empty ? (
            <div className={p.emptyPool} role="status">
              {/* A pool that holds liquidity away from its price says so, never «no liquidity yet» under a head that says
                  «Liquidity $6». */}
              <b>{held ? w.emptyNear : w.emptyTitle}</b>
              {/* «Be the first» only where a first position opens from here, and only in a pool that holds nothing. */}
              {way === 'open' && !held ? (
                <QuietLink href={poolHref(pool.address, 'position')} size="s">
                  {w.emptyGo}
                </QuietLink>
              ) : null}
            </div>
          ) : (
            <>
              {binsVenue ? <Distribution bins={bins} side={side} coin={sym} quote={quote} grow mine={mineRanges} /> : null}
              {book ? (
                <div className={p.bookBox} ref={setBookBox}>
                  {book}
                </div>
              ) : (
                <Trades tape={tape} />
              )}
            </>
          )}
        </>
      ) : columnTab === 'fills' && pool.pro ? (
        <ProFills address={pool.address} day={day?.day ?? null} />
      ) : pool.pro ? (
        // A DLMM Pro pool's trades are its own, read from the program — not the coin's market across every venue.
        <ProTrades address={pool.address} />
      ) : (
        <Trades tape={tape} />
      )}
    </div>
  );

  return (
    <>
      <PoolHead pool={priced} usd={usd} quoteUsd={quoteUsd} pro={proPools} day={day?.day ?? null} logoOf={(m) => logosOf(m, m === mint ? logo : logoOf({ id: m, icon: m === pair.quote.mint ? pair.quote.icon : null }))} spot={`/coin/${mint}`} sym={sym} reset={narrow ? null : <DeskReset screen="pool" desktopOnly />} />
      {narrow ? (
        <>
          <div className={u.phoneChart}>{chart(true)}</div>
          {/* An empty pool's column on a phone is its one line, not a 420 px block around it. */}
          <div className={p.phoneBlock} data-quiet={empty && columnTab === 'pool' ? '' : undefined}>
            {column}
          </div>
          <div className={p.phoneTicket}>
            {picked ? (
              <EarnPickPanel mint={mint} sym={sym} />
            ) : (
              <>
                {mine}
                {ticketOn ? (
                  <TicketHold frame={ticketFrame} coming={sideCode.here() === null}>
                    <PoolSide pool={pool} coin={ref} usd={usd} pro={proPools} onOrders={onOrders} trade={TICKET_OPEN} phone frame={ticketFrame} />
                  </TicketHold>
                ) : null}
              </>
            )}
          </div>
          <div className={p.phoneUnder}>
            {under(['market'])}
          </div>
        </>
      ) : (
        // The pool's head is one row, not the coin's two: its desk takes the window's height that row leaves.
        <div className={p.deskBox} data-pool-desk="">
          <Desk
            screen="pool"
            chart={chart(false)}
            tape={column}
            ticket={ticket}
            ticketLabel={w.ticket}
            bottom={
              <div className={p.underBox} ref={snapUnder}>
                {under(wide ? [] : ['market', 'depth'])}
              </div>
            }
            tapeLabel={w.column}
            bottomLabel={connected ? c.under : d.market}
            onWide={setWide}
          />
        </div>
      )}
      {/* Earn's reads for «My pools» and the pick, while either draws them. */}
      <EarnHereReads />
    </>
  );
}

/**
 * The pool's head, one line: the pair with its two logos and the venue's mark — a tap opens the other pools of the same
 * pair, as Meteora's own head does — the coin's price in dollars and in the coin it is priced in, the pool's four
 * figures, and behind one «i» the rest. DLMM Pro's four: liquidity, what a limit order earns, the fee now, the price's
 * step; DLMM's and DAMM v2's: liquidity, the day's volume and fees, the fee now. The «i» and the way to the coin's spot
 * stand at the far right.
 */
function PoolHead({ pool, usd, quoteUsd, pro, day, logoOf: logo, spot, sym, reset }: { pool: DeskPool; usd: number | null; quoteUsd: number | null; pro: Read<readonly ProPoolRow[]>; day: ProDay | null; logoOf: (mint: string) => readonly string[]; spot: string; sym: string; reset?: ReactNode }) {
  const w = useWords(POOL);
  const lang = useLang();
  const pair = pairOf(pool);
  const quote = tickerOf(pair.quote);
  // A pool priced in dollars says its price once — in dollars; any other says it in the coin it is priced in too: from
  // the pool's own price, else — a DAMM v2 pool, which has no bins to read it from — from the two coins' dollar prices
  // (1WIN/SOL said «—» where Meteora says 0.000587 SOL).
  const dollars = DOLLAR_MINTS.has(pair.quote.mint);
  const own = !dollars && pool.price !== null && pool.price > 0 ? coinPriceIn({ x: pool.x, y: pool.y, price: pool.price }) : null;
  const inQuote = own ?? (!dollars && usd !== null && usd > 0 && quoteUsd !== null && quoteUsd > 0 ? usd / quoteUsd : null);
  const pct = (bps: number) => digits(pctOfBps(bps), lang);
  const pctOf = (value: number | null) => (value === null ? '—' : pct(value * 100));
  const usdOf = (value: number | null) => (value !== null ? usdText(value, lang) : '—');
  const row = pool.pro;
  // A day read only in part is a floor of the day's figure; its hours are behind the «i».
  // A day not read yet, or not at all, leaves its figures out rather than dashed (the pools' table does the same).
  const dayOf = (label: string, value: number | null | undefined): [string, string][] => (day === null || value === null || value === undefined ? [] : [[label, `${day.whole ? '' : FLOOR}${usdText(value, lang)}`]]);
  const figures: [string, string, ('up' | undefined)?][] = row
    ? [
        [w.liquidity, usdOf(row.tvlUsd)],
        ...dayOf(w.volume24, day?.volumeUsd),
        ...dayOf(w.fees24, day?.feesUsd),
        [w.bonus, `+${pct(row.bonusBps)}`, 'up'],
        [w.fee, pct(row.fee.totalBps)],
      ]
    : [
        [w.liquidity, usdOf(pool.tvlUsd)],
        [w.volume24, usdOf(pool.volume24hUsd)],
        [w.fees24, usdOf(pool.fees24hUsd)],
        [w.fee, pctOf(pool.feePct)],
      ];
  const facts: (readonly [string, string])[] = row
    ? [
        // The fee stands here too: a narrow desk and a phone keep only the head's first figures.
        [w.fee, pct(row.fee.totalBps)],
        [w.step, pct(row.stepBps)],
        ...(day ? ([[w.trades24, digits(String(day.trades), lang)], [w.wallets24, digits(String(day.wallets), lang)]] as const) : []),
        [w.baseFee, pct(row.fee.baseBps)],
        [w.dynamicFee, pct(row.fee.dynamicBps)],
        [w.feeMode, row.fee.mode === 'fixed' ? w.modeFixed : row.fee.mode === 'time' ? w.modeTime : w.modeCap],
        [w.protocol, pct(row.fee.protocolShareBps)],
        [w.feeIn, row.fee.collectedIn === 'tokenY' ? tickerOf(row.y) : w.feeOut],
        [w.rewards, row.rewards > 0 ? w.rewardsOn(row.rewards) : '—'],
        [w.kind, row.kind === 'launch' ? w.kindLaunch : row.kind === 'dynamic' ? w.kindDynamic : w.kindStatic],
      ]
    : // DAMM v2 has no price step: no row for it.
      pool.stepBps !== null
      ? [[w.step, pct(pool.stepBps)]]
      : [];
  return (
    <div className={`${h.head} ${p.poolHead}`} data-pool-head="">
      <PairPick pool={pool} pro={pro} logo={logo} />
      <div className={h.quote}>
        {/* A price under a tenth of a cent folds its zeros as the chart does: «$0.0₅9698», not «$0.000009698» across the head. */}
        <b className={h.price}>{usd === null ? '—' : usd < 0.001 ? digits(`$${stepFigure(usd, null)}`, lang) : priceText(usd, lang)}</b>
        {dollars ? null : <span className={p.inQuote}>{inQuote !== null ? `${digits(quoteFigure(inQuote, pool.stepBps), lang)} ${quote}` : '—'}</span>}
      </div>
      <dl className={h.figures}>
        {figures.map(([label, value, tone]) => (
          <div key={label} className={h.figure}>
            <dt>{label}</dt>
            <dd className={tone === 'up' ? p.up : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
      {/* The pool's tools stand at the head's far end: on a wide desk they hung in the middle of the row with 400 px of
          nothing after them. */}
      <span className={h.grow} />
      <span className={p.headTools}>
        {reset}
        <Info label={w.details} word={w.details}>
          <span className={p.facts}>
            {facts.map(([label, value]) => (
              <span key={label} className={p.fact}>
                <span>{label}</span>
                <b>{value}</b>
              </span>
            ))}
            {row ? <span className={p.dayWhy}>{day && !day.whole && day.hours !== null ? `${w.dayWhy} ${w.dayPart(digits(String(day.hours), lang))}` : w.dayWhy}</span> : null}
            <Address address={pool.address} />
            {pool.page ? (
              <a className={p.venueLink} href={pool.page} target="_blank" rel="noopener noreferrer">
                {w.venuePage}
                <Icon name="arrow" size="s" />
              </a>
            ) : null}
          </span>
        </Info>
        <QuietLink href={spot} size="s">
          {/* On a narrow laptop the link says «Spot» and keeps the coin's name for a screen reader. */}
          {w.spotWord}
          <span className={p.spotSym}>{` ${sym}`}</span>
        </QuietLink>
      </span>
    </div>
  );
}

/**
 * The pair as a picker, as Meteora's head has it: a tap lists every pool of the same two coins in groups by kind — DLMM Pro's, limit orders with a bonus; DLMM's, the most liquidity; DAMM v2's — each the deepest first,
 * each row its kind, fee, step and liquidity, and a Pro pool's limit bonus; how the kinds differ is one line behind «i»;
 * the page's own is marked. A tap opens that pool on the same page — its own mark and ticket — on the tab the person
 * stood on where that pool has it. A pair with one pool is its name alone.
 */
function PairPick({ pool, pro, logo }: { pool: DeskPool; pro: Read<readonly ProPoolRow[]>; logo: (mint: string) => readonly string[] }) {
  const w = useWords(POOL);
  const lang = useLang();
  const pair = pairOf(pool);
  const quote = tickerOf(pair.quote);
  const tab = partOf(useAddressTail(), 'tab');
  const [catalog, setCatalog] = useState<readonly EarnPool[]>([]);
  useEffect(() => {
    let live = true;
    void readPools().then((pools) => {
      if (live) setCatalog(pools);
    });
    return () => {
      live = false;
    };
  }, []);
  // The page's own row says the head's figure: one read of the pool, never two numbers for it side by side.
  const pools = useMemo(() => pairPools(pool, pro.status === 'ready' ? pro.value : [], catalog).map((entry) => (entry.here && pool.tvlUsd !== null ? { ...entry, tvlUsd: pool.tvlUsd } : entry)), [pool, pro, catalog]);
  const [open, setOpen] = useState(false);
  // A group shows its deepest five (and the page's own); «+N» opens the rest of it.
  const [whole, setWhole] = useState<ReadonlySet<string>>(() => new Set());
  const box = useRef<HTMLDivElement>(null);
  useDismiss(open, box, () => setOpen(false));
  const names = (
    <>
      <span className={p.pair} aria-hidden="true">
        <CoinLogo src={logo(pair.coin.mint)[0] ?? null} also={logo(pair.coin.mint).slice(1)} symbol={tickerOf(pair.coin)} size="l" eager />
        <CoinLogo src={logo(pair.quote.mint)[0] ?? null} also={logo(pair.quote.mint).slice(1)} symbol={quote} size="l" eager />
      </span>
      <span className={h.names}>
        <span className={h.symRow}>
          <b className={h.sym}>{pair.name}</b>
          {pools.length > 1 ? <Icon name="chevron" size="s" /> : null}
        </span>
        <span className={p.badge}>{VENUE_MARK[pool.venue]}</span>
      </span>
    </>
  );
  if (pools.length <= 1) return <span className={p.pairHead}>{names}</span>;
  const pct = (bps: number) => digits(pctOfBps(bps), lang);
  const row = (entry: PairPool) => (
    <li key={entry.address}>
      <Link className={`${h.pickRow} ${p.pairRow}`} href={poolHref(entry.address, carriedTab(tab, entry.venue))} aria-current={entry.here ? 'page' : undefined} data-here={entry.here || undefined} onClick={() => setOpen(false)}>
        <span className={p.pairVenue}>
          {entry.here ? <Icon name="check" size="s" /> : null}
          {VENUE_SHORT[entry.venue]}
          {entry.here ? <span className={p.srOnly}>{` · ${w.thisPool}`}</span> : null}
        </span>
        <b className={p.pairFee}>{entry.feePct !== null ? pct(entry.feePct * 100) : '—'}</b>
        <span className={p.pairStep}>{entry.stepBps !== null ? pct(entry.stepBps) : ''}</span>
        <b className={p.pairNum}>{entry.tvlUsd !== null ? usdText(entry.tvlUsd, lang) : '—'}</b>
        <b className={`${p.pairNum} ${p.up}`}>{entry.bonusBps !== null ? `+${pct(entry.bonusBps)}` : ''}</b>
      </Link>
    </li>
  );
  return (
    <div className={h.anchor} ref={box}>
      <button type="button" className={`${u.pickBtn} ${p.pairBtn}`} aria-haspopup="dialog" aria-expanded={open} aria-label={`${pair.name} — ${w.otherPools}`} onClick={() => setOpen((was) => !was)}>
        {names}
      </button>
      {open ? (
        <div className={`${h.picker} ${p.pairPicker}`} role="dialog" aria-label={w.otherPools}>
          <div className={p.pairTitle}>
            <span>{w.otherPools}</span>
            <Info label={w.pairDiffer}>{w.pairWhy}</Info>
          </div>
          <div className={`${h.pickList} ${p.pairList}`}>
            {pairGroups(pools).map((group) => {
              const shown = whole.has(group.venue) ? group.pools : group.pools.filter((entry, at) => at < GROUP_ROWS || entry.here);
              const rest = group.pools.length - shown.length;
              return (
              <section key={group.venue} className={p.pairGroup} aria-label={VENUE_MARK[group.venue]} data-pair-group={group.venue}>
                <p className={p.pairGroupHead}>
                  <b>{VENUE_MARK[group.venue]}</b>
                  {group.venue === 'pro' ? <span>{` · ${w.groupPro}`}</span> : group.venue === 'dlmm' ? <span>{` · ${w.groupDlmm}`}</span> : null}
                </p>
                <p className={p.pairCols} aria-hidden="true">
                  <span>{w.colVenue}</span>
                  <span>{w.fee}</span>
                  <span>{group.venue === 'damm' ? '' : w.step}</span>
                  <span>{w.liquidity}</span>
                  <span>{group.venue === 'pro' ? w.bonus : ''}</span>
                </p>
                <ul className={p.pairRows}>{shown.map(row)}</ul>
                {rest > 0 ? (
                  <button type="button" className={p.pairMore} onClick={() => setWhole((was) => new Set(was).add(group.venue))}>
                    {`+${digits(String(rest), lang)}`}
                  </button>
                ) : null}
              </section>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Address({ address }: { address: string }) {
  const w = useWords(POOL);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1_600);
    } catch {
      // The browser keeps its clipboard shut: the address stays on screen to select.
    }
  };
  return (
    <span className={p.fact} data-address="">
      <span>{w.address}</span>
      <code className={p.address}>{address}</code>
      <button type="button" className={u.iconBtn} aria-label={w.copy} title={copied ? w.copied : w.copy} onClick={() => void copy()} data-done={copied || undefined}>
        {copied ? <Icon name="check" size="s" /> : <CoinGlyph name="copy" />}
      </button>
    </span>
  );
}
