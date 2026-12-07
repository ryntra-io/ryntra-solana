'use client';

import { usePathname, useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { Tabs, cx } from '@/terminal/ui';
import { FUTURES_VIEWS, viewAt } from './views';
import { FUT } from './words';
import f from './futures.module.css';

/**
 * The shelf's one switch between its views — Desk · Today · Screener · Journal — each a page of its own. It stands in the
 * head of every view: in the desk's head row beside the market's figures (`inHead` — no row of its own, so the desk
 * keeps its whole height), at the top of «Today», in the journal's page head. One list (`views.ts`) feeds it. Beside it,
 * what a view keeps one tap away (`children`).
 */
export function FuturesViews({ inHead = false, bare = false, children }: { inHead?: boolean; bare?: boolean; children?: ReactNode }) {
  const fw = useWords(FUT);
  const router = useRouter();
  const here = viewAt(usePathname() ?? '');
  const items = FUTURES_VIEWS.map((view) => ({ id: view.id, label: fw[view.word] }));
  const tabs = (
    <Tabs
      bare
      label={fw.viewsLabel}
      value={here}
      items={items}
      className={inHead ? f.viewsTabs : undefined}
      onChange={(id) => {
        const view = FUTURES_VIEWS.find((one) => one.id === id);
        if (view && id !== here) router.push(view.href);
      }}
    />
  );
  if (bare) return tabs;
  return (
    <div className={cx(f.views, inHead && f.viewsInHead)} data-futures-views="">
      {tabs}
      {children ? <div className={f.viewsSide}>{children}</div> : null}
    </div>
  );
}
