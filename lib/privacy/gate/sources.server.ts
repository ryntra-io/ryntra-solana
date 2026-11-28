/**
 * The list sources on Ryntra's server (`app/api/v1/privacy/gate`): the same as `sources.ts`, with the SDN list
 * (`ofac.ts`) connected. Its daily read keeps the function alive until it lands — a read left behind an answer would
 * freeze with the function and time out on the thaw, and the list would age towards «the check is not answering» on
 * a quiet server — and tells the server's log how it went, never an address.
 */

import { after } from 'next/server.js';

import { ofacFeed, ofacLine, ofacSource, type OfacEvent } from './ofac.ts';
import type { GateSettings } from './settings.ts';
import { sourceFor as sourceOf, type ListSource } from './sources.ts';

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

/** One list per server process, shared by every question it answers. */
const FEED = ofacFeed({ keepAlive, log: logOfac });

export function sourceFor(settings: GateSettings): ListSource {
  return settings.source === 'ofac' ? ofacSource(FEED, settings.list) : sourceOf(settings);
}
