/* The Swap screen's old tabs and where they lead now — pure and server-safe: the Swap page reads it before anything is
   drawn, so it imports nothing. */

/* ── the old tabs' addresses ───────────────────────────── */

/**
 * Where an address of the Swap screen's old tabs leads now: the limit to the coin's
 * own page (the spot), the bridge to its own page, a transfer to the Portfolio, where it stands until «Money» has a
 * screen; the swap, or nothing, stays. One step: the old address is replaced, never kept in the history.
 */
export type Leave = 'coin' | 'bridge' | 'send' | null;

/** The Swap screen on its «Swap» tab. */
export const SWAP_PATH = '/swap';

/** The same Swap screen on its «Bridge» tab: the bridge is a tab of the swap's form again, with an address of its own. */
export const BRIDGE_PATH = '/bridge';

export function leaveOf(tab: string | null | undefined): Leave {
  if (tab === 'limit') return 'coin';
  if (tab === 'bridge') return 'bridge';
  if (tab === 'send') return 'send';
  return null;
}
