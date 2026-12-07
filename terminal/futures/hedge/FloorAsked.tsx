'use client';

import { useEffect, useMemo } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { useMarkets } from '@/terminal/predict/useShelf';
import { symbolKey } from '@/lib/phoenix/market-data';
import { floorPick } from './floor';
import { useFloor } from './floor-store';
import { SAY_FLOOR } from './link-words';
import s from '@/terminal/coin/ticket.module.css';

/**
 * The floor a sentence or an address asked for, on the ticket of its market: where no open pm-AMM market stands on the
 * position's losing side now, the switch goes off and one quiet line says so — the ticket stays filled, a perp alone.
 * Not an error: the person reads and presses as with any ticket. The markets are read only while a floor is asked here.
 */
export function FloorAsked({ symbol, position, mark, market }: { symbol: string; position: 'long' | 'short' | null; mark: number | null; market: boolean }) {
  const w = useWords(SAY_FLOOR);
  const asked = useFloor((st) => (st.asked && symbolKey(st.asked.symbol) === symbolKey(symbol) ? st.asked : null));
  const read = useMarkets(asked ? '' : null);
  const want = useFloor((st) => st.want);
  const rows = read.value?.markets ?? null;
  const known = rows !== null && position !== null && mark !== null && mark > 0;
  const none = useMemo(() => known && market && floorPick(rows, symbol, position, mark, Date.now(), want) === null, [known, market, rows, symbol, position, mark, want]);
  const missing = asked !== null && (none || (read.status === 'failed' && rows === null));
  useEffect(() => {
    if (missing) useFloor.getState().setOn(false);
  }, [missing]);
  if (!missing) return null;
  return (
    <p className={s.note} role="status" data-floor-asked="none">
      {w.none}
    </p>
  );
}
