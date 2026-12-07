'use client';

import { useEffect, useState } from 'react';
import { useExchange } from '@/city/lib/exchange/store';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { QuietLink } from '@/terminal/ui';
import { NOTE_SHOW_MS, clearFillNote, noteFor, useTicketFill } from '../prefill';
import { TODAY_PATH } from '../views';
import { DayStrip } from './DayStrip';
import { AGAIN_PARAM } from './state';
import { TODAY } from './words';
import t from './today.module.css';

/**
 * What the desk keeps beside its tabs from «Today»: the day's list, one tap from each market — and, in its place for a
 * minute, the one line said when a plan did not reach this market's ticket: it was read too long ago, the price left
 * its zone toward the stop, or the ticket was under a signature. An old or a left plan offers a new reading.
 */
export function DeskAside() {
  const w = useWords(TODAY);
  const lang = useLang();
  const symbol = useExchange((st) => st.symbol);
  const held = useTicketFill((st) => st.note);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!held) return;
    setNow(Date.now());
    const timer = window.setTimeout(clearFillNote, Math.max(0, held.at + NOTE_SHOW_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [held]);
  const note = noteFor(held, symbol, now);
  if (!note) return <DayStrip />;
  return (
    <p className={t.note} role="status" data-plan-note={note.kind}>
      <span>{note.kind === 'old' ? w.noteOld(digits(String(note.minutes), lang)) : note.kind === 'moved' ? w.noteMoved : w.noteBusy}</span>
      {note.kind === 'busy' ? null : (
        <QuietLink size="s" href={`${TODAY_PATH}?${AGAIN_PARAM}=1`}>
          {w.again}
        </QuietLink>
      )}
    </p>
  );
}
