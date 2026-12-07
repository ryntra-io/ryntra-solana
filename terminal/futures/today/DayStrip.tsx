'use client';

import { useWords } from '@/city/lib/i18n/dict';
import { CoinLogo, Kick, QuietLink } from '@/terminal/ui';
import { futuresHref, marketLogo } from '../market';
import { useDayList } from './day-list';
import { TODAY } from './words';
import t from './today.module.css';

/** The day's list as a strip: each market one tap from its desk. Nothing pinned — nothing drawn. */
export function DayStrip() {
  const w = useWords(TODAY);
  const { symbols } = useDayList();
  if (symbols.length === 0) return null;
  return (
    <nav className={t.strip} aria-label={w.dayStrip} data-day-strip="">
      <Kick>{w.forToday}</Kick>
      {symbols.map((symbol) => (
        <QuietLink key={symbol} href={futuresHref(symbol)} size="s" className={t.stripItem}>
          <CoinLogo src={marketLogo(symbol)} symbol={symbol} size="s" />
          <span>{symbol}</span>
        </QuietLink>
      ))}
    </nav>
  );
}
