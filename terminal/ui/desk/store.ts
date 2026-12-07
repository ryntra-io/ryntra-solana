import { create } from 'zustand';
import {
  DESK_BOOT_BOUNDS,
  DESK_EMPTY,
  DESK_FOLDED_COL,
  DESK_FOLDED_ROW,
  DESK_PARTS,
  DESK_SCREEN_RE,
  LEGACY_COIN_DESK_KEY,
  deskKey,
  deskResetVar,
  deskVar,
  isDeskCustom,
  readDeskMemory,
  type DeskFoldable,
  type DeskLimits,
  type DeskMemory,
  type DeskPart,
} from './rules.ts';

/**
 * Multi-screen browser storage for configurable desk panels (`ryntra.desk.<screen>.v1`).
 *
 * Zero layout shift on reload:
 * 1. The server always renders the standard default layout markup.
 * 2. `DESK_BOOT_SCRIPT` runs inside the terminal shell before the first paint, reading every saved
 *    `ryntra.desk.<screen>.v1` record and writing validated CSS custom properties onto `document.documentElement`.
 * 3. Hydration produces identical markup to the server, then `hydrateDesk(screen)` synchronizes Zustand state and
 *    keeps the root CSS custom properties in lockstep on every resize, fold, or reset.
 */

type DeskStoreState = Readonly<{
  byScreen: Readonly<Record<string, DeskMemory>>;
  read: Readonly<Record<string, boolean>>;
  foldable: Readonly<Record<string, DeskFoldable | undefined>>;
}>;

export const useDeskStore = create<DeskStoreState>(() => ({ byScreen: {}, read: {}, foldable: {} }));

function sanitizeFolded(memory: DeskMemory, foldable?: DeskFoldable): DeskMemory {
  if (!foldable) return memory;
  const tape = foldable.tape !== false && memory.folded.tape;
  const ticket = foldable.ticket !== false && memory.folded.ticket;
  const bottom = foldable.bottom !== false && memory.folded.bottom;
  if (tape === memory.folded.tape && ticket === memory.folded.ticket && bottom === memory.folded.bottom) return memory;
  return { ...memory, folded: { tape, ticket, bottom } };
}

/** Synchronizes a screen's saved sizes, folded state, and reset visibility to root CSS custom properties. */
export function syncDeskRoot(screen: string, memory: DeskMemory, foldable?: DeskFoldable): void {
  if (typeof document === 'undefined' || !DESK_SCREEN_RE.test(screen)) return;
  const safe = sanitizeFolded(memory, foldable);
  const style = document.documentElement.style;
  for (const part of DESK_PARTS) {
    const folded = safe.folded[part];
    const size = safe[part];
    if (size !== null) style.setProperty(deskVar(screen, part), `${size}px`);
    else style.removeProperty(deskVar(screen, part));
    if (folded) {
      style.setProperty(deskVar(screen, part, 'fold'), `${part === 'bottom' ? DESK_FOLDED_ROW : DESK_FOLDED_COL}px`);
      if (part === 'bottom') style.setProperty(deskVar(screen, part, 'auto'), 'auto');
      style.setProperty(deskVar(screen, part, 'body'), 'none');
      style.setProperty(deskVar(screen, part, 'strip'), 'flex');
      style.setProperty(deskVar(screen, part, 'handle'), 'none');
    } else {
      style.removeProperty(deskVar(screen, part, 'fold'));
      if (part === 'bottom') style.removeProperty(deskVar(screen, part, 'auto'));
      style.removeProperty(deskVar(screen, part, 'body'));
      style.removeProperty(deskVar(screen, part, 'strip'));
      style.removeProperty(deskVar(screen, part, 'handle'));
    }
  }
  if (isDeskCustom(safe)) style.setProperty(deskResetVar(screen), 'flex');
  else style.removeProperty(deskResetVar(screen));
}

/**
 * Pre-paint inline boot script (mounted in `TerminalShell`): wrapped in an IIFE so no globals leak onto `window`.
 * Reads every `ryntra.desk.<screen>.v1` record (plus the legacy `ryntra.coin.desk.v1` fallback when
 * `ryntra.desk.coin.v1` is absent) and writes validated CSS custom properties onto `document.documentElement` before
 * the first frame paints.
 */
export const DESK_BOOT_SCRIPT =
  `(function(){try{` +
  `var ds=document.documentElement.style,dp=['tape','ticket','bottom'],` +
  `db={tape:[${DESK_BOOT_BOUNDS.tape.min},${DESK_BOOT_BOUNDS.tape.max}],ticket:[${DESK_BOOT_BOUNDS.ticket.min},${DESK_BOOT_BOUNDS.ticket.max}],bottom:[${DESK_BOOT_BOUNDS.bottom.min},${DESK_BOOT_BOUNDS.bottom.max}]},` +
  `da=function(id,raw){if(!raw||!/^[a-z0-9-]+$/.test(id))return;var o;try{o=JSON.parse(raw)}catch(e){return}if(!o||typeof o!=='object')return;var f=o.folded&&typeof o.folded==='object'?o.folded:{},c=false,td=id==='coin'||id==='futures'||id==='pool';for(var j=0;j<3;j++){var p=dp[j],v=o[p],b=db[p];if(typeof v==='number'&&isFinite(v)&&v>=b[0]&&v<=b[1]){ds.setProperty('--desk-'+id+'-'+p,Math.round(v)+'px');c=true}if(f[p]===true&&!(td&&p==='ticket')){ds.setProperty('--desk-'+id+'-'+p+'-fold',(p==='bottom'?${DESK_FOLDED_ROW}:${DESK_FOLDED_COL})+'px');if(p==='bottom')ds.setProperty('--desk-'+id+'-'+p+'-auto','auto');ds.setProperty('--desk-'+id+'-'+p+'-body','none');ds.setProperty('--desk-'+id+'-'+p+'-strip','flex');ds.setProperty('--desk-'+id+'-'+p+'-handle','none');c=true}}if(c)ds.setProperty('--desk-'+id+'-reset','flex')};` +
  `var hc=false;` +
  `for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(!k)continue;var m=/^ryntra\\.desk\\.([a-z0-9-]+)\\.v1$/.exec(k);if(m){if(m[1]==='coin')hc=true;da(m[1],localStorage.getItem(k))}}` +
  `if(!hc){var lg=localStorage.getItem('${LEGACY_COIN_DESK_KEY}');if(lg)da('coin',lg)}` +
  `}catch(e){}})();`;

export function getDeskMemory(screen: string): DeskMemory {
  return useDeskStore.getState().byScreen[screen] ?? DESK_EMPTY;
}

export function useDeskMemory(screen: string): DeskMemory {
  return useDeskStore((st) => st.byScreen[screen] ?? DESK_EMPTY);
}

export function useDeskCustom(screen: string): boolean {
  return useDeskStore((st) => isDeskCustom(st.byScreen[screen] ?? DESK_EMPTY));
}

export type HydrateDeskOptions = Readonly<{
  fallbackKey?: string;
  limits?: Partial<DeskLimits>;
  foldable?: DeskFoldable;
}>;

/** Hydrates one screen's desk memory from `localStorage` once per session and syncs root CSS variables. */
export function hydrateDesk(screen: string, options?: HydrateDeskOptions): void {
  if (!DESK_SCREEN_RE.test(screen)) return;
  const st = useDeskStore.getState();
  if (st.read[screen]) {
    // Re-sanitize if a screen later supplies stricter foldable constraints.
    if (options?.foldable && !st.foldable[screen]) {
      const next = sanitizeFolded(st.byScreen[screen] ?? DESK_EMPTY, options.foldable);
      syncDeskRoot(screen, next, options.foldable);
      useDeskStore.setState((cur) => ({
        byScreen: { ...cur.byScreen, [screen]: next },
        foldable: { ...cur.foldable, [screen]: options.foldable },
      }));
    }
    return;
  }
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(deskKey(screen));
    if (raw === null && options?.fallbackKey) {
      raw = window.localStorage.getItem(options.fallbackKey);
    }
  } catch {
    raw = null;
  }
  const memory = readDeskMemory(raw, options?.limits, options?.foldable);
  syncDeskRoot(screen, memory, options?.foldable);
  useDeskStore.setState((cur) => ({
    byScreen: { ...cur.byScreen, [screen]: memory },
    read: { ...cur.read, [screen]: true },
    foldable: options?.foldable ? { ...cur.foldable, [screen]: options.foldable } : cur.foldable,
  }));
}

function keep(screen: string, memory: DeskMemory): void {
  if (!DESK_SCREEN_RE.test(screen)) return;
  const foldable = useDeskStore.getState().foldable[screen];
  const safe = sanitizeFolded(memory, foldable);
  syncDeskRoot(screen, safe, foldable);
  useDeskStore.setState((st) => ({
    byScreen: { ...st.byScreen, [screen]: safe },
    read: { ...st.read, [screen]: true },
  }));
  try {
    if (isDeskCustom(safe)) {
      window.localStorage.setItem(deskKey(screen), JSON.stringify(safe));
    } else {
      window.localStorage.removeItem(deskKey(screen));
      if (screen === 'coin') window.localStorage.removeItem(LEGACY_COIN_DESK_KEY);
    }
  } catch {
    /* Storage blocked: the desk layout holds for this visit. */
  }
}

/** Updates one part's saved measure; passing `null` returns that part to its default size. */
export function setDeskMeasure(screen: string, part: DeskPart, value: number | null): void {
  if (!useDeskStore.getState().read[screen]) {
    hydrateDesk(screen, { limits: DESK_BOOT_BOUNDS, fallbackKey: screen === 'coin' ? LEGACY_COIN_DESK_KEY : undefined });
  }
  const memory = getDeskMemory(screen);
  keep(screen, { ...memory, [part]: value === null ? null : Math.round(value) });
}

/** Collapses or expands one part of a screen's desk. */
export function setDeskFolded(screen: string, part: DeskPart, folded: boolean): void {
  if (!useDeskStore.getState().read[screen]) {
    hydrateDesk(screen, { limits: DESK_BOOT_BOUNDS, fallbackKey: screen === 'coin' ? LEGACY_COIN_DESK_KEY : undefined });
  }
  const foldable = useDeskStore.getState().foldable[screen];
  if (foldable?.[part] === false && folded) return;
  const memory = getDeskMemory(screen);
  if (memory.folded[part] === folded) return;
  keep(screen, { ...memory, folded: { ...memory.folded, [part]: folded } });
}

/** Restores every measure and folded panel of a screen's desk back to standard defaults. */
export function resetDesk(screen: string): void {
  keep(screen, DESK_EMPTY);
}

/** Test-only helper to clear in-memory desk state between unit tests. */
export function clearDeskStoreForTest(): void {
  useDeskStore.setState({ byScreen: {}, read: {}, foldable: {} });
}
