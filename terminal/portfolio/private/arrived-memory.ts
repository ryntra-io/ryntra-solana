'use client';

import { PRIVATE_NET } from '@/lib/privacy/network';
import { seal, unseal } from '@/lib/privacy/vault.client';
import { hidden, lookedAt, returned, seenOf, type Arrival, type OpenNow, type Seen } from './arrived';

/**
 * Where arrivals count from (`arrived.ts`), kept per wallet in the browser's sealed vault like the private
 * balance's other memories (`useRemembered.ts`): nothing of it goes to a server, clearing the site's data removes it.
 * One wallet's changes run one after another, so a look and a «Return» landing at once never lose each other; each
 * change reads the vault afresh, so a «Hide» or a «Return» another tab of the same browser wrote is never written over.
 * Where the vault cannot be used (a private window, blocked site data) this page keeps the memory for itself.
 */

const idOf = (owner: string) => `arrived:${PRIVATE_NET}:${owner}`;
const memory = new Map<string, Seen | null>();
const queue = new Map<string, Promise<unknown>>();

async function read(owner: string): Promise<Seen | null> {
  try {
    return seenOf(await unseal<unknown>(idOf(owner)));
  } catch {
    return memory.get(owner) ?? null;
  }
}

/** One change of one wallet's memory, after the ones before it; the vault is written once the change is made. */
function change(owner: string, next: (was: Seen | null) => Seen | null): Promise<Seen | null> {
  const run = (queue.get(owner) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const was = await read(owner);
      const now = next(was);
      if (now === was) return was;
      memory.set(owner, now);
      if (now) await seal(idOf(owner), now).catch(() => undefined);
      return now;
    });
  queue.set(owner, run);
  return run;
}

/** The private home page looked at the open wallet. */
export function lookAt(owner: string, now: OpenNow, at = Date.now()): Promise<Seen | null> {
  return change(owner, (was) => lookedAt(was, now, at));
}

/** A «Hide» of an arrival landed. */
export function noteHidden(owner: string, arrival: Arrival): Promise<Seen | null> {
  return change(owner, (was) => (was ? hidden(was, arrival) : was));
}

/** A «Return» to the wallet landed (`mint` — the ring's name of the coin; SOL when absent): what came back is not offered. */
export function noteReturned(owner: string, mint: string | undefined, raw: bigint): Promise<Seen | null> {
  return change(owner, (was) => (was ? returned(was, mint, raw) : was));
}
