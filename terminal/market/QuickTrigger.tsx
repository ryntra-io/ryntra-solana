'use client';

import { useRef, useState } from 'react';
import { create } from 'zustand';
import { useWords } from '@/city/lib/i18n/dict';
import { fieldText } from '@/city/lib/i18n/figures';
import { useLang } from '@/city/lib/i18n/lang';
import { TRADE_OPEN } from '@/city/lib/trade/gates';
import { SOL, USDC } from '@/city/lib/trade/tiles';
import { bare } from '@/terminal/coin/parts';
import { useDismiss } from '@/terminal/shell/useDismiss';
import { Icon, Quiet } from '@/terminal/ui';
import { setQuick, useDepth } from './depth';
import { QUICK_SOL } from './depth-view';
import { DEPTH } from './depth-words';
import { Zap } from './glyphs';
import d from './depth.module.css';

export type QuickCoin = Readonly<{ id: string; symbol: string; name: string; icon: string | null; logo: string | null }>;

type Open = Readonly<{ coin: QuickCoin; anchor: HTMLElement }>;

export const useQuick = create<{ open: Open | null }>(() => ({ open: null }));

/** The coins a quick buy is paid with are never bought by one: SOL and USDC are what the sum is in. */
export const PAID_WITH: ReadonlySet<string> = new Set([SOL.mint, USDC.mint]);

let busyCheck: () => boolean = () => false;

/** Registered by `QuickBuy` once its popover loads so triggers never close a trade in flight. */
export function setQuickBusyCheck(check: () => boolean): void {
  busyCheck = check;
}

export const quickUnderWay = (): boolean => busyCheck();

export const closeQuick = (): void => {
  // Never under a trade on its way: the card keeps its signature in front of the person.
  if (quickUnderWay()) return;
  useQuick.setState({ open: null });
};

/** The ⚡ beside a coin: the screen's one sum in SOL. */
export function ZapButton({ coin, wide = true }: { coin: QuickCoin; wide?: boolean }) {
  const w = useWords(DEPTH);
  const lang = useLang();
  const quick = useDepth((st) => st.quick);
  const on = useQuick((st) => st.open?.coin.id === coin.id);
  if (!TRADE_OPEN || PAID_WITH.has(coin.id)) return null;
  return (
    <button
      type="button"
      className={d.zap}
      data-zap=""
      data-wide={wide ? '' : undefined}
      aria-expanded={on}
      aria-label={w.quickBuy(fieldText(quick, lang), bare(coin.symbol))}
      onClick={(event) => {
        event.stopPropagation();
        const anchor = event.currentTarget;
        if (useQuick.getState().open?.coin.id === coin.id) closeQuick();
        // Another coin's ⚡ waits while a trade is on its way: the panel never names one coin over another's trade.
        else if (!quickUnderWay()) useQuick.setState({ open: { coin, anchor } });
      }}
    >
      <Zap />
      {wide ? <span>{fieldText(quick, lang)}</span> : null}
    </button>
  );
}

/** «One-tap buy: 0.1 SOL ▾» — the sum every ⚡ of the screen buys with. */
export function QuickSum() {
  const w = useWords(DEPTH);
  const lang = useLang();
  const quick = useDepth((st) => st.quick);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(open, box, () => setOpen(false));
  if (!TRADE_OPEN) return null;
  return (
    <div className={d.pop} ref={box}>
      <Quiet size="s" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((was) => !was)} className={d.quickSum}>
        <Zap />
        {w.quickLine(fieldText(quick, lang))}
        <Icon name="chevron" size="s" />
      </Quiet>
      {open ? (
        <div className={d.menu} role="menu" aria-label={w.quickSums}>
          {QUICK_SOL.map((sum) => (
            <button
              key={sum}
              type="button"
              role="menuitemradio"
              aria-checked={sum === quick}
              className={d.menuItem}
              onClick={() => {
                setQuick(sum);
                setOpen(false);
              }}
            >
              {fieldText(sum, lang)} SOL
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
