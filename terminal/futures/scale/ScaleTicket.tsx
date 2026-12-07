'use client';

import { useEffect, useMemo, useState } from 'react';
import { ACCOUNT_WORDS, opensFrom, reducesFrom, type AccountKind } from '@/city/lib/exchange/account';
import { plainPrice } from '@/city/lib/exchange/format';
import { STATE_WORDS, tradable, unitsOf } from '@/city/lib/exchange/markets';
import { leverageAt, leverageMarks, placeOfLeverage, SLIDER_STEPS } from '@/city/lib/exchange/sizing';
import { BUSY, useExchange, walletMicroOf, type Connection } from '@/city/lib/exchange/store';
import { microOf, scaleBody, SHARES, ticksOfText, type Draft } from '@/city/lib/exchange/ticket';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { fieldText, fieldValue } from '@/city/lib/i18n/figures';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { stateOf, tickUsd, type FuturesMarket } from '@/lib/phoenix/market-data';
import { notionalMicroOf, tifOf, unitsTextFromLots } from '@/lib/phoenix/orders-model';
import {
  planScale,
  SCALE_CHUNK_LEGACY_FLIGHT,
  SCALE_CHUNK_V1,
  SCALE_COUNT_CHOICES,
  scaleTotalLotsForNotional,
  type ScaleIssue,
  type ScaleShape,
} from '@/lib/phoenix/scale';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { EX } from '@/city/components/exchange/words';
import { LONG_LABEL, connectOrPick } from '@/terminal/coin/parts';
import { WalletPick } from '@/terminal/coin/WalletPick';
import { Action, AmountField, Info, Quiet, Segment, Shares, Slider, SwitchRow, cx } from '@/terminal/ui';
import { dollars, leverageText, perpPrice } from '../figures';
import { FUT } from '../words';
import s from '@/terminal/coin/ticket.module.css';
import f from '../futures.module.css';

const v1Of = (wallet: string): boolean => {
  try {
    return walletSignsV1(wallet);
  } catch {
    return false;
  }
};

function scaleIssueText(issue: ScaleIssue, minTotalUsd: number | undefined, fw: (typeof FUT)['en'], lang: 'en' | 'uk'): string {
  switch (issue) {
    case 'RANGE':
      return fw.scaleRangeBad;
    case 'RANGE_EQUAL':
      return fw.scaleRangeEqual;
    case 'RANGE_TOO_NARROW':
      return fw.scaleRangeNarrow;
    case 'COUNT':
      return fw.scaleCountBad;
    case 'SIZE_TOO_SMALL':
      return fw.scaleSizeSmall;
    case 'RUNG_BELOW_MINIMUM':
      return fw.scaleRungMin(dollars(minTotalUsd ?? 2, lang));
    case 'LIMIT_FAR':
      return fw.scaleLimitFar;
    case 'POST_ONLY_CROSS':
      return fw.scalePostCross;
    case 'NO_POSITION':
      return fw.scaleNoPos;
    case 'OVER_POSITION':
      return fw.scaleOverPos;
    default:
      return fw.scaleRangeBad;
  }
}

export function ScaleTicket({
  market,
  draft,
  kind,
  maxLots,
  accountMaxLots,
  depositMicro,
  heldLots,
  heldSide,
  silent,
  opening,
  onboardPhase,
  onceShown,
  firstOnceCost,
  onboardFailed,
  onboardMessage,
  justOpened,
  onStartAccount,
  onSettled,
}: {
  market: FuturesMarket;
  draft: Draft;
  kind: AccountKind;
  maxLots: string | null;
  accountMaxLots: string | null;
  depositMicro: string | null;
  heldLots: bigint | null;
  heldSide: 'long' | 'short' | null;
  silent: boolean;
  opening: boolean;
  onboardPhase: string | null;
  onceShown: boolean;
  firstOnceCost: string;
  onboardFailed: boolean;
  onboardMessage: string | null;
  justOpened: boolean;
  onStartAccount: (connection: Connection) => void;
  onSettled: () => void;
}) {
  const connection = useWallet((st) => st.connection);
  const connecting = useWallet((st) => st.connecting);
  const phase = useExchange((st) => st.phase);
  const notice = useExchange((st) => st.notice);
  const orderStates = useExchange((st) => st.orderStates);
  const collateralStates = useExchange((st) => st.collateralStates);
  const accountValue = useExchange((st) => st.account.value);
  const bookRead = useExchange((st) => st.book.value);
  const setDraft = useExchange((st) => st.setDraft);
  const review = useExchange((st) => st.review);
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  const [picking, setPicking] = useState(false);
  const [ownCount, setOwnCount] = useState('');

  useEffect(() => {
    if (connection) setPicking(false);
  }, [connection]);

  useEffect(() => {
    setOwnCount('');
  }, [market.symbol]);

  const busy = BUSY.has(phase);
  const units = unitsOf(market);
  const tick = tickUsd(market);
  const sym = market.symbol;
  const side = draft.side ?? 'long';
  const reduceOnly = draft.scaleReduceOnly;
  const tif = (tifOf('limit', draft.tif) === 'post_only' ? 'post_only' : 'gtc') as 'gtc' | 'post_only';
  const buys = (side === 'long') !== reduceOnly;
  const round = buys ? 'floor' : 'ceil';
  const marks = leverageMarks(market.maxLeverage);
  const lever = Math.round(placeOfLeverage(draft.leverage, market.maxLeverage) * SLIDER_STEPS);
  const v1 = connection ? v1Of(connection.wallet) : false;

  const fromTicks = useMemo(() => (units ? ticksOfText(draft.scaleFrom, units, round) : null), [units, draft.scaleFrom, round]);
  const toTicks = useMemo(() => (units ? ticksOfText(draft.scaleTo, units, round) : null), [units, draft.scaleTo, round]);

  const book = useMemo(() => {
    if (!bookRead || bookRead.symbol.toUpperCase() !== sym.toUpperCase()) return null;
    return {
      bids: bookRead.bids.map((l) => ({ price: l.price, size: l.size })),
      asks: bookRead.asks.map((l) => ({ price: l.price, size: l.size })),
    };
  }, [bookRead, sym]);

  const signedHeldLots = heldLots !== null && heldSide !== null ? (heldSide === 'long' ? heldLots : -heldLots) : 0n;
  // Legacy wallets cannot bundle a wallet USDC deposit into a multi-order scale tx; scope Max to account collateral.
  const openMaxText = v1 ? maxLots : (accountMaxLots ?? maxLots);
  const availableMaxLots = reduceOnly
    ? heldLots !== null && heldSide === side
      ? heldLots
      : 0n
    : openMaxText && /^\d+$/.test(openMaxText)
      ? BigInt(openMaxText)
      : null;

  const totalLots = useMemo(() => {
    if (!units) return null;
    if (draft.size.kind === 'share') {
      if (availableMaxLots === null || availableMaxLots <= 0n) return null;
      const lots = (availableMaxLots * BigInt(Math.round(draft.size.percent))) / 100n;
      return lots > 0n ? lots : null;
    }
    const micro = microOf(draft.size.text);
    if (micro === null) return null;
    if (fromTicks !== null && toTicks !== null && fromTicks !== toTicks) {
      return scaleTotalLotsForNotional(micro, fromTicks, toTicks, draft.scaleCount, draft.scaleShape, units);
    }
    const mark = market.markPrice;
    if (!mark || !(mark > 0)) return null;
    const markTicks = ticksOfText(mark.toFixed(12), units, 'ceil');
    if (!markTicks || markTicks <= 0n) return null;
    const approx = micro / (markTicks * BigInt(units.tickSize));
    return approx > 0n ? approx : null;
  }, [units, draft.size, draft.scaleCount, draft.scaleShape, availableMaxLots, fromTicks, toTicks, market.markPrice]);

  const plan = useMemo(
    () =>
      planScale({
        side,
        tif,
        shape: draft.scaleShape,
        reduceOnly,
        fromTicks,
        toTicks,
        count: draft.scaleCount,
        totalLots,
        units,
        markUsd: market.markPrice,
        book,
        positionLots: signedHeldLots,
      }),
    [side, tif, draft.scaleShape, reduceOnly, fromTicks, toTicks, draft.scaleCount, totalLots, units, market.markPrice, book, signedHeldLots],
  );

  // Compute exact wallet USDC deposit needed on chunk 0 when the user's v1 wallet funds a non-reduce-only scale ladder.
  const effectiveDepositMicro = useMemo<string | null>(() => {
    if (reduceOnly || !v1 || silent || !plan.ok) return null;
    const walletUsdc = walletMicroOf(collateralStates);
    if (walletUsdc === null || walletUsdc < 1_000_000n) return null;
    const fromTicket = depositMicro && /^\d+$/.test(depositMicro) ? BigInt(depositMicro) : 0n;
    const margin = accountValue?.margin;
    const freeMicro =
      margin?.withdrawableMicro && /^\d+$/.test(margin.withdrawableMicro)
        ? BigInt(margin.withdrawableMicro)
        : BigInt(Math.max(0, Math.floor(((margin?.portfolioUsd ?? margin?.collateralUsd ?? 0) - (margin?.initialMarginUsd ?? 0)) * 1_000_000)));
    const neededMarginMicro = BigInt(Math.ceil((plan.totalNotionalUsd / Math.max(1, draft.leverage)) * 1.03 * 1_000_000));
    const analyticNeed = neededMarginMicro > freeMicro ? neededMarginMicro - freeMicro : 0n;
    const rawNeed = fromTicket > analyticNeed ? fromTicket : analyticNeed;
    if (rawNeed <= 0n) return null;
    const capped = rawNeed > walletUsdc ? walletUsdc : rawNeed;
    return (capped >= 1_000_000n ? capped : 1_000_000n).toString();
  }, [reduceOnly, v1, silent, plan, collateralStates, depositMicro, accountValue, draft.leverage]);

  const sizeFieldText = useMemo(() => {
    if (draft.size.kind === 'usd') return draft.size.text;
    if (plan.ok) return plan.totalNotionalUsd.toFixed(2);
    if (units && totalLots !== null && market.markPrice) {
      const markTicks = ticksOfText(market.markPrice.toFixed(12), units, 'ceil');
      if (markTicks) return (Number(notionalMicroOf(totalLots, markTicks, units)) / 1e6).toFixed(2);
    }
    return '';
  }, [draft.size, plan, units, totalLots, market.markPrice]);

  const maxUnitsLabel =
    availableMaxLots !== null && availableMaxLots > 0n && units
      ? `${digits(unitsTextFromLots(availableMaxLots, units.baseLotsDecimals), lang)} ${sym}`
      : null;

  const accountAllows = reduceOnly ? reducesFrom(kind) : opensFrom(kind);
  const block = !connection
    ? null
    : !accountAllows && !silent
      ? ACCOUNT_WORDS[kind].title
      : orderStates === null
        ? w.checkingAccess
        : !reduceOnly && !orderStates.open
          ? w.notOpen
          : !tradable(market)
            ? stateOf(market) === 'trading'
              ? w.marketPaused
              : STATE_WORDS[stateOf(market)]
            : !reduceOnly && market.isolatedOnly
              ? w.isolatedOnly
              : null;

  const estimatedBatches = plan.ok ? Math.max(1, Math.ceil(plan.rungs.length / (v1 ? SCALE_CHUNK_V1 : SCALE_CHUNK_LEGACY_FLIGHT))) : 1;
  const maxRungNotional = plan.ok ? Math.max(...plan.rungs.map((r) => r.notionalUsd), 1) : 1;

  const hasInputs = Boolean(draft.scaleFrom.trim() || draft.scaleTo.trim() || sizeFieldText.trim() || ownCount.trim() || reduceOnly);
  const issueLine = !plan.ok && hasInputs ? scaleIssueText(plan.issue, plan.minTotalUsd, fw, lang) : null;
  const displayCount = Math.max(2, draft.scaleCount || 2);
  const countText = digits(String(displayCount), lang);
  const verb = reduceOnly ? fw.scaleReducePlace(countText, sym) : fw.scalePlace(countText, sym);
  const fromWallet = effectiveDepositMicro ? dollars(Number(effectiveDepositMicro) / 1e6, lang) : null;
  const goVerb = fromWallet ? fw.withMargin(verb, fromWallet) : verb;
  const actionLabel =
    silent && opening
      ? onboardPhase === 'wallet'
        ? w.confirmInWallet
        : onboardPhase === 'opening'
          ? w.sending
          : w.preparing
      : phase === 'reviewing'
        ? w.preparing
        : (block ?? goVerb);

  const submitScale = (conn: Connection) => {
    if (!plan.ok) return;
    if (silent) {
      onStartAccount(conn);
      return;
    }
    onSettled();
    const body = scaleBody(conn.address, sym, plan, v1, effectiveDepositMicro);
    void review(conn, { kind: 'scale' }, body);
  };

  const toggleReduce = (on: boolean) => {
    setDraft({
      scaleReduceOnly: on,
      ...(on && heldSide ? { side: heldSide } : {}),
    });
  };

  const defaultFrom = market.markPrice ? plainPrice(market.markPrice * (buys ? 0.99 : 1.01)) : '';
  const defaultTo = market.markPrice ? plainPrice(market.markPrice * (buys ? 0.95 : 1.05)) : '';
  const sizePlaceholder = draft.size.kind === 'share' ? `${digits(String(draft.size.percent), lang)}%` : digits('0.00', lang);

  return (
    <>
      {!reduceOnly ? (
        <fieldset className={cx(s.group, f.lever)} disabled={busy}>
          <span className={f.leverHead}>
            <span>{w.leverage}</span>
            <b>{leverageText(draft.leverage, lang)}</b>
          </span>
          <Slider
            label={w.leverage}
            min={0}
            max={SLIDER_STEPS}
            step={1}
            value={lever}
            valueText={leverageText(draft.leverage, lang)}
            onChange={(at) => setDraft({ leverage: leverageAt(at / SLIDER_STEPS, market.maxLeverage) })}
          />
          <span className={f.marks} role="group" aria-label={w.leverageSteps}>
            {marks.map((mark) => (
              <Quiet key={mark.step} size="s" className={f.mark} aria-pressed={draft.leverage === mark.step} onClick={() => setDraft({ leverage: mark.step })}>
                {leverageText(mark.step, lang)}
              </Quiet>
            ))}
          </span>
        </fieldset>
      ) : null}

      <fieldset className={s.group} disabled={busy}>
        <div className={f.pair}>
          <AmountField
            size="s"
            label={fw.scaleFrom}
            value={fieldText(draft.scaleFrom, lang)}
            onChange={(text) => setDraft({ scaleFrom: fieldValue(text, lang) })}
            unit="USD"
            placeholder={fieldText(defaultFrom, lang)}
          />
          <AmountField
            size="s"
            label={fw.scaleTo}
            value={fieldText(draft.scaleTo, lang)}
            onChange={(text) => setDraft({ scaleTo: fieldValue(text, lang) })}
            unit="USD"
            placeholder={fieldText(defaultTo, lang)}
          />
        </div>
      </fieldset>

      <fieldset className={s.group} disabled={busy}>
        <span className={f.fieldLabel}>{fw.scaleCount}</span>
        <div className={f.scaleRow}>
          <Shares
            label={fw.scaleCount}
            options={SCALE_COUNT_CHOICES.map((c) => ({ id: String(c), label: digits(String(c), lang) }))}
            value={SCALE_COUNT_CHOICES.includes(draft.scaleCount) && !ownCount ? String(draft.scaleCount) : null}
            onPick={(id) => {
              setOwnCount('');
              setDraft({ scaleCount: Number(id) });
            }}
          />
          <div className={f.scaleOwn}>
            <AmountField
              size="inline"
              whole
              label={fw.scaleCountOwn}
              value={ownCount}
              placeholder={fw.scaleCountOwn}
              onChange={(text) => {
                setOwnCount(text);
                const cleaned = text.replace(/[^\d]/g, '');
                if (!cleaned) return;
                setDraft({ scaleCount: Number(cleaned) });
              }}
            />
          </div>
        </div>
      </fieldset>

      <fieldset className={s.group} disabled={busy}>
        <span className={f.fieldLabel}>{fw.scaleShape}</span>
        <Segment<ScaleShape>
          label={fw.scaleShape}
          value={draft.scaleShape}
          onChange={(scaleShape) => setDraft({ scaleShape })}
          items={[
            { id: 'flat', label: fw.scaleShapeFlat },
            { id: 'ascending', label: fw.scaleShapeAsc },
            { id: 'descending', label: fw.scaleShapeDesc },
          ]}
        />
      </fieldset>

      <fieldset className={s.group} disabled={busy}>
        <AmountField
          label={w.size}
          aside={maxUnitsLabel ? w.maxOf(maxUnitsLabel) : undefined}
          value={fieldText(sizeFieldText, lang)}
          onChange={(text) => setDraft({ size: { kind: 'usd', text: fieldValue(text, lang) } })}
          unit="USD"
          placeholder={sizePlaceholder}
        />
      </fieldset>

      <fieldset className={cx(s.group, s.shares)} disabled={busy || !connection || (!accountAllows && !silent) || (reduceOnly && (!heldLots || heldSide !== side))}>
        <Shares
          label={w.shareOfFree}
          options={SHARES.map((share) => ({ id: String(share), label: share === 100 ? w.max : `${digits(String(share), lang)}%` }))}
          value={draft.size.kind === 'share' && (SHARES as readonly number[]).includes(draft.size.percent) ? String(draft.size.percent) : null}
          onPick={(share) => setDraft({ size: { kind: 'share', percent: Number(share) } })}
        />
      </fieldset>

      <fieldset className={s.group} disabled={busy}>
        <SwitchRow label={fw.scaleMakerOnly} on={tif === 'post_only'} onChange={(on) => setDraft({ tif: on ? 'post_only' : 'gtc' })} />
        <SwitchRow label={fw.scaleReduceOnly} on={reduceOnly} onChange={toggleReduce} />
      </fieldset>

      {plan.ok ? (
        <div className={f.scaleBox} aria-label={fw.scalePreview} data-scale-preview="">
          <div className={f.scaleHead}>
            <span>{fw.scaleAverage}</span>
            <b>{perpPrice(plan.averageUsd, tick, lang)}</b>
          </div>
          <ol className={f.scaleList}>
            {plan.rungs.map((rung) => {
              const pct = Math.max(8, Math.round((rung.notionalUsd / maxRungNotional) * 100));
              return (
                <li key={rung.index} className={f.scaleItem} data-side={buys ? 'buy' : 'sell'} style={{ ['--share' as string]: `${pct}%` }}>
                  <span className={f.scalePrice}>{perpPrice(rung.priceUsd, tick, lang)}</span>
                  <span className={f.scaleQty}>{`${digits(rung.sizeUnits, lang)} ${sym}`}</span>
                  <span className={f.scaleUsd}>{dollars(rung.notionalUsd, lang)}</span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}

      <div className={f.foot}>
        {onceShown ? (
          <div className={s.terms}>
            <span className={s.fee}>{fw.firstOnce(firstOnceCost)}</span>
            <Info label={fw.firstOnceAbout}>{fw.firstOnceInfo}</Info>
          </div>
        ) : null}
        <div className={s.terms}>
          <span className={cx(s.fee, f.risk, f.footLine)}>
            {plan.ok
              ? `${fw.scaleSummary(digits(String(plan.rungs.length), lang), perpPrice(plan.averageUsd, tick, lang))} · ${fw.scaleOneApproval(digits(String(estimatedBatches), lang))}`
              : fw.scaleOneApproval('1')}
          </span>
          <Info label={fw.scaleAbout}>{fw.scaleInfo}</Info>
        </div>
        {issueLine ? (
          <p className={s.note} data-tone="warn" role="status">
            {issueLine}
          </p>
        ) : null}
        {onboardFailed && onboardMessage ? (
          <p className={s.note} data-tone="error" role="alert">
            {onboardMessage}
          </p>
        ) : null}
        {justOpened && !notice ? (
          <p className={s.note} data-tone="ok" role="status">
            {fw.readyNow}
          </p>
        ) : null}
        {notice ? (
          <p className={s.note} data-tone={notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>
            {notice.text}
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
            data-long={actionLabel.length > LONG_LABEL || undefined}
            data-side={side}
            disabled={busy || block !== null || !plan.ok || (silent && opening)}
            busy={phase === 'reviewing' || (silent && opening && onboardPhase !== 'wallet')}
            onClick={() => submitScale(connection)}
          >
            {actionLabel}
          </Action>
        )}
      </div>
    </>
  );
}
