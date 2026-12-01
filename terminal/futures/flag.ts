/**
 * Futures on Phoenix in the terminal: the shelf's own switch — open.
 *
 *   nothing, or any value but one — open: `/futures` answers, the rail and the menu lead to it, and the city's «closing
 *                                     only» mode does not hold on this screen.
 *
 * Who may open a position or bring collateral is the engine's on the server, open as well (`RYNTRA_PHOENIX_ORDERS`,
 * `RYNTRA_PHOENIX_COLLATERAL`: only `closed` stops them, and never a close, a cancel or a withdrawal).
 *
 * Pure data, no imports: the build's config reads the shelves, and they read this file.
 */

export const FUTURES_FLAG = 'NEXT_PUBLIC_RYNTRA_FUTURES';

export type FuturesMode = 'open' | 'closed';

export function futuresMode(value: string | null | undefined): FuturesMode {
  return typeof value === 'string' && value.trim().toLowerCase() === 'closed' ? 'closed' : 'open';
}

/** The switch of this build. Written out in full, so the build inlines it into the browser's code too. */
export const FUTURES_MODE: FuturesMode = futuresMode(process.env.NEXT_PUBLIC_RYNTRA_FUTURES);
export const FUTURES_OPEN: boolean = FUTURES_MODE === 'open';
