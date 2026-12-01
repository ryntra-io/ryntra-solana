'use client';

import { useEffect, useState } from 'react';

import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { SunriseStockFacts } from '@/lib/core/venues/sunrise/types';
import { Tile } from '@/terminal/ui';
import { companyTiles } from './view';
import { STOCK_COMPANY } from './words';
import s from './company.module.css';

/**
 * A stock's company data on its coin's page: the market cap, the last report and the next one, the newest
 * dividend — read from Sunrise (`/api/stocks/sunrise?mint=`) where its key gives them. Nothing given, nothing drawn:
 * no key, no stock data on the key, or a coin that is no stock — the page stays as it was, without a word.
 */
export function StockCompany({ mint }: { mint: string }) {
  const w = useWords(STOCK_COMPANY);
  const lang = useLang();
  const [facts, setFacts] = useState<Readonly<{ mint: string; facts: SunriseStockFacts | null }> | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/stocks/sunrise?${new URLSearchParams({ mint })}`, { headers: { accept: 'application/json' } })
      .then((answer) => (answer.ok ? answer.json() : null))
      .then((body: { facts?: SunriseStockFacts | null } | null) => {
        if (live) setFacts({ mint, facts: body?.facts ?? null });
      })
      .catch(() => {
        /* No answer is no data: the page stays as it was. */
      });
    return () => {
      live = false;
    };
  }, [mint]);

  const tiles = facts && facts.mint === mint ? companyTiles(facts.facts, w, lang) : [];
  if (tiles.length === 0) return null;
  return (
    <section className={s.company} aria-label={w.label} data-stock-company="">
      {tiles.map((tile) => (
        <div key={tile.key} className={s.cell}>
          <Tile label={w[tile.key]} value={tile.value} />
          {tile.note ? <span className={s.note}>{tile.note}</span> : null}
        </div>
      ))}
    </section>
  );
}
