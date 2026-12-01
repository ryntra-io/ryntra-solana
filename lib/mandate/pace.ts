/**
 * The agent's pace on Jupiter. Jupiter's limit is the organisation's: one window for every request of the key
 * (the Developer plan, about ten a second — skill `jupiter-truth` §3), a person's own swap among them. The agent's passes
 * work several mandates at once (`./tick.server.ts` `PASS_WORKERS`), so they ask at a steady pace of their own, never in
 * bursts: each call of the venue that asks Jupiter (a buy's route, a sale's route, a quote of what it holds) waits for its
 * slot. The full pass every five minutes and the exit pass every minute together stay under half the window
 * (`AGENT_JUPITER_PER_SECOND`), and the rest is people's.
 *
 * What the pace does not do: it never refuses an ask — the agent's own exit, her stop above all, always gets its turn; only
 * a buy also looks at the shared window and waits while it is low (`TickDeps.jupiterRoom`). Nothing here retries.
 */

import type { Venue } from "./tick.server.ts";

/**
 * Asks a second each pass may make of Jupiter: the full pass and the minute's exit pass — five of the window's ten.
 * `copyStop` — the quotes of the coins her copies hold, for their own stop (`../wallet-watch/copy-stop.ts`): one a
 * second while the copies' minute lasts — about forty coins a minute; with more held, each coin's turn comes round
 * (`stopRound`, and the pass's own round of copies).
 */
export const AGENT_JUPITER_PER_SECOND = Object.freeze({ full: 3, exit: 2, copyStop: 1 });

export type Pacer = Readonly<{ take(): Promise<void> }>;

/** A pacer of `perSecond` asks a second, one slot after another; `sleep` and `now` are the tests' to hand in. */
export function createPacer(perSecond: number, deps: Readonly<{ now?: () => number; sleep?: (ms: number) => Promise<void> }> = {}): Pacer {
  if (!(perSecond > 0)) throw new Error("A pace is some asks a second.");
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const gap = 1_000 / perSecond;
  let nextAt = 0;
  return {
    async take() {
      const at = now();
      const slot = Math.max(at, nextAt);
      nextAt = slot + gap;
      if (slot > at) await sleep(slot - at);
    },
  };
}

/** The venue whose asks of Jupiter wait for the pacer's slot; what landed is read from the chain, not Jupiter, and is not paced. */
export function pacedVenue(venue: Venue, pacer: Pacer): Venue {
  return {
    buy: async (...args) => {
      await pacer.take();
      return venue.buy(...args);
    },
    received: (signature, receiver) => venue.received(signature, receiver),
    worth: async (...args) => {
      await pacer.take();
      return venue.worth(...args);
    },
    ...(venue.sell
      ? {
          sell: async (...args: Parameters<NonNullable<Venue["sell"]>>) => {
            await pacer.take();
            return venue.sell!(...args);
          },
        }
      : {}),
  };
}
