'use client';

import { symbolKey } from '@/lib/phoenix/market-data';
import type { Pending } from '@/city/lib/exchange/store';
import { useWallet } from '@/city/lib/trade/wallet';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { perpPrice } from '@/terminal/futures/figures';
import { useUnits } from '@/terminal/futures/useUnits';
import { Quiet } from '@/terminal/ui';
import { Rows } from '@/terminal/coin/parts';
import { endText } from './FloorPanel';
import { useFloor } from './floor-store';
import { betAsBuilt, builtPayoutUsd } from './payoff';
import { PayoffChart } from './PayoffChart';
import { usePayoffOf } from './payoff-store';
import { FLOOR } from './words';
import h from './hedge.module.css';
import s from '@/terminal/coin/ticket.module.css';

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const shiftText = (shift: number) => `${shift >= 0 ? '+' : '−'}${(Math.abs(shift) * 100).toFixed(1)}%`;

/**
 * The floor of the Review on screen: whether one is armed for this very open, and where it stands.
 * `goes` — the tap sends the perp and the bet under one approval; `unbuilt` — the bet could not be built and the perp goes
 * alone, as a plain perp; `building` — the bet's ticket is still being built and checked.
 */
export function useFloorHere(pending: Pending) {
  const armed = useFloor((st) => st.armed);
  const stage = useFloor((st) => st.stage);
  const mine = Boolean(armed && pending.kind === 'order' && pending.intent.kind === 'open' && armed.owner === pending.owner && symbolKey(armed.plan.symbol) === symbolKey(pending.review.symbol));
  const unbuilt = mine && stage === 'unbuilt';
  return {
    shown: mine,
    stage: mine ? stage : null,
    goes: mine && !unbuilt,
    unbuilt,
    building: mine && stage === 'building',
    busy: mine && (stage === 'signing' || stage === 'sending'),
  };
}

/** The floor on the Review: the line and its moment, the bet and what it pays, and the two honest lines before the signature. */
export function FloorReview() {
  const w = useWords(FLOOR);
  const lang = useLang();
  const armed = useFloor((st) => st.armed);
  const stage = useFloor((st) => st.stage);
  const unit = useUnits()(armed?.plan.symbol ?? 'SOL');
  const kept = usePayoffOf(armed?.plan ?? null);
  if (!armed) return null;
  const { plan } = armed;
  const at = endText(plan.pick.endMs, lang);
  const one = 10 ** plan.decimals;
  const side = plan.pick.side === 'yes' ? w.yes : w.no;
  // The payout the server's own simulation on mainnet found for these bytes, once built: the row and the picture both.
  const built = armed.ticket?.ticket.payoutMicroUsd;
  const pays = builtPayoutUsd(built) ?? Number(plan.winsRaw) / one;
  if (stage === 'unbuilt') {
    return (
      <p className={s.note} data-tone="warn" role="status" data-floor-review="unbuilt">
        {w.unbuilt}
      </p>
    );
  }
  return (
    <div className={h.reviewFloor} data-floor-review={stage ?? ''}>
      <Rows
        rows={[
          [w.title, digits(w.floorAt(perpPrice(plan.pick.line, unit.tick, lang), at), lang)],
          [w.stake, digits(w.stakeOn(usd(Number(plan.stakeRaw) / one), side), lang)],
          // The built ticket's payout; the curve's count before.
          [w.pays, digits(usd(pays), lang)],
        ]}
      />
      {/* The ticket's picture of this very floor: the same two legs, its step the payout of the row above. */}
      {kept ? <PayoffChart perp={kept.perp} bet={betAsBuilt(kept.bet, built)} tickUsd={kept.tickUsd} kind="floor" /> : null}
      <p className={h.honest} data-floor-honest="">
        <span>{digits(w.byEnd(at), lang)}</span>
        <span>{digits(w.shift(shiftText(plan.shift)), lang)}</span>
      </p>
    </div>
  );
}

/**
 * Under the perp's outcome: where the bet stands — on its way, placed, or not gone with a way to place it again; a
 * «no» in the wallet says only that nothing was sent. Nothing when no floor rode along with this open.
 */
export function FloorAfter({ owner, symbol }: { owner: string; symbol: string }) {
  const w = useWords(FLOOR);
  const armed = useFloor((st) => st.armed);
  const stage = useFloor((st) => st.stage);
  const reason = useFloor((st) => st.reason);
  const connection = useWallet((st) => st.connection);
  if (!armed || armed.owner !== owner || symbolKey(armed.plan.symbol) !== symbolKey(symbol)) return null;
  const line =
    stage === 'sending' || stage === 'signing'
      ? w.sending
      : stage === 'done'
        ? w.done
        : stage === 'unclear'
          ? w.unclear
          : stage === 'held'
            ? w.held
            : stage === 'betFailed'
              ? reason === 'cancelled'
                ? `${w.betFailed} · ${w.nothingSent}`
                : w.betFailed
              : null;
  if (!line) return null;
  const tone = stage === 'done' ? undefined : stage === 'betFailed' ? 'warn' : undefined;
  const retry = (stage === 'betFailed' || stage === 'held') && connection?.address === owner;
  return (
    <div className={h.reviewFloor} data-floor-after={stage ?? ''}>
      <p className={s.note} data-tone={tone} role="status">
        {line}
      </p>
      {retry || stage === 'sending' ? (
        <Quiet size="s" full disabled={stage === 'sending'} onClick={() => connection && void useFloor.getState().again(connection)}>
          {stage === 'sending' ? w.placing : w.again}
        </Quiet>
      ) : null}
    </div>
  );
}
