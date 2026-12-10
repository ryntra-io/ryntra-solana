'use client';

import { useEffect, useMemo } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { PIER_GOALS, PIER_RESERVE_LAMPORTS, PIER_STYLES, STYLE_HALF, solShort, type PierGoal, type PierStyle } from '@/city/lib/earn/pier';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { textFromRaw } from '@/lib/earn/model';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { Facts, Note, OneLine, Result, RiskDots, iconOf, iconsAfter } from '@/terminal/earn/bits';
import { lineOf } from '@/terminal/earn/PoolTicket';
import { pctText } from '@/terminal/earn/range/model';
import { Names } from '@/terminal/earn/range/RangeEditor';
import { widthRisk } from '@/terminal/earn/rows';
import { useRefreshAfter } from '@/terminal/earn/useReads';
import { EARN } from '@/terminal/earn/words';
import { unbroken } from '@/terminal/pool/pool-view';
import { Action, AmountField, Kick, Quiet, QuietLink, Segment } from '@/terminal/ui';
import { WRAPPED_SOL, choiceOf, figuresOf, follows, type Side } from './model';
import { TWO_LOCKED, useTwoCoin, type TwoRead } from './store';
import { noticeWord } from './notice';
import { TWO_COIN } from './words';
import e from '@/terminal/earn/earn.module.css';
import p from '../pool.module.css';

/** With a wallet the pool admits, the exact figures follow the form after this pause, once per choice. */
const AUTO_REVIEW_MS = 450;

const GOAL_WORD = { even: 'goalEven', near: 'goalNear', edges: 'goalEdges' } as const;
const WIDTH_WORD = { calm: 'widthCalm', balanced: 'widthBalanced', dense: 'widthDense' } as const;

/** The pool the form is for: its venue as the page names it, its address, and DLMM's price step. */
export type TwoCoinPlace = Readonly<{ venue: 'dlmm' | 'damm'; address: string; stepBps: number | null }>;

/**
 * A position in any Meteora pool, DLMM or DAMM v2, put in with the pool's own two coins — a pool without SOL
 * included: the two amounts (on DAMM v2 the second follows the first at the pool's price; on DLMM each is the person's
 * own, and one coin alone stands on its side of the price), DLMM's goal and width, before the signature what goes in of
 * each coin, the position's deposit and what comes back, the pool's space that does not, the network. One amber action
 * signs exactly the engine's Review, in one approval. Nothing is swapped: a coin the wallet lacks is got on the pool's
 * Swap tab first.
 */
export function TwoCoinTicket({ place, onConnect }: { place: TwoCoinPlace; onConnect: () => void }) {
  const owner = useWallet((st) => st.connection?.address ?? null);
  const read = useTwoCoin((st) => st.read);
  useEffect(() => {
    void useTwoCoin.getState().load(place.venue, place.address, owner);
  }, [place.venue, place.address, owner]);
  const mine = read.status !== 'idle' && read.pool === place.address && read.owner === owner;
  if (!mine || read.status === 'loading') return <div className={p.sideWait} aria-busy="true" />;
  if (read.status !== 'ready') return <NoRead read={read} venue={place.venue} owner={owner} />;
  return <Form read={read.value} stepBps={place.stepBps} onConnect={onConnect} />;
}

function NoRead({ read, venue, owner }: { read: TwoRead; venue: TwoCoinPlace['venue']; owner: string | null }) {
  const t = useWords(TWO_COIN);
  const pool = read.status === 'idle' ? null : read.pool;
  return (
    <div className={p.soon} role="status">
      <span className={p.soonWords}>
        <b>{t.noRead}</b>
      </span>
      {pool ? (
        <Quiet size="s" onClick={() => void useTwoCoin.getState().reload(venue, pool, owner)}>
          {t.again}
        </Quiet>
      ) : null}
    </div>
  );
}

function Form({ read, stepBps, onConnect }: { read: NonNullable<Extract<TwoRead, { status: 'ready' }>['value']>; stepBps: number | null; onConnect: () => void }) {
  const w = useWords(EARN);
  const t = useWords(TWO_COIN);
  const lang = useLang();
  const goal = useTwoCoin((st) => st.goal);
  const style = useTwoCoin((st) => st.style);
  const typed = useTwoCoin((st) => st.typed);
  const phase = useTwoCoin((st) => st.phase);
  const reviewed = useTwoCoin((st) => st.reviewed);
  const reserveFor = useTwoCoin((st) => st.reserve);
  const notice = useTwoCoin((st) => st.notice);
  const outcome = useTwoCoin((st) => st.outcome);
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const owner = connection?.address ?? null;
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  const reserve = reserveFor?.pool === read.pool ? reserveFor.value : PIER_RESERVE_LAMPORTS;
  const choice = useMemo(() => choiceOf(read, owner, typed, holdings, goal, style, reserve), [read, owner, typed, holdings, goal, style, reserve]);
  const shown = reviewed && choice.key && reviewed.key === choice.key ? reviewed : null;
  const figures = shown ? figuresOf(shown.review, read) : null;
  const open = read.add === 'on';
  const curve = follows(read);

  // The exact figures of what is on the form, while the person reads it.
  useEffect(() => {
    if (!connection || !open || !choice.key || phase !== 'idle' || notice || shown) return;
    const timer = setTimeout(() => void useTwoCoin.getState().prepare(connection, useWallet.getState().holdings), AUTO_REVIEW_MS);
    return () => clearTimeout(timer);
  }, [connection, open, choice.key, phase, notice, shown]);

  if (outcome) return <TwoOutcome />;

  const balance = (mint: string, decimals: number) => {
    const units = spendable(holdings, mint === WRAPPED_SOL ? WRAPPED_SOL : mint);
    return units !== null ? w.balance(digits(textFromRaw(units, decimals, Math.min(decimals, 4)) || '0', lang)) : undefined;
  };
  // DLMM's width as a reach either side of the price, from the pool's own step.
  const reach = (id: PierStyle) => (stepBps ? ((1 + stepBps / 10_000) ** STYLE_HALF[id] - 1) * 100 : null);
  const rangeWord = curve ? t.curve : reach(style) !== null ? digits(`±${pctText(reach(style)!)}%`, lang) : null;
  const short = choice.problem === 'x' ? read.x : choice.problem === 'y' ? read.y : null;
  const problem = !choice.problem || (!typed.x.trim() && !typed.y.trim()) ? null : choice.problem === 'format' ? w.pFormat : short ? t.short(short.symbol) : t.shortSol;
  const said = notice ? noticeWord(notice.code) : null;
  const waiting = phase === 'reviewing' || TWO_LOCKED.has(phase);
  const label = phase === 'reviewing' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : w.addToPool;
  const set = (lead: Side) => (text: string) => useTwoCoin.getState().setTyped(lead, text);
  const press = () => {
    if (!connection) return onConnect();
    if (shown) void useTwoCoin.getState().confirm(connection, useWallet.getState().holdings);
    else void useTwoCoin.getState().prepare(connection, holdings);
  };
  const sol = (lamports: bigint) => digits(solShort(lamports), lang);

  return (
    <>
      {/* While the wallet is open or the bytes travel, the form is what is being signed: it holds still. */}
      <fieldset className={e.form} disabled={TWO_LOCKED.has(phase)} data-two-coin={read.venue}>
        <AmountField label={t.first} aside={balance(read.x.mint, read.x.decimals)} value={typed.x} onChange={set('x')} asset={{ symbol: read.x.symbol, icon: iconOf(read.x.mint), also: iconsAfter(read.x.mint) }} />
        <AmountField label={t.second} aside={balance(read.y.mint, read.y.decimals)} value={typed.y} onChange={set('y')} asset={{ symbol: read.y.symbol, icon: iconOf(read.y.mint), also: iconsAfter(read.y.mint) }} />
        {curve ? null : (
          <>
            <div className={e.choice}>
              <Kick>{w.goal}</Kick>
              <Segment<PierGoal> label={w.goal} value={goal} onChange={(id) => useTwoCoin.getState().setGoal(id)} items={PIER_GOALS.map((id) => ({ id, label: w[GOAL_WORD[id]] }))} />
            </div>
            <div className={e.choice}>
              <div className={e.choiceHead}>
                <Kick>{w.width}</Kick>
                <span className={e.riskRow}>
                  <Kick>{w.risk}</Kick>
                  <RiskDots dots={widthRisk(style, false)} label={w.riskOf(String(widthRisk(style, false)))} />
                </span>
              </div>
              <Segment<PierStyle> label={w.width} value={style} onChange={(id) => useTwoCoin.getState().setStyle(id)} items={PIER_STYLES.map((id) => ({ id, label: w[WIDTH_WORD[id]] }))} />
              {stepBps ? <Names items={PIER_STYLES.map((id) => ({ id, label: digits(`±${pctText(reach(id)!)}%`, lang), on: id === style }))} /> : null}
            </div>
          </>
        )}
      </fieldset>
      {/* Each part of the line holds together: it breaks only between them. */}
      <OneLine label={w.poolDetails} line={lineOf([rangeWord, t.noSwap, w.ryntraNone].map((part) => (part ? unbroken(part) : null)))}>
        <Facts
          rows={[
            [w.dGoesIn, figures && figures.goesIn.length ? digits(figures.goesIn.join(' + '), lang) : null],
            [w.dDeposit, figures && figures.depositBack > 0n ? `${sol(figures.depositBack)} SOL · ${w.dDepositBack}` : null],
            [t.kept, figures && figures.kept > 0n ? `${sol(figures.kept)} SOL · ${t.keptBack}` : null],
            [w.dNetwork, figures ? `${sol(figures.network)} SOL` : null],
          ]}
        />
        {figures ? <p>{w.approvals(String(figures.transactions))}</p> : null}
        <p>{curve ? t.follows : t.oneSide}</p>
        <p>{t.twoCoins}</p>
        {curve ? null : <p>{w.rangeText}</p>}
        <p>{t.exitWhy}</p>
        <p>{w.keysText}</p>
      </OneLine>
      {read.far ? (
        <OneLine line={t.far} label={t.far}>
          <p>{t.farWhy}</p>
        </OneLine>
      ) : null}
      {!open ? <Note tone="plain">{read.stopped ? w.fPaused : t.closed}</Note> : problem ? <Note>{problem}</Note> : figures?.partial ? <Note tone="plain">{t.partial}</Note> : null}
      {said ? <Note tone={notice!.tone}>{said.book === 'two' ? t[said.key] : w[said.key]}</Note> : null}
      <Action onClick={press} busy={waiting} disabled={waiting || (connection !== null && (!open || Boolean(choice.problem)))}>
        {connection ? label : w.connect}
      </Action>
      {short ? (
        <QuietLink href={`/pool/${read.pool}?tab=swap`} size="s">
          {t.get(short.symbol)}
        </QuietLink>
      ) : null}
    </>
  );
}

/** How the add ended, in plain words: done, in part, not at all, or not known yet — never sent twice. */
function TwoOutcome() {
  const w = useWords(EARN);
  const t = useWords(TWO_COIN);
  const outcome = useTwoCoin((st) => st.outcome);
  const phase = useTwoCoin((st) => st.phase);
  const connection = useWallet((st) => st.connection);
  useRefreshAfter(outcome?.kind === 'done' || outcome?.kind === 'partial', connection?.address ?? null);
  if (!outcome) return null;
  const good = outcome.kind === 'done';
  const signature = outcome.kind === 'failed' ? outcome.signature : 'signatures' in outcome ? (outcome.signatures.at(-1) ?? null) : null;
  const word = good ? w.doneAdd : outcome.kind === 'partial' ? w.partial : outcome.kind === 'failed' ? w.failed : w.unknown;
  return (
    <>
      <Result good={good} word={word} line={good ? `${w.doneAddLine} ${t.exitWhy}` : null} link={signature ? explorerTxUrl('mainnet', signature) : null} linkLabel={w.explorer} />
      {outcome.kind === 'unknown' ? (
        <Action onClick={() => void useTwoCoin.getState().recheck()} busy={phase === 'sending'} disabled={phase === 'sending'}>
          {w.checking}
        </Action>
      ) : (
        <Quiet full onClick={() => useTwoCoin.getState().again()}>
          {good || outcome.kind === 'partial' ? w.ok : w.again}
        </Quiet>
      )}
    </>
  );
}
