'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { spendable } from '@/city/lib/districts/harbor/deposit';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { Facts as KitFacts, Note, OneLine, iconOf } from '@/terminal/earn/bits';
import { BuyTicket } from '@/terminal/predict/BuyTicket';
import { marketHref } from '@/terminal/predict/model';
import { usePage } from '@/terminal/predict/useShelf';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, AmountField, Figure, Info, Kick, Panel, Quiet, QuietLink, Segment, Title, deskStyles } from '@/terminal/ui';
import { MIN_STAKE_RAW, coinText, heldMove, isWayOut, moveBody, moveOf, payoutIf, rawOfTyped, restOf, stageOf, stakeOf, ticketKey, typedOfRaw, type Move, type PariView } from './model';
import { Outcome, Refused, RiskLine, costLine, useCoin } from './parts';
import { LOCKED, usePariTicket } from './store';
import { PARI } from './words';
import p from './pari.module.css';

type W = (typeof PARI)['en'];

/** With a wallet, the exact bytes follow the form after this pause, once per choice. */
const AUTO_MS = 450;

const sideWord = (w: W, side: 'yes' | 'no') => (side === 'yes' ? w.yes : w.no);

/** What the store's held ticket says beside its move, when it holds this move on this bet for this wallet. */
function heldOf(move: Move, vault: string, owner: string | null): string[] | null {
  const { key, phase, outcome } = usePariTicket.getState();
  if (!(LOCKED.has(phase) || outcome) || heldMove(key, vault, owner) !== move) return null;
  return restOf(key!);
}

/** The ticket's state, as the amber action says it. */
function phaseWord(w: W, phase: string, idle: string): string {
  return phase === 'building' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : idle;
}

/**
 * One store's ticket for this page: build it for `body` under `key`, after `pause` ms. What the store holds for another
 * ticket — another bet, side or sum — is not this one's: its outcome is not shown here, and while its wallet is open or
 * its bytes travel this ticket waits (`held`), then builds its own.
 */
function useTicketFor(body: Record<string, unknown> | null, key: string | null, pause: number) {
  const phase = usePariTicket((st) => st.phase);
  const built = usePariTicket((st) => st.built);
  const refusal = usePariTicket((st) => st.refusal);
  const reason = usePariTicket((st) => st.reason);
  const outcome = usePariTicket((st) => st.outcome);
  const stateKey = usePariTicket((st) => st.key);
  const ours = stateKey === key;
  const held = !ours && LOCKED.has(phase);
  useEffect(() => {
    if ((ours && outcome) || held) return;
    const timer = setTimeout(() => void usePariTicket.getState().prepare(body, key), pause);
    return () => clearTimeout(timer);
    // `body` is keyed by `key`: one build per choice, and one more once another ticket lets go.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, pause, held]);
  const shown = built && ours ? built.ticket : null;
  const mineRefusal = ours ? refusal : null;
  return { phase: ours ? phase : 'idle', shown, refusal: mineRefusal, reason: ours ? reason : '', outcome: ours ? outcome : null, held, stale: mineRefusal !== null && !shown };
}

function TicketHead({ title, headAction }: { title: string; headAction?: ReactNode }) {
  if (!headAction) return <Title as="h2">{title}</Title>;
  return (
    <div className={deskStyles.paneHeadInline}>
      <Title as="h2">{title}</Title>
      {headAction}
    </div>
  );
}

/**
 * A stake while stakes are taken: the side, the stake, what it pays if that side wins, the risk in one line with its
 * «i», and one amber action over the exact bytes. No limit of Ryntra's: the program's own smallest stake alone is said.
 */
export function StakeTicket({ view, owner, headAction, onDone }: { view: PariView; owner: string | null; headAction?: ReactNode; onDone: () => void }) {
  const w = useWords(PARI);
  const lang = useLang();
  const coin = useCoin();
  const connection = useWallet((st) => st.connection);
  const holdingsFor = useWallet((st) => st.holdings);
  const holdings = holdingsFor && holdingsFor.owner === owner ? holdingsFor : null;
  const c = view.collateral;
  // A stake still in the wallet or on its way when the page comes back is shown as it was signed.
  const [side, setSide] = useState<'yes' | 'no'>(() => (heldOf('commit', view.vault, owner)?.[0] === 'no' ? 'no' : 'yes'));
  const [typed, setTyped] = useState(() => {
    const units = heldOf('commit', view.vault, owner)?.[1];
    return units && /^\d+$/.test(units) ? typedOfRaw(units, c.decimals) : '';
  });
  const raw = rawOfTyped(typed, c.decimals, lang);
  const below = raw !== null && raw < MIN_STAKE_RAW;
  const body = useMemo(() => (owner && raw !== null && !below ? moveBody('commit', owner, view.vault, { side, amountRaw: raw }) : null), [owner, raw, below, view.vault, side]);
  const key = body && owner ? ticketKey('commit', view.vault, `${side}:${String(raw)}`, owner) : null;
  const t = useTicketFor(body, key, AUTO_MS);
  const held = spendable(holdings, c.mint);
  const payout = raw !== null && raw > 0n ? payoutIf(view, side, raw) : null;
  const short = held !== null && raw !== null && raw > held;
  const busy = t.phase === 'building' || LOCKED.has(t.phase);
  const shut = busy || t.held;

  if (t.outcome) {
    return (
      <Panel tone="hi" gap={14} label={w.stakeTitle}>
        <TicketHead title={w.stakeTitle} headAction={headAction} />
        <Outcome outcome={t.outcome} following={t.phase === 'following'} onCheck={() => void usePariTicket.getState().recheck()} onDone={() => { usePariTicket.getState().again(); setTyped(''); onDone(); }} />
      </Panel>
    );
  }

  const press = () => {
    if (!connection) return connectWallet();
    if (t.shown) return void usePariTicket.getState().confirm(connection);
    if (body) void usePariTicket.getState().prepare(body, key);
  };

  return (
    <Panel tone="hi" gap={14} label={w.stakeTitle}>
      <TicketHead title={w.stakeTitle} headAction={headAction} />
      <fieldset className={p.form} disabled={LOCKED.has(t.phase) || t.held}>
        <Segment<'yes' | 'no'>
          label={w.side}
          value={side}
          onChange={setSide}
          items={[
            { id: 'yes', label: w.yes, tone: 'buy' },
            { id: 'no', label: w.no, tone: 'sell' },
          ]}
        />
        <AmountField
          label={w.amount}
          aside={held !== null ? w.balance(digits(coinText(held, c.decimals) || '0', lang)) : undefined}
          value={typed}
          onChange={setTyped}
          asset={{ symbol: c.symbol, icon: iconOf(c.mint) }}
        />
      </fieldset>
      <div className={p.payout}>
        <span className={p.fieldHead}>
          <Kick>{w.ifWin(sideWord(w, side))}</Kick>
          <Info label={w.estimateInfo}>
            <p>{w.estimateText}</p>
          </Info>
        </span>
        <Figure value={payout === null ? w.none : `≈ ${digits(coinText(payout, c.decimals), lang)}`} unit={payout === null ? undefined : c.symbol} size="m" />
      </div>
      {t.shown ? (
        <OneLine label={w.details} line={costLine(w, t.shown, lang)}>
          <KitFacts rows={[[w.bank, t.shown.changes.bank === null ? null : coin(t.shown.changes.bank, c)]]} />
          <p>{w.risk1}</p>
        </OneLine>
      ) : null}
      <RiskLine />
      {below ? <Note>{w.minimum(coin(MIN_STAKE_RAW, c))}</Note> : short && !t.refusal ? <Note>{w.rBalance}</Note> : null}
      {t.refusal ? <Refused refusal={t.refusal} reason={t.reason} /> : null}
      <Action onClick={press} busy={busy} disabled={shut || (connection !== null && !body)}>
        {connection ? (t.stale && body ? w.newTicket : phaseWord(w, t.phase, w.stakeOn(sideWord(w, side)))) : w.connect}
      </Action>
    </Panel>
  );
}

/** The words of a move's panel: its title, its line, and the amber action. */
function moveWords(w: W, move: Move, view: PariView, coin: (raw: bigint | string, c: PariView['collateral']) => string, side: 'yes' | 'no' | null): Readonly<{ title: string; line: string; act: string }> {
  const c = view.collateral;
  const back = view.mine?.payout ?? stakeOf(view).toString();
  if (move === 'claim') return { title: view.winning === 'no' ? w.sResultNo : w.sResultYes, line: w.resultLine, act: view.mine?.payout ? w.collect(coin(view.mine.payout, c)) : w.collectPlain };
  if (move === 'close') return { title: view.winning === 'no' ? w.sResultNo : w.sResultYes, line: w.closeLine, act: w.close };
  if (move === 'refund') return { title: view.state === 'voided' ? w.sVoided : w.sBack, line: view.state === 'voided' ? w.voidLine : w.backLine, act: back !== '0' ? w.refund(coin(back, c)) : w.refundPlain };
  if (move === 'void') return { title: w.sVoided, line: w.voidLine, act: back !== '0' ? w.refund(coin(back, c)) : w.refundPlain };
  if (move === 'launch') return { title: w.sStarting, line: w.launchLine, act: w.launch };
  return { title: w.resolveTitle, line: w.decidingLine, act: side ? w.resolve(sideWord(w, side)) : w.resolvePlain };
}

/**
 * The wallet's one move on a bet past its stakes: collect, close a losing position, get the stakes back, start the
 * market, name the result. Its money out is never hidden and never waits for another block: the panel stands as soon as
 * the bet is read, its button builds its own ticket.
 */
export function MoveTicket({ view, owner, move, headAction, onDone }: { view: PariView; owner: string; move: Exclude<Move, 'commit'>; headAction?: ReactNode; onDone: () => void }) {
  const w = useWords(PARI);
  const lang = useLang();
  const coin = useCoin();
  const connection = useWallet((st) => st.connection);
  // The judge names the result: no side is chosen for them, and nothing is built until they choose.
  const [side, setSide] = useState<'yes' | 'no' | null>(() => {
    if (move !== 'resolve') return 'yes';
    const was = heldOf('resolve', view.vault, owner)?.[0];
    return was === 'yes' || was === 'no' ? was : null;
  });
  const body = useMemo(() => (move === 'resolve' && side === null ? null : moveBody(move, owner, view.vault, { side: side ?? 'yes' })), [move, owner, view.vault, side]);
  const key = body ? ticketKey(move, view.vault, move === 'resolve' ? (side ?? '') : '', owner) : null;
  const t = useTicketFor(body, key, 0);
  const said = moveWords(w, move, view, coin, side);
  const busy = t.phase === 'building' || LOCKED.has(t.phase);
  const stake = stakeOf(view);
  // What comes back: the ticket's own run once it is built, the bet's reading until then.
  const back = t.shown ? BigInt(t.shown.changes.collateral || '0') : 0n;
  const read = move === 'claim' || move === 'refund' || move === 'void' ? (view.mine?.payout ?? (move === 'claim' ? null : stake.toString())) : null;
  const gets = back > 0n ? back.toString() : read;

  if (t.outcome) {
    return (
      <Panel tone="hi" gap={14} label={said.title}>
        <TicketHead title={said.title} headAction={headAction} />
        <Outcome outcome={t.outcome} following={t.phase === 'following'} onCheck={() => void usePariTicket.getState().recheck()} onDone={() => { usePariTicket.getState().again(); onDone(); }} />
      </Panel>
    );
  }

  const press = () => {
    if (!connection) return connectWallet();
    if (t.shown) return void usePariTicket.getState().confirm(connection);
    if (body) void usePariTicket.getState().prepare(body, key);
  };

  return (
    <Panel tone="hi" gap={14} label={said.title}>
      <TicketHead title={said.title} headAction={headAction} />
      <p className={p.stakeLine}>{said.line}</p>
      {gets ? (
        <div className={p.payout}>
          <Figure value={digits(w.youGet(coinText(gets, view.collateral.decimals)), lang)} unit={view.collateral.symbol} size="m" tone="up" />
          {stake > 0n ? <span className={p.dim}>{w.yourStake(coin(stake, view.collateral))}</span> : null}
        </div>
      ) : stake > 0n ? (
        <p className={p.dim}>{w.yourStake(coin(stake, view.collateral))}</p>
      ) : null}
      {move === 'resolve' ? (
        <fieldset className={p.form} disabled={LOCKED.has(t.phase) || t.held}>
          <div className={p.choice}>
            <Kick>{w.resolveSide}</Kick>
            <Segment<'yes' | 'no'>
              label={w.resolveSide}
              value={side}
              onChange={setSide}
              items={[
                { id: 'yes', label: w.yes, tone: 'buy' },
                { id: 'no', label: w.no, tone: 'sell' },
              ]}
            />
          </div>
        </fieldset>
      ) : null}
      {t.shown ? (
        <OneLine label={w.details} line={costLine(w, t.shown, lang)}>
          <p>{w.risk4}</p>
        </OneLine>
      ) : null}
      {t.refusal ? <Refused refusal={t.refusal} reason={t.reason} /> : null}
      <Action onClick={press} busy={busy} disabled={busy || t.held || (connection !== null && !body)}>
        {connection ? phaseWord(w, t.phase, said.act) : w.connect}
      </Action>
    </Panel>
  );
}

/** A bet while its market trades: the shelf's own «Yes / No» ticket, over the same market. */
export function LiveTicket({ view, headAction }: { view: PariView; headAction?: ReactNode }) {
  const w = useWords(PARI);
  const market = view.market ?? '';
  const read = usePage('pm-amm', market);
  const [side, setSide] = useState<'yes' | 'no'>('yes');
  const page = read.value;
  return (
    <Panel tone="hi" gap={14} label={w.liveTitle}>
      {page ? (
        <BuyTicket key={market} page={page} market={market} side={side} onSide={setSide} head={headAction ? <TicketHead title={w.liveTitle} headAction={headAction} /> : undefined} />
      ) : read.status === 'failed' ? (
        <>
          {headAction ? <TicketHead title={w.liveTitle} headAction={headAction} /> : null}
          <div className={p.nothing} data-down="">
            <span>{w.marketDown}</span>
            <Quiet size="s" onClick={read.again}>
              {w.again}
            </Quiet>
          </div>
        </>
      ) : (
        <>
          {headAction ? <TicketHead title={w.liveTitle} headAction={headAction} /> : null}
          <span className={p.bone} aria-busy="true" role="status" aria-label={w.reading} />
        </>
      )}
      <Note tone="plain">{w.voidTrader}</Note>
      <QuietLink size="s" href={marketHref('pm-amm', market)}>
        {w.toMarket}
      </QuietLink>
    </Panel>
  );
}

/** A bet where this wallet has nothing to do now: where the bet stands, the stake in it, and — without a wallet — the way in. */
export function StageTicket({ view, owner, headAction }: { view: PariView; owner: string | null; headAction?: ReactNode }) {
  const w = useWords(PARI);
  const coin = useCoin();
  const stage = stageOf(view);
  const title =
    stage === 'collect' ? w.sCollect : stage === 'starting' ? w.sStarting : stage === 'live' ? w.sLive : stage === 'deciding' ? w.sDeciding : stage === 'result' ? (view.winning === 'no' ? w.sResultNo : w.sResultYes) : view.state === 'voided' ? w.sVoided : w.sBack;
  const line =
    stage === 'collect'
      ? w.notInvited
      : stage === 'starting'
        ? view.launchRent
          ? w.startingRyntra
          : w.startingLine
        : stage === 'deciding'
          ? w.decidingLine
          : stage === 'result'
            ? w.resultLine
            : view.state === 'voided'
              ? w.voidLine
              : stage === 'back'
                ? w.backLine
                : w.liveTitle;
  const stake = stakeOf(view);
  return (
    <Panel tone="hi" gap={14} label={title}>
      <TicketHead title={title} headAction={headAction} />
      <p className={p.stakeLine}>{line}</p>
      {stake > 0n ? <p className={p.dim}>{w.yourStake(coin(stake, view.collateral))}</p> : null}
      {owner ? (
        stake === 0n ? <p className={p.dim}>{w.nothingHere}</p> : null
      ) : (
        <Action onClick={connectWallet}>{w.connect}</Action>
      )}
    </Panel>
  );
}

/**
 * The side column of a bet's page: the one panel the page acts in, chosen by where the bet stands and what this wallet
 * may do. The wallet's money out first, always.
 */
export function BetTicket({ view, owner, headAction, onDone }: { view: PariView; owner: string | null; headAction?: ReactNode; onDone: () => void }) {
  const stage = stageOf(view);
  // A ticket being signed, sent or saying how it went keeps the page even when the bet read afresh no longer offers
  // its move («Collect» done): its «Done» closes it.
  const holding = usePariTicket((st) => (st.outcome || LOCKED.has(st.phase) ? st.key : null));
  const move = heldMove(holding, view.vault, owner) ?? (owner ? moveOf(view) : null);
  // Another bet, another wallet: what was built for the last one is not this one's.
  useEffect(() => () => usePariTicket.getState().again(), [view.vault, owner]);
  if (owner && move && move !== 'commit' && (isWayOut(move) || move === 'launch' || move === 'resolve')) return <MoveTicket key={`${move}:${view.vault}`} view={view} owner={owner} move={move} headAction={headAction} onDone={onDone} />;
  if (stage === 'live' && view.market) return <LiveTicket view={view} headAction={headAction} />;
  if (move === 'commit' || (!owner && stage === 'collect')) return <StakeTicket key={view.vault} view={view} owner={owner} headAction={headAction} onDone={onDone} />;
  return <StageTicket view={view} owner={owner} headAction={headAction} />;
}
