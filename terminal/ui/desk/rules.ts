/**
 * Configurable desk layout rules — pure math, bounds, defaults, pointer/keyboard resizing, and safe browser storage
 * parsing. Shared by both full trading desks (chart + trades/book + ticket + bottom) and split ticketed desks
 * (main + ticket + optional bottom), each persisting under its own screen key `ryntra.desk.<screen>.v1`.
 */

/** The three resizable / collapsible regions of a desk. */
export type DeskPart = 'tape' | 'ticket' | 'bottom';
export const DESK_PARTS: readonly DeskPart[] = ['tape', 'ticket', 'bottom'];

/** Validated per-screen identifier used in storage keys and CSS custom properties. */
export const DESK_SCREEN_RE = /^[a-z0-9-]+$/;

/** Legacy storage key from the initial coin desk, read once as a fallback for the `coin` screen. */
export const LEGACY_COIN_DESK_KEY = 'ryntra.coin.desk.v1';

/** Per-screen storage key: `ryntra.desk.<screen>.v1`. */
export function deskKey(screen: string): string {
  return `ryntra.desk.${screen}.v1`;
}

/** Root CSS custom property name for a screen's desk part (used pre-paint to avoid layout shift). */
export function deskVar(screen: string, part: DeskPart, role?: 'fold' | 'auto' | 'body' | 'strip' | 'handle'): string {
  return role ? `--desk-${screen}-${part}-${role}` : `--desk-${screen}-${part}`;
}

/** Root CSS custom property toggled pre-paint when a screen's saved desk differs from standard defaults. */
export function deskResetVar(screen: string): string {
  return `--desk-${screen}-reset`;
}

/** What the person configured for one screen: each measure (null = default) and which parts are folded. */
export type DeskMemory = Readonly<{
  tape: number | null;
  ticket: number | null;
  bottom: number | null;
  folded: Readonly<Record<DeskPart, boolean>>;
}>;

export const DESK_EMPTY: DeskMemory = {
  tape: null,
  ticket: null,
  bottom: null,
  folded: { tape: false, ticket: false, bottom: false },
};

export type DeskBound = Readonly<{ min: number; max: number }>;
export type DeskLimits = Readonly<Record<DeskPart, DeskBound>>;
export type DeskFoldable = Readonly<Partial<Record<DeskPart, boolean>>>;

/** Trading desks fold the middle column and bottom panel; the right trading ticket always remains open. */
export const TRADING_FOLDABLE: Readonly<Record<DeskPart, boolean>> = {
  tape: true,
  ticket: false,
  bottom: true,
};

/** Split ticketed desks have no middle column; both ticket and bottom panels can fold. */
export const SPLIT_FOLDABLE: Readonly<Record<DeskPart, boolean>> = {
  tape: false,
  ticket: true,
  bottom: true,
};

/** Screen-level overrides for bounds, defaults, and geometry. */
export type DeskSpec = Readonly<{
  limits?: Partial<DeskLimits>;
  foldable?: DeskFoldable;
  mainMinW?: number;
  mainMinH?: number;
  gutter?: number;
  wideFrom?: number;
  hasTape?: boolean;
  defaultTicket?: number;
  defaultBottom?: number | null;
}>;

/** The visual gutter between panels on a trading desk. */
export const DESK_GUTTER = 8;
/** The interactive grab zone on a panel border. */
export const DESK_HANDLE = 4;
/** A folded side column keeps a narrow vertical strip with its label and unfold control. */
export const DESK_FOLDED_COL = 40;
/** A folded bottom panel (or stacked panel on mobile) keeps its header row. */
export const DESK_FOLDED_ROW = 44;
/** One arrow key step on a focused border handle. */
export const DESK_STEP = 16;
/** Faster keyboard step when holding Shift. */
export const DESK_STEP_FAST = 48;

/** Minimum width and height reserved for the primary panel. */
export const CHART_MIN_W = 420;
export const CHART_MIN_H = 300;

/** Default min/max bounds for each resizable panel. */
export const DESK_LIMITS: DeskLimits = {
  tape: { min: 220, max: 460 },
  ticket: { min: 320, max: 560 },
  bottom: { min: 132, max: 640 },
};

/** Hard global bounds accepted by the pre-paint boot script before screen-specific rules run. */
export const DESK_BOOT_BOUNDS: DeskLimits = {
  tape: { min: 180, max: 600 },
  ticket: { min: 260, max: 720 },
  bottom: { min: 100, max: 800 },
};

/** Trading desks display the middle trades/book column side-by-side from this container width. */
export const DESK_WIDE = 1080;

/** Tall trading desks give extra height to the bottom table so at least five rows stay visible. */
export const BOTTOM_TALL_FROM = 740;
export const BOTTOM_TALL_MAX = 320;

const clampTo = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Resolves the effective min/max bounds for a part given optional screen overrides. */
export function deskBound(part: DeskPart, limits?: Partial<DeskLimits>): DeskBound {
  const custom = limits?.[part];
  if (!custom) return DESK_LIMITS[part];
  const min = Number.isFinite(custom.min) && custom.min > 0 ? Math.round(custom.min) : DESK_LIMITS[part].min;
  const max = Number.isFinite(custom.max) && custom.max >= min ? Math.round(custom.max) : Math.max(min, DESK_LIMITS[part].max);
  return { min, max };
}

/** Whether the person has customized any size or folded state away from the standard layout. */
export function isDeskCustom(memory: DeskMemory): boolean {
  return (
    memory.tape !== null ||
    memory.ticket !== null ||
    memory.bottom !== null ||
    memory.folded.tape ||
    memory.folded.ticket ||
    memory.folded.bottom
  );
}

/** Standard default size for a part at the current desk container dimensions. */
export function deskDefault(part: DeskPart, deskWidth: number, deskHeight: number, spec?: DeskSpec): number {
  const w = Number.isFinite(deskWidth) && deskWidth > 0 ? deskWidth : 1156;
  const h = Number.isFinite(deskHeight) && deskHeight > 0 ? deskHeight : 760;
  switch (part) {
    case 'tape':
      return Math.round(clampTo(w * 0.1 + 136, 236, 320));
    case 'ticket':
      if (typeof spec?.defaultTicket === 'number' && Number.isFinite(spec.defaultTicket)) {
        const bound = deskBound('ticket', spec.limits);
        return Math.round(clampTo(spec.defaultTicket, bound.min, bound.max));
      }
      return Math.round(clampTo(w * 0.083 + 244, 330, 400));
    case 'bottom':
      if (typeof spec?.defaultBottom === 'number' && Number.isFinite(spec.defaultBottom)) {
        const bound = deskBound('bottom', spec.limits);
        return Math.round(clampTo(spec.defaultBottom, bound.min, bound.max));
      }
      return Math.round(
        h > BOTTOM_TALL_FROM
          ? clampTo(h * 0.24 + 20 + (h - BOTTOM_TALL_FROM) * 1.6, 180, BOTTOM_TALL_MAX)
          : clampTo(h * 0.24 + 20, 180, 260),
      );
  }
}

/** Whether a trading desk is wide enough to show its middle column beside the main area. */
export const deskWide = (deskWidth: number, wideFrom = DESK_WIDE): boolean => Number.isFinite(deskWidth) && deskWidth >= wideFrom;

/** Maximum allowed size for a part while preserving the primary area's minimum dimensions. */
export function deskMax(part: DeskPart, deskWidth: number, deskHeight: number, other: number, spec?: DeskSpec): number {
  const limit = deskBound(part, spec?.limits);
  const gutter = spec?.gutter ?? DESK_GUTTER;
  if (part === 'bottom') {
    if (!Number.isFinite(deskHeight) || deskHeight <= 0) return limit.max;
    const minH = spec?.mainMinH ?? CHART_MIN_H;
    return Math.max(limit.min, Math.min(limit.max, Math.floor(deskHeight - gutter - minH)));
  }
  if (!Number.isFinite(deskWidth) || deskWidth <= 0) return limit.max;
  const minW = spec?.mainMinW ?? CHART_MIN_W;
  const gutters = spec?.hasTape === false ? gutter : 2 * gutter;
  return Math.max(limit.min, Math.min(limit.max, Math.floor(deskWidth - minW - other - gutters)));
}

/** Clamps a user measure (or falls back to the screen default) within [min, max]. */
export function deskClamp(part: DeskPart, kept: number | null, deskWidth: number, deskHeight: number, other: number, spec?: DeskSpec): number {
  const limit = deskBound(part, spec?.limits);
  const max = deskMax(part, deskWidth, deskHeight, other, spec);
  const want = kept !== null && Number.isFinite(kept) ? kept : deskDefault(part, deskWidth, deskHeight, spec);
  return Math.round(Math.min(max, Math.max(limit.min, want)));
}

/**
 * Target measure under a pointer position. Side columns sit to the right of their border (moving left widens them);
 * bottom panels sit under their border (moving up grows them).
 */
export function deskAtPointer(part: DeskPart, pointer: number, farEdge: number, gutter = DESK_GUTTER): number {
  void part;
  return Math.round(farEdge - pointer - gutter / 2);
}

/**
 * Keyboard resize result on a focused separator handle:
 * - ArrowLeft / ArrowUp widen or heighten the controlled panel (`+step`);
 * - ArrowRight / ArrowDown narrow or shorten it (`-step`);
 * - Home / End jump to min / max;
 * - when `axis` is provided, orthogonal arrow keys return `null` so page scroll is preserved;
 * - returns null for unrelated keys.
 */
export function deskByKey(key: string, value: number, min: number, max: number, shift = false, axis?: 'x' | 'y'): number | null {
  const step = shift ? DESK_STEP_FAST : DESK_STEP;
  if (key === 'Home') return min;
  if (key === 'End') return max;
  if (axis !== 'y' && key === 'ArrowLeft') return Math.min(max, value + step);
  if (axis !== 'y' && key === 'ArrowRight') return Math.max(min, value - step);
  if (axis !== 'x' && key === 'ArrowUp') return Math.min(max, value + step);
  if (axis !== 'x' && key === 'ArrowDown') return Math.max(min, value - step);
  return null;
}

/** Reads and strictly validates persisted browser layout state; invalid, out-of-range, or non-foldable values fall back to default. */
export function readDeskMemory(raw: string | null, limits?: Partial<DeskLimits>, foldable?: DeskFoldable): DeskMemory {
  if (!raw) return DESK_EMPTY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DESK_EMPTY;
  }
  if (!parsed || typeof parsed !== 'object') return DESK_EMPTY;
  const row = parsed as Record<string, unknown>;
  const measure = (part: DeskPart): number | null => {
    const value = row[part];
    const bound = deskBound(part, limits);
    return typeof value === 'number' && Number.isFinite(value) && value >= bound.min && value <= bound.max ? Math.round(value) : null;
  };
  const folds = row.folded && typeof row.folded === 'object' ? (row.folded as Record<string, unknown>) : {};
  return {
    tape: measure('tape'),
    ticket: measure('ticket'),
    bottom: measure('bottom'),
    folded: {
      tape: foldable?.tape !== false && folds.tape === true,
      ticket: foldable?.ticket !== false && folds.ticket === true,
      bottom: foldable?.bottom !== false && folds.bottom === true,
    },
  };
}

/** Computed trading desk grid dimensions, accounting for narrow viewports, non-foldable parts, and folded strips. */
export function deskGrid(
  memory: DeskMemory,
  deskWidth: number,
  deskHeight: number,
  spec?: DeskSpec,
): Readonly<{ wide: boolean; tape: number; ticket: number; bottom: number }> {
  const hasTape = spec?.hasTape !== false;
  const wide = hasTape && deskWide(deskWidth, spec?.wideFrom);
  const tapeBound = deskBound('tape', spec?.limits);
  const ticketSpec = wide ? spec : { ...spec, hasTape: false };
  const ticketFolded = spec?.foldable?.ticket !== false && memory.folded.ticket;
  const tapeFolded = spec?.foldable?.tape !== false && memory.folded.tape;
  const bottomFolded = spec?.foldable?.bottom !== false && memory.folded.bottom;
  const ticketGuess = ticketFolded
    ? DESK_FOLDED_COL
    : deskClamp('ticket', memory.ticket, deskWidth, deskHeight, wide ? tapeBound.min : 0, ticketSpec);
  const tape = !wide ? 0 : tapeFolded ? DESK_FOLDED_COL : deskClamp('tape', memory.tape, deskWidth, deskHeight, ticketGuess, spec);
  const ticket = ticketFolded ? DESK_FOLDED_COL : deskClamp('ticket', memory.ticket, deskWidth, deskHeight, tape, ticketSpec);
  const bottom = bottomFolded ? DESK_FOLDED_ROW : deskClamp('bottom', memory.bottom, deskWidth, deskHeight, 0, spec);
  return { wide, tape, ticket, bottom };
}
