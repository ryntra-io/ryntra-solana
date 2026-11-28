/**
 * The one memory of «Private» for the whole terminal.
 *
 * - One mode, one switch in the terminal's header; every screen with a private path reads it.
 * - Those memories are read once: a person who ever turned private on starts private; then they are gone.
 * - A screen without a private path yet stays open under the mode and says so with one quiet mark (`privatePath`).
 *
 * Pure: the browser's storage is read and written by the switch's store (`PrivacyToggle.tsx`); the mode is a
 * per-viewer convenience, nothing that must survive or travel.
 */

export type PrivateMode = 'open' | 'private';

/** Where the browser keeps the mode. */
export const MODE_KEY = 'ryntra.private.mode.v2';

/** Where the memories before the one mode lived: per screen and «Invoices»' own. */
export const OLD_KEYS: Readonly<{ screens: string; invoices: string }> = Object.freeze({
  screens: 'ryntra.private.mode.v1',
  invoices: 'ryntra.money.invoices.mode',
});

/** The mode as the browser kept it; anything else — nothing kept yet — is null, never an error. */
export function readMode(text: string | null | undefined): PrivateMode | null {
  return text === 'private' || text === 'open' ? text : null;
}

export function writeMode(mode: PrivateMode): string {
  return mode;
}

/**
 * The mode the old memories carry over: private if the person ever turned private on — on any screen, or on
 * «Invoices» before the shared memory; open otherwise. What cannot be read carries nothing.
 */
export function carriedMode(screens: string | null | undefined, invoices: string | null | undefined): PrivateMode {
  if (invoices === 'private') return 'private';
  if (!screens) return 'open';
  let raw: unknown;
  try {
    raw = JSON.parse(screens);
  } catch {
    return 'open';
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'open';
  const { ever, by } = raw as { ever?: unknown; by?: unknown };
  if (ever === true) return 'private';
  const chosen = by && typeof by === 'object' && !Array.isArray(by) ? Object.values(by as Record<string, unknown>) : [];
  return chosen.includes('private') ? 'private' : 'open';
}

/** The mode a page starts in: the one memory once kept; before that, what the old memories carry. */
export function startMode(now: string | null | undefined, screens: string | null | undefined, invoices: string | null | undefined): PrivateMode {
  return readMode(now) ?? carriedMode(screens, invoices);
}

/** The browser's storage as the mode uses it — `window.localStorage`, or a stand's stand-in. */
export type Keeper = Readonly<{
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}>;

/** The mode the storage holds now: the one memory, else what the old ones carry (nothing is written). */
export function modeIn(store: Keeper): PrivateMode {
  const now = readMode(store.getItem(MODE_KEY));
  return now ?? carriedMode(store.getItem(OLD_KEYS.screens), store.getItem(OLD_KEYS.invoices));
}

/**
 * Once per page: the old memories become the one mode and are forgotten. Nothing kept anywhere — nothing is written;
 * the one memory already kept — the old ones are only forgotten.
 */
export function settle(store: Keeper): void {
  const screens = store.getItem(OLD_KEYS.screens);
  const invoices = store.getItem(OLD_KEYS.invoices);
  if (screens === null && invoices === null) return;
  if (readMode(store.getItem(MODE_KEY)) === null) store.setItem(MODE_KEY, writeMode(carriedMode(screens, invoices)));
  store.removeItem(OLD_KEYS.screens);
  store.removeItem(OLD_KEYS.invoices);
}

/**
 * The root element's mark of the mode (`html[data-private]`): the shell's accent and the header's switch are lit by it,
 * so they are lit from the first paint. `PRIVATE_BOOT_SCRIPT` sets it as the page is parsed; the store follows.
 */
export const PRIVATE_ATTR = 'data-private';

/**
 * Runs as the page is parsed, before the first paint: the one memory to the root element — and, before it was ever
 * kept, what the old memories carry (`carriedMode`, read from their text: `"ever":true` or a screen kept `"private"`),
 * so a person who moves over is private from the first paint too.
 */
export const PRIVATE_BOOT_SCRIPT = `try{var s=localStorage,m=s.getItem('${MODE_KEY}');if(m!=='private'&&m!=='open'){var o=s.getItem('${OLD_KEYS.screens}')||'';m=s.getItem('${OLD_KEYS.invoices}')==='private'||/"ever":true|:"private"/.test(o)?'private':'open'}if(m==='private')document.documentElement.setAttribute('${PRIVATE_ATTR}','')}catch(e){}`;

/** The other mode: the switch's one tap. */
export function turned(mode: PrivateMode): PrivateMode {
  return mode === 'private' ? 'open' : 'private';
}

/**
 * The screens that have a private path today — their address, or the start of it: the Swap, the Portfolio (the private
 * balance) and the private pages behind links. A screen private only in part says so itself while that part stands
 * (`usePrivateHere`): «Money» on its «Invoices» and «Payouts», a coin's ticket and a pool's for a checked stock. Every
 * other screen — the Market, Earn, the Agents, the Bots, Launch — stays open under the mode, with one quiet mark.
 */
export const PRIVATE_PATHS: readonly `/${string}`[] = Object.freeze(['/swap', '/portfolio', '/private']);

/** Whether the screen at this address has a private path of its own. */
export function privatePath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return PRIVATE_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

/**
 * What the header shows for the mode on a screen:
 * - `hidden` — the build has no private mode: no switch at all;
 * - `open` — the mode is off;
 * - `private` — on, and this screen goes private;
 * - `open-here` — on, but this screen has no private path yet: it works in the open, the form as it is.
 */
export type ModeShown = 'hidden' | 'open' | 'private' | 'open-here';

export function modeShown(open: boolean, mode: PrivateMode, here: boolean): ModeShown {
  if (!open) return 'hidden';
  if (mode === 'open') return 'open';
  return here ? 'private' : 'open-here';
}
