'use client';

import { useEffect, useState } from 'react';
import type { Reading } from '@/lib/futures-brief/reading';
import { readingHref } from './state';

/**
 * The day's analysis in words: the shared reading for a round and a language, when the model wrote one that passed its
 * check. Asked once there are candidates (`at` — the round's own time; null — nothing to read for).
 */
export function useReading(at: number | null, lang: 'en' | 'uk'): Reading | null {
  const [reading, setReading] = useState<Reading | null>(null);
  useEffect(() => {
    if (at === null) return;
    let gone = false;
    void fetch(readingHref(at, lang))
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { reading?: Reading | null } | null) => {
        if (!gone && body?.reading && body.reading.computedAt === at && body.reading.locale === lang) setReading(body.reading);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [at, lang]);
  return reading;
}
