'use client';

import { useEffect } from 'react';
import type { PositionView } from '@/lib/liquidity/catalog/positions';
import { solShort, unitsShort } from '@/city/lib/earn/pier';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { SOL, type EarnEnd } from '@/lib/privacy/earn/flow';
import { WSOL, addPlan, type AddPlan, type Coin } from '@/lib/privacy/earn/plan';
import { placesOf } from '@/lib/privacy/earn/read';
import { PRIVATE_CHAIN, RING_SOL } from '@/lib/privacy/network';
import { useSeenNow } from '@/lib/privacy/seen-now';
import { usePrivate } from '@/lib/privacy/usePrivate';
import { failureText, useStageLabel } from '@/terminal/portfolio/private/stage';
import { PRIVATE } from '@/terminal/portfolio/private/words';
import { Info, PrivacyBand, Quiet, QuietLink, privateModeOpen, usePrivateHere, usePrivateMode } from '@/terminal/ui';
import { Note } from '../bits';
import { POOL_CHAIN, offersAgain, usePrivateEarn } from './usePrivateEarn';
import { PRIVATE_EARN } from './words';
import x from '@/terminal/stocks/private/private.module.css';
import e from '../earn.module.css';

/** A coin's name and its places, as the ticket knows them. */
export type CoinName = (mint: string) => Readonly<{ symbol: string; decimals: number }> | null;

/**
 * Whether «Earn» runs from the private balance here: the build has the private mode and the header's one switch is on. While the build has it, the ticket says it has a private path, so the header shows no «Public here».
 */
export function usePrivateEarnOn(): boolean {
  const [mode] = usePrivateMode();
  const open = privateModeOpen();
  usePrivateHere(open);
  return open && mode === 'private';
}

/** The private balance follows the connected wallet while a private part stands — and only then. */
function useFollow(active = true): void {
  const connection = useWallet((st) => st.connection);
  useEffect(() => {
    if (active) usePrivate.getState().follow(connection?.wallet ?? null, connection?.address ?? null);
  }, [active, connection?.wallet, connection?.address]);
}

/** A list of coins in one line: «0.12 SOL + 3.4 USDC». */
export function coinsText(coins: readonly Coin[], name: CoinName, lang: 'en' | 'uk'): string {
  return coins
    .map((coin) => {
      if (coin.mint === SOL) return `${digits(solShort(coin.amount), lang)} SOL`;
      const known = name(coin.mint);
      return known ? `${digits(unitsShort(coin.amount, known.decimals), lang)} ${known.symbol}` : null;
    })
    .filter(Boolean)
    .join(' + ');
}

/** What the amber button says while a private flow runs: the private balance's own stage, or the pool's. */
export function usePrivateLabel(poolLabel: string): string | null {
  const w = useWords(PRIVATE_EARN);
  const wp = useWords(PRIVATE);
  const step = usePrivateEarn((st) => st.step);
  const stage = useStageLabel(wp);
  if (!step) return null;
  if (step === 'pool') return poolLabel;
  if (stage) return stage;
  return step === 'open' ? w.opening : step === 'back' ? w.hiding : w.adding;
}

/**
 * Where the private balance stands, when it is not open here: one line and one quiet way on. Null — it can run. With
 * the band above (`banded`), a wallet that cannot give the keys is said by the band's own line, not twice.
 */
function PocketLine({ off, banded = false }: { off: string; banded?: boolean }) {
  const wp = useWords(PRIVATE);
  const phase = usePrivate((st) => st.phase);
  const busy = usePrivate((st) => st.busy);
  if (phase === 'off') {
    return (
      <div className={x.line}>
        <span className={e.note} data-tone="plain">
          {off}
        </span>
        <Quiet size="s" disabled={busy !== null} onClick={() => void usePrivate.getState().turnOn()}>
          {wp.turnOn}
        </Quiet>
      </div>
    );
  }
  if (phase === 'cannot' && banded) {
    return (
      <div className={x.line}>
        <QuietLink href="/private/check">{wp.checkWallet}</QuietLink>
      </div>
    );
  }
  if (phase === 'elsewhere' || phase === 'cannot') {
    return (
      <div className={x.line}>
        <span className={e.note} data-tone="plain">
          {phase === 'elsewhere' ? wp.elsewhere : wp.cannotLine}
        </span>
        <QuietLink href={phase === 'elsewhere' ? '/portfolio' : '/private/check'}>{phase === 'elsewhere' ? wp.openDo : wp.checkWallet}</QuietLink>
      </div>
    );
  }
  if (phase === 'failed') return <Note tone="plain">{wp.notRead}</Note>;
  return null;
}

/** Whether the private balance lets a flow start now (open, or one signature away). */
export function usePocketReady(): boolean {
  const phase = usePrivate((st) => st.phase);
  return phase === 'ready' || phase === 'locked';
}

/** Why nothing moved, in one line; null — the ticket's own line says it (the plan's refusals, the pool's own card). */
function nothingText(code: string, w: (typeof PRIVATE_EARN)['en'], wp: (typeof PRIVATE)['en'], failure: ReturnType<typeof usePrivate.getState>['failure']): string | null {
  if (code === 'POOL' || code === 'SHORT' || code === 'FEES' || code === 'ELSEWHERE' || code === 'AMOUNT') return null;
  if (code === 'UNSURE') return w.unsure;
  if (code === 'READ') return w.readFirst;
  if (code === 'MOVED') return w.moved;
  return failure ? failureText(failure, wp) : w.nothing;
}

/** The end of a flow in one line, and «Back to private balance» when a break left coins on the wallet. */
function EndLine({ end, name }: { end: EarnEnd; name: CoinName }) {
  const w = useWords(PRIVATE_EARN);
  const wp = useWords(PRIVATE);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const failure = usePrivate((st) => st.failure);
  const step = usePrivateEarn((st) => st.step);
  const again =
    offersAgain(end) && connection ? (
      <Quiet full disabled={step !== null} onClick={() => void usePrivateEarn.getState().again(connection)} data-private-earn-again="">
        {w.hideAgain}
      </Quiet>
    ) : null;
  if (end.kind === 'nothing') {
    const text = nothingText(end.code, w, wp, failure);
    return (
      <>
        {text ? <Note tone="plain">{text}</Note> : null}
        {again}
      </>
    );
  }
  // A pool that has not answered, or landed in part: its own card says what happened.
  if (end.kind === 'pool') return again;
  const stays = end.stays.map((coin) => {
    if (coin.mint === WSOL) return w.staysWrapped(digits(unitsShort(coin.amount, 9), lang));
    const known = name(coin.mint);
    return known ? w.stays(digits(unitsShort(coin.amount, known.decimals), lang), known.symbol) : null;
  });
  const hidden = end.hidden.length ? coinsText(end.hidden, name, lang) : '';
  return (
    <>
      {end.kind === 'done' ? (
        <p className={e.note} data-tone="plain" role="status" data-private-earn-end="done">
          {end.flow === 'add' ? (end.pool.length ? w.addDone : w.hiddenAgain) : hidden ? w.backDone(hidden) : w.nothingNew}
        </p>
      ) : null}
      {end.kind === 'wallet' && hidden ? (
        <p className={e.note} data-tone="plain" role="status">
          {w.backDone(hidden)}
        </p>
      ) : null}
      {stays.filter(Boolean).map((line) => (
        <Note key={line} tone="plain">
          {line}
        </Note>
      ))}
      {end.kind === 'wallet' ? (
        <>
          <Note>{end.onWallet.length ? w.onWallet(coinsText(end.onWallet, name, lang)) : end.unread ? w.unread : w.notYet}</Note>
          {failure && end.onWallet.length ? <Note tone="plain">{failureText(failure, wp)}</Note> : null}
          {again}
        </>
      ) : null}
    </>
  );
}

/**
 * «Add to pool» from the private balance, above the pool ticket's one amber button while the terminal is
 * private: the band «what others see» for the way out (all four seen) and its one line, the steps behind «i», what
 * leaves the private balance — or why it cannot — and how the last try ended. The button is the ticket's own.
 */
export function PrivateAddPart({ pool, plan, name, shown }: { pool: string; plan: AddPlan | null; name: CoinName; shown?: EarnEnd | null }) {
  const w = useWords(PRIVATE_EARN);
  const lang = useLang();
  useFollow();
  // «the rest isn't seen» is said only once a private transfer has blurred the balance.
  const blurred = useSeenNow((st) => st.balance) === 'blurred';
  const owner = useWallet((st) => st.connection?.address ?? null);
  const live = usePrivateEarn((st) => (st.on === pool && st.flow === 'add' && st.owner === owner ? st.end : null));
  // `shown` — a stand's end in place of the live one.
  const end = shown === undefined ? live : shown;
  const said =
    plan?.kind === 'go'
      ? w.fromPrivate(digits(solShort(plan.out), lang))
      : plan?.kind === 'refuse' && plan.code === 'SHORT'
        ? w.short(digits(solShort(plan.out ?? null), lang))
        : plan?.kind === 'refuse' && plan.code === 'FEES'
          ? w.fees
          : plan?.kind === 'refuse' && plan.code === 'ELSEWHERE'
            ? w.elsewhere
            : null;
  return (
    <div className={x.part} data-private-earn="add">
      <PrivacyBand action="return" />
      <div className={x.line}>
        <span className={e.note} data-tone="plain">
          {blurred ? w.addSeenRest : w.addSeen}
        </span>
        <Info label={w.addLabel}>
          <span className={x.how}>
            <span>{w.addHow1}</span>
            <span>{w.addHow2}</span>
            <span>{w.addHow3}</span>
            <span>{w.addSigns}</span>
          </span>
        </Info>
      </div>
      <PocketLine off={w.offLine} banded />
      {said && (!end || end.kind === 'done' || end.kind === 'nothing') ? (
        <p className={e.note} data-tone={plan?.kind === 'go' ? 'plain' : 'warn'} data-private-earn-out="">
          {said}
        </p>
      ) : null}
      {end ? <EndLine end={end} name={name} /> : null}
    </div>
  );
}

/**
 * A position's fees, or the whole position, back into the private balance: the band for the way in (all
 * four seen), its one line and «i», and — once the pool paid — where each coin went. The button is the ticket's own.
 */
export function PrivateBackPart({ position, name, band = true, shown }: { position: Pick<PositionView, 'address'>; name: CoinName; band?: boolean; shown?: EarnEnd | null }) {
  const w = useWords(PRIVATE_EARN);
  useFollow();
  // «the rest isn't seen» is said only once a private transfer has blurred the balance.
  const blurred = useSeenNow((st) => st.balance) === 'blurred';
  const owner = useWallet((st) => st.connection?.address ?? null);
  const live = usePrivateEarn((st) => (st.on === position.address && st.flow !== 'add' && st.owner === owner ? st.end : null));
  const end = shown === undefined ? live : shown;
  const step = usePrivateEarn((st) => (st.on === position.address ? st.step : null));
  const label = usePrivateLabel('');
  return (
    <div className={x.part} data-private-earn="back">
      {band ? (
        <>
          <PrivacyBand action="hide" />
          <div className={x.line}>
            <span className={e.note} data-tone="plain">
              {blurred ? w.backSeenRest : w.backSeen}
            </span>
            <Info label={w.backLabel}>
              <span className={x.how}>
                <span>{w.backHow1}</span>
                <span>{w.backHow2}</span>
                <span>{w.backSigns}</span>
              </span>
            </Info>
          </div>
          <PocketLine off={w.backOffLine} banded />
        </>
      ) : null}
      {step === 'back' && label ? (
        <p className={e.note} data-tone="plain" role="status">
          {label}
        </p>
      ) : null}
      {end ? <EndLine end={end} name={name} /> : null}
    </div>
  );
}

/** Whether a flow from the private balance runs anywhere on the screen: one at a time. */
export function usePrivateBusy(): boolean {
  return usePrivateEarn((st) => st.step !== null);
}

/** A position's two coins by mint, for the lines: the symbol the ticket shows, the places its mint said. */
export function namesOf(position: Pick<PositionView, 'x' | 'y'>, places: (mint: string) => number | null = placesOf): CoinName {
  return (mint) => {
    const side = position.x.mint === mint ? position.x : position.y.mint === mint ? position.y : null;
    const at = side ? places(side.mint) : null;
    return side && at !== null ? { symbol: side.symbol, decimals: at } : null;
  };
}

/** SOL in the private balance now; null — not read (or not open). */
export function usePrivateSol(): bigint | null {
  const held = usePrivate((st) => st.held);
  return held ? (held.find((h) => h.mint === RING_SOL)?.amount ?? 0n) : null;
}

/** How an add from the private balance would go now, for the ticket's line and its button. `chain` — the pool's network. */
export function usePrivateAddPlan(on: boolean, lamports: bigint | null, walletSol: bigint | null, reserve: bigint, chain: string = POOL_CHAIN): AddPlan | null {
  const privateSol = usePrivateSol();
  if (!on) return null;
  return addPlan({ lamports, privateSol, walletSol, reserve, poolChain: chain, ringChain: PRIVATE_CHAIN });
}

/** A pier of DLMM Pro's two coins by mint, for the lines: the symbol and the places the engine's list says. */
export function proNamesOf(pier: Readonly<{ x: Readonly<{ mint: string; symbol: string; decimals: number }>; y: Readonly<{ mint: string; symbol: string; decimals: number }> }>): CoinName {
  return (mint) => {
    const side = pier.x.mint === mint ? pier.x : pier.y.mint === mint ? pier.y : null;
    return side ? { symbol: side.symbol, decimals: side.decimals } : null;
  };
}

/** How the last add from the private balance into this pool ended, under the pool's own outcome card. */
export function PrivateAddEnd({ pool }: { pool: string }) {
  const on = usePrivateEarnOn();
  const owner = useWallet((st) => st.connection?.address ?? null);
  const end = usePrivateEarn((st) => (st.on === pool && st.flow === 'add' && st.owner === owner ? st.end : null));
  useFollow(on);
  return on && end ? <EndLine end={end} name={NO_NAME} /> : null;
}
const NO_NAME: CoinName = () => null;
