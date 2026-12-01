'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { Quiet } from '@/terminal/ui/buttons';
import { scaleOf } from '@/terminal/ui/scale';
import { TICKET_HOLD_MS, ticketHold, type TicketFrame } from './desk-pool';
import type { LaterLook } from './later';
import { POOL } from './words';
import p from './pool.module.css';

/*
 * The frames of the pool's later parts while their code comes, and the phone's ticket hold:
 * the page's first code, small — no store, no ticket. Its own module, so its behaviour is rendered and checked in a test
 * (`ticket-frame.test.mjs`).
 */

/**
 * A part's frame while its code comes: in a frame of its own (the ticket), or filling the desk's frame it stands in. The
 * ticket's frame on a phone is as tall as the ticket stands the moment it comes (`ticket`: with its tabs, one form alone,
 * or the ladder drawn), so the tables under it hold still when it does.
 */
export function PartWait({ framed = false, ticket }: { framed?: boolean; ticket?: TicketFrame }) {
  return <div className={p.partWait} data-framed={framed ? '' : undefined} data-ticket={ticket} aria-busy="true" data-part-wait="" />;
}

/**
 * A part whose code did not come: its frame, as tall as its wait, still, with one quiet «Try again» — the rest of the page
 * stays. `slim` — a part whose wait has no frame (a ticket that may come as nothing): a line as tall as its «Try again».
 */
export function PartFell({ framed = false, slim = false, ticket, onAgain }: { framed?: boolean; slim?: boolean; ticket?: TicketFrame; onAgain: () => void }) {
  const w = useWords(POOL);
  return (
    <div className={p.partWait} data-framed={framed ? '' : undefined} data-slim={slim ? '' : undefined} data-ticket={ticket} data-part-fell="" role="status">
      <Quiet size="s" onClick={onAgain}>
        {w.again}
      </Quiet>
    </div>
  );
}

/**
 * A part in a frame of its own (the ticket, Earn's pick), or filling the desk's frame it stands in. A ticket that may come as
 * nothing (`null`: the trade closed, no position here, a DLMM pool that may be a stock's) has no frame while its code comes —
 * never one that stands and goes; its code that did not come says so all the same, on one slim line with its «Try again».
 */
export const FRAMED: LaterLook<TicketFrame | null> = {
  wait: (frame) => (frame === null ? null : <PartWait framed ticket={frame} />),
  fell: (again, frame) => (frame === null ? <PartFell framed slim onAgain={again} /> : <PartFell framed ticket={frame} onAgain={again} />),
};
export const FILLS: LaterLook = { wait: () => <PartWait />, fell: (again) => <PartFell onAgain={again} /> };

/**
 * The phone's ticket keeps its frame's height until it stands (`ticketHold`), where its code was not here
 * as the page came (`coming`): while its code comes, and a frame or two after it came — a ticket's first frame may be its
 * own state before its first reads land (a swap's wallet balance, the form Earn places) — so the tables under it never dip
 * for a frame and come back. The frame's height is the stylesheet's (`.ticketHold[data-hold][data-ticket]`); once the
 * ticket stands the hold lets go for good, and the ticket's height is its own. Its code here as the page came — no frame
 * stood, and nothing is held. Read once, as the page came: a code that comes later is the frame's to wait for.
 */
export function TicketHold({ frame, coming, children }: { frame: TicketFrame | null; coming: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // The ladder's frame is as tall as the ladder in the ticket's language: its words wrap at their own widths.
  const lang = useLang();
  const [held, setHeld] = useState(coming);
  useEffect(() => {
    const node = box.current;
    if (!held || !node) return;
    let watched: Element | null = null;
    let late = false;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      // The part as it stands: its frame, its fall, or the ticket (a part hidden while it waits again is not it).
      const part = [...node.children].find((child) => (child as HTMLElement).style.display !== 'none') ?? null;
      if (part !== watched) {
        if (watched) size.unobserve(watched);
        watched = part;
        if (part) size.observe(part);
      }
      const kind = part === null ? null : part.hasAttribute('data-part-wait') ? 'wait' : part.hasAttribute('data-part-fell') ? 'fell' : 'ticket';
      if (kind === 'ticket' && limit === undefined) limit = setTimeout(() => ((late = true), look()), TICKET_HOLD_MS);
      const floor = Number.parseFloat(getComputedStyle(node).minHeight) || 0;
      if (ticketHold({ part: kind, height: (part?.getBoundingClientRect().height ?? 0) / scaleOf(part), floor, late }) === 'hold') return;
      setHeld(false);
    };
    const size = new ResizeObserver(look);
    const kids = new MutationObserver(look);
    kids.observe(node, { childList: true });
    look();
    return () => {
      clearTimeout(limit);
      size.disconnect();
      kids.disconnect();
    };
  }, [held]);
  return (
    <div ref={box} className={p.ticketHold} data-ticket={frame ?? undefined} data-lang={lang} data-hold={held ? '' : undefined}>
      {children}
    </div>
  );
}
