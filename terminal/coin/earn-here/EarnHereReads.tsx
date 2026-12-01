'use client';

import { useEffect, useState } from 'react';
import { useWallet } from '@/city/lib/trade/wallet';
import { useCatalog } from '@/terminal/earn/catalog';
import { useEarnReads } from '@/terminal/earn/useReads';
import { readPools } from '../usePoolLayer';
import { hasPool } from './earn-here';
import { useEarnHere } from './store';

/*
 * Earn's reads on a screen, in a module of their own: the pool's page mounts them in its first code, and the
 * tickets (`TicketPanel` with every form behind it) stay in the part that draws them — the tables under the chart and
 * the pick in the right column come later. `first-frame.test.mjs` keeps the tickets out of the page's first code.
 */

/** How often the catalogue of pools is read again while the coin's pools are in view. */
const CATALOG_AGAIN_MS = 60_000;

/**
 * Earn's reads, run while the coin's screen draws Earn's figures — a tab of the pools, the drawer — and never else: the
 * city's pools and the wallet's positions (`useEarnReads`), and the catalogue of every Meteora pool. Mounted once by the
 * screen.
 */
export function EarnHereReads() {
  const need = useEarnHere((st) => st.need > 0 || st.open);
  return need ? <Reads /> : null;
}

function Reads() {
  const owner = useWallet((st) => st.connection?.address ?? null);
  useEarnReads(owner);
  useEffect(() => {
    const read = () => {
      if (document.visibilityState === 'visible') void useCatalog.getState().load();
    };
    read();
    const timer = setInterval(read, CATALOG_AGAIN_MS);
    document.addEventListener('visibilitychange', read);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, []);
  return null;
}

/**
 * Whether the catalogue of pools names a pool of the coin: «Earn on it» after a buy stands only then. The same read the
 * chart's liquidity takes (`readPools`, kept two minutes for the page). Kept outside `EarnHere.tsx` so the coin screen
 * does not pull `TicketPanel` into its initial bundle.
 */
export function useCoinHasPool(mint: string): boolean {
  const [there, setThere] = useState(false);
  useEffect(() => {
    let live = true;
    setThere(false);
    void readPools().then((pools) => {
      if (live) setThere(hasPool(pools, mint));
    });
    return () => {
      live = false;
    };
  }, [mint]);
  return there;
}
