'use client';

import { useEffect, useMemo, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import type { ShelfSide } from '@/lib/predictions/shelf/types';
import { Facts, Note } from '@/terminal/earn/bits';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, Panel, Picks, Segment, Title } from '@/terminal/ui';
import { actionRefusalLine, coinMoney, intentKey, moveText, rentOf, solText, type ActionIntent } from './actions';
import { refusalLine, type Refusal } from './model';
import { Outcome } from './Outcome';
import { LOCKED, useCreatorTicket } from './store';
import { PREDICT } from './words';
import v from './predict.module.css';

/**
 * The creator's word on a market past its end: «Yes» or «No», named once. The side is picked, that it cannot be
 * changed is acknowledged, and the one amber action opens the wallet over the exact bytes the server built for that
 * side. Only the wallet that created the market can sign them; the program refuses any other.
 */
export function NameResult({ market, owner, onDone }: { market: string; owner: string; onDone: () => void }) {
  const w = useWords(PREDICT);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const [side, setSide] = useState<ShelfSide | null>(null);
  const [sure, setSure] = useState(false);
  const phase = useCreatorTicket((st) => st.phase);
  const built = useCreatorTicket((st) => st.built);
  const refusal = useCreatorTicket((st) => st.refusal);
  const reason = useCreatorTicket((st) => st.reason);
  const outcome = useCreatorTicket((st) => st.outcome);
  const stateKey = useCreatorTicket((st) => st.key);
  useEffect(() => () => useCreatorTicket.getState().again(), [market]);
  const intent = useMemo<ActionIntent | null>(() => (side ? { action: 'resolve', owner, market, side } : null), [side, owner, market]);
  const key = intent ? intentKey(intent) : null;
  const shown = built && stateKey === key ? built.ticket : null;
  useEffect(() => {
    if (LOCKED.has(useCreatorTicket.getState().phase) || useCreatorTicket.getState().outcome) return;
    void useCreatorTicket.getState().prepare(intent, key);
  }, [intent, key]);

  const busy = phase === 'building' || LOCKED.has(phase);
  const sideWord = side === 'yes' ? w.yes : side === 'no' ? w.no : null;
  // The program's figures in the line read in the person's own form of numbers.
  const refused = refusal ? digits(actionRefusalLine(w, refusal, reason, (r: Refusal) => refusalLine(w, r, '', null)), lang) : null;
  const label = phase === 'building' ? w.preparing : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : sideWord ? w.nameResultSide(sideWord) : w.nameResult;
  return (
    <Panel tone="hi" gap={14} label={w.nameResult}>
      <Title as="h2">{w.nameResult}</Title>
      {outcome ? (
        <Outcome
          outcome={outcome}
          done={w.doneResolve}
          following={phase === 'following'}
          onCheck={() => void useCreatorTicket.getState().recheck()}
          onDone={() => {
            useCreatorTicket.getState().again();
            onDone();
          }}
        />
      ) : (
        <>
          <fieldset className={v.form} disabled={LOCKED.has(phase)}>
            <Segment<ShelfSide>
              label={w.resultPick}
              value={side}
              onChange={(next) => {
                // «It cannot be changed» was said of the side picked: another side asks for it again.
                if (next !== side) setSure(false);
                setSide(next);
              }}
              items={[
                { id: 'yes', label: w.yes, tone: 'buy' },
                { id: 'no', label: w.no, tone: 'sell' },
              ]}
            />
            <Picks label={w.resultForever} options={[{ id: 'sure', label: w.resultForever }]} chosen={sure ? ['sure'] : []} onToggle={() => setSure((was) => !was)} />
          </fieldset>
          <Note tone="plain">{w.resultLine}</Note>
          {shown ? <Facts rows={[[w.fNetwork, digits(solText(shown.networkFeeLamports, 5), lang)]]} /> : null}
          {refused ? <Note tone="error">{refused}</Note> : null}
          <Action onClick={() => (connection ? (shown ? void useCreatorTicket.getState().confirm(connection) : void useCreatorTicket.getState().prepare(intent, key)) : connectWallet())} busy={busy} disabled={busy || !side || !sure || !shown}>
            {label}
          </Action>
        </>
      )}
    </Panel>
  );
}

/**
 * What a market with its result owes the wallet — a winning side's payout, an LP position's tokens — collected with
 * one signature: the exact bytes are built when the panel opens, what they bring is read before the wallet.
 */
export function Collect({ market, owner, onDone }: { market: string; owner: string; onDone: () => void }) {
  const w = useWords(PREDICT);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const phase = useCreatorTicket((st) => st.phase);
  const built = useCreatorTicket((st) => st.built);
  const refusal = useCreatorTicket((st) => st.refusal);
  const reason = useCreatorTicket((st) => st.reason);
  const outcome = useCreatorTicket((st) => st.outcome);
  const stateKey = useCreatorTicket((st) => st.key);
  useEffect(() => () => useCreatorTicket.getState().again(), [market]);
  const intent = useMemo<ActionIntent>(() => ({ action: 'collect', owner, market }), [owner, market]);
  const key = intentKey(intent);
  const shown = built && stateKey === key ? built.ticket : null;
  useEffect(() => {
    if (LOCKED.has(useCreatorTicket.getState().phase) || useCreatorTicket.getState().outcome) return;
    void useCreatorTicket.getState().prepare(intent, key);
  }, [intent, key]);

  const busy = phase === 'building' || LOCKED.has(phase);
  const say = (text: string | null) => (text === null ? null : digits(text, lang));
  const paid = shown && BigInt(shown.moves.collateral) > 0n ? coinMoney(shown.moves.collateral, shown.pay) : null;
  const rent = shown ? rentOf(shown) : null;
  // The program's figures in the line read in the person's own form of numbers.
  const refused = refusal ? digits(actionRefusalLine(w, refusal, reason, (r: Refusal) => refusalLine(w, r, '', null)), lang) : null;
  const label = phase === 'building' ? w.preparing : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : paid ? w.collectUsd(say(paid)!) : w.collect;
  return (
    <Panel tone="hi" gap={14} label={w.collect}>
      <Title as="h2">{w.collect}</Title>
      {outcome ? (
        <Outcome
          outcome={outcome}
          done={w.collected}
          following={phase === 'following'}
          onCheck={() => void useCreatorTicket.getState().recheck()}
          onDone={() => {
            useCreatorTicket.getState().again();
            onDone();
          }}
        />
      ) : (
        <>
          {shown ? (
            <Facts
              rows={[
                [w.fToWallet, say(moveText(shown.moves.collateral, shown.pay.decimals, shown.pay.symbol))],
                [w.fRentBack, rent?.back ? say(rent.text) : null],
                [w.fNetwork, say(solText(shown.networkFeeLamports, 5))],
              ]}
            />
          ) : null}
          {refused ? <Note tone="error">{refused}</Note> : null}
          <Action onClick={() => (connection ? (shown ? void useCreatorTicket.getState().confirm(connection) : void useCreatorTicket.getState().prepare(intent, key)) : connectWallet())} busy={busy} disabled={busy}>
            {label}
          </Action>
        </>
      )}
    </Panel>
  );
}
