'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { marketFacts, marketMatchesText, marketRows, STATE_WORDS } from '@/city/lib/exchange/markets';
import { currentMarket, LOCKED, useExchange } from '@/city/lib/exchange/store';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { dayChange, tickUsd, type FuturesMarket } from '@/lib/phoenix/market-data';
import { useDismiss } from '@/terminal/shell/useDismiss';
import { CoinLogo, Icon, Info, Search, Tabs, changeText, changeTone, cx, usdText } from '@/terminal/ui';
import { EX } from '@/city/components/exchange/words';
import { countdown, leverageText, percentText, perpPrice } from './figures';
import { futuresHref, marketLogo } from './market';
import { FUT } from './words';
import u from '@/terminal/coin/coin.module.css';
import h from '@/terminal/coin/head.module.css';
import f from './futures.module.css';

type Group = 'all' | 'crypto' | 'rwa';

/** The most rows the picker draws of one list. */
const PICK_ROWS = 60;

/** A clock for the funding's countdown: once a second while the head is on screen. */
function useSecond(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The head of the Futures desk, as the Spot's head stands: the market with its logo is a picker — every market Phoenix
 * lists, a search and two groups — then its mark price and the day's move, and the figures a perpetual's trader reads
 * first: the funding for the hour with the time to the next, the day's volume, the open interest and the highest
 * leverage. The index price, who pays the funding and when Phoenix was read stand behind one «i». Every figure is
 * Phoenix's, through the engine. On a desk the shelf's switch between its views stands at the row's right end (`views`).
 */
export function FuturesHead({ views, reset }: { views?: ReactNode; reset?: ReactNode } = {}) {
  const fw = useWords(FUT);
  const w = useWords(EX);
  const lang = useLang();
  const market = useExchange((st) => currentMarket(st));
  const symbol = useExchange((st) => st.symbol);
  const funding = useExchange((st) => st.funding.value);
  const markets = useExchange((st) => st.markets);
  const phase = useExchange((st) => st.phase);
  const now = useSecond();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(open, box, () => setOpen(false));
  const name = market?.symbol ?? symbol ?? '';
  const facts = market ? marketFacts(market, funding) : null;
  const tick = market ? tickUsd(market) : null;
  const change = facts?.changePercent ?? null;
  const next = market?.nextFundingAt ?? null;
  const left = countdown(next, now, lang);
  const oi = market?.openInterestUnits != null && market.markPrice != null ? market.openInterestUnits * market.markPrice : null;
  const payer = facts?.funding?.payer === 'long' ? w.longsPay : facts?.funding?.payer === 'short' ? w.shortsPay : null;
  const own: [string, string, ('up' | 'down' | undefined)?][] = [
    [fw.fundingFor(digits(String(Math.max(1, Math.round((facts?.funding?.periodSeconds ?? market?.fundingIntervalSeconds ?? 3600) / 3600))), lang)), facts?.funding ? `${percentText(facts.funding.ratePercent, lang, 4, true)}${left ? ` · ${left}` : ''}` : '—', facts?.funding ? (facts.funding.ratePercent > 0 ? 'down' : facts.funding.ratePercent < 0 ? 'up' : undefined) : undefined],
    [fw.vol24, market?.dayVolumeUsd != null ? usdText(market.dayVolumeUsd, lang) : '—'],
    [fw.openInterest, oi !== null ? usdText(oi, lang) : '—'],
    [fw.maxLev, leverageText(market?.maxLeverage, lang)],
  ];
  return (
    <div className={h.box}>
      <div className={h.head}>
        <div className={cx(h.anchor, h.pickAnchor)} ref={box}>
          <button type="button" className={u.pickBtn} aria-haspopup="dialog" aria-expanded={open} aria-label={`${w.perp(name)} — ${fw.chooseMarket}`} disabled={LOCKED.has(phase)} onClick={() => setOpen((was) => !was)}>
            <CoinLogo src={marketLogo(name)} symbol={name} size="l" />
            <span className={h.names}>
              <span className={h.symRow}>
                <b className={h.sym}>{name ? w.perp(name) : fw.title}</b>
                <Icon name="chevron" size="s" />
              </span>
              <span className={h.name}>{market?.name ?? ''}</span>
            </span>
          </button>
          {open ? <Picker current={name} markets={markets.value?.markets ?? []} onClose={() => setOpen(false)} /> : null}
        </div>
        <div className={h.quote}>
          <b className={h.price}>{perpPrice(facts?.mark, tick, lang)}</b>
          {change !== null ? (
            <span className={h.change} data-tone={changeTone(change)}>
              {changeText(change, lang)}
            </span>
          ) : null}
        </div>
        <dl className={h.figures}>
          {own.map(([label, value, tone]) => (
            <div key={label} className={h.figure}>
              <dt>{label}</dt>
              <dd className={tone ? f[tone] : undefined}>{value}</dd>
            </div>
          ))}
        </dl>
        {facts && !facts.tradable ? <span className={f.state}>{STATE_WORDS[facts.state]}</span> : null}
        {markets.status === 'failed' ? <span className={f.state}>{w.delayed}</span> : null}
        <span className={h.grow} />
        {reset}
        {views}
        {facts ? (
          <Info label={fw.marketInfo}>
            <span className={f.infoRows}>
              <span>
                {fw.indexPrice} <b>{perpPrice(facts.index, tick, lang)}</b>
              </span>
              <span>
                {fw.markPrice} <b>{perpPrice(facts.mark, tick, lang)}</b>
              </span>
              {payer ? <span>{payer}</span> : null}
              {markets.at ? <span>{fw.readAt(new Date(markets.at).toLocaleTimeString(lang === 'uk' ? 'uk-UA' : 'en-GB'))}</span> : null}
            </span>
          </Info>
        ) : null}
      </div>
    </div>
  );
}

/** The picker: a search over Phoenix's markets and two groups; a tap opens the market in place. */
function Picker({ current, markets, onClose }: { current: string; markets: readonly FuturesMarket[]; onClose: () => void }) {
  const fw = useWords(FUT);
  const w = useWords(EX);
  const lang = useLang();
  const router = useRouter();
  const [group, setGroup] = useState<Group>('all');
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const listBox = useRef<HTMLOListElement>(null);
  useEffect(() => {
    wrap.current?.querySelector('input')?.focus();
  }, []);
  const typed = query.trim();
  const rows = useMemo(() => {
    const listed = marketRows(markets).filter((market) => group === 'all' || (group === 'crypto' ? market.group === 'crypto' : market.group !== 'crypto'));
    return (typed ? listed.filter((market) => marketMatchesText(market, typed)) : listed).slice(0, PICK_ROWS);
  }, [markets, group, typed]);
  useEffect(() => setAt(0), [group, typed]);
  useEffect(() => {
    listBox.current?.querySelector(`[data-at="${at}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  const go = (symbol: string) => {
    onClose();
    if (symbol !== current) router.replace(futuresHref(symbol), { scroll: false });
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (!(event.target instanceof HTMLInputElement)) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setAt((n) => Math.min(rows.length - 1, n + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setAt((n) => Math.max(0, n - 1));
    } else if (event.key === 'Enter' && rows[at]) {
      event.preventDefault();
      go(rows[at]!.symbol);
    }
  };
  return (
    <div className={h.picker} role="dialog" aria-label={fw.chooseMarket} ref={wrap} onKeyDown={key}>
      <div className={h.pickTop}>
        <Search value={query} onChange={setQuery} placeholder={fw.search} />
        {typed ? null : (
          <Tabs
            bare
            label={fw.chooseMarket}
            value={group}
            onChange={setGroup}
            className={h.kinds}
            items={[
              { id: 'all', label: fw.all },
              { id: 'crypto', label: fw.crypto },
              { id: 'rwa', label: fw.rwa },
            ]}
          />
        )}
      </div>
      <ol className={h.pickList} ref={listBox} role="listbox" aria-label={fw.chooseMarket}>
        {rows.map((market, i) => {
          const change = dayChange(market);
          return (
            <li key={market.symbol} role="option" aria-selected={i === at} data-at={i}>
              <button type="button" className={cx(h.pickRow, market.symbol === current && h.pickHere)} onClick={() => go(market.symbol)} onMouseEnter={() => setAt(i)} tabIndex={-1}>
                <CoinLogo src={marketLogo(market.symbol)} symbol={market.symbol} size="m" eager />
                <span className={h.pickName}>
                  <b>{w.perp(market.symbol)}</b>
                  <span>{fw.upTo(leverageText(market.maxLeverage, lang))}</span>
                </span>
                <span className={h.pickNum}>
                  <b>{perpPrice(market.markPrice, tickUsd(market), lang)}</b>
                  {change !== null ? (
                    <span className={h.change} data-tone={changeTone(change * 100)}>
                      {changeText(change * 100, lang)}
                    </span>
                  ) : null}
                </span>
                <span className={h.pickNum}>
                  <b>{market.dayVolumeUsd != null ? usdText(market.dayVolumeUsd, lang) : ''}</b>
                  <span>{market.name}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {!rows.length ? (
        <p className={h.pickLine} role="status">
          {markets.length ? fw.noMarket : fw.marketsSilent}
        </p>
      ) : null}
    </div>
  );
}
