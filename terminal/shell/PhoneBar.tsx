'use client';

import Link from 'next/link';
import { useWords } from '@/city/lib/i18n/dict';
import { Icon } from '@/terminal/ui';
import { useWhere } from './frame';
import { MenuIcon } from './menu-icons';
import { tabHref, tabLit, tabsShown, type PhoneTabId } from './phone-tabs';
import { usePhoneTabs } from './usePhoneTabs';
import { PHONE_TAB_WORDS, SHELL } from './words';
import s from './shell.module.css';

/**
 * The phone's tab bar: five equal tabs of one height — Market · Trade · Agent · Earn · Portfolio
 * by default, or the person's own five («Tabs at the bottom» in the menu). The Agent is a tab like its neighbours; the
 * amber is only on the tab that is lit. A tab stands once its screen is on; with none on, there is no bar.
 */
export function PhoneBar() {
  const { view, pathname } = useWhere();
  const { tabs, lastTrade } = usePhoneTabs();
  const names = useWords(PHONE_TAB_WORDS);
  const w = useWords(SHELL);
  const shown = tabsShown(tabs, view);
  if (!shown.length) return null;
  const lit = tabLit(pathname, shown);
  return (
    <nav className={s.tabbar} data-terminal="tabs" aria-label={w.sections}>
      {shown.map((id) => (
        <Link key={id} className={s.tab} href={tabHref(id, view, lastTrade)} data-tab={id} aria-current={id === lit ? 'page' : undefined}>
          <TabIcon id={id} />
          {names[id]}
        </Link>
      ))}
    </nav>
  );
}

/** A tab's icon: the shelf's own, Trade with Swap's arrows; the Spot, the stocks and the bots with the menu's. */
export function TabIcon({ id }: { id: PhoneTabId }) {
  if (id === 'trade') return <Icon name="swap" size="l" />;
  if (id === 'spot' || id === 'stocks') return <MenuIcon name={id} />;
  if (id === 'bots') return <MenuIcon name="group-bots" />;
  return <Icon name={id} size="l" />;
}
