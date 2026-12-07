'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_PHONE_TABS, PHONE_TABS_KEY, TRADE_KEY, isTradeId, parsePhoneTabs, phoneTabsCookie, phoneTabsText, tradeAt, type PhoneTabId, type TradeId } from './phone-tabs.ts';
import { useWhere } from './frame';

type PhoneTabsState = Readonly<{ tabs: readonly PhoneTabId[]; lastTrade: TradeId | null; setTabs: (ids: readonly PhoneTabId[]) => void }>;

const PhoneTabs = createContext<PhoneTabsState>({ tabs: DEFAULT_PHONE_TABS, lastTrade: null, setTabs: () => undefined });

/** Before paint in the browser; on the server, nothing to read. */
const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * The person's own tab bar, around the frame: the server paints the choice its cookie mirrors (`initial`), and
 * the device's own memory keeps the last word — read before the first paint after hydration, so the bar never jumps.
 * Trade's switch remembers the screen chosen last: the Trade tab opens it.
 */
export function PhoneTabsGiven({ initial, children }: { initial: readonly PhoneTabId[]; children: ReactNode }) {
  const { pathname } = useWhere();
  const [tabs, setState] = useState<readonly PhoneTabId[]>(initial);
  const [lastTrade, setLastTrade] = useState<TradeId | null>(null);

  useBeforePaint(() => {
    try {
      const kept = window.localStorage.getItem(PHONE_TABS_KEY);
      if (kept !== null) {
        const ids = parsePhoneTabs(kept);
        setState((now) => (phoneTabsText(now) === phoneTabsText(ids) ? now : ids));
        document.cookie = phoneTabsCookie(ids);
      }
      const trade = window.localStorage.getItem(TRADE_KEY);
      if (isTradeId(trade)) setLastTrade(trade);
    } catch {
      /* Storage blocked: the server's bar and Swap first. */
    }
  }, []);

  // One of Trade's screens opened — by its switch, the menu or a link: the Trade tab opens it next time.
  useEffect(() => {
    const trade = tradeAt(pathname);
    if (!trade) return;
    setLastTrade(trade);
    try {
      window.localStorage.setItem(TRADE_KEY, trade);
    } catch {
      /* Storage blocked: remembered for this visit. */
    }
  }, [pathname]);

  const setTabs = useCallback((ids: readonly PhoneTabId[]) => {
    setState(ids);
    try {
      window.localStorage.setItem(PHONE_TABS_KEY, phoneTabsText(ids));
    } catch {
      /* Storage blocked: the cookie still carries it. */
    }
    document.cookie = phoneTabsCookie(ids);
  }, []);

  const value = useMemo(() => ({ tabs, lastTrade, setTabs }), [tabs, lastTrade, setTabs]);
  return <PhoneTabs.Provider value={value}>{children}</PhoneTabs.Provider>;
}

/** The person's tab bar, Trade's last screen, and the way to change the bar. */
export function usePhoneTabs(): PhoneTabsState {
  return useContext(PhoneTabs);
}
