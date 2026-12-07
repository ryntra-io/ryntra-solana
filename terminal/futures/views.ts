import { FUTURES_PATH } from './path.ts';

/**
 * The shelf's views, in the order they stand in its one switch: each its own address. The switch
 * (`FuturesViews`) stands in the head of every view and shows exactly this list, so a new view is one line here and its
 * name in `words.ts`.
 */
export type FuturesViewWord = 'viewDesk' | 'viewToday' | 'viewScreener' | 'viewJournal';

export type FuturesView = Readonly<{ id: string; word: FuturesViewWord; href: string }>;

/** The day's analysis of the market: up to five markets worth a look, each with a plan. */
export const TODAY_PATH = `${FUTURES_PATH}/today`;

/** Every market in one table, in ready-made views. */
export const SCREENER_PATH = `${FUTURES_PATH}/screener`;

/** The journal of a wallet's trades. */
export const JOURNAL_PATH = `${FUTURES_PATH}/journal`;

export const FUTURES_VIEWS: readonly FuturesView[] = [
  { id: 'desk', word: 'viewDesk', href: FUTURES_PATH },
  { id: 'today', word: 'viewToday', href: TODAY_PATH },
  { id: 'screener', word: 'viewScreener', href: SCREENER_PATH },
  { id: 'journal', word: 'viewJournal', href: JOURNAL_PATH },
];

/** The view an address stands in: the one whose own address it is or is under; any market's desk is the desk. */
export function viewAt(pathname: string, views: readonly FuturesView[] = FUTURES_VIEWS): string {
  const path = pathname.split(/[?#]/)[0]!.replace(/\/+$/, '');
  const own = views.find((view) => view.href !== FUTURES_PATH && (path === view.href || path.startsWith(`${view.href}/`)));
  return own?.id ?? views[0]!.id;
}
