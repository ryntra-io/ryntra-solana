import type { ReactNode } from 'react';
import { cx } from './cx';
import s from './ui.module.css';

export type PageKind = 'action' | 'studio' | 'cabinet' | 'desk';

/**
 * Four clean screen archetypes across every device class from tablet (768 px) to 45″ ultrawide (5120 px):
 * - `desk` — Type A (Full Trading Terminal up to `--zone-desk` 3120 px) or Type D (`grid` — wide catalogue/navigator up
 *   to `--zone-grid` 1760 px); `zone` narrows a standalone ticketed page (prediction market / pari) to `--zone-cabinet`.
 * - `action` — Type B (Compact Action Column `--page-compact` 500 px centered: Swap, Bridge, standalone forms).
 * - `studio` — Type C (Two-Column Studio `--zone-studio` 1320 px centered under a motionless section subbar: action
 *   column `--page-main` on the left + live preview / radar / transfers side-by-side on the right).
 * - `cabinet` — Type C (Two-Column Cabinet `--zone-cabinet` 1320 px centered under the same motionless section subbar:
 *   wide main table/settings on the left + `--page-side` summary card on the right).
 */
export function Page({
  kind = 'action',
  zone = false,
  grid = false,
  className,
  children,
  ...marks
}: {
  kind?: PageKind;
  zone?: boolean;
  grid?: boolean;
  className?: string;
  children: ReactNode;
} & { [mark: `data-${string}`]: string | undefined }) {
  return (
    <div {...marks} className={cx(s.page, className)} data-page={kind} data-zone={zone ? '' : undefined} data-grid={grid ? '' : undefined}>
      {children}
    </div>
  );
}

/**
 * The section's motionless subbar: the section's name, its tabs straight after it, and on the right a quiet mark of the
 * state. `compact` visually hides a redundant desktop heading when a compact card (`Swap · Bridge`) carries its own
 * tabs at the top of the card while keeping the `<h1>` accessible to screen readers and mobile.
 */
export function PageHead({ title, tabs, mark, compact = false, className }: { title: ReactNode; tabs?: ReactNode; mark?: ReactNode; compact?: boolean; className?: string }) {
  return (
    <div className={cx(s.pageHead, className)} data-page-head="" data-compact-head={compact ? '' : undefined}>
      <h1 className={s.pageTitle}>{title}</h1>
      {tabs ? <div className={s.pageTabs}>{tabs}</div> : null}
      <span className={s.pageGrow} />
      {mark ? <div className={s.pageMark}>{mark}</div> : null}
    </div>
  );
}

/**
 * The body of a page: the main column and the side column. A form's page lays them one under the other — its card at the
 * top in the middle, the side under it across the working zone; a cabinet's and a desk's set them side by side, the
 * side keeping `--page-side`. A narrow desk and a phone stand them one under the other, the side under the main one.
 * Without `side` the main column takes the page's whole width — a section's lists and tables.
 */
export function ActionBody({ side, sideLabel, studio = false, className, children }: { side?: ReactNode; sideLabel?: string; studio?: boolean; className?: string; children: ReactNode }) {
  // One shape with the side column and without it: the main column stays the same element when a ticket comes or goes —
  // a list under the cursor is never mounted again.
  return (
    <div className={cx(s.actionBody, className)} data-page-body="" data-side={side ? '' : undefined} data-studio={studio ? '' : undefined}>
      <div className={s.actionMain} data-page-main="">
        {children}
      </div>
      {side ? (
        <aside className={s.actionSide} data-page-side="" aria-label={sideLabel}>
          {side}
        </aside>
      ) : null}
    </div>
  );
}

/**
 * Panels side by side under a form: as many in a row as have ~360 px each, every one as tall as what it says; one that
 * does not fit takes the next row whole, so no hole stands beside a panel. On a phone, one under the other. `lead` —
 * on a desk the first panel keeps the side column's measure (a card — the coin as people will see it), the others share
 * the rest of the row.
 */
export function PanelRow({ lead = false, className, children }: { lead?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={cx(s.panelRow, className)} data-panel-row="" data-lead={lead ? '' : undefined}>
      {children}
    </div>
  );
}
