'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { Liftoff } from '@/city/lib/launch/flow';
import { useWallet } from '@/city/lib/trade/wallet';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { Note, OneLine, Result, iconOf } from '@/terminal/earn/bits';
import {
  LAUNCH_RENT_LAMPORTS,
  MIN_STAKE_RAW,
  STAKE_COIN,
  coinText,
  pariHref,
  rawOfTyped,
  solText,
  stakeChoices,
  stakeCoinOf,
} from '@/terminal/predict/pari/model';
import { Refused, RiskLine, costLine, useCoin, useMinuteText } from '@/terminal/predict/pari/parts';
import { LOCKED, useCreatorBetTicket } from '@/terminal/predict/pari/store';
import { useNow } from '@/terminal/predict/pari/usePari';
import { PARI } from '@/terminal/predict/pari/words';
import { connectWallet } from '@/terminal/shell/Wallet';
import { coinHref } from '@/terminal/shell/shelves';
import { Action, AmountField, Info, Kick, Quiet, QuietLink, Segment } from '@/terminal/ui';
import {
  CREATOR_BET_HORIZONS,
  DEFAULT_CREATOR_HORIZON,
  DEFAULT_CREATOR_STAKE,
  creatorBetBody,
  creatorBetLack,
  deadlineAt,
  type CreatorHorizon,
} from './creator-bet';
import { LAUNCH_SCREEN } from './words';
import l from './launch.module.css';

const AUTO_MS = 300;

const HORIZON_WORD = {
  86_400: 'betH24',
  259_200: 'betD3',
  604_800: 'betD7',
  1_209_600: 'betD14',
} as const;

/**
 * One-tap creator graduation bet on Launch's success screen:
 * pre-filled for «$SYMBOL moves to a Meteora pool by deadline» with the creator's stake on «Yes»
 * and Ryntra's judge + auto-launch. Holds the screen's single amber Action button while active.
 */
export function CreatorBet({ liftoff, onAnother }: { liftoff: Liftoff; onAnother: () => void }) {
  const router = useRouter();
  const w = useWords(LAUNCH_SCREEN);
  const pw = useWords(PARI);
  const lang = useLang();
  const minuteText = useMinuteText();
  const coinFmt = useCoin();
  const now = useNow();

  const connection = useWallet((st) => st.connection);
  const owner = connection?.address ?? null;
  const holdingsFor = useWallet((st) => st.holdings);
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;

  const [horizon, setHorizon] = useState<CreatorHorizon>(DEFAULT_CREATOR_HORIZON);
  const [stakeCoin, setStakeCoin] = useState('USDC');
  const [amount, setAmount] = useState(DEFAULT_CREATOR_STAKE);
  const [tried, setTried] = useState(false);

  const pick = stakeCoinOf(stakeCoin, holdings);
  const c = pick.ok ? pick.coin : STAKE_COIN;
  const lack = creatorBetLack({ amount, coin: pick, lang });
  const ready = owner !== null && lack === null;
  const at = deadlineAt(now, horizon);
  const key = ready ? JSON.stringify(['creator-bet', liftoff.token, liftoff.symbol, horizon, at, amount, c.mint, owner, lang]) : null;

  const phase = useCreatorBetTicket((st) => st.phase);
  const built = useCreatorBetTicket((st) => st.built);
  const refusal = useCreatorBetTicket((st) => st.refusal);
  const reason = useCreatorBetTicket((st) => st.reason);
  const outcome = useCreatorBetTicket((st) => st.outcome);
  const stateKey = useCreatorBetTicket((st) => st.key);
  const sameOwner = owner !== null && stateKey !== null && stateKey.includes(JSON.stringify(owner));
  const ownOutcome = outcome && sameOwner ? outcome : null;
  const shown = built && stateKey === key ? built.ticket : null;
  const busy = phase === 'building' || LOCKED.has(phase);

  useEffect(() => {
    useCreatorBetTicket.getState().again();
    setTried(false);
    return () => useCreatorBetTicket.getState().again();
  }, [liftoff.token, owner]);

  useEffect(() => {
    if (ownOutcome) return;
    const timer = setTimeout(() => {
      void useCreatorBetTicket
        .getState()
        .prepare(
          key && owner
            ? (atSec: number) =>
                creatorBetBody({ owner, symbol: liftoff.symbol, mint: liftoff.token, launchTx: liftoff.signature, horizon, amount, coin: pick, lang, now: atSec })
            : null,
          key,
        );
    }, AUTO_MS);
    return () => clearTimeout(timer);
    // Re-prepare strictly when the choice key or outcome presence changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ownOutcome !== null]);

  const held = pick.ok ? spendable(holdings, c.mint) : null;
  const quick = stakeChoices(holdings);
  const typedRaw = pick.ok ? rawOfTyped(amount, c.decimals, lang) : null;
  const short = held !== null && typedRaw !== null && typedRaw > held;
  const rent = shown ? BigInt(shown.changes.prepaidLamports || '0') : LAUNCH_RENT_LAMPORTS;
  const shownAt = typeof shown?.facts.decidesAt === 'number' ? shown.facts.decidesAt : at;
  const question = digits(w.betQuestion(liftoff.symbol, minuteText(shownAt)), lang);

  const lackLine =
    !lack || (!tried && amount === '')
      ? null
      : lack === 'minimum'
        ? pw.lMinimum(coinFmt(MIN_STAKE_RAW, c))
        : lack === 'amount'
          ? pw.lAmount
          : lack === 'coinSol'
            ? pw.lCoinSol
            : lack === 'coinMissing'
              ? pw.lCoinMissing
              : pw.lCoin;

  const press = () => {
    if (!connection) return connectWallet();
    if (lack !== null) return setTried(true);
    if (shown) return void useCreatorBetTicket.getState().confirm(connection);
    void useCreatorBetTicket
      .getState()
      .prepare(
        (atSec: number) =>
          creatorBetBody({ owner: connection.address, symbol: liftoff.symbol, mint: liftoff.token, launchTx: liftoff.signature, horizon, amount, coin: pick, lang, now: atSec }),
        key,
      );
  };

  const links = (
    <div className={l.doneLinks}>
      <QuietLink href={coinHref(liftoff.token, 'live')}>{w.openCoin}</QuietLink>
      <Quiet full onClick={onAnother}>
        {w.another}
      </Quiet>
    </div>
  );

  if (ownOutcome) {
    const link = ownOutcome.signature ? explorerTxUrl('mainnet', ownOutcome.signature) : null;
    const vault = built?.ticket.vault ?? null;
    const word = ownOutcome.kind === 'done' ? w.betOpened : ownOutcome.kind === 'failed' ? pw.failedSend : ownOutcome.kind === 'sent' ? pw.sentLine : pw.unknown;
    return (
      <div className={l.betBox} data-creator-bet={ownOutcome.kind}>
        <div className={l.betHead}>
          <Kick>{w.betTitle}</Kick>
        </div>
        <Result good={ownOutcome.kind === 'done'} word={word} link={link} linkLabel={pw.explorer} />
        {ownOutcome.kind === 'done' && vault ? (
          <Action onClick={() => router.push(pariHref(vault))} data-creator-bet-act="open">
            {pw.toBet}
          </Action>
        ) : (ownOutcome.kind === 'sent' || ownOutcome.kind === 'unknown') && ownOutcome.signature ? (
          <Action onClick={() => void useCreatorBetTicket.getState().recheck()} busy={phase === 'following'} disabled={phase === 'following'}>
            {pw.checkAgain}
          </Action>
        ) : (
          <Action
            onClick={() => {
              useCreatorBetTicket.getState().again();
              setTried(false);
            }}
          >
            {w.tryAgain}
          </Action>
        )}
        {links}
      </div>
    );
  }

  return (
    <div className={l.betBox} data-creator-bet={phase}>
      <div className={l.betHead}>
        <Kick>{w.betTitle}</Kick>
        <Info label={w.betInfo}>
          <p>{w.betHow(liftoff.symbol)}</p>
        </Info>
      </div>
      <p className={l.betQ}>{question}</p>
      <fieldset className={l.betForm} disabled={LOCKED.has(phase)}>
        <div className={l.betBlock}>
          <Kick>{w.betDeadline}</Kick>
          <Segment<string>
            label={w.betDeadline}
            value={String(horizon)}
            onChange={(id) => setHorizon(Number(id) as CreatorHorizon)}
            items={CREATOR_BET_HORIZONS.map((sec) => ({ id: String(sec), label: w[HORIZON_WORD[sec]] }))}
          />
        </div>
        <div className={l.betBlock}>
          {quick.length > 1 ? (
            <div className={l.betCoins}>
              {quick.map((choice) => (
                <Quiet key={choice.mint} size="s" onClick={() => setStakeCoin(choice.text)} aria-pressed={pick.ok && pick.coin.mint === choice.mint}>
                  {choice.symbol}
                </Quiet>
              ))}
            </div>
          ) : null}
          <AmountField
            label={w.betStakeYes}
            aside={held !== null ? pw.balance(digits(coinText(held, c.decimals) || '0', lang)) : undefined}
            value={amount}
            onChange={(text) => setAmount(text)}
            asset={{ symbol: c.symbol, icon: iconOf(c.mint) }}
          />
        </div>
      </fieldset>
      <div className={l.betMeta}>
        <p className={l.betRent}>{digits(pw.rentLine(solText(rent)), lang)}</p>
        {shown ? (
          <OneLine label={pw.details} line={costLine(pw, shown, lang)}>
            <p>{pw.risk1}</p>
            <p>{pw.risk2}</p>
          </OneLine>
        ) : null}
        <RiskLine />
      </div>
      {lackLine ? <Note>{lackLine}</Note> : short && !refusal ? <Note>{pw.rBalance}</Note> : null}
      {refusal ? <Refused refusal={refusal} reason={reason} /> : null}
      <Action onClick={press} busy={busy} disabled={busy} data-creator-bet-act="bet">
        {connection ? (phase === 'building' ? pw.building : phase === 'wallet' ? pw.inWallet : phase === 'sending' ? pw.sending : w.betOpen(liftoff.symbol)) : w.connect}
      </Action>
      {links}
    </div>
  );
}
