import { after } from "next/server.js";

import { sharedRead } from "../stocks/shared-read.ts";
import { readTokenRiskFacts, riskFactsLate, type TokenRiskReading } from "./risk-facts.ts";

/**
 * A token's risk facts, one copy for every instance, read behind the person's back.
 *
 * Why (measured 30.11 on ryntra.io and on the gateway itself): the exact price of a swap waited for these facts to the
 * last of its 1.5 s — `total` 1 500 ms while Jupiter answered in 35–90 ms — because every quote and every order asked
 * the market-data gateway again, and the gateway reads a token it has not read in the last minute from the chain, one
 * call at a time: 0.9 s for SOL, 2–8 s for JUP, MET, BONK, NVDAx. Its own copy lives a minute and is not read again
 * behind it.
 *
 * Now the facts are read once for the whole deployment — the platform's data cache (`sharedRead`), so the quote, the
 * order and the market's warmer meet the same copy — and kept six minutes; past that the copy is still served while
 * the next one is read behind it, and never past nine minutes (`RISK_FACTS_HELD_MS`). A read nobody waits on is given
 * the time a cold read takes (`RISK_SHARED_TIMEOUT_MS`) and runs on after the asker has answered (`after`): a quote
 * does not wait for it at all, and the next ask finds the facts in the copy. An instance asks for one token once at a
 * time. A reading the gateway did not give is never kept: the next ask reads again.
 *
 * The verdict a person signs on is built on facts as young as before this copy: an order takes the copy only while its
 * facts are at most a minute old — the gateway's own minute (`ORDER_FACTS_MAX_AGE_MS`) — and otherwise asks the gateway
 * itself, within the Review's own wait (`askRiskFacts` in `lib/core/solana-swap/guard.ts`).
 *
 * Reads only. The facts, their sources and the verdict over them are what they were — this changes only how long
 * anyone waits for them.
 */

/** How long the copy is fresh; after this it is served while the next one is read behind it. */
export const RISK_FACTS_FRESH_S = 360;
/** Older than this (by the gateway's own time of the facts), a copy is no copy: the facts are read now. */
export const RISK_FACTS_HELD_MS = 9 * 60_000;
/** The oldest facts an order — the verdict a person signs on — takes from the copy: the gateway's own minute. */
export const ORDER_FACTS_MAX_AGE_MS = 60_000;
/** The time a read nobody waits on may take: the gateway's cold read of a token took up to 7.7 s (30.11). */
export const RISK_SHARED_TIMEOUT_MS = 10_000;
/** The longest a read stays under way on an instance, the platform's cache included; past it the next ask reads anew. */
export const RISK_UNDER_WAY_MS = RISK_SHARED_TIMEOUT_MS + 2_000;

export type RiskFactsDeps = Readonly<{
  /** The gateway's read; in tests, a stub. */
  read?: (mint: string) => Promise<TokenRiskReading>;
  /** Keeps a read running after the response; the request's own `after` by default, nothing outside a request. */
  keepAlive?: (work: Promise<unknown>) => void;
  now?: () => number;
}>;

/** The reads this instance has under way, one per token: a second ask for the same token joins the first. */
const underWay = new Map<string, Promise<TokenRiskReading>>();
/** The orders' own reads of the gateway, under way, one per token. */
const freshUnderWay = new Map<string, Promise<TokenRiskReading>>();

function keepRunning(work: Promise<unknown>): void {
  try {
    after(work.catch(() => undefined));
  } catch {
    /* Outside a request (the tests, a script) nothing ends the process under the read. */
  }
}

const gatewayRead = (deps: RiskFactsDeps) => deps.read ?? ((mint: string) => readTokenRiskFacts({ mint, timeoutMs: RISK_SHARED_TIMEOUT_MS }));

const unreadable = (mint: string, nowMs: number): TokenRiskReading => ({ state: "NOT_READ", mint, why: "The token's chain facts could not be read.", readAt: new Date(nowMs).toISOString() });

/** One read per token at a time on this instance, bounded, never throwing, kept running past the answer. */
function once(map: Map<string, Promise<TokenRiskReading>>, mint: string, deps: RiskFactsDeps, read: () => Promise<TokenRiskReading>): Promise<TokenRiskReading> {
  const joined = map.get(mint);
  if (joined) return joined;
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<TokenRiskReading>((resolve) => {
    timer = setTimeout(() => resolve(riskFactsLate(mint, new Date(now()).toISOString())), RISK_UNDER_WAY_MS);
  });
  const work = Promise.race([read().catch(() => unreadable(mint, now())), bound]).finally(() => {
    clearTimeout(timer);
    if (map.get(mint) === work) map.delete(mint);
  });
  map.set(mint, work);
  (deps.keepAlive ?? keepRunning)(work);
  return work;
}

/** The copy every instance shares, read behind it once fresh time is up, never served past `RISK_FACTS_HELD_MS`. */
async function sharedCopy(mint: string, deps: RiskFactsDeps): Promise<TokenRiskReading> {
  const read = gatewayRead(deps);
  const now = deps.now ?? Date.now;
  /* The facts this very call read (the first read, with no copy yet): a read the platform makes behind a served copy
     answers later and with a newer time, so it never passes for the copy served. */
  let readHere: number | null = null;
  const fresh = async () => {
    const reading = await read(mint);
    if (reading.state === "READ") readHere = reading.facts.at;
    return reading;
  };
  let copy: TokenRiskReading;
  try {
    copy = await sharedRead<TokenRiskReading>(["risk-facts", "v1", mint], RISK_FACTS_FRESH_S, fresh, (reading) => reading.state === "READ");
  } catch {
    return fresh();
  }
  if (copy.state !== "READ") return copy;
  if (copy.mint !== mint || (readHere !== copy.facts.at && now() - copy.facts.at > RISK_FACTS_HELD_MS)) return fresh();
  return copy;
}

/**
 * A token's facts as every instance reads them. Never throws: every path ends in the reader's own `READ` or
 * `NOT_READ` with its reason.
 */
export function readRiskFactsShared(mint: string, deps: RiskFactsDeps = {}): Promise<TokenRiskReading> {
  return once(underWay, mint, deps, () => sharedCopy(mint, deps));
}

/** Whether facts are young enough for a verdict a person signs on: read, and built at most `maxAgeMs` ago. */
export function youngEnough(reading: TokenRiskReading, maxAgeMs: number, nowMs: number): boolean {
  return reading.state === "READ" && nowMs - reading.facts.at <= maxAgeMs;
}

/**
 * The facts an order is judged on: the shared copy while its facts are at most a minute old (the copy's own first read
 * is), else the gateway asked now — as every order asked it before the copy. A reading the gateway did not give is the
 * answer as it came: it was read just now, nothing older stands behind it.
 */
export async function readRiskFactsForOrder(mint: string, deps: RiskFactsDeps = {}): Promise<TokenRiskReading> {
  const copy = await readRiskFactsShared(mint, deps);
  if (copy.state !== "READ" || youngEnough(copy, ORDER_FACTS_MAX_AGE_MS, (deps.now ?? Date.now)())) return copy;
  const read = gatewayRead(deps);
  return once(freshUnderWay, mint, deps, () => read(mint));
}

/**
 * The facts within a wait of `ms` from now: the reading, or — past it — the reader's own «did not answer in time».
 * A copy already in hand is taken at once, and only a read still under way is timed; the read itself goes on and fills
 * the copy for the next ask.
 */
export async function riskFactsWithin(facts: Promise<TokenRiskReading>, ms: number, mint: string, now: () => Date = () => new Date()): Promise<TokenRiskReading> {
  const deadline = performance.now() + ms;
  const inHand = await settledNow(facts);
  if (inHand) return inHand;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<TokenRiskReading>((resolve) => {
    timer = setTimeout(() => resolve(riskFactsLate(mint, now().toISOString())), Math.max(0, deadline - performance.now()));
  });
  return Promise.race([facts, late]).finally(() => clearTimeout(timer));
}

/**
 * What a read has settled to by now — after one turn of the event loop, so a copy the data cache just answered counts —
 * or null. Never waits longer: the quote's price does not wait for the facts.
 */
export function settledNow<T>(work: Promise<T>): Promise<T | null> {
  return Promise.race([work, new Promise<null>((resolve) => setTimeout(() => resolve(null), 0))]);
}
