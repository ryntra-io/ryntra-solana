'use client';

import { useId, useState } from 'react';
import { useLang } from '@/city/lib/i18n/lang';
import { ExplainBox, ExplainButton } from '@/terminal/coin/parts';
import { Kick } from '@/terminal/ui';
import { usdShort } from './usd';
import { stockRiskOf, stockThreshold, type StockOffer, type StockRisk } from './stock-view';
import type { LaunchModel } from './useLaunchModel';
import l from './launch.module.css';

/** The line said for each of the issuer's powers and the exchange's hours, in the order `stockRiskOf` weighs them. */
function riskWords(w: LaunchModel['w'], risk: StockRisk, issuer: string): string {
  switch (risk) {
    case 'paused':
      return w.stockRiskPaused(issuer);
    case 'take':
      return w.stockRiskTake(issuer);
    case 'pause':
      return w.stockRiskPause(issuer);
    case 'freeze':
      return w.stockRiskFreeze(issuer);
    case 'hook':
      return w.stockRiskHook(issuer);
    case 'closed':
      return w.stockRiskClosed;
    case 'unknown':
      return w.stockRiskUnknown;
  }
}

/** Every line of the stock's risk, for «i»: the issuer's powers the mint states and the exchange's hours. */
function allRisks(w: LaunchModel['w'], offer: StockOffer): readonly string[] {
  const honesty = offer.honesty;
  if (!honesty) return [];
  const issuer = honesty.issuer.label;
  const lines: string[] = honesty.paused ? [w.stockRiskPaused(issuer)] : [];
  const codes: Readonly<Record<string, StockRisk>> = { ISSUER_CAN_TAKE: 'take', ISSUER_CAN_PAUSE: 'pause', ISSUER_CAN_FREEZE: 'freeze', ISSUER_CAN_SET_HOOK: 'hook', EXCHANGE_CLOSED: 'closed', EXCHANGE_UNKNOWN: 'unknown' };
  for (const code of honesty.risks) {
    const risk = codes[code];
    if (risk) lines.push(riskWords(w, risk, issuer));
  }
  return lines;
}

/**
 * «Paired with a stock»: the stocks the engine offers now as one row of choices, the curve's size in the
 * picked stock's own units with its dollars beside, and one line of the gravest thing the stock's issuer can do — the
 * rest behind «i». A tap picks; nothing here builds or signs: the press hands the stock to the city's flow, which reads
 * the pair's bytes and the coin's back before the wallet sees either.
 */
export function StockPair({ m, disabled }: { m: LaunchModel; disabled: boolean }) {
  const { w } = m;
  useLang();
  const id = useId();
  const [open, setOpen] = useState(false);
  const chosen = m.stock;
  const risk = stockRiskOf(chosen);
  const threshold = stockThreshold(chosen);
  const issuer = chosen?.honesty?.issuer.label ?? '';
  return (
    <div className={l.block} data-launch-stock={chosen?.symbol ?? ''}>
      <div className={l.ladder}>
        <Kick className={l.grow}>{w.stockPick}</Kick>
        <ExplainButton label={w.stockInfo} open={open} controls={id} onToggle={() => setOpen((was) => !was)} />
      </div>
      <div className={l.openChips} role="radiogroup" aria-label={w.stockPick}>
        {m.stocks.map((offer) => (
          <button key={offer.mint} type="button" role="radio" aria-checked={chosen?.mint === offer.mint} className={l.openChip} disabled={disabled} onClick={() => m.chooseStock(offer.mint)}>
            {offer.symbol}
          </button>
        ))}
      </div>
      {threshold ? (
        <div className={l.earlyTimes} data-launch-stock-threshold="">
          <span className={l.term}>
            <span>{w.stockMoves}</span>
            <b>{threshold.units}</b>
          </span>
          <span className={l.term}>
            <span>{w.stockIssuer}</span>
            <b>{issuer || '—'}</b>
          </span>
        </div>
      ) : null}
      {risk ? (
        <p className={l.stockRisk} role="status" data-launch-stock-risk={risk}>
          {riskWords(w, risk, issuer)}
        </p>
      ) : null}
      {open && chosen ? (
        <ExplainBox id={id}>
          <span className={l.explainRows}>
            <span className={l.explainRow}>
              <b>{w.how}</b>
              <span>{w.stockHow(chosen.symbol, threshold?.units ?? chosen.symbol)}</span>
              {threshold ? <span>{w.stockAbout(usdShort(threshold.usd))}</span> : null}
            </span>
            <span className={l.explainRow}>
              <b>{w.stockRisks}</b>
              {allRisks(w, chosen).map((line) => (
                <span key={line}>{line}</span>
              ))}
            </span>
          </span>
        </ExplainBox>
      ) : null}
    </div>
  );
}
