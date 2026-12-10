'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EARN_OPEN } from '@/city/lib/earn/flag';
import { useEarn } from '@/city/lib/earn/open';
import { pierOf } from '@/city/lib/earn/pier';
import { PIER_MODE } from '@/city/lib/earn/pier-gate';
import { PIER_BUSY, usePier } from '@/city/lib/earn/pier-store';
import { proKnown, proOffered } from '@/city/lib/earn/pro';
import { PRO_BUSY, useProPier } from '@/city/lib/earn/pro-store';
import { useEarnData } from '@/city/lib/earn/store';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { seenHere } from '@/city/lib/trade/ladder-seen';
import { LADDER_BUSY, LADDER_OPEN, useLadder } from '@/city/lib/trade/pro-store';
import { useTrade, type TowerRef } from '@/city/lib/trade/store';
import { useWallet } from '@/city/lib/trade/wallet';
import { pairOf, tickerOf, type ProPoolRow } from '@/lib/pro-pools/model';
import { LadderTicket } from '@/terminal/coin/ladder/LadderTicket';
import { setLimitTab, useLadderHere, useLimitTab } from '@/terminal/coin/ladder/here';
import { Ticket } from '@/terminal/coin/Ticket';
import { OneLine } from '@/terminal/earn/bits';
import { PoolTicket } from '@/terminal/earn/PoolTicket';
import { ProTicket } from '@/terminal/earn/ProTicket';
import { poolRows, proPoolRows, venueSolUsd } from '@/terminal/earn/rows';
import { mayAdd, place, ticketHeld, useTicketHeld } from '@/terminal/earn/ticket';
import { openPanel } from '@/terminal/shell/frame';
import { partOf, useAddressTail, useTabInAddress } from '@/terminal/shell/address';
import { NARROW } from '@/terminal/shell/useNarrow';
import { connectWallet } from '@/terminal/shell/Wallet';
import { StockPoolFacts } from '@/terminal/stocks/StockPoolFacts';
import { TwoCoinTicket } from './two-coin/TwoCoinTicket';
import { DlmmStockTicket } from '@/terminal/stocks/dlmm/DlmmStockTicket';
import { useDlmmStockPool } from '@/terminal/stocks/dlmm/useDlmmStockPool';
import { Action, Icon, Info, Panel, Quiet, QuietLink, Tabs, cx } from '@/terminal/ui';
import { positionAdds, proOffer, ticketTabs, type DeskPool, type TicketTab } from './desk-pool';
import { elsewhereBetter, pctOfBps } from './pool-view';
import type { Read } from './usePro';
import { POOL } from './words';
import { HOLD_REREAD_MS, solPair, useOnePier } from './one-pier';
import { useHarborPool, useOneCoin, useOneZap, usePositionWay, useServedPro } from './position-way';
import s from '@/terminal/coin/ticket.module.css';
import p from './pool.module.css';

/** A wallet is asked for where the person reads it: on a phone the frame's own sheet comes forward first. */
function connect(): void {
  if (window.matchMedia(NARROW).matches) openPanel('sheet');
  connectWallet();
}

/**
 * The pool's ticket, as Meteora lays one beside a pool (Create Position · Limit Order · Swap), on the right
 * of its page: its tabs on top.
 *
 * - **Position** — only where a position opens here (`usePositionWay`): the pool's own form of Earn, DLMM Pro's
 *   (`earn/ProTicket.tsx` — the goals, the person's own shape, an amount in SOL) or DLMM's (`earn/PoolTicket.tsx`); in a
 *   pool of a volatile pair one line says so before the signature. Elsewhere the tab is not there: the
 *   ticket opens on its limits or its swap.
 * - **Limit** — DLMM Pro's own: a limit order resting on one exact price that earns a share of the pool's fee, on the
 *   coin's ladders (`coin/ladder/LadderTicket.tsx`), the bonus over it. Only where the pool is DLMM Pro; where the
 *   coin's ladders rest in another of its pools, the card over them names that pool and its own bonus.
 * - **Swap** — a market buy or sale of the coin, the Spot's own ticket.
 *
 * The tab is the address's `?tab=`: from Earn a pool opens on its position, from the Spot or the DLMM Pro list on its
 * limits. Nothing here signs by itself; each tab is its own flow, unchanged.
 */
export function PoolSide({ pool, coin, usd, pro, onOrders, foot, trade, phone = false }: { pool: DeskPool; coin: TowerRef; usd: number | null; pro: Read<readonly ProPoolRow[]>; onOrders: () => void; foot?: ReactNode; trade: boolean; phone?: boolean }) {
  const w = useWords(POOL);
  const ladderOn = LADDER_OPEN && pool.venue === 'pro';
  const ladder = useLadderHere(ladderOn ? { mint: coin.mint, symbol: coin.symbol } : null);
  // The coin has no pool for a ladder, or its market did not read since the ticket came: no Limit tab. While its market is
  // read the tab stands — a read that failed before it came too: it is read again (`useLadderHere`). The page reads the same
  // before this code is there (`seenOf`): its frame comes as the ticket does.
  const [came] = useState(() => useLadder.getState().market);
  const noLadder = useLadder((st) => st.mint === coin.mint && seenHere(st.market, came) === 'none');
  const harbor = useHarborPool(pool);
  const way = usePositionWay(pool);
  const named = partOf(useAddressTail(), 'tab');
  // A pool of a checked stock takes two coins here, behind its own switch — off, nothing is asked.
  const stock = useDlmmStockPool(pool);
  // A pool that holds nothing yet opens on its first position, not on limits nothing would fill.
  const empty = pool.tvlUsd === 0;
  // While it is not known whether a position opens here, the Position tab stands only where the page would open on it —
  // a pool Earn may add to, a pool that holds nothing, an address that names it — as a waiting box, never a swap a
  // person starts typing in that then jumps away; elsewhere it comes only once it is known to open. The page
  // reads the same before this code is there (`positionAdds`).
  const adds = positionAdds({ way, stock: stock.read !== null, venue: pool.venue, empty, named });
  const { tabs, first } = useMemo(() => ticketTabs({ venue: pool.venue, ladder: trade && ladderOn && !noLadder, trade, adds, empty }), [pool.venue, ladderOn, noLadder, trade, adds, empty]);
  const [tab, setTab] = useState<TicketTab>(first ?? 'swap');
  useTabInAddress(tab, setTab, tabs, first ?? 'swap');
  // A tab the pool no longer offers (the coin turned out to have no ladder) gives way to the first one.
  useEffect(() => {
    if (first && !tabs.includes(tab)) setTab(first);
  }, [tabs, tab, first]);
  // A sentence for the agent that asked for a ladder brings the Limit tab forward — a ladder asked for here, never the
  // Limit tab a coin's own page left on before this one opened (that one is let go as the page opens).
  const asked = useLimitTab((st) => st.mint === coin.mint && st.on);
  const armed = useRef(false);
  useEffect(() => {
    if (armed.current && asked && tabs.includes('limit')) setTab('limit');
  }, [asked, tabs]);
  useEffect(() => {
    setLimitTab(coin.mint, false);
    armed.current = true;
  }, [coin.mint]);
  // While a ladder, a trade or an Earn action is under its signature, the tabs hold.
  const ladderBusy = useLadder((st) => LADDER_BUSY.has(st.phase));
  const tradeBusy = useTrade((st) => st.phase === 'wallet' || st.phase === 'sending');
  const earnBusy = useEarn((st) => st.busy);
  const pick = useCallback(
    (next: TicketTab) => {
      if (ladderBusy || tradeBusy || earnBusy) return;
      setTab(next);
    },
    [ladderBusy, tradeBusy, earnBusy],
  );

  if (!first) return null;
  const items = tabs.map((id) => ({ id, label: id === 'position' ? w.tabPosition : id === 'limit' ? w.tabLimit : w.tabSwap }));
  // Where a position is not open here, its tab leads on with one action: the pool's limit order, else its swap.
  const act = tabs.includes('limit') ? { label: w.goLimit, onClick: () => pick('limit') } : tabs.includes('swap') ? { label: w.goSwap, onClick: () => pick('swap') } : null;
  return (
    // The rows' gap is the column's (`--side-gap`): a short desk closes them a step, so the action stands on the first
    // screen.
    <Panel tone="hi" gap={12} style={SIDE_GAP} label={w.ticket} className={cx(p.side, phone && p.sidePhone, tab === 'swap' && !phone && s.desk)}>
      {tabs.length > 1 ? <Tabs fill label={w.ticket} value={tab} onChange={pick} items={items} /> : null}
      {tab === 'position' ? (
        <>
          {/* A tokenised stock's session stands over every tab of the ticket — the column has no copy of it. */}
          <StockPoolFacts mint={coin.mint} />
          {pool.venue === 'pro' && pool.pro ? (
            <ProPosition row={pool.pro} peek={!phone} act={act} />
          ) : pool.venue === 'damm' ? (
            // DAMM v2 adds and takes out here, not only shows — the pool's own two coins.
            <TwoCoinTicket place={{ venue: 'damm', address: pool.address, stepBps: null }} onConnect={connect} />
          ) : (
            <DlmmPosition pool={pool} harbor={harbor} stock={stock} peek={!phone} />
          )}
        </>
      ) : tab === 'limit' ? (
        <>
          {/* What a limit order earns — and in which pool, where the coin's ladders rest in another of its pools. */}
          {pool.pro ? <BonusCard row={pool.pro} pools={pro} mint={coin.mint} sym={coin.symbol} /> : null}
          <StockPoolFacts mint={coin.mint} />
          {ladder ? <LadderTicket coin={coin} market={ladder} usd={usd} onOrders={onOrders} /> : <div className={p.sideWait} aria-busy="true" />}
        </>
      ) : (
        <>
          <StockPoolFacts mint={coin.mint} />
          <Ticket coin={{ id: coin.mint, symbol: coin.symbol, name: coin.name, icon: coin.icon }} framed={false} desk={!phone} usd={usd} onOrders={onOrders} />
        </>
      )}
      {/* The coin's facts close the column under the swap and the limit order alike: a tall desk's ticket never stands
          over an empty stretch. */}
      {foot && tab !== 'position' ? <div className={p.sideFoot}>{foot}</div> : null}
    </Panel>
  );
}

/** The ticket's rows stand the column's own gap apart: 12 px, a step less on a short desk (`pool.module.css`). */
const SIDE_GAP = { gap: 'var(--side-gap)' } as const;

type Act = Readonly<{ label: string; onClick: () => void }> | null;

/**
 * The quiet line where a position is not open here yet: what stands, and why behind «i»; the pool's page at Meteora, or
 * — on DLMM Pro — one of the city's own pools where a position opens now (`go`); and under it the tab's one
 * action (`act`: the pool's limit order, else its swap), so the column never stands empty.
 */
function Soon({ why, link, go, act }: { why: string; link?: string | null; go?: Readonly<{ href: string; label: string }> | null; act?: Act }) {
  const w = useWords(POOL);
  return (
    <div className={p.soonState}>
      <div className={p.soon} data-pool-soon="">
        <span className={p.soonWords}>
          <b>{w.soon}</b>
          {link ? (
            <a className={p.venueLink} href={link} target="_blank" rel="noopener noreferrer">
              {w.venuePage}
              <Icon name="arrow" size="s" />
            </a>
          ) : go ? (
            <QuietLink href={go.href} size="s">
              {go.label}
            </QuietLink>
          ) : null}
        </span>
        <Info label={w.soon}>{why}</Info>
      </div>
      {act ? (
        <Action onClick={act.onClick} data-pool-soon-act="">
          {act.label}
        </Action>
      ) : null}
    </div>
  );
}

/**
 * A DLMM Pro pool's position: the Earn form on the pier the engine serves — or, where it does not serve this pool yet,
 * «soon» at once (the form filled in and said «soon» only at its end), with the way to one of the city's own
 * pools where a position opens now; a pool without SOL says «soon» alone. In a pool whose coin Earn did not check, one
 * line before the signature says the pair moves.
 */
function ProPosition({ row, peek, act }: { row: ProPoolRow; peek: boolean; act: Act }) {
  const w = useWords(POOL);
  const list = useProPier((st) => st.list);
  const held = useProPier((st) => st.pier?.address ?? null);
  const heldTakes = useProPier((st) => st.pier?.takesDeposits ?? null);
  const phase = useProPier((st) => st.phase);
  const elsewhere = useTicketHeld();
  const harborList = useEarnData((st) => st.piers);
  useEffect(() => {
    void useProPier.getState().loadPiers();
    if (EARN_OPEN) void useEarnData.getState().loadPiers();
  }, []);
  // The list's pier, else this pool's own read one by one — any pool of SOL takes a position, not only the deepest.
  const servedPro = useServedPro(useMemo(() => ({ venue: 'pro' as const, address: row.address, pro: row }), [row]));
  const read = list.status === 'ready' ? servedPro !== 'waiting' : list.status === 'error' || list.status === 'closed';
  const network = list.status === 'ready' ? list.value.network : 'mainnet';
  const served = servedPro === 'waiting' ? null : servedPro;
  const offered = served !== null && proOffered(served, network);
  const offer = proOffer(row, served !== null, offered);
  const pier = offer === 'ticket' ? served : null;
  // Where a position opens now: the first of the city's own pools the terminal offers, other than this one.
  const open = list.status === 'ready' ? (list.value.piers.find((entry) => entry.address !== row.address && proOffered(entry, network)) ?? null) : null;
  // The form stands on the store's card, as Earn's own does — the pier served — and again once an action that landed
  // gives the card back to the list. Never over an action under way elsewhere in Earn: that card is finished there.
  useEffect(() => {
    if (!read || !pier || (held === row.address && heldTakes === pier.takesDeposits)) return;
    // This pool's own outcome stays on its card until it is read («OK», «Check»).
    if (held === row.address && useProPier.getState().outcome) return;
    if (offer === 'ticket' && held !== row.address) {
      place({ kind: 'pro', address: row.address });
      return;
    }
    if (ticketHeld()) return;
    if (useProPier.getState().phase === 'reviewing') useProPier.getState().back();
    if (PRO_BUSY.has(useProPier.getState().phase)) return;
    useProPier.getState().openPier(pier);
  }, [read, pier, held, heldTakes, offer, row.address, elsewhere, phase]);
  const solUsd = harborList.status === 'ready' ? venueSolUsd(harborList.value.pools) : null;

  if (!read) return <div className={p.sideWait} aria-busy="true" />;
  if (offer === 'soon') return <Soon why={w.soonNoSol} act={act} />;
  if (list.status === 'error' && !served) return <Failed onAgain={() => void useProPier.getState().loadPiers()} />;
  if (offer === 'preview') return <Soon why={w.soonPreview} go={open ? { href: `/pool/${open.address}?tab=position`, label: w.firstIn(`${open.x.symbol} · ${open.y.symbol}`) } : null} act={act} />;
  if (!pier) return <Soon why={w.soonEmpty} act={act} />;
  if (held !== row.address) return elsewhere || PRO_BUSY.has(phase) ? <Busy /> : <div className={p.sideWait} aria-busy="true" />;
  // A pair Earn did not check moves: one line before the signature, its why behind «i».
  const risk =
    network === 'devnet' || proKnown(pier) ? null : (
      <OneLine line={w.risk} label={w.risk}>
        <p>{w.riskWhy}</p>
      </OneLine>
    );
  return <ProTicket key={`${row.address}:${offer}`} bare peek={peek} pier={pier} row={proPoolRows([pier], solUsd)[0]!} onConnect={connect} risk={risk} />;
}

/** An action of Earn is under its signature or landed in part: its card is finished there, never covered here. */
function Busy() {
  const w = useWords(POOL);
  return (
    <div className={p.soon} data-pool-busy="">
      <span className={p.soonWords}>
        <b>{w.busy}</b>
      </span>
      <QuietLink href="/earn" size="s">
        {w.busyGo}
      </QuietLink>
    </div>
  );
}

/** The engine's pools did not read: said so, with one quiet «Try again». */
function Failed({ onAgain }: { onAgain: () => void }) {
  const w = useWords(POOL);
  return (
    <div className={p.soon} role="status">
      <span className={p.soonWords}>
        <b>{w.failed}</b>
      </span>
      <Quiet size="s" onClick={onAgain}>
        {w.again}
      </Quiet>
    </div>
  );
}

/**
 * A DLMM pool's position: Earn's own form in any pool of SOL (Earn's list, or the pool read for its page) —
 * a coin of Token-2022 too (the form, with the coin's own fee and its hold said before the signature); a
 * checked stock's pool takes its two coins; elsewhere one quiet line, with the pool's page at Meteora.
 */
function DlmmPosition({ pool, harbor, stock, peek }: { pool: DeskPool; harbor: ReturnType<typeof useHarborPool>; stock: ReturnType<typeof useDlmmStockPool>; peek: boolean }) {
  const w = useWords(POOL);
  const zap = useOneZap(pool.address);
  const coin = useOneCoin(pool.address);
  const one = useOnePier((st) => st.byAddress[pool.address] ?? null);
  const list = useEarnData((st) => st.piers);
  const owner = useWallet((st) => st.connection?.address ?? null);
  const states = usePier((st) => st.states);
  const placed = usePier((st) => st.pool?.address ?? null);
  const phase = usePier((st) => st.phase);
  const elsewhere = useTicketHeld();
  useEffect(() => {
    if (owner && EARN_OPEN && PIER_MODE !== 'closed') void usePier.getState().loadStates(owner);
  }, [owner]);
  // A coin that holds new money back is asked again while the page stands — a pause lifted opens the form by itself.
  const coinHolds = coin?.hold != null;
  useEffect(() => {
    if (!coinHolds) return;
    const timer = setInterval(() => void useOnePier.getState().reread(pool.address), HOLD_REREAD_MS);
    return () => clearInterval(timer);
  }, [coinHolds, pool.address]);
  // The form stands on the pool's own flow, as Earn's does — and again once an action that landed gives it back.
  useEffect(() => {
    if (harbor && placed !== harbor.address) place({ kind: 'pool', address: harbor.address });
  }, [harbor, placed, elsewhere, phase]);
  const pier = useMemo(() => (harbor ? pierOf(harbor) : null), [harbor]);
  // A stock's pool takes its two coins, as it did; any other coin of Token-2022 takes the form from SOL.
  if (zap === 'token-2022') {
    if (stock.read) return <DlmmStockTicket read={stock.read} onConnect={connect} head={false} />;
    if (stock.waiting) return <div className={p.sideWait} aria-busy="true" />;
  }
  if (!harbor || !pier) {
    // The exchange's state stands over the tab already (`StockPoolFacts` above): the ticket draws no second copy.
    if (stock.read) return <DlmmStockTicket read={stock.read} onConnect={connect} head={false} />;
    const oneWaits = EARN_OPEN && solPair(pool) && (one === null || one.status === 'loading');
    const waiting = (EARN_OPEN && (list.status === 'idle' || list.status === 'loading')) || oneWaits || stock.waiting;
    if (waiting) return <div className={p.sideWait} aria-busy="true" />;
    // Any other DLMM pool — without SOL, or one Earn's flow does not read — takes its own two coins here.
    return <TwoCoinTicket place={{ venue: 'dlmm', address: pool.address, stepBps: pool.stepBps }} onConnect={connect} />;
  }
  if (placed !== harbor.address) return elsewhere || PIER_BUSY.has(phase) ? <Busy /> : <div className={p.sideWait} aria-busy="true" />;
  // Who may add here: the city's own switch, and this wallet's word from the engine — as on Earn.
  const mine = owner && states?.owner === owner ? states.value : null;
  const addOpen = mayAdd(PIER_MODE, mine?.add === 'on') && !(mine !== null && mine.add !== 'on' && !mine.stopped && mine.exit !== 'on');
  // A pair Earn did not check moves: one line before the signature.
  const risk =
    pier.pair === 'other' ? (
      <OneLine line={w.risk} label={w.risk}>
        <p>{w.riskWhyDlmm}</p>
        {/* A coin whose issuer keeps a right over it — said where the person reads the risk. */}
        {coin?.issuer ? <p>{w.riskIssuer}</p> : null}
      </OneLine>
    ) : null;
  return <PoolTicket key={harbor.address} bare peek={peek} pier={pier} row={poolRows([harbor])[0]!} addOpen={addOpen} onConnect={connect} risk={risk} coin={coin} />;
}

/**
 * Over the ladder: what a limit order earns — Meteora DLMM Pro's own feature, which Meteora's own pages do not offer
 * people yet — in one figure, with how it works behind «i»; a pool whose bonus rounds to nothing says none. The ladder
 * rests in the coin's own pool for it (`/api/v1/ladders/market`): where that is another pool of the coin, the card names
 * that pool, its fee and its bonus — the figures the ticket under it counts by — and leads there (JitoSOL/SOL
 * 0.01 % showed «Bonus +0.016 %», the 0.04 % pool's, under a head that said +0.004 %).
 */
export function BonusCard({ row, pools, mint, sym }: { row: ProPoolRow; pools: Read<readonly ProPoolRow[]>; mint: string; sym: string }) {
  const w = useWords(POOL);
  const lang = useLang();
  // The ladder's own market names its pool, that pool's fee and its bonus (`lib/pro-limits/service.ts`: `feeBps` the
  // pool's fee now, `ownerBps` the list's bonus) — the figures the ticket under the card counts by, from the moment
  // the market reads; the list of pools, where it is read, gives the fee as the list says it.
  const ladder = useLadder((st) => (st.mint === mint && st.market.status === 'ready' && st.market.value ? st.market.value : null));
  // Nothing while the coin's ladder market is read: a figure of this pool's that turns into another pool's, or a card that
  // comes late and pushes the ladder down, is worse than a card that comes once. A read that failed is read again as the
  // ticket shows it: nothing on it either — the card stood one frame over the Limit tab's wait (+74 px), then
  // went as the read started again. One that fails again takes the Limit tab, and the card with it.
  const reading = useLadder((st) => st.mint !== mint || st.market.status !== 'ready');
  const elsewhere = ladder !== null && ladder.pool !== row.address;
  const ladderPool = ladder?.pool ?? null;
  const there = elsewhere && pools.status === 'ready' ? (pools.value.find((entry) => entry.address === ladderPool) ?? null) : null;
  const bonusBps = elsewhere ? ladder!.bonus.ownerBps : row.bonusBps;
  if (reading || (!elsewhere && bonusBps < 1)) return null;
  const pct = (bps: number) => digits(pctOfBps(bps), lang);
  if (!elsewhere) {
    return (
      <div className={p.bonus} data-pool-bonus="">
        <span className={p.bonusBig}>{`+${pct(bonusBps)}`}</span>
        <span className={p.bonusWords}>
          <b>{w.bonusTitle}</b>
        </span>
        <Info label={w.bonusTitle}>{w.bonusWhy}</Info>
      </div>
    );
  }
  // The way to that pool only where it pays more than this one; a
  // card that called people into a pool with a smaller bonus, and took the height of the form, was a defect.
  // The pool is named by its pair where its pair is not this page's (MET's ladder in MET · USDC on MET · SOL's page), by
  // its fee alone where it is the same pair.
  const otherPair = there !== null && pairOf(there).quote.mint !== pairOf(row).quote.mint ? `${tickerOf(pairOf(there).coin)} · ${tickerOf(pairOf(there).quote)} ` : '';
  const fee = pct(there?.fee.totalBps ?? ladder!.bonus.feeBps);
  const better = elsewhereBetter(bonusBps, row.bonusBps);
  return (
    <div className={p.bonus} data-pool-bonus="" data-elsewhere="" data-better={better || undefined}>
      <span className={p.bonusLine}>
        <b className={p.bonusSmall}>{`+${pct(bonusBps)}`}</b>
        <span>{w.bonusIn(`${otherPair}${fee}`)}</span>
      </span>
      {better ? (
        <QuietLink href={`/pool/${ladderPool}?tab=limit`} size="s">
          {w.elsewhereGo}
        </QuietLink>
      ) : null}
      <Info label={w.bonusTitle}>
        <span className={p.facts}>
          <b>{w.elsewhereIn(sym, otherPair, fee)}</b>
          <span>{w.bonusWhy}</span>
        </span>
      </Info>
    </div>
  );
}
