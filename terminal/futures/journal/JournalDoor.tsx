'use client';

import { useWords } from '@/city/lib/i18n/dict';
import { Kick, Panel, QuietLink } from '@/terminal/ui';
import { journalHref } from './journal-view';
import { JOURNAL } from './words';
import j from './journal.module.css';

/** The Portfolio's way into the futures journal of the wallet on screen: its name and the way in. */
export function JournalDoor({ owner, own }: { owner: string; own: boolean }) {
  const w = useWords(JOURNAL);
  return (
    <Panel pad="m" gap={12} edge label={w.doorTitle} className={j.panel}>
      <div className={j.head}>
        <Kick>{w.doorTitle}</Kick>
        <span className={j.grow} />
        <QuietLink size="s" href={journalHref(own ? null : owner)}>
          {w.doorOpen}
        </QuietLink>
      </div>
    </Panel>
  );
}
