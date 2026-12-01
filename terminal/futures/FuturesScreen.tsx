'use client';

import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BUSY, currentMarket, useExchange } from '@/city/lib/exchange/store';
import { useWords } from '@/city/lib/i18n/dict';
import { tickUsd } from '@/lib/phoenix/market-data';
import { useAskHere } from '@/terminal/shell/useAskHere';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { Page, Tabs } from '@/terminal/ui';
import { Desk } from '@/terminal/coin/Desk';
import { setDeskFolded, useDesk } from '@/terminal/coin/desk-store';
import { DESK } from '@/terminal/coin/desk-words';
import { FuturesBook } from './FuturesBook';
import { FuturesHead } from './FuturesHead';
import { FuturesTicket } from './FuturesTicket';
import { FuturesUnder, type UnderTab } from './FuturesUnder';
import { DEFAULT_MARKET, futuresHref } from './market';
import { legsFor, readPerp, sizeFor, type PerpSay } from './say';
import { tickText } from './guard-order';
import { useFutures } from './useFutures';
import { FUT } from './words';
import u from '@/terminal/coin/coin.module.css';
import f from './futures.module.css';

/** The chart draws in the browser only: its engine is loaded with the screen, and the frame waits in its place. */
const FuturesChart = dynamic(() => import('./FuturesChart').then((m) => m.FuturesChart), {
  ssr: false,
  loading: () => <div className={u.chartWait} aria-busy="true" />,
});

type PhoneView = 'chart' | 'book' | 'positions' | 'orders' | 'history';

/**
 * Futures on Phoenix — the desk of a perpetual, a terminal with a chart: the
 * market's head with its picker and the figures a trader reads first; the core chart as the main area; Phoenix's order
 * book beside it; the ticket the whole height on the right; the person's positions, orders and history under the chart.
 * Every border is dragged and kept, as on the Spot's desk. On a phone: the market and its price, the views in tabs, and
 * Long and Short over the tab bar opening the ticket as a sheet.
 *
 * The logic is the city Exchange's, as it worked (`city/lib/exchange/**`): Phoenix's reads through Ryntra's engine, the
 * SDK's margin for the ticket, the Review that builds and checks the exact transaction, the wallet's signature, the
 * receipt from the chain. Nothing here trades by itself.
 */
export function FuturesScreen({ symbol }: { symbol: string | null }) {
  const d = useWords(DESK);
  const fw = useWords(FUT);
  const narrow = useNarrow();
  const [tab, setTab] = useState<UnderTab>('positions');
  const [view, setView] = useState<PhoneView>('chart');
  const [wide, setWide] = useState(true);
  const connected = useExchange((st) => Boolean(st.owner));
  const historyOn = narrow ? view === 'history' : tab === 'history';
  useFutures(symbol, historyOn);

  // A market Phoenix does not list — an old link, a typo — opens Solana's own instead of waiting for ever.
  const router = useRouter();
  const lost = useExchange((st) => st.markets.status === 'ready' && st.symbol !== null && currentMarket(st) === null && !BUSY.has(st.phase));
  useEffect(() => {
    if (!lost) return;
    // Asked again now: the address may have named a listed market since this render.
    const st = useExchange.getState();
    if (st.markets.status !== 'ready' || st.symbol === null || currentMarket(st) !== null || BUSY.has(st.phase)) return;
    st.choose(DEFAULT_MARKET);
    router.replace(futuresHref(DEFAULT_MARKET), { scroll: false });
  }, [lost, router]);

  // A perpetual said to the agent's line — «лонг SOL 5x на 50» — opens here with its ticket
  // filled, once the market said stands, so the leverage is one the market allows: the side, the leverage and the
  // position the money put in carries at it (its Margin line shows that money). The person reads the ticket and presses
  // Long or Short; nothing is signed here. A market Phoenix does not list fills nothing on another one.
  const [said, setSaid] = useState<PerpSay | null>(null);
  const [filled, setFilled] = useState(0);
  useAskHere((ask) => setSaid(readPerp(ask.said)));
  const standing = useExchange((st) => st.symbol);
  const standingListed = useExchange((st) => currentMarket(st)?.symbol ?? null);
  const listed = useExchange((st) => st.markets.status === 'ready');
  useEffect(() => {
    if (!said) return;
    // The store as it is now: the address's market is chosen in the same turn as the sentence is taken.
    const st = useExchange.getState();
    const wanted = said.symbol.toUpperCase();
    const market = currentMarket(st);
    if (!market || market.symbol.toUpperCase() !== wanted) {
      if (st.markets.status === 'ready' && st.symbol && st.symbol.toUpperCase() !== wanted) setSaid(null);
      return;
    }
    setSaid(null);
    if (BUSY.has(st.phase)) return;
    if (!st.pending && (st.result || st.asking)) st.back();
    st.setDraft({ side: said.side, type: 'market', ...(said.leverage ? { leverage: said.leverage } : {}) });
    const size = sizeFor(said, useExchange.getState().draft.leverage);
    if (size) useExchange.getState().setDraft({ size: { kind: 'usd', text: size } });
    // «стоп −5 %», «тейк +10 %»: prices at the mark the ticket stands at, on the whole position.
    const legs = legsFor(said, market.markPrice);
    if (legs.sl !== null || legs.tp !== null) {
      const tick = tickUsd(market);
      useExchange.getState().setDraft({ tpsl: true, tp: legs.tp !== null ? tickText(legs.tp, tick) : '', sl: legs.sl !== null ? tickText(legs.sl, tick) : '', tpPercent: 100, slPercent: 100 });
    }
    setFilled((n) => n + 1);
  }, [said, standing, standingListed, listed]);

  // A tab picked on a folded bottom panel opens it.
  const pickTab = useCallback((next: UnderTab) => {
    setTab(next);
    if (useDesk.getState().memory.folded.bottom) setDeskFolded('bottom', false);
  }, []);

  return (
    <Page kind="desk" data-futures="">
      <FuturesHead />
      {narrow ? (
        <PhoneDesk view={view} onView={setView} connected={connected} filled={filled} />
      ) : (
        <Desk
          chart={<FuturesChart />}
          tape={<FuturesBook />}
          ticket={
            <div className={u.ticketCol}>
              <FuturesTicket desk />
            </div>
          }
          bottom={<FuturesUnder tab={!wide || tab !== 'book' ? tab : 'positions'} onTab={pickTab} book={!wide} />}
          head="one"
          tapeLabel={fw.book}
          bottomLabel={connected ? fw.under : d.market}
          onWide={setWide}
        />
      )}
    </Page>
  );
}

/** The phone's views — Chart · Book · Positions · Orders · History — and the ticket under Long and Short. */
function PhoneDesk({ view, onView, connected, filled }: { view: PhoneView; onView: (view: PhoneView) => void; connected: boolean; filled: number }) {
  const fw = useWords(FUT);
  const [open, setOpen] = useState(false);
  const setDraft = useExchange((st) => st.setDraft);
  const pending = useExchange((st) => st.pending);
  const result = useExchange((st) => st.result);
  const asking = useExchange((st) => st.asking);
  const sheet = useRef<HTMLDivElement>(null);
  // Every new action — a close, TP/SL, a cancel from a position, its outcome, a refusal — brings the sheet up: each is a
  // new object of the store's, so a second close after the first one's outcome opens it again.
  useEffect(() => {
    if (pending || result || asking) setOpen(true);
  }, [pending, result, asking]);
  // A ticket the agent's line filled comes up at once: the person reads it there.
  useEffect(() => {
    if (filled > 0) setOpen(true);
  }, [filled]);
  // Closed with nothing under a signature, the sheet lets the action go: the next one starts from the ticket.
  const close = useCallback(() => {
    setOpen(false);
    const st = useExchange.getState();
    if (!BUSY.has(st.phase) && (st.pending || st.result || st.asking)) st.back();
  }, []);
  useEffect(() => {
    if (!open) return;
    sheet.current?.focus();
    const key = (event: KeyboardEvent) => event.key === 'Escape' && close();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, close]);
  const start = (side: 'long' | 'short') => {
    // Long and Short open the ticket itself: an old outcome or refusal left behind is let go first.
    const st = useExchange.getState();
    if (!BUSY.has(st.phase) && !st.pending && (st.result || st.asking)) st.back();
    setDraft({ side });
    setOpen(true);
  };
  const views: readonly Readonly<{ id: PhoneView; label: string }>[] = [
    { id: 'chart', label: fw.chart },
    { id: 'book', label: fw.book },
    ...(connected
      ? [
          // A phone's five views stand without counts: the lists say how many themselves.
          { id: 'positions' as const, label: fw.positions },
          { id: 'orders' as const, label: fw.orders },
          { id: 'history' as const, label: fw.history },
        ]
      : []),
  ];
  const shown: PhoneView = views.some((one) => one.id === view) ? view : 'chart';
  return (
    <>
      <div className={u.phoneViews}>
        <div className={u.phoneTabs}>
          <Tabs bare fill label={fw.views} value={shown} onChange={onView} items={views} />
        </div>
        {/* The chart stays mounted under the other views: its bars and tools are kept. */}
        <div className={u.phonePane} data-view="chart" hidden={shown !== 'chart'}>
          <FuturesChart phone />
        </div>
        {shown === 'book' ? (
          <div className={cxPane(f.phoneBook)} data-view="book">
            <FuturesBook head={false} onLevel={() => setOpen(true)} />
          </div>
        ) : null}
        {shown === 'positions' || shown === 'orders' || shown === 'history' ? (
          <div className={u.phonePane} data-view={shown}>
            <FuturesUnder tab={shown} onTab={(next) => onView(next)} compact />
          </div>
        ) : null}
      </div>
      <div className={u.barRoom} aria-hidden="true" />
      <div className={u.buyBar}>
        <button type="button" className={u.buyBtn} data-side="buy" onClick={() => start('long')}>
          {fw.long}
        </button>
        <button type="button" className={u.buyBtn} data-side="sell" onClick={() => start('short')}>
          {fw.short}
        </button>
      </div>
      {/* The ticket stays mounted under the sheet, so what the person typed is still there when it opens again. */}
      <div hidden={!open}>
        <div className={u.sheetScrim} onClick={close} aria-hidden="true" />
        <div ref={sheet} tabIndex={-1} className={u.sheet} role="dialog" aria-modal="true" aria-label={fw.ticket}>
          <button type="button" className={u.sheetGrip} aria-label={fw.close} onClick={close} />
          <FuturesTicket />
        </div>
      </div>
    </>
  );
}

const cxPane = (extra: string): string => `${u.phonePane} ${extra}`;
