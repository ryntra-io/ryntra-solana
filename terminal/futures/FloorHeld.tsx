'use client';

import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { marketHref } from '@/terminal/predict/model';
import { QuietLink } from '@/terminal/ui';
import type { HeldFloor } from './chart-floor';
import { CHART_FLOOR } from './chart-floor-words';
import { perpPrice } from './figures';
import { endText } from './hedge/FloorPanel';
import x from './chart-floor.module.css';

/**
 * An open position's floor: its line and the moment its market ends — the price, at the market's tick, and the clock,
 * as the ticket writes them — and the way to the bet's market. It stays after the end while the wallet holds the side:
 * the bet's result and its collection are on that page.
 */
export function FloorHeld({ floor, tick, card = false }: { floor: HeldFloor | null; tick: number | null; card?: boolean }) {
  const w = useWords(CHART_FLOOR);
  const lang = useLang();
  if (!floor) return null;
  const price = perpPrice(floor.line, tick, lang);
  const said = floor.endMs !== null ? w.held(price, endText(floor.endMs, lang)) : w.heldPlain(price);
  return (
    <span className={x.held} data-floor-held="" data-floor-live={floor.live ? '' : undefined} data-card={card ? '' : undefined}>
      <QuietLink href={marketHref('pm-amm', floor.event)} size="s" label={w.heldLabel(said)} className={x.heldLink}>
        {said}
      </QuietLink>
    </span>
  );
}
