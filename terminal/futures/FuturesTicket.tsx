'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ACCOUNT_WORDS, ACCOUNT_STALE_MS, accountKind, collateralOf, healthOf, HEALTH_WORDS, opensFrom, type AccountKind } from '@/city/lib/exchange/account';
import type { OrderReview, TicketFigures } from '@/city/lib/exchange/engine';

type TicketOrder = NonNullable<TicketFigures['order']>;
import { plainPrice } from '@/city/lib/exchange/format';
import { STATE_WORDS, tradable, unitsOf } from '@/city/lib/exchange/markets';
import { onboardingOf, onboardingWords, PHOENIX_URL } from '@/city/lib/exchange/onboarding';
import { leverageAt, leverageMarks, placeOfLeverage, sizeView, SLIDER_STEPS } from '@/city/lib/exchange/sizing';
import { BUSY, collateralCheck, LOCKED, maxText, ticketView, useExchange, type Connection, type Intent, type Pending, type Result } from '@/city/lib/exchange/store';
import { reviewTerms, termsLine } from '@/city/lib/exchange/terms';
import { draftIssue, ISSUE_WORDS, legPercentOfText, maxKeyOf, openBody, SHARES, slippageOfText, type Draft } from '@/city/lib/exchange/ticket';
import { EX_TERMS } from '@/city/lib/exchange/words';
import { digits, useWords, type TextKey } from '@/city/lib/i18n/dict';
import { fieldText, fieldValue } from '@/city/lib/i18n/figures';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { stateOf, symbolKey, tickUsd } from '@/lib/phoenix/market-data';
import { DEFAULT_LEG_PERCENT, LEG_PERCENT_CHOICES, LIMIT_TIFS, MARKET_TIFS, SLIPPAGE_CHOICES_BPS, tifOf, unitsTextFromLots, type PerpTif } from '@/lib/phoenix/orders-model';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { Action, AmountField, Chip, Icon, Info, Panel, Quiet, Segment, Shares, Slider, Switch, SwitchRow, Tabs, cx } from '@/terminal/ui';
import { EX } from '@/city/components/exchange/words';
import { ExplainBox, ExplainButton, LONG_LABEL, Rows, TxLink, connectOrPick } from '@/terminal/coin/parts';
import { WalletPick } from '@/terminal/coin/WalletPick';
import { amountText, dollars, leverageText, percentText, perpPrice } from './figures';
import { guardPlan, ticketDraft, type GuardPlan } from './guard-order';
import { stopState } from './guard';
import { heldOf } from './held';
import { useGuard } from './guard-store';
import { collateralRoom, openMoney, reviewMoney } from './money';
import { useOpenAccount } from './open-account';
import { useDelegate } from './delegate-store';
import { needsLock } from './delegate-key';
import { useUnits } from './useUnits';
import { FUT } from './words';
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
 * place until it is done. Every figure is the engine's; nothing is signed but by the person's wallet, on the Review.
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
  const view = useMemo(
    () => ticketView({ symbol, markets, owner, draft, figures, maxFor, orderStates, collateralStates }),
    // `walletV1` turns the wallet's margin on and off (`useFutures`): the question changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [symbol, markets, owner, draft, figures, maxFor, orderStates, collateralStates, walletV1],
  );
  const market = view.market;
  const guardOn = useGuard((st) => st.on);
  const setGuardOn = useGuard((st) => st.setOn);
  const accountRead = useExchange((st) => st.account);
  // The cross position of this market the order meets: its side, the TP/SL Phoenix keeps for it, whether that is all.
  const held = useMemo(() => heldOf(accountRead.value, markets.value?.markets ?? [], symbol), [accountRead.value, markets.value, symbol]);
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
  const units = unitsOf(market);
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
  const goLabel = fromWallet && label === verb ? fw.withMargin(verb, fromWallet) : label;
  // What stands between the order as it is sent and a Review: the ticket's own issue, else one a kept leg brings.
  const sentIssue = view.issue ?? draftIssue(sent, market, view.lots);
  const guardBody = plan.kind === 'set' ? built : null;
  const holding = guardOn && draft.type === 'market' && Boolean(connection) && opensFrom(kind) && (plan.kind === 'wait' || (plan.kind === 'set' && !(guardBody?.kind === 'open' && guardBody.sl)));
  // The margin's own wait: the button keeps its words and shows it is counting — never the Guard's.
  const marginHold = awaitingMargin && Boolean(connection) && opensFrom(kind);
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
    void review(connection, { kind: 'open' }, built);
  };
  const guardKey = `${market.symbol}:${draft.side}:${draft.type}`;
  // No size chosen yet (after a trade that took the whole margin, «Max» is nothing): no order, no stop to speak of —
  // the Guard keeps quiet rather than warn about a liquidation price no order has (the owner's shot 29.11).
  const sized = view.lots !== null && view.lots > 0n;
  const guardNow = sized ? guardLine(plan, guardOn, connection !== null, fw, (price) => perpPrice(price, tick, lang)) : '';
  if (plan.kind !== 'wait') lastGuard.current = { key: guardKey, text: guardNow };
  const guardText = plan.kind === 'wait' && lastGuard.current?.key === guardKey ? lastGuard.current.text : guardNow;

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
      <fieldset className={cx(s.group, f.typeRow)} disabled={busy}>
        <Tabs
          fill
          label={w.orderType}
          value={draft.type}
          onChange={(type) => setDraft({ type })}
          items={[
            { id: 'market', label: w.marketOrder },
            { id: 'limit', label: w.limitOrder },
          ]}
        />
        <button type="button" className={s.explain} aria-label={fw.more} title={moreLine(draft, fw, lang)} aria-expanded={more} aria-controls={more ? moreId : undefined} onClick={() => setMore((was) => !was)}>
          <Icon name="tools" size="s" />
        </button>
      </fieldset>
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
      {connection && opensFrom(kind) && !silent && (orderStates?.delegate || oneTapOn) ? <OneTap connection={connection} busy={busy} solText={solText} /> : null}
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
              {order ? (liquidation ? fw.liqFee(liquidation, feeWord(order.feesUsd)) : fw.feeOnly(feeWord(order.feesUsd))) : figuresRead === 'failed' ? w.phoenixSilentDot : <span className={s.shimmer} />}
            </span>
            <ExplainButton label={fw.breakdown} open={details} controls={detailsId} onToggle={() => setDetails((was) => !was)} />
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
      {order && !carried ? (
        <p className={s.note} data-tone="warn">
          {w.notEnough}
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
          disabled={busy || block !== null || (silent ? opening || view.issue !== null : sentIssue !== null || !built || holding || marginHold)}
          busy={phase === 'reviewing' || (silent && opening && onboard.phase !== 'wallet') || marginHold}
          onClick={() => go(connection)}
        >
          {/* The Guard's figures are counted a beat after the typing: the button says so rather than going without its stop. */}
          {silent && opening ? (onboard.phase === 'wallet' ? w.confirmInWallet : onboard.phase === 'opening' ? w.sending : w.preparing) : silent ? label : phase === 'reviewing' || block !== null || view.issue !== null ? label : sentIssue !== null ? ISSUE_WORDS[sentIssue] : holding ? (plan.kind === 'set' ? fw.guardCant : fw.guardCounting) : goLabel}
        </Action>
      )}
    </>
  );
}

/**
 * Trades in one tap: one quiet row beside the Guard — the switch, what it takes once or what the key has left
 * for fees, and «i». Turning it on or off is one wallet signature; while it is on, the ticket's tap sends the trade with
 * no wallet window. Only where the engine opens it to this wallet and the browser makes keys that cannot be exported.
 */
function OneTap({ connection, busy, solText }: { connection: Connection; busy: boolean; solText: (lamports: number | null) => string }) {
  const fw = useWords(FUT);
  const w = useWords(EX);
  const supported = useDelegate((st) => st.supported);
  const status = useDelegate((st) => st.status);
  const phase = useDelegate((st) => st.phase);
  const action = useDelegate((st) => st.action);
  const code = useDelegate((st) => st.code);
  const owner = useDelegate((st) => st.owner);
  // Shown where it may be turned on — or where a key is still the delegate and may only be turned off.
  if (!supported || !status?.account || (!status.open && !status.active) || owner !== connection.address) return null;
  const moving = phase === 'building' || phase === 'wallet' || phase === 'sending' || phase === 'sweeping';
  const on = moving ? action === 'enable' : status.active;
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
        ? fw.oneTapNeedSol(solText(status.enableLamports))
        : code === 'NOT_LANDED'
          ? fw.tryLater
          : fw.oneTapCant
      : status.active
        ? fw.oneTapLeft(solText(status.keyLamports))
        : status.elsewhere
          ? fw.oneTapElsewhere
          : fw.oneTapOnce(solText(status.enableLamports));
  const warn = !moving && (phase === 'failed' || (status.active && status.low));
  const toggle = (next: boolean) => void (next ? useDelegate.getState().enable(connection) : useDelegate.getState().stop(connection));
  // On before the account's swap lock existed: the wallet signs until one signature sets the lock.
  const relock = needsLock(status) && status.open && !moving && phase !== 'failed';
  return (
    <div className={cx(f.guard, f.oneTap)}>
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
        <span className={f.guardAt} data-plan={warn ? 'warn' : undefined} role={phase === 'failed' ? 'status' : undefined}>
          {text}
        </span>
      )}
      <Info label={fw.oneTapAbout}>{fw.oneTapInfo}</Info>
      <Switch on={on} onChange={toggle} label={fw.oneTap} disabled={busy || moving || (!status.open && !status.active)} />
    </div>
  );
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

const INTENT_TITLE = (intent: Intent, w: W): string => {
  switch (intent.kind) {
    case 'open':
      return w.newPosition;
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
  if (result) return <Outcome result={result} />;
  if (pending) return <ReviewCard pending={pending} />;
  return (
    <div className={f.card} role="status">
      <p className={f.kicker}>{asking ? INTENT_TITLE(asking, w) : w.review}</p>
      {phase === 'reviewing' ? <span className={s.shimmer} /> : notice ? <p className={s.note} data-tone={notice.tone}>{notice.text}</p> : null}
      <Quiet size="s" onClick={back} disabled={phase === 'reviewing'}>
        {w.back}
      </Quiet>
    </div>
  );
}

function orderTitle(review: OrderReview, w: W, lang: ReturnType<typeof useLang>, places: number): string {
  const size = `${amountText(Number(review.sizeUnits), lang, places)} ${review.symbol}`;
  switch (review.kind) {
    case 'open':
      return review.side === 'long' ? w.longSize(size) : w.shortSize(size);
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
      ? terms
        ? pending.review.kind === 'reduce'
          ? cut
            ? fw.cutTitle
            : w.closeTitle
          : pending.review.side === 'long'
            ? w.longTitle
            : w.shortTitle
        : orderTitle(pending.review, w, lang, unit.places)
      : (pending.review.action === 'deposit' ? w.addAmount : w.withdrawAmount)(dollars(Number(pending.review.amount) / 1e6, lang));
  // A trade the device's key signs: no wallet window — the button sends it.
  const delegated = pending.kind === 'order' && Boolean(pending.body.signer);
  const label = phase === 'wallet' || phase === 'sending' ? (delegated ? w.sending : phase === 'wallet' ? w.confirmInWallet : w.sending) : phase === 'reviewing' ? w.refreshing : delegated ? fw.sendTrade : w.signInWallet;
  const rows: [string, string][] = [];
  const more: [string, string][] = [];
  if (pending.kind === 'order') {
    const review = pending.review;
    const trades = review.kind === 'open' || review.kind === 'reduce';
    const legs = review.kind === 'open' || review.kind === 'protect';
    if (trades) rows.push([w.positionValue, dollars(review.notionalUsd, lang)]);
    // The margin this one signature brings from the wallet.
    if (review.depositUsd) rows.push([w.fromWallet, dollars(review.depositUsd, lang)]);
    if (trades) rows.push([review.type === 'limit' && review.kind === 'open' ? w.limitPrice : w.fillsNoWorse, perpPrice(review.priceUsd, unit.tick, lang)]);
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
  // One tap: a delegate's Review goes on by itself — unless it has something to say first (a stop past the liquidation,
  // a notice), which stays on screen for the person's own tap. Once per Review.
  const sentFor = useRef<number | null>(null);
  const goesBySelf = delegated && mine && phase === 'idle' && !stopPast && !notice && sentFor.current !== pending.at;
  useEffect(() => {
    if (!goesBySelf || !connection) return;
    sentFor.current = pending.at;
    void confirm(connection);
  }, [goesBySelf, connection, confirm, pending.at]);
  return (
    <div className={f.card}>
      <p className={f.kicker}>{w.reviewOf(pending.kind === 'order' ? w.perp(pending.review.symbol) : 'USDC')}</p>
      <p className={f.title} data-side={pending.kind === 'order' && terms && pending.review.kind === 'open' ? pending.review.side : undefined}>
        {title}
      </p>
      {terms ? <p className={f.terms}>{termsLine(terms)}</p> : null}
      <Rows rows={rows} />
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
      <Action className={s.go} disabled={!mine || BUSY.has(phase)} busy={locked || phase === 'reviewing'} onClick={() => connection && void confirm(connection)}>
        {mine ? label : w.connectThisWallet}
      </Action>
      <Quiet size="s" full onClick={back} disabled={BUSY.has(phase)}>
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

/** What became of the action: the chain's word, what filled and at what price, the fee, the result of a close. */
function Outcome({ result }: { result: Result }) {
  const back = useExchange((st) => st.back);
  const recheck = useExchange((st) => st.recheck);
  const w = useWords(EX);
  const lang = useLang();
  const [why, setWhy] = useState(false);
  const whyId = useId();
  const outcome = result.receipt.outcome;
  const words = OUTCOME[outcome] ?? OUTCOME.pending!;
  const unit = useUnits()(result.kind === 'order' ? result.review.symbol : 'USDC');
  const signature = result.receipt.signature;
  let title: string;
  let line: string | null = null;
  const rows: [string, string][] = [];
  if (result.kind === 'order') {
    const review = result.review;
    const fills = result.receipt.fills;
    title = fills ? (review.kind === 'reduce' ? w.closedSize : review.side === 'long' ? w.longSize : w.shortSize)(`${amountText(fills.sizeUnits, lang, unit.places)} ${review.symbol}`) : orderTitle(review, w, lang, unit.places);
    if (outcome === 'accepted') line = w.restingAt(perpPrice(review.priceUsd, unit.tick, lang));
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
  if (outcome === 'failed') line = w.onlyFee;
  if (outcome === 'pending') line = w.notConfirmed;
  const reason = outcome === 'failed' ? result.receipt.reason : null;
  return (
    <div className={f.card} role="status">
      <p className={f.kicker} data-tone={words.tone}>
        {w[words.kicker]}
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
      {signature ? <TxLink signature={signature} /> : null}
      {outcome === 'pending' ? (
        <Quiet size="s" full onClick={() => void recheck()}>
          {w.checkAgain}
        </Quiet>
      ) : null}
      <Action className={s.go} onClick={back}>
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
  const tif = tifOf(draft.type, draft.tif);
  const slip = percentText(draft.slippageBps / 100, lang, draft.slippageBps % 10 === 0 ? 1 : 2);
  return draft.type === 'market' ? fw.moreLine(slip, fw[TIF_WORD[tif]]) : fw.moreLimitLine(fw[TIF_WORD[tif]]);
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
  const market = draft.type === 'market';
  const tif = tifOf(draft.type, draft.tif);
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
