/**
 * Why the relay itself refused a call, kept for the page's next line. The SDK reports a refused call as its
 * own error — «send failed», «response not valid» — and the person would read «did not go through, try again» for a move
 * the rules hold or a ceiling that opens tomorrow. The relay names its own refusals in a header (`RELAY_REFUSAL_HEADER`);
 * the page's fetch notes the last one here (`sdk.client.ts`), and whoever turns a failure into words takes it once.
 *
 * In memory only, one refusal at a time, and only the relay's own words — a name not in the list below is not kept.
 * Pure: the clock comes in.
 */

/** The relay's own refusals: the rules before money, the network's ceiling, a way back waiting for its pace, a link's session asked for more than a read. */
export const RELAY_REFUSALS = Object.freeze(['GATE_FLAGGED', 'GATE_FLAGGED_TO', 'GATE_BACK_ONLY', 'GATE_PAUSED', 'GATE_UNCHECKED', 'GATE_STALE', 'RELAY_BUDGET', 'RELAY_PACE', 'LINK_READ_ONLY'] as const);
export type RelayRefusal = (typeof RELAY_REFUSALS)[number];

/** A refusal is the reason for a failure only this soon after it: an older one belongs to another step. */
export const REFUSAL_FRESH_MS = 20_000;

let last: Readonly<{ refusal: RelayRefusal; at: number }> | null = null;

export function isRelayRefusal(value: unknown): value is RelayRefusal {
  return typeof value === 'string' && (RELAY_REFUSALS as readonly string[]).includes(value);
}

/** The page's fetch saw the relay's header on an answer: kept when it is one of the relay's own words. */
export function noteRelayRefusal(value: string | null | undefined, now: number = Date.now()): void {
  if (isRelayRefusal(value)) last = { refusal: value, at: now };
}

/** The relay's refusal behind a failure that has just happened, once: it is forgotten as it is read. Null — there was none. */
export function takeRelayRefusal(now: number = Date.now()): RelayRefusal | null {
  const held = last;
  last = null;
  return held && now - held.at <= REFUSAL_FRESH_MS && now >= held.at ? held.refusal : null;
}
