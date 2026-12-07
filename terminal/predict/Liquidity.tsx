'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { textFromRaw } from '@/lib/earn/model';
import type { PmAmmActionTicket, PoolView } from '@/lib/predictions/shelf/types';
import { Facts, Note, OneLine, iconOf } from '@/terminal/earn/bits';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, AmountField, Kick, Quiet, Segment, Shares } from '@/terminal/ui';
import { DEFAULT_TOLERANCE, SMALLEST_DEPOSIT_RAW, TOLERANCES, WITHDRAW_SHARES, actionRefusalLine, coinMoney, coinText, factNumber, intentKey, moveText, pendingText, percentOfBps, quickLabel, rentOf, solText, type ActionIntent } from './actions';
import { rawOfTyped, refusalLine, type Refusal } from './model';
import { Outcome } from './Outcome';
import { LOCKED, usePoolTicket } from './store';
import { PREDICT } from './words';
import v from './predict.module.css';

type W = (typeof PREDICT)['en'];
type Pay = Readonly<{ mint: string; symbol: string; decimals: number }>;

/** With a wallet, the exact bytes follow the form after this pause, once per choice. */
const AUTO_MS = 450;
const QUICK = ['10', '50', '100', '500'] as const;

export type LiquidityMode = 'add' | 'withdraw' | 'residuals' | 'redeem';
const DONE = { add: 'doneAdd', withdraw: 'doneWithdraw', residuals: 'collected', redeem: 'doneRedeem' } as const;

/** What a full withdrawal gives now: the pairs as the pool's coin, and what is left of one side as its tokens. */
function withdrawable(pool: PoolView, w: W): string | null {
  const position = pool.position;
  if (!position) return null;
  const yes = BigInt(position.yes);
  const no = BigInt(position.no);
  const rest = yes > no ? `${coinText(yes - no, pool.pay.decimals, 2)} ${w.yes}` : no > yes ? `${coinText(no - yes, pool.pay.decimals, 2)} ${w.no}` : '';
  return [coinMoney(position.pairs, pool.pay), rest].filter(Boolean).join(' + ') || null;
}

/** The figures of a ticket, as the person reads them before the wallet: what leaves, what arrives, and what it costs. */
function TicketFacts({ ticket, mode, w }: { ticket: PmAmmActionTicket; mode: LiquidityMode; w: W }) {
  const lang = useLang();
  const say = (text: string | null) => (text === null ? null : digits(text, lang));
  const coin = say(moveText(ticket.moves.collateral, ticket.pay.decimals, ticket.pay.symbol));
  const rent = rentOf(ticket);
  const part = factNumber(ticket, 'partBps');
  return (
    <Facts
      rows={[
        [BigInt(ticket.moves.collateral) < 0n ? w.fFromWallet : w.fToWallet, coin],
        [w.fYesTokens, say(moveText(ticket.moves.yes, ticket.pay.decimals, null))],
        [w.fNoTokens, say(moveText(ticket.moves.no, ticket.pay.decimals, null))],
        [w.lShareOf, mode === 'add' && part !== null ? say(percentOfBps(part)) : null],
        [rent?.back ? w.fRentBack : w.fAccounts, rent ? say(rent.text) : null],
        [w.fNetwork, say(solText(ticket.networkFeeLamports, 5))],
        [w.fLpFee, mode === 'add' ? say(percentOfBps(ticket.program.lpFeeBps)) : null],
      ]}
    />
  );
}

/**
 * A wallet's liquidity on one market: what it holds there — its share of the pool, what that is worth now, what a
 * withdrawal gives, the residuals waiting — and the four things it does with it. «Add» takes an amount, with how far
 * the pool's chance may move while the deposit lands; «Withdraw» takes a part of the position; the residuals are
 * collected and a pair redeemed, each with one tap. Each is the shelf's own ticket: the server builds, checks and
 * simulates the exact bytes while the person reads the form, the figures stand before the one amber action, the wallet
 * signs exactly those bytes. No limit of Ryntra's on an amount.
 */
export function Liquidity({ market, pay, pool, canAdd, head, onDone }: { market: string; pay: Pay; pool: PoolView | null; canAdd: boolean; head?: ReactNode; onDone: () => void }) {
  const w = useWords(PREDICT);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const owner = connection?.address ?? null;
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  const held = spendable(holdings, pay.mint);
  const position = pool?.position ?? null;
  const can = pool?.can ?? null;
  const [mode, setMode] = useState<LiquidityMode>(canAdd ? 'add' : 'withdraw');
  const [typed, setTyped] = useState('');
  const [share, setShare] = useState<(typeof WITHDRAW_SHARES)[number] | null>(null);
  const [tolerance, setTolerance] = useState<number>(DEFAULT_TOLERANCE);
  const phase = usePoolTicket((st) => st.phase);
  const built = usePoolTicket((st) => st.built);
  const refusal = usePoolTicket((st) => st.refusal);
  const reason = usePoolTicket((st) => st.reason);
  const outcome = usePoolTicket((st) => st.outcome);
  const stateKey = usePoolTicket((st) => st.key);
  // Another market, another ticket.
  useEffect(() => () => usePoolTicket.getState().again(), [market]);
  // A market past its end takes no deposit: what is left is the way out.
  useEffect(() => {
    if (!canAdd) setMode((was) => (was === 'add' ? 'withdraw' : was));
  }, [canAdd]);

  const raw = rawOfTyped(typed, pay.decimals);
  const small = raw !== null && raw < SMALLEST_DEPOSIT_RAW;
  const intent = useMemo<ActionIntent | null>(() => {
    if (!owner) return null;
    if (mode === 'add') return canAdd && raw !== null && !small ? { action: 'add', owner, market, amountRaw: raw.toString(), slippageBps: tolerance } : null;
    if (mode === 'withdraw') return share !== null && can?.withdraw ? { action: 'withdraw', owner, market, shareBps: share * 100 } : null;
    if (mode === 'residuals') return can?.residuals ? { action: 'residuals', owner, market } : null;
    return can?.redeem ? { action: 'redeem', owner, market } : null;
  }, [owner, mode, canAdd, raw, small, tolerance, share, can?.withdraw, can?.residuals, can?.redeem, market]);
  const key = intent ? intentKey(intent) : null;
  const shown = built && stateKey === key ? built.ticket : null;

  // The exact bytes of what is on the form, while the person reads it.
  useEffect(() => {
    if (LOCKED.has(usePoolTicket.getState().phase) || usePoolTicket.getState().outcome) return;
    const timer = setTimeout(() => void usePoolTicket.getState().prepare(intent, key), AUTO_MS);
    return () => clearTimeout(timer);
  }, [intent, key]);

  if (outcome) {
    return (
      <>
        {head}
        <Outcome
          outcome={outcome}
          done={w[DONE[mode]]}
          following={phase === 'following'}
          onCheck={() => void usePoolTicket.getState().recheck()}
          onDone={() => {
            setTyped('');
            setShare(null);
            usePoolTicket.getState().again();
            onDone();
          }}
        />
      </>
    );
  }

  const busy = phase === 'building' || LOCKED.has(phase);
  const say = (text: string) => digits(text, lang);
  const pct = (bps: number) => say(percentOfBps(bps));
  const word = !connection
    ? w.connect
    : phase === 'building'
      ? w.preparing
      : phase === 'wallet'
        ? w.inWallet
        : phase === 'sending'
          ? w.sending
          : mode === 'add'
            ? raw !== null
              ? w.lAddAction(say(`${coinText(raw, pay.decimals)} ${pay.symbol}`))
              : w.addLiquidity
            : mode === 'withdraw'
              ? w.lWithdrawAction(share === null ? '' : `${share}%`).trim()
              : mode === 'residuals'
                ? w.lResidualsAction
                : w.lRedeemAction;
  const press = () => {
    if (!connection) return connectWallet();
    if (shown) void usePoolTicket.getState().confirm(connection);
    else void usePoolTicket.getState().prepare(intent, key);
  };
  // The program's figures in the line read in the person's own form of numbers.
  const refused = refusal ? digits(actionRefusalLine(w, refusal, reason, (r: Refusal) => refusalLine(w, r, '', null)), lang) : null;
  const pick = (next: LiquidityMode) => {
    if (LOCKED.has(phase)) return;
    setMode(next);
  };
  const residuals = position ? pendingText(position, pay.decimals, w.yes, w.no) : null;
  const worth = position ? coinMoney(position.value, pay) : null;
  const model = shown?.program.paperExpectation ?? null;
  const two = canAdd && Boolean(can?.withdraw);

  return (
    <>
      {head}
      {position ? (
        <div className={v.position} data-predict-position="">
          {/* What the wallet holds here, in one line; what leaving gives stands with the ways out. */}
          <div className={v.positionLine}>
            <Kick>{w.lPosition}</Kick>
            <span className={v.positionFigure}>{[pct(position.shareBps), worth === null ? null : say(worth)].filter(Boolean).join(' · ')}</span>
          </div>
          {mode === 'add' ? null : (
            <Facts
              rows={[
                [w.lCanTake, pool && withdrawable(pool, w) ? say(withdrawable(pool, w)!) : null],
                [w.lResiduals, residuals ? say(residuals) : null],
              ]}
            />
          )}
        </div>
      ) : null}
      <fieldset className={v.form} disabled={LOCKED.has(phase)}>
        {mode === 'residuals' || mode === 'redeem' ? null : two ? (
          <Segment<LiquidityMode>
            label={w.lMode}
            value={mode}
            onChange={pick}
            items={[
              { id: 'add', label: w.lAdd },
              { id: 'withdraw', label: w.lWithdraw },
            ]}
          />
        ) : null}
        {mode === 'add' ? (
          <>
            <AmountField label={w.lYouAdd} aside={held !== null ? w.balance(say(textFromRaw(held, pay.decimals, 2) || '0')) : undefined} value={typed} onChange={setTyped} asset={{ symbol: pay.symbol, icon: iconOf(pay.mint) }} />
            <Shares label={w.quick} value={(QUICK as readonly string[]).includes(typed) ? (typed as (typeof QUICK)[number]) : null} onPick={setTyped} options={QUICK.map((id) => ({ id, label: quickLabel(id, pay.symbol) }))} />
          </>
        ) : mode === 'withdraw' ? (
          <div className={v.choice}>
            <Kick>{w.lPart}</Kick>
            <Shares label={w.lPart} value={share === null ? null : String(share)} onPick={(id) => setShare(Number(id) as (typeof WITHDRAW_SHARES)[number])} options={WITHDRAW_SHARES.map((part) => ({ id: String(part), label: `${part}%` }))} />
          </div>
        ) : null}
      </fieldset>
      {shown ? (
        <div className={v.reviewFacts}>
          <TicketFacts ticket={shown} mode={mode} w={w} />
        </div>
      ) : null}
      {shown && mode === 'add' && model ? (
        <OneLine tone="warn" label={w.fModelInfo} line={w.fModel(pct(model.endValueBps))}>
          <p>{w.fModelText1(pct(model.atOpeningBps))}</p>
          <p>{w.fModelText2}</p>
          <p>{w.fLpFeeText}</p>
          <div className={v.choice}>
            <Kick>{w.lTolerance}</Kick>
            <Segment<string> label={w.lTolerance} value={String(tolerance)} onChange={(id) => setTolerance(Number(id))} items={TOLERANCES.map((bps) => ({ id: String(bps), label: say(w.slippageValue(String(bps / 100))) }))} />
          </div>
          <p>{w.lToleranceText}</p>
          <p>{w.oneSignature}</p>
        </OneLine>
      ) : shown ? (
        <OneLine label={w.lDetails} line={w.oneSignature}>
          <p>{mode === 'redeem' ? w.lRedeemText : w.lPairsText}</p>
          <p>{w.keysText}</p>
        </OneLine>
      ) : null}
      {shown ? <Note tone="plain">{shown.risk[lang]}</Note> : null}
      {mode === 'add' && small ? (
        <Note>{w.aSmallest(say(`${coinText(SMALLEST_DEPOSIT_RAW, pay.decimals)} ${pay.symbol}`))}</Note>
      ) : mode === 'add' && !canAdd ? (
        <Note tone="plain">{w.aNoMoreLiquidity}</Note>
      ) : refused ? (
        <Note tone="error">{refused}</Note>
      ) : null}
      <Action onClick={press} busy={busy} disabled={busy || (connection !== null && !intent)}>
        {/* The amber action stays itself after a refusal: pressed again, it asks for fresh bytes, never the wallet. */}
        {word}
      </Action>
      {mode === 'residuals' || mode === 'redeem' ? (
        <Quiet full onClick={() => pick(canAdd ? 'add' : 'withdraw')} disabled={LOCKED.has(phase)}>
          {w.lBack}
        </Quiet>
      ) : can?.residuals && residuals ? (
        <Quiet full onClick={() => pick('residuals')} disabled={LOCKED.has(phase)}>
          {w.lResidualsAction}
        </Quiet>
      ) : null}
      {mode !== 'redeem' && mode !== 'residuals' && can?.redeem ? (
        <Quiet full onClick={() => pick('redeem')} disabled={LOCKED.has(phase)}>
          {w.lRedeemAction}
        </Quiet>
      ) : null}
    </>
  );
}
