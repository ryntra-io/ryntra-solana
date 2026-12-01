'use client';

import { useStopsWatch } from '@/terminal/coin/useStopsWatch';

/** Runs the wallet's stop watch on the Market home only once a wallet is connected (keeps trade stores off the first frame). */
export function MarketStopsWatch() {
  useStopsWatch(null);
  return null;
}
