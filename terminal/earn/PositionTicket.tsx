'use client';

import { useEffect, useState } from 'react';
import type { PositionView } from '@/lib/liquidity/catalog/positions';
import { reviewFigures } from '@/city/lib/districts/harbor/review';
import { PIER_GOALS, PIER_STYLES, rangeMark, type PierGoal, type PierStyle } from '@/city/lib/earn/pier';
import { isSolPair } from '@/city/lib/earn/pier-gate';
import { PIER_LOCKED, poolReviewOf, targetKey, usePier, zapReviewOf, type PierTarget } from '@/city/lib/earn/pier-store';
import { proExtraKey, repositionKey, usePierReposition, useProExtra, type PierRepositionTarget, type ProExtraTarget } from '@/city/lib/earn/position-extra-store';
import { bandPct, proAmounts, proDefaultGoal, proGoalsShown, proPrice, proSolText, type ProBoat, type ProGoal, type ProPier } from '@/city/lib/earn/pro';
import { PRO_LOCKED, proNetwork, useProPier, type ProTarget } from '@/city/lib/earn/pro-store';
import { feeNear, usdLamports } from '@/city/lib/fee-near';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { Lang } from '@/city/lib/i18n/langs';
import { useWallet } from '@/city/lib/trade/wallet';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { PrivateIncomePart, startPrivateIncome, usePrivateIncome } from '@/terminal/stocks/private/PrivateIncome';
import { usePrivateStockButton } from '@/terminal/stocks/private/PrivateStockBuy';
import { Action, Chip, Kick, Quiet, Segment, SwitchRow, Tabs } from '@/terminal/ui';
import { Facts, Note, OneLine, Result, TicketHead } from './bits';
import { noticeKey } from './failures';
import { lineOf } from './PoolTicket';
import { PRO_CARE_STOP_IDS, proCareEligible, proCareStopOf, type ProCareStopId } from './pro-care-ticket';
import { ProOutcome } from './ProTicket';
import { proRewardsText, resultTone, sumText, type PositionRow } from './rows';
import { PoolResultFacts, ResultFacts } from './ResultFacts';
import { WAVE_OPEN } from './shape/model';
import { pick, type PoolAct, type ProAct } from './ticket';
import { useRefreshAfter } from './useReads';
import { EARN } from './words';
import { PrivateBackPart, namesOf, proNamesOf, usePocketReady, usePrivateBusy, usePrivateEarnOn, usePrivateLabel } from './private/PrivateEarn';
import { usePrivateEarn } from './private/usePrivateEarn';
import e from './earn.module.css';

/** The figures of the chosen action follow the ticket after this pause. */
const AUTO_REVIEW_MS = 200;

const GOAL_WORD = { even: 'goalEven', near: 'goalNear', edges: 'goalEdges', wave: 'goalWave' } as const;
const WIDTH_WORD = { calm: 'widthCalm', balanced: 'widthBalanced', dense: 'widthDense' } as const;
const PRO_GOALS = proGoalsShown(WAVE_OPEN);

function fmtUnits(units: string, decimals: number, symbol: string, lang: Lang): string {
  const n = Number(units) / 10 ** decimals;
  if (!Number.isFinite(n) || n <= 0) return '';
  const max = n >= 100 ? 2 : n >= 1 ? 4 : 6;
  return `${digits(n.toLocaleString('en-US', { maximumFractionDigits: max, minimumFractionDigits: 0 }), lang)} ${symbol}`;
}

/** A pool position's state as a chip: earning inside its range, or out of it. */
function RangeChip({ inRange }: { inRange: boolean | null }) {
  const w = useWords(EARN);
  if (inRange === null) return <Chip>{w.empty}</Chip>;
  return inRange ? (
    <Chip tone="ok" dot>
      {w.inRange}
    </Chip>
  ) : (
    <Chip tone="warn">{w.outOfRange}</Chip>
  );
}

/**
 * A pool position of the wallet: take its fees, move its range (DLMM), or leave it (optionally in SOL on SOL pairs) —
 * the pool's own flow as the city runs it. One action is chosen, its exact figures follow, and the one amber action signs it.
 */
export function PositionTicket({ view, row, act, exitOpen, solPriceUsd, onConnect }: { view: PositionView; row: PositionRow; act: PoolAct; exitOpen: boolean; solPriceUsd: number | null; onConnect: () => void }) {
  const w = useWords(EARN);
  const lang = useLang();
  const pierPhase = usePier((st) => st.phase);
  const pierReviewed = usePier((st) => st.reviewed);
  const pierNotice = usePier((st) => st.notice);
  const pierOutcome = usePier((st) => st.outcome);
  const pierSent = usePier((st) => st.sent);

  const movePhase = usePierReposition((st) => st.phase);
  const moveReviewed = usePierReposition((st) => st.reviewed);
  const moveNotice = usePierReposition((st) => st.notice);
  const moveOutcome = usePierReposition((st) => st.outcome);

  const connection = useWallet((st) => st.connection);
  const holdings = useWallet((st) => st.holdings);
  const [toSol, setToSol] = useState(false);
  const [moveStyle, setMoveStyle] = useState<PierStyle>('balanced');
  const [moveGoal, setMoveGoal] = useState<PierGoal>('even');

  const isReposition = act === 'reposition';
  const phase = isReposition ? movePhase : pierPhase;
  const notice = isReposition ? moveNotice : pierNotice;
  const outcome = isReposition ? moveOutcome : pierOutcome;

  // A stock pool's fees into the private balance: the same ticket and button; the part is `terminal/stocks/private`'s.
  const priv = usePrivateIncome(view.x.mint, view.y.mint);
  const privButton = usePrivateStockButton();
  // In the private mode what the pool pays goes back into the private balance; every other claim, and every standard leave, this way.
  const privateOn = usePrivateEarnOn();
  const fromPrivate = privateOn && !(priv.on && act === 'claim') && !isReposition;
  const pocketReady = usePocketReady();
  const privStep = usePrivateEarn((st) => (st.on === view.address ? st.step : null));
  const privBusy = usePrivateBusy();

  const canZapOut = view.kind === 'dlmm' && isSolPair(view.x.mint, view.y.mint) && !fromPrivate;
  const wantSol = act === 'exit' && canZapOut && toSol;
  const hasLiquidity = view.x.amount > 0 || view.y.amount > 0;
  const canReposition = view.kind === 'dlmm' && view.lockedBps < 10_000 && hasLiquidity;

  const moveTarget: PierRepositionTarget = { position: view, style: moveStyle, goal: moveGoal };
  const pierTarget: Exclude<PierTarget, { kind: 'add' }> =
    act === 'exit' ? { kind: 'exit', position: view, ...(wantSol ? { toSol: true } : {}) } : { kind: 'claim', position: view };

  const wanted = connection ? (isReposition ? repositionKey(connection.address, moveTarget) : targetKey(connection.address, pierTarget)) : null;
  const shownPier = !isReposition && wanted && pierReviewed?.key === wanted ? pierReviewed : null;
  const shownMove = isReposition && wanted && moveReviewed?.key === wanted ? moveReviewed : null;

  const review = poolReviewOf(shownPier);
  const zapReview = isReposition ? (shownMove?.review ?? null) : zapReviewOf(shownPier);
  const figures = review ? reviewFigures(review, { x: view.x.symbol, y: view.y.symbol }, null) : null;
  const canClaim = !view.feesElsewhere && (view.x.unclaimed > 0 || view.y.unclaimed > 0);
  const possible = exitOpen && (act === 'exit' ? true : isReposition ? canReposition : canClaim);

  // The exact figures of the chosen action, while the person reads the ticket.
  useEffect(() => {
    if (!connection || !possible || phase !== 'idle' || notice || outcome) return;
    if (isReposition ? shownMove : shownPier) return;
    const timer = setTimeout(() => {
      if (isReposition) void usePierReposition.getState().prepare(connection, moveTarget);
      else void usePier.getState().prepare(connection, pierTarget, useWallet.getState().holdings);
    }, AUTO_REVIEW_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, possible, phase, notice, shownPier, shownMove, outcome, wanted, isReposition]);
  useRefreshAfter(outcome?.kind === 'done' || outcome?.kind === 'partial', connection?.address ?? null);

  const verb = act === 'claim' ? w.take : isReposition ? w.reposition : w.leave;
  const privateLabel = usePrivateLabel(phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : verb);
  const names = namesOf(view);

  const head = <TicketHead coins={row.coins} name={row.name} sub={row.mark ? digits(row.mark, lang) : w.kindPool} extra={<RangeChip inRange={row.inRange} />} />;

  if (outcome) {
    const sentAction = isReposition ? 'reposition' : pierSent?.body.action;
    const left = sentAction === 'remove' || sentAction === 'zap_out';
    const moved = sentAction === 'reposition';
    const good = outcome.kind === 'done';
    const signature = outcome.kind === 'failed' ? outcome.signature : 'signatures' in outcome ? (outcome.signatures.at(-1) ?? null) : null;
    const word = good
      ? moved
        ? w.doneReposition
        : left
          ? w.doneLeave
          : w.doneTake
      : outcome.kind === 'partial'
        ? moved
          ? w.partialReposition
          : sentAction === 'zap_out'
            ? w.partialZapOut
            : w.partial
        : outcome.kind === 'failed'
          ? w.failed
          : w.unknown;
    const line = good ? (moved ? w.doneRepositionLine : left ? w.doneLeaveLine : w.doneTakeLine) : null;
    return (
      <>
        {head}
        <Result good={good} word={word} line={line} link={signature ? explorerTxUrl('mainnet', signature) : null} linkLabel={w.explorer} />
        {fromPrivate ? <PrivateBackPart position={view} name={names} band={false} /> : null}
        {privStep !== null ? null : outcome.kind === 'unknown' && connection ? (
          <Action
            onClick={() => void (isReposition ? usePierReposition.getState().recheck(connection.address) : usePier.getState().recheck(connection.address))}
            busy={phase === 'sending'}
            disabled={phase === 'sending'}
          >
            {w.checking}
          </Action>
        ) : (
          <Quiet full onClick={() => (isReposition ? usePierReposition.getState().reset() : usePier.getState().again())}>
            {good || outcome.kind === 'partial' ? w.ok : w.again}
          </Quiet>
        )}
      </>
    );
  }

  const near = review && act === 'claim' ? feeNear(usdLamports(view.unclaimedUsd, solPriceUsd), review.networkFeeLamports) : null;
  const said = notice ? noticeKey(notice.text, 'pool') : null;
  const waiting = phase === 'reviewing' || PIER_LOCKED.has(phase);
  const poolLabel = phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : verb;
  const label = (privStep ? privateLabel : null) ?? poolLabel;
  const press = () => {
    if (!connection) return onConnect();
    if (act === 'reposition') {
      if (shownMove) void usePierReposition.getState().confirm(connection);
      else void usePierReposition.getState().prepare(connection, moveTarget);
      return;
    }
    if (priv.on && review && act === 'claim') return startPrivateIncome(review, view.x.mint, view.y.mint, connection.wallet, connection.address);
    if (fromPrivate) return void usePrivateEarn.getState().back(connection, act, view);
    if (shownPier) void usePier.getState().confirm(connection, holdings);
    else void usePier.getState().prepare(connection, pierTarget, holdings);
  };

  const tabItems: { id: PoolAct; label: string }[] = [
    { id: 'claim', label: w.take },
    ...(view.kind === 'dlmm' ? [{ id: 'reposition' as const, label: w.reposition }] : []),
    { id: 'exit', label: w.leave },
  ];

  const zapPreview = zapReview?.preview ?? null;
  const zapNetworkSol = zapReview ? digits(proSolText(zapReview.networkFeeLamports), lang) : null;
  const repositionRange =
    zapPreview?.action === 'reposition' && zapPreview.range?.kind === 'bins'
      ? rangeMark(Number(zapPreview.range.lowerPrice), Number(zapPreview.range.upperPrice))
      : null;
  const repositionDeposit =
    zapPreview?.action === 'reposition' && zapPreview.deposit
      ? [
          fmtUnits(zapPreview.deposit.x.units, zapPreview.deposit.x.decimals, view.x.symbol, lang),
          fmtUnits(zapPreview.deposit.y.units, zapPreview.deposit.y.decimals, view.y.symbol, lang),
        ]
          .filter(Boolean)
          .join(' + ')
      : '';
  const repositionWithdrawn =
    zapPreview?.action === 'reposition' && zapPreview.withdrawn
      ? [
          fmtUnits(zapPreview.withdrawn.x.units, zapPreview.withdrawn.x.decimals, view.x.symbol, lang),
          fmtUnits(zapPreview.withdrawn.y.units, zapPreview.withdrawn.y.decimals, view.y.symbol, lang),
        ]
          .filter(Boolean)
          .join(' + ')
      : '';
  const zapOutExpected = zapPreview?.action === 'zap_out' && zapPreview.expectedSolOut ? digits(`${proSolText(zapPreview.expectedSolOut)} SOL`, lang) : null;
  const zapOutMin = zapPreview?.action === 'zap_out' && zapPreview.minSolOut ? digits(`${proSolText(zapPreview.minSolOut)} SOL`, lang) : null;

  return (
    <>
      {head}
      <div className={e.get}>
        <span className={e.getCol}>
          <span className={e.cap}>{w.now}</span>
          <span className={e.amounts}>{sumText(row.nowUsd, lang)}</span>
        </span>
        <span className={e.getCol}>
          <span className={e.cap}>{w.earned}</span>
          <span className={e.amounts} data-tone={resultTone(row.earnedUsd)}>
            {sumText(row.earnedUsd, lang, true)}
          </span>
        </span>
      </div>
      <PoolResultFacts result={row.poolResult ?? null} investedUsd={row.investedUsd} sinceMs={row.sinceMs ?? null} unknown={row.unknown ?? null} />
      <Tabs<PoolAct> fill label={w.actions} value={act} onChange={(id) => void pick({ kind: 'position', address: view.address, act: id })} items={tabItems} />

      {isReposition && canReposition ? (
        <div className={e.choice}>
          <Kick>{w.goal}</Kick>
          <Segment<PierGoal>
            label={w.goal}
            value={moveGoal}
            onChange={(id) => {
              if (waiting) return;
              usePierReposition.setState({ notice: null });
              setMoveGoal(id);
            }}
            items={PIER_GOALS.map((id) => ({ id, label: w[GOAL_WORD[id]] }))}
          />
          <Kick>{w.width}</Kick>
          <Segment<PierStyle>
            label={w.width}
            value={moveStyle}
            onChange={(id) => {
              if (waiting) return;
              usePierReposition.setState({ notice: null });
              setMoveStyle(id);
            }}
            items={PIER_STYLES.map((id) => ({ id, label: w[WIDTH_WORD[id]] }))}
          />
        </div>
      ) : null}

      {act === 'exit' && canZapOut ? (
        <div className={e.choice}>
          <SwitchRow
            label={w.receiveInSol}
            on={toSol}
            disabled={waiting}
            onChange={(on) => {
              usePier.setState({ notice: null });
              setToSol(on);
            }}
          />
        </div>
      ) : null}

      {isReposition && zapPreview?.action === 'reposition' ? (
        <>
          <div className={e.getCol}>
            <span className={e.cap}>{w.repositionNewRange}</span>
            <span className={e.amounts}>{repositionRange ? `${digits(repositionRange, lang)} ${view.y.symbol}` : repositionDeposit || '—'}</span>
            {repositionDeposit ? <span className={`${e.cap} ${e.capWrap}`}>{repositionDeposit}</span> : null}
          </div>
          <OneLine label={w.repositionDetails} line={w.repositionLine}>
            <Facts
              rows={[
                [w.repositionFrom, repositionWithdrawn || null],
                [w.dGoesIn, repositionDeposit || null],
                [w.dNetwork, zapNetworkSol ? `${zapNetworkSol} SOL` : null],
              ]}
            />
            {zapReview ? <p>{w.approvals(String(zapReview.transactions.length))}</p> : null}
            <p>{w.keysText}</p>
          </OneLine>
        </>
      ) : wantSol && zapPreview?.action === 'zap_out' ? (
        <>
          <div className={e.getCol}>
            <span className={e.cap}>{w.zapOutExpected}</span>
            <span className={e.amounts}>{zapOutExpected ? `≈ ${zapOutExpected}` : '—'}</span>
          </div>
          <OneLine label={w.zapOutDetails} line={w.receiveInSolLine}>
            <Facts
              rows={[
                [w.zapOutMin, zapOutMin],
                [w.dNetwork, zapNetworkSol ? `${zapNetworkSol} SOL` : null],
              ]}
            />
            {zapReview ? <p>{w.approvals(String(zapReview.transactions.length))}</p> : null}
            <p>{w.zapOutKeepNote}</p>
            <p>{w.keysText}</p>
          </OneLine>
        </>
      ) : figures ? (
        <div className={e.getCol}>
          <span className={e.cap}>{act === 'claim' ? w.youTake : w.youGetBack}</span>
          <span className={e.amounts}>{figures.amounts.length ? figures.amounts.join(' + ') : w.nothingYet}</span>
          <span className={`${e.cap} ${e.capWrap}`}>
            {lineOf([w.network(figures.networkSol), figures.rentReturnedSol ? w.depositBack(figures.rentReturnedSol) : null, act === 'exit' ? w.closes : w.stays])}
          </span>
        </div>
      ) : !possible && connection ? (
        <Note tone="plain">{isReposition && view.lockedBps >= 10_000 ? w.repositionLocked : view.feesElsewhere && act === 'claim' ? w.feesElsewhere : exitOpen ? w.nothingYet : w.fClosed}</Note>
      ) : null}

      {near ? <Note>{near === 'over' ? w.feeOver : w.feeNear}</Note> : null}
      {figures?.note && !notice ? <Note>{figures.note}</Note> : null}
      {notice ? <Note tone={notice.tone}>{said ? w[said] : notice.text}</Note> : null}
      {priv.offered && !fromPrivate ? <PrivateIncomePart x={view.x} y={view.y} review={review} on={priv.on} /> : null}
      {fromPrivate ? <PrivateBackPart position={view} name={names} /> : null}
      <Action
        onClick={press}
        busy={waiting || privStep !== null || (priv.on && privButton.busy)}
        disabled={waiting || privBusy || (fromPrivate && connection !== null && !pocketReady) || (connection !== null && !possible) || (priv.on && privButton.busy)}
      >
        {connection ? ((priv.on ? privButton.label : null) ?? label) : w.connect}
      </Action>
    </>
  );
}

const PRO_VERB = { collect: 'take', compound: 'takeAndAdd', reposition: 'reposition', leave: 'leave', close: 'close' } as const;

/**
 * A position in a pool of DLMM Pro: take what it earned, add back, move the range in one approval, leave (optionally in SOL),
 * or manage agent care (owner-only payouts, stop-loss exit, never moves range or swaps).
 */
export function ProPositionTicket({ boat, pier, row, act, solPriceUsd, onConnect }: { boat: ProBoat; pier: ProPier; row: PositionRow; act: ProAct; solPriceUsd: number | null; onConnect: () => void }) {
  const w = useWords(EARN);
  const lang = useLang();
  const proPhase = useProPier((st) => st.phase);
  const proReviewed = useProPier((st) => st.reviewed);
  const proNotice = useProPier((st) => st.notice);
  const proOutcome = useProPier((st) => st.outcome);
  const list = useProPier((st) => st.list);
  const wantCare = useProPier((st) => st.wantCare);
  const careStop = useProPier((st) => st.stop);

  const extraPhase = useProExtra((st) => st.phase);
  const extraReviewed = useProExtra((st) => st.reviewed);
  const extraNotice = useProExtra((st) => st.notice);
  const extraOutcome = useProExtra((st) => st.outcome);
  const extraSent = useProExtra((st) => st.sent);

  const connection = useWallet((st) => st.connection);
  const holdings = useWallet((st) => st.holdings);
  const [toSol, setToSol] = useState(false);
  const [moveStyle, setMoveStyle] = useState<PierStyle>('balanced');
  const [moveGoal, setMoveGoal] = useState<ProGoal>(() => proDefaultGoal(pier));

  const hasFees = BigInt(boat.fees.lamports) > 0n;
  const hasRewards = boat.rewards.some((reward) => reward.symbol !== null && BigInt(reward.accruedRaw) > 0n);
  const hasLiquidity = BigInt(boat.worth.lamports) > 0n;
  // What there is to do: an empty position only gives its deposit back.
  const acts: readonly ProAct[] = boat.empty ? ['close'] : hasLiquidity ? ['collect', 'compound', 'reposition', 'leave'] : ['collect', 'close'];
  // In the private mode what the pool pays goes back into the private balance — fees, standard leave, a
  // closed position's deposit. «Add back» and «Reposition» stay in the pool.
  const privateOn = usePrivateEarnOn();
  const fromPrivate = privateOn && act !== 'compound' && act !== 'reposition';
  const pocketReady = usePocketReady();
  const privStep = usePrivateEarn((st) => (st.on === boat.nftMint ? st.step : null));
  const privBusy = usePrivateBusy();

  const careOpen = list.status === 'ready' && list.value.care;
  const careNetwork = list.status === 'ready' ? list.value.network : 'mainnet';
  const careOffered = !boat.empty && hasLiquidity && !fromPrivate && proCareEligible(pier, careNetwork, careOpen);
  const activatingCare = careOffered && !boat.cared && wantCare;

  const wantSol = act === 'leave' && hasLiquidity && !fromPrivate && !activatingCare && toSol;
  const usesExtra = !activatingCare && (act === 'reposition' || wantSol);
  const possible =
    activatingCare ||
    (acts.includes(act) && !((act === 'compound' && !hasFees) || (act === 'collect' && !hasFees && !hasRewards) || (act === 'reposition' && !hasLiquidity)));

  const extraTarget: ProExtraTarget | null =
    act === 'reposition'
      ? { kind: 'reposition', boat, style: moveStyle, goal: moveGoal }
      : wantSol
        ? { kind: 'zap_out', boat }
        : null;
  const v1Act: Exclude<ProAct, 'reposition'> = act === 'reposition' ? 'collect' : act;
  const v1Target: ProTarget = { kind: v1Act, nftMint: boat.nftMint };

  const phase = usesExtra ? extraPhase : proPhase;
  const notice = usesExtra ? extraNotice : proNotice;

  const expectedKey = connection
    ? usesExtra && extraTarget
      ? proExtraKey(connection.address, extraTarget)
      : `pro:${v1Act}:${connection.address}:${boat.nftMint}`
    : null;
  const shownV1 = !usesExtra && expectedKey && proReviewed?.key === expectedKey ? proReviewed : null;
  const shownExtra = usesExtra && expectedKey && extraReviewed?.key === expectedKey ? extraReviewed : null;
  const summaryV1 = shownV1?.review.summary ?? null;
  const summaryExtra = shownExtra?.review.summary ?? null;

  const names = proNamesOf(pier);
  const privTarget = { address: boat.nftMint };
  const activeVerb = activatingCare ? w.proCareActivate : w[PRO_VERB[act]];
  const privateLabel = usePrivateLabel(phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : activeVerb);

  useEffect(() => {
    if (!connection || !possible || phase !== 'idle' || notice || activatingCare || proOutcome || extraOutcome) return;
    if (usesExtra ? shownExtra : shownV1) return;
    const timer = setTimeout(() => {
      if (usesExtra && extraTarget) void useProExtra.getState().prepare(connection, extraTarget);
      else void useProPier.getState().prepare(connection, v1Target, useWallet.getState().holdings);
    }, AUTO_REVIEW_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, possible, phase, notice, shownV1, shownExtra, proOutcome, extraOutcome, expectedKey, activatingCare, usesExtra]);
  useRefreshAfter(extraOutcome?.kind === 'done' || extraOutcome?.kind === 'partial', connection?.address ?? null);

  if (proOutcome) {
    return (
      <ProOutcome
        row={{ coins: row.coins, name: row.name, feePct: pier.feeBps / 100 }}
        other={pier.solIsX ? pier.y.symbol : pier.x.symbol}
        on={boat.nftMint}
        part={fromPrivate ? <PrivateBackPart position={privTarget} name={names} band={false} /> : null}
      />
    );
  }

  if (extraOutcome) {
    const moved = extraSent?.review.action === 'reposition';
    const good = extraOutcome.kind === 'done';
    const signature = extraOutcome.kind === 'failed' ? extraOutcome.signature : 'signatures' in extraOutcome ? (extraOutcome.signatures.at(-1) ?? null) : null;
    const word = good
      ? moved
        ? w.doneReposition
        : w.doneLeave
      : extraOutcome.kind === 'partial'
        ? moved
          ? w.partialReposition
          : w.partialZapOut
        : extraOutcome.kind === 'failed'
          ? w.failed
          : w.unknown;
    const line = good ? (moved ? w.doneRepositionLine : w.doneLeaveLine) : null;
    return (
      <>
        <TicketHead coins={row.coins} name={row.name} sub={row.mark ? `${digits(row.mark, lang)} · ${w.pro}` : w.pro} extra={<RangeChip inRange={row.inRange} />} />
        <Result good={good} word={word} line={line} link={signature ? explorerTxUrl(proNetwork(), signature) : null} linkLabel={w.explorer} />
        {extraOutcome.kind === 'unknown' && connection ? (
          <Action onClick={() => void useProExtra.getState().recheck(connection.address)} busy={extraPhase === 'sending'} disabled={extraPhase === 'sending'}>
            {w.checking}
          </Action>
        ) : (
          <Quiet full onClick={() => useProExtra.getState().reset()}>
            {good || extraOutcome.kind === 'partial' ? w.ok : w.again}
          </Quiet>
        )}
      </>
    );
  }

  const said = notice ? noticeKey(notice.text, 'pro') : null;
  const waiting = phase === 'reviewing' || PRO_LOCKED.has(phase);
  const poolLabel = phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : activeVerb;
  const label = (privStep ? privateLabel : null) ?? poolLabel;
  const press = () => {
    if (!connection) return onConnect();
    if (activatingCare) return void useProPier.getState().runCare(connection, { kind: 'care_on', nftMint: boat.nftMint, pool: boat.pool, stopPct: careStop });
    if (usesExtra && extraTarget) {
      if (shownExtra) void useProExtra.getState().confirm(connection);
      else void useProExtra.getState().prepare(connection, extraTarget);
      return;
    }
    if (act === 'reposition') return;
    if (fromPrivate) return void usePrivateEarn.getState().backPro(connection, act, boat, pier);
    if (shownV1) void useProPier.getState().confirm(connection, holdings);
    else void useProPier.getState().prepare(connection, v1Target, holdings);
  };
  const network = summaryV1 ? w.network(digits(proSolText(summaryV1.networkLamports), lang)) : null;
  const rewardText = summaryV1 && 'rewards' in summaryV1 ? proRewardsText(pier, summaryV1.rewards) : '';

  return (
    <>
      <TicketHead coins={row.coins} name={row.name} sub={row.mark ? `${digits(row.mark, lang)} · ${w.pro}` : w.pro} extra={<RangeChip inRange={row.inRange} />} />
      <div className={e.get}>
        <span className={e.getCol}>
          <span className={e.cap}>{w.now}</span>
          <span className={e.amounts}>{sumText(row.nowUsd, lang)}</span>
        </span>
        <span className={e.getCol}>
          <span className={e.cap}>{w.earned}</span>
          <span className={e.amounts} data-tone={resultTone(row.earnedUsd)}>
            {sumText(row.earnedUsd, lang, true)}
          </span>
        </span>
      </div>
      {row.result && !boat.empty ? <ResultFacts result={row.result} solPriceUsd={solPriceUsd} /> : null}

      {boat.cared ? (
        <div className={e.oneLine} data-earn-cared="pro">
          <span>
            <Chip tone="ok" dot>
              {w.caredHere}
            </Chip>
            {boat.care?.stopBelow ? ` · ${w.proCareStopPrice(`${digits(proPrice(boat.care.stopBelow), lang)} ${pier.y.symbol}`)}` : ''}
          </span>
          {connection ? (
            <Quiet size="s" disabled={waiting} aria-busy={waiting || undefined} onClick={() => void useProPier.getState().runCare(connection, { kind: 'care_off', nftMint: boat.nftMint, pool: boat.pool })}>
              {w.proCareOffAction}
            </Quiet>
          ) : null}
        </div>
      ) : careOffered ? (
        <div className={e.choice} data-earn-care="pro">
          <SwitchRow label={w.careTitle} on={wantCare} disabled={waiting || privStep !== null} onChange={(on) => useProPier.getState().setWantCare(on)} />
          {activatingCare ? (
            <>
              <Kick>{w.careStop}</Kick>
              <Segment<ProCareStopId>
                label={w.careStop}
                value={String(careStop) as ProCareStopId}
                onChange={(id) => useProPier.getState().setStop(proCareStopOf(id))}
                items={PRO_CARE_STOP_IDS.map((id) => ({ id, label: id === '0' ? w.careStopOff : digits(`−${id}%`, lang) }))}
              />
            </>
          ) : null}
        </div>
      ) : null}

      {activatingCare ? (
        <OneLine label={w.proCareHow} line={w.proCareLine}>
          <p>{w.proCareText1}</p>
          <p>{w.proCareText2}</p>
          <p>{w.proCareText3}</p>
        </OneLine>
      ) : (
        <>
          {acts.length > 1 ? (
            <Tabs<ProAct>
              fill
              label={w.actions}
              value={act}
              onChange={(id) => void pick({ kind: 'proPosition', nftMint: boat.nftMint, act: id })}
              items={acts.map((id) => ({ id, label: id === 'compound' ? w.addMore : w[PRO_VERB[id]] }))}
            />
          ) : null}

          {act === 'reposition' && hasLiquidity ? (
            <div className={e.choice}>
              <Kick>{w.goal}</Kick>
              <Segment<ProGoal>
                label={w.goal}
                value={moveGoal}
                onChange={(id) => {
                  if (waiting) return;
                  useProExtra.setState({ notice: null });
                  setMoveGoal(id);
                }}
                items={PRO_GOALS.map((id) => ({ id, label: w[GOAL_WORD[id]] }))}
              />
              <Kick>{w.width}</Kick>
              <Segment<PierStyle>
                label={w.width}
                value={moveStyle}
                onChange={(id) => {
                  if (waiting) return;
                  useProExtra.setState({ notice: null });
                  setMoveStyle(id);
                }}
                items={PIER_STYLES.map((id) => ({ id, label: w[WIDTH_WORD[id]] }))}
              />
            </div>
          ) : null}

          {act === 'leave' && hasLiquidity && !fromPrivate ? (
            <div className={e.choice}>
              <SwitchRow
                label={w.receiveInSol}
                on={toSol}
                disabled={waiting}
                onChange={(on) => {
                  useProExtra.setState({ notice: null });
                  useProPier.setState({ notice: null });
                  setToSol(on);
                }}
              />
            </div>
          ) : null}

          {summaryExtra?.action === 'reposition' ? (
            <>
              <div className={e.getCol}>
                <span className={e.cap}>{w.repositionNewRange}</span>
                <span className={e.amounts}>{`${digits(proPrice(summaryExtra.lowerPrice), lang)} – ${digits(proPrice(summaryExtra.upperPrice), lang)} ${pier.y.symbol}`}</span>
                <span className={`${e.cap} ${e.capWrap}`}>{digits(proAmounts(pier, summaryExtra.goesIn.xRaw, summaryExtra.goesIn.yRaw), lang)}</span>
              </div>
              <OneLine label={w.repositionDetails} line={w.repositionLine}>
                <Facts
                  rows={[
                    [w.repositionFrom, digits(proAmounts(pier, summaryExtra.withdrawn.xRaw, summaryExtra.withdrawn.yRaw), lang) || null],
                    [w.dGoesIn, digits(proAmounts(pier, summaryExtra.goesIn.xRaw, summaryExtra.goesIn.yRaw), lang) || null],
                    [w.dNetwork, `${digits(proSolText(summaryExtra.networkLamports), lang)} SOL`],
                  ]}
                />
                {shownExtra ? <p>{w.approvals(String(shownExtra.review.transactions.length))}</p> : null}
                <p>{w.bandText}</p>
                <p>{w.keysText}</p>
              </OneLine>
            </>
          ) : summaryExtra?.action === 'zap_out' ? (
            <>
              <div className={e.getCol}>
                <span className={e.cap}>{w.zapOutExpected}</span>
                <span className={e.amounts}>{`≈ ${digits(proSolText(summaryExtra.expectedSolLamports), lang)} SOL`}</span>
              </div>
              <OneLine label={w.zapOutDetails} line={w.receiveInSolLine}>
                <Facts
                  rows={[
                    [w.zapOutMin, `${digits(proSolText(summaryExtra.minSolLamports), lang)} SOL`],
                    [w.dNetwork, `${digits(proSolText(summaryExtra.networkLamports), lang)} SOL`],
                  ]}
                />
                {shownExtra ? <p>{w.approvals(String(shownExtra.review.transactions.length))}</p> : null}
                <p>{w.zapOutKeepNote}</p>
                <p>{w.keysText}</p>
              </OneLine>
            </>
          ) : summaryV1?.action === 'compound' ? (
            <div className={e.getCol}>
              <span className={e.cap}>{w.takeAndAdd}</span>
              <span className={e.amounts}>{digits(proAmounts(pier, summaryV1.collected.xRaw, summaryV1.collected.yRaw), lang) || w.nothingYet}</span>
              <span className={`${e.cap} ${e.capWrap}`}>{lineOf([w.band(digits(bandPct(summaryV1.bandBps), lang)), network, w.stays])}</span>
            </div>
          ) : summaryV1?.action === 'collect' ? (
            <div className={e.getCol}>
              <span className={e.cap}>{w.youTake}</span>
              <span className={e.amounts}>{digits([summaryV1.fees ? proAmounts(pier, summaryV1.fees.xRaw, summaryV1.fees.yRaw) : '', rewardText].filter(Boolean).join(' + '), lang) || w.nothingYet}</span>
              <span className={`${e.cap} ${e.capWrap}`}>{lineOf([network, w.stays])}</span>
            </div>
          ) : summaryV1?.action === 'leave' ? (
            <div className={e.getCol}>
              <span className={e.cap}>{w.youGetBack}</span>
              <span className={e.amounts}>{digits(proAmounts(pier, summaryV1.expected.xRaw, summaryV1.expected.yRaw), lang) || '—'}</span>
              {/* One worth where the engine tells it; the removal's own least of each coin where it does not (1.109.0). */}
              <span className={`${e.cap} ${e.capWrap}`}>
                {lineOf([
                  summaryV1.leastWorthLamports
                    ? w.worthAtLeast(digits(`${proSolText(summaryV1.leastWorthLamports)} SOL`, lang))
                    : w.atLeast(digits(proAmounts(pier, summaryV1.minimum.xRaw, summaryV1.minimum.yRaw), lang) || '0'),
                  w.band(digits(bandPct(summaryV1.bandBps), lang)),
                  network,
                ])}
              </span>
            </div>
          ) : summaryV1?.action === 'close' ? (
            <div className={e.getCol}>
              <span className={e.cap}>{w.close}</span>
              <span className={`${e.cap} ${e.capWrap}`}>{lineOf([network, w.closes])}</span>
            </div>
          ) : !possible && connection ? (
            <Note tone="plain">{w.nothingYet}</Note>
          ) : null}
        </>
      )}

      {!boat.inRange && !boat.empty ? <span className={`${e.cap} ${e.capWrap}`}>{`${digits(proPrice(boat.lowerPrice), lang)} – ${digits(proPrice(boat.upperPrice), lang)} ${pier.y.symbol}. ${w.rangeText}`}</span> : null}
      {notice ? <Note tone={notice.tone}>{w[said ?? 'notSent']}</Note> : null}
      {fromPrivate ? <PrivateBackPart position={privTarget} name={names} /> : null}
      <Action
        onClick={press}
        busy={waiting || privStep !== null}
        disabled={waiting || privBusy || (fromPrivate && connection !== null && !pocketReady) || (connection !== null && !possible)}
      >
        {connection ? label : w.connect}
      </Action>
    </>
  );
}
