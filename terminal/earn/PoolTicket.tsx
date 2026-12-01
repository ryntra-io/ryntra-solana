'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { CARE_MODE, careToWithdraw, useCare, type CareRow } from '@/city/lib/earn/care';
import { SOL_MINT } from '@/city/lib/earn/lst';
import { GOAL_SHAPE, MAX_HALF, PIER_GOALS, PIER_RESERVE_LAMPORTS, PIER_SLIPPAGE_BPS, PIER_STYLES, STYLE_HALF, pierCosts, pierHalf, otherInSol, solShort, solUsd, styleOfHalf, unitsShort, zapFigures, type Pier, type PierGoal, type PierStyle } from '@/city/lib/earn/pier';
import { pierSeries } from '@/city/lib/earn/pier-history';
import { PIER_LOCKED, pierChoice, pierGoal, usePier, zapReviewOf } from '@/city/lib/earn/pier-store';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { holdNow, type OneCoin } from '@/terminal/pool/one-pier';
import { Action, AmountField, Chip, Kick, Quiet, Segment, SwitchRow } from '@/terminal/ui';
import { Facts, Note, OneLine, Result, RiskDots, TicketHead, iconOf } from './bits';
import { CARE_STOP_IDS, careBlock, careDaySol, caredHere, careStopOf, careWidthOf, type CareStopId } from './care-ticket';
import { noticeKey } from './failures';
import { SHAPE_WORD, factRows, rangeLine } from './range/facts';
import { GapNote } from './range/GapNote';
import { binsFirstDeposit } from '@/lib/earn-pools/first-deposit';
import { binsEmpty, dayEstimate, dayMove, edgeTexts, gapView, heldShare, pctText, rangeView, rangeWorth, reachOf, rentView } from './range/model';
import { Names, RangeEditor, RangeLine, useEditorId } from './range/RangeEditor';
import { useBins, useTune } from './range/useBins';
import { RANGE } from './range/words';
import { feeText, shortUsd, sumText, widthRisk, type PoolRow } from './rows';
import { useRefreshAfter } from './useReads';
import { EARN } from './words';
import { PrivateAddEnd, PrivateAddPart, usePocketReady, usePrivateAddPlan, usePrivateBusy, usePrivateEarnOn, usePrivateLabel, usePrivateSol } from './private/PrivateEarn';
import { usePrivateEarn } from './private/usePrivateEarn';
import { PRIVATE_EARN } from './private/words';
import e from './earn.module.css';

/** With a wallet the pool admits, the exact figures follow the form after this pause, once per choice. */
const AUTO_REVIEW_MS = 450;

const GOAL_WORD = { even: 'goalEven', near: 'goalNear', edges: 'goalEdges' } as const;
const WIDTH_WORD = { calm: 'widthCalm', balanced: 'widthBalanced', dense: 'widthDense' } as const;
/** The styles from the narrowest: a width by hand that stands between two carries the narrower one's risk. */
const NARROW_FIRST: readonly PierStyle[] = ['dense', 'balanced', 'calm'];

/** A form's change while its figures are still being built: the build is let go, the change stands (nothing is signed yet). */
function edit(change: () => void): void {
  if (usePier.getState().phase === 'reviewing') usePier.setState({ phase: 'idle' });
  change();
}

/** The first letter up: the parts of the one line are written to follow one another. */
export function lineOf(parts: readonly (string | null)[]): string {
  const said = parts.filter(Boolean).join(' · ');
  return said.charAt(0).toLocaleUpperCase() + said.slice(1);
}

/**
 * Adding to a pool: the goal and the range, the amount in SOL, the one line before the signature and the one amber
 * action. The pool's own flow as the city runs it — the part of the SOL the other coin needs is swapped and the position
 * opened in one approval; the exact figures are built while the form is read, and the wallet signs exactly those.
 * On a pool's own page the page names the pool: `bare` leaves out the ticket's head, and `peek` shows the
 * range over the pool's liquidity — its bars and edges — before «Tune» opens the rest.
 *
 * Where the agent's care is open, one switch more — «Your agent looks after it» (`./care-ticket.ts`, the city's
 * `city/lib/earn/care.ts`): turned on, the stop is picked and the one action gives the SOL to her agent, which opens the
 * position and looks after it; a care already at work on this pool stands on top with its own «Stop and take it back».
 *
 * `coin`: what the pool's other coin says by its own mint (a coin of Token-2022, read with the pool for its
 * page). A fee it takes from every transfer of it stands as one line before the signature — the rate, and once the exact
 * figures are built, what reaches the position after it; a program of its issuer's on every transfer, its issuer's pause
 * or the window of a step of its units says its line and holds the action, before a wallet is asked for anything.
 */
export function PoolTicket({ pier, row, addOpen, onConnect, bare = false, peek = false, risk = null, coin = null }: { pier: Pier; row: PoolRow; addOpen: boolean; onConnect: () => void; bare?: boolean; peek?: boolean; risk?: ReactNode; coin?: OneCoin | null }) {
  const w = useWords(EARN);
  const rw = useWords(RANGE);
  const lang = useLang();
  const style = usePier((st) => st.style);
  const own = usePier((st) => st.half);
  const copied = usePier((st) => st.copy !== null);
  const picked = usePier((st) => st.goal);
  const goal = pierGoal(pier, picked);
  const typed = usePier((st) => st.typed);
  const phase = usePier((st) => st.phase);
  const reviewed = usePier((st) => st.reviewed);
  const costsFor = usePier((st) => st.costs);
  const notice = usePier((st) => st.notice);
  const outcome = usePier((st) => st.outcome);
  const statesFor = usePier((st) => st.states);
  const candles = usePier((st) => st.candles);
  const days = usePier((st) => st.days);
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const owner = connection?.address ?? null;
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  const states = owner && statesFor?.owner === owner ? statesFor.value : null;
  const admitted = states?.add === 'on';
  const costs = costsFor?.pool === pier.pool.address ? costsFor.value : null;
  // The agent's care: offered where its switch is open and the pool is not a copied strategy; off until she turns it on.
  // On the city's own pairs only — in a pool of any other coin the person looks after the position.
  const careOffered = CARE_MODE !== 'closed' && !copied && pier.pair !== 'other';
  const [careChosen, setCareChosen] = useState(false);
  const caring = careOffered && careChosen;
  // In the private mode the SOL comes from the private balance — the wallet's open SOL is not what limits it.
  // The agent's care is the open path: its own check of the wallet stands.
  const priv = usePrivateEarnOn();
  const fromPrivate = priv && !caring;
  const choice = useMemo(() => pierChoice(pier, style, typed, fromPrivate ? null : holdings, owner, states?.ceilingUsd ?? null, costs, goal, own), [pier, style, goal, typed, holdings, owner, states, costs, own, fromPrivate]);
  const pw = useWords(PRIVATE_EARN);
  const privateSol = usePrivateSol();
  const pocketReady = usePocketReady();
  const privStep = usePrivateEarn((st) => (st.on === pier.pool.address ? st.step : null));
  const privEnd = usePrivateEarn((st) => (st.on === pier.pool.address && st.flow === 'add' ? st.end : null));
  const privateLabel = usePrivateLabel(phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : w.addToPool);
  const privBusy = usePrivateBusy();
  const privPlan = usePrivateAddPlan(fromPrivate, choice.lamports, spendable(holdings, SOL_MINT), costs?.total ?? PIER_RESERVE_LAMPORTS);
  const shown = reviewed && choice.key && reviewed.key === choice.key ? reviewed : null;
  const zapped = zapReviewOf(shown);
  const figures = zapped ? zapFigures(zapped, pier) : null;
  const bins = useBins('dlmm', pier.pool.address);
  const [tune, setTune] = useTune();
  const editorId = useEditorId();
  const carePhase = useCare((st) => st.phase);
  const careNotice = useCare((st) => st.notice);
  const careStop = useCare((st) => st.stop);
  const cares = useCare((st) => st.cares);
  const here = useMemo(() => (careOffered ? caredHere(cares, pier.pool.address) : []), [careOffered, cares, pier.pool.address]);

  // The pool's price far from the market's — and, with nothing at that price, no deposit until it meets it.
  const binsRead = bins.status === 'ready' ? bins.value : null;
  const gapNow = binsRead ? gapView(binsRead.market.gapPct, binsRead.stepBps, binsEmpty(binsRead.bins) ?? false) : null;
  // Nothing at the pool's price and no market's price to set it against — no deposit, and one line says what to
  // do: try again in a moment, or pick a pool with liquidity.
  const firstRead = binsRead ? binsFirstDeposit(binsRead) : null;
  const unseen = firstRead?.verdict === 'unread' || firstRead?.verdict === 'unpriced' ? firstRead.verdict : null;
  const held = (gapNow?.held ?? false) || unseen !== null;
  // The coin itself holds new money back — its issuer's program on every transfer, a pause, a step of its units.
  const coinHeld = holdNow(coin, Date.now());
  // The exact figures of what is on the form, while the person reads it — the plain add's; the care builds its own.
  useEffect(() => {
    // From the private balance the Zap's figures are built once the SOL is out on the wallet: the press builds them.
    if (held || caring || !connection || fromPrivate || !admitted || !choice.key || phase !== 'idle' || notice || shown) return;
    // A coin that holds new money back is not asked for figures its own door would refuse.
    if (coinHeld) return;
    const timer = setTimeout(() => void usePier.getState().prepare(connection, { kind: 'add' }, useWallet.getState().holdings), AUTO_REVIEW_MS);
    return () => clearTimeout(timer);
  }, [held, coinHeld, caring, fromPrivate, connection, admitted, choice.key, phase, notice, shown]);

  // The wallet's cares, read once the ticket knows the wallet: one at work on this pool stands on top.
  useEffect(() => {
    if (careOffered && owner) void useCare.getState().load(owner);
  }, [careOffered, owner]);
  // Another pool's ticket starts from a clean care: a result said for one pool is not said for the next.
  useEffect(() => {
    const st = useCare.getState();
    if (st.phase === 'done' || st.notice) st.reset();
  }, [pier.pool.address]);

  if (outcome) return <PoolOutcome pier={pier} row={row} />;

  const sol = spendable(holdings, SOL_MINT);
  const half = pierHalf(style, own);
  // A width by hand carries the risk of the style it stands nearest to.
  const near = styleOfHalf(half) ?? NARROW_FIRST.reduce((best, id) => (Math.abs(STYLE_HALF[id] - half) < Math.abs(STYLE_HALF[best] - half) ? id : best));
  const stepBps = pier.pool.binStepBps!;
  const read = bins.status === 'ready' ? bins.value : null;
  // The pool's own price and bins where they were read; until then the venue's price, counted by the step.
  const counted = rangeView(read?.price ?? pier.pool.price, stepBps, half, read?.bins ?? null);
  // Once a Review stands the range is the Review's own — the very bins it opens, at the price it was built at: a read of
  // the bins a moment older never stands in for what is signed.
  const built = zapped?.preview.range?.kind === 'bins' ? zapped.preview.range : null;
  const builtAt = built ? { low: Number(built.lowerPrice), high: Number(built.upperPrice), price: Number(zapped!.preview.price) } : null;
  const range = builtAt && builtAt.low > 0 && builtAt.high > builtAt.low && builtAt.price > 0 ? { ...counted, low: builtAt.low, high: builtAt.high, downPct: (1 - builtAt.low / builtAt.price) * 100, upPct: (builtAt.high / builtAt.price - 1) * 100 } : counted;
  const priceNow = range === counted ? (read?.price ?? pier.pool.price) : builtAt!.price;
  const price = solUsd(pier);
  const depositUsd = choice.lamports !== null && price !== null ? (Number(choice.lamports) / 1e9) * price : null;
  // What lies in the range now is said in the pool's second coin: dollars at that coin's own price.
  const yUsd = pier.pool.y.priceUsd ?? (pier.solSide === 'y' ? price : null);
  // How far the pool's price walked in the day gone, from the engine's candles of the pair: a range narrower than that
  // walk holds the price only a part of the day.
  // SOL against dollars walks as SOL's own price, wicks included; a staked SOL against SOL walks as the ratio of two
  // closes — a pair that moves little.
  const solLine = candles[pier.sol.mint];
  const otherLine = pier.pair === 'lst' ? candles[pier.other.mint] : null;
  const move =
    pier.pair === 'usdc'
      ? (days[pier.sol.mint] ?? null)
      : solLine?.status === 'ready' && otherLine?.status === 'ready'
        ? dayMove(pierSeries(pier, solLine.value, otherLine.value))
        : null;
  const day = dayEstimate({ lpFees24hUsd: pier.pool.lpFees24hUsd, depositUsd, rangeUsd: read && yUsd !== null ? rangeWorth(read, half) * yUsd : null, poolUsd: pier.pool.tvlUsd, held: heldShare(range.steps, stepBps, move?.low ?? null, move?.high ?? null) });
  const daySaid = day ? (day.basis === 'range' ? rw.dayOf(sumText(day.dayUsd, lang)) : rw.dayPool(sumText(day.dayUsd, lang))) : null;
  const goesIn = figures?.amounts.length
    ? figures.amounts.join(' + ')
    : choice.split
      ? `${solShort(choice.split.solLamports)} SOL + ${unitsShort(choice.split.otherUnits, pier.other.decimals)} ${pier.other.symbol}`
      : null;
  // The swap of the part the other coin needs: the Review's own once it stands, an even half at the pool's price before.
  const leg = zapped?.preview.swap ?? null;
  const legRate = leg && leg.route !== 'none' && /^[1-9]\d*$/.test(leg.inAmount) && /^[1-9]\d*$/.test(leg.expectedOut) ? Number(leg.expectedOut) / 10 ** pier.other.decimals / (Number(leg.inAmount) / 1e9) : null;
  // What the swap should bring and its rate are one quote: the two multiply out. The least it brings is behind the «i».
  const legOut = legRate !== null && leg ? `≈ ${unitsShort(BigInt(leg.expectedOut), pier.other.decimals)} ${pier.other.symbol}` : null;
  const swapped = figures
    ? figures.swapInSol
      ? { from: figures.swapInSol, to: legOut ?? figures.swapFloor ?? '—', rate: legOut && legRate !== null ? solShort(legRate) : null, unit: pier.other.symbol }
      : ('none' as const)
    : choice.split && choice.lamports !== null
      ? { from: `≈ ${solShort(choice.lamports - choice.split.solLamports)} SOL`, to: `${unitsShort(choice.split.otherUnits, pier.other.decimals)} ${pier.other.symbol}`, rate: solShort(1 / otherInSol(pier)), unit: pier.other.symbol }
      : null;
  // The coin's own fee on a transfer — the exact rate of the Review once it stands, the mint's own before; and
  // what reaches the position of the coin after it, from the Review's own deposit.
  const coinFee = zapped?.preview.coinFee ?? null;
  const coinFeeBps = coinFee ? Math.max(coinFee.bps, coinFee.next?.bps ?? 0) : (coin?.feeBps ?? null);
  const coinIn = coinFee && zapped?.preview.deposit ? (pier.solSide === 'x' ? zapped.preview.deposit.y : zapped.preview.deposit.x) : null;
  const coinFeeLine =
    coinFeeBps === null
      ? null
      : coinIn && /^[1-9]\d*$/.test(coinIn.units)
        ? w.coinFeeIn(digits(String(coinFeeBps / 100), lang), pier.other.symbol, digits(`${unitsShort(BigInt(coinIn.units), pier.other.decimals)} ${pier.other.symbol}`, lang))
        : w.coinFee(digits(String(coinFeeBps / 100), lang), pier.other.symbol);
  const reviewCosts = zapped ? pierCosts(zapped) : null;
  const guestRent = read ? rentView(read.rent, read.activeId, half) : null;
  const rent = reviewCosts ? { pay: solShort(reviewCosts.rent), back: solShort(reviewCosts.rentBack), all: reviewCosts.rent === reviewCosts.rentBack, exact: true } : guestRent ? { pay: solShort(guestRent.pay), back: solShort(guestRent.back), all: guestRent.pay === guestRent.back, exact: false } : null;
  const facts = factRows(rw, lang, {
    range,
    // One word for a step of the price on every pool's form («33 bins» here, «33 steps» on DLMM Pro's).
    steps: 'steps',
    shape: GOAL_SHAPE[goal],
    goesIn,
    exact: Boolean(figures?.amounts.length),
    swap: swapped,
    rent,
    fee: figures ? { inPct: figures.feePct } : null,
    day: day ? { usd: sumText(day.dayUsd, lang), basis: day.basis } : null,
  });
  const marketSaid = gapNow?.far && read?.market.price ? `${edgeTexts(read.market.price, read.market.price, read.market.price, stepBps).now} ${pier.pool.y.symbol}` : null;
  // The range's two prices behind «Details», to the places the pool's step needs.
  const edges = edgeTexts(range.low, range.high, priceNow, stepBps);
  const problem =
    !typed || !choice.problem
      ? null
      : choice.problem === 'format'
        ? w.pFormat
        : choice.problem === 'min'
          ? w.pMin(`${digits(solShort(choice.minimum), lang)} SOL`)
          : choice.problem === 'ceiling'
            ? w.pMax(`${digits(solShort(choice.ceiling), lang)} SOL`)
            : w.pBalance;
  const said = notice ? noticeKey(notice.text, 'pool') : null;
  const closed = connection !== null && states !== null && !admitted;
  const waiting = phase === 'reviewing' || PIER_LOCKED.has(phase);
  const poolLabel = phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : w.addToPool;
  const privLabel = privStep ? privateLabel : null;
  const label = privLabel ?? poolLabel;
  // A break left SOL on the wallet: the press uses it first and takes out only what is missing.
  const privLeft = privEnd?.kind === 'wallet';
  // Without a wallet the button connects one: nothing of the private balance stands in its way.
  const privBlocked = fromPrivate && connection !== null && (!pocketReady || (privPlan?.kind === 'refuse' && !privLeft));
  const press = () => {
    if (!connection) return onConnect();
    if (fromPrivate) return void usePrivateEarn.getState().add(connection, pier.pool.address, { lamports: choice.lamports, walletSol: sol, reserve: costs?.total ?? PIER_RESERVE_LAMPORTS });
    if (shown) void usePier.getState().confirm(connection, useWallet.getState().holdings);
    else void usePier.getState().prepare(connection, { kind: 'add' }, holdings);
  };
  // The care: the range's width the agent keeps, why it cannot go yet, and its one action.
  const careWidth = careWidthOf(half);
  const careStopped = careBlock({ lamports: choice.lamports, problem: choice.problem, width: careWidth });
  const careBusy = carePhase === 'building' || carePhase === 'wallet' || carePhase === 'sending';
  const careLabel = carePhase === 'building' ? w.building : carePhase === 'wallet' ? w.inWallet : carePhase === 'sending' ? w.sending : w.careGive;
  const give = () => {
    if (!connection) return onConnect();
    if (choice.lamports) void useCare.getState().give(connection, { pool: pier.pool.address, lamports: choice.lamports, width: careWidth, shape: GOAL_SHAPE[goal] });
  };

  return (
    <>
      {/* A day's fees as the table's row says them: what trades paid the pool, from the very read the ticket stands on. */}
      {bare ? null : <TicketHead coins={row.coins} name={row.name} sub={feeText(row.feePct, lang)} figure={pier.pool.fees24hUsd !== null ? shortUsd(pier.pool.fees24hUsd, lang) : null} figureCap={w.fees24} />}
      {here.length ? <CaredHere rows={here} /> : null}
      {/* While the wallet is open or the bytes travel, the form is what is being signed: it holds still. */}
      <fieldset className={e.form} disabled={PIER_LOCKED.has(phase) || careBusy || privStep !== null}>
      <AmountField
        label={w.youPut}
        aside={fromPrivate ? (privateSol !== null ? pw.balance(digits(solShort(privateSol), lang)) : undefined) : sol !== null ? w.balance(digits(solShort(sol), lang)) : undefined}
        value={typed}
        onChange={(text) => edit(() => usePier.getState().setTyped(text))}
        asset={{ symbol: 'SOL', icon: iconOf(SOL_MINT) }}
      />
      <div className={e.choice}>
        <Kick>{w.goal}</Kick>
        <Segment<PierGoal> label={w.goal} value={goal} onChange={(id) => edit(() => usePier.getState().setGoal(id))} items={PIER_GOALS.map((id) => ({ id, label: w[GOAL_WORD[id]] }))} className={e.goals} />
        <Names items={PIER_GOALS.map((id) => ({ id, label: rw[SHAPE_WORD[GOAL_SHAPE[id]]], on: id === goal }))} />
      </div>
      <div className={e.choice}>
        <div className={e.choiceHead}>
          <Kick>{w.width}</Kick>
          <span className={e.riskRow}>
            <Kick>{w.risk}</Kick>
            <RiskDots dots={widthRisk(near, row.staked)} label={w.riskOf(String(widthRisk(near, row.staked)))} />
          </span>
        </div>
        <Segment<PierStyle> label={w.width} value={styleOfHalf(half)} onChange={(id) => edit(() => usePier.getState().setStyle(id))} items={PIER_STYLES.map((id) => ({ id, label: w[WIDTH_WORD[id]] }))} />
        <Names items={PIER_STYLES.map((id) => ({ id, label: digits(`±${pctText(reachOf(stepBps, pierHalf(id)).upPct)}%`, lang), on: id === styleOfHalf(half) }))} />
      </div>
      <RangeLine line={rangeLine(rw, lang, range, pier.pool.y.symbol, 'steps', stepBps)} open={tune} onOpen={setTune} controls={editorId} />
      {tune || peek ? (
        <RangeEditor
          id={editorId}
          bins={bins}
          range={range}
          price={priceNow}
          stepBps={stepBps}
          half={half}
          max={MAX_HALF}
          shape={GOAL_SHAPE[goal]}
          unit={pier.pool.y.symbol}
          onHalf={copied || PIER_LOCKED.has(phase) ? undefined : (next) => edit(() => usePier.getState().setHalf(next))}
          facts={facts}
          compact={!tune}
        />
      ) : null}
      </fieldset>
      {careOffered ? (
        <div className={e.choice} data-earn-care="">
          <SwitchRow
            label={w.careTitle}
            on={careChosen}
            disabled={careBusy}
            onChange={(on) => {
              setCareChosen(on);
              useCare.getState().reset();
            }}
          />
          {caring ? (
            <>
              <Kick>{w.careStop}</Kick>
              <Segment<CareStopId> label={w.careStop} value={String(careStop) as CareStopId} onChange={(id) => useCare.getState().setStop(careStopOf(id))} items={CARE_STOP_IDS.map((id) => ({ id, label: id === '0' ? w.careStopOff : digits(`−${id}%`, lang) }))} />
            </>
          ) : null}
        </div>
      ) : null}
      <GapNote gap={gapNow} market={marketSaid} />
      {caring ? (
        <OneLine label={w.careHow} line={w.careLine}>
          <p>{w.careText1}</p>
          <p>{w.careText2}</p>
          <p>{w.careText3}</p>
          <p>{w.rangeText}</p>
        </OneLine>
      ) : (
      <OneLine label={w.poolDetails} line={lineOf([figures ? (figures.feePct ? w.ryntraFee(digits(figures.feePct, lang)) : w.ryntraNone) : null, w.band(digits(String(PIER_SLIPPAGE_BPS / 100), lang))])}>
        <Facts
          rows={[
            [w.dRange, digits(`${edges.low} – ${edges.high} ${pier.pool.y.symbol}`, lang)],
            [w.dGoesIn, goesIn ? digits(`≈ ${goesIn}`, lang) : null],
            [w.dSwap, figures?.swapInSol ? `${digits(figures.swapInSol, lang)} → ${digits(figures.swapFloor ?? '—', lang)}` : null],
            [w.dMinimum, `${digits(solShort(choice.minimum), lang)} SOL`],
            [w.dDeposit, figures?.rentSol ? `${digits(figures.rentSol, lang)} SOL${figures.rentBack ? `, ${w.dDepositBack}` : ''}` : null],
            [w.dNetwork, figures ? `${digits(figures.networkSol, lang)} SOL` : null],
            [w.dTradeFee, feeText(pier.pool.feePct, lang)],
            [w.dDay, daySaid],
          ]}
        />
        {figures ? <p>{w.approvals(String(figures.transactions))}</p> : null}
        <p>{w.bandText}</p>
        <p>{w.rangeText}</p>
        <p>{rw.aboutEven}</p>
        <p>{rw.aboutDay}</p>
        <p>{rw.aboutRent}</p>
        <p>{w.feeText}</p>
        <p>{w.keysText}</p>
      </OneLine>
      )}
      {problem ? <Note>{problem}</Note> : null}
      {caring ? (
        <>
          {careStopped === 'width' ? <Note>{w.careNarrow}</Note> : null}
          {careNotice ? <Note>{careNotice === 'cancelled' ? w.careCancelled : w.careFailed}</Note> : null}
          {carePhase === 'done' ? (
            <>
              <Result good word={w.careDone} line={w.careDoneLine} />
              <Quiet full onClick={() => useCare.getState().reset()}>
                {w.ok}
              </Quiet>
            </>
          ) : (
            <Action onClick={give} busy={careBusy} disabled={careBusy || held || (connection !== null && careStopped !== null)} data-earn-care-give="">
              {connection ? careLabel : w.connect}
            </Action>
          )}
        </>
      ) : (
        <>
          {states?.stopped ? <Note>{w.paused}</Note> : closed || !addOpen ? <Note>{w.fClosed}</Note> : null}
          {notice ? <Note tone={notice.tone}>{said ? w[said] : notice.text}</Note> : unseen ? <Note>{w[unseen === 'unread' ? 'marketUnread' : 'marketUnpriced']}</Note> : coinHeld ? <Note>{w[coinHeld === 'COIN_HOOK' ? 'holdHook' : coinHeld === 'COIN_PAUSED' ? 'holdPaused' : 'holdStep']}</Note> : null}
          {/* A coin that takes its own fee on every transfer — one line before the signature, the count behind «i». */}
          {coinFeeLine ? (
            <OneLine line={coinFeeLine} label={w.coinFeeLabel}>
              <p>{w.coinFeeWhy}</p>
              <p>{w.coinFeeCounted}</p>
            </OneLine>
          ) : null}
          {/* In a pool of a coin Earn did not check, one line before the signature says the pair moves. */}
          {risk}
          {fromPrivate ? <PrivateAddPart pool={pier.pool.address} plan={privPlan} name={() => null} /> : null}
          <Action onClick={press} busy={waiting || privStep !== null} disabled={waiting || privBusy || held || (coinHeld !== null && connection !== null) || !addOpen || privBlocked || (connection !== null && (!admitted || Boolean(choice.problem)))}>
            {held ? w.waitsMarket : connection ? label : w.connect}
          </Action>
        </>
      )}
    </>
  );
}

/**
 * The cares at work on this pool for the wallet: «Looked after by your agent», what it does now and what it took
 * today, and her own «Stop and take it back» — one approval in her wallet, no agent needed. A care stopped but not
 * withdrawn: «Stopped — not withdrawn» and «Withdraw» — the same stop, for what the chain still holds.
 */
function CaredHere({ rows }: { rows: readonly CareRow[] }) {
  const w = useWords(EARN);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const [taking, setTaking] = useState(false);
  // What the last «Stop» or «Withdraw» from here answered: cancelled in the wallet or not through — the row stays.
  const [said, setSaid] = useState<'cancelled' | 'failed' | null>(null);
  const take = async (key: string) => {
    if (!connection || taking) return;
    setTaking(true);
    setSaid(null);
    useCare.setState({ notice: null });
    await useCare.getState().takeBack(connection, key);
    setSaid(useCare.getState().notice);
    setTaking(false);
  };
  return (
    <>
      {rows.map((care) => {
        const left = careToWithdraw(care);
        const day = left ? null : careDaySol(care);
        return (
          <div key={care.key} className={e.oneLine} data-earn-cared={left ? 'left' : ''}>
            <span>
              {left ? (
                <Chip tone="warn">{w.careLeft}</Chip>
              ) : (
                <>
                  <Chip tone="ok" dot>
                    {w.caredHere}
                  </Chip>{' '}
                  {care.inRange === false ? w.careMoving : w.careEarning}
                  {day !== null ? ` · ${w.careToday(digits(solShort(day), lang))}` : ''}
                </>
              )}
            </span>
            {connection ? (
              <Quiet size="s" disabled={taking} aria-busy={taking || undefined} onClick={() => void take(care.key)}>
                {left ? w.careWithdraw : w.careTake}
              </Quiet>
            ) : null}
          </div>
        );
      })}
      {said ? <Note>{said === 'cancelled' ? w.careCancelled : w.careFailed}</Note> : null}
    </>
  );
}

/**
 * How an add ended, in plain words: added, in part, not at all, or not known yet — never sent twice. An add that landed
 * only in part — the swap went through, the position did not open — offers one more approval that brings what the swap
 * left in the wallet back to SOL; its figure is built while the person reads what happened.
 */
function PoolOutcome({ pier, row }: { pier: Pier; row: PoolRow }) {
  const w = useWords(EARN);
  const lang = useLang();
  const outcome = usePier((st) => st.outcome);
  const phase = usePier((st) => st.phase);
  const sent = usePier((st) => st.sent);
  const rest = usePier((st) => st.rest);
  const connection = useWallet((st) => st.connection);
  const zapped = outcome?.kind === 'partial' ? zapReviewOf(sent) : null;
  const half = Boolean(zapped && zapped.preview.action === 'zap_in');

  useEffect(() => {
    if (half && connection && !rest && phase === 'partial') void usePier.getState().prepareRest(connection);
  }, [half, connection, rest, phase]);

  useRefreshAfter(outcome?.kind === 'done' || outcome?.kind === 'partial' || rest?.outcome?.kind === 'done', connection?.address ?? null);

  if (!outcome) return null;
  const restOutcome = rest?.outcome ?? null;
  const restDone = restOutcome?.kind === 'done';
  const signature =
    restOutcome && restOutcome.kind === 'done'
      ? (restOutcome.signatures.at(-1) ?? null)
      : outcome.kind === 'failed'
        ? outcome.signature
        : 'signatures' in outcome
          ? (outcome.signatures.at(-1) ?? null)
          : null;
  const good = outcome.kind === 'done' || restDone;
  const word = restDone ? (rest?.coinKept ? w.restDoneKept(pier.other.symbol) : w.restDone) : outcome.kind === 'done' ? w.doneAdd : half ? w.partialSwap(pier.other.symbol) : outcome.kind === 'partial' ? w.partial : outcome.kind === 'failed' ? w.failed : w.unknown;
  const restReview = rest?.reviewed ? zapReviewOf(rest.reviewed) : null;
  const back = restReview ? zapFigures(restReview, pier).backSol : null;
  // The coin cannot be swapped back now (its issuer paused it, the pool gives nothing for it) — the SOL comes back, the coin stays.
  const coinStays = restReview && /^[1-9]\d*$/.test(restReview.preview.coinKept ?? '0');
  const restSaid = rest?.notice ? noticeKey(rest.notice.text, 'pool') : null;
  const waiting = phase === 'wallet' || phase === 'sending';

  return (
    <>
      <TicketHead coins={row.coins} name={row.name} sub={feeText(row.feePct, lang)} />
      <Result
        good={good}
        word={word}
        line={restDone ? (rest?.coinKept ? null : w.doneTakeLine) : outcome.kind === 'done' ? w.doneAddLine : null}
        link={signature ? explorerTxUrl('mainnet', signature) : null}
        linkLabel={w.explorer}
        extra={half && !restDone && back ? <p className={e.resultLine}>{w.restBack(digits(back, lang))}</p> : null}
      />
      <PrivateAddEnd pool={pier.pool.address} />
      {half && !restDone && rest?.notice ? <Note tone={rest.notice.tone}>{restSaid ? w[restSaid] : rest.notice.text}</Note> : null}
      {half && !restDone && coinStays ? <Note tone="plain">{w.restCoinStays(pier.other.symbol)}</Note> : null}
      {outcome.kind === 'unknown' && connection ? (
        <Action onClick={() => void usePier.getState().recheck(connection.address)} busy={phase === 'sending'} disabled={phase === 'sending'}>
          {w.checking}
        </Action>
      ) : half && !restDone && connection ? (
        <>
          <Action onClick={() => void usePier.getState().takeRest(connection)} busy={waiting || (!rest?.reviewed && !rest?.notice)} disabled={waiting}>
            {phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : !rest?.reviewed && !rest?.notice ? w.building : w.takeRest}
          </Action>
          <Quiet full onClick={() => usePier.getState().again()} disabled={waiting}>
            {w.ok}
          </Quiet>
        </>
      ) : (
        <Quiet full onClick={() => usePier.getState().again()}>
          {good || outcome.kind === 'partial' ? w.ok : w.again}
        </Quiet>
      )}
    </>
  );
}
