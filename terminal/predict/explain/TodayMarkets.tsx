'use client';

import Link from 'next/link';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { Panel, QuietLink, Title } from '@/terminal/ui';
import { agentChance, agentSide, callHref, todayOf } from '../calls/model';
import { useQuestion } from '../calls/parts';
import { useCallsList } from '../calls/useCalls';
import { PREDICT_PATH, inView, marketHref } from '../model';
import { useMarkets } from '../useShelf';
import { leftOf, percentOf, useSeconds } from './Explain';
import { EXPLAIN } from './words';
import x from './explain.module.css';

/** How many markets stand in the row beside the call of the day. */
const SHOWN = 4;

/**
 * «Prediction markets today» on the futures' «Today»: the agent's call of the day first, when there is one,
 * then the open markets by the soonest end — each its question, the chance of «Yes» and the time left, a tap to its
 * page. A row of doors, no action of its own: the page keeps its one amber. A read that fails, or finds nothing open,
 * draws nothing — «Today» is the futures' page.
 */
export function TodayMarkets() {
  const w = useWords(EXPLAIN);
  const lang = useLang();
  const now = useSeconds();
  const question = useQuestion();
  const markets = useMarkets('');
  const calls = useCallsList();
  const call = calls.value && calls.value !== 'gone' ? todayOf(calls.value.calls, now) : null;
  const rows = markets.value ? inView(markets.value.markets, 'ending').slice(0, call ? SHOWN - 1 : SHOWN) : [];
  if (!markets.value && markets.status === 'reading') return <span className={x.todayBone} role="status" aria-busy="true" aria-label={w.todayTitle} />;
  if (!call && rows.length === 0) return null;
  const left = (endMs: number | null) => (endMs === null ? null : leftOf(endMs / 1000 - now, w));
  return (
    <Panel gap={12} label={w.todayTitle}>
      <div className={x.todayHead}>
        <Title as="h3">{w.todayTitle}</Title>
        <QuietLink size="s" href={PREDICT_PATH}>
          {w.todayAll}
        </QuietLink>
      </div>
      <div className={x.today} data-today-markets="">
        {call ? (
          <Link className={x.door} href={callHref(call.n)} data-today-call="">
            <span className={x.doorKick}>{digits(w.callOfDay(String(call.n)), lang)}</span>
            <span className={x.doorQuestion}>{question(call)}</span>
            <span className={x.doorFoot}>
              <span>{digits(w.agentAt(agentSide(call) === 'yes' ? w.yes : w.no, percentOf(agentChance(call))), lang)}</span>
              <span>{digits(left(call.at * 1000) ?? '', lang)}</span>
            </span>
          </Link>
        ) : null}
        {rows.map((row) => {
          const yes = row.summary.leading.find((o) => o.label === 'Yes')?.probability ?? row.summary.leading[0]?.probability ?? null;
          return (
            <Link key={`${row.provider}:${row.summary.id}`} className={x.door} href={marketHref(row.provider, row.summary.id)}>
              <span className={x.doorQuestion}>{row.summary.title}</span>
              <span className={x.doorFoot}>
                <span>{yes === null ? w.none : digits(w.yesAt(percentOf(yes)), lang)}</span>
                <span>{digits(left(row.summary.endDate ? Date.parse(row.summary.endDate) : null) ?? '', lang)}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </Panel>
  );
}
