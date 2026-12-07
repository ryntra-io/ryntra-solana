/**
 * A market's whole question, for a market whose name was cut at the program's 64 bytes: its creation's memo carries
 * the question whole (`creationMemo`), and it stands in place of the name wherever the market is shown — only when it
 * continues the name (`questionInMemo`). The chain's own name stands until the memo is read, and whenever it cannot be.
 *
 * A creation's memo never changes: once read, it is kept. A read that failed is not asked again for a minute. Markets
 * whose names are not cut cost nothing here.
 */

import { questionInMemo } from "./action.ts";
import { readCreationMemo } from "./chain.server.ts";
import { QUESTION_CUT } from "./constants.ts";
import type { MarketState } from "./market.ts";

export type CreationNote = Readonly<{ read: boolean; memo: string | null }>;

const notes = new Map<string, CreationNote & Readonly<{ until: number }>>();
const NOTE_RETRY_MS = 60_000;
/** The memos one list asks the chain for at most; the rest come on the next read, the name standing until then. */
const READS_AT_ONCE = 12;

/** The memo of a market's creation, read once and kept. */
export async function creationNote(market: string, read: (market: string) => Promise<CreationNote> = readCreationMemo): Promise<CreationNote> {
  const kept = notes.get(market);
  if (kept && (kept.read || Date.now() < kept.until)) return kept;
  const note = await read(market).catch(() => ({ read: false, memo: null }));
  if (notes.size >= 2_000) notes.clear();
  notes.set(market, { ...note, until: Date.now() + NOTE_RETRY_MS });
  return note;
}

const cut = (name: string) => name.endsWith(QUESTION_CUT);

/**
 * The markets with their whole questions as their names, where a creation's memo gives one. Markets whose names are
 * whole are returned as they are; a memo already read costs nothing, and at most a dozen new ones are read at once.
 */
export async function withWholeQuestions<M extends Pick<MarketState, "address" | "name">>(markets: readonly M[], read?: (market: string) => Promise<CreationNote>): Promise<M[]> {
  const asked = markets.filter((m) => cut(m.name) && !notes.get(m.address)?.read).slice(0, READS_AT_ONCE);
  await Promise.all(asked.map((m) => creationNote(m.address, read)));
  return markets.map((m) => {
    if (!cut(m.name)) return m;
    const kept = notes.get(m.address);
    const whole = kept?.read ? questionInMemo(m.name, kept.memo) : null;
    return whole ? { ...m, name: whole } : m;
  });
}

/** Tests start from nothing read. */
export function forgetNotes(): void {
  notes.clear();
}
