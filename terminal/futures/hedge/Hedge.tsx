'use client';

import { useId, useMemo, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { inDollars, percentOf } from '@/terminal/predict/explain/Explain';
import { buyOf, poolOf, stakeToNet } from '@/terminal/predict/explain/model';
import { usePublicPool } from '@/terminal/predict/explain/useExplain';
import { useMarkets } from '@/terminal/predict/useShelf';
import { Icon, Info, QuietLink } from '@/terminal/ui';
import { exitOf, hedgeHref, lineOf, lossOf, perpLeg, pickHedge, scenariosOf, stakeText, type BetLeg, type PerpLeg, type Position } from './model';
import { PayoffChart } from './PayoffChart';
import { Scenarios } from './Scenarios';
import { HEDGE } from './words';
import h from './hedge.module.css';

/** A dollar figure as English writes it: «$30.00». The line is put in the language's digits once, whole. */
const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The ticket's position, as the two legs count it: where it closes either way, and the market's fees. */
export type HedgeTicket = Readonly<{
  symbol: string;
  position: Position | null;
  sizeUsd: number | null;
  entry: number | null;
  /** The stop the ticket sets (the Guard's, or the person's own); null without one. */
  stop: number | null;
  /** The liquidation the engine counts for the order; null before it does. */
  liquidation: number | null;
  /** The take-profit the person typed; null without one. */
  target: number | null;
  /** Phoenix's rate on the entry (the taker's for a market order, the maker's for a resting one) and on the way out. */
  entryRate: number | null;
  exitRate: number | null;
  /** Ryntra's fee on a market entry, basis points; 0 on a resting one, null before it is read. */
  builderBps: number | null;
  /** Ryntra's fee on a close through Ryntra, basis points; null before it is read. */
  closeBps: number | null;
  tickUsd: number | null;
  mark: number | null;
}>;

/**
 * «Cover with a bet», under the Guard on the futures ticket: the open prediction market on the same coin
 * whose one side wins when the position loses, and the stake on that side whose gain — the payout less the stake itself —
 * is the loss the position can take, to its stop or to the liquidation that comes first; half of it where the pool is
 * too shallow for all, and a word that it is when not even that. «Outcomes» opens the two legs side by side at the
 * market's end. Only the count and the way to the market: «Open» carries the side, the stake, the loss and the position
 * to the market's own ticket, where the person signs the bet. No market on the coin — no row.
 */
export function Hedge({ symbol, position, sizeUsd, entry, stop, liquidation, target, entryRate, exitRate, builderBps, closeBps, tickUsd, mark }: HedgeTicket) {
  const w = useWords(HEDGE);
  const lang = useLang();
  const [open, setOpen] = useState(false);
  const tableId = useId();
  const markets = useMarkets('');
  const rows = markets.value?.markets ?? null;
  const pick = useMemo(() => (rows && mark !== null && mark > 0 ? pickHedge(rows, symbol, position ?? 'long', mark, Date.now()) : null), [rows, symbol, position, mark]);
  const read = usePublicPool(pick?.market ?? null);
  if (!pick) return null;

  const view = read.value && read.value.market === pick.market ? read.value : null;
  const curve = poolOf(view);
  const coin = view?.pay ?? null;
  const exit = position ? exitOf(position, stop, liquidation) : null;
  const loss = position ? lossOf(position, sizeUsd, entry, exit?.price ?? null) : null;
  const side = pick.side === 'yes' ? w.yes : w.no;
  let line = w.wait;
  let href: string | null = null;
  let scenarios: ReturnType<typeof scenariosOf> | null = null;
  let legs: { perp: PerpLeg; bet: BetLeg } | null = null;
  if (loss !== null && curve && coin && inDollars(coin) && mark !== null) {
    const unit = 10n ** BigInt(coin.decimals);
    const full = BigInt(Math.ceil(loss * Number(unit)));
    // The stake whose gain — its payout less the stake — is all of the loss; half of it where the pool is too shallow.
    const all = stakeToNet(curve, pick.side, full);
    const stake = all ?? stakeToNet(curve, pick.side, full / 2n);
    if (stake === null) line = w.shallow;
    else {
      const typed = stakeText(stake, coin.decimals);
      line = all !== null ? w.lineAll(`$${typed}`, side, usd(loss)) : w.line(`$${typed}`, side, percentOf(0.5), usd(loss));
      // The two legs at the market's end, with the stake as the market's ticket will hold it: rounded up to the cent.
      const paid = BigInt(typed.replace('.', '')) * 10n ** BigInt(Math.max(0, coin.decimals - 2));
      const wins = buyOf(curve, pick.side, paid)?.wins ?? null;
      const perp = position ? perpLeg({ position, sizeUsd, entry, stop, liquidation, target, entryRate, exitRate, builderBps, closeBps }) : null;
      if (perp && wins !== null && lineOf(pick.question) !== null) {
        const bet: BetLeg = { question: pick.question, side: pick.side, mark, stake: Number(paid) / Number(unit), wins: Number(wins) / Number(unit), approx: false };
        scenarios = scenariosOf(perp, bet);
        legs = { perp, bet };
      }
      href = hedgeHref(pick, typed, loss, perp, mark);
    }
  }
  const shown = open && scenarios !== null;
  return (
    <div className={h.hedge} data-futures-hedge={href ? 'ready' : line === w.shallow ? 'shallow' : 'wait'}>
      <div className={h.top}>
        <span className={h.word}>{w.word}</span>
        <Info label={w.about}>
          {`${w.text1(pick.title)} ${w.text2}`}
        </Info>
        {href ? (
          <QuietLink size="s" href={href} label={w.openLabel(pick.title)} className={h.go}>
            {w.open}
          </QuietLink>
        ) : null}
      </div>
      <p className={h.line}>{digits(line, lang)}</p>
      {scenarios ? (
        <button type="button" className={h.more} aria-expanded={shown} aria-controls={shown ? tableId : undefined} onClick={() => setOpen((was) => !was)} data-hedge-more="">
          {w.outcomes}
          <Icon name="chevron" size="s" />
        </button>
      ) : null}
      {shown && scenarios ? (
        <div id={tableId}>
          {legs ? <PayoffChart perp={legs.perp} bet={legs.bet} tickUsd={tickUsd} kind="bet" /> : null}
          <Scenarios rows={scenarios} approx={false} tickUsd={tickUsd} />
        </div>
      ) : null}
    </div>
  );
}
