'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { inDollars } from '@/terminal/predict/explain/Explain';
import { poolOf } from '@/terminal/predict/explain/model';
import { usePublicPool } from '@/terminal/predict/explain/useExplain';
import { useMarkets } from '@/terminal/predict/useShelf';
import { Icon, Info, Switch } from '@/terminal/ui';
import { perpPrice } from '@/terminal/futures/figures';
import { floorPick, floorQuote, floorTokens, rawUp } from './floor';
import { useFloor, type FloorPlan } from './floor-store';
import { Hedge, type HedgeTicket } from './Hedge';
import { perpLeg, perpLegOpen, scenariosOf, type BetLeg } from './model';
import { PayoffChart } from './PayoffChart';
import { usePayoff } from './payoff-store';
import { Scenarios } from './Scenarios';
import { FLOOR } from './words';
import h from './hedge.module.css';

/** Dollars as English writes them, two places: «$4.21». The line is put in the language's digits once, whole. */
const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** When the market ends, as a clock — «16:00», with the day when it is not today: «16:00, 8 Dec». */
export function endText(endMs: number, lang: 'en' | 'uk', nowMs = Date.now()): string {
  const locale = lang === 'uk' ? 'uk-UA' : 'en-GB';
  const end = new Date(endMs);
  const clock = end.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (end.toDateString() === new Date(nowMs).toDateString()) return clock;
  return `${clock}, ${end.toLocaleDateString(locale, { day: 'numeric', month: 'short' })}`;
}

/** The share a fraction is, one place, signed: «+3.2%». */
const shiftText = (shift: number) => `${shift >= 0 ? '+' : '−'}${(Math.abs(shift) * 100).toFixed(1)}%`;

export type FloorTicket = HedgeTicket &
  Readonly<{
    /** A market order only: a resting order opens no position to set a floor under yet. */
    market: boolean;
    /** The wallet's USDC, micro; null — not read. The bet and the perp's margin from the wallet must both fit. */
    walletMicro: bigint | null;
    /** The margin the order brings from the wallet in the same signature, micro; null — none. */
    depositMicro: bigint | null;
    /**
     * The ticket's estimate of the liquidation from the leverage and the market's margin rule, while Phoenix's own figure
     * (`liquidation`) has not come — without a wallet it never does. Drawn with «≈»; null — none to name.
     */
    liquidationApprox?: number | null;
    busy: boolean;
  }>;

/**
 * «With a floor» on the futures ticket: where a live pm-AMM market on the coin has its line on the position's
 * losing side, one switch turns the ticket's action into the perp and the bet that pays past that line when the market
 * ends — the bet's tokens `c × Q × |E − K|`, its stake from the pool's curve now. On, the two honest lines stand before
 * any signature: it pays on the price at the end, not on the path, and how far the stake moves the bet's price. The
 * table sets the perp alone beside the perp with its floor. No such market — «Cover with a bet», as before.
 */
export function Floor(props: FloorTicket) {
  const { symbol, position, sizeUsd, entry, stop, liquidation, target, entryRate, exitRate, builderBps, closeBps, tickUsd, mark, market, walletMicro, depositMicro, busy, liquidationApprox = null } = props;
  const w = useWords(FLOOR);
  const lang = useLang();
  const tableId = useId();
  const [open, setOpen] = useState(false);
  const on = useFloor((st) => st.on);
  const setOn = useFloor((st) => st.setOn);
  const setPlan = useFloor((st) => st.setPlan);
  const markets = useMarkets('');
  const rows = markets.value?.markets ?? null;
  const want = useFloor((st) => st.want), pick = useMemo(() => (market && rows && position && mark !== null && mark > 0 ? floorPick(rows, symbol, position, mark, Date.now(), want) : null), [market, rows, symbol, position, mark, want]);
  const read = usePublicPool(pick?.market ?? null);
  const view = pick && read.value && read.value.market === pick.market ? read.value : null;
  const curve = poolOf(view);
  const coin = view?.pay ?? null;
  const decimals = coin && inDollars(coin) ? coin.decimals : null;
  const tokens = pick && position ? floorTokens(position, sizeUsd, entry, pick.line) : null;
  const quote = useMemo(() => (pick && curve && decimals !== null && tokens !== null ? floorQuote(curve, pick.side, rawUp(tokens, decimals), decimals) : null), [pick, curve, decimals, tokens]);
  const room = quote && walletMicro !== null ? quote.stake + (depositMicro ?? 0n) <= walletMicro : true;
  const plan: FloorPlan | null = useMemo(
    () => (pick && position && quote && decimals !== null && room ? { pick, symbol, position, stakeRaw: quote.stake, winsRaw: quote.wins, decimals, shift: quote.shift } : null),
    [pick, position, quote, decimals, room, symbol],
  );
  useEffect(() => setPlan(plan), [plan, setPlan]);
  useEffect(() => () => setPlan(null), [setPlan]);
  // The two legs at the market's end: the table and the payoff picture count from the same pair. Phoenix's liquidation
  // when it has come; before it (and with no wallet at all) the ticket's estimate, marked «≈».
  const guessed = liquidation === null && liquidationApprox !== null;
  const perp = useMemo(
    () => (position ? perpLeg({ position, sizeUsd, entry, stop, liquidation: guessed ? liquidationApprox : liquidation, liquidationApprox: guessed, target, entryRate, exitRate, builderBps, closeBps }) : null),
    [position, sizeUsd, entry, stop, liquidation, liquidationApprox, guessed, target, entryRate, exitRate, builderBps, closeBps],
  );
  // No exit to name — no stop and no liquidation known: the picture is still drawn, to the floor, without one.
  const drawnPerp = useMemo(
    () => perp ?? (position ? perpLegOpen({ position, sizeUsd, entry, target, entryRate, exitRate, builderBps, closeBps }) : null),
    [perp, position, sizeUsd, entry, target, entryRate, exitRate, builderBps, closeBps],
  );
  const bet: BetLeg | null = useMemo(() => {
    if (!pick || !quote || decimals === null || mark === null) return null;
    const one = 10 ** decimals;
    return { question: pick.question, side: pick.side, mark, stake: Number(quote.stake) / one, wins: Number(quote.wins) / one, approx: false };
  }, [pick, quote, decimals, mark]);
  const scenarios = useMemo(() => (perp && bet ? scenariosOf(perp, bet) : null), [perp, bet]);
  const keep = usePayoff((st) => st.keep);
  useEffect(() => {
    if (plan && drawnPerp && bet) keep(plan, { perp: drawnPerp, bet, tickUsd });
  }, [plan, drawnPerp, bet, tickUsd, keep]);

  if (!pick) return <Hedge {...props} />;
  const unit = decimals !== null ? 10 ** decimals : null;
  const side = pick.side === 'yes' ? w.yes : w.no;
  const at = endText(pick.endMs, lang);
  const floor = perpPrice(pick.line, tickUsd, lang);
  let line = w.wait;
  if (tokens !== null && curve && unit !== null) line = !quote ? w.shallow : !room ? w.noRoom : w.line(floor, at, usd(Number(quote.stake) / unit), side, usd(Number(quote.wins) / unit));
  const shown = on && open && scenarios !== null;
  // On, the picture stands under the switch and its one line says what the count line said: the line goes.
  const drawn = on && plan !== null && drawnPerp !== null && bet !== null;
  return (
    <div className={h.hedge} data-futures-floor={plan ? (on ? 'on' : 'ready') : quote && !room ? 'room' : tokens !== null && curve && !quote ? 'shallow' : 'wait'}>
      <div className={h.top}>
        <span className={h.word}>{w.word}</span>
        <Info label={w.about}>{w.info(pick.title)}</Info>
        <span className={h.go}>
          <Switch on={on && plan !== null} onChange={setOn} label={w.word} disabled={busy || plan === null} />
        </span>
      </div>
      {drawn ? null : <p className={h.line}>{digits(line, lang)}</p>}
      {on && plan ? (
        <>
          {drawn ? <PayoffChart perp={drawnPerp} bet={bet} tickUsd={tickUsd} kind="floor" at={at} /> : null}
          <p className={h.honest} data-floor-honest="">
            <span>{digits(w.byEnd(at), lang)}</span>
            <span>{digits(w.shift(shiftText(plan.shift)), lang)}</span>
          </p>
          {scenarios ? (
            <button type="button" className={h.more} aria-expanded={shown} aria-controls={shown ? tableId : undefined} onClick={() => setOpen((was) => !was)} data-floor-more="">
              {w.outcomes}
              <Icon name="chevron" size="s" />
            </button>
          ) : null}
          {shown && scenarios ? (
            <div id={tableId}>
              <Scenarios rows={scenarios} approx={false} tickUsd={tickUsd} columns="floor" liquidationApprox={Boolean(perp?.exitApprox)} />
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
