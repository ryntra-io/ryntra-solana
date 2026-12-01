/**
 * The list sources on Ryntra's server (`app/api/v1/privacy/gate`, and the relay's own gate — `relayGate`): the same as
 * `sources.ts`, with the SDN list (`ofac.ts`) connected. Its daily read keeps the function alive until it lands — a read
 * left behind an answer would freeze with the function and time out on the thaw, and the list would age towards «the
 * check is not answering» on a quiet server — and tells the server's log how it went, never an address.
 *
 * One copy of the list for every instance: the Guard store keeps what the daily check or any instance last
 * read (`privacyGateList`), and a process takes it before it reads the thirty-megabyte file itself.
 */

import { after } from 'next/server.js';

import { getGuardRuntime } from '../../guard/runtime.ts';
import type { PrivateNetwork } from '../network.ts';
import type { Mark } from './core.ts';
import { ofacFeed, ofacLine, ofacSource, storedOf, type OfacCache, type OfacEvent, type OfacList, type StoredOfacList } from './ofac.ts';
import { gateSettings, type Env, type GateSettings } from './settings.ts';
import { screen, sourceFor as sourceOf, type ListSource } from './sources.ts';

/** The promise form goes to the platform's waitUntil at once; outside a request there is nothing to keep alive. */
function keepAlive(run: Promise<void>): void {
  try {
    after(run);
  } catch {
    /* not in a request */
  }
}

/** The SDN list's events in the server's log: a list read is news, anything else a warning. */
export function logOfac(event: OfacEvent): void {
  const line = ofacLine(event);
  if (event.event === 'read' || (event.event === 'probe' && event.ok)) console.info(line);
  else console.warn(line);
}

const GATE_COLLECTION = 'privacyGateList';
const OFAC_KEY = 'ofac:sol';

/** The shared copy in the Guard store. A store that cannot be had answers nothing and keeps nothing — the process's own list stands. */
export const ofacCache: OfacCache = Object.freeze({
  read: async () => getGuardRuntime().store.collection<StoredOfacList>(GATE_COLLECTION).get(OFAC_KEY),
  write: async (list: StoredOfacList) => getGuardRuntime().store.collection<StoredOfacList>(GATE_COLLECTION).set(OFAC_KEY, list),
});

/** What the daily check does with a list it read: the shared copy every instance answers from. */
export function keepOfac(list: OfacList): Promise<void> {
  return ofacCache.write(storedOf(list));
}

/** One list per server process, shared by every question it answers. */
const FEED = ofacFeed({ keepAlive, log: logOfac, cache: ofacCache });

export function sourceFor(settings: GateSettings): ListSource {
  return settings.source === 'ofac' ? ofacSource(FEED, settings.list) : sourceOf(settings);
}

/** The gate as the relay asks it before it sends a transaction (`relay-gate.ts`): the pause, the list's age, the marks. */
export type RelayGateAnswer = Readonly<{ paused: boolean; stale: boolean; marks: Readonly<Record<string, Mark>> }>;

/**
 * The relay's question: the same settings and the same list as the page's gate, asked on the server for the
 * session's wallet and every account a transaction names. Off the test network the empty source is no answer.
 */
export async function relayGate(addresses: readonly string[], network: PrivateNetwork, env: Env = process.env): Promise<RelayGateAnswer> {
  const settings = gateSettings(env);
  const source = sourceFor(settings);
  const marks = await screen(source, addresses, { testNetwork: network === 'devnet' });
  let stale = false;
  try {
    stale = Object.values(marks).some((mark) => mark === 'unchecked') && source.stale?.() === true;
  } catch {
    stale = false;
  }
  return { paused: settings.paused, stale, marks };
}
