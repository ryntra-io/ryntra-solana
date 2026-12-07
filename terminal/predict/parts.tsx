'use client';

import type { ReactNode } from 'react';
import { cx } from '@/terminal/ui';
import v from './predict.module.css';

/** The rows while the first read is on its way: the same height as the rows they stand for. */
export function Bones({ n, label }: { n: number; label: string }) {
  return (
    <div className={v.bones} role="status" aria-label={label} aria-busy="true">
      {Array.from({ length: n }, (_, at) => (
        <span key={at} className={v.boneRow} aria-hidden="true">
          <span className={v.boneDisc} />
          <span className={v.bone} />
          <span className={v.grow} />
          <span className={cx(v.bone, v.boneShort)} />
        </span>
      ))}
    </div>
  );
}

/** The cards while the first read is on its way: the grid's own columns, each bone the height of a card. */
export function CardBones({ n, label }: { n: number; label: string }) {
  return (
    <div className={v.cards} role="status" aria-label={label} aria-busy="true">
      {Array.from({ length: n }, (_, at) => (
        <span key={at} className={v.cardBone} aria-hidden="true">
          <span className={cx(v.bone, v.boneShort)} />
          <span className={v.bone} />
          <span className={v.grow} />
          <span className={cx(v.bone, v.boneShort)} />
          <span className={v.bone} />
        </span>
      ))}
    </div>
  );
}

/** One warm line over what is shown, when the last refresh did not come: what stands here is from an earlier read. */
export function Stale({ show, line }: { show: boolean; line: string }) {
  return show ? (
    <p className={v.line} role="status" data-stale="">
      {line}
    </p>
  ) : null;
}

/**
 * The list with nothing to show — no market yet, none open, nothing matches, or it did not load (flare): one sentence
 * at the list's own left line, in the page's rhythm, and its one quiet way on beside it. Never a box across the screen:
 * the action that fills the list stands right by the words.
 */
export function Quietly({ line, down = false, children }: { line: string; down?: boolean; children?: ReactNode }) {
  return (
    <div className={v.quietly} role="status" data-down={down ? '' : undefined}>
      <span>{line}</span>
      {children}
    </div>
  );
}

/** One line where rows would stand — empty, nothing matches, or did not load (flare) — and its one quiet way on. */
export function Nothing({ line, down = false, children }: { line: string; down?: boolean; children?: ReactNode }) {
  return (
    <div className={v.none} role="status" data-down={down ? '' : undefined}>
      <span>{line}</span>
      {children}
    </div>
  );
}
