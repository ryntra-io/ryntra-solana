'use client';

import dynamic from 'next/dynamic';
import { useEffect, useLayoutEffect, type ReactNode } from 'react';
import { hydrateLang, LangGiven } from '@/city/lib/i18n/lang';
import { DEFAULT_LANG, type Lang } from '@/city/lib/i18n/langs';
import type { CitySnapshot } from '@/city/lib/market/types';
import { startCityAccount } from '@/city/lib/quarter/account-live';
import { closePanel, useWhere } from './frame';
import { Header } from './Header';
import { startMarket } from './market';
import { PhoneBar } from './PhoneBar';
import { DEFAULT_PHONE_TABS, PHONE_TABS_BOOT_SCRIPT, type PhoneTabId } from './phone-tabs';
import { TradeSwitch } from './TradeSwitch';
import { PhoneTabsGiven } from './usePhoneTabs';
import { NarrowGiven } from './useNarrow';
import { forgetMenu, hydrateMenu, MENU_BOOT_SCRIPT } from './menu-fold';
import { forgetRail, hydrateRail, RAIL_BOOT_SCRIPT } from './rail-fold';
import { usePlaceOnArrival } from './place';
import { useTabTitle } from './useTabTitle';
import { SectionsSheet } from './SectionsSheet';
import { MarketSeed } from './useMarket';
import { PRIVATE_BOOT_SCRIPT, privateModeOpen, usePrivateRoot } from '@/terminal/ui';
import { DESK_BOOT_SCRIPT } from '@/terminal/ui/desk/store';
import s from './shell.module.css';

/* What draws nothing on the first frame comes after the screen: the keys' help (shown only when asked), a
   link's sentence (the line's whole grammar, read once) and the first action's count. Each pulled the trade, launch and
   agent engines into every screen's first code; on a phone that code came and ran before any data could show. */
const Keys = dynamic(() => import('./Keys').then((m) => m.Keys), { ssr: false });
const LinkSay = dynamic(() => import('./LinkSay').then((m) => m.LinkSay), { ssr: false });

/**
 * The terminal's frame, around every screen: the rail, the header with the agent's line, the events and the wallet,
 * and on a phone the five tabs. It stays mounted while the screens change under it, so a move between shelves keeps
 * the wallet, the language and what the agent was told.
 *
 * It starts what every screen stands on, the city's own logic as it is: the person's language (`city/lib/i18n`), the
 * wallet and the sign-in (`city/lib/quarter/account-live.ts`), and the market read (`./market.ts`): a screen reads it with
 * `useMarket()`, which has the bundled snapshot from the server's page on.
 */
export function TerminalShell({ initial, lang = DEFAULT_LANG, tabs = DEFAULT_PHONE_TABS, narrow = false, boot = '', children }: { initial: CitySnapshot; lang?: Lang; tabs?: readonly PhoneTabId[]; narrow?: boolean; boot?: string; children: ReactNode }) {
  // The language the server painted the page in, for every word of the frame and the screens; a frame
  // that does not read the request (the docs' book) paints English, as before. The phone's tab bar the same way: the person's own five from the first frame. `boot` is the frame's own script to run before the first
  // paint (the route's language): it runs in the shell's one script, not as a sibling of the shell — a server-drawn
  // script beside this client tree made the browser's hydration count the tree one level off now and then, and every id
  // under it differed from the server's.
  // Whether the request is a phone's: the screens take the phone's shape from the first frame.
  return (
    <LangGiven lang={lang}>
      <NarrowGiven guess={narrow}>
        <PhoneTabsGiven initial={tabs}>
          <Shell initial={initial} boot={boot}>
            {children}
          </Shell>
        </PhoneTabsGiven>
      </NarrowGiven>
    </LangGiven>
  );
}

function Shell({ initial, boot, children }: { initial: CitySnapshot; boot: string; children: ReactNode }) {
  const { pathname } = useWhere();
  // The person's language before the first paint after hydration: the words repaint in it in the same frame.
  useLayoutEffect(() => void hydrateLang(), []);
  // Whether the person keeps the rail folded, from the browser's memory, before the first paint after hydration.
  useLayoutEffect(() => {
    hydrateRail();
    return forgetRail;
  }, []);
  // And which of the menu's groups the person keeps folded.
  useLayoutEffect(() => {
    hydrateMenu();
    return forgetMenu;
  }, []);
  // A place on a screen the menu leads to (`#history`): brought into view once the screen has drawn it.
  usePlaceOnArrival();
  // The browser's tab names the page in the person's language.
  useTabTitle();
  useEffect(() => startCityAccount(), []);
  useEffect(() => startMarket(initial), [initial]);
  // The one mode «Private» on the root: the frame's accent and the header's switch are lit by it.
  usePrivateRoot();
  // The first action's funnel: the same moments the city counted, now from the terminal.
  useEffect(() => {
    let stop: (() => void) | null = null;
    let gone = false;
    void import('./funnel').then(({ startFunnel }) => {
      if (!gone) stop = startFunnel();
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);
  // Another screen: the frame's panels close.
  useEffect(() => closePanel(), [pathname]);
  return (
    <MarketSeed.Provider value={initial}>
      {/* The route's language, then the folded rail on the root before the first paint: it does not jump for a person
          who keeps it folded; the phone's own tab bar and the private mode the same, where this build has it. */}
      <script dangerouslySetInnerHTML={{ __html: boot + RAIL_BOOT_SCRIPT + MENU_BOOT_SCRIPT + PHONE_TABS_BOOT_SCRIPT + DESK_BOOT_SCRIPT + (privateModeOpen() ? PRIVATE_BOOT_SCRIPT : '') }} />
      <div className={s.app}>
        <div className={s.main}>
          <div className={s.sky} aria-hidden="true" />
          <Header />
          <main className={s.body}>
            <TradeSwitch />
            {children}
          </main>
        </div>
        <PhoneBar />
        <SectionsSheet />
        <Keys />
        <LinkSay />
      </div>
    </MarketSeed.Provider>
  );
}
