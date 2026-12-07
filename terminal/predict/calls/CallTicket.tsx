'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { Facts as KitFacts, Note, OneLine, iconOf } from '@/terminal/earn/bits';
import { MIN_STAKE_RAW, STAKE_COIN, coinText, heldMove, moveBody, moveOf, payoutIf, rawOfTyped, restOf, stageOf as pariStage, ticketKey, typedOfRaw, type PariView } from '@/terminal/predict/pari/model';
import { Outcome, Refused, RiskLine, costLine, useCoin } from '@/terminal/predict/pari/parts';
import { LOCKED, usePariTicket } from '@/terminal/predict/pari/store';
import { BetTicket } from '@/terminal/predict/pari/tickets';
import { PARI } from '@/terminal/predict/pari/words';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, AmountField, Figure, Info, Kick, Panel, Segment, Title, deskStyles } from '@/terminal/ui';
import { agentSide, type CallView, type Side } from './model';
import { sideWord } from './parts';
import { CALLS } from './words';
import c from './calls.module.css';

type PW = (typeof PARI)['en'];

/** With a wallet, the exact bytes follow the form after this pause, once per choice. */
const AUTO_MS = 450;

/** What the page was opened with — a strip's pick or the agent's sentence; `id` moves with every new one. */
export type Fill = Readonly<{ id: number; side: Side | null; amount: string | null }>;

/** The ticket's state, as the amber action says it. */
function phaseWord(w: PW, phase: string, idle: string): string {
  return phase === 'building' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : idle;
}

/**
 * A stake on a call while stakes are taken — the bets' own ticket and signature (`../pari/store.ts`, `flow.ts`): the
 * side, with the agent's marked, the stake, what it pays if that side wins, the risk in one line with its «i», and one
 * amber action over the exact bytes. A sentence or a strip's pick fills the side and the stake; nothing here signs
 * without the person's press. Once signed, the chain's word is read by the signature — no second ticket is offered.
 */
export function CallStake({ call, view, owner, fill, headAction, onDone }: { call: CallView; view: PariView | null; owner: string | null; fill: Fill; headAction?: ReactNode; onDone: () => void }) {
  const w = useWords(PARI);
  const cw = useWords(CALLS);
  const lang = useLang();
  const coin = useCoin();
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  const collateral = view?.collateral ?? STAKE_COIN;
  const agent = agentSide(call);

  // A stake still in the wallet or on its way when the page comes back is shown as it was signed.
  const held = (() => {
    const { key, phase, outcome } = usePariTicket.getState();
    return (LOCKED.has(phase) || outcome) && heldMove(key, call.vault, owner) === 'commit' ? restOf(key!) : null;
  })();
  const [side, setSide] = useState<Side>(() => (held?.[0] === 'yes' || held?.[0] === 'no' ? held[0] : (fill.side ?? agent)));
  const [typed, setTyped] = useState(() => (held?.[1] && /^\d+$/.test(held[1]) ? typedOfRaw(held[1], collateral.decimals) : (fill.amount ?? '')));
  // A new sentence said while the page is open fills the ticket again — unless a stake is being signed.
  useEffect(() => {
    if (fill.id === 0 || LOCKED.has(usePariTicket.getState().phase)) return;
    if (fill.side) setSide(fill.side);
    if (fill.amount) setTyped(fill.amount);
  }, [fill.id, fill.side, fill.amount]);

  const raw = rawOfTyped(typed, collateral.decimals, lang);
  const below = raw !== null && raw < MIN_STAKE_RAW;
  const body = useMemo(() => (owner && raw !== null && !below ? moveBody('commit', owner, call.vault, { side, amountRaw: raw }) : null), [owner, raw, below, call.vault, side]);
  const key = body && owner ? ticketKey('commit', call.vault, `${side}:${String(raw)}`, owner) : null;

  const phase = usePariTicket((st) => st.phase);
  const built = usePariTicket((st) => st.built);
  const refusal = usePariTicket((st) => st.refusal);
  const reason = usePariTicket((st) => st.reason);
  const outcome = usePariTicket((st) => st.outcome);
  const stateKey = usePariTicket((st) => st.key);
  const ours = stateKey === key;
  const otherHeld = !ours && LOCKED.has(phase);
  useEffect(() => {
    if ((ours && outcome) || otherHeld) return;
    const timer = setTimeout(() => void usePariTicket.getState().prepare(body, key), AUTO_MS);
    return () => clearTimeout(timer);
    // `body` is keyed by `key`: one build per choice, and one more once another ticket lets go.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, otherHeld]);
  // Another call, another wallet: what was built for the last one is not this one's.
  useEffect(() => () => usePariTicket.getState().again(), [call.vault, owner]);

  const shown = built && ours ? built.ticket : null;
  const myPhase = ours ? phase : 'idle';
  const myRefusal = ours ? refusal : null;
  const myOutcome = ours ? outcome : null;
  const balance = spendable(holdings, collateral.mint);
  const payout = view && raw !== null && raw > 0n ? payoutIf(view, side, raw) : null;
  const short = balance !== null && raw !== null && raw > balance;
  const busy = myPhase === 'building' || LOCKED.has(myPhase);
  const stale = myRefusal !== null && !shown;

  if (myOutcome) {
    return (
      <Panel tone="hi" gap={14} label={cw.stakeTitle}>
        <div className={deskStyles.paneHeadInline}>
          <Title as="h2">{cw.stakeTitle}</Title>
          {headAction}
        </div>
        <Outcome
          outcome={myOutcome}
          following={myPhase === 'following'}
          onCheck={() => void usePariTicket.getState().recheck()}
          onDone={() => {
            usePariTicket.getState().again();
            setTyped('');
            onDone();
          }}
        />
      </Panel>
    );
  }

  const press = () => {
    if (!connection) return connectWallet();
    if (shown) return void usePariTicket.getState().confirm(connection);
    if (body) void usePariTicket.getState().prepare(body, key);
  };
  const tag = (s: Side) => (s === agent ? `${sideWord(cw, s)} · ${cw.withAgent}` : sideWord(cw, s));

  return (
    <Panel tone="hi" gap={14} label={cw.stakeTitle}>
      <div className={deskStyles.paneHeadInline}>
        <Title as="h2">{cw.stakeTitle}</Title>
        {headAction}
      </div>
      <fieldset className={c.form} disabled={LOCKED.has(myPhase) || otherHeld}>
        <Segment<Side>
          label={w.side}
          value={side}
          onChange={setSide}
          items={[
            { id: 'yes', label: tag('yes'), tone: 'buy' },
            { id: 'no', label: tag('no'), tone: 'sell' },
          ]}
        />
        <AmountField
          label={w.amount}
          aside={balance !== null ? w.balance(digits(coinText(balance, collateral.decimals) || '0', lang)) : undefined}
          value={typed}
          onChange={setTyped}
          asset={{ symbol: collateral.symbol, icon: iconOf(collateral.mint) }}
        />
      </fieldset>
      <div className={c.payout}>
        <span className={c.fieldHead}>
          <Kick>{w.ifWin(sideWord(cw, side))}</Kick>
          <Info label={w.estimateInfo}>
            <p>{w.estimateText}</p>
          </Info>
        </span>
        <Figure value={payout === null ? cw.none : `≈ ${digits(coinText(payout, collateral.decimals), lang)}`} unit={payout === null ? undefined : collateral.symbol} size="m" />
      </div>
      {shown ? (
        <OneLine label={w.details} line={costLine(w, shown, lang)}>
          <KitFacts rows={[[w.bank, shown.changes.bank === null ? null : coin(shown.changes.bank, collateral)]]} />
          <p>{w.risk1}</p>
        </OneLine>
      ) : null}
      <RiskLine />
      {below ? <Note>{w.minimum(coin(MIN_STAKE_RAW, collateral))}</Note> : short && !myRefusal ? <Note>{w.rBalance}</Note> : null}
      {myRefusal ? <Refused refusal={myRefusal} reason={ours ? reason : ''} /> : null}
      <Action onClick={press} busy={busy} disabled={busy || otherHeld || (connection !== null && !body)}>
        {connection ? (stale && body ? w.newTicket : phaseWord(w, myPhase, cw.stakeFor(sideWord(cw, side)))) : w.connect}
      </Action>
    </Panel>
  );
}

/** The call while its opening is not on chain yet: where it stands, and — without a wallet — the way in. */
export function OpeningPanel({ owner, headAction }: { owner: string | null; headAction?: ReactNode }) {
  const cw = useWords(CALLS);
  const w = useWords(PARI);
  return (
    <Panel tone="hi" gap={14} label={cw.openingTitle}>
      <div className={deskStyles.paneHeadInline}>
        <Title as="h2">{cw.openingTitle}</Title>
        {headAction}
      </div>
      <p className={c.stakeLine}>{cw.openingLine}</p>
      {owner ? null : <Action onClick={connectWallet}>{w.connect}</Action>}
    </Panel>
  );
}

/**
 * The side column of a call's page — the one panel it acts in: a stake while stakes are taken (filled by the agent's
 * sentence or the strip's pick), and past that the bets' own panels on the same pari — the market's ticket while it
 * trades, «Collect» after the result, «Get back» when it was cancelled. The wallet's money out first, always.
 */
export function CallSide({ call, view, owner, fill, headAction, onDone }: { call: CallView; view: PariView | null; owner: string | null; fill: Fill; headAction?: ReactNode; onDone: () => void }) {
  const cw = useWords(CALLS);
  const holding = usePariTicket((st) => (st.outcome || LOCKED.has(st.phase) ? st.key : null));
  if (call.state === 'opening') return <OpeningPanel owner={owner} headAction={headAction} />;
  if (!view) {
    return (
      <Panel tone="hi" gap={14} label={cw.stakeTitle}>
        <div className={deskStyles.paneHeadInline}>
          <Title as="h2">{cw.stakeTitle}</Title>
          {headAction}
        </div>
        <span className={c.sideBone} aria-busy="true" role="status" />
      </Panel>
    );
  }
  const held = heldMove(holding, view.vault, owner);
  const move = held ?? (owner ? moveOf(view) : null);
  if (pariStage(view) === 'collect' && (move === 'commit' || !owner)) return <CallStake key={view.vault} call={call} view={view} owner={owner} fill={fill} headAction={headAction} onDone={onDone} />;
  return <BetTicket view={view} owner={owner} headAction={headAction} onDone={onDone} />;
}
