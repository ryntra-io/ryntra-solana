'use client';

import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Mark } from '@/city/components/hud/Mark';
import { BRAND } from '@/city/lib/brand';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { Icon, scaleOf } from '@/terminal/ui';
import { useAddressTail } from './address';
import { useBotsWorking } from './bots-count';
import { closePanel, useWhere } from './frame';
import { MARKET_ITEM, groupOf, isOuter, itemHref, type MenuGroupId, type MenuItem } from './menu';
import { MenuIcon } from './menu-icons';
import { More } from './More';
import { handTo, useMenu } from './Rail';
import { CITY_PATH, KIT_PATH, type View } from './shelves';
import { useDismiss } from './useDismiss';
import { MENU_HINTS, MENU_WORDS, SHELL } from './words';
import s from './shell.module.css';

/** Hover timings for top mega-panels: responsive on entry, forgiving across diagonal pointer travel. */
const REST_MS = 70;
const LEAVE_MS = 210;
const EDGE_PX = 16;

type OpenId = MenuGroupId | 'more' | 'all' | null;

/**
 * Desktop & tablet top exchange navigation bar with hover/click 2-column mega-panels.
 * Driven 100% by CSS media queries (`shell.module.css`) so SSR first paint and hydrated client match pixel-for-pixel
 * with zero overlap across 768 px tablets, 1180–1440 px laptops, and 1920–5120 px monitors.
 */
export function TopNav() {
  const { view, groups, marketOn, at } = useMenu();
  const w = useWords(SHELL);
  const names = useWords(MENU_WORDS);
  const hints = useWords(MENU_HINTS);
  const lang = useLang();
  const bots = useBotsWorking();
  const { pathname } = useWhere();
  const tail = useAddressTail();

  const [open, setOpen] = useState<OpenId>(null);
  const navRef = useRef<HTMLElement>(null);
  const timerRef = useRef<number | null>(null);
  const byHoverRef = useRef(false);

  useDismiss(open !== null, navRef, () => setOpen(null));

  useEffect(() => {
    setOpen(null);
  }, [pathname, tail]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null);
    };
    const onResize = () => setOpen(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  useEffect(() => () => void (timerRef.current !== null && window.clearTimeout(timerRef.current)), []);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const schedule = (next: OpenId, ms: number) => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      byHoverRef.current = next !== null;
      if (next !== null) closePanel();
      setOpen(next);
    }, ms);
  };

  const home = view === 'preview' ? KIT_PATH : marketOn ? itemHref(MARKET_ITEM, view) : null;
  const activeGroup = at ? groupOf(at) : null;
  const tuckedMid = groups.filter((g) => g.id === 'portfolio');
  const tuckedAlwaysOnLaptop = groups.filter((g) => g.id === 'money' || g.id === 'rewards');
  const moreLit = activeGroup === 'portfolio' || activeGroup === 'money' || activeGroup === 'rewards';

  return (
    <nav
      ref={navRef}
      className={s.topNav}
      data-terminal="menu"
      aria-label={w.sections}
      onPointerLeave={(e) => e.pointerType === 'mouse' && schedule(null, LEAVE_MS)}
    >
      {home ? (
        <Link className={s.topBrand} data-terminal="brand" href={home} aria-label={w.home} onClick={() => setOpen(null)}>
          <Mark size={26} glow={false} />
          <b className={s.topBrandWord} aria-hidden="true">
            {BRAND.name}
          </b>
        </Link>
      ) : (
        <span className={s.topBrand} data-terminal="brand" aria-label={w.home} role="img">
          <Mark size={26} glow={false} />
          <b className={s.topBrandWord} aria-hidden="true">
            {BRAND.name}
          </b>
        </span>
      )}

      {/* Tablet 768–1179 px: clean single mega-dropdown trigger with zero crowding beside the Agent bar & Wallet. */}
      <div className={s.topCompact}>
        <TopDrop
          id="all"
          label={activeGroup ? names[activeGroup] : at === 'market' ? names.market : w.sections}
          lit={Boolean(at)}
          open={open === 'all'}
          wide
          onHover={(enter) => schedule(enter ? 'all' : null, enter ? REST_MS : LEAVE_MS)}
          onToggle={() => {
            clearTimer();
            setOpen((now) => (now === 'all' ? null : 'all'));
          }}
        >
          <div className={s.megaAll}>
            {marketOn ? (
              <Link
                className={s.megaCard}
                href={itemHref(MARKET_ITEM, view)}
                aria-current={at === 'market' ? 'page' : undefined}
                onClick={(e) => {
                  handTo(MARKET_ITEM, view, e);
                  setOpen(null);
                }}
              >
                <span className={s.megaBadge}>
                  <MenuIcon name="market" />
                </span>
                <span className={s.megaWords}>
                  <b className={s.megaTitle}>{names.market}</b>
                  <span className={s.megaSub}>{hints.market}</span>
                </span>
              </Link>
            ) : null}
            {groups.map((g) => (
              <div key={g.id} className={s.megaSec}>
                <div className={s.megaHead}>
                  <span>{names[g.id]}</span>
                  {g.count === 'bots' && bots > 0 ? (
                    <span className={s.run}>
                      <i className={s.live} />
                      {digits(String(bots), lang)}
                    </span>
                  ) : null}
                </div>
                <div className={s.megaGrid} data-two={g.items.length >= 4 ? '' : undefined}>
                  {g.items.map((item) => (
                    <MegaItem
                      key={item.id}
                      item={item}
                      view={view}
                      on={item.id === at}
                      name={names[item.id]}
                      hint={hints[item.id]}
                      elsewhere={names.elsewhere(names[item.id])}
                      onPick={() => setOpen(null)}
                    />
                  ))}
                </div>
              </div>
            ))}
            <div className={s.megaFoot}>
              <a className={s.door} href={CITY_PATH} onClick={() => setOpen(null)}>
                <Icon name="city" />
                <span>{w.city}</span>
                <Icon name="arrow" size="s" />
              </a>
              <div className={s.megaMore}>
                <More />
              </div>
            </div>
          </div>
        </TopDrop>
      </div>

      {/* Desktop & Laptop ≥1180 px: inline groups with responsive CSS overflow into «More». */}
      <div className={s.topLinks}>
        {marketOn ? (
          <Link
            className={s.topItem}
            href={itemHref(MARKET_ITEM, view)}
            aria-current={at === 'market' ? 'page' : undefined}
            onPointerEnter={(e) => e.pointerType === 'mouse' && schedule(null, REST_MS)}
            onClick={(e) => {
              handTo(MARKET_ITEM, view, e);
              setOpen(null);
            }}
          >
            <span>{names.market}</span>
          </Link>
        ) : null}

        {groups.map((group) => {
          const lit = group.id === activeGroup;
          const count = group.count === 'bots' ? bots : 0;
          const working = count > 0 ? names.working(digits(String(count), lang)) : null;
          return (
            <TopDrop
              key={group.id}
              id={group.id}
              label={names[group.id]}
              ariaLabel={[names[group.id], working].filter(Boolean).join(', ')}
              lit={lit}
              open={open === group.id}
              count={count > 0 ? digits(String(count), lang) : null}
              wide={group.items.length >= 4}
              onHover={(enter) => schedule(enter ? group.id : null, enter ? REST_MS : LEAVE_MS)}
              onToggle={() => {
                clearTimer();
                if (open === group.id && byHoverRef.current) {
                  byHoverRef.current = false;
                  return;
                }
                byHoverRef.current = false;
                setOpen((now) => (now === group.id ? null : group.id));
              }}
            >
              <div className={s.megaHead}>
                <span>{names[group.id]}</span>
              </div>
              <div className={s.megaGrid} data-two={group.items.length >= 4 ? '' : undefined}>
                {group.items.map((item) => (
                  <MegaItem
                    key={item.id}
                    item={item}
                    view={view}
                    on={item.id === at}
                    name={names[item.id]}
                    hint={hints[item.id]}
                    elsewhere={names.elsewhere(names[item.id])}
                    onPick={() => setOpen(null)}
                  />
                ))}
              </div>
            </TopDrop>
          );
        })}

        <TopDrop
          id="more"
          label={w.more}
          lit={moreLit}
          dataLitGroup={activeGroup ?? undefined}
          open={open === 'more'}
          dataTerminal="more"
          onHover={(enter) => schedule(enter ? 'more' : null, enter ? REST_MS : LEAVE_MS)}
          onToggle={() => {
            clearTimer();
            if (open === 'more' && byHoverRef.current) {
              byHoverRef.current = false;
              return;
            }
            byHoverRef.current = false;
            setOpen((now) => (now === 'more' ? null : 'more'));
          }}
        >
          <div className={s.megaMoreWrap}>
            {tuckedMid.map((g) => (
              <div key={g.id} className={`${s.megaSec} ${s.megaTuckedMid}`}>
                <div className={s.megaHead}>
                  <span>{names[g.id]}</span>
                </div>
                <div className={s.megaGrid} data-two={g.items.length >= 4 ? '' : undefined}>
                  {g.items.map((item) => (
                    <MegaItem
                      key={item.id}
                      item={item}
                      view={view}
                      on={item.id === at}
                      name={names[item.id]}
                      hint={hints[item.id]}
                      elsewhere={names.elsewhere(names[item.id])}
                      onPick={() => setOpen(null)}
                    />
                  ))}
                </div>
              </div>
            ))}
            {tuckedAlwaysOnLaptop.map((g) => (
              <div key={g.id} className={`${s.megaSec} ${s.megaTuckedLaptop}`}>
                <div className={s.megaHead}>
                  <span>{names[g.id]}</span>
                </div>
                <div className={s.megaGrid} data-two={g.items.length >= 4 ? '' : undefined}>
                  {g.items.map((item) => (
                    <MegaItem
                      key={item.id}
                      item={item}
                      view={view}
                      on={item.id === at}
                      name={names[item.id]}
                      hint={hints[item.id]}
                      elsewhere={names.elsewhere(names[item.id])}
                      onPick={() => setOpen(null)}
                    />
                  ))}
                </div>
              </div>
            ))}
            <a className={s.door} href={CITY_PATH} onClick={() => setOpen(null)}>
              <Icon name="city" />
              <span>{w.city}</span>
              <Icon name="arrow" size="s" />
            </a>
            <div className={s.sheetSep} />
            <More />
          </div>
        </TopDrop>
      </div>
    </nav>
  );
}

function TopDrop({
  id,
  label,
  ariaLabel,
  lit,
  dataLitGroup,
  open,
  count,
  wide,
  dataTerminal,
  onHover,
  onToggle,
  children,
}: {
  id: string;
  label: string;
  ariaLabel?: string;
  lit: boolean;
  dataLitGroup?: string;
  open: boolean;
  count?: string | null;
  wide?: boolean;
  dataTerminal?: string;
  onHover: (enter: boolean) => void;
  onToggle: () => void;
  children: ReactNode;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);

  useLayoutEffect(() => {
    if (!open || !wrapRef.current || !panelRef.current) {
      setShift(0);
      return;
    }
    const z = scaleOf(wrapRef.current);
    const anchor = wrapRef.current.getBoundingClientRect();
    const width = panelRef.current.offsetWidth;
    const vw = window.innerWidth / z;
    const left = anchor.left / z;
    const overflowRight = left + width - (vw - EDGE_PX);
    setShift(overflowRight > 0 ? -Math.min(overflowRight, left - EDGE_PX) : 0);
  }, [open, wide]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' && !open) {
      e.preventDefault();
      onToggle();
    }
  };

  return (
    <div
      ref={wrapRef}
      className={s.topDrop}
      data-group={id}
      data-lit={lit ? '' : undefined}
      data-lit-group={dataLitGroup}
      data-open={open ? '' : undefined}
      onPointerEnter={(e: PointerEvent) => e.pointerType === 'mouse' && onHover(true)}
      onBlur={(e) => {
        if (open && !wrapRef.current?.contains(e.relatedTarget as Node | null)) onHover(false);
      }}
    >
      <button
        type="button"
        className={s.topItem}
        data-terminal={dataTerminal}
        aria-expanded={open}
        aria-controls={`top-mega-${id}`}
        aria-label={ariaLabel}
        onClick={onToggle}
        onKeyDown={onKeyDown}
      >
        <span>{label}</span>
        {count ? (
          <span className={s.run} aria-hidden="true">
            <i className={s.live} />
            {count}
          </span>
        ) : null}
        <span className={s.topCaret} aria-hidden="true">
          <Icon name="chevron" size="s" />
        </span>
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={`top-mega-${id}`}
          className={s.mega}
          data-wide={wide ? '' : undefined}
          role="group"
          aria-label={label}
          style={shift !== 0 ? { transform: `translateX(${Math.round(shift)}px)` } : undefined}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

function MegaItem({
  item,
  view,
  on,
  name,
  hint,
  elsewhere,
  onPick,
}: {
  item: MenuItem;
  view: View;
  on: boolean;
  name: string;
  hint: string;
  elsewhere: string;
  onPick: () => void;
}) {
  if (isOuter(item)) {
    return (
      <a
        className={s.megaCard}
        href={item.out}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={elsewhere}
        title={elsewhere}
        onClick={onPick}
      >
        <span className={s.megaBadge}>
          <MenuIcon name={item.id} />
        </span>
        <span className={s.megaWords}>
          <b className={s.megaTitle}>
            {name}
            <MenuIcon name="out" small />
          </b>
          <span className={s.megaSub}>{hint}</span>
        </span>
      </a>
    );
  }
  return (
    <Link
      className={s.megaCard}
      href={itemHref(item, view)}
      aria-current={on ? 'page' : undefined}
      onClick={(event: MouseEvent) => {
        handTo(item, view, event);
        onPick();
      }}
    >
      <span className={s.megaBadge}>
        <MenuIcon name={item.id} />
      </span>
      <span className={s.megaWords}>
        <b className={s.megaTitle}>{name}</b>
        <span className={s.megaSub}>{hint}</span>
      </span>
    </Link>
  );
}
