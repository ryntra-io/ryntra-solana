import { SOL_MINT, walletPage } from './menu.ts';
import { BOTS_ALSO, BRIDGE_PATH, COIN_PATH, KIT_PATH, SHELVES, STOCKS_PATH, shelfAt, shelfHref, shelfOn, type ShelfId, type View } from './shelves.ts';
import { TERMINAL_MODE, type TerminalMode } from './flag.ts';

/**
 * The phone's tab bar: five equal tabs of one height, the Agent a
 * tab like its neighbours. By default Market · Trade · Agent · Earn · Portfolio; each person may pick their own five in
 * the menu («Tabs at the bottom»). The choice lives on the device (`PHONE_TABS_KEY`) and is mirrored into a cookie
 * (`PHONE_TABS_COOKIE`), so the server paints the person's own bar in the first frame and it never jumps on load — as
 * the language does (`city/lib/i18n/langs.ts`).
 *
 * «Trade» is the switch Swap · Spot · Perps · Predictions · Stocks over the screens that already are, at their own
 * addresses; its tab opens the one the person chose last (`TRADE_KEY`).
 *
 * Pure data and pure functions, no React: the tests, the boot script and the server's page read it as it is.
 */

/** Every tab a person may put in the bar, in the bar's own order: a choice of five stands in this order. */
export const PHONE_TAB_IDS = ['market', 'trade', 'swap', 'spot', 'futures', 'predict', 'stocks', 'agents', 'earn', 'launch', 'bots', 'portfolio'] as const;
export type PhoneTabId = (typeof PHONE_TAB_IDS)[number];

/** How many tabs the bar holds. */
export const PHONE_TAB_MAX = 5;

/** The bar until the person picks their own. */
export const DEFAULT_PHONE_TABS: readonly PhoneTabId[] = ['market', 'trade', 'agents', 'earn', 'portfolio'];

/** The device's own memory of the choice, and its mirror the server reads. */
export const PHONE_TABS_KEY = 'ryntra.terminal.tabs';
export const PHONE_TABS_COOKIE = 'ryntra_terminal_tabs';

/** Trade's switch, in its order, and the device's memory of the one chosen last. */
export const TRADE_IDS = ['swap', 'spot', 'futures', 'predict', 'stocks'] as const;
export type TradeId = (typeof TRADE_IDS)[number];
export const TRADE_KEY = 'ryntra.terminal.trade';

/** The shelf whose screen a tab opens: a tab stands only while that shelf is on. */
const TAB_SHELF: Readonly<Record<Exclude<PhoneTabId, 'trade'>, ShelfId>> = {
  market: 'market',
  swap: 'swap',
  spot: 'market',
  futures: 'futures',
  predict: 'predict',
  stocks: 'market',
  agents: 'agents',
  earn: 'earn',
  launch: 'launch',
  bots: 'agents',
  portfolio: 'portfolio',
};

export function isPhoneTabId(value: unknown): value is PhoneTabId {
  return typeof value === 'string' && (PHONE_TAB_IDS as readonly string[]).includes(value);
}

export function isTradeId(value: unknown): value is TradeId {
  return typeof value === 'string' && (TRADE_IDS as readonly string[]).includes(value);
}

/** A choice in the bar's order, each tab once. */
export function ordered(ids: Iterable<PhoneTabId>): PhoneTabId[] {
  const set = new Set(ids);
  return PHONE_TAB_IDS.filter((id) => set.has(id));
}

/** The choice as the device keeps it: the ids, apart by dots (a cookie's value needs no escaping). */
export function phoneTabsText(ids: readonly PhoneTabId[]): string {
  return ordered(ids).join('.');
}

/**
 * The choice read back from the device or the cookie: one to five known tabs, each once. Anything else — nothing kept,
 * an unknown id, a tab twice, more than five — is the default bar.
 */
export function parsePhoneTabs(raw: string | null | undefined): PhoneTabId[] {
  if (typeof raw !== 'string' || !raw.trim()) return [...DEFAULT_PHONE_TABS];
  const parts = raw.trim().split('.');
  if (parts.length > PHONE_TAB_MAX || !parts.every(isPhoneTabId) || new Set(parts).size !== parts.length) return [...DEFAULT_PHONE_TABS];
  return ordered(parts);
}

/** The cookie's own line: a year, the whole site. */
export function phoneTabsCookie(ids: readonly PhoneTabId[]): string {
  return `${PHONE_TABS_COOKIE}=${phoneTabsText(ids)}; path=/; max-age=31536000; samesite=lax`;
}

/**
 * Runs before the first paint: mirrors the device's kept choice into the cookie, so every next page comes from the server
 * with the person's own bar. A choice that does not read is left alone (the bar is the default then).
 */
export const PHONE_TABS_BOOT_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(PHONE_TABS_KEY)});if(t&&/^[a-z]+(\\.[a-z]+){0,4}$/.test(t))document.cookie=${JSON.stringify(`${PHONE_TABS_COOKIE}=`)}+t+${JSON.stringify('; path=/; max-age=31536000; samesite=lax')}}catch(e){}`;

/** A choice after the person turns one tab on or off: a sixth never stands, and the last one never goes. */
export function toggledTabs(ids: readonly PhoneTabId[], id: PhoneTabId): PhoneTabId[] {
  if (ids.includes(id)) return ids.length > 1 ? ordered(ids.filter((one) => one !== id)) : [...ids];
  return ids.length >= PHONE_TAB_MAX ? [...ids] : ordered([...ids, id]);
}

/** Whether a tab's screen is on. Trade stands while any of its switch's screens does. */
export function tabOn(id: PhoneTabId, view: View, mode: TerminalMode = TERMINAL_MODE): boolean {
  if (view === 'preview') return true;
  if (id === 'trade') return TRADE_IDS.some((one) => tradeOn(one, mode));
  return shelfOn(TAB_SHELF[id], mode);
}

/** Whether one of Trade's screens is on. */
export function tradeOn(id: TradeId, mode: TerminalMode = TERMINAL_MODE): boolean {
  return shelfOn(TAB_SHELF[id], mode);
}

/** The tabs the bar draws: the person's choice, without a tab whose screen is off. */
export function tabsShown(ids: readonly PhoneTabId[], view: View, mode: TerminalMode = TERMINAL_MODE): PhoneTabId[] {
  return ordered(ids).filter((id) => tabOn(id, view, mode));
}

/** The address of each of Trade's screens: their own, as the menu leads to them. */
export function tradeHref(id: TradeId): string {
  if (id === 'spot') return `${COIN_PATH}/${SOL_MINT}`;
  if (id === 'stocks') return STOCKS_PATH;
  return SHELVES[id].path;
}

function trimmed(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] ?? '';
  return path.length > 1 ? path.replace(/\/+$/, '') : path || '/';
}

const under = (path: string, own: string) => path === own || path.startsWith(`${own}/`);

/** Which of Trade's screens an address is, or null: the bridge is Swap's, a coin's own screen is the Spot. */
export function tradeAt(pathname: string): TradeId | null {
  const path = trimmed(pathname);
  if (under(path, SHELVES.swap.path) || under(path, BRIDGE_PATH)) return 'swap';
  if (under(path, COIN_PATH)) return 'spot';
  if (under(path, SHELVES.futures.path)) return 'futures';
  if (under(path, SHELVES.predict.path)) return 'predict';
  if (under(path, STOCKS_PATH)) return 'stocks';
  return null;
}

/** A tab's address in this view; Trade opens the screen chosen last, Swap until there is one. */
export function tabHref(id: PhoneTabId, view: View, lastTrade: TradeId | null = null): string {
  if (view === 'preview') return `${KIT_PATH}/${id === 'trade' ? 'swap' : TAB_SHELF[id]}`;
  if (id === 'trade') return tradeHref(lastTrade ?? 'swap');
  if (id === 'spot' || id === 'stocks') return tradeHref(id);
  if (id === 'bots') return BOTS_ALSO[0]!;
  return shelfHref(TAB_SHELF[id], 'live');
}

/**
 * The tab lit at an address, among the tabs the bar draws: one of Trade's screens lights its own tab where the person put
 * it in the bar, else Trade; a bot's page lights Bots, never the Agent; a wallet's
 * own pages stand in the Portfolio; anything else, its shelf's tab.
 */
export function tabLit(pathname: string, shown: readonly PhoneTabId[]): PhoneTabId | null {
  const path = trimmed(pathname);
  const has = (id: PhoneTabId) => shown.includes(id);
  if (path === KIT_PATH || path.startsWith(`${KIT_PATH}/`)) {
    const shelf = shelfAt(path);
    if (!shelf) return null;
    const own = PHONE_TAB_IDS.find((id) => id !== 'trade' && id !== 'spot' && id !== 'stocks' && id !== 'bots' && TAB_SHELF[id] === shelf) ?? null;
    if (own && has(own)) return own;
    return shelf === 'swap' && has('trade') ? 'trade' : null;
  }
  const trade = tradeAt(path);
  if (trade) {
    if (has(trade)) return trade;
    if (has('trade')) return 'trade';
    // The Market's own screens — a coin's, the stocks — light the Market where neither stands.
    return (trade === 'spot' || trade === 'stocks') && has('market') ? 'market' : null;
  }
  if (BOTS_ALSO.some((own) => under(path, own))) return has('bots') ? 'bots' : null;
  if (walletPage(path)) return has('portfolio') ? 'portfolio' : null;
  const shelf = shelfAt(path);
  if (!shelf) return null;
  const own = PHONE_TAB_IDS.find((id) => id !== 'trade' && id !== 'spot' && id !== 'stocks' && id !== 'bots' && TAB_SHELF[id] === shelf) ?? null;
  return own && has(own) ? own : null;
}

/** Whether the Agent has a place in the bar; without it, the header keeps one button to the agent's screen. */
export function agentInBar(shown: readonly PhoneTabId[]): boolean {
  return shown.includes('agents');
}
