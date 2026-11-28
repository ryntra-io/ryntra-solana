/**
 * Futures on Phoenix in the terminal: the shelf's own switch, closed by default.
 *
 *   NEXT_PUBLIC_RYNTRA_FUTURES=open — the shelf stands: `/futures` answers, the rail and the menu lead to it, and the
 *                                     city's «closing only» mode does not hold on this screen;
 *   anything else, or nothing        — closed: the address answers 404 and «Futures» in the menu leads where it did.
 *
 * Who may place an order or move collateral stays the engine's gate on the server (`RYNTRA_PHOENIX_ORDERS`,
 * `RYNTRA_PHOENIX_COLLATERAL`): an open shelf with a closed engine shows the engine's answer.
 *
 * Pure data, no imports: the build's config reads the shelves, and they read this file.
 */

export const FUTURES_FLAG = 'NEXT_PUBLIC_RYNTRA_FUTURES';

export type FuturesMode = 'open' | 'closed';

export function futuresMode(value: string | null | undefined): FuturesMode {
  return typeof value === 'string' && value.trim() === 'open' ? 'open' : 'closed';
}

/** The switch of this build. Written out in full, so the build inlines it into the browser's code too. */
export const FUTURES_MODE: FuturesMode = futuresMode(process.env.NEXT_PUBLIC_RYNTRA_FUTURES);
export const FUTURES_OPEN: boolean = FUTURES_MODE === 'open';
