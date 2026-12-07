'use client';

import { useEffect, useMemo, useState } from 'react';
import { bookStale, depthView, type DepthRow } from '@/city/lib/exchange/depth';
import { plainPrice } from '@/city/lib/exchange/format';
import { currentMarket, useExchange } from '@/city/lib/exchange/store';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { symbolKey } from '@/lib/phoenix/market-data';
import { Tabs } from '@/terminal/ui';
import { tapePrice } from '@/terminal/coin/tape-view';
import { EX } from '@/city/components/exchange/words';
import { amountText } from './figures';
import { FUT } from './words';
import t from '@/terminal/coin/tape.module.css';
import f from './futures.module.css';

/** The rows a side of the book shows on a desk; a phone's view shows the same. */
const ROWS = 14;

/** A clock that moves every few seconds, so a book read long ago says it is late without a new read. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/**
 * The narrow column beside the chart: Phoenix's order book of the open market, as the Exchange read it (`depth.ts`) —
 * the asks above, the bids below, each level's size and the running total, the depth as a bar behind it, and between
 * them the mark and the spread. A tap on a level puts its price into a limit order on the ticket (`onLevel` brings a
 * phone's ticket forward).
 */
export function FuturesBook({ onLevel, head = true }: { onLevel?: () => void; head?: boolean }) {
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  const draftType = useExchange((st) => st.draft.type);
  const symbol = useExchange((st) => st.symbol);
  const read = useExchange((st) => st.book);
  const market = useExchange((st) => currentMarket(st));
  const setDraft = useExchange((st) => st.setDraft);
  const now = useNow(5_000);
  const view = useMemo(() => depthView(read.value, symbol, ROWS), [read.value, symbol]);
  const empty = view.asks.length === 0 && view.bids.length === 0;
  const late = bookStale(read, now);
  const name = market?.symbol ?? symbol ?? '';

  const title = head ? (
    <div className={t.head}>
      <Tabs bare label={fw.book} value="book" onChange={() => {}} items={[{ id: 'book', label: fw.book }]} />
      {late && !empty ? <span className={f.late}>{fw.bookDelayed}</span> : null}
    </div>
  ) : null;

  if (empty) {
    const answered = read.status === 'ready' && read.value && symbol && symbolKey(read.value.symbol) === symbolKey(symbol);
    return (
      <div className={t.tape}>
        {title}
        <p className={t.line} role="status" aria-busy={!answered && read.status !== 'failed' ? true : undefined}>
          {read.status === 'failed' ? fw.marketsSilent : answered ? w.bookEmpty : <span className={t.shimmer} />}
        </p>
      </div>
    );
  }

  const row = (r: DepthRow, side: 'ask' | 'bid') => (
    <li key={`${side}${r.price}`}>
      <button
        type="button"
        className={`${t.depthRow} ${f.level}`}
        data-side={side}
        style={{ ['--share' as string]: `${Math.round(r.depth * 100)}%` }}
        aria-label={
          draftType === 'scale'
            ? fw.scaleBookLevel(side === 'ask', tapePrice(r.price, lang), `${amountText(r.size, lang)} ${name}`)
            : w.levelOf(side === 'ask', tapePrice(r.price, lang), `${amountText(r.size, lang)} ${name}`)
        }
        onClick={() => {
          const picked = plainPrice(r.price);
          const cur = useExchange.getState().draft;
          if (cur.type === 'scale') {
            if (cur.scaleFrom.trim() && cur.scaleTo.trim()) {
              setDraft({ scaleFrom: picked, scaleTo: '' });
            } else if (!cur.scaleFrom.trim()) {
              setDraft({ scaleFrom: picked });
            } else {
              setDraft({ scaleTo: picked });
            }
          } else {
            setDraft({ type: 'limit', price: picked });
          }
          onLevel?.();
        }}
      >
        <span className={t.price}>{tapePrice(r.price, lang)}</span>
        <span className={t.size}>{amountText(r.size, lang)}</span>
        <span className={t.total}>{amountText(r.total, lang)}</span>
      </button>
    </li>
  );
  const spread = view.spreadPercent !== null ? `${amountText(view.spreadPercent, lang, 3)}%` : null;
  return (
    <div className={t.tape}>
      {title}
      <div className={t.cols} aria-hidden="true">
        <span>{w.price}</span>
        <span>{fw.size}</span>
        <span>{fw.total}</span>
      </div>
      <div className={`${t.book} ${f.bookFit}`} aria-label={w.orderBookOf(name)}>
        <ol className={t.asks}>{[...view.asks].reverse().map((r) => row(r, 'ask'))}</ol>
        <p className={t.mid}>
          <b>{market?.markPrice != null ? tapePrice(market.markPrice, lang) : '—'}</b>
          {spread ? <span>{`${w.spread} ${spread}`}</span> : null}
        </p>
        <ol className={t.bids}>{view.bids.map((r) => row(r, 'bid'))}</ol>
      </div>
    </div>
  );
}
