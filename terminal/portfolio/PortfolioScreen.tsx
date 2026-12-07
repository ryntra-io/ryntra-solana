'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { flowLive } from '@/city/lib/money/flag';
import { useMoney } from '@/city/lib/money/open';
import { useMoneyStore } from '@/city/lib/money/store';
import { useTrade, type CoinRef } from '@/city/lib/trade/store';
import { useWallet } from '@/city/lib/trade/wallet';
import { ticketFree } from '@/terminal/coin/ticket-rules';
import { forwardOf, moneyHref } from '@/terminal/money/money-view';
import { sumText } from '@/terminal/earn/rows';
import { partOf, useAddressTail } from '@/terminal/shell/address';
import { openPanel } from '@/terminal/shell/frame';
import { useAskHere } from '@/terminal/shell/useAskHere';
import { NARROW, useNarrow } from '@/terminal/shell/useNarrow';
import { connectWallet } from '@/terminal/shell/Wallet';
import { coinHref } from '@/terminal/shell/shelves';
import { SHELF_WORDS } from '@/terminal/shell/words';
import { Recent } from '@/terminal/swap/Recent';
import { turnMoney as showMoney } from '@/terminal/swap/state';
import { ExplainBox, ExplainButton } from '@/terminal/coin/parts';
import { Action, ActionBody, Chip, CoinLogo, Icon, Kick, Page, PageHead, Panel, Quiet, QuietLink, privateModeOpen, usePrivateMode } from '@/terminal/ui';
import { ActPanel, ActSheet } from './Acts';
import { AgentsAsk, useAgentsAsk } from './AgentsAsk';
import { addressOf, collectable, exitLines, exitable, mintOf, primaryOf, shortAddress, type ActionId } from './all-view';
import { ALL } from './all-words';
import { cleanBusy, followClean, settleClean, useClean } from './clean';
import { counts, estimateSol, riskMap, solFigure } from './clean-view';
import { CLEAN } from './clean-words';
import { exitBusy, followExit, openExit, settleExit, useExit } from './exit';
import { Glyph } from './glyphs';
import { Groups, type CoinAsk } from './Groups';
import { AddressField, Bones, Welcome } from './Lookup';
import { mayClose, unitsFigure } from './portfolio-view';
import { PrivatePanel } from './Private';
import { PnlPanel } from './pnl/PnlPanel';
import { JournalDoor } from '@/terminal/futures/journal/JournalDoor';
import { StockOpenOrders } from '@/terminal/stocks/orders/StockOpenOrders';
import { setAct, setWatch, usePortfolioScreen, type Act } from './state';
import { ActionBar, ThumbBar, TotalPanel, type Offer } from './Summary';
import { useAgentsHeld } from './useAgentsHeld';
import { useAll } from './useAll';
import { PORTFOLIO } from './words';
import a from './all.module.css';

/** After a trade or a transfer lands, the wallet's coins are read again — and once more for a network that lags. */
const AFTER_MS = [1_500, 7_000] as const;

/** Whether the panel in front may close now: never while money is mid-way. */
function closable(act: Act | null): boolean {
  if (!act) return true;
  if (act.kind === 'clean') return !cleanBusy();
  if (act.kind === 'exit') return !exitBusy();
  const card = useTrade.getState();
  return mayClose({ trade: act.kind === 'trade', phase: card.phase, held: card.held, moneyBusy: useMoney.getState().busy });
}

/** What a panel leaves behind as it goes: a clean and an exit forget their result. */
function settle(act: Act | null): void {
  if (act?.kind === 'clean') settleClean();
  if (act?.kind === 'exit') settleExit();
}

function closeAct(): void {
  const act = usePortfolioScreen.getState().act;
  if (!act || !closable(act)) return;
  settle(act);
  setAct(null);
}

/**
 * The trade card on a coin and a side, by the card's own rules: on the coin it already stands on the side only switches;
 * on another coin it opens there — never over a trade still under way. The ticket then shows the card as it is.
 */
function pickTrade(coin: CoinRef, side: 'buy' | 'sell'): void {
  const card = useTrade.getState();
  if (card.open && card.tower?.mint === coin.id && card.view === 'spot') card.setSide(side);
  else if (ticketFree(card)) card.openFor(coin, side, { view: 'spot' });
}

/** The panel's place on a desk, brought into view as it opens. */
const ACT_ID = 'portfolio-act';

/** How long «sell everything» said waits for the wallet's coins to be read. */
const EXIT_SAID_MS = 60_000;

/**
 * The Portfolio — «Everything in Solana»: whatever a wallet holds across Solana, in one place. Without a wallet the
 * screen takes an address and shows it read only; with one it acts: the total with its parts, three actions on top —
 * «Collect fees», «Exit everything», «Clean wallet», one of them amber — and the groups under them: pools, staking,
 * deposits and loans, the agents, the coins, the dust. Every figure is the engine's read (`GET /api/v1/portfolio`);
 * every trade, transfer, clean and exit is the engine's own logic, as it is. On a phone the same blocks stand one under
 * another, the actions in the thumb's reach, and a panel is a sheet.
 */
export function PortfolioScreen() {
  const narrow = useNarrow();
  const w = useWords(ALL);
  const m = useWords(PORTFOLIO);
  const c = useWords(CLEAN);
  const names = useWords(SHELF_WORDS);
  const lang = useLang();
  const owner = useWallet((st) => st.connection?.address ?? null);
  const [privateMode] = usePrivateMode();
  const watch = usePortfolioScreen((st) => st.watch);
  const act = usePortfolioScreen((st) => st.act);
  const busy = useMoney((st) => st.busy);
  // Where a trade on the ticket stands: a panel that waited on it goes once it ends.
  const cardPhase = useTrade((st) => st.phase);
  const cardHeld = useTrade((st) => st.held);
  const address = watch ?? owner;
  const own = owner !== null && address === owner;
  const deposit = flowLive('deposit');
  const sends = flowLive('send');
  const recent = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);

  const agents = useAgentsHeld(own ? owner : null);
  const data = useAll(address, agents.usd);
  // A new device: the engine shows the wallet's agents only once the wallet is proven — one quiet way to do it.
  const ask = useAgentsAsk(own ? owner : null, agents.rows.length);
  const askRow = ask.shown ? <AgentsAsk said={ask.said} onShow={ask.show} onHide={ask.hide} /> : null;
  const cleanRead = useClean((st) => (address && st.owner === address ? st.read : null));
  const cleanChoice = useClean((st) => st.choice);
  const cleanDone = useClean((st) => st.phase === 'done');
  const door = useExit((st) => st.door);
  const unrouted = useExit((st) => st.unrouted);
  const exitLanded = useExit((st) => st.landed);

  // A link that carries an address opens on it; the address on screen stays in the link, so it can be shared — and
  // reloaded: the menu's «Positions» and «History» lead within the page by addresses that carry no wallet
  // (`/portfolio#history`), and the wallet looked at is written back into them (QA 19.11, B-19).
  const tail = useAddressTail();
  const linked = useRef(false);
  const lastWatch = useRef(watch);
  useEffect(() => {
    const url = new URL(window.location.href);
    const asked = addressOf(url.searchParams.get('owner') ?? '');
    const moved = lastWatch.current !== watch;
    lastWatch.current = watch;
    if (!linked.current) {
      linked.current = true;
      if (asked && asked !== usePortfolioScreen.getState().watch) {
        setWatch(asked);
        return;
      }
    } else if (!moved && asked && asked !== watch) {
      // The address was led to another wallet while the screen stood: the link wins.
      setWatch(asked);
      return;
    }
    if ((url.searchParams.get('owner') ?? null) === watch) return;
    if (watch) url.searchParams.set('owner', watch);
    else url.searchParams.delete('owner');
    window.history.replaceState(window.history.state, '', url);
  }, [watch, tail]);
  // The person's own address, looked at: it is simply their wallet.
  useEffect(() => {
    if (watch && watch === owner) setWatch(null);
  }, [watch, owner]);

  // The money logic follows the connected wallet; the clean's read and the exit's door follow the wallet on screen.
  useEffect(() => useMoneyStore.getState().follow(owner), [owner]);
  const cleanSigning = useClean((st) => st.phase === 'signing' || st.phase === 'sending');
  const exitSigning = useExit((st) => st.phase === 'signing' || st.phase === 'sending');
  // A signature under way keeps its wallet; the stores follow the wallet on screen again once it ends.
  useEffect(() => followClean(address), [address, cleanSigning]);
  useEffect(() => followExit(address), [address, exitSigning]);
  // Another wallet on screen, or none: the panel of the last one goes.
  const shownFor = useRef(address);
  useEffect(() => {
    if (shownFor.current === address || !closable(usePortfolioScreen.getState().act)) return;
    shownFor.current = address;
    closeAct();
  }, [address, cleanSigning, exitSigning, busy, cardPhase, cardHeld]);
  // Leaving the screen: the panel goes with it — the ticket lets its card go, never under a signature.
  useEffect(
    () => () => {
      settle(usePortfolioScreen.getState().act);
      usePortfolioScreen.setState({ act: null });
    },
    [],
  );
  // What ends on this screen — a trade, a transfer, a bridge, a clean, an exit — shows in the groups and in «Recent» at once.
  const landed = data.landed;
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = () => {
      landed();
      void useMoneyStore.getState().readActivity();
      useWallet.getState().refreshHoldings(AFTER_MS);
      for (const ms of AFTER_MS) timers.push(setTimeout(() => useMoneyStore.getState().readWallet(), ms));
    };
    const offTrade = useTrade.subscribe((card, before) => {
      if (card.phase !== before.phase && card.phase === 'done') after();
    });
    const offMoney = useMoneyStore.subscribe((now, before) => {
      if ((now.send.settled && !before.send.settled) || (now.bridge.receipt && !before.bridge.receipt)) after();
    });
    return () => {
      offTrade();
      offMoney();
      timers.forEach(clearTimeout);
    };
  }, [landed]);
  const seen = useRef({ clean: cleanDone, exits: exitLanded });
  useEffect(() => {
    const was = seen.current;
    seen.current = { clean: cleanDone, exits: exitLanded };
    if ((cleanDone && !was.clean) || exitLanded > was.exits) landed();
  }, [cleanDone, exitLanded, landed]);

  const open = useCallback((next: Act) => {
    const now = usePortfolioScreen.getState().act;
    if (now && !closable(now)) return;
    if (next.kind === 'trade') pickTrade(next.coin, next.side);
    else if (next.kind === 'topUp') showMoney('bridge', 'in');
    if (now?.kind === 'clean' && next.kind !== 'clean') settleClean();
    setAct(next);
    // A desk shows the panel beside the groups: it is brought into view.
    if (!window.matchMedia(NARROW).matches) requestAnimationFrame(() => document.getElementById(ACT_ID)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }, []);
  const router = useRouter();
  // With no deposit from another network, «Top up» is the wallet's own address — the «Receive» of «Money».
  const topUp = useCallback(() => (deposit ? open({ kind: 'topUp' }) : router.push(moneyHref('receive', sends))), [open, deposit, router, sends]);
  const trade = useCallback((coin: CoinAsk, side: 'buy' | 'sell') => open({ kind: 'trade', coin: { id: coin.mint, symbol: coin.symbol, name: coin.name, icon: coin.icon }, side }), [open]);
  const connect = useCallback(() => {
    // A phone's wallet lives in the frame's own sheet.
    if (window.matchMedia(NARROW).matches) openPanel('sheet');
    connectWallet();
  }, []);
  useMoneyForward(act, sends);
  const groups = data.groups;
  /** The exit's panel: for everything, or — from a row — with only that row switched on. */
  const exit = useCallback(
    (mode: 'exit' | 'collect', only: string | null = null) => {
      const now = usePortfolioScreen.getState().act;
      if (now && !closable(now)) return;
      openExit(mode, only);
      open({ kind: 'exit' });
    },
    [open],
  );

  // «sell everything», «exit everything» — «Exit everything» opens once the wallet's coins to sell are read; the
  // person reads what goes and signs there. No wallet, or nothing to sell: the page from the top, its «Connect wallet».
  // The sentence holds for a minute: a wallet connected long after never opens a panel by itself.
  const [exitSaid, setExitSaid] = useState<number | null>(null);

  // A sentence for the agent that leads here: the portfolio from the top, or the recent activity.
  useAskHere((ask) => {
    if (ask.intent?.kind === 'exit') {
      setExitSaid(Date.now());
      requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      return;
    }
    if (ask.command.kind !== 'money') return;
    const place = ask.command.place === 'activity' ? recent.current : top.current;
    requestAnimationFrame(() => place?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  });

  const risk = useMemo(() => riskMap(cleanRead), [cleanRead]);
  const solUsd = data.answer?.solUsd ?? null;

  // The three actions, each with what it gives this wallet now.
  const collect = useMemo(() => collectable(groups), [groups]);
  // «Exit everything» stands only where there is something to sell: a coin Jupiter carries no route for is not counted.
  const exits = useMemo(() => exitLines(groups, unrouted).filter(exitable).length, [groups, unrouted]);
  useEffect(() => {
    if (exitSaid === null || !own || !exits || !door.canExit) return;
    setExitSaid(null);
    if (Date.now() - exitSaid < EXIT_SAID_MS) exit('exit');
  }, [exitSaid, own, exits, door.canExit, exit]);
  const cleanSol = cleanRead?.canClean ? estimateSol(cleanRead, cleanChoice) : null;
  const dustCount = groups.find((group) => group.id === 'dust')?.count ?? 0;
  const offers = useMemo(() => {
    const out: Offer[] = [];
    // A wallet only looked at offers nothing to do: its actions are its owner's (QA 19.11, eyes 27). What it holds and
    // what is still to collect stand in its total; the one way in is «Connect wallet» at the page's head.
    if (!own) return out;
    if (collect.rows.length) out.push({ id: 'collect', glyph: 'collect', title: w.collectTitle, fact: w.collectFact(sumText(collect.usd, lang), collect.rows.length), word: w.collect, open: door.canCollect, onPress: () => exit('collect') });
    if (exits) out.push({ id: 'exit', glyph: 'exit', title: w.exitTitle, fact: w.exitFact(exits), word: w.exitRow, open: door.canExit, onPress: () => exit('exit') });
    if (cleanRead && cleanSol !== null) {
      const n = counts(cleanRead, cleanChoice);
      // The figure first, as the other two actions say theirs: what comes back, then what it takes — out of the dust
      // group's own count where the clean leaves some of it, so the two numbers read as one (QA 19.11, eyes 28).
      out.push({ id: 'clean', glyph: 'sweep', title: c.title, fact: w.cleanFact(digits(solFigure(cleanSol), lang), n.coins, n.accounts, dustCount > n.coins ? dustCount : null), word: c.clean, open: true, onPress: () => open({ kind: 'clean' }) });
    }
    return out;
  }, [own, collect, exits, cleanRead, cleanSol, cleanChoice, dustCount, door, w, c, lang, exit, open]);
  const primary = primaryOf({ own, collectUsd: door.canCollect && collect.rows.length ? collect.usd : null, cleanUsd: cleanSol !== null ? (solUsd ? cleanSol * solUsd : 0.01) : null });
  // The panel in front carries the amber action; the bar is quiet while one is open.
  const barPrimary: ActionId | null = act === null && (primary === 'collect' || primary === 'clean') ? primary : null;

  const traded = act?.kind === 'trade' ? groups.filter((group) => group.id === 'coins' || group.id === 'dust').flatMap((group) => group.rows).find((row) => mintOf(row.position) === act.coin.id) : undefined;
  const price = { usd: traded?.price ?? null, dayPct: act?.kind === 'trade' ? (data.coin(act.coin.id)?.dayPct ?? null) : null };
  const panel = act ? <ActPanel act={act} data={data} onClose={closeAct} onTopUp={topUp} price={price} /> : null;
  const held = data.read === 'ready' && data.sum !== null && !data.sum.empty;
  const money = own && held ? <MoneyActions amber={act === null && primary === 'topUp'} sends={sends} busy={busy} onTopUp={topUp} /> : null;
  // While the terminal is private (the header's shield), the private balance — its sum and its coins
  // — is the page's first block, and the open wallet's total, actions and groups stand under it; public, it keeps its
  // place beside or under the money. Only on the person's own wallet and with the wallet's read, as before: one place
  // for it on the page, so its form is never drawn anew under the person's hand when the read lands.
  const lead = own && privateModeOpen() && privateMode === 'private';
  const pocket = own ? <PrivatePanel answer={data.answer} fact={data.fact} lead={lead} /> : null;
  const first = lead ? pocket : null;
  const history = <History own={own} address={address} place={recent} />;
  // A cabinet (one system of widths, 29.11 — the money on the form's 720 with the screen empty around it, «курник»): the
  // money's total, actions and tables keep one wide main column that never moves, and on a desk the side column beside
  // it is never empty — the panel the person opened on top, the recent activity and the private balance under it, as
  // the Swap keeps its «Recent». The private balance comes with the wallet's read. A narrow desk and a phone keep them
  // at the foot, under the lists; there the menu's «History» (`#history`) finds its place once the page above it stands
  // (`usePlaceOnArrival`), so it comes with the read too.
  const ready = data.read === 'ready';
  const side = narrow ? null : (
    <>
      {panel ? <div id={ACT_ID}>{panel}</div> : null}
      {history}
      {ready && !lead ? pocket : null}
    </>
  );
  const foot = narrow ? (
    <>
      {history}
      {lead ? null : pocket}
    </>
  ) : null;

  // One page for every section: the name and the wallet shown at the head, another wallet's address and the
  // money's own actions on the right; then the total, the three actions and the groups in the action column, and in the
  // side column the panel the person opened — or the private balance and the recent activity.
  const whose = watch ? (
    <span className={a.whose}>
      <span className={a.whoseAddress} translate="no" title={watch}>
        {shortAddress(watch)}
      </span>
      <Chip>{w.viewOnly}</Chip>
      <Quiet size="s" aria-label={w.closeWatch} onClick={() => setWatch(null)}>
        <Icon name="close" size="s" />
      </Quiet>
    </span>
  ) : null;
  // Another wallet looked at with none connected: the screen's one amber action, «Connect wallet», stands at the head
  // beside the address field — where the wallet's own money actions stand — never under actions it cannot take.
  const connectHead =
    watch && owner === null ? (
      <Action size="m" full={false} className={a.headAct} onClick={connect}>
        {w.connect}
      </Action>
    ) : null;
  const deskMark =
    address || money ? (
      <>
        {address ? <AddressField small onShow={setWatch} /> : null}
        {money}
        {connectHead}
      </>
    ) : null;

  return (
    <Page kind="cabinet">
      <div ref={top}>
        <PageHead title={names.portfolio} tabs={whose ?? (own && owner ? <WalletChip address={owner} /> : null)} mark={deskMark} />
      </div>
      {/* A phone: the page's head shows no mark — the address field stands right under it and, for a wallet only looked
          at with none connected, the one way in beside it: in its place, never a band over the tabs (eyes 20.11, 84). */}
      {address ? (
        <div className={`${a.phoneOnly} ${a.phoneLead}`}>
          <AddressField small onShow={setWatch} />
          {watch && owner === null ? <ThumbBar offers={offers} primary={null} busy={busy} connect={connect} /> : null}
        </div>
      ) : null}

      {!address ? (
        // The way in stands where the total will — the main column — and the history's place beside it, as a wallet
        // shows them: the field is never stretched across the whole cabinet (one system of widths, 29.11). The same on the
        // server's paint and after it, on a phone too (under the way in), so nothing leaves the first frame.
        <ActionBody side={narrow ? history : side} sideLabel={m.recent}>
          <Welcome onShow={setWatch} onConnect={connect} />
        </ActionBody>
      ) : data.read === 'reading' ? (
        <ActionBody side={side} sideLabel={m.recent}>
          <Bones label={w.reading} busy />
        </ActionBody>
      ) : data.read === 'failed' ? (
        <ActionBody side={side} sideLabel={m.recent}>
          {/* Where the total would stand: its name, what went wrong in the flare's colour in place of the figure, and a
              quiet «Try again» under it — the same form in both languages, whatever the line's length (eyes 20.11, 89). */}
          <Panel pad="l" gap={12} edge label={w.unread} className={a.failed}>
            <Kick>{w.total}</Kick>
            <p className={a.failLine} role="alert">
              {w.unread}
            </p>
            <Quiet disabled={data.rereading} onClick={data.reread}>
              {w.again}
            </Quiet>
          </Panel>
        </ActionBody>
      ) : !held ? (
        <ActionBody side={side} sideLabel={panel ? m.actions : m.recent}>
          {first}
          <Panel tone={act === null ? 'hi' : 'base'} pad="l" gap={16} edge label={w.total}>
            <p className={a.blankLine}>{own ? m.emptyLine : w.emptyLine}</p>
            {own ? (
              <div className={a.money}>
                {act === null ? (
                  <Action size="m" full={false} disabled={busy} onClick={topUp}>
                    <Glyph name="plus" />
                    {m.topUp}
                  </Action>
                ) : (
                  <Quiet disabled={busy} onClick={topUp}>
                    <Glyph name="plus" />
                    {m.topUp}
                  </Quiet>
                )}
                <QuietLink href={moneyHref('receive', sends)}>
                  <Glyph name="receive" />
                  {m.receive}
                </QuietLink>
              </div>
            ) : null}
          </Panel>
          {askRow}
          {foot}
        </ActionBody>
      ) : (
        <>
          <ActionBody side={side} sideLabel={panel ? m.actions : m.recent}>
            {first}
            <TotalPanel data={data} />
            {/* A phone: the wallet's own money right under its total, as a wallet app keeps it. */}
            {money ? <div className={a.phoneOnly}>{<MoneyActions amber={act === null && primary === 'topUp'} sends={sends} busy={busy} onTopUp={topUp} phone />}</div> : null}
            <ActionBar offers={offers} primary={barPrimary} own={own} busy={busy} />
            {address ? <PnlPanel owner={address} own={own} /> : null}
            {address ? <JournalDoor owner={address} own={own} /> : null}
            <Groups data={data} own={own} narrow={narrow} door={door} risk={risk} cleanRead={cleanRead} agents={agents} onTrade={trade} onCollect={(id) => exit('collect', id)} onExit={(id) => exit('exit', id)} onClean={() => open({ kind: 'clean' })} agentsAsk={askRow} />
            {foot}
          </ActionBody>
          {own ? <ThumbBar offers={offers} primary={barPrimary} busy={busy} /> : null}
        </>
      )}

      {narrow && panel ? (
        <ActSheet label={act?.kind === 'trade' ? act.coin.symbol : act?.kind === 'clean' ? c.title : act?.kind === 'exit' ? w.exitTitle : m.actions} onClose={closeAct}>
          {panel}
        </ActSheet>
      ) : null}
    </Page>
  );
}

/**
 * «Send» and «Receive» are «Money»'s now: an address that still asks the Portfolio for their panel — the old
 * menu's `?act=send`, the agent's «send …», the Swap's old tab — leads on to the same tab of «Money» in one step, the
 * address replaced, so «Back» never returns to a screen that only passed it on. What a sentence wrote into the
 * transfer stays written: it is the money logic's own state.
 */
function useMoneyForward(act: Act | null, sends: boolean): void {
  const router = useRouter();
  const asked = partOf(useAddressTail(), 'act');
  const kind = act?.kind ?? null;
  useEffect(() => {
    const to = forwardOf(asked, sends) ?? forwardOf(kind, sends);
    if (!to) return;
    if (kind === 'send' || kind === 'receive') setAct(null);
    router.replace(to);
  }, [asked, kind, sends, router]);
}

/**
 * «Top up», «Send», «Receive» — the wallet's own money. Quiet beside the three actions; «Top up» is the amber one only
 * when nothing else on the screen is. «Send» and «Receive» lead to «Money»; «Send» only where money may move.
 */
function MoneyActions({ amber, sends, busy, onTopUp, phone = false }: { amber: boolean; sends: boolean; busy: boolean; onTopUp: () => void; phone?: boolean }) {
  const w = useWords(PORTFOLIO);
  if (phone) {
    return (
      <div className={a.moneyRow} role="group" aria-label={w.actions}>
        <button type="button" className={a.moneyKey} data-amber={amber ? '' : undefined} disabled={busy} onClick={onTopUp}>
          <span className={a.moneyMark}>
            <Glyph name="plus" />
          </span>
          {w.topUp}
        </button>
        {sends ? (
          <Link href={moneyHref('send', sends)} className={a.moneyKey}>
            <span className={a.moneyMark}>
              <Glyph name="send" />
            </span>
            {w.send}
          </Link>
        ) : null}
        <Link href={moneyHref('receive', sends)} className={a.moneyKey}>
          <span className={a.moneyMark}>
            <Glyph name="receive" />
          </span>
          {w.receive}
        </Link>
      </div>
    );
  }
  const label = (
    <>
      <Glyph name="plus" />
      {w.topUp}
    </>
  );
  return (
    <div className={`${a.money} ${a.moneyHead}`} role="group" aria-label={w.actions}>
      {amber ? (
        <Action size="m" full={false} disabled={busy} onClick={onTopUp}>
          {label}
        </Action>
      ) : (
        <Quiet disabled={busy} onClick={onTopUp}>
          {label}
        </Quiet>
      )}
      {sends ? (
        <QuietLink href={moneyHref('send', sends)}>
          <Glyph name="send" />
          {w.send}
        </QuietLink>
      ) : null}
      <QuietLink href={moneyHref('receive', sends)}>
        <Glyph name="receive" />
        {w.receive}
      </QuietLink>
    </div>
  );
}

/**
 * The connected wallet at the page's head on a phone, where the frame's own head has no room for it: its address, and a
 * tap opens the wallet's sheet.
 */
function WalletChip({ address }: { address: string }) {
  const w = useWords(PORTFOLIO);
  return (
    <button type="button" className={a.walletChip} aria-label={w.wallet} onClick={() => openPanel('sheet')}>
      <i className={a.walletDot} aria-hidden="true" />
      <span translate="no">{shortAddress(address)}</span>
    </button>
  );
}

type ChainTrade = Readonly<{
  signature: string;
  slot: number;
  at: number | null;
  side: 'buy' | 'sell';
  mint: string;
  tokensRaw: string;
  decimals: number;
  quote: string | null;
  quoteAmount: number | null;
  symbol: string | null;
  icon: string | null;
}>;

type OtherHistoryState =
  | Readonly<{ status: 'idle'; address: null; trades: readonly ChainTrade[] }>
  | Readonly<{ status: 'loading'; address: string; trades: readonly ChainTrade[] }>
  | Readonly<{ status: 'ready'; address: string; trades: readonly ChainTrade[] }>
  | Readonly<{ status: 'failed'; address: string; trades: readonly ChainTrade[] }>;

const OTHER_HISTORY_SHOWN = 8;
const HISTORY_CLOCK_MS = 30_000;

function tradeUnits(raw: string, decimals: number): number | null {
  if (!/^\d+$/.test(raw) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const value = Number(BigInt(raw)) / 10 ** decimals;
  return Number.isFinite(value) ? value : null;
}

function tradeLogo(mint: string, icon: string | null): Readonly<{ src: string; also: readonly string[] }> {
  const proxy = icon && /^https:\/\//i.test(icon) && icon.length <= 320 ? `/api/spot/icon?mint=${mint}&u=${encodeURIComponent(icon)}` : null;
  const byMint = `/api/icon/${mint}`;
  return proxy ? { src: proxy, also: [byMint] } : { src: byMint, also: [] };
}

/**
 * «History» — where the menu's «History» leads (`#history`): the connected wallet's swaps, transfers and bridges made
 * in Ryntra, or any looked-up wallet's recent Solana swaps read directly from the chain (`/api/wallet-watch/wallet`),
 * newest first. How it works waits behind «i».
 */
function History({ own, address, place }: { own: boolean; address: string | null; place: RefObject<HTMLDivElement | null> }) {
  const w = useWords(PORTFOLIO);
  const lang = useLang();
  const [how, setHow] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [state, setState] = useState<OtherHistoryState>({ status: 'idle', address: null, trades: [] });
  const howId = useId();
  const other = !own && address ? address : null;

  useEffect(() => {
    setExpanded(false);
  }, [other]);

  useEffect(() => {
    if (!other) return;
    const timer = setInterval(() => setNow(Date.now()), HISTORY_CLOCK_MS);
    return () => clearInterval(timer);
  }, [other]);

  useEffect(() => {
    if (!other) {
      setState({ status: 'idle', address: null, trades: [] });
      return;
    }
    const controller = new AbortController();
    setState({ status: 'loading', address: other, trades: [] });
    fetch(`/api/wallet-watch/wallet?q=${encodeURIComponent(other)}`, { headers: { accept: 'application/json' }, signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { ok?: boolean; view?: { trades?: ChainTrade[] } | null };
        if (!body.ok) throw new Error('bad');
        const trades = Array.isArray(body.view?.trades) ? body.view.trades : [];
        if (!controller.signal.aborted) setState({ status: 'ready', address: other, trades });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'failed', address: other, trades: [] });
      });
    return () => controller.abort();
  }, [other, attempt]);

  const agoText = (atSeconds: number | null): string | null => {
    if (atSeconds === null || !Number.isFinite(atSeconds)) return null;
    const diff = Math.max(0, Math.floor(now / 1000 - atSeconds));
    if (diff < 60) return w.historyJustNow;
    if (diff < 3600) return w.historyMinutes(digits(String(Math.floor(diff / 60)), lang));
    if (diff < 86_400) return w.historyHours(digits(String(Math.floor(diff / 3600)), lang));
    if (diff < 172_800) return w.historyYesterday;
    return w.historyDays(digits(String(Math.floor(diff / 86_400)), lang));
  };

  const trades = state.address === other ? state.trades : [];
  const shown = expanded ? trades : trades.slice(0, OTHER_HISTORY_SHOWN);

  let otherBody;
  if (!other) {
    otherBody = <p className={a.historyLine}>{w.historyConnect}</p>;
  } else if (state.status === 'loading' || state.address !== other) {
    otherBody = (
      <div className={a.groupBody} aria-busy="true" aria-label={w.historyReading}>
        {[0, 1, 2].map((i) => (
          <div key={i} className={a.boneRow}>
            <span className={a.boneDisc} />
            <span className={`${a.bone} ${a.boneFill}`} />
          </div>
        ))}
      </div>
    );
  } else if (state.status === 'failed') {
    otherBody = (
      <div className={`${a.groupBody} ${a.blank}`}>
        <p className={a.blankLine}>{w.historyFailed}</p>
        <Quiet size="s" onClick={() => setAttempt((n) => n + 1)}>
          {w.historyAgain}
        </Quiet>
      </div>
    );
  } else if (!trades.length) {
    otherBody = <p className={a.historyLine}>{w.historyEmpty}</p>;
  } else {
    otherBody = (
      <div className={a.groupBody}>
        <ul className={a.rows}>
          {shown.map((trade) => {
            const symbol = trade.symbol ?? shortAddress(trade.mint);
            const units = tradeUnits(trade.tokensRaw, trade.decimals);
            const logo = tradeLogo(trade.mint, trade.icon);
            const when = agoText(trade.at);
            const quoteText = trade.quote && trade.quoteAmount !== null ? digits(`${unitsFigure(trade.quoteAmount)} ${trade.quote}`, lang) : null;
            return (
              <li key={`${trade.signature}:${trade.mint}:${trade.side}`}>
                <Link href={coinHref(trade.mint, 'live')} className={a.row}>
                  <CoinLogo src={logo.src} also={logo.also} symbol={symbol} size="m" />
                  <span className={a.words}>
                    <span className={a.rowName}>{trade.side === 'buy' ? w.historyBought(symbol) : w.historySold(symbol)}</span>
                    <span className={a.sub}>{when ?? shortAddress(trade.signature)}</span>
                  </span>
                  <span className={a.rowSide}>
                    <span className={a.rowValue}>{units === null ? '—' : digits(`${trade.side === 'buy' ? '+' : '−'}${unitsFigure(units)}`, lang)}</span>
                    {quoteText ? (
                      <span className={a.rowMove} data-tone={trade.side === 'buy' ? 'up' : 'down'}>
                        {quoteText}
                      </span>
                    ) : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        {trades.length > OTHER_HISTORY_SHOWN ? (
          <button type="button" className={a.moreRow} aria-expanded={expanded} onClick={() => setExpanded((was) => !was)}>
            {expanded ? w.historyFewer : w.historyAll(digits(String(trades.length), lang))}
            <Icon name="chevron" size="s" />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={place} id="history" className={a.history}>
      {/* A stock order placed and not yet filled holds the wallet's money: it is said here, where the wallet's doings are. */}
      <StockOpenOrders address={address} />
      {own ? (
        <Recent title={w.history} edge />
      ) : (
        <Panel pad="none" edge label={w.history}>
          <div className={a.historyHead}>
            <Kick>{w.history}</Kick>
            <span className={a.grow} />
            <ExplainButton label={w.historyInfo} open={how} controls={howId} onToggle={() => setHow((was) => !was)} />
          </div>
          {how ? (
            <div className={a.groupNote}>
              <ExplainBox id={howId}>{w.historyText}</ExplainBox>
            </div>
          ) : null}
          {otherBody}
        </Panel>
      )}
    </div>
  );
}
