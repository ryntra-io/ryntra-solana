/**
 * Pyth's archive, read for a price market's moment — the rule's update, every update of its second, and the next one
 * after the moment (`pyth-result.ts` says why all three, and how the rule's update is found from an archive that
 * answers «at or after»).
 *
 * One source, read the way the rest of Ryntra reads Pyth (`lib/stocks/pyth.server.ts`): Hermes, with the server's Pyth
 * key in the header the deployment names. Since Pyth's 2026-08-26 upgrade every price route answers 401 without a key,
 * so without one nothing is asked at all and the market says the archive wants a key. Two routes of Pyth's published
 * Hermes reference («Get price updates at a timestamp», «Get price updates within a time interval»):
 *
 * - `GET /v2/updates/price/{publish_time}?ids[]=…&parsed=true&encoding=hex` — the first update at or after the time;
 * - `GET /v2/updates/price/{publish_time}/{interval}?ids[]=…&parsed=true&encoding=hex&unique=false` — every update from
 *   the time through time + interval (both ends included, interval at most 60 s); `unique=false` keeps the updates that
 *   share a publish time, which the default (`true`) drops to the first one.
 *
 * Nothing is asked before the moment has settled (`RESULT_SETTLE_SECONDS`), and an answer is kept a while by its route,
 * feed and second only when it was read after that second settled — the archive does not change once written. Reads only.
 */

import { PYTH_ENV, PYTH_HERMES_BASE_URL, pythPriceAccess } from "../../stocks/pyth.server.ts";
import { parsePythUpdate, parsePythUpdates, proposeResult, pythUnread, RESULT_SETTLE_SECONDS, type PythAround, type PythProposal, type PythUpdate } from "./pyth-result.ts";
import { readPythRule } from "./pyth-rule.ts";

export const PYTH_ARCHIVE_SOURCE = "Pyth Hermes";

export type PythArchiveDeps = Readonly<{
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  /** Each request's own limit. */
  timeoutMs?: number;
  nowMs?: number;
}>;

/** The headers a Hermes price read carries — null when the server has no Pyth key (nothing is asked then). */
function archiveHeaders(env: NodeJS.ProcessEnv): Record<string, string> | null {
  const access = pythPriceAccess(env);
  if (!access.enabled) return null;
  const key = env[PYTH_ENV.apiKey]?.trim() ?? "";
  return { accept: "application/json", [access.header]: access.header.toLowerCase() === "authorization" ? `Bearer ${key}` : key };
}

const atUrl = (feed: string, t: number) => `${PYTH_HERMES_BASE_URL}/v2/updates/price/${t}?ids[]=${feed}&parsed=true&encoding=hex`;
/** The second `s` and the one after it (the route's smallest window holding all of `s`); only `s` is kept. */
const secondUrl = (feed: string, s: number) => `${PYTH_HERMES_BASE_URL}/v2/updates/price/${s}/1?ids[]=${feed}&parsed=true&encoding=hex&unique=false`;

type Read<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; why: "key" | "archive" }>;

const KEEP_MS = 60 * 60_000;
const kept = new Map<string, Readonly<{ value: unknown; atMs: number }>>();

async function getJson(url: string, headers: Record<string, string>, deps: PythArchiveDeps): Promise<Read<unknown>> {
  try {
    const response = await (deps.fetchImpl ?? fetch)(url, { headers, signal: AbortSignal.timeout(deps.timeoutMs ?? 8_000), cache: "no-store" });
    if (response.status === 401 || response.status === 403) return { ok: false, why: "key" };
    if (!response.ok) return { ok: false, why: "archive" };
    return { ok: true, value: await response.json() };
  } catch {
    return { ok: false, why: "archive" };
  }
}

/**
 * A read kept by its key once it answered with something — and only when it was read at least `RESULT_SETTLE_SECONDS`
 * after second `s`, the second it is about: an earlier read may hold that second half-written, and is used once.
 */
async function keptRead<T>(key: string, s: number, deps: PythArchiveDeps, read: () => Promise<Read<T | null>>): Promise<Read<T | null>> {
  const now = deps.nowMs ?? Date.now();
  const hit = kept.get(key);
  if (hit && now - hit.atMs < KEEP_MS) return { ok: true, value: hit.value as T };
  const answer = await read();
  if (answer.ok && answer.value !== null && now >= (s + RESULT_SETTLE_SECONDS) * 1000) kept.set(key, { value: answer.value, atMs: now });
  return answer;
}

/** The earliest update of the feed published at or after `t`; null when the archive gave none. */
function firstAtOrAfter(feed: string, t: number, headers: Record<string, string>, deps: PythArchiveDeps): Promise<Read<PythUpdate | null>> {
  return keptRead<PythUpdate>(`at:${feed}:${t}`, t, deps, async () => {
    const answer = await getJson(atUrl(feed, t), headers, deps);
    if (!answer.ok) return answer;
    const update = parsePythUpdate(answer.value, feed);
    /* An answer «at or after t» published before t is not an answer to t. */
    return { ok: true, value: update && update.publishTime >= t ? update : null };
  });
}

/** Every update of the feed published in second `s`, in the archive's order; null when the list does not read or holds none of `s`. */
function wholeSecond(feed: string, s: number, headers: Record<string, string>, deps: PythArchiveDeps): Promise<Read<readonly PythUpdate[] | null>> {
  return keptRead<readonly PythUpdate[]>(`second:${feed}:${s}`, s, deps, async () => {
    const answer = await getJson(secondUrl(feed, s), headers, deps);
    if (!answer.ok) return answer;
    const updates = parsePythUpdates(answer.value, feed);
    const ofSecond = updates?.filter((u) => u.publishTime === s) ?? [];
    return { ok: true, value: ofSecond.length > 0 ? ofSecond : null };
  });
}

/**
 * The rule's second (the last one published at or before `t`) with every update in it, and the next update after `t`.
 * Without a key nothing is asked; a refused key is said as such.
 */
export async function readPythAround(feed: string, t: number, deps: PythArchiveDeps = {}): Promise<PythAround> {
  const id = feed.toLowerCase().replace(/^0x/, "");
  const empty = { at: null, after: null, second: null, source: PYTH_ARCHIVE_SOURCE } as const;
  const headers = archiveHeaders(deps.env ?? process.env);
  if (!headers) return { ...empty, refused: "key" };
  const refusal = (read: Read<unknown>): PythAround | null => (read.ok ? null : { ...empty, refused: read.why === "key" ? "key" : null });

  const first = await firstAtOrAfter(id, t, headers, deps);
  if (!first.ok) return refusal(first)!;
  if (!first.value) return empty;
  let at: PythUpdate;
  let after: PythUpdate | null;
  if (first.value.publishTime === t) {
    /* Published exactly at the moment: the rule's second itself; the next update is the first after it. */
    at = first.value;
    const next = await firstAtOrAfter(id, t + 1, headers, deps);
    if (!next.ok && next.why === "key") return refusal(next)!;
    after = next.ok ? next.value : null;
  } else {
    /* Published after the moment: the rule's second is the one before it, by its own stamp — exactly that one. */
    const prev = first.value.prevPublishTime;
    const before = prev !== null && prev <= t ? await firstAtOrAfter(id, prev, headers, deps) : null;
    if (before && !before.ok && before.why === "key") return refusal(before)!;
    if (!before || !before.ok || !before.value || before.value.publishTime !== prev) return { ...empty, after: first.value };
    at = before.value;
    after = first.value;
  }
  const second = await wholeSecond(id, at.publishTime, headers, deps);
  if (!second.ok && second.why === "key") return refusal(second)!;
  return { at, after, second: second.ok ? second.value : null, source: PYTH_ARCHIVE_SOURCE };
}

/** The proposal for a market's rule; null when the rule is not one `pythRule` writes. Before the moment settles nothing is asked. */
export async function pythProposalFor(rule: string, deps: PythArchiveDeps = {}): Promise<PythProposal | null> {
  const terms = readPythRule(rule);
  if (!terms) return null;
  if ((deps.nowMs ?? Date.now()) < (terms.atSeconds + RESULT_SETTLE_SECONDS) * 1000) return pythUnread(terms.feed, terms.atSeconds, terms.threshold, "early");
  const around = await readPythAround(terms.feed, terms.atSeconds, deps);
  return proposeResult(terms.feed, terms.atSeconds, terms.threshold, around);
}

/** The proposal for a rule the archive was not read for — no key, not in time, or no answer; null for a rule of another kind. */
export function pythProposalUnread(rule: string, why: "key" | "timeout" | "archive"): PythProposal | null {
  const terms = readPythRule(rule);
  return terms ? pythUnread(terms.feed, terms.atSeconds, terms.threshold, why) : null;
}

/** For tests: forget what the archive answered. */
export function forgetPythAnswers(): void {
  kept.clear();
}
