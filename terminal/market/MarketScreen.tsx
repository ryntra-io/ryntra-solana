'use client';

import dynamic from 'next/dynamic';
import { useEffect } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { useWallet } from '@/city/lib/trade/wallet';
import { useMarket } from '@/terminal/shell/useMarket';
import { SHELF_WORDS } from '@/terminal/shell/words';
import { Page, privateModeOpen, usePrivateMode } from '@/terminal/ui';
import { DepthMarket } from './DepthMarket';
import { HomeHero } from './HomeHero';
import { Pulse } from './Pulse';
import { useQuick } from './QuickTrigger';
import { Tiles } from './Tiles';
import { ChangedStrip } from '@/terminal/agents/watch/ChangedStrip';
import d from './depth.module.css';
import m from './market.module.css';

const QuickPop = dynamic(() => import('./QuickBuy').then((mod) => mod.QuickPop), { ssr: false });
const HideArrived = dynamic(() => import('@/terminal/portfolio/private/HideArrived').then((mod) => mod.HideArrived), { ssr: false });
const MarketStopsWatch = dynamic(() => import('./MarketStopsWatch').then((mod) => mod.MarketStopsWatch), { ssr: false });

function HomePrivateArrivals() {
  const [mode] = usePrivateMode();
  const connected = useWallet((st) => Boolean(st.connection));
  if (!privateModeOpen() || mode !== 'private' || !connected) return null;
  return <HideArrived />;
}

function HomeQuickPop() {
  const open = useQuick((st) => st.open !== null);
  // Clear even if the user navigates away before the dynamic `QuickBuy` chunk finishes mounting.
  useEffect(() => () => useQuick.setState({ open: null }), []);
  return open ? <QuickPop /> : null;
}

function HomeStopsWatch() {
  const connected = useWallet((st) => Boolean(st.connection));
  return connected ? <MarketStopsWatch /> : null;
}

/**
 * The home page — the Market as the navigator:
 * what Ryntra is and where to go, top to bottom — the agent's panel («Say what to do. Your agent does the rest.»), five
 * doors to the sections, the Pulse of what is being born on Solana right now, and the table of every coin with its
 * filters. There is no side form: a coin opens its own page, and a ⚡ beside it buys in one tap, right there. While the
 * terminal is private, money that came to the open wallet stands under the agent's panel as one quiet «Hide».
 */
export function MarketScreen() {
  const names = useWords(SHELF_WORDS);
  const towers = useMarket().towers;
  return (
    <Page kind="desk" grid className={d.page}>
      <HomeStopsWatch />
      {/* The page's one heading, for the reader and the index; the eye reads the promise first. */}
      <h1 className={m.hidden}>{names.market}</h1>
      <HomeHero towers={towers} />
      <HomePrivateArrivals />
      <ChangedStrip />
      <Tiles towers={towers} />
      <Pulse towers={towers} />
      <DepthMarket />
      <HomeQuickPop />
    </Page>
  );
}
