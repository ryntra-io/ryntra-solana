'use client';

import { useEffect, useMemo, type ReactNode } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { SOL_MINT } from '@/city/lib/earn/lst';
import { GOAL_SHAPE, PIER_STYLES, STYLE_HALF, solShort, type PierStyle } from '@/city/lib/earn/pier';
import { PRO_MIN_LAMPORTS, PRO_RESERVE_LAMPORTS, proGoalsShown, bandPct, proAmounts, proChoice, proOther, proPrice, proReward, proShapeFault, proShapeRanges, proSolText, type ProBoat, type ProGoal, type ProPier } from '@/city/lib/earn/pro';
import { PRO_LOCKED, proGoalOf, proNetwork, useProPier } from '@/city/lib/earn/pro-store';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { StockPositionLine } from '@/terminal/stocks/StockPositionLine';
import { stepBpsOfSpacing } from '@/lib/earn-pools/bins';
import { binsFirstDeposit } from '@/lib/earn-pools/first-deposit';
import { useWallet } from '@/city/lib/trade/wallet';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { Action, AmountField, Chip, Kick, Quiet, Segment, SwitchRow } from '@/terminal/ui';
import { PRO_CARE_STOP_IDS, proCareEligible, proCaredHere, proCareStopOf, type ProCareStopId } from './pro-care-ticket';
import { GOAL_PRESET, SHAPE_OPEN, WAVE_OPEN, sameColumns, type Columns } from './shape/model';
import { ShapePainter } from './shape/ShapePainter';
import { useShape } from './shape/store';
import { SHAPE } from './shape/words';
import sh from './shape/shape.module.css';
import { Facts, Note, OneLine, Result, RiskDots, TicketHead, iconOf } from './bits';
import { noticeKey } from './failures';
import { watchLedger } from './ledger';
import { lineOf } from './PoolTicket';
import { SHAPE_WORD, factRows, rangeLine } from './range/facts';
import { GapNote } from './range/GapNote';
import { binsEmpty, edgeTexts, gapView, pctText, stretchView, type ShapeId } from './range/model';
import { Names, RangeEditor, RangeLine, useEditorId } from './range/RangeEditor';
import { useBins, useTune } from './range/useBins';
import { RANGE } from './range/words';
import { feeText, widthRisk, type Coin, type PoolRow } from './rows';
import { useRefreshAfter } from './useReads';
import { EARN } from './words';
import { PrivateAddEnd, PrivateAddPart, usePocketReady, usePrivateAddPlan, usePrivateBusy, usePrivateEarnOn, usePrivateLabel, usePrivateSol } from './private/PrivateEarn';
import { proChain, usePrivateEarn } from './private/usePrivateEarn';
import { PRIVATE_EARN } from './private/words';
import e from './earn.module.css';

/** With a wallet here, the exact figures follow the form after this pause, once per choice. */
const AUTO_REVIEW_MS = 450;

const GOAL_WORD = { even: 'goalEven', near: 'goalNear', edges: 'goalEdges', wave: 'goalWave' } as const;
/** How each goal spreads over the range, for the eye and the facts: the three pier shapes and Meteora's Wave. */
const PRO_GOAL_SHAPE: Readonly<Record<ProGoal, ShapeId>> = { ...GOAL_SHAPE, wave: 'wave' };
/** The goals of the form — Meteora's Wave among them — and, where the switch is open, the person's own shape beside them. */
type FormGoal = ProGoal | 'custom';
const GOALS = proGoalsShown(WAVE_OPEN);
const FORM_GOALS: readonly FormGoal[] = SHAPE_OPEN ? [...GOALS, 'custom'] : GOALS;
const WIDTH_WORD = { calm: 'widthCalm', balanced: 'widthBalanced', dense: 'widthDense' } as const;
/** A form's change while its figures are still being built: the build is let go, the change stands (nothing is signed yet). */
function edit(change: () => void): void {
  if (useProPier.getState().phase === 'reviewing') useProPier.setState({ phase: 'idle' });
  change();
}

/**
 * Adding to a pool of DLMM Pro: the same form as any pool — the goal, the range, an amount in SOL, one action. The pool
 * itself swaps the part of the SOL the other coin needs and the position opens, in one approval. The one line says the
 * pool's fee on that swap and the band of the price outside which nothing lands; the rest is behind its «i».
 *
 * Beside the three goals stands a fourth, «My shape»: a grid the person paints, 16 columns under the price
 * and 16 over it, kept under a name in this browser. The width stays the form's own: it sets how far the grid reaches.
 *
 * On a pool's own page the page names the pool, so `bare` leaves out the ticket's head, and `peek` shows the
 * range over the pool's liquidity — its bars and edges — before «Tune» opens the rest; `risk` is the one
 * line said before the signature in a pool of a volatile pair — in a pool of a checked stock the stock's own
 * line stands in its place: the issuer's rights over its token and the exchange's hours; `soon` stands in place of the action where the signature
 * is not open here yet — the form is there to try, nothing is built or signed from it.
 */
export function ProTicket({ pier, row, onConnect, bare = false, peek = false, risk, soon }: { pier: ProPier; row: PoolRow; onConnect: () => void; bare?: boolean; peek?: boolean; risk?: ReactNode; soon?: ReactNode }) {
  const w = useWords(EARN);
  const rw = useWords(RANGE);
  const lang = useLang();
  const bins = useBins('pro', pier.address);
  const [tune, setTune] = useTune();
  const editorId = useEditorId();
  const style = useProPier((st) => st.style);
  const picked = useProPier((st) => st.goal);
  const goal = proGoalOf(pier, picked);
  const shape = useProPier((st) => (SHAPE_OPEN ? st.shape : null));
  const sw = useWords(SHAPE);
  const typed = useProPier((st) => st.typed);
  const phase = useProPier((st) => st.phase);
  const reviewed = useProPier((st) => st.reviewed);
  const notice = useProPier((st) => st.notice);
  const outcome = useProPier((st) => st.outcome);
  const list = useProPier((st) => st.list);
  const boatsFor = useProPier((st) => st.boats);
  const wantCare = useProPier((st) => st.wantCare);
  const careStop = useProPier((st) => st.stop);
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const owner = connection?.address ?? null;
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  // In private mode SOL comes from the private balance — the wallet's open SOL is not what limits it.
  const priv = usePrivateEarnOn();
  const fromPrivate = priv && !soon;
  const careOpen = list.status === 'ready' && list.value.care;
  const careNetwork = list.status === 'ready' ? list.value.network : 'mainnet';
  const careOffered = proCareEligible(pier, careNetwork, careOpen) && !soon && !fromPrivate;
  const caring = careOffered && wantCare;
  const here = useMemo(
    () => (careOffered && owner && boatsFor?.owner === owner && boatsFor.value.status === 'ready' ? proCaredHere(boatsFor.value.value, pier.address) : []),
    [careOffered, owner, boatsFor, pier.address],
  );
  const choice = useMemo(() => proChoice(pier, style, goal, typed, fromPrivate ? null : holdings, owner, shape), [pier, style, goal, typed, holdings, owner, shape, fromPrivate]);
  const pw = useWords(PRIVATE_EARN);
  const privateSol = usePrivateSol();
  const pocketReady = usePocketReady();
  const privStep = usePrivateEarn((st) => (st.on === pier.address ? st.step : null));
  const privEnd = usePrivateEarn((st) => (st.on === pier.address && st.flow === 'add' ? st.end : null));
  const privBusy = usePrivateBusy();
  const privPlan = usePrivateAddPlan(fromPrivate, choice.lamports, spendable(holdings, SOL_MINT), PRO_RESERVE_LAMPORTS, proChain());
  const privateLabel = usePrivateLabel(phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : w.addToPool);
  // This ticket asks the opening in one transaction (`zap`), and shows only a Review asked so — it alone says what may stay in the wallet.
  const shown = reviewed && choice.key && reviewed.key === `${choice.key}:zap` ? reviewed : null;
  const summary = shown?.review.summary.action === 'open' ? shown.review.summary : null;

  // An opening that lands here starts the device's entry of the position: its result against holding is counted from it.
  useEffect(() => watchLedger(), []);
  // How far the pool's price stands from the market's — the bins' read while it stands (twenty seconds fresh),
  // else the engine's own of the list; and with nothing at the price, no deposit until the price meets the market's.
  const binsRead = bins.status === 'ready' ? bins.value : null;
  const gapNow = gapView(binsRead?.market.gapPct ?? pier.market?.gapPct ?? null, binsRead?.stepBps ?? stepBpsOfSpacing(pier.tickSpacing), (binsRead ? binsEmpty(binsRead.bins) : null) ?? pier.empty ?? false);
  // Nothing at the pool's price and no market's price to set it against — no deposit either, and one line says
  // what to do: try again in a moment (the market did not answer), or pick a pool with liquidity (nobody prices the coin).
  const firstRead = binsRead ? binsFirstDeposit(binsRead) : null;
  const unseen = firstRead?.verdict === 'unread' || firstRead?.verdict === 'unpriced' ? firstRead.verdict : null;
  const held = (gapNow?.held ?? false) || unseen !== null;
  // The exact figures of what is on the form, while the person reads it. From the private balance they are built once the
  // SOL is out on the wallet: the press builds them.
  useEffect(() => {
    if (held || soon || fromPrivate || !connection || !choice.key || phase !== 'idle' || notice || shown) return;
    const timer = setTimeout(() => void useProPier.getState().prepare(connection, { kind: 'open', zap: true }, useWallet.getState().holdings), AUTO_REVIEW_MS);
    return () => clearTimeout(timer);
  }, [held, soon, fromPrivate, connection, choice.key, phase, notice, shown]);

  if (outcome) return <ProOutcome row={row} other={proOther(pier).symbol} on={pier.address} part={<PrivateAddEnd pool={pier.address} />} />;

  const sol = spendable(holdings, SOL_MINT);
  const other = proOther(pier);
  const reward = proReward(pier);
  const problem =
    !typed || !choice.problem
      ? null
      : choice.problem === 'format'
        ? w.pFormat
        : choice.problem === 'min'
          ? w.pMin(`${digits(solShort(PRO_MIN_LAMPORTS), lang)} SOL`)
          : w.pBalance;
  // A grid the engine does not build asks for no Review, and the form says why: one side only, or too detailed for one position.
  const fault = shape ? proShapeFault(shape, style) : null;
  const unpainted = fault !== null;
  // What stays out is said only when it is worth saying: more than a fiftieth of what was typed.
  const stays = summary && choice.lamports !== null && BigInt(summary.staysLamports) * 50n > choice.lamports ? summary.staysLamports : null;
  const said = notice ? noticeKey(notice.text, 'pro') : null;
  // The width is one of the form's three: the pool's own add takes a style, so the range is shown, not set by hand.
  const half = STYLE_HALF[style];
  const read = bins.status === 'ready' ? bins.value : null;
  const stepBps = read?.stepBps ?? stepBpsOfSpacing(pier.tickSpacing);
  // One price for the whole card: the pool's own of the bins' read, else the list's.
  const priceNow = read?.price ?? pier.price;
  const counted = stretchView(priceNow, stepBps, half, read?.bins ?? null);
  // The Review's own edges once it stands: the very range the position opens on.
  const range = summary ? { ...counted, low: summary.lowerPrice, high: summary.upperPrice, downPct: (1 - summary.lowerPrice / priceNow) * 100, upPct: (summary.upperPrice / priceNow - 1) * 100 } : counted;
  const facts = factRows(rw, lang, {
    range,
    steps: 'steps',
    shape: PRO_GOAL_SHAPE[goal],
    goesIn: summary ? proAmounts(pier, summary.goesIn.xRaw, summary.goesIn.yRaw) : null,
    /* Through the Zap what goes in is anywhere from `leastIn` up — the Review's figure is told with «≈». */
    exact: !summary?.leastIn,
    swap: summary ? (BigInt(summary.swap.lamports) > 0n ? { from: `${proSolText(summary.swap.lamports)} SOL`, to: other.symbol, rate: null, unit: other.symbol } : 'none') : null,
    rent: summary ? { pay: proSolText(summary.depositLamports), back: proSolText(summary.depositLamports), all: true, exact: true } : null,
    fee: { inPct: null },
    day: null,
  });
  const marketPrice = read?.market.price ?? pier.market?.price ?? null;
  const marketSaid = gapNow?.far && marketPrice ? `${edgeTexts(marketPrice, marketPrice, marketPrice, stepBps).now} ${pier.y.symbol}` : null;
  const waiting = phase === 'reviewing' || PRO_LOCKED.has(phase);
  const poolLabel = phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : w.addToPool;
  const label = (privStep ? privateLabel : null) ?? poolLabel;
  // A break left SOL on the wallet: the press uses it first and takes out only what is missing.
  const privLeft = privEnd?.kind === 'wallet';
  // Without a wallet the button connects one: nothing of the private balance stands in its way.
  const privBlocked = fromPrivate && connection !== null && (!pocketReady || (privPlan?.kind === 'refuse' && !privLeft));
  // The grid reaches as far as the width: its two edges and the price between them, under it — to the places the pool's
  // step needs, the price as the pool's head says it.
  const edges = edgeTexts(counted.low, counted.high, priceNow, stepBps);
  const gridPrices = { low: digits(edges.low, lang), now: digits(`${edges.now} ${pier.y.symbol}`, lang), high: digits(edges.high, lang) };
  const exactEdges = summary ? edgeTexts(summary.lowerPrice, summary.upperPrice, priceNow, stepBps) : null;
  const pickGoal = (id: FormGoal) => {
    if (id === 'custom' && shape) return;
    edit(() => {
      if (id !== 'custom') return useProPier.getState().setGoal(id);
      // The grid starts from the goal in force, unless something was painted already in this visit.
      useProPier.getState().setShape(useShape.getState().begin(GOAL_PRESET[goal]));
    });
  };
  // A grid kept on the painter is the form's: the same grid again keeps the figures already built for it.
  const keepShape = (columns: Columns): boolean => {
    const now = useProPier.getState().shape;
    if (now && sameColumns(now, columns)) return true;
    edit(() => useProPier.getState().setShape(columns));
    const taken = useProPier.getState().shape;
    return taken !== null && sameColumns(taken, columns);
  };
  const press = () => {
    if (!connection) return onConnect();
    if (fromPrivate) return void usePrivateEarn.getState().addPro(connection, pier.address, { lamports: choice.lamports, walletSol: sol, reserve: PRO_RESERVE_LAMPORTS });
    if (shown) void useProPier.getState().confirm(connection, useWallet.getState().holdings);
    else void useProPier.getState().prepare(connection, { kind: 'open', zap: true }, holdings);
  };

  return (
    <>
      {bare ? null : <TicketHead coins={row.coins} name={row.name} sub={`${feeText(row.feePct, lang)} · ${w.pro}`} />}
      {here.length ? <ProCaredHere rows={here} pool={pier.address} unit={pier.y.symbol} /> : null}
      {/* While the wallet is open or the bytes travel, the form is what is being signed: it holds still. */}
      <fieldset className={e.form} disabled={PRO_LOCKED.has(phase) || privStep !== null}>
      <AmountField
        label={w.youPut}
        aside={fromPrivate ? (privateSol !== null ? pw.balance(digits(solShort(privateSol), lang)) : undefined) : sol !== null ? w.balance(digits(solShort(sol), lang)) : undefined}
        value={typed}
        onChange={(text) => edit(() => useProPier.getState().setTyped(text))}
        asset={{ symbol: 'SOL', icon: iconOf(SOL_MINT) }}
      />
      <div className={e.choice}>
        <Kick>{w.goal}</Kick>
        <Segment<FormGoal>
          label={w.goal}
          value={shape ? 'custom' : goal}
          onChange={pickGoal}
          items={FORM_GOALS.map((id) => ({ id, label: id === 'custom' ? sw.goal : w[GOAL_WORD[id]] }))}
          className={sh.goals}
        />
        <Names items={FORM_GOALS.map((id) => ({ id, label: id === 'custom' ? sw.name : rw[SHAPE_WORD[PRO_GOAL_SHAPE[id]]], on: shape ? id === 'custom' : id === goal }))} />
      </div>
      <div className={e.choice}>
        <div className={e.choiceHead}>
          <Kick>{w.width}</Kick>
          <span className={e.riskRow}>
            <Kick>{w.risk}</Kick>
            <RiskDots dots={widthRisk(style, row.staked)} label={w.riskOf(String(widthRisk(style, row.staked)))} />
          </span>
        </div>
        <Segment<PierStyle> label={w.width} value={style} onChange={(id) => edit(() => useProPier.getState().setStyle(id))} items={PIER_STYLES.map((id) => ({ id, label: w[WIDTH_WORD[id]] }))} />
        <Names items={PIER_STYLES.map((id) => ({ id, label: digits(`±${pctText(stretchView(priceNow, stepBps, STYLE_HALF[id], read?.bins ?? null).upPct)}%`, lang), on: id === style }))} />
      </div>
      {shape ? (
        <ShapePainter onShape={keepShape} locked={PRO_LOCKED.has(phase) || privStep !== null} {...gridPrices} />
      ) : (
        <>
          <RangeLine line={rangeLine(rw, lang, range, pier.y.symbol, 'steps', stepBps)} open={tune} onOpen={setTune} controls={editorId} />
          {tune || peek ? <RangeEditor id={editorId} bins={bins} range={range} price={priceNow} stepBps={stepBps} half={half} shape={PRO_GOAL_SHAPE[goal]} unit={pier.y.symbol} facts={facts} compact={!tune} /> : null}
        </>
      )}
      </fieldset>
      {careOffered ? (
        <div className={e.choice} data-earn-care="pro">
          <SwitchRow
            label={w.careTitle}
            on={wantCare}
            disabled={PRO_LOCKED.has(phase) || privStep !== null}
            onChange={(on) => useProPier.getState().setWantCare(on)}
          />
          {caring ? (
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
      {caring ? (
        <OneLine label={w.proCareHow} line={w.proCareLine}>
          <p>{w.proCareText1}</p>
          <p>{w.proCareText2}</p>
          <p>{w.proCareText3}</p>
        </OneLine>
      ) : null}
      {summary?.leastIn && summary.staysUpToLamports ? (
        // One transaction: it lands anywhere in its band — from its least to what the Review counted — and the rest stays in the wallet, in SOL or the other coin. Both before the signature.
        <div className={e.get} data-earn-least="">
          <span className={e.getCol}>
            <span className={e.cap}>{w.dGoesIn}</span>
            <span className={e.incomeFigure}>{digits(`${proSolText(summary.leastIn.lamports)}–${proSolText(summary.goesIn.lamports)} SOL`, lang)}</span>
          </span>
          <span className={e.getCol}>
            <span className={e.cap}>{w.zapStays}</span>
            <span className={e.incomeFigure}>{digits(w.upTo(`${proSolText(summary.staysUpToLamports)} SOL`), lang)}</span>
            <span className={e.cap}>{w.inCoins('SOL', other.symbol)}</span>
          </span>
        </div>
      ) : null}
      {reward ? (
        // The pool's own reward is income: said beside its fee, not behind «Details».
        <div className={e.get} data-earn-income="">
          <span className={e.getCol}>
            <span className={e.cap}>{w.incomeFee}</span>
            <span className={e.incomeFigure}>{feeText(row.feePct, lang)}</span>
          </span>
          <span className={e.getCol}>
            <span className={e.cap}>{w.incomeReward}</span>
            <span className={e.incomeFigure} data-tone="up">
              {w.rewardDay(digits(reward.perDay, lang), reward.symbol)}
            </span>
          </span>
        </div>
      ) : null}
      <GapNote gap={gapNow} market={marketSaid} />
      {/* No minimum of Ryntra's — what the network asks on top is the position's rent, said here before the signature. */}
      <OneLine label={w.poolDetails} line={lineOf([w.poolFee(feeText(row.feePct, lang)), summary ? w.band(digits(bandPct(summary.bandBps), lang)) : null, w.ryntraNone, summary ? w.rentBack(digits(proSolText(summary.depositLamports), lang)) : null])}>
        <Facts
          rows={[
            [w.dRange, exactEdges ? `${digits(exactEdges.low, lang)} – ${digits(exactEdges.high, lang)} ${pier.y.symbol}` : null],
            [w.dGoesIn, summary ? `≈ ${digits(proAmounts(pier, summary.goesIn.xRaw, summary.goesIn.yRaw), lang)}` : null],
            [w.dStays, summary?.staysUpToLamports ? digits(w.upTo(`${proSolText(summary.staysUpToLamports)} SOL`), lang) : stays ? `≈ ${digits(proSolText(stays), lang)} SOL` : null],
            [w.dSwap, summary ? `${digits(proSolText(summary.swap.lamports), lang)} SOL → ${other.symbol}, ${w.dSwapPool}` : null],
            [w.dDeposit, summary ? `${digits(proSolText(summary.depositLamports), lang)} SOL, ${w.dDepositBack}` : null],
            [w.dNetwork, summary ? `${digits(proSolText(summary.networkLamports), lang)} SOL` : null],
          ]}
        />
        {/* The position in one line: how many ranges it holds, and the rent that comes back when it is closed. */}
        {summary ? <p data-earn-shape="position">{digits(sw.positionOf(String(summary.ranges), proSolText(summary.depositLamports)), lang)}</p> : null}
        {shown ? <p>{w.approvals(String(shown.review.transactions.length))}</p> : null}
        {reward ? <p>{w.dReward(digits(reward.perDay, lang), reward.symbol)}</p> : null}
        <p>{summary?.staysUpToLamports ? w.zapBandText : w.bandText}</p>
        <p>{w.rangeText}</p>
        <p>{w.referralText}</p>
        <p>{w.keysText}</p>
      </OneLine>
      {problem ? <Note>{problem}</Note> : unpainted ? <Note>{fault === 'detail' ? digits(sw.detail(String(proShapeRanges(shape!, style))), lang) : sw.paintBoth}</Note> : null}
      {notice ? <Note tone={notice.tone}>{w[said ?? 'notSent']}</Note> : unseen ? <Note>{w[unseen === 'unread' ? 'marketUnread' : 'marketUnpriced']}</Note> : null}
      {/* What the coin's own mint holds a deposit back with — a stock's step is said by its facts over the ticket. */}
      {pier.hold && !(pier.hold.code === 'COIN_STEP_HOLD' && pier.stock) ? <Note>{pier.hold.code === 'COIN_HOOK' ? w.holdHook : pier.hold.code === 'COIN_PAUSED' ? w.holdPaused : w.holdStep}</Note> : null}
      {pier.stock ? <StockPositionLine mint={other.mint} issuer={pier.stock.issuer} /> : risk}
      {fromPrivate ? <PrivateAddPart pool={pier.address} plan={privPlan} name={() => null} /> : null}
      {soon ?? (
        <Action onClick={press} busy={waiting || privStep !== null} disabled={waiting || privBusy || held || privBlocked || (connection !== null && (Boolean(choice.problem) || unpainted || !pier.takesDeposits))}>
          {held ? w.waitsMarket : connection ? label : w.connect}
        </Action>
      )}
    </>
  );
}

/** Active cared DLMM Pro positions in this pool, each with a quiet one-click «Turn off» (`care_off`). */
function ProCaredHere({ rows, pool, unit }: { rows: readonly ProBoat[]; pool: string; unit: string }) {
  const w = useWords(EARN);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const phase = useProPier((st) => st.phase);
  const busy = phase === 'reviewing' || PRO_LOCKED.has(phase);
  return (
    <>
      {rows.map((boat) => (
        <div key={boat.nftMint} className={e.oneLine} data-earn-cared="pro">
          <span>
            <Chip tone="ok" dot>
              {w.caredHere}
            </Chip>{' '}
            {boat.inRange ? w.careEarning : w.outOfRange}
            {boat.care?.stopBelow ? ` · ${w.proCareStopPrice(`${digits(proPrice(boat.care.stopBelow), lang)} ${unit}`)}` : ''}
          </span>
          {connection ? (
            <Quiet size="s" disabled={busy} aria-busy={busy || undefined} onClick={() => void useProPier.getState().runCare(connection, { kind: 'care_off', nftMint: boat.nftMint, pool })}>
              {w.proCareOffAction}
            </Quiet>
          ) : null}
        </div>
      ))}
    </>
  );
}

/** What a Pro action did, by its kind: the word of the result and its one line. */
const DONE = {
  open: ['doneAdd', 'doneAddLine'],
  compound: ['doneCompound', 'doneCompoundLine'],
  collect: ['doneTake', 'doneTakeLine'],
  leave: ['doneLeave', 'doneLeaveLine'],
  close: ['doneClose', 'doneCloseLine'],
  care_on: ['doneCareOn', 'doneCareOnLine'],
  care_off: ['doneCareOff', 'doneCareOffLine'],
} as const;

/**
 * How a Pro action ended, in plain words: done, in part, not at all, or not known yet — never sent twice. `on` and
 * `part`: the pool or position a flow from the private balance runs for, and its line under the result — while that
 * flow runs, the card offers no next step of its own.
 */
export function ProOutcome({ row, other, on = null, part = null }: { row: Readonly<{ coins: readonly Coin[]; name: string; feePct: number | null }>; other: string; on?: string | null; part?: ReactNode }) {
  const w = useWords(EARN);
  const lang = useLang();
  const outcome = useProPier((st) => st.outcome);
  const phase = useProPier((st) => st.phase);
  const sent = useProPier((st) => st.sent);
  const wantCare = useProPier((st) => st.wantCare);
  const careStop = useProPier((st) => st.stop);
  const notice = useProPier((st) => st.notice);
  const connection = useWallet((st) => st.connection);
  const privStep = usePrivateEarn((st) => (on !== null && st.on === on ? st.step : null));
  useRefreshAfter(outcome?.kind === 'done' || outcome?.kind === 'partial', connection?.address ?? null);
  if (!outcome) return null;
  const action = sent?.review.action ?? 'open';
  const good = outcome.kind === 'done';
  const signature = outcome.kind === 'failed' ? outcome.signature : 'signatures' in outcome ? (outcome.signatures.at(-1) ?? null) : null;
  const word = good ? w[DONE[action][0]] : outcome.kind === 'partial' ? (action === 'open' ? w.partialSwap(other) : w.partial) : outcome.kind === 'failed' ? w.failed : w.unknown;
  const openedMint = good && action === 'open' && sent?.review.summary.action === 'open' ? sent.review.summary.nftMint : null;
  const activateCare = Boolean(openedMint && wantCare && on && connection && privStep === null);
  const waiting = phase === 'reviewing' || PRO_LOCKED.has(phase);
  const said = notice ? noticeKey(notice.text, 'pro') : null;
  return (
    <>
      <TicketHead coins={row.coins} name={row.name} sub={`${feeText(row.feePct, lang)} · ${w.pro}`} />
      <Result good={good} word={word} line={good ? w[DONE[action][1]] : null} link={signature ? explorerTxUrl(proNetwork(), signature) : null} linkLabel={w.explorer} extra={activateCare ? <p className={e.resultLine}>{w.proCareNext}</p> : null} />
      {part}
      {activateCare && notice ? <Note tone={notice.tone}>{w[said ?? 'notSent']}</Note> : null}
      {privStep !== null ? null : outcome.kind === 'unknown' && connection ? (
        <Action onClick={() => void useProPier.getState().recheck(connection.address)} busy={phase === 'sending'} disabled={phase === 'sending'}>
          {w.checking}
        </Action>
      ) : activateCare && openedMint && on && connection ? (
        <>
          <Action onClick={() => void useProPier.getState().runCare(connection, { kind: 'care_on', nftMint: openedMint, pool: on, stopPct: careStop })} busy={waiting} disabled={waiting}>
            {phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : w.proCareActivate}
          </Action>
          <Quiet full onClick={() => useProPier.getState().again()} disabled={waiting}>
            {w.ok}
          </Quiet>
        </>
      ) : (
        <Quiet full onClick={() => useProPier.getState().again()}>
          {good || outcome.kind === 'partial' ? w.ok : w.again}
        </Quiet>
      )}
    </>
  );
}
