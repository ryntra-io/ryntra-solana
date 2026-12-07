'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { textFromRaw } from '@/lib/earn/model';
import type { ShelfPage, ShelfSide } from '@/lib/predictions/shelf/types';
import { Facts, Note, OneLine, iconOf } from '@/terminal/earn/bits';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, AmountField, Figure, Kick, Segment, Shares, Title } from '@/terminal/ui';
import { DEFAULT_SLIPPAGE_BPS, buyIntent, centsOf, contractsOf, labelOf, rawOfTyped, refusalLine, sidePrice, usdOfMicro } from './model';
import { useTypedAmount } from './explain/amount';
import { amountAsked, buyOf, poolOf, priceQuestionOf, winsAtPrice } from './explain/model';
import { inDollars } from './explain/Explain';
import { lineOf, markAsked, perpAsked, scenariosOf } from '@/terminal/futures/hedge/model';
import { Scenarios } from '@/terminal/futures/hedge/Scenarios';
import { HEDGE } from '@/terminal/futures/hedge/words';
import hg from '@/terminal/futures/hedge/hedge.module.css';
import { usePublicPool } from './explain/useExplain';
import { Outcome } from './Outcome';
import { LOCKED, useBuyTicket } from './store';
import { PREDICT } from './words';
import v from './predict.module.css';

/** With a wallet, the exact bytes follow the form after this pause, once per choice. */
const AUTO_MS = 450;
const SLIPPAGES = [100, 300, 500, 1000] as const;
/** The approved design's quick amounts, in dollars. */
const QUICK = ['5', '10', '25', '100'] as const;

/**
 * The «Yes / No» ticket of one market: the side, what the person pays, and — built while they read it — the
 * exact bytes the server checked and simulated: how many contracts, what they pay if the side wins, the fee, in one
 * line with its «i»; the protocol's risk in one line; one amber action that opens the wallet over exactly those bytes.
 * No limit of Ryntra's on the amount: only the provider's own smallest order is said, where it has one.
 */
export function BuyTicket({ page, market, side, onSide, head }: { page: ShelfPage; market: string; side: ShelfSide; onSide: (side: ShelfSide) => void; head?: ReactNode }) {
  const w = useWords(PREDICT);
  const hw = useWords(HEDGE);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const owner = connection?.address ?? null;
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  // An amount carried in the address (the futures ticket's «Cover with a bet») starts the field; the agent's «What you
  // get» follows what stands in it.
  const asked = useSearchParams();
  const [typed, setTyped] = useState(() => digits(amountAsked(asked.get('amount')).replace(',', '.'), lang));
  // The position the futures ticket opened this market from: its two legs stand side by side under the payout.
  const perp = useMemo(() => perpAsked(asked), [asked]);
  const current = page.event.markets.find((m) => m.id === market) ?? null;
  const question = useMemo(() => priceQuestionOf(current?.question) ?? priceQuestionOf(page.event.title), [current?.question, page.event.title]);
  useEffect(() => useTypedAmount.getState().set(typed), [typed]);
  const [slippage, setSlippage] = useState<number>(DEFAULT_SLIPPAGE_BPS);
  const phase = useBuyTicket((st) => st.phase);
  const built = useBuyTicket((st) => st.built);
  const refusal = useBuyTicket((st) => st.refusal);
  const outcome = useBuyTicket((st) => st.outcome);
  const stateKey = useBuyTicket((st) => st.key);

  const pay = page.pay;
  const raw = rawOfTyped(typed, pay.decimals);
  const minimum = page.minimumRaw === null ? null : BigInt(page.minimumRaw);
  const below = raw !== null && minimum !== null && raw < minimum;
  const held = spendable(holdings, pay.mint);
  const price = sidePrice(page.prices[market], side, true);
  const read = usePublicPool(market || null);
  const live = page.trading && page.event.markets.find((m) => m.id === market)?.status === 'open';
  const minimumUsd = minimum === null ? null : digits(`$${textFromRaw(minimum, pay.decimals, 2)}`, lang);
  const intent = useMemo(
    () => (owner && raw !== null && !below && live ? buyIntent({ provider: page.provider, owner, event: page.event.id, market, side, amountRaw: raw, slippageBps: slippage }) : null),
    [owner, raw, below, live, page.provider, page.event.id, market, side, slippage],
  );
  const key = intent ? `${intent.provider}:${intent.market}:${intent.side}:${intent.amountRaw}:${intent.slippageBps}:${intent.owner}` : null;
  const shown = built && stateKey === key ? built.ticket : null;

  // The exact bytes of what is on the form, while the person reads it.
  useEffect(() => {
    if (LOCKED.has(useBuyTicket.getState().phase) || useBuyTicket.getState().outcome) return;
    const timer = setTimeout(() => void useBuyTicket.getState().prepare(intent, key), AUTO_MS);
    return () => clearTimeout(timer);
  }, [intent, key]);

  if (outcome) {
    return (
      <>
        {head}
        <Outcome outcome={outcome} following={phase === 'following'} onCheck={() => void useBuyTicket.getState().recheck()} onDone={() => { setTyped(''); useBuyTicket.getState().again(); }} />
      </>
    );
  }

  const sideWord = side === 'yes' ? w.yes : w.no;
  // What the contracts pay if the side wins: the ticket's own figure once built; before that the amount counted on the
  // pool's curve now — its fee and the price it moves, as the agent's explanation beside it counts it — or at the price.
  const curve = poolOf(read.value && read.value.market === market ? read.value : null);
  const counted = curve && raw !== null && raw > 0n ? (buyOf(curve, side, raw)?.wins ?? null) : null;
  const payoutMicro = shown?.payoutMicroUsd ?? (counted !== null ? String(counted) : raw !== null && price ? String((raw * 1_000_000n) / BigInt(price)) : null);
  const payout = payoutMicro === null ? null : (Number(payoutMicro) / 1_000_000).toFixed(2);
  const usd = (micro: string | number | null) => digits(usdOfMicro(micro) ?? w.none, lang);
  // The two legs at the market's end: the bet as it stands in the field — its payout as the pool's curve counts it now
  // (what the built ticket shows is the floor after slippage, not what a win most likely pays), else at the side's
  // price after the market's fee («≈»); no figure at all — the bet's column stays empty. An empty field is a zero
  // stake, so the table holds still as it is typed. Every figure here is raw collateral, as the stake is.
  const dollars = (value: bigint) => Number(value) / 10 ** pay.decimals;
  const stake = raw !== null && raw > 0n ? dollars(raw) : 0;
  const atPrice = raw !== null ? winsAtPrice(raw, price ?? null) : null;
  const wins = stake === 0 ? 0 : counted !== null ? dollars(counted) : atPrice !== null ? dollars(atPrice) : null;
  const tableApprox = stake > 0 && counted === null;
  const scenarios =
    perp && question && lineOf(question) !== null && inDollars(pay)
      ? scenariosOf(perp, wins === null ? null : { question, side, mark: markAsked(asked) ?? perp.entry, stake, wins, approx: tableApprox })
      : null;
  const line = shown
    ? [w.contracts(digits(contractsOf(shown.contractsMicro ?? '0'), lang)), w.paysIf(usd(shown.payoutMicroUsd), sideWord), ...(shown.feeMicroUsd ? [w.fee(usd(shown.feeMicroUsd))] : [])].join(' · ')
    : null;
  const busy = phase === 'building' || LOCKED.has(phase);
  const label = phase === 'building' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : w.buySide(sideWord);
  const press = () => {
    if (!connection) return connectWallet();
    if (shown) void useBuyTicket.getState().confirm(connection);
    else void useBuyTicket.getState().prepare(intent, key);
  };
  const cents = (value: number | null) => (centsOf(value, 'micro') ? digits(w.cents(centsOf(value, 'micro')!), lang) : w.none);

  return (
    <>
      {head ?? <Title as="h2">{w.ticket}</Title>}
      {/* While the wallet is open or the bytes travel, the form is what is being signed: it holds still. */}
      <fieldset className={v.form} disabled={LOCKED.has(phase)}>
        <Segment<ShelfSide>
          label={w.side}
          value={side}
          onChange={onSide}
          items={[
            { id: 'yes', label: `${w.yes} ${cents(sidePrice(page.prices[market], 'yes', true))}` },
            { id: 'no', label: `${w.no} ${cents(sidePrice(page.prices[market], 'no', true))}` },
          ]}
        />
        <AmountField
          label={w.youPay}
          aside={held !== null ? w.balance(digits(textFromRaw(held, pay.decimals, 2) || '0', lang)) : undefined}
          value={typed}
          onChange={setTyped}
          asset={{ symbol: pay.symbol, icon: iconOf(pay.mint) }}
        />
        <Shares label={w.quick} value={(QUICK as readonly string[]).includes(typed) ? (typed as (typeof QUICK)[number]) : null} onPick={setTyped} options={QUICK.map((id) => ({ id, label: `$${id}` }))} />
      </fieldset>
      <div className={v.payout}>
        <Kick>{w.ifSide(sideWord)}</Kick>
        <Figure value={payout === null ? w.none : digits(payout, lang)} unit={payout === null ? undefined : pay.symbol} size="m" />
      </div>
      {scenarios ? (
        <div className={hg.legs}>
          <Kick>{hw.withPerp}</Kick>
          <Scenarios rows={scenarios} approx={tableApprox} tickUsd={null} />
        </div>
      ) : null}
      {line && shown ? (
        <OneLine label={w.details} line={line}>
          <Facts
            rows={[
              [w.dPrice, price === null ? null : cents(price)],
              [w.dWorst, shown.limitMicroUsd === null ? null : cents(shown.limitMicroUsd)],
              [w.dContracts, digits(contractsOf(shown.contractsMicro ?? '0'), lang)],
              [w.dPays, usd(shown.payoutMicroUsd)],
              [w.dFee, shown.feeMicroUsd ? usd(shown.feeMicroUsd) : null],
              // Shown only where the simulation measured it: a cost nobody measured is not written as zero.
              [w.dNetwork, shown.simulated.solDelta === null ? null : `${digits((Math.abs(Number(shown.simulated.solDelta)) / 1e9).toFixed(4), lang)} SOL`],
              [w.dBy, labelOf(page.provider)],
            ]}
          />
          <div className={v.choice}>
            <Kick>{w.slippage}</Kick>
            <Segment<string> label={w.slippage} value={String(slippage)} onChange={(id) => setSlippage(Number(id))} items={SLIPPAGES.map((bps) => ({ id: String(bps), label: digits(w.slippageValue(String(bps / 100)), lang) }))} />
          </div>
          <p>{w.oneSignature}</p>
          <p>{w.howText}</p>
          <p>{w.keysText}</p>
          <p>{w.rentText}</p>
        </OneLine>
      ) : null}
      <Note tone="plain">{page.risk[lang]}</Note>
      {!page.trading ? (
        <Note>{w.notTrading(labelOf(page.provider))}</Note>
      ) : !live ? (
        <Note tone="plain">{w.rClosed}</Note>
      ) : below && minimumUsd ? (
        <Note>{w.minimum(minimumUsd, labelOf(page.provider))}</Note>
      ) : refusal ? (
        <Note tone="error">{refusalLine(w, refusal, page.provider, minimumUsd)}</Note>
      ) : null}
      <Action onClick={press} busy={busy} disabled={busy || (connection !== null && (!intent || !live))}>
        {connection ? (refusal && !shown && intent ? w.refreshing : label) : w.connect}
      </Action>
    </>
  );
}
