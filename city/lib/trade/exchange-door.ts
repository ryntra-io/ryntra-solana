import { postJson, type EngineFailure, type EngineResult, type FetchLike, type Timers } from './engine.ts';
import { SUNRISE_TIMEOUT_MS, candidateOf, createSunriseDoor, type SunriseCandidateBody, type SunriseDoor, type SunriseOrderBody, type SunriseQuoteAsk, type SunriseSendBody } from './sunrise.ts';

/**
 * The card's exchange lane has two doors, and this holds them together as one: the market makers' lane
 * (`/api/stocks/equities`, `lib/core/venues/dflow-equities/lane.server.ts`) — asked first — and Sunrise's
 * (`/api/stocks/sunrise`). The card speaks to one door as before (`sunrise.ts`); which venue stands behind an answer
 * it never needs to know, and no screen names it.
 *
 * - **price** — both doors are asked at once, the market makers' with the connected wallet (a market maker quotes a
 *   wallet). Of the candidates that pay the person more than the engine's own route, the one that pays her most is the
 *   answer — by what she gets for what she pays, cross-multiplied in whole raw units; a tie keeps the market makers'.
 *   A door that is not there (404) is left alone for a while and never fails the other;
 * - **order** — the door whose price was shown for exactly this trade builds it;
 * - **send, status** — the door that built the order, known by the order's key; after a reload, when this tab no
 *   longer knows, the doors are asked in turn — a door that never built the key says «not known here» and has taken
 *   nothing.
 *
 * Nothing here holds a key, builds a transaction or decides a route's safety: the doors do.
 */

/** The door of the market makers' lane. */
export const EQUITIES_DOOR = '/api/stocks/equities';

type Venue = 'equities' | 'sunrise';
const VENUES: readonly Venue[] = ['equities', 'sunrise'];

const DEFAULT_TIMERS: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** The market makers' door: the same four actions as Sunrise's, its price asked with the person's wallet. */
export function createEquitiesDoor(fetchImpl: FetchLike = (url, init) => fetch(url, init), options: Readonly<{ timers?: Timers }> = {}): SunriseDoor {
  const timers = options.timers ?? DEFAULT_TIMERS;
  const post = <T>(body: unknown, ms: number) => postJson<T>(fetchImpl, EQUITIES_DOOR, body, ms, timers);
  return {
    quote: ({ inputMint, outputMint, amountRaw, engine, person }) => post({ action: 'quote', inputMint, outputMint, amountRaw, engine, person: person ?? null }, SUNRISE_TIMEOUT_MS.quote),
    order: (input) => post({ action: 'order', ...input }, SUNRISE_TIMEOUT_MS.order),
    execute: (input) => post({ action: 'execute', ...input }, SUNRISE_TIMEOUT_MS.execute),
    status: (input) => post({ action: 'status', ...input }, SUNRISE_TIMEOUT_MS.status),
  };
}

/** Whether `a` gives more out per in than `b`. */
function paysMore(a: SunriseCandidateBody, b: SunriseCandidateBody): boolean {
  return BigInt(a.candidate.outRaw) * BigInt(b.candidate.inRaw) > BigInt(b.candidate.outRaw) * BigInt(a.candidate.inRaw);
}

/**
 * The candidate the card shows of the two doors' answers: of those that beat the engine's route, the one that pays
 * the person most (the first on a tie — the market makers'); with none, one that does not win, so the card knows the
 * lane answered. Pure.
 */
export function bestCandidate(answers: readonly (SunriseCandidateBody | null)[]): SunriseCandidateBody | null {
  let best: SunriseCandidateBody | null = null;
  for (const candidate of answers) {
    if (!candidate?.wins) continue;
    if (!best || paysMore(candidate, best)) best = candidate;
  }
  return best ?? answers.find((candidate) => candidate !== null) ?? null;
}

/** A door answered «not here» — no key on the server, its switch closed, or a deployment without it. */
const notThere = (failure: EngineFailure): boolean => failure.code === 'NOT_FOUND' || failure.code === 'HTTP_404';
/** A door says it holds no such order: it never built this key, and has taken nothing. */
const notKnownHere = (failure: EngineFailure): boolean => /^(?:SUNRISE|EQUITIES)_UNKNOWN$/.test(failure.code) || notThere(failure);

const tradeKey = (input: Readonly<{ inputMint: string; outputMint: string; amountRaw: string }>) => `${input.inputMint}|${input.outputMint}|${input.amountRaw}`;

/** A door that is not there is not asked for a price again for this long. */
export const DOOR_OFF_MS = 10 * 60_000;
/** How many trades' and orders' venues this tab remembers. */
const KEEPS = 200;

export type ExchangeDoors = Readonly<{ equities: SunriseDoor; sunrise: SunriseDoor }>;

export function createExchangeDoor(
  doors: ExchangeDoors = { equities: createEquitiesDoor(), sunrise: createSunriseDoor() },
  options: Readonly<{ now?: () => number }> = {},
): SunriseDoor {
  const now = options.now ?? Date.now;
  const offUntil: Record<Venue, number> = { equities: 0, sunrise: 0 };
  /** The venue whose price was shown for a trade, and the venue that built an order. */
  const priced = new Map<string, Venue>();
  const built = new Map<string, Venue>();
  const remember = (map: Map<string, Venue>, key: string, venue: Venue) => {
    if (map.size >= KEEPS) map.delete(map.keys().next().value as string);
    map.set(key, venue);
  };

  const quote = async (input: SunriseQuoteAsk): Promise<EngineResult<Readonly<{ candidate: SunriseCandidateBody | null }>>> => {
    const asked = VENUES.filter((venue) => now() >= offUntil[venue]);
    const answers = await Promise.all(asked.map((venue) => doors[venue].quote(input)));
    const candidates = answers.map((answer, at) => {
      if (answer.ok) return candidateOf(answer.value.candidate);
      if (notThere(answer.failure)) offUntil[asked[at]!] = now() + DOOR_OFF_MS;
      return null;
    });
    const best = bestCandidate(candidates);
    if (best) {
      remember(priced, tradeKey(input), asked[candidates.indexOf(best)]!);
      return { ok: true, value: { candidate: best }, status: 200 };
    }
    priced.delete(tradeKey(input));
    /* No door gave a candidate: an answer that said so stands; with none, a door's own failure — «not here» only where every door said it. */
    const answered = answers.find((answer) => answer.ok);
    if (answered) return { ok: true, value: { candidate: null }, status: 200 };
    const failed = answers.find((answer) => !answer.ok && !notThere(answer.failure)) ?? answers[0];
    return failed ?? { ok: false, failure: { code: 'NOT_FOUND', message: '', ownerLock: null } };
  };

  const order = async (input: Readonly<{ inputMint: string; outputMint: string; amountRaw: string; person: string }>): Promise<EngineResult<SunriseOrderBody>> => {
    const venue = priced.get(tradeKey(input)) ?? 'equities';
    const answer = await doors[venue].order(input);
    if (answer.ok && typeof answer.value?.key === 'string') remember(built, answer.value.key, venue);
    return answer;
  };

  /** The door that built `key`; when this tab does not know (a reload), each door in turn until one knows the order. */
  const through = async (key: string, ask: (door: SunriseDoor) => Promise<EngineResult<SunriseSendBody>>): Promise<EngineResult<SunriseSendBody>> => {
    const known = built.get(key);
    if (known) return ask(doors[known]);
    let last: EngineResult<SunriseSendBody> | null = null;
    for (const venue of VENUES) {
      const answer = await ask(doors[venue]);
      if (answer.ok || !notKnownHere(answer.failure)) {
        remember(built, key, venue);
        return answer;
      }
      /* Of two «not known here», the one that names the order (not a missing door) is what the card acts on. */
      if (!last || (!last.ok && notThere(last.failure))) last = answer;
    }
    return last!;
  };

  return {
    quote,
    order,
    execute: (input) => through(input.key, (door) => door.execute(input)),
    status: (input) => through(input.key, (door) => door.status(input)),
  };
}
