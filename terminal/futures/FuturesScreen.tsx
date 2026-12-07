'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BUSY, currentMarket, useExchange } from '@/city/lib/exchange/store';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { dayChange, symbolKey, tickUsd, type FuturesMarket } from '@/lib/phoenix/market-data';
import { useAskHere } from '@/terminal/shell/useAskHere';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { CoinLogo, Desk, DeskReset, Page, Tabs, changeText, changeTone, deskStyles as k, getDeskMemory, priceText, setDeskFolded } from '@/terminal/ui';
import { DESK } from '@/terminal/coin/desk-words';
import { AccountLine, useLineKind } from './AccountLine';
import { FuturesBook } from './FuturesBook';
import { FuturesHead } from './FuturesHead';
import { FuturesTicket } from './FuturesTicket';
import { FuturesUnder, type UnderTab } from './FuturesUnder';
import { FuturesViews } from './FuturesViews';
import { DeskAside } from './today/DeskAside';
import { draftOf, dropFill, forgetOrigin, noteOrigin, orderOf, refuseFill, takeFill, useTicketFill } from './prefill';
import { DEFAULT_MARKET, futuresHref, marketLogo } from './market';
import { wantFloor } from './hedge/floor';
import { floorAsked, withoutFloor } from './hedge/floor-link';
import { useFloor } from './hedge/floor-store';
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
  useAskHere((ask) => {
    const perp = readPerp(ask.said);
    // «… підлога 58», «floor at 58»: the market at that line first, while it fits; any other sentence names none.
    if (perp) wantFloor(perp.floor?.line ? { line: perp.floor.line } : null);
    setSaid(perp);
  });

  // A perp with a floor by address — `?side=long&floor=1`, or `&floor=<market>` for that market while it fits: the ticket
  // fills as a sentence would, on a market order with «With a floor» on. The parts are read once and taken out of the
  // address, so a reload or a shared link of the page asks nothing again.
  useEffect(() => {
    const asked = floorAsked(window.location.search);
    if (!asked || !symbol) return;
    const href = withoutFloor(window.location.href);
    // `null` lets the router take the address in as its own.
    if (href !== window.location.href) window.history.replaceState(null, '', href);
    wantFloor(asked.market ? { market: asked.market } : null);
    setSaid({ side: asked.side ?? useExchange.getState().draft.side ?? 'long', symbol, leverage: null, usd: null, floor: { line: null } });
  }, [symbol]);
  // The screen left: the floor it was asked for goes with it; the switch stays as the person set it.
  useEffect(
    () => () => {
      wantFloor(null);
      useFloor.getState().ask(null);
    },
    [],
  );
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
    forgetOrigin();
    // «… with a floor» on a market order: the switch turned on for this market's ticket; the ticket counts the floor itself
    // and says in one line when no market stands for one now. Anything else said lets an earlier ask go.
    useFloor.getState().ask(said.floor && !said.scale ? market.symbol : null);
    if (said.scale) {
      st.setDraft({
        side: said.side,
        type: 'scale',
        ...(said.leverage ? { leverage: said.leverage } : {}),
        scaleFrom: said.scale.from ?? '',
        scaleTo: said.scale.to ?? '',
        ...(said.scale.count ? { scaleCount: said.scale.count } : {}),
        scaleShape: said.scale.shape,
        scaleReduceOnly: said.scale.reduceOnly,
      });
      const size = said.scale.reduceOnly || said.leverage === null ? said.usd : sizeFor(said, useExchange.getState().draft.leverage);
      if (size) useExchange.getState().setDraft({ size: { kind: 'usd', text: size } });
    } else {
      st.setDraft({ side: said.side, type: 'market', ...(said.leverage ? { leverage: said.leverage } : {}) });
      const size = sizeFor(said, useExchange.getState().draft.leverage);
      if (size) useExchange.getState().setDraft({ size: { kind: 'usd', text: size } });
      // «стоп −5 %», «тейк +10 %»: prices at the mark the ticket stands at, on the whole position.
      const legs = legsFor(said, market.markPrice);
      if (legs.sl !== null || legs.tp !== null) {
        const tick = tickUsd(market);
        useExchange.getState().setDraft({ tpsl: true, tp: legs.tp !== null ? tickText(legs.tp, tick) : '', sl: legs.sl !== null ? tickText(legs.sl, tick) : '', tpPercent: 100, slPercent: 100 });
      }
    }
    setFilled((n) => n + 1);
  }, [said, standing, standingListed, listed]);

  // A plan handed from «Today»: the market's ticket filled once that market stands — the order decided here, from the
  // price that stands now (`orderOf`): a market order in the plan's zone, a limit at its edge past it, nothing when the
  // plan is old or the price went toward its stop. A fill the desk cannot take at once is dropped with one line said,
  // never kept for a later visit. The person reads the ticket and signs or not; nothing is sent here.
  const fill = useTicketFill((st) => st.fill);
  useEffect(() => {
    if (!fill) return;
    const st = useExchange.getState();
    const market = currentMarket(st);
    if (!market || symbolKey(market.symbol) !== symbolKey(fill.symbol)) {
      if (st.markets.status === 'ready' && st.symbol && symbolKey(st.symbol) !== symbolKey(fill.symbol)) dropFill();
      return;
    }
    if (BUSY.has(st.phase)) {
      refuseFill(market.symbol, { kind: 'busy' });
      return;
    }
    const taken = takeFill(market.symbol);
    if (!taken) return;
    const tick = tickUsd(market);
    const order = orderOf(taken, market.markPrice, Date.now(), tick === null ? 0 : tick / 2);
    if (order.kind !== 'order') {
      refuseFill(market.symbol, order);
      return;
    }
    if (!st.pending && (st.result || st.asking)) st.back();
    st.setDraft(draftOf(taken, order, tick));
    noteOrigin(taken);
    setFilled((n) => n + 1);
  }, [fill, standing, standingListed, listed]);

  // A tab picked on a folded bottom panel opens it.
  const pickTab = useCallback((next: UnderTab) => {
    setTab(next);
    if (getDeskMemory('futures').folded.bottom) setDeskFolded('futures', 'bottom', false);
  }, []);

  return (
    <Page kind="desk" data-futures="">
      {/* One switch for the shelf's views: on a desk in the head's own row, on a phone a row over it. */}
      {narrow ? (
        <FuturesViews>
          <DeskAside />
        </FuturesViews>
      ) : null}
      <FuturesHead views={narrow ? undefined : <FuturesViews inHead />} reset={narrow ? undefined : <DeskReset screen="futures" desktopOnly />} />
      {narrow ? (
        <PhoneDesk view={view} onView={setView} connected={connected} filled={filled} />
      ) : (
        <Desk
          screen="futures"
          lead={<FuturesWatchlist title={d.market} />}
          leadLabel={d.market}
          chart={<FuturesChart />}
          tape={<FuturesBook />}
          ticket={
            <div className={u.ticketCol}>
              <FuturesTicket desk />
            </div>
          }
          ticketLabel={fw.ticket}
          bottom={<FuturesUnder tab={!wide || tab !== 'book' ? tab : 'positions'} onTab={pickTab} book={!wide} side={<DeskAside />} />}
          head="one"
          tapeLabel={fw.book}
          bottomLabel={connected ? fw.under : d.market}
          onWide={setWide}
        />
      )}
    </Page>
  );
}

function FuturesWatchlist({ title }: { title: string }) {
  const lang = useLang();
  const active = useExchange((st) => st.symbol);
  const markets = useExchange((st) => st.markets.value?.markets ?? null);
  const list = useMemo(
    () => (markets ?? []).filter((m): m is FuturesMarket & { markPrice: number } => m.markPrice !== null && m.markPrice > 0),
    [markets],
  );
  return (
    <>
      <div className={k.watchHead}>{title}</div>
      <div className={k.watchList}>
        {list.map((m) => {
          const on = active !== null && symbolKey(active) === symbolKey(m.symbol);
          const rawChg = dayChange(m);
          const chg = typeof rawChg === 'number' && Number.isFinite(rawChg) ? rawChg : null;
          return (
            <Link key={m.symbol} href={futuresHref(m.symbol)} className={k.watchRow} aria-current={on ? 'page' : undefined}>
              <span className={k.watchLeft}>
                <CoinLogo src={marketLogo(m.symbol)} symbol={m.symbol} size="s" />
                <span className={k.watchSym}>{`${m.symbol}-PERP`}</span>
              </span>
              <span className={k.watchRight}>
                <span className={k.watchPrice}>{priceText(m.markPrice, lang)}</span>
                <span className={k.watchChg} data-tone={chg !== null ? changeTone(chg) : undefined}>
                  {chg !== null ? changeText(chg, lang) : '—'}
                </span>
              </span>
            </Link>
          );
        })}
      </div>
    </>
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
  const line = useLineKind();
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
            {/* The phone's agent stands on its Agents tab: the compact lists name no tab of their own. */}
            <FuturesUnder tab={shown} onTab={(next) => next !== 'agent' && onView(next)} compact />
          </div>
        ) : null}
      </div>
      {/* The account rides over Long and Short: what is free and the two moves of USDC, from any view. */}
      <div className={u.barRoom} data-quick={line ? '' : undefined} aria-hidden="true" />
      <div className={u.buyBar}>
        <AccountLine onMoney={() => setOpen(true)} />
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
