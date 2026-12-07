/**
 * The server's CoinGecko client: where each read goes, from which budget, how long it is kept.
 *
 * 1. **Paid first, keyless as spare.** With the key a read takes a call from the one paid budget — this instance's
 *    count (`budget.ts`), then the count every instance shares (`shared-budget.server.ts`) — and goes to
 *    `pro-api.coingecko.com`. When the paid read cannot be had — no key, the budget's minute, day or month is spent,
 *    the provider paused us after a 429 (its own `Retry-After`), the path is resting, the provider failed — the same
 *    path is asked of the public API, inside its own small budget. A read only the paid plan serves (`needsKey`)
 *    answers `NEEDS_KEY` without a key: a narrowing the caller shows as nothing more, not an error.
 *    **A path rests on its own.** A 401/403 rests the paid way for that kind of path only (`restKey`: the path with
 *    its pool or mint left out) — a plan that does not serve one endpoint never sends the charts the keyless way —
 *    and a 5xx or an answer that did not come in time rests that one path for a short while, so the next reads of it
 *    go keyless at once instead of each waiting out the timeout.
 * 2. **One read per question.** The same address asked while a read of it runs joins that read — and its one call
 *    from the budget, taken inside the read, not once per asker; a read is kept in
 *    this instance's memory for its `ttlMs` (longer on the keyless way — fewer points) and in the platform's data
 *    cache for every instance (`sharedRead`), so a thousand people looking at one market are one call.
 * 3. **The last good answer.** When a fresh read is refused or fails, the last good value is answered — marked
 *    `stale`, with the time it was read — for `heldMs`. Never a zero for an unread number.
 *
 * Reads only. Nothing here signs, trades or moves money; the key never leaves `access.ts`'s closure.
 */

import { sharedRead } from "../stocks/shared-read.ts";
import { coingeckoAccess, onchainProUrl, publicAccess, withoutKey, type CoingeckoPlan } from "./access.ts";
import { coingeckoBudget, coingeckoPublicBudget, type CallBudget, type CallPriority } from "./budget.ts";
import { requestJson, type CoingeckoBody, type CoingeckoFailure } from "./http.ts";
import { coingeckoSharedBudget, type SharedCallBudget } from "./shared-budget.server.ts";

export type { CoingeckoFailure } from "./http.ts";
export type { CallPriority } from "./budget.ts";

/** After the key is refused on a kind of path (401/403) the paid way rests there this long: not asked once per request. */
const KEY_REFUSED_REST_MS = 10 * 60_000;
/** After the paid way failed on a path (5xx, no answer in time) that path rests this long. */
const PRO_FAILED_REST_MS = 30_000;
const HOUR_MS = 3_600_000;
/** The longest wait a refusal for rate imposes on the paid way; past it the paid way is asked again, once. */
const PRO_PAUSE_MAX_MS = 60_000;
const PUBLIC_PAUSE_DEFAULT_MS = 30_000;
const PUBLIC_PAUSE_MAX_MS = 120_000;

let proPausedUntil = 0;
let publicPausedUntil = 0;

/* The paid paths that rest now, each until its moment: `refused <kind of path>` after a 401/403, `failed <path>`
   after a 5xx or a timeout. */
const resting = new Map<string, number>();
const RESTING_KEYS = 300;

function rest(key: string, ms: number): void {
  resting.delete(key);
  resting.set(key, Date.now() + ms);
  while (resting.size > RESTING_KEYS) resting.delete(resting.keys().next().value as string);
}

function restingStill(key: string, now: number): boolean {
  const until = resting.get(key);
  if (until === undefined) return false;
  if (now < until) return true;
  resting.delete(key);
  return false;
}

/** An address's path, without its query. */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split("?")[0] ?? url;
  }
}

/**
 * The kind of path an address is — what a plan serves or does not: its path without the query, each identifier in it
 * (a pool, a mint, a list of them: 32 characters or more) left out. `…/pools/<pool>/ohlcv/minute` is one kind for
 * every pool; `/news`, `/derivatives/exchanges/phoenix` are their own.
 */
export function restKey(url: string): string {
  return pathOf(url)
    .split("/")
    .map((part) => (part.length >= 32 ? "*" : part))
    .join("/");
}

const flying = new Map<string, Promise<unknown>>();
function once<T>(key: string, read: () => Promise<T>): Promise<T> {
  const pending = flying.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const promise = read().finally(() => {
    if (flying.get(key) === promise) flying.delete(key);
  });
  flying.set(key, promise);
  return promise;
}

function rateFailure(reason: string, waitMs: number): CoingeckoFailure {
  return { ok: false, code: "RATE_LIMITED", reason, retryAfterMs: Math.max(0, Math.round(waitMs)) };
}

export type GetOptions = Readonly<{
  priority?: CallPriority;
  /** Only the paid plan serves this path: no keyless spare. */
  needsKey?: boolean;
  env?: Record<string, string | undefined>;
  fetcher?: typeof fetch;
  ceilingBytes?: number;
  timeoutMs?: number;
  budget?: CallBudget;
  publicBudget?: CallBudget;
  /** The count every instance shares; null — none (this instance's count alone). Defaults to the deployment's. */
  shared?: SharedCallBudget | null;
}>;

export type PlannedBody = Readonly<{ ok: true; body: unknown; plan: CoingeckoPlan }>;

/** What the paid way said: its answer, or — when it was not asked (no key, a rest, a pause, the budget) — why. */
type ProAttempt = Readonly<{ answer: CoingeckoBody | CoingeckoFailure | null; skipped: CoingeckoFailure | null }>;

/** The paid way, when it may be asked now; no answer when it may not — with why, for the caller. */
async function askPro(url: string, options: GetOptions, now: number): Promise<ProAttempt> {
  const env = options.env ?? process.env;
  const access = coingeckoAccess(env);
  if (access.plan !== "pro") return { answer: null, skipped: null };
  const refusedKey = `refused ${restKey(url)}`;
  const failedKey = `failed ${pathOf(url)}`;
  if (restingStill(refusedKey, now)) return { answer: null, skipped: { ok: false, code: "REFUSED", reason: "The paid CoinGecko plan refused this kind of read; the keyless way is used for a while." } };
  if (restingStill(failedKey, now)) return { answer: null, skipped: { ok: false, code: "UNREACHABLE", reason: "The paid CoinGecko read of this path failed a moment ago; the keyless way is used for a while." } };
  if (now < proPausedUntil) return { answer: null, skipped: rateFailure("CoinGecko is pausing after a refusal for rate.", proPausedUntil - now) };
  /* One call from the budget for one read: whoever asks the same address while it runs joins it and spends nothing. */
  return once(`pro ${url}`, async (): Promise<ProAttempt> => {
    const priority = options.priority ?? "read";
    const wait = (options.budget ?? coingeckoBudget).take(priority, now);
    if (wait > 0) return { answer: null, skipped: rateFailure("The CoinGecko call budget is spent for now.", wait) };
    const shared = options.shared === undefined ? coingeckoSharedBudget : options.shared;
    const all = shared ? await shared.take(priority, now) : null;
    if (all && all.wait > 0) return { answer: null, skipped: rateFailure("The CoinGecko call budget is spent for now.", all.wait) };
    const answer = await requestJson(url, access.headers(), { fetcher: options.fetcher, ceilingBytes: options.ceilingBytes, timeoutMs: options.timeoutMs });
    if (answer.ok) return { answer, skipped: null };
    if (answer.code === "RATE_LIMITED") proPausedUntil = Math.max(proPausedUntil, Date.now() + Math.min(PRO_PAUSE_MAX_MS, answer.retryAfterMs ?? 15_000));
    if (answer.status === 401 || answer.status === 403) rest(refusedKey, KEY_REFUSED_REST_MS);
    else if (answer.code === "UNREACHABLE" || (answer.status !== undefined && answer.status >= 500)) rest(failedKey, PRO_FAILED_REST_MS);
    return { answer: { ...answer, reason: withoutKey(answer.reason, env) }, skipped: null };
  });
}

/** The keyless way, inside its own budget and pause. */
async function askPublic(url: string, options: GetOptions, now: number): Promise<CoingeckoBody | CoingeckoFailure> {
  if (now < publicPausedUntil) return rateFailure("The public CoinGecko API is pausing after a refusal for rate.", publicPausedUntil - now);
  return once(`public ${url}`, async (): Promise<CoingeckoBody | CoingeckoFailure> => {
    const wait = (options.publicBudget ?? coingeckoPublicBudget).take(options.priority ?? "read", now);
    if (wait > 0) return rateFailure("The public CoinGecko API's minute is spent.", wait);
    const answer = await requestJson(url, publicAccess().headers(), { fetcher: options.fetcher, ceilingBytes: options.ceilingBytes, timeoutMs: options.timeoutMs });
    if (!answer.ok && answer.code === "RATE_LIMITED") publicPausedUntil = Math.max(publicPausedUntil, Date.now() + Math.min(PUBLIC_PAUSE_MAX_MS, answer.retryAfterMs ?? PUBLIC_PAUSE_DEFAULT_MS));
    return answer;
  });
}

/** A paid answer the keyless way would not change: a body, «no such record», an unreadable body. */
function final(answer: CoingeckoBody | CoingeckoFailure): boolean {
  return answer.ok || answer.code === "NOT_FOUND" || answer.code === "MALFORMED";
}

/**
 * One read of a CoinGecko REST path (`/derivatives`, `/coins/…`, `/onchain/…`): paid first, keyless as spare.
 * `path` starts with `/`; on the keyless way `/onchain/<rest>` goes to GeckoTerminal's public `/api/v2/<rest>`.
 */
export async function coingeckoGet(path: string, options: GetOptions = {}): Promise<PlannedBody | CoingeckoFailure> {
  const now = Date.now();
  const env = options.env ?? process.env;
  const pro = await askPro(`${coingeckoAccess(env).base}${path}`, options, now);
  if (pro.answer?.ok) return { ...pro.answer, plan: "pro" };
  const paidFailure = pro.answer && !pro.answer.ok ? pro.answer : null;
  if (paidFailure && final(paidFailure)) return paidFailure;
  if (options.needsKey) {
    if (paidFailure) return paidFailure;
    if (pro.skipped) return pro.skipped;
    return { ok: false, code: "NEEDS_KEY", reason: "This read is served on the paid CoinGecko plan only." };
  }
  const access = publicAccess();
  const url = path.startsWith("/onchain/") ? `${access.onchainBase}${path.slice("/onchain".length)}` : `${access.base}${path}`;
  const spare = await askPublic(url, options, now);
  if (spare.ok) return { ...spare, plan: "public" };
  /* Both ways failed: the paid way's reason is the truer one when it was asked. */
  return paidFailure && paidFailure.code !== "RATE_LIMITED" ? paidFailure : spare;
}

/**
 * The paid way for a public GeckoTerminal address (the chart's and the token page's reads, `lib/spot/candles.server.ts`):
 * the same path under `pro-api.coingecko.com/api/v3/onchain` with the key. Null when the caller should take its own
 * keyless way — no key, the paid way resting on this path or paused, its budget spent, or it failed in a way the keyless
 * way may not.
 */
export async function readOnchainPro(publicUrl: string, options: GetOptions = {}): Promise<CoingeckoBody | CoingeckoFailure | null> {
  const url = onchainProUrl(publicUrl);
  if (!url) return null;
  const pro = await askPro(url, options, Date.now());
  if (!pro.answer) return null;
  return final(pro.answer) ? pro.answer : null;
}

/* ------------------------------------------------------------------ the shared read */

export type CoingeckoRead<T> = Readonly<{
  ok: true;
  value: T;
  /** When the value was read from CoinGecko, ms. */
  readAt: number;
  /** True when this is the last good value, served because a fresh read could not be had. */
  stale: boolean;
  plan: CoingeckoPlan;
  /** For the attribution line («Data by CoinGecko API»). */
  source: "coingecko";
}>;

type Kept<T> = Readonly<{ value: T; plan: CoingeckoPlan; readAt: number }>;

export type ReadOptions<T> = Readonly<{
  /** Fresh this long on the paid way. */
  ttlMs: number;
  /** Fresh this long on the keyless way (fewer points); defaults to five times `ttlMs`. */
  publicTtlMs?: number;
  /** The last good value is answered, stated stale, this long. */
  heldMs: number;
  priority?: CallPriority;
  needsKey?: boolean;
  /** Turns the body into the value; null when the body is not what the path answers (MALFORMED). */
  parse: (body: unknown, readAt: number) => T | null;
  env?: Record<string, string | undefined>;
  fetcher?: typeof fetch;
  ceilingBytes?: number;
  budget?: CallBudget;
  shared?: SharedCallBudget | null;
}>;

/* Each path's last good value in this instance, and the read of it now running. */
const memory = new Map<string, Kept<unknown>>();
const loading = new Map<string, Promise<Kept<unknown> | CoingeckoFailure>>();
const MEMORY_KEYS = 400;
/* A path CoinGecko has no record for (a venue it lists but does not answer for) is not asked again for an hour. */
const missing = new Map<string, number>();
const MISSING_MS = HOUR_MS;

function remember(path: string, kept: Kept<unknown>): void {
  const was = memory.get(path);
  /* A slower read that started earlier does not replace a newer one. */
  if (was && was.readAt > kept.readAt) return;
  memory.delete(path);
  memory.set(path, kept);
  while (memory.size > MEMORY_KEYS) memory.delete(memory.keys().next().value as string);
}

/**
 * Read `path` once for everyone: from this instance's memory while fresh, joining a read of it already running, from
 * the platform's data cache shared by every instance, else from CoinGecko (`coingeckoGet`). A failed read answers the
 * last good value within `heldMs`, stated stale; it fails only when nothing good is held.
 */
export async function coingeckoRead<T>(path: string, options: ReadOptions<T>): Promise<CoingeckoRead<T> | CoingeckoFailure> {
  const env = options.env ?? process.env;
  const plan = coingeckoAccess(env).plan;
  const ttl = plan === "pro" ? options.ttlMs : (options.publicTtlMs ?? options.ttlMs * 5);
  const now = Date.now();
  const hit = memory.get(path) as Kept<T> | undefined;
  if (hit && now - hit.readAt < ttl) return { ok: true, value: hit.value, readAt: hit.readAt, stale: false, plan: hit.plan, source: "coingecko" };

  const gone = missing.get(path);
  if (gone !== undefined && now - gone < MISSING_MS) return { ok: false, code: "NOT_FOUND", reason: "CoinGecko has no such record." };

  let pending = loading.get(path) as Promise<Kept<T> | CoingeckoFailure> | undefined;
  if (!pending) {
    const fetchOnce = async (): Promise<Kept<T> | CoingeckoFailure> => {
      const answer = await coingeckoGet(path, { priority: options.priority, needsKey: options.needsKey, env, fetcher: options.fetcher, ceilingBytes: options.ceilingBytes, budget: options.budget, shared: options.shared });
      if (!answer.ok) return answer;
      const readAt = Date.now();
      const value = options.parse(answer.body, readAt);
      if (value === null) return { ok: false, code: "MALFORMED", reason: "CoinGecko answered something this read does not know." };
      return { value, plan: answer.plan, readAt };
    };
    const run = sharedRead<Kept<T> | CoingeckoFailure>(["coingecko", path], Math.max(1, Math.round(ttl / 1_000)), fetchOnce, (value) => !("ok" in value)).catch(
      (failure: unknown): CoingeckoFailure => ({ ok: false, code: "UNREACHABLE", reason: `The CoinGecko read failed: ${failure instanceof Error ? failure.name : "error"}` }),
    );
    pending = run.finally(() => {
      if (loading.get(path) === pending) loading.delete(path);
    });
    loading.set(path, pending as Promise<Kept<unknown> | CoingeckoFailure>);
  }
  const result = await pending;
  if (!("ok" in result)) {
    remember(path, result);
    /* The platform's copy may be older than this instance's ttl: it is still the newest any instance has. */
    return { ok: true, value: result.value, readAt: result.readAt, stale: Date.now() - result.readAt >= ttl * 2, plan: result.plan, source: "coingecko" };
  }
  if (result.code === "NOT_FOUND") {
    missing.set(path, Date.now());
    if (missing.size > MEMORY_KEYS) missing.delete(missing.keys().next().value as string);
  }
  const held = memory.get(path) as Kept<T> | undefined;
  if (held && Date.now() - held.readAt < options.heldMs) return { ok: true, value: held.value, readAt: held.readAt, stale: true, plan: held.plan, source: "coingecko" };
  return result;
}

/** What this instance holds for `path`, without reading. */
export function coingeckoPeek<T>(path: string): Kept<T> | undefined {
  return memory.get(path) as Kept<T> | undefined;
}

/** Test seam. */
export function resetCoingeckoClient(): void {
  flying.clear();
  memory.clear();
  loading.clear();
  missing.clear();
  resting.clear();
  proPausedUntil = 0;
  publicPausedUntil = 0;
  coingeckoBudget.reset();
  coingeckoPublicBudget.reset();
  coingeckoSharedBudget.reset();
}
