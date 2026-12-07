'use client';

import { useRouter } from 'next/navigation';
import { useWords } from '@/city/lib/i18n/dict';
import { Tabs } from '@/terminal/ui';
import { useWhere } from './frame';
import { TRADE_IDS, tradeAt, tradeHref, tradeOn, type TradeId } from './phone-tabs';
import { PHONE_TAB_WORDS, SHELL } from './words';
import s from './shell.module.css';

/**
 * Trade on a phone: Swap · Spot · Perps · Predictions · Stocks over the screens that already are,
 * each at its own address — a choice opens that screen, and the Trade tab opens the one chosen last. It stands on Trade's
 * screens only, and only on a phone: a desk has the rail.
 */
export function TradeSwitch() {
  const { view, pathname } = useWhere();
  const router = useRouter();
  const names = useWords(PHONE_TAB_WORDS);
  const w = useWords(SHELL);
  const here = view === 'live' ? tradeAt(pathname) : null;
  if (!here) return null;
  const items = TRADE_IDS.filter((id) => tradeOn(id)).map((id) => ({ id, label: names[id] }));
  if (items.length < 2) return null;
  return (
    <div className={s.tradeSwitch} data-terminal="trade-switch">
      <Tabs<TradeId> items={items} value={here} label={w.trade} className={s.tradeTabs} onChange={(id) => id !== here && router.push(tradeHref(id))} />
    </div>
  );
}
