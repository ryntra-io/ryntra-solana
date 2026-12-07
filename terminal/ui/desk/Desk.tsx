'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { Quiet } from '../buttons';
import { Icon } from '../icons';
import { scaleOf } from '../scale';
import {
  DESK_GUTTER,
  TRADING_FOLDABLE,
  deskAtPointer,
  deskBound,
  deskByKey,
  deskGrid,
  deskMax,
  deskResetVar,
  deskVar,
  type DeskLimits,
  type DeskPart,
  type DeskSpec,
} from './rules';
import { hydrateDesk, resetDesk, setDeskFolded, setDeskMeasure, useDeskMemory } from './store';
import { DESK_UI } from './words';
import k from './desk.module.css';

const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 16;
const DRAG_THRESHOLD_PX = 4;

/**
 * Quiet «Reset layout» button bound to a single screen's desk key.
 * Always mounted and revealed pre-paint via `--desk-<screen>-reset` so customized reloads produce zero layout shift.
 */
export function DeskReset({ screen, className, desktopOnly = false }: { screen: string; className?: string; desktopOnly?: boolean }) {
  const w = useWords(DESK_UI);
  return (
    <span
      className={className ? `${k.resetWrap} ${className}` : k.resetWrap}
      data-desktop-only={desktopOnly ? '' : undefined}
      style={{ '--desk-reset': `var(${deskResetVar(screen)}, none)` } as CSSProperties}
    >
      <Quiet size="s" onClick={() => resetDesk(screen)} data-desk-reset={screen}>
        <Icon name="undo" size="s" />
        {w.reset}
      </Quiet>
    </span>
  );
}

/**
 * Full-viewport trading desk (Spot, Futures, DLMM Pool):
 * main chart area, middle trades/book column, right full-height ticket, bottom table, plus optional ultrawide
 * watchlist (`lead`) and liquidity (`extra`) columns.
 *
 * Every panel border has a 4 px grab zone supporting mouse/pointer drag, double-click/double-tap reset, and keyboard
 * arrows (plus Shift+Arrow, Home, End, Backspace/Delete); panels collapse cleanly; state persists under
 * `ryntra.desk.<screen>.v1` and applies pre-paint via root CSS custom properties with zero layout shift.
 */
export function Desk({
  screen,
  fallbackKey,
  limits,
  lead,
  leadLabel,
  chart,
  tape,
  extra,
  extraLabel,
  ticket,
  ticketLabel,
  bottom,
  tapeLabel,
  bottomLabel,
  onWide,
  head = 'two',
  reset = 'external',
}: {
  screen: string;
  fallbackKey?: string;
  limits?: Partial<DeskLimits>;
  lead?: ReactNode;
  leadLabel?: string;
  chart: ReactNode;
  tape: ReactNode;
  extra?: ReactNode;
  extraLabel?: string;
  ticket: ReactNode;
  ticketLabel: string;
  bottom: ReactNode;
  tapeLabel: string;
  bottomLabel: string;
  onWide?: (wide: boolean) => void;
  head?: 'one' | 'two';
  reset?: 'auto' | 'external';
}) {
  const w = useWords(DESK_UI);
  const memory = useDeskMemory(screen);
  const box = useRef<HTMLDivElement>(null);
  const leadRef = useRef<HTMLElement>(null);
  const tapeRef = useRef<HTMLElement>(null);
  const extraRef = useRef<HTMLElement>(null);
  const tapeFoldRef = useRef<HTMLButtonElement>(null);
  const tapeStripRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<'tape-fold' | 'tape-strip' | null>(null);
  const [room, setRoom] = useState({ w: 0, h: 0, reserve: 0 });
  const [live, setLive] = useState<Readonly<{ part: DeskPart; value: number }> | null>(null);
  const [pressingPart, setPressingPart] = useState<DeskPart | null>(null);
  const liveRef = useRef<Readonly<{ part: DeskPart; value: number }> | null>(null);
  const dragStartRef = useRef<Readonly<{ part: DeskPart; pointerId: number; x: number; y: number; moved: boolean }> | null>(null);
  const windowCleanupRef = useRef<(() => void) | null>(null);
  const lastTapRef = useRef<Readonly<{ part: DeskPart; at: number; x: number; y: number }> | null>(null);
  const tapeBodyId = useId();
  const bottomBodyId = useId();

  const tapeMin = limits?.tape?.min;
  const tapeMax = limits?.tape?.max;
  const ticketMin = limits?.ticket?.min;
  const ticketMax = limits?.ticket?.max;
  const bottomMin = limits?.bottom?.min;
  const bottomMax = limits?.bottom?.max;
  const stableLimits: Partial<DeskLimits> | undefined = useMemo(() => {
    if (
      tapeMin === undefined &&
      tapeMax === undefined &&
      ticketMin === undefined &&
      ticketMax === undefined &&
      bottomMin === undefined &&
      bottomMax === undefined
    ) {
      return undefined;
    }
    return {
      ...(tapeMin !== undefined && tapeMax !== undefined ? { tape: { min: tapeMin, max: tapeMax } } : {}),
      ...(ticketMin !== undefined && ticketMax !== undefined ? { ticket: { min: ticketMin, max: ticketMax } } : {}),
      ...(bottomMin !== undefined && bottomMax !== undefined ? { bottom: { min: bottomMin, max: bottomMax } } : {}),
    };
  }, [tapeMin, tapeMax, ticketMin, ticketMax, bottomMin, bottomMax]);

  const spec: DeskSpec = { limits: stableLimits, foldable: TRADING_FOLDABLE };
  const hasLead = Boolean(lead);
  const hasExtra = Boolean(extra);

  useLayoutEffect(() => hydrateDesk(screen, { fallbackKey, limits: stableLimits, foldable: TRADING_FOLDABLE }), [screen, fallbackKey, stableLimits]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => {
      const leadW = leadRef.current && leadRef.current.offsetWidth > 0 ? leadRef.current.offsetWidth + DESK_GUTTER : 0;
      const extraW = extraRef.current && extraRef.current.offsetWidth > 0 ? extraRef.current.offsetWidth + DESK_GUTTER : 0;
      const reserve = leadW + extraW;
      setRoom((was) => (was.w === el.clientWidth && was.h === el.clientHeight && was.reserve === reserve ? was : { w: el.clientWidth, h: el.clientHeight, reserve }));
    };
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    if (leadRef.current) watch.observe(leadRef.current);
    if (extraRef.current) watch.observe(extraRef.current);
    return () => watch.disconnect();
  }, [hasLead, hasExtra]);

  const usableW = room.w > 0 ? Math.max(0, room.w - room.reserve) : 0;
  const held = live ? { ...memory, [live.part]: live.value } : memory;
  const grid = deskGrid(held, usableW, room.h, spec);
  const wide = usableW === 0 ? true : grid.wide;
  useEffect(() => onWide?.(wide), [wide, onWide]);

  const tapeFolded = memory.folded.tape;
  const bottomFolded = memory.folded.bottom;
  useLayoutEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target === 'tape-strip' && tapeFolded) tapeStripRef.current?.focus();
    if (target === 'tape-fold' && !tapeFolded) tapeFoldRef.current?.focus();
  }, [tapeFolded]);

  const partLimits = (part: DeskPart) => {
    const partSpec: DeskSpec = wide ? spec : { ...spec, hasTape: false };
    return {
      min: deskBound(part, stableLimits).min,
      max: deskMax(part, usableW, room.h, part === 'tape' ? grid.ticket : part === 'ticket' ? grid.tape : 0, partSpec),
    };
  };

  const clearDrag = () => {
    windowCleanupRef.current?.();
    windowCleanupRef.current = null;
    dragStartRef.current = null;
    liveRef.current = null;
    setPressingPart(null);
    setLive(null);
  };

  // Clear active pointer session on unmount or if the pressed handle disappears mid-press (before or after threshold).
  useEffect(
    () => () => {
      windowCleanupRef.current?.();
      windowCleanupRef.current = null;
      dragStartRef.current = null;
      liveRef.current = null;
    },
    [],
  );
  const activeHandleGone =
    pressingPart !== null &&
    ((pressingPart === 'tape' && (!wide || tapeFolded)) ||
      (pressingPart === 'bottom' && bottomFolded) ||
      (usableW > 0 && partLimits(pressingPart).max <= partLimits(pressingPart).min));
  useEffect(() => {
    if (!activeHandleGone) return;
    windowCleanupRef.current?.();
    windowCleanupRef.current = null;
    dragStartRef.current = null;
    liveRef.current = null;
    setPressingPart(null);
    setLive(null);
  }, [activeHandleGone]);

  const valueOf = (part: DeskPart) => (part === 'tape' ? grid.tape : part === 'ticket' ? grid.ticket : grid.bottom);
  const clampLive = (part: DeskPart, next: number) => {
    const { min, max } = partLimits(part);
    return Math.round(Math.min(max, Math.max(min, next)));
  };

  const handleLabel = (part: DeskPart) =>
    part === 'tape' ? w.resizeWidth(tapeLabel) : part === 'ticket' ? w.resizeWidth(ticketLabel) : w.resizeHeight(bottomLabel);

  const handle = (part: DeskPart) => {
    const vertical = part !== 'bottom';
    const { min, max } = partLimits(part);
    if (usableW > 0 && max <= min) {
      return <div className={k.gap} data-part={part} aria-hidden="true" />;
    }
    const grab = (event: PointerEvent<HTMLDivElement>) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      clearDrag();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* Synthetic or detached pointer: window release listeners below guarantee cleanup and commit. */
      }
      const pid = event.pointerId;
      dragStartRef.current = { part, pointerId: pid, x: event.clientX, y: event.clientY, moved: false };
      liveRef.current = { part, value: valueOf(part) };
      setPressingPart(part);
      const onEnd = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pid) return;
        const start = dragStartRef.current;
        const was = liveRef.current;
        clearDrag();
        if (ev.type === 'pointerup' && start?.moved && was) {
          lastTapRef.current = null;
          setDeskMeasure(screen, start.part, was.value);
        }
      };
      const onBlur = () => clearDrag();
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      window.addEventListener('blur', onBlur);
      windowCleanupRef.current = () => {
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        window.removeEventListener('blur', onBlur);
      };
    };
    const move = (event: PointerEvent<HTMLDivElement>) => {
      const start = dragStartRef.current;
      if (!start || start.part !== part || start.pointerId !== event.pointerId || !box.current) return;
      if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
        clearDrag();
        return;
      }
      if (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_THRESHOLD_PX) return;
      dragStartRef.current = { ...start, moved: true };
      const z = scaleOf(box.current);
      const seen = box.current.getBoundingClientRect();
      const rect = { right: seen.right / z, bottom: seen.bottom / z };
      const far =
        part === 'ticket'
          ? rect.right
          : part === 'tape'
            ? tapeRef.current
              ? tapeRef.current.getBoundingClientRect().right / z
              : rect.right - grid.ticket - DESK_GUTTER
            : rect.bottom;
      const next = clampLive(part, deskAtPointer(part, (vertical ? event.clientX : event.clientY) / z, far));
      liveRef.current = { part, value: next };
      setLive(liveRef.current);
    };
    const drop = (event: PointerEvent<HTMLDivElement>) => {
      const start = dragStartRef.current;
      const was = liveRef.current;
      if (!start || start.part !== part || start.pointerId !== event.pointerId) return;
      clearDrag();
      if (event.type !== 'lostpointercapture') {
        try {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        } catch {
          /* Capture already released by the browser. */
        }
      }
      if (event.type === 'pointercancel') return;
      if (start.moved && was) {
        lastTapRef.current = null;
        setDeskMeasure(screen, part, was.value);
        return;
      }
      if (event.type === 'pointerup') {
        const now = Date.now();
        const prev = lastTapRef.current;
        if (prev && prev.part === part && now - prev.at <= DOUBLE_TAP_MS && Math.hypot(event.clientX - prev.x, event.clientY - prev.y) <= DOUBLE_TAP_PX) {
          lastTapRef.current = null;
          setDeskMeasure(screen, part, null);
        } else {
          lastTapRef.current = { part, at: now, x: event.clientX, y: event.clientY };
        }
      }
    };
    const key = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault();
        setDeskMeasure(screen, part, null);
        return;
      }
      const next = deskByKey(event.key, valueOf(part), min, max, event.shiftKey, vertical ? 'x' : 'y');
      if (next === null) return;
      event.preventDefault();
      setDeskMeasure(screen, part, next);
    };
    const label = handleLabel(part);
    return (
      <div
        role="separator"
        tabIndex={0}
        className={k.handle}
        data-part={part}
        aria-label={label}
        title={label}
        aria-orientation={vertical ? 'vertical' : 'horizontal'}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={valueOf(part)}
        onPointerDown={grab}
        onPointerMove={move}
        onPointerUp={drop}
        onPointerCancel={drop}
        onLostPointerCapture={drop}
        onDoubleClick={() => setDeskMeasure(screen, part, null)}
        onKeyDown={key}
      >
        <span className={k.grip} aria-hidden="true" />
      </div>
    );
  };

  // Deterministic SSR + first-paint CSS custom property wiring: reads pre-paint root variables set by DESK_BOOT_SCRIPT.
  const baseStyle: Record<string, string> = {
    '--tape-saved': `var(${deskVar(screen, 'tape')}, var(--tape-def))`,
    '--tape-folded': `var(${deskVar(screen, 'tape', 'fold')})`,
    '--tape-body': `var(${deskVar(screen, 'tape', 'body')}, flex)`,
    '--tape-strip': `var(${deskVar(screen, 'tape', 'strip')}, none)`,
    '--tape-handle': `var(${deskVar(screen, 'tape', 'handle')}, grid)`,
    '--ticket-saved': `var(${deskVar(screen, 'ticket')}, var(--ticket-def))`,
    '--bottom-saved': `var(${deskVar(screen, 'bottom')}, var(--bottom-def))`,
    '--bottom-folded': `var(${deskVar(screen, 'bottom', 'fold')})`,
    '--bottom-body': `var(${deskVar(screen, 'bottom', 'body')}, flex)`,
    '--bottom-handle': `var(${deskVar(screen, 'bottom', 'handle')}, grid)`,
  };
  if (usableW > 0) {
    baseStyle['--tape'] = `${grid.tape}px`;
    baseStyle['--ticket'] = `${grid.ticket}px`;
    baseStyle['--bottom'] = `${grid.bottom}px`;
  }
  const style = baseStyle as CSSProperties;

  const gridEl = (
    <div
      ref={box}
      className={k.desk}
      style={style}
      data-desk={screen}
      data-head={head === 'one' ? 'one' : undefined}
      data-wide={wide ? '' : undefined}
      data-has-lead={lead ? '' : undefined}
      data-has-extra={extra ? '' : undefined}
      data-dragging={live ? live.part : undefined}
    >
      {lead ? (
        <aside ref={leadRef} className={k.lead} aria-label={leadLabel}>
          {lead}
        </aside>
      ) : null}
      <section className={k.chart}>{chart}</section>
      {wide ? (
        <>
          {tapeFolded ? <div className={k.gap} data-part="tape" aria-hidden="true" /> : handle('tape')}
          <section ref={tapeRef} className={k.tape} aria-label={tapeLabel} data-folded={tapeFolded ? '' : undefined}>
            <button
              ref={tapeStripRef}
              type="button"
              className={k.tapeStrip}
              aria-label={`${w.unfold}: ${tapeLabel}`}
              title={w.unfold}
              aria-expanded={false}
              aria-controls={tapeBodyId}
              onClick={() => {
                pendingFocusRef.current = 'tape-fold';
                setDeskFolded(screen, 'tape', false);
              }}
            >
              <Icon name="unfold" size="s" />
              <span className={k.stripWord}>{tapeLabel}</span>
            </button>
            <div id={tapeBodyId} className={k.tapeBody}>
              {tape}
              <button
                ref={tapeFoldRef}
                type="button"
                className={k.fold}
                data-part="tape"
                aria-label={`${w.fold}: ${tapeLabel}`}
                title={w.fold}
                aria-expanded={true}
                aria-controls={tapeBodyId}
                onClick={() => {
                  pendingFocusRef.current = 'tape-strip';
                  setDeskFolded(screen, 'tape', true);
                }}
              >
                <Icon name="fold" size="s" />
              </button>
            </div>
          </section>
        </>
      ) : null}
      {extra ? (
        <section ref={extraRef} className={k.extra} aria-label={extraLabel}>
          {extra}
        </section>
      ) : null}
      {handle('ticket')}
      <aside className={k.ticket} aria-label={ticketLabel}>
        {ticket}
      </aside>
      {bottomFolded ? <div className={k.gap} aria-hidden="true" /> : handle('bottom')}
      <section className={k.bottom} aria-label={bottomLabel} data-folded={bottomFolded ? '' : undefined}>
        <div id={bottomBodyId} className={k.bottomInner}>
          {bottom}
        </div>
        <button
          type="button"
          className={k.fold}
          data-part="bottom"
          aria-label={`${bottomFolded ? w.unfold : w.fold}: ${bottomLabel}`}
          title={bottomFolded ? w.unfold : w.fold}
          aria-expanded={!bottomFolded}
          aria-controls={bottomBodyId}
          onClick={() => setDeskFolded(screen, 'bottom', !bottomFolded)}
        >
          <Icon name={bottomFolded ? 'unfold' : 'fold'} size="s" />
        </button>
      </section>
    </div>
  );

  if (reset === 'external') return gridEl;
  return (
    <>
      <div className={k.resetRow} style={{ '--desk-reset': `var(${deskResetVar(screen)}, none)` } as CSSProperties}>
        <DeskReset screen={screen} />
      </div>
      {gridEl}
    </>
  );
}
