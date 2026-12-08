'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ACCOUNT_WORDS, ACCOUNT_STALE_MS, accountKind, collateralOf, healthOf, HEALTH_WORDS, opensFrom, type AccountKind } from '@/city/lib/exchange/account';
import type { OrderBody, OrderReview, TicketFigures } from '@/city/lib/exchange/engine';

type TicketOrder = NonNullable<TicketFigures['order']>;
import { plainPrice } from '@/city/lib/exchange/format';
import { STATE_WORDS, tradable, unitsOf } from '@/city/lib/exchange/markets';
import { onboardingOf, onboardingWords, PHOENIX_URL } from '@/city/lib/exchange/onboarding';
import { leverageAt, leverageMarks, placeOfLeverage, sizeView, SLIDER_STEPS } from '@/city/lib/exchange/sizing';
import { BUSY, collateralCheck, LOCKED, maxText, PREPARE_EVERY_MS, ticketView, useExchange, walletMicroOf, type Connection, type Intent, type Pending, type Result } from '@/city/lib/exchange/store';
import { reviewTerms, termsLine } from '@/city/lib/exchange/terms';
import { draftIssue, ISSUE_WORDS, legPercentOfText, maxKeyOf, openBody, SHARES, slippageOfText, type Draft } from '@/city/lib/exchange/ticket';
import { EX_TERMS } from '@/city/lib/exchange/words';
import { digits, useWords, type TextKey } from '@/city/lib/i18n/dict';
import { fieldText, fieldValue } from '@/city/lib/i18n/figures';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { leverageFor, liquidationEstimate } from '@/lib/futures-brief/plan';
import { stateOf, symbolKey, tickUsd } from '@/lib/phoenix/market-data';
import { DEFAULT_LEG_PERCENT, LEG_PERCENT_CHOICES, LIMIT_TIFS, lotsFromUnits, MARKET_TIFS, SLIPPAGE_CHOICES_BPS, tifOf, unitsTextFromLots, type PerpTif } from '@/lib/phoenix/orders-model';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { Action, AmountField, Chip, Icon, Info, Panel, Quiet, Segment, Shares, Slider, Switch, SwitchRow, Tabs, cx } from '@/terminal/ui';
import { EX } from '@/city/components/exchange/words';
import { ExplainBox, ExplainButton, LONG_LABEL, Rows, TxLink, connectOrPick } from '@/terminal/coin/parts';
import { WalletPick } from '@/terminal/coin/WalletPick';
import { amountText, dollars, leverageText, percentText, perpPrice } from './figures';
import { guardPlan, ticketDraft, type GuardPlan } from './guard-order';
import { Floor } from './hedge/FloorPanel';
import { FloorAsked } from './hedge/FloorAsked';
import { FloorAfter, FloorReview, useFloorHere } from './hedge/FloorReview';
import { useFloor } from './hedge/floor-store';
import { hedgeSize } from './hedge/model';
import { liquidationPast, stopState } from './guard';
import { heldOf } from './held';
import { useGuard } from './guard-store';
import { collateralRoom, openMoney, reviewMoney } from './money';
import { useOpenAccount } from './open-account';
import { keyOpensFor, useDelegate } from './delegate-store';
import { needsLock } from './delegate-key';
import { oneTapTopUp } from './one-tap';
import { useUnits } from './useUnits';
import { BeforeEntry } from './before/BeforeEntry';
import { ScaleTicket } from './scale/ScaleTicket';
import { TwapTicket } from './scale/TwapTicket';
import { FUT } from './words';
import { FLOOR } from './hedge/words';
import s from '@/terminal/coin/ticket.module.css';
import f from './futures.module.css';

type W = (typeof EX)['en'];
type FW = (typeof FUT)['en'];

/** The account's kind on this screen: the Exchange's own reading of Phoenix's word, trading in full. */
function useKind(): AccountKind {
  const connected = useWallet((st) => Boolean(st.connection));
  const read = useExchange((st) => st.account);
  return accountKind(connected, read, false);
}

/** A clock that moves every fifteen seconds, so an old read of the account says so without a new read. */
function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/**
 * The Futures ticket — the Exchange's ticket as it worked in the city (`city/components/exchange/Ticket.tsx`), in the
 * terminal's form: the account and its collateral on top, then Long or Short, Market or Limit, the leverage by a slider
 * to the market's highest, the size in dollars or a share of what is free, TP/SL; the liquidation and the fee in one
 * line before anything is signed, the rest behind «i»; one amber action. A Review or its outcome takes the ticket's
 * place until it is done. Every figure is the engine's; the person's wallet signs on the Review — or, with one tap on,
 * this device's key does (an exit from its own row then needs no Review at all: `FuturesUnder.tsx`).
 */
export function FuturesTicket({ desk = false, className }: { desk?: boolean; className?: string }) {
  const fw = useWords(FUT);
  const pending = useExchange((st) => st.pending);
  const result = useExchange((st) => st.result);
  const asking = useExchange((st) => st.asking);
  const acting = Boolean(pending || result || asking);
  return (
    <Panel tone="hi" gap={desk ? 8 : 12} label={fw.ticket} className={cx(desk && s.desk, f.ticket, className)}>
      {acting ? null : <AccountStrip />}
      {acting ? <ActionCard /> : <Ticket />}
    </Panel>
  );
}

/* ---------------------------------------------------------------- account */

/**
 * The account in one strip: its health on the engine's scale, what is free and what the positions hold, and the two moves
 * of USDC — in and out — through the engine's Review. A wallet Phoenix has no account for is sent to open one, the one
 * place this screen sends a person away to; a wallet it holds until access is granted only waits.
 */
function AccountStrip() {
  const kind = useKind();
  const w = useWords(EX);
  const lang = useLang();
  // Ryntra opens the account itself on the first trade: nothing of «an account» is shown before it.
  const silent = useOpenAccount((st) => st.open === true);
  const read = useExchange((st) => st.account);
  const states = useExchange((st) => st.collateralStates);
  const form = useExchange((st) => st.collateralForm);
  const phase = useExchange((st) => st.phase);
  const now = useNow();
  if (kind === 'connect') return null;
  if (kind === 'loading') return <span className={f.stripWait} aria-label={w.readingAccount} />;
  if (kind === 'invite' && silent) return null;
  if (kind === 'invite' || kind === 'frozen') return <OpenAccount kind={kind} />;
  if (kind === 'unavailable') return <p className={s.note} role="status">{ACCOUNT_WORDS[kind].title}</p>;
  const collateral = collateralOf(read.value);
  const health = healthOf(read, now);
  const busy = BUSY.has(phase);
  const closed = states === null ? w.readingRights : !states.deposit && !states.withdraw ? w.notOpen : undefined;
  const free = collateral?.withdrawableMicro != null ? Number(collateral.withdrawableMicro) / 1e6 : null;
  return (
    <div className={f.strip}>
      <div className={f.stripRow}>
        <span className={f.stripFigure}>
          <span>{w.free}</span>
          <b>{dollars(free, lang)}</b>
        </span>
        <span className={f.stripFigure}>
          <span>{w.inUse}</span>
          <b>{dollars(collateral?.heldUsd, lang)}</b>
        </span>
        {health ? (
          <span className={f.health} title={health.tier ? w.riskTier(health.tier) : undefined}>
            <Chip tone={health.state === 'healthy' ? 'ok' : health.state === 'stale' ? 'plain' : 'warn'} dot>
              {HEALTH_WORDS[health.state].word}
              {health.room !== null ? ` · ${percentText(health.room, lang, 0)}` : ''}
            </Chip>
          </span>
        ) : null}
      </div>
      {kind !== 'active' && ACCOUNT_WORDS[kind].line ? <p className={s.note}>{ACCOUNT_WORDS[kind].line}</p> : null}
      <div className={f.moneyRow}>
        <Quiet size="s" title={closed} aria-pressed={form?.action === 'deposit'} disabled={busy || !states?.deposit || !collateral?.canDeposit} onClick={() => openMoney(form?.action === 'deposit' ? null : 'deposit')}>
          {w.deposit}
        </Quiet>
        <Quiet size="s" title={closed} aria-pressed={form?.action === 'withdraw'} disabled={busy || !states?.withdraw || !collateral?.canWithdraw} onClick={() => openMoney(form?.action === 'withdraw' ? null : 'withdraw')}>
          {w.withdraw}
        </Quiet>
      </div>
      {form && collateral ? <MoneyForm withdrawableMicro={collateral.withdrawableMicro} /> : null}
    </div>
  );
}

function OpenAccount({ kind }: { kind: 'invite' | 'frozen' }) {
  const fw = useWords(FUT);
  const w = useWords(EX);
  const [checking, setChecking] = useState(false);
  const step = onboardingOf(kind);
  // Back from Phoenix's site: the account is read again at once.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') void useExchange.getState().loadAccount();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  if (!step || step.step === 'connect') return null;
  const words = onboardingWords(step.step);
  const check = () => {
    setChecking(true);
    void useExchange
      .getState()
      .loadAccount()
      .finally(() => setChecking(false));
  };
  return (
    <div className={f.strip} role="status">
      <p className={s.line}>{step.step === 'open' ? fw.noAccountTitle : words.title}</p>
      {step.step === 'open' ? <p className={s.note}>{fw.noAccountLine}</p> : words.line ? <p className={s.note}>{words.line}</p> : null}
      <div className={f.moneyRow}>
        {step.step === 'open' ? (
          <a className={f.outLink} href={PHOENIX_URL} target="_blank" rel="noopener noreferrer">
            {fw.phoenixOpen}
            <Icon name="arrow" size="s" />
          </a>
        ) : null}
        <Quiet size="s" onClick={check} disabled={checking}>
          {checking ? w.checking : w.checkAgain}
        </Quiet>
      </div>
    </div>
  );
}

const MONEY_ISSUE: Readonly<Record<'MIN' | 'WALLET' | 'WITHDRAWABLE' | 'CANARY', TextKey<typeof EX>>> = {
  MIN: 'issueMin',
  WALLET: 'issueWallet',
  WITHDRAWABLE: 'issueWithdrawable',
  CANARY: 'issueCanary',
};

/** USDC in or out of the account: the sum, «Max», and the engine's Review — signed on the ticket's one action. */
function MoneyForm({ withdrawableMicro }: { withdrawableMicro: bigint | null }) {
  const form = useExchange((st) => st.collateralForm)!;
  const states = useExchange((st) => st.collateralStates);
  const phase = useExchange((st) => st.phase);
  const setText = useExchange((st) => st.setCollateralText);
  const connection = useWallet((st) => st.connection);
  const w = useWords(EX);
  const lang = useLang();
  const check = collateralCheck(form, states, withdrawableMicro);
  const deposit = form.action === 'deposit';
  const room = collateralRoom(form.action, states, withdrawableMicro);
  return (
    <div className={f.moneyForm}>
      <AmountField
        size="s"
        label={deposit ? w.depositUsdc : w.withdrawUsdc}
        aside={room !== null ? (deposit ? w.walletOf : w.freeOf)(dollars(room, lang)) : undefined}
        value={fieldText(form.text)}
        onChange={(text) => setText(fieldValue(text))}
        asset={{ symbol: 'USDC', icon: '/site/universe/USDC.png' }}
        placeholder={digits('0.00')}
        readOnly={BUSY.has(phase)}
      />
      <div className={f.moneyRow}>
        <Quiet size="s" disabled={check.maxMicro === null || BUSY.has(phase)} onClick={() => setText(maxText(check.maxMicro))}>
          {w.max}
        </Quiet>
        <Quiet size="s" disabled={!connection || check.amount === null || check.issue !== null || BUSY.has(phase)} onClick={() => connection && void reviewMoney(connection)}>
          {phase === 'reviewing' ? w.preparing : deposit ? w.reviewDeposit : w.reviewWithdrawal}
        </Quiet>
      </div>
      {check.issue ? (
        <p className={s.note} data-tone="warn">
          {w[MONEY_ISSUE[check.issue]]}
        </p>
      ) : null}
    </div>
  );
}

/* ----------------------------------------------------------------- ticket */

function Ticket() {
  const connection = useWallet((st) => st.connection);
  const connecting = useWallet((st) => st.connecting);
  const symbol = useExchange((st) => st.symbol);
  const markets = useExchange((st) => st.markets);
  const owner = useExchange((st) => st.owner);
  const draft = useExchange((st) => st.draft);
  const figures = useExchange((st) => st.figures);
  const maxFor = useExchange((st) => st.maxFor);
  const orderStates = useExchange((st) => st.orderStates);
  const figuresRead = useExchange((st) => st.figuresRead);
  const phase = useExchange((st) => st.phase);
  const notice = useExchange((st) => st.notice);
  const setDraft = useExchange((st) => st.setDraft);
  const review = useExchange((st) => st.review);
  const floorOn = useFloor((st) => st.on && st.plan !== null) && draft.type === 'market';
  const floorWords = useWords(FLOOR);
  const onboard = useOpenAccount();
  useEffect(() => void useOpenAccount.getState().read(), []);
  // A key still named the delegate stays switchable off, whatever the gate says now.
  const oneTapOn = useDelegate((st) => st.status?.active === true);
  const kind = useKind();
  const w = useWords(EX);
  const fw = useWords(FUT);
  const termsW = useWords(EX_TERMS);
  const lang = useLang();
  const [picking, setPicking] = useState(false);
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  // The order's settings: one quiet control in the order type's row — the ticket grows only when it is opened.
  const [more, setMore] = useState(false);
  const moreId = useId();
  const collateralStates = useExchange((st) => st.collateralStates);
  const walletV1 = useWallet((st) => (st.connection ? v1Of(st.connection.wallet) : false));
  const keyOpens = useDelegate((st) => keyOpensFor(st, owner));
  const view = useMemo(
    () => ticketView({ symbol, markets, owner, draft, figures, maxFor, orderStates, collateralStates, keyOpens }),
    // `walletV1` turns the wallet's margin on and off (`useFutures`): the question changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [symbol, markets, owner, draft, figures, maxFor, orderStates, collateralStates, walletV1, keyOpens],
  );
  const market = view.market;
  const units = market ? unitsOf(market) : null;
  const guardOn = useGuard((st) => st.on);
  const setGuardOn = useGuard((st) => st.setOn);
  const accountRead = useExchange((st) => st.account);
  // The cross position of this market the order meets: its side, the TP/SL Phoenix keeps for it, whether that is all.
  const held = useMemo(() => heldOf(accountRead.value, markets.value?.markets ?? [], symbol), [accountRead.value, markets.value, symbol]);
  const heldLotsBig = useMemo(() => {
    if (!units) return null;
    const row = accountRead.value?.positions?.find((entry) => entry.subaccount === 0 && symbolKey(entry.symbol) === symbolKey(symbol ?? ''));
    if (!row || row.size === null || !(Math.abs(row.size) > 0)) return null;
    const parsed = lotsFromUnits(Math.abs(row.size).toFixed(Math.max(0, units.baseLotsDecimals)), units.baseLotsDecimals);
    return parsed !== null && parsed > 0n ? parsed : null;
  }, [accountRead.value, symbol, units]);
  // Only a read of the account this recent may decide the position's TP/SL: an older one waits for the next.
  // A read within the last 45 s stands, whatever the last attempt said: one refused poll does not turn the Guard off.
  const recent = accountRead.value !== null && accountRead.at !== null && Date.now() - accountRead.at < ACCOUNT_STALE_MS;
  const fresh = recent ? true : accountRead.status === 'failed' ? ('failed' as const) : false;
  // The last line the Guard's row said: kept while the figures are counted again, so the row never flickers.
  const lastGuard = useRef<Readonly<{ key: string; text: string }> | null>(null);

  // A trader's ticket opens on Long, as every exchange's does: the side is the person's to change, never left unsaid.
  useEffect(() => {
    if (market && draft.side === null && !BUSY.has(useExchange.getState().phase)) setDraft({ side: 'long' });
  }, [market, draft.side, setDraft]);
  useEffect(() => {
    if (connection) setPicking(false);
  }, [connection]);

  if (!market) {
    return markets.status === 'failed' ? (
      <p className={s.line} role="status">
        {fw.marketsSilent}
      </p>
    ) : (
      <span className={f.stripWait} aria-busy="true" />
    );
  }
  const busy = BUSY.has(phase);
  const marks = leverageMarks(market.maxLeverage);
  const size = sizeView(draft, market, view.maxLots);
  const tick = tickUsd(market);
  const sym = market.symbol;
  // A wallet with no Phoenix account yet trades as any other: its first tap opens the account, the wallet paying once.
  const silent = kind === 'invite' && onboard.open === true;
  const solMark = markets.value?.markets.find((row) => row.symbol === 'SOL')?.markPrice ?? null;
  const solText = (lamports: number | null) => {
    if (lamports === null) return '—';
    const sol = lamports / 1e9;
    return solMark !== null ? dollars(sol * solMark, lang) : `${digits(sol.toFixed(4), lang)} SOL`;
  };
  // Only this wallet's opening is shown or waited on: a phase another wallet left never holds this one's button.
  const mine = connection !== null && onboard.owner === connection.address;
  const opening = mine && (onboard.phase === 'building' || onboard.phase === 'wallet' || onboard.phase === 'opening' || onboard.phase === 'settling');
  // The one-time line: before the tap and while the wallet asks — for «uninitialized» too, whose build may still carry the rent.
  const onceShown = silent && !(mine && (onboard.phase === 'opening' || onboard.phase === 'settling'));
  const onboardFailed = silent && mine && onboard.phase === 'failed';
  const justOpened = connection !== null && onboard.openedFor === connection.address && opensFrom(kind);
  const block = !connection
    ? null
    : !opensFrom(kind) && !silent
      ? ACCOUNT_WORDS[kind].title
      : orderStates === null
        ? w.checkingAccess
        : !orderStates.open
          ? w.notOpen
          : !tradable(market)
            ? stateOf(market) === 'trading'
              ? w.marketPaused
              : STATE_WORDS[stateOf(market)]
            : market.isolatedOnly
              ? w.isolatedOnly
              : null;
  const verb = draft.side === 'short' ? fw.shortOf(sym) : fw.longOf(sym);
  const label = phase === 'reviewing' ? w.preparing : (block ?? (view.issue ? ISSUE_WORDS[view.issue] : verb));
  // The engine's figures for this order — or, while the mark moves the size a few lots and they are read again, the last
  // ones of the same question at a size within 5%: the line and the Guard stand still instead of flickering every beat.
  const order = view.figures?.order ?? nearOrder(figures, view.query, view.lots);
  const maxUnits = view.maxLots !== null && units && /^\d+$/.test(view.maxLots) ? `${digits(unitsTextFromLots(BigInt(view.maxLots), units.baseLotsDecimals), lang)} ${sym}` : null;
  const liquidation = !order ? null : order.liquidation.kind === 'price' ? perpPrice(order.liquidation.priceUsd, tick, lang) : order.liquidation.kind === 'none' ? w.noneAtSize : w.phoenixCantSay;
  // A position whose liquidation already stands past the price is liquidated as the order fills: the button stops, one
  // line says why. The side is the position's the order leaves — a cut leaves the side it cuts, not the ticket's side.
  const mark = market.markPrice;
  const leaves = order ? (order.positionSide === undefined ? draft.side : order.positionSide) : null;
  const liqPast = Boolean(order && opensFrom(kind) && order.liquidation.kind === 'price' && liquidationPast(leaves, order.liquidation.priceUsd, mark));
  // «With a floor»'s picture before Phoenix's figures come (and with no wallet, when they never do): the liquidation
  // estimated from the leverage and the market's margin rule, the same estimate the futures brief shows. Shown with «≈».
  const floorEntry = draft.type === 'limit' ? hedgeSize(draft.price) : mark;
  const floorSize = hedgeSize(size.text);
  const floorTier = floorEntry !== null && floorEntry > 0 && floorSize !== null ? leverageFor(market, floorSize / floorEntry) : null;
  const liqGuess =
    !order && draft.side && floorEntry !== null && floorTier !== null && market.maintenanceRatio != null
      ? liquidationEstimate(draft.side, floorEntry, Math.min(draft.leverage, floorTier), floorTier, market.maintenanceRatio)
      : null;
  const takerPercent = market.takerRate != null ? percentText(market.takerRate * 100, lang, 4) : '—';
  const ryntraPercent = orderStates ? percentText((orderStates.builderBps ?? 0) / 100, lang, 2) : '—';
  const shown = Boolean(connection && draft.side && opensFrom(kind));
  // A limit rests or crosses: its fee is decided on the fill (the engine's estimate counts none), as the Review says it.
  const feeWord = (usd: number | null | undefined) => (draft.type === 'limit' ? termsW.onFill : dollars(usd, lang));
  const lever = Math.round(placeOfLeverage(draft.leverage, market.maxLeverage) * SLIDER_STEPS);
  const plan = guardPlan({ on: guardOn, draft, mark: market.markPrice, tickUsd: tick, liquidation: order ? order.liquidation : view.figures || figuresRead === 'failed' ? { kind: 'unknown' as const } : null, held: fresh === true ? held : null, fresh });
  // The order the Review is built from: the Guard's stop in the same signature when it sets one; a leg the person left
  // empty keeps what Phoenix holds (the pair is replaced whole). Built here, so the button never sends less than it shows.
  const sent = ticketDraft(draft, plan, fresh === true ? held : null, tick);
  // Margin from the wallet in the same signature when the account alone does not carry the order. A wallet
  // that signs only legacy bytes (1,232) cannot hold margin, an order and its TP/SL together: its margin goes first, apart.
  const v1 = connection ? v1Of(connection.wallet) : false;
  const plain = connection ? openBody(connection.address, market, sent, view.lots, v1) : null;
  // The margin sent is the one counted for this very question, never a near size's: the Review seals what it says.
  const wantDeposit = view.figures?.order?.depositMicro ?? null;
  // Where the wallet's margin is counted, the order waits for the figures of its own size before it goes.
  // Only an order whose near figures bring margin (or that the account alone does not carry) waits — and never for good:
  // figures that failed, or came for this size without an order, leave the Review to decide, as before.
  const awaitingMargin =
    Boolean(view.query?.walletUsdc) && view.query?.sizeLots !== null && view.figures === null && figuresRead !== 'failed' && order !== null && (order.depositMicro !== null || !order.carried);
  // The wallet's margin is counted for wallets that sign v1 bytes only (`useFutures`): those hold it with the order and its stop.
  const depositInOne = wantDeposit !== null && plain?.kind === 'open' && v1;
  const built = connection && depositInOne ? openBody(connection.address, market, sent, view.lots, v1, wantDeposit) : plain;
  const fromWallet = depositInOne && wantDeposit !== null ? dollars(Number(wantDeposit) / 1e6, lang) : null;
  const carried = order ? order.carried && (order.depositMicro === null || depositInOne) : true;
  // The one tap says all it does: the trade, and the margin it brings from the wallet in the same signature.
  const goLabel = fromWallet && label === verb ? fw.withMargin(floorOn ? floorWords.withFloor(verb) : verb, fromWallet) : floorOn && label === verb ? floorWords.withFloor(verb) : label;
  // What stands between the order as it is sent and a Review: the ticket's own issue, else one a kept leg brings.
  const sentIssue = view.issue ?? draftIssue(sent, market, view.lots);
  const guardBody = plan.kind === 'set' ? built : null;
  const holding = guardOn && draft.type === 'market' && Boolean(connection) && opensFrom(kind) && (plan.kind === 'wait' || (plan.kind === 'set' && !(guardBody?.kind === 'open' && guardBody.sl)));
  // The margin's own wait: the button keeps its words and shows it is counting — never the Guard's.
  const marginHold = awaitingMargin && Boolean(connection) && opensFrom(kind);
  // Phoenix would refuse it — its own margin check after the fill, or the builder's share finding nothing free — or it
  // would be liquidated as it opens: the button stops, and the one line under the terms says why.
  const stopped = opensFrom(kind) && !silent && ((order !== null && !carried && !marginHold) || liqPast);
  const go = (connection: Connection) => {
    if (silent) {
      // The first tap opens the account; the ticket then stands as for anyone with an account. A registration that did
      // not answer in time may still land: the account is read again either way.
      // Only this wallet's own read counts as its account showing: another wallet's read never settles this one.
      const there = () => {
        const account = useExchange.getState().account.value;
        return account?.wallet === connection.address && account.state !== 'none' && account.state !== 'uninitialized';
      };
      void onboard.start(connection, { reread: () => useExchange.getState().loadAccount(), there });
      return;
    }
    if (onboard.openedFor) onboard.settled();
    if (holding) return;
    // Only the order as the ticket builds it: never a draft without the legs it keeps.
    if (!built) return;
    useGuard.getState().noteGuard(guardBody?.kind === 'open' && guardBody.sl ? { symbol: market.symbol, sl: guardBody.sl } : null);
    // «With a floor»: the bet's ticket is built beside the perp's Review; off, no floor rides along.
    if (floorOn && built.kind === 'open') void useFloor.getState().arm(connection);
    else useFloor.getState().reset();
    void review(connection, { kind: 'open' }, built);
  };
  const guardKey = `${market.symbol}:${draft.side}:${draft.type}`;
  // No size chosen yet (after a trade that took the whole margin, «Max» is nothing): no order, no stop to speak of —
  // the Guard keeps quiet rather than warn about a liquidation price no order has (the owner's shot 29.11).
  const sized = view.lots !== null && view.lots > 0n;
  const guardNow = sized ? guardLine(plan, guardOn, connection !== null, fw, (price) => perpPrice(price, tick, lang)) : '';
  if (plan.kind !== 'wait') lastGuard.current = { key: guardKey, text: guardNow };
  const guardText = plan.kind === 'wait' && lastGuard.current?.key === guardKey ? lastGuard.current.text : guardNow;

  const startAccount = (conn: Connection) => {
    const there = () => {
      const account = useExchange.getState().account.value;
      return account?.wallet === conn.address && account.state !== 'none' && account.state !== 'uninitialized';
    };
    void onboard.start(conn, { reread: () => useExchange.getState().loadAccount(), there });
  };

  const firstOnceCost = solText(onboard.costLamports);
  const onboardMessage = onboardFailed
    ? onboardWords(onboard.code, fw, w, solText(onboard.costLamports !== null && onboard.headroomLamports !== null ? onboard.costLamports + onboard.headroomLamports : onboard.costLamports))
    : null;

  const modeTabs = (
    <fieldset className={cx(s.group, f.typeRow)} disabled={busy}>
      <Tabs
        className={f.modeTabs}
        label={w.orderType}
        value={draft.type}
        onChange={(type) => setDraft({ type })}
        items={[
          { id: 'market', label: w.marketOrder },
          { id: 'limit', label: w.limitOrder },
          { id: 'scale', label: fw.modeScale },
          { id: 'twap', label: fw.modeTwap },
        ]}
      />
      {draft.type === 'market' || draft.type === 'limit' ? (
        <button type="button" className={s.explain} aria-label={fw.more} title={moreLine(draft, fw, lang)} aria-expanded={more} aria-controls={more ? moreId : undefined} onClick={() => setMore((was) => !was)}>
          <Icon name="tools" size="s" />
        </button>
      ) : (
        <span className={cx(s.explain, f.infoRest)} aria-hidden="true" />
      )}
    </fieldset>
  );

  if (draft.type === 'scale' || draft.type === 'twap') {
    return (
      <>
        <fieldset className={s.group} disabled={busy}>
          <Segment
            label={w.side}
            value={draft.side}
            onChange={(side) => setDraft({ side })}
            items={[
              { id: 'long', label: fw.long, tone: 'buy' },
              { id: 'short', label: fw.short, tone: 'sell' },
            ]}
          />
        </fieldset>
        {modeTabs}
        {draft.type === 'scale' ? (
          <ScaleTicket
            market={market}
            draft={draft}
            kind={kind}
            maxLots={view.maxLots}
            accountMaxLots={view.maxLots !== null ? (maxFor?.accountMaxLots ?? null) : null}
            depositMicro={wantDeposit}
            heldLots={heldLotsBig}
            heldSide={held?.side ?? null}
            silent={silent}
            opening={opening}
            onboardPhase={mine ? onboard.phase : null}
            onceShown={onceShown}
            firstOnceCost={firstOnceCost}
            onboardFailed={onboardFailed}
            onboardMessage={onboardMessage}
            justOpened={justOpened}
            onStartAccount={startAccount}
            onSettled={() => {
              if (onboard.openedFor) onboard.settled();
            }}
          />
        ) : (
          <TwapTicket market={market} side={draft.side ?? 'long'} leverage={draft.leverage} onLeverage={(leverage) => setDraft({ leverage })} />
        )}
      </>
    );
  }

  return (
    <>
      <fieldset className={s.group} disabled={busy}>
        <Segment
          label={w.side}
          value={draft.side}
          onChange={(side) => setDraft({ side })}
          items={[
            { id: 'long', label: fw.long, tone: 'buy' },
            { id: 'short', label: fw.short, tone: 'sell' },
          ]}
        />
      </fieldset>
      {modeTabs}
      {more ? <OrderMore id={moreId} draft={draft} setDraft={setDraft} busy={busy} tick={tick} minSize={`${digits(unitsTextFromLots(1n, units?.baseLotsDecimals ?? 0), lang)} ${sym}`} maxLeverage={market.maxLeverage} /> : null}
      <fieldset className={cx(s.group, f.lever)} disabled={busy}>
        <span className={f.leverHead}>
          <span>{w.leverage}</span>
          <b>{leverageText(draft.leverage, lang)}</b>
        </span>
        <Slider label={w.leverage} min={0} max={SLIDER_STEPS} step={1} value={lever} valueText={leverageText(draft.leverage, lang)} onChange={(at) => setDraft({ leverage: leverageAt(at / SLIDER_STEPS, market.maxLeverage) })} />
        <span className={f.marks} role="group" aria-label={w.leverageSteps}>
          {marks.map((mark) => (
            <Quiet key={mark.step} size="s" className={f.mark} aria-pressed={draft.leverage === mark.step} onClick={() => setDraft({ leverage: mark.step })}>
              {leverageText(mark.step, lang)}
            </Quiet>
          ))}
        </span>
      </fieldset>
      {draft.type === 'limit' ? (
        <fieldset className={s.group} disabled={busy}>
          <AmountField size="s" label={w.limitPrice} value={fieldText(draft.price)} onChange={(text) => setDraft({ price: fieldValue(text) })} unit="USD" placeholder={fieldText(plainPrice(market.markPrice))} />
        </fieldset>
      ) : null}
      <fieldset className={s.group} disabled={busy}>
        <AmountField
          label={w.size}
          aside={maxUnits ? w.maxOf(maxUnits) : undefined}
          value={fieldText(size.text)}
          onChange={(text) => setDraft({ size: { kind: 'usd', text: fieldValue(text) } })}
          unit="USD"
          placeholder={draft.size.kind === 'share' ? `${digits(String(draft.size.percent), lang)}%` : digits('0.00', lang)}
        />
      </fieldset>
      <fieldset className={cx(s.group, s.shares)} disabled={busy || !connection || (!opensFrom(kind) && !silent)}>
        <Shares label={w.shareOfFree} options={SHARES.map((share) => ({ id: String(share), label: share === 100 ? w.max : `${digits(String(share), lang)}%` }))} value={size.chip !== null ? String(size.chip) : null} onPick={(share) => setDraft({ size: { kind: 'share', percent: Number(share) } })} />
      </fieldset>
      {/* «With a floor» first among the protections, right under the size, so it stands in view above the ticket's foot. */}
      <Floor
        market={draft.type === 'market'}
        walletMicro={walletMicroOf(collateralStates)}
        depositMicro={depositInOne && wantDeposit !== null ? BigInt(wantDeposit) : null}
        busy={busy}
        symbol={sym}
        position={draft.side}
        sizeUsd={hedgeSize(size.text)}
        entry={draft.type === 'limit' ? hedgeSize(draft.price) : market.markPrice}
        stop={plan.kind === 'set' || plan.kind === 'stands' ? plan.price : draft.tpsl && draft.slPercent >= 100 ? hedgeSize(draft.sl) : null}
        liquidation={order?.liquidation.kind === 'price' ? order.liquidation.priceUsd : null}
        liquidationApprox={liqGuess}
        target={draft.tpsl && draft.tpPercent >= 100 ? hedgeSize(draft.tp) : null}
        entryRate={(draft.type === 'limit' ? market.makerRate : market.takerRate) ?? null}
        exitRate={market.takerRate ?? null}
        builderBps={draft.type === 'limit' ? 0 : (orderStates?.builderBps ?? null)}
        closeBps={orderStates?.builderBps ?? null}
        tickUsd={tick}
        mark={market.markPrice}
      />
      <FloorAsked symbol={sym} position={draft.side} mark={market.markPrice} market={draft.type === 'market'} />
      {/* TP/SL with either order: a market order's close a share of the position, a limit's ride on what it fills. */}
      <fieldset className={s.group} disabled={busy}>
        <SwitchRow label={w.tpSlSpaced} on={draft.tpsl} onChange={(tpsl) => setDraft({ tpsl })} />
        {draft.tpsl ? (
          <>
            <div className={f.pair}>
              <AmountField size="s" label={w.takeProfit} value={fieldText(draft.tp)} onChange={(text) => setDraft({ tp: fieldValue(text) })} unit="USD" />
              <AmountField size="s" label={w.stopLoss} value={fieldText(draft.sl)} onChange={(text) => setDraft({ sl: fieldValue(text) })} unit="USD" />
            </div>
            {draft.type === 'market' ? (
              <>
                <LegShare label={fw.tpShare} value={draft.tpPercent} onPick={(tpPercent) => setDraft({ tpPercent })} />
                <LegShare label={fw.slShare} value={draft.slPercent} onPick={(slPercent) => setDraft({ slPercent })} />
              </>
            ) : (
              <p className={s.note}>{fw.legsOnFill}</p>
            )}
          </>
        ) : null}
      </fieldset>
      <div className={f.guard}>
        <span className={f.guardWord}>{fw.guard}</span>
        <span className={f.guardAt} data-plan={plan.kind === 'none' && (plan.why === 'unknown' || plan.why === 'near' || plan.why === 'inside') ? 'warn' : plan.kind}>
          {guardText}
        </span>
        <Info label={fw.guardAbout}>{fw.guardInfo}</Info>
        <Switch on={guardOn} onChange={setGuardOn} label={fw.guard} disabled={busy} />
      </div>
      {/* The key's own Review built while the person types: the tap then only signs and sends. */}
      {connection && keyOpens && built?.kind === 'open' && !built.deposit && order && carried && !liqPast && !busy && block === null && sentIssue === null && !holding && !marginHold && !silent ? (
        <PrepareAhead connection={connection} body={built} draft={draft} />
      ) : null}
      {connection && opensFrom(kind) && !silent && (orderStates?.delegate || oneTapOn) ? (
        <OneTap connection={connection} busy={busy} solText={solText} topUp={depositInOne && wantDeposit !== null ? BigInt(wantDeposit) : null} topUpText={fromWallet} />
      ) : null}
      <BeforeEntry />
      {/* The ticket's foot: the terms' one line, what the engine says and the one action stand together at the foot of what
          the ticket scrolls in — a tall order on a laptop or in a phone's sheet keeps its action in sight, and never without
          its liquidation and fee. */}
      <div className={f.foot}>
        {/* The liquidation and the fee in one line before anything is signed; the rest behind «i». Its height is kept while
            the engine counts, so the button under it never moves. */}
        <div className={s.terms}>
          {onceShown && connection && draft.side ? (
            <>
              <span className={cx(s.fee, f.risk)}>{fw.firstOnce(solText(onboard.costLamports))}</span>
              <Info label={fw.firstOnceAbout}>{fw.firstOnceInfo}</Info>
            </>
          ) : shown ? (
            <>
              <span className={cx(s.fee, f.risk)} aria-busy={figuresRead === 'loading'}>
                {order ? (
                  liquidation ? fw.liqFee(liquidation, feeWord(order.feesUsd)) : fw.feeOnly(feeWord(order.feesUsd))
                ) : figuresRead === 'failed' ? (
                  w.phoenixSilentDot
                ) : sized || figuresRead === 'loading' ? (
                  <span className={s.shimmer} />
                ) : (
                  // No size yet: nothing is being counted, so nothing shimmers — the line keeps its height for the figures.
                  <span className={f.feeRest} aria-hidden="true" />
                )}
              </span>
              {/* «i» only beside figures it explains: with no size yet the row keeps its place, and no lone «i» stands
                  under the switches (the owner's Seeker pass 02.12). */}
              {order || sized || figuresRead !== 'idle' ? (
                <ExplainButton label={fw.breakdown} open={details} controls={detailsId} onToggle={() => setDetails((was) => !was)} />
              ) : (
                <span className={cx(s.explain, f.infoRest)} aria-hidden="true" />
              )}
            </>
          ) : null}
        </div>
        {details && shown ? (
          <ExplainBox id={detailsId}>
            <Rows
              rows={[
                [w.margin, dollars(order?.marginAtLeverageUsd, lang)],
                [w.feesTitle, feeWord(order?.feesUsd)],
                [w.liquidationTitle, liquidation ?? '—'],
                [w.freeAfter, dollars(order?.after?.availableUsd, lang)],
              ]}
            />
            <span className={s.rule} aria-hidden="true" />
            <span className={s.note}>{fw.feeRate(takerPercent, ryntraPercent)}</span>
          </ExplainBox>
        ) : null}
        {order && (!carried || liqPast) ? (
          <p className={s.note} data-tone="warn">
            {liqPast ? fw.liqPast : w.notEnough}
          </p>
        ) : null}
        {notice ? (
          <p className={s.note} data-tone={notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>
            {notice.text}
          </p>
        ) : null}
        {onboardFailed ? (
          <p className={s.note} data-tone="warn" role="status">
            {onboardWords(onboard.code, fw, w, solText(onboard.costLamports !== null && onboard.headroomLamports !== null ? onboard.costLamports + onboard.headroomLamports : onboard.costLamports))}
          </p>
        ) : null}
        {justOpened && !notice ? (
          <p className={s.note} role="status">
            {fw.readyNow}
          </p>
        ) : null}
        {!connection ? (
          picking ? (
            <WalletPick onBack={() => setPicking(false)} />
          ) : (
            <Action className={s.go} onClick={() => connectOrPick(() => setPicking(true))} disabled={Boolean(connecting)} busy={Boolean(connecting)}>
              {connecting ? w.opening(connecting) : w.connectWallet}
            </Action>
          )
        ) : (
          <Action
            className={s.go}
            data-long={goLabel.length > LONG_LABEL || undefined}
            data-side={draft.side ?? undefined}
            disabled={busy || block !== null || (silent ? opening || view.issue !== null : sentIssue !== null || !built || holding || marginHold || stopped)}
            busy={phase === 'reviewing' || (silent && opening && onboard.phase !== 'wallet') || marginHold}
            onClick={() => go(connection)}
          >
            {/* The Guard's figures are counted a beat after the typing: the button says so rather than going without its stop. */}
            {silent && opening ? (onboard.phase === 'wallet' ? w.confirmInWallet : onboard.phase === 'opening' ? w.sending : w.preparing) : silent ? label : phase === 'reviewing' || block !== null || view.issue !== null ? label : sentIssue !== null ? ISSUE_WORDS[sentIssue] : holding ? (plan.kind === 'set' ? fw.guardCant : fw.guardCounting) : goLabel}
          </Action>
        )}
      </div>
    </>
  );
}

/**
 * Trades in one tap: one quiet row beside the Guard — the switch, what it takes once or what the key has left
 * for fees, and «i». Turning it on or off is one wallet signature; while it is on, the ticket's tap sends the trade with
 * no wallet window. Only where the engine opens it to this wallet and the browser makes keys that cannot be exported.
 * `topUp` — the collateral the order on the ticket brings from the wallet: turning on moves it to the account in the
 * same signature, so that order and the ones after it go by the key.
 */
function OneTap({ connection, busy, solText, topUp, topUpText }: { connection: Connection; busy: boolean; solText: (lamports: number | null) => string; topUp: bigint | null; topUpText: string | null }) {
  const fw = useWords(FUT);
  const w = useWords(EX);
  const supported = useDelegate((st) => st.supported);
  const status = useDelegate((st) => st.status);
  const phase = useDelegate((st) => st.phase);
  const action = useDelegate((st) => st.action);
  const code = useDelegate((st) => st.code);
  const owner = useDelegate((st) => st.owner);
  // The sum the move under way was started with: it stays named until the move ends.
  const [inFlight, setInFlight] = useState<string | null>(null);
  // Shown where it may be turned on — or where a key is still the delegate and may only be turned off.
  if (!supported || !status?.account || (!status.open && !status.active) || owner !== connection.address) return null;
  const moving = phase === 'building' || phase === 'wallet' || phase === 'sending' || phase === 'sweeping';
  const on = moving ? action === 'enable' : status.active;
  // The margin turning on moves to the person's own account in the same signature: brought only while named.
  const top = oneTapTopUp({ moving, action, active: status.active, topUp, topUpText, inFlight });
  // What turning on takes in SOL, the dollar account the deposit opens included — the same sum the transaction takes.
  const enableCost = status.enableLamports + (top.deposit !== null ? status.depositRentLamports : 0);
  const text = moving
    ? phase === 'wallet'
      ? w.confirmInWallet
      : action === 'stop'
        ? fw.oneTapStopping
        : phase === 'sweeping'
          ? fw.oneTapReturning
          : phase === 'sending'
          ? w.sending
          : w.preparing
    : phase === 'failed'
      ? code === 'NEEDS_SOL'
        ? fw.oneTapNeedSol(solText(enableCost))
        : code === 'INSUFFICIENT_USDC'
          ? fw.needUsdc
          : code === 'NOT_LANDED'
          ? fw.tryLater
          : fw.oneTapCant
      : status.active
        ? fw.oneTapLeft(solText(status.keyLamports))
        : status.elsewhere
          ? fw.oneTapElsewhere
          : fw.oneTapOnce(solText(enableCost));
  const toAccount = top.amount !== null ? fw.oneTapToAccount(top.amount) : null;
  // A refusal reads whole: its own line under the row, wrapping as it must — never cut to «Не вдалося пере…».
  const refused = !moving && phase === 'failed' ? text : null;
  const warn = !moving && status.active && status.low;
  // On with the order's collateral — only the sum the row names: once through, the account and the wallet are
  // read again, so the ticket counts the order on the account and its tap goes by the key.
  const turnOn = () => {
    const deposit = top.deposit;
    setInFlight(deposit !== null ? top.amount : null);
    void useDelegate
      .getState()
      .enable(connection, deposit)
      .then(() => {
        if (deposit === null) return;
        const exchange = useExchange.getState();
        void exchange.loadAccount();
        void exchange.loadGates();
      })
      .finally(() => setInFlight(null));
  };
  const toggle = (next: boolean) => void (next ? turnOn() : useDelegate.getState().stop(connection));
  // On before the account's swap lock existed: the wallet signs until one signature sets the lock.
  const relock = needsLock(status) && status.open && !moving && phase !== 'failed';
  return (
    <div className={cx(f.guard, f.oneTap)} data-lines={toAccount || refused ? '' : undefined}>
      <span className={f.guardWord}>{fw.oneTap}</span>
      {relock ? (
        <Quiet size="s" className={f.oneTapGo} title={fw.oneTapRelockWhy} onClick={() => void useDelegate.getState().enable(connection)} disabled={busy}>
          {fw.oneTapRelock}
        </Quiet>
      ) : status.active && status.low && status.open && !moving && phase !== 'failed' ? (
        <Quiet size="s" className={f.oneTapGo} title={fw.oneTapLow} onClick={() => void useDelegate.getState().enable(connection)} disabled={busy}>
          {fw.oneTapTopUp}
        </Quiet>
      ) : (
        <span className={f.guardAt} data-plan={warn ? 'warn' : undefined}>
          {refused ? null : text}
        </span>
      )}
      <Info label={fw.oneTapAbout}>{status.elsewhere && !status.active ? `${fw.oneTapElsewhereInfo} ${fw.oneTapInfo}` : fw.oneTapInfo}</Info>
      <Switch on={on} onChange={toggle} label={fw.oneTap} disabled={busy || moving || (!status.open && !status.active)} />
      {refused ? (
        <span className={f.oneTapRefused} role="status">
          {refused}
        </span>
      ) : null}
      {toAccount ? <span className={f.oneTapNote}>{toAccount}</span> : null}
    </div>
  );
}

/** A beat after the order settles: soon enough for a quick tap, late enough not to build every keystroke. */
const PREPARE_AFTER_MS = 350;
/** Built again only while the person is at the ticket: this long after the order they typed last changed. */
const PREPARE_FOR_MS = 60_000;

/**
 * The ticket's open built ahead for the trader's key while it stands: a beat after the order settles, again
 * while the page is in sight and the person was at the ticket within the minute. Nothing is signed, sent or shown from
 * here; the store keeps it only for this very order and takes it on the tap only while it is young (`PREPARED_MS`).
 */
function PrepareAhead({ connection, body, draft }: { connection: Connection; body: OrderBody; draft: Draft }) {
  const key = JSON.stringify(body);
  const latest = useRef(body);
  latest.current = body;
  const since = useRef(0);
  useEffect(() => {
    since.current = Date.now();
  }, [draft]);
  useEffect(() => {
    const ask = () => {
      if (document.hidden || Date.now() - since.current > PREPARE_FOR_MS) return;
      void useExchange.getState().prepare(connection, latest.current);
    };
    const first = window.setTimeout(ask, PREPARE_AFTER_MS);
    const every = window.setInterval(ask, PREPARE_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [connection, key]);
  return null;
}

/** What an opening that did not go says: what the person can do about it, never a code. */
function onboardWords(code: string | null, fw: FW, w: W, need: string): string {
  switch (code) {
    case 'NO_USDC':
      return fw.needUsdc;
    case 'NO_SOL':
      return fw.needSol(need);
    case 'ORDERS_CLOSED':
      return w.notOpen;
    case 'WALLET':
      return fw.walletCant;
    case 'NOT_LANDED':
    case 'TICKET_EXPIRED':
    case 'RATE_LIMITED':
      return fw.tryLater;
    case 'REFUSED':
    case 'SIGNED_MISMATCH':
    case 'NOT_SIGNED':
    case 'TICKET_INVALID':
    case 'BAD_ANSWER':
      return fw.cantStart;
    default:
      return w.phoenixSilentDot;
  }
}

/* --------------------------------------------------------- review, outcome */

const INTENT_TITLE = (intent: Intent, w: W, fw: FW): string => {
  switch (intent.kind) {
    case 'open':
      return w.newPosition;
    case 'scale':
      return fw.modeScale;
    case 'close':
      return w.closePosition(intent.symbol);
    case 'protect':
      return w.tpslOf(intent.symbol);
    case 'cancel':
      return intent.leg ? (intent.leg === 'tp' ? w.cancelTpOf(intent.symbol) : w.cancelSlOf(intent.symbol)) : w.cancelOrderOf(intent.symbol);
    case 'cancelAll':
      return w.cancelOrdersOf(intent.symbol);
    case 'deposit':
      return w.addCollateral;
    case 'withdraw':
      return w.withdrawCollateral;
  }
};

/** A Review being built, or one the engine refused: the action's name and its one line, and «Back». */
function ActionCard() {
  const pending = useExchange((st) => st.pending);
  const result = useExchange((st) => st.result);
  const asking = useExchange((st) => st.asking);
  const phase = useExchange((st) => st.phase);
  const notice = useExchange((st) => st.notice);
  const back = useExchange((st) => st.back);
  const w = useWords(EX);
  const fw = useWords(FUT);
  if (result) return <Outcome result={result} />;
  if (pending) return <ReviewCard pending={pending} />;
  return (
    <div className={f.card} role="status">
      <p className={f.kicker}>{asking ? INTENT_TITLE(asking, w, fw) : w.review}</p>
      {phase === 'reviewing' ? <span className={s.shimmer} /> : notice ? <p className={s.note} data-tone={notice.tone}>{notice.text}</p> : null}
      <Quiet size="s" onClick={back} disabled={phase === 'reviewing'}>
        {w.back}
      </Quiet>
    </div>
  );
}

function orderTitle(review: OrderReview, w: W, fw: FW, lang: ReturnType<typeof useLang>, places: number): string {
  const size = `${amountText(Number(review.sizeUnits), lang, places)} ${review.symbol}`;
  switch (review.kind) {
    case 'open':
      return review.side === 'long' ? w.longSize(size) : w.shortSize(size);
    case 'scale':
      return fw.scaleTitle(review.side === 'long', review.reduceOnly === true, digits(String(review.scale?.count ?? 0), lang), review.symbol);
    case 'reduce':
      return w.closeSize(size);
    case 'protect':
      return w.setTpsl;
    case 'cancel':
      return w.cancelOrder;
    case 'cancelAll':
      return w.cancelCount(review.cancelAll?.count ?? null);
    case 'cancelConditional':
      return review.conditional && review.conditional.legs.length > 1 ? w.cancelTpAndSl : w.cancelTpsl;
  }
}

/** How long the wallet's approval is awaited before the card says where its window may be. */
const WALLET_HINT_MS = 8_000;

/** The Review: what is signed, its terms in one line, the price it fills at; each fee and the rest behind «i». */
function ReviewCard({ pending }: { pending: Pending }) {
  const phase = useExchange((st) => st.phase);
  const notice = useExchange((st) => st.notice);
  const confirm = useExchange((st) => st.confirm);
  const back = useExchange((st) => st.back);
  const connection = useWallet((st) => st.connection);
  const w = useWords(EX);
  const lang = useLang();
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const fw = useWords(FUT);
  const unit = useUnits()(pending.kind === 'order' ? pending.review.symbol : 'USDC');
  const cut = pending.kind === 'order' && pending.body.kind === 'reduce' && pending.body.close !== true;
  const placed = useGuard((st) => st.placed);
  const body = pending.kind === 'order' ? pending.body : null;
  const guarded = Boolean(placed && body && (body.kind === 'open' || body.kind === 'protect') && body.sl === placed.sl && symbolKey(body.symbol) === symbolKey(placed.symbol));
  const stopWord = guarded ? fw.guard : w.stopLoss;
  let stopPast = false;
  const locked = LOCKED.has(phase);
  const mine = connection?.address === pending.owner;
  const terms = pending.kind === 'order' ? reviewTerms(pending.review) : null;
  const title =
    pending.kind === 'order'
      ? pending.review.kind === 'scale'
        ? orderTitle(pending.review, w, fw, lang, unit.places)
        : terms
          ? pending.review.kind === 'reduce'
            ? cut
              ? fw.cutTitle
              : w.closeTitle
            : pending.review.side === 'long'
              ? w.longTitle
              : w.shortTitle
          : orderTitle(pending.review, w, fw, lang, unit.places)
      : (pending.review.action === 'deposit' ? w.addAmount : w.withdrawAmount)(dollars(Number(pending.review.amount) / 1e6, lang));
  // A trade the device's key signs: no wallet window — the button sends it.
  const keySigns = pending.kind === 'order' && Boolean(pending.body.signer);
  // «With a floor»: the bet rides in the same approval — with the trader's key, the wallet's one window.
  const floor = useFloorHere(pending);
  const delegated = keySigns && !floor.goes;
  const label = floor.building ? w.preparing : phase === 'wallet' || phase === 'sending' ? (delegated ? w.sending : phase === 'wallet' ? w.confirmInWallet : w.sending) : phase === 'reviewing' ? w.refreshing : delegated ? fw.sendTrade : w.signInWallet;
  const sign = (conn: Connection) => (floor.goes ? useFloor.getState().confirm(conn) : confirm(conn));
  const rows: [string, string][] = [];
  const more: [string, string][] = [];
  if (pending.kind === 'order') {
    const review = pending.review;
    const isScale = review.kind === 'scale' && Boolean(review.scale);
    const trades = review.kind === 'open' || review.kind === 'scale' || review.kind === 'reduce';
    const legs = review.kind === 'open' || review.kind === 'protect';
    if (trades) rows.push([w.positionValue, dollars(review.notionalUsd, lang)]);
    if (isScale && review.scale) {
      rows.push([fw.scaleRange, `${perpPrice(review.scale.fromUsd, unit.tick, lang)} – ${perpPrice(review.scale.toUsd, unit.tick, lang)}`]);
      rows.push([fw.scaleAverage, perpPrice(review.scale.averageUsd, unit.tick, lang)]);
      const flags = [review.tif === 'post_only' ? fw.scaleMakerOnly : fw.tifGtc, review.scale.reduceOnly ? fw.scaleReduceOnly : ''].filter(Boolean).join(' · ');
      if (flags) rows.push([fw.fill, flags]);
      const batchCount = review.transactions?.length ?? 1;
      rows.push([fw.scaleBatches, fw.scaleOneApproval(digits(String(batchCount), lang))]);
      if (review.scale.partialAfter) more.push([fw.scaleBatches, fw.scalePartialPreview]);
    }
    // The margin this one signature brings from the wallet.
    if (review.depositUsd) rows.push([w.fromWallet, dollars(review.depositUsd, lang)]);
    if (trades && !isScale) rows.push([review.type === 'limit' && review.kind === 'open' ? w.limitPrice : w.fillsNoWorse, perpPrice(review.priceUsd, unit.tick, lang)]);
    if (review.clearsLegs && review.kind !== 'cancelConditional') rows.push([w.currentTpsl, w.replaced]);
    // A leg on a part of the position says which part; the whole position needs no word.
    const part = (percent: number | null | undefined) => (percent != null && percent !== DEFAULT_LEG_PERCENT ? ` · ${fw.sharePart(percentText(percent, lang, 0))}` : '');
    if (legs && review.tpUsd !== null) rows.push([w.takeProfit, `${perpPrice(review.tpUsd, unit.tick, lang)}${part(review.tpPercent)}`]);
    if (legs && review.slUsd !== null) rows.push([stopWord, `${perpPrice(review.slUsd, unit.tick, lang)}${part(review.slPercent)}`]);
    // Phoenix's own liquidation after the order: a stop at or past it is said before the signature.
    if (legs && review.slUsd !== null && review.after?.liquidationUsd != null && review.side && stopState(review.side, review.slUsd, review.after.liquidationUsd) === 'past') stopPast = true;
    if (review.kind === 'protect' && review.tpUsd === null && review.slUsd === null) rows.push([w.tpsl, w.lifted]);
    if (review.conditional && review.conditional.tpUsd !== null) rows.push([w.takeProfit, perpPrice(review.conditional.tpUsd, unit.tick, lang)]);
    if (review.conditional && review.conditional.slUsd !== null) rows.push([w.stopLoss, perpPrice(review.conditional.slUsd, unit.tick, lang)]);
    if (trades) {
      more.push([w.phoenixFee, review.fees.venueUsd === null ? w.onTheFill : dollars(review.fees.venueUsd, lang)]);
      if (review.fees.builderBps > 0) more.push([w.ryntraFee, review.fees.builderUsd === null ? w.onTheFill : dollars(review.fees.builderUsd, lang)]);
      if (review.impact) more.push([w.priceImpact, percentText(review.impact.percent, lang, 2)]);
      if (review.after) more.push([w.leverageAfter, leverageText(review.after.leverage, lang)], [w.freeAfter, dollars(review.after.freeCollateralUsd, lang)]);
    }
    more.push([w.networkFee, `${digits((Number(review.networkFeeLamports) / 1e9).toFixed(6), lang)} SOL`]);
  } else {
    const review = pending.review;
    const deposit = review.action === 'deposit';
    rows.push([deposit ? w.fromWallet : w.fromPhoenix, dollars(Number(review.amount) / 1e6, lang)], [deposit ? w.toPhoenix : w.toWallet, dollars(Number(review.receive) / 1e6, lang)]);
    if (review.phoenixFee !== '0') rows.push([w.phoenixKeeps, dollars(Number(review.phoenixFee) / 1e6, lang)]);
    more.push([w.networkFee, `${digits((Number(review.networkFeeLamports) / 1e9).toFixed(6), lang)} SOL`]);
  }
  if (pending.review.rentLamports !== '0') more.push([w.rent, `${digits((Number(pending.review.rentLamports) / 1e9).toFixed(6), lang)} SOL`]);
  // One tap: a delegate's Review goes on by itself — unless it is a multi-order Scale ladder (always reviewed first)
  // or has something to say (a stop past the liquidation, a notice), which stays on screen for the person's own tap.
  const sentFor = useRef<number | null>(null);
  const isScaleReview = pending.kind === 'order' && pending.review.kind === 'scale' && Boolean(pending.review.scale);
  // With a floor, it goes by itself once the bet is built — the wallet's window for the bet is then the one confirmation.
  const goesBySelf = keySigns && !isScaleReview && mine && phase === 'idle' && !stopPast && !notice && sentFor.current !== pending.at && (floor.goes ? floor.stage === 'ready' : !floor.building && !floor.unbuilt);
  useEffect(() => {
    if (!goesBySelf || !connection) return;
    sentFor.current = pending.at;
    void sign(connection);
    // `sign` follows the floor's stage, which `goesBySelf` already carries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goesBySelf, connection, pending.at]);
  // The wallet's approval awaited a while: an extension often raises its request behind the page, so the card says
  // where to look. The line stays through a Review built again for the same press, and goes with the wait.
  const askingWallet = phase === 'wallet' && !delegated;
  const held = BUSY.has(phase) && !delegated;
  const [walletLate, setWalletLate] = useState(false);
  useEffect(() => {
    if (!askingWallet) return;
    const timer = setTimeout(() => setWalletLate(true), WALLET_HINT_MS);
    return () => clearTimeout(timer);
  }, [askingWallet]);
  useEffect(() => {
    if (!held) setWalletLate(false);
  }, [held]);
  const scaleReview = isScaleReview && pending.kind === 'order' ? pending.review.scale! : null;
  const scaleBuys = isScaleReview && pending.kind === 'order' ? (pending.review.side === 'long') !== Boolean(scaleReview?.reduceOnly) : true;
  const scaleMaxNotional = scaleReview ? Math.max(...scaleReview.rungs.map((r) => r.notionalUsd), 1) : 1;
  return (
    <div className={f.card}>
      <p className={f.kicker}>{w.reviewOf(pending.kind === 'order' ? w.perp(pending.review.symbol) : 'USDC')}</p>
      <p
        className={f.title}
        data-side={
          pending.kind === 'order' && (pending.review.kind === 'scale' || (terms && pending.review.kind === 'open'))
            ? pending.review.side
            : undefined
        }
      >
        {title}
      </p>
      {terms ? <p className={f.terms}>{termsLine(terms)}</p> : null}
      <Rows rows={rows} />
      {scaleReview && pending.kind === 'order' ? (
        <div className={f.scaleBox} aria-label={fw.scalePreview} data-scale-review-rungs="">
          <ol className={f.scaleList}>
            {scaleReview.rungs.map((rung, idx) => {
              const pct = Math.max(8, Math.round((rung.notionalUsd / scaleMaxNotional) * 100));
              return (
                <li key={`${rung.priceTicks}-${idx}`} className={f.scaleItem} data-side={scaleBuys ? 'buy' : 'sell'} style={{ ['--share' as string]: `${pct}%` }}>
                  <span className={f.scalePrice}>{perpPrice(rung.priceUsd, unit.tick, lang)}</span>
                  <span className={f.scaleQty}>{`${digits(rung.sizeUnits, lang)} ${pending.review.symbol}`}</span>
                  <span className={f.scaleUsd}>{dollars(rung.notionalUsd, lang)}</span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
      <div className={s.terms}>
        <span className={s.fee}>{w.details}</span>
        <ExplainButton label={w.details} open={details} controls={detailsId} onToggle={() => setDetails((was) => !was)} />
      </div>
      {details ? (
        <ExplainBox id={detailsId}>
          <Rows rows={more} />
        </ExplainBox>
      ) : null}
      {stopPast ? (
        <p className={s.note} data-tone="warn">
          {fw.stopPastLiq}
        </p>
      ) : null}
      {notice ? (
        <p className={s.note} data-tone={notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>
          {notice.text}
        </p>
      ) : null}
      {floor.shown ? <FloorReview /> : null}
      {walletLate && askingWallet ? (
        <p className={s.note} role="status">
          {fw.walletWindow}
        </p>
      ) : null}
      <Action className={s.go} disabled={!mine || BUSY.has(phase) || floor.building || floor.busy} busy={locked || phase === 'reviewing' || floor.building} onClick={() => connection && void sign(connection)}>
        {mine ? label : w.connectThisWallet}
      </Action>
      <Quiet size="s" full onClick={() => (useFloor.getState().reset(), back())} disabled={BUSY.has(phase) || floor.busy}>
        {w.back}
      </Quiet>
    </div>
  );
}

const OUTCOME: Readonly<Record<string, Readonly<{ kicker: TextKey<typeof EX>; tone: 'ok' | 'warn' | 'error' }>>> = {
  filled: { kicker: 'outFilled', tone: 'ok' },
  partial: { kicker: 'outPartial', tone: 'warn' },
  accepted: { kicker: 'outAccepted', tone: 'ok' },
  set: { kicker: 'outSet', tone: 'ok' },
  cancelled: { kicker: 'outCancelled', tone: 'ok' },
  pending: { kicker: 'outPending', tone: 'warn' },
  failed: { kicker: 'outFailed', tone: 'error' },
  done: { kicker: 'outDone', tone: 'ok' },
};

/** An order on the chain whose fill Phoenix is still writing: it is through, so the kicker is not a warning. */
const READING = { kicker: 'outPending', tone: 'ok' } as const;

/** What became of the action: the chain's word, what filled and at what price, the fee, the result of a close. */
function Outcome({ result }: { result: Result }) {
  const back = useExchange((st) => st.back);
  const recheck = useExchange((st) => st.recheck);
  const rechecking = useExchange((st) => st.rechecking);
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  const [why, setWhy] = useState(false);
  const whyId = useId();
  const outcome = result.receipt.outcome;
  const isScaleOutcome = result.kind === 'order' && result.review.kind === 'scale';
  const scaleBatchPartial = isScaleOutcome && outcome === 'partial' && !result.receipt.landed;
  // On the chain, Phoenix's record of the fill still to come: through, so the kicker is not a warning.
  const through = result.kind === 'order' && outcome === 'pending' && (result.reading === true || result.receipt.landed);
  const words = through ? READING : (OUTCOME[outcome] ?? OUTCOME.pending!);
  const kickerText = scaleBatchPartial ? fw.scalePartial : w[words.kicker];
  const unit = useUnits()(result.kind === 'order' ? result.review.symbol : 'USDC');
  const signature = result.receipt.signature;
  let title: string;
  let line: string | null = null;
  const rows: [string, string][] = [];
  if (result.kind === 'order') {
    const review = result.review;
    const fills = result.receipt.fills;
    const batches = result.receipt.batches;
    title = fills ? (review.kind === 'reduce' ? w.closedSize : review.side === 'long' ? w.longSize : w.shortSize)(`${amountText(fills.sizeUnits, lang, unit.places)} ${review.symbol}`) : orderTitle(review, w, fw, lang, unit.places);
    if (review.kind === 'scale' && review.scale) {
      const landedOrders = batches?.length
        ? batches.reduce((acc, b) => acc + (b.state === 'LANDED' ? (b.rungs ?? 0) : 0), 0)
        : outcome === 'accepted' || outcome === 'filled' || outcome === 'partial'
          ? review.scale.count
          : 0;
      const failedOrders = batches?.length ? batches.reduce((acc, b) => acc + (b.state === 'FAILED' ? (b.rungs ?? 0) : 0), 0) : 0;
      const skippedOrders = batches?.length ? batches.reduce((acc, b) => acc + (b.state === 'NOT_SENT' ? (b.rungs ?? 0) : 0), 0) : 0;
      if (scaleBatchPartial) {
        line = fw.scalePartialLine(
          landedOrders > 0 ? digits(String(landedOrders), lang) : '',
          failedOrders > 0 ? digits(String(failedOrders), lang) : '',
          skippedOrders > 0 ? digits(String(skippedOrders), lang) : '',
        );
      } else if (outcome !== 'failed') {
        line = `${fw.scalePlaced(digits(String(landedOrders), lang), digits(String(review.scale.count), lang))} · ${fw.scaleAverage} ${perpPrice(review.scale.averageUsd, unit.tick, lang)}`;
      }
    } else if (outcome === 'accepted') {
      line = w.restingAt(perpPrice(review.priceUsd, unit.tick, lang));
    }
    if (outcome === 'cancelled' && (review.kind === 'open' || review.kind === 'reduce')) line = w.nothingFilled;
    if (fills) {
      rows.push([w.averagePrice, perpPrice(fills.averageUsd, unit.tick, lang)], [w.feesTitle, dollars(fills.feeUsd, lang)]);
      if (review.kind === 'reduce') rows.push([w.realisedTitle, dollars(fills.realizedPnlUsd, lang, true)]);
    }
    // The margin the same signature brought: in the account whatever the order did.
    if (review.depositUsd && outcome !== 'failed' && outcome !== 'pending') rows.push([w.toPhoenix, dollars(review.depositUsd, lang)]);
  } else {
    const moved = result.receipt.movedMicro;
    title = (result.review.action === 'deposit' ? w.added : w.withdrew)(dollars(Number(moved ?? BigInt(result.review.receive)) / 1e6, lang));
  }
  // Landed, and Phoenix's record of the fill on its way: said so, with nothing to check again.
  const reading = result.kind === 'order' && result.reading === true && outcome === 'pending';
  if (outcome === 'failed') line = w.onlyFee;
  if (outcome === 'pending') line = reading ? fw.confirmedWait : through ? fw.confirmedLate : w.notConfirmed;
  const rawReason = outcome === 'failed' || outcome === 'partial' ? result.receipt.reason : null;
  const reason = !rawReason
    ? null
    : rawReason === 'RATE_LIMITED'
      ? fw.scaleStepRateLimit
      : isScaleOutcome
        ? fw.scaleStepRefused
        : rawReason;
  const batches = result.kind === 'order' ? result.receipt.batches : undefined;
  return (
    <div className={f.card} role="status">
      <p className={f.kicker} data-tone={words.tone}>
        {kickerText}
      </p>
      <p className={f.title}>{title}</p>
      {line ? <p className={f.terms}>{line}</p> : null}
      {reason ? (
        <div className={s.terms}>
          <span className={s.fee}>{w.why}</span>
          <ExplainButton label={w.why} open={why} controls={whyId} onToggle={() => setWhy((was) => !was)} />
        </div>
      ) : null}
      {why && reason ? <ExplainBox id={whyId}>{reason}</ExplainBox> : null}
      {rows.length ? <Rows rows={rows} /> : null}
      {batches && batches.length > 1 ? (
        <ol className={f.batchList}>
          {batches.map((batch, index) => (
            <li key={`${batch.signature}-${index}`} className={f.batchRow} data-state={batch.state}>
              <span>
                {batch.rungs ? fw.scaleRungsOf(digits(String(batch.rungs), lang)) : digits(String(index + 1), lang)} ·{' '}
                {batch.state === 'LANDED' ? fw.scaleStepDone : batch.state === 'FAILED' ? fw.scaleStepFailed : batch.state === 'NOT_SENT' ? fw.scaleStepSkipped : fw.scaleStepPending}
              </span>
              {batch.state !== 'NOT_SENT' && batch.signature ? <TxLink signature={batch.signature} /> : null}
            </li>
          ))}
        </ol>
      ) : signature ? (
        <TxLink signature={signature} />
      ) : null}
      {outcome === 'pending' && !reading ? (
        <Quiet size="s" full disabled={rechecking} onClick={() => void recheck()}>
          {rechecking ? fw.scaleStepPending : w.checkAgain}
        </Quiet>
      ) : null}
      {result.kind === 'order' && result.intent.kind === 'open' ? <FloorAfter owner={result.owner} symbol={result.review.symbol} /> : null}
      <Action className={s.go} onClick={() => (useFloor.getState().reset(), back())}>
        {w.done}
      </Action>
    </div>
  );
}

const v1Of = (wallet: string): boolean => {
  try {
    return walletSignsV1(wallet);
  } catch {
    return false;
  }
};

/** A leg's share of the position, in one tap: 25 · 50 · 75 · 100 %; any other share is typed in the order's settings. */
function LegShare({ label, value, onPick }: { label: string; value: number; onPick: (percent: number) => void }) {
  const lang = useLang();
  return (
    <div className={cx(s.shares, f.legShare)}>
      <span className={f.guardWord} aria-hidden="true">
        {label}
      </span>
      <Shares
        label={label}
        options={LEG_PERCENT_CHOICES.map((percent) => ({ id: String(percent), label: `${digits(String(percent), lang)}%` }))}
        value={LEG_PERCENT_CHOICES.includes(value) ? String(value) : null}
        onPick={(id) => onPick(Number(id))}
      />
    </div>
  );
}

const TIF_WORD: Readonly<Record<PerpTif, 'tifFok' | 'tifIoc' | 'tifGtc' | 'tifPost'>> = { fok: 'tifFok', ioc: 'tifIoc', gtc: 'tifGtc', post_only: 'tifPost' };

/** What the order's settings stand at now, in one line: the slippage and how the order fills. */
function moreLine(draft: Draft, fw: FW, lang: ReturnType<typeof useLang>): string {
  const mode = draft.type === 'limit' ? 'limit' : 'market';
  const tif = tifOf(mode, draft.tif);
  const slip = percentText(draft.slippageBps / 100, lang, draft.slippageBps % 10 === 0 ? 1 : 2);
  return mode === 'market' ? fw.moreLine(slip, fw[TIF_WORD[tif]]) : fw.moreLimitLine(fw[TIF_WORD[tif]]);
}

/**
 * The order's settings, opened from the order type's row: how the order fills, the slippage a
 * market order goes with — the person's own, any they choose — a leg's own share, and Phoenix's own bounds in one line.
 */
function OrderMore({ id, draft, setDraft, busy, tick, minSize, maxLeverage }: { id: string; draft: Draft; setDraft: (patch: Partial<Draft>) => void; busy: boolean; tick: number | null; minSize: string; maxLeverage: number | null | undefined }) {
  const fw = useWords(FUT);
  const lang = useLang();
  const [ownSlip, setOwnSlip] = useState('');
  const [ownTp, setOwnTp] = useState('');
  const [ownSl, setOwnSl] = useState('');
  const mode = draft.type === 'limit' ? 'limit' : 'market';
  const market = mode === 'market';
  const tif = tifOf(mode, draft.tif);
  const tifs = market ? MARKET_TIFS : LIMIT_TIFS;
  return (
    <ExplainBox id={id}>
      <span className={s.note}>{moreLine(draft, fw, lang)}</span>
      <fieldset className={s.group} disabled={busy}>
        <Tabs bare label={fw.fill} value={tif} onChange={(next) => setDraft({ tif: next })} items={tifs.map((entry) => ({ id: entry, label: fw[TIF_WORD[entry]] }))} />
      </fieldset>
      {market ? (
        <fieldset className={cx(s.group, s.shares)} disabled={busy}>
          <Shares
            label={fw.slippage}
            options={SLIPPAGE_CHOICES_BPS.map((bps) => ({ id: String(bps), label: percentText(bps / 100, lang, bps % 100 === 0 ? 0 : 1) }))}
            value={SLIPPAGE_CHOICES_BPS.includes(draft.slippageBps) ? String(draft.slippageBps) : null}
            onPick={(bps) => {
              setOwnSlip('');
              setDraft({ slippageBps: Number(bps) });
            }}
          />
          <AmountField
            size="s"
            label={fw.slippageOwn}
            value={fieldText(ownSlip)}
            onChange={(text) => {
              const value = fieldValue(text);
              setOwnSlip(value);
              const bps = slippageOfText(value);
              if (bps !== null) setDraft({ slippageBps: bps });
            }}
            unit="%"
            placeholder={digits('0.5', lang)}
          />
        </fieldset>
      ) : null}
      {market && draft.tpsl ? (
        <div className={f.pair}>
          <AmountField size="s" label={fw.tpShareOwn} value={fieldText(ownTp)} onChange={(text) => ownShare(fieldValue(text), setOwnTp, (tpPercent) => setDraft({ tpPercent }))} unit="%" placeholder={digits(String(draft.tpPercent), lang)} />
          <AmountField size="s" label={fw.slShareOwn} value={fieldText(ownSl)} onChange={(text) => ownShare(fieldValue(text), setOwnSl, (slPercent) => setDraft({ slPercent }))} unit="%" placeholder={digits(String(draft.slPercent), lang)} />
        </div>
      ) : null}
      <span className={s.note}>{fw.phoenixLimits(tick !== null ? perpPrice(tick, tick, lang) : '—', minSize, leverageText(maxLeverage ?? null, lang))}</span>
    </ExplainBox>
  );
}

/** A leg's own share as typed: kept as text while it is typed, sent to the draft once it is a whole 1 … 100. */
function ownShare(text: string, keep: (text: string) => void, set: (percent: number) => void): void {
  keep(text);
  const percent = legPercentOfText(text);
  if (percent !== null) set(percent);
}

/** Where the Guard stands for this order, in a few words: its price, the person's own stop, the position's, after a fill. */
function guardLine(plan: GuardPlan, on: boolean, connected: boolean, fw: (typeof FUT)['en'], price: (value: number) => string): string {
  if (!on) return '';
  switch (plan.kind) {
    case 'set':
      return plan.move ? fw.guardMoveTo(price(plan.price)) : price(plan.price);
    case 'own':
      return plan.past ? fw.guardOwnPast : fw.guardOwn;
    case 'stands':
      return fw.guardStands(price(plan.price));
    case 'limit':
      return fw.guardLimit;
    case 'wait':
      return connected ? '…' : '';
    case 'none':
      if (!connected) return '';
      return plan.why === 'inside' ? fw.guardInside : plan.why === 'free' ? fw.guardFree : plan.why === 'unknown' ? fw.guardUnknown : plan.why === 'near' ? fw.guardNear : plan.why === 'against' ? fw.guardAgainst : plan.why === 'partial' ? fw.guardPartial : '';
  }
}

/** The last figures of the same question (all but the size) when its size is within 5% of the one asked now. */
function nearOrder(figures: Readonly<{ key: string; value: { order: TicketOrder | null } }> | null, query: Parameters<typeof maxKeyOf>[0] | null, lots: bigint | null): TicketOrder | null {
  if (!figures || !query || lots === null || lots <= 0n) return null;
  const parts = figures.key.split('|');
  const then = parts.pop();
  if (parts.join('|') !== maxKeyOf(query) || !then || !/^\d+$/.test(then)) return null;
  const now = Number(lots);
  return Math.abs(Number(then) - now) / now <= 0.05 ? figures.value.order : null;
}
