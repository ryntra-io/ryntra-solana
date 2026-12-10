'use client';

import dynamic from 'next/dynamic';
import u from './coin.module.css';

/**
 * The Spot's core chart for the screens that show it beside other work — a bot's coin, the grid over its band — loaded
 * the way the coin's own page loads it: the chart's engine is the heaviest part of those screens' code, and
 * it came with their first frame, before any figure could show. The frame waits in its place, as on the coin's page.
 */
export const CoinChart = dynamic(() => import('./CoinChart').then((m) => m.CoinChart), {
  ssr: false,
  loading: () => <div className={u.chartWait} aria-busy="true" />,
});
