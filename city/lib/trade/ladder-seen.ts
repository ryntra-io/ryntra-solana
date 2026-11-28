import { create } from 'zustand';

/**
 * What the ladder's store (`pro-store.ts`) knows of a coin's market, for a page that reads it before the
 * store's code — and the ticket's — is there: the pool's page frames its ticket on a phone by it while the ticket's code
 * comes (`terminal/pool/PoolScreen.tsx`). A person who opened the coin's ticket on its own page had its ladder read;
 * the pool's ticket then comes with the ladder drawn at once (≈800 px), or with no Limit tab at all — never on the
 * ladder's wait the page framed for it (#2075 review: the tables under it jumped ≈400 px, or by 25–81 px).
 *
 * The store writes it whenever its market changes; nothing else does. Its own code stays out of the page's first.
 */

/** `ladder` — read, with a ladder: the Limit tab draws it at once; `none` — read without one: no Limit tab. */
export type LadderSeen = 'ladder' | 'none';

type Market = Readonly<{ status: 'none' | 'loading' | 'ready' | 'failed'; value: unknown }>;

/**
 * How a coin's market stands for a ticket that comes now: read with a pool for a ladder — the ladder; read without one — no
 * Limit tab; not read yet, being read, or a read that failed — null: the Limit tab stands on its wait. A failed read is read
 * again by the ticket that shows it (`open()` of the store, `useLadderHere`): its tab stands on its wait while it is, never
 * gone and back. Pure.
 */
export function seenOf(market: Market): LadderSeen | null {
  if (market.status !== 'ready') return null;
  return market.value ? 'ladder' : 'none';
}

/**
 * The same for a ticket that stands (`PoolSide.tsx`, its `noLadder`): a read that failed since it came — no Limit tab; the
 * failed read it came on (`came`: the store's market as the ticket first drew) is the one it reads again, and its tab
 * waits meanwhile, as the page framed it (`seenOf`). Pure.
 */
export function seenHere(market: Market, came: Market | null): LadderSeen | null {
  if (market.status === 'failed') return market === came ? null : 'none';
  return seenOf(market);
}

type State = Readonly<{ mint: string | null; seen: LadderSeen | null }>;

export const useLadderSeen = create<State>(() => ({ mint: null, seen: null }));

/** The store's coin and its market, as they stand now: written once per change. */
export function seeLadder(mint: string | null, market: Market): void {
  const seen = seenOf(market);
  const now = useLadderSeen.getState();
  if (now.mint !== mint || now.seen !== seen) useLadderSeen.setState({ mint, seen });
}

/** The coin's market as the store last knew it; null where the store holds another coin, or none read yet. */
export function ladderSeen(state: State, mint: string): LadderSeen | null {
  return state.mint === mint ? state.seen : null;
}
