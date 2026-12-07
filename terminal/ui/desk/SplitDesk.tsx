'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { Icon } from '../icons';
import { scaleOf } from '../scale';
import { DeskReset } from './Desk';
import {
  SPLIT_FOLDABLE,
  deskAtPointer,
  deskBound,
  deskByKey,
  deskClamp,
  deskMax,
  deskResetVar,
  deskVar,
  type DeskLimits,
  type DeskPart,
  type DeskSpec,
} from './rules';
import { hydrateDesk, setDeskFolded, setDeskMeasure, useDeskMemory } from './store';
import { DESK_UI } from './words';
import k from './desk.module.css';

const SPLIT_GUTTER = 12;
const SPLIT_DEFAULT_TICKET = 380;
const SPLIT_LIMITS: Partial<DeskLimits> = {
  ticket: { min: 300, max: 560 },
  bottom: { min: 100, max: 720 },
};
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 16;
const DRAG_THRESHOLD_PX = 4;

export type TicketSlot = ReactNode | ((controls: Readonly<{ fold: ReactNode }>) => ReactNode);

/**
 * Reusable two-column (+ optional bottom) configurable panel desk for ticketed pages (Prediction Market, Call, etc.):
 * - Desktop (`>= 1024 px`): `main` on the left, sticky `ticket` on the right separated by a 4 px grab handle, and an
 *   optional collapsible/resizable `bottom` panel under `main`.
 * - Portrait tablet & mobile (`<= 1023 px`): panels stack vertically with no resize handles while staying collapsible.
 * - Zero layout shift on reload: server renders standard markup; saved sizes and folded states apply pre-paint via
 *   root CSS custom properties under `ryntra.desk.<screen>.v1`.
 */
export function SplitDesk({
  screen,
  limits,
  mainMinW = 420,
  defaultTicket = SPLIT_DEFAULT_TICKET,
  ticket,
  ticketLabel,
  bottom,
  bottomLabel,
  bottomTools,
  reset = 'external',
  children,
}: {
  screen: string;
  limits?: Partial<DeskLimits>;
  mainMinW?: number;
  defaultTicket?: number;
  ticket?: TicketSlot;
  ticketLabel: string;
  bottom?: ReactNode;
  bottomLabel?: string;
  bottomTools?: ReactNode;
  reset?: 'auto' | 'external';
  children: ReactNode;
}) {
  const w = useWords(DESK_UI);
  const memory = useDeskMemory(screen);
  const box = useRef<HTMLDivElement>(null);
  const bottomBox = useRef<HTMLElement>(null);
  const ticketFoldRef = useRef<HTMLButtonElement>(null);
  const ticketStripRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<'ticket-fold' | 'ticket-strip' | null>(null);
  const [roomW, setRoomW] = useState(0);
  const [bottomMeasured, setBottomMeasured] = useState(0);
  const [live, setLive] = useState<Readonly<{ part: DeskPart; value: number }> | null>(null);
  const [pressingPart, setPressingPart] = useState<DeskPart | null>(null);
  const liveRef = useRef<Readonly<{ part: DeskPart; value: number }> | null>(null);
  const dragRef = useRef<Readonly<{ part: DeskPart; pointerId: number; x: number; y: number; startH: number; moved: boolean }> | null>(null);
  const windowCleanupRef = useRef<(() => void) | null>(null);
  const lastTapRef = useRef<Readonly<{ part: DeskPart; at: number; x: number; y: number }> | null>(null);
  const ticketBodyId = useId();
  const bottomBodyId = useId();

  const ticketMin = limits?.ticket?.min ?? SPLIT_LIMITS.ticket!.min;
  const ticketMaxBound = limits?.ticket?.max ?? SPLIT_LIMITS.ticket!.max;
  const bottomMin = limits?.bottom?.min ?? SPLIT_LIMITS.bottom!.min;
  const bottomMaxBound = limits?.bottom?.max ?? SPLIT_LIMITS.bottom!.max;
  const mergedLimits: Partial<DeskLimits> = useMemo(
    () => ({
      ticket: { min: ticketMin, max: ticketMaxBound },
      bottom: { min: bottomMin, max: bottomMaxBound },
    }),
    [ticketMin, ticketMaxBound, bottomMin, bottomMaxBound],
  );
  const spec: DeskSpec = {
    limits: mergedLimits,
    foldable: SPLIT_FOLDABLE,
    mainMinW,
    gutter: SPLIT_GUTTER,
    hasTape: false,
    defaultTicket,
    defaultBottom: null,
  };

  useLayoutEffect(() => hydrateDesk(screen, { limits: mergedLimits, foldable: SPLIT_FOLDABLE }), [screen, mergedLimits]);
  const hasBottom = bottom !== undefined && bottom !== null && bottom !== false;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setRoomW((was) => (was === el.clientWidth ? was : el.clientWidth));
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!hasBottom) return;
    const el = bottomBox.current;
    if (!el) return;
    const look = () => {
      const h = Math.round(el.getBoundingClientRect().height / scaleOf(el));
      setBottomMeasured((was) => (was === h ? was : h));
    };
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => watch.disconnect();
  }, [hasBottom]);

  const hasTicket = ticket !== undefined && ticket !== null && ticket !== false;
  const ticketFolded = memory.folded.ticket;
  const bottomFolded = memory.folded.bottom;
  const bottomName = bottomLabel ?? w.panel;

  useLayoutEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target === 'ticket-strip' && ticketFolded) ticketStripRef.current?.focus();
    if (target === 'ticket-fold' && !ticketFolded) ticketFoldRef.current?.focus();
  }, [ticketFolded]);

  const ticketBound = deskBound('ticket', mergedLimits);
  const bottomBound = deskBound('bottom', mergedLimits);
  const ticketMax = deskMax('ticket', roomW, 0, 0, spec);
  const ticketValue =
    live?.part === 'ticket'
      ? live.value
      : deskClamp('ticket', memory.ticket, roomW, 0, 0, spec);
  const bottomValue =
    live?.part === 'bottom'
      ? live.value
      : memory.bottom !== null
        ? Math.round(Math.min(bottomBound.max, Math.max(bottomBound.min, memory.bottom)))
        : Math.round(Math.min(bottomBound.max, Math.max(bottomBound.min, bottomMeasured || 240)));

  const clearDrag = () => {
    windowCleanupRef.current?.();
    windowCleanupRef.current = null;
    dragRef.current = null;
    liveRef.current = null;
    setPressingPart(null);
    setLive(null);
  };

  // Clear active pointer session on unmount or if the pressed handle disappears mid-press (before or after threshold).
  useEffect(
    () => () => {
      windowCleanupRef.current?.();
      windowCleanupRef.current = null;
      dragRef.current = null;
      liveRef.current = null;
    },
    [],
  );
  const activeHandleGone =
    pressingPart !== null &&
    ((pressingPart === 'ticket' && (!hasTicket || ticketFolded || (roomW > 0 && ticketMax <= ticketBound.min))) ||
      (pressingPart === 'bottom' && (!hasBottom || bottomFolded || bottomBound.max <= bottomBound.min)));
  useEffect(() => {
    if (!activeHandleGone) return;
    windowCleanupRef.current?.();
    windowCleanupRef.current = null;
    dragRef.current = null;
    liveRef.current = null;
    setPressingPart(null);
    setLive(null);
  }, [activeHandleGone]);

  const makeHandle = (part: 'ticket' | 'bottom') => {
    const vertical = part === 'ticket';
    const min = vertical ? ticketBound.min : bottomBound.min;
    const max = vertical ? ticketMax : bottomBound.max;
    if ((vertical && roomW > 0 && max <= min) || (!vertical && max <= min)) {
      return vertical ? <div className={k.gap} data-part="ticket" aria-hidden="true" /> : null;
    }
    const current = vertical ? ticketValue : bottomValue;
    const label = vertical ? w.resizeWidth(ticketLabel) : w.resizeHeight(bottomName);

    const grab = (event: PointerEvent<HTMLDivElement>) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      clearDrag();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* Synthetic or detached pointer: window release listeners below guarantee cleanup and commit. */
      }
      const startH =
        !vertical && bottomBox.current
          ? bottomBox.current.getBoundingClientRect().height / scaleOf(bottomBox.current)
          : current;
      const pid = event.pointerId;
      dragRef.current = { part, pointerId: pid, x: event.clientX, y: event.clientY, startH, moved: false };
      liveRef.current = { part, value: Math.round(startH) };
      setPressingPart(part);
      const onEnd = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pid) return;
        const start = dragRef.current;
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
      const start = dragRef.current;
      if (!start || start.part !== part || start.pointerId !== event.pointerId || !box.current) return;
      if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
        clearDrag();
        return;
      }
      if (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_THRESHOLD_PX) return;
      dragRef.current = { ...start, moved: true };
      const z = scaleOf(box.current);
      let raw: number;
      if (vertical) {
        const seen = box.current.getBoundingClientRect();
        raw = deskAtPointer('ticket', event.clientX / z, seen.right / z, SPLIT_GUTTER);
      } else {
        // Bottom edge handle tracks pointer 1:1 downward to grow and upward to shrink.
        raw = Math.round(start.startH + (event.clientY - start.y) / z);
      }
      const next = Math.round(Math.min(max, Math.max(min, raw)));
      liveRef.current = { part, value: next };
      setLive(liveRef.current);
    };
    const drop = (event: PointerEvent<HTMLDivElement>) => {
      const start = dragRef.current;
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
      // On bottom-edge handle, ArrowDown grows and ArrowUp shrinks; on vertical handle, ArrowLeft widens.
      const mapped = !vertical && event.key === 'ArrowDown' ? 'ArrowUp' : !vertical && event.key === 'ArrowUp' ? 'ArrowDown' : event.key;
      const next = deskByKey(mapped, current, min, max, event.shiftKey, vertical ? 'x' : 'y');
      if (next === null) return;
      event.preventDefault();
      setDeskMeasure(screen, part, next);
    };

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
        aria-valuenow={current}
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

  // Pre-paint CSS custom property wiring: SSR and first paint share identical markup and pick up boot-script vars.
  const baseStyle: Record<string, string> = {
    '--ticket-min': `${ticketBound.min}px`,
    '--ticket-max': `${ticketBound.max}px`,
    '--ticket-def': `${defaultTicket}px`,
    '--ticket-reserve': `${mainMinW + SPLIT_GUTTER}px`,
    '--ticket-saved': `var(${deskVar(screen, 'ticket')}, ${defaultTicket}px)`,
    '--ticket-folded': `var(${deskVar(screen, 'ticket', 'fold')})`,
    '--ticket-body': `var(${deskVar(screen, 'ticket', 'body')}, flex)`,
    '--ticket-strip': `var(${deskVar(screen, 'ticket', 'strip')}, none)`,
    '--ticket-handle': `var(${deskVar(screen, 'ticket', 'handle')}, grid)`,
    '--bottom-saved': `var(${deskVar(screen, 'bottom')}, auto)`,
    '--bottom-folded': `var(${deskVar(screen, 'bottom', 'auto')})`,
    '--bottom-body': `var(${deskVar(screen, 'bottom', 'body')}, flex)`,
    '--bottom-handle': `var(${deskVar(screen, 'bottom', 'handle')}, grid)`,
  };
  if (live?.part === 'ticket') baseStyle['--ticket'] = `${live.value}px`;
  else if (roomW > 0 && !ticketFolded && memory.ticket !== null) baseStyle['--ticket'] = `${ticketValue}px`;
  if (live?.part === 'bottom') baseStyle['--bottom'] = `${live.value}px`;
  else if (!bottomFolded && memory.bottom !== null) baseStyle['--bottom'] = `${bottomValue}px`;

  const foldTicket = () => {
    pendingFocusRef.current = 'ticket-strip';
    setDeskFolded(screen, 'ticket', true);
  };

  const ticketFoldBtn = (
    <button
      ref={ticketFoldRef}
      type="button"
      className={k.foldBtn}
      aria-label={`${w.fold}: ${ticketLabel}`}
      title={w.fold}
      aria-expanded={true}
      aria-controls={ticketBodyId}
      onClick={foldTicket}
    >
      <Icon name="fold" size="s" />
    </button>
  );

  const renderedTicket = typeof ticket === 'function' ? ticket({ fold: ticketFoldBtn }) : ticket;
  const inlineTicketFold = typeof ticket === 'function';

  return (
    <>
      <div
        className={reset === 'auto' ? k.resetRow : `${k.resetRow} ${k.resetMobileOnly}`}
        style={{ '--desk-reset': `var(${deskResetVar(screen)}, none)` } as CSSProperties}
      >
        <DeskReset screen={screen} />
      </div>
      <div
        ref={box}
        className={k.splitDesk}
        style={baseStyle as CSSProperties}
        data-desk={screen}
        data-has-ticket={hasTicket ? '' : undefined}
        data-has-bottom={hasBottom ? '' : undefined}
        data-dragging={live ? live.part : undefined}
      >
        <div className={k.splitMain} data-page-main="">
          {children}
        </div>
        {hasTicket ? (
          <>
            {ticketFolded ? <div className={k.gap} data-part="ticket" aria-hidden="true" /> : makeHandle('ticket')}
            <aside className={k.splitSide} data-page-side="" aria-label={ticketLabel} data-folded={ticketFolded ? '' : undefined}>
              <button
                ref={ticketStripRef}
                type="button"
                className={k.splitSideStrip}
                aria-label={`${w.unfold}: ${ticketLabel}`}
                title={w.unfold}
                aria-expanded={false}
                aria-controls={ticketBodyId}
                onClick={() => {
                  pendingFocusRef.current = 'ticket-fold';
                  setDeskFolded(screen, 'ticket', false);
                }}
              >
                <Icon name="unfold" size="s" />
                <span className={k.stripWord}>{ticketLabel}</span>
              </button>
              <div id={ticketBodyId} className={k.splitSideBody}>
                {renderedTicket}
                {!inlineTicketFold ? (
                  <button
                    ref={ticketFoldRef}
                    type="button"
                    className={`${k.foldBtn} ${k.foldFloat}`}
                    aria-label={`${w.fold}: ${ticketLabel}`}
                    title={w.fold}
                    aria-expanded={true}
                    aria-controls={ticketBodyId}
                    onClick={foldTicket}
                  >
                    <Icon name="fold" size="s" />
                  </button>
                ) : null}
              </div>
            </aside>
          </>
        ) : null}
        {hasBottom ? (
          <div className={k.splitBottomWrap}>
            <section
              ref={bottomBox}
              className={k.splitBottom}
              aria-label={bottomName}
              data-folded={bottomFolded ? '' : undefined}
              data-panel="plain"
            >
              <div className={k.paneHead}>
                {bottomLabel ? <h3 className={k.paneTitle}>{bottomLabel}</h3> : null}
                <div className={k.paneTools}>
                  {bottomTools}
                  <button
                    type="button"
                    className={k.foldBtn}
                    data-axis="y"
                    aria-label={`${bottomFolded ? w.unfold : w.fold}: ${bottomName}`}
                    title={bottomFolded ? w.unfold : w.fold}
                    aria-expanded={!bottomFolded}
                    aria-controls={bottomBodyId}
                    onClick={() => setDeskFolded(screen, 'bottom', !bottomFolded)}
                  >
                    <Icon name={bottomFolded ? 'unfold' : 'fold'} size="s" />
                  </button>
                </div>
              </div>
              <div id={bottomBodyId} className={k.paneBody}>
                {bottom}
              </div>
            </section>
            {bottomFolded || bottomBound.max <= bottomBound.min ? null : <div className={k.splitBottomHandle}>{makeHandle('bottom')}</div>}
          </div>
        ) : null}
      </div>
    </>
  );
}
