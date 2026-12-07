'use client';

import { useEffect, useMemo, useState } from 'react';
import type { ShelfSummary } from '@/lib/predictions/shelf/types';
import { ladderLines, type LadderLine } from './model';

/** How long the ladder's clock waits at most before it reads the time again, ms. */
const LOOK_MS = 60_000;

/**
 * The day's ladder of the list as the shelf draws it now: read again the moment a row's end passes, and at least once a
 * minute, so a market past its end leaves its row and goes back to the list. Nothing while `on` is false.
 */
export function useDayLadder(rows: readonly ShelfSummary[], on: boolean): readonly LadderLine[] {
  const [now, setNow] = useState(() => Date.now());
  const lines = useMemo(() => (on ? ladderLines(rows, now) : []), [rows, on, now]);
  const next = lines.length > 0 ? Math.min(...lines.map((line) => line.endsAt)) : null;
  useEffect(() => {
    if (!on) return;
    const wait = next === null ? LOOK_MS : Math.min(Math.max(next - Date.now() + 250, 0), LOOK_MS);
    const timer = window.setTimeout(() => setNow(Date.now()), wait);
    return () => window.clearTimeout(timer);
  }, [on, next, now]);
  return lines;
}
