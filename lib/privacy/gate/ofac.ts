/**
 * The `ofac` list source: the Solana addresses on the US Treasury's SDN list (OFAC), public data that needs no key.
 * Server only — the browser's side of the gate never takes this file (`sources.ts` does not import it).
 *
 * Where the list comes from: OFAC's Sanctions List Service publishes the whole SDN list as one XML file
 * (`OFAC_SDN_URL`, a redirect to the Treasury's own storage). Each digital-currency address is an `<id>` of an entry:
 *
 *   <id><uid>…</uid><idType>Digital Currency Address - SOL</idType><idNumber>42RL…</idNumber></id>
 *
 * The source takes `SOL`, and the dollar tokens `USDC` and `USDT` only where the address is a Solana one; every
 * address, cleaned of spaces and invisible marks, must be base58 of exactly 32 bytes, so a Tron, Bitcoin or Ethereum
 * address is never mistaken for one. An entry marked SOL that still does not read as one is counted, never used.
 *
 * How it stays current:
 * - A snapshot lives in the repository (`ofac-sol.json`, written by `scripts/privacy/ofac-sol.mjs`) with the list's
 *   publication date, the moment it was read and the file's sha256 — what a fresh server answers from at once.
 * - The server reads the list again once a day, in the background, kept in the process: from Treasury hosts only,
 *   within a deadline and a size cap, the body held to the response's `Digest` when it carries one, and a file that
 *   adds up (the record count matches the entries) before it counts. A failed read changes nothing.
 * - A file with no Solana address at all is no list: it replaces nothing and confirms nothing — a renamed `idType`
 *   would read that way. A newer list that lost addresses the process holds does not clear them: they stay marked
 *   until a person writes the snapshot in the repository again.
 * - A list not confirmed for more than 14 days — the snapshot and the process's own reads alike — is no answer:
 *   every address reads `unchecked`, never `clear`, and the gate says the list is past its age (`stale`).
 * - **One copy for every instance.** A read that lands is written to the shared store (`OfacCache`), and a
 *   process whose own list is a day old takes that copy before it reads the file itself — a moment, not the file's
 *   thirty megabytes. So the whole file is read by the daily check (`/api/cron/privacy-ofac`, with a minute to do it)
 *   and by whichever instance comes first, in the background with the same room (`OFAC_BACKGROUND_TIMEOUT_MS`); no
 *   question waits for it while a list within its age is held. The copy is held to the same rules as a read: only a
 *   list with Solana addresses, never an older one, never one that clears an address the process holds.
 * - Every read, refusal and answer of none goes to the server's log as one line of counts, dates and reasons
 *   (`ofacLine`) — never an address.
 *
 * Which list marked an address never leaves this file: the gate's answer says «flagged», not why.
 */

import { createHash } from 'node:crypto';

import { NotSdnList, OFAC_MAX_BYTES, OFAC_SDN_URL, fetchSdn, isSolanaAddress, raced, scanFault, sdnScanner, type SdnScan } from './ofac-scan.ts';
import SNAPSHOT from './ofac-sol.json' with { type: 'json' };
import type { ListSource } from './sources.ts';

export {
  OFAC_HOSTS,
  OFAC_MAX_BYTES,
  OFAC_SDN_URL,
  addressOf,
  base58Length,
  digestIn,
  digestOf,
  fetchSdn,
  isSolanaAddress,
  scanAddsUp,
  scanFault,
  scanSdn,
  sdnScanner,
  treasuryUrl,
  type SdnScan,
} from './ofac-scan.ts';

/** How often the server reads the list again. */
export const OFAC_REFRESH_MS = 24 * 60 * 60_000;
/** A list not confirmed for longer than this is no answer. */
export const OFAC_MAX_AGE_MS = 14 * 24 * 60 * 60_000;
/** After a try, the next one waits at least this long. */
export const OFAC_RETRY_MS = 15 * 60_000;
/** A read of the list must land within this — below the gate route's own limit. */
export const OFAC_READ_TIMEOUT_MS = 15_000;
/** The daily check reads with more room than the gate, to tell a slow read from a blocked one. */
export const OFAC_PROBE_TIMEOUT_MS = 45_000;
/** The feed's own read runs behind an answer, not in front of one: the room the daily check has. */
export const OFAC_BACKGROUND_TIMEOUT_MS = OFAC_PROBE_TIMEOUT_MS;
/** The shared copy is asked for at most this often by one process. */
export const OFAC_CACHE_EVERY_MS = 5 * 60_000;

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** A list the gate may answer from: the Solana addresses, the list's date, and when it was last confirmed. */
export type OfacList = Readonly<{ published: string; read: number; addresses: ReadonlySet<string> }>;

/** A scan that is a list (`scanFault`), as one; `null` for a broken, foreign or Solana-less file — never an empty list. */
export function listOfScan(scan: SdnScan, readAt: number): OfacList | null {
  if (scanFault(scan) || !scan.published) return null;
  return { published: scan.published, read: readAt, addresses: new Set(scan.addresses) };
}

/** The snapshot in the repository, read strictly; `null` when it is not one — an empty one included. */
export function listOfSnapshot(body: unknown, now: number = Date.now()): OfacList | null {
  if (typeof body !== 'object' || body === null) return null;
  const { published, read, addresses } = body as { published?: unknown; read?: unknown; addresses?: unknown };
  if (typeof published !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(published)) return null;
  const readAt = typeof read === 'string' ? Date.parse(read) : Number.NaN;
  // A moment in the future is a broken snapshot, not a fresh one.
  if (!Number.isFinite(readAt) || readAt > now + HOUR) return null;
  if (!Array.isArray(addresses) || !addresses.length) return null;
  if (!addresses.every((a) => typeof a === 'string' && isSolanaAddress(a))) return null;
  return { published, read: readAt, addresses: new Set(addresses as string[]) };
}

export type ReadOptions = Readonly<{
  fetchImpl?: typeof fetch;
  url?: string;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
}>;

/**
 * Why a read gave no list: `timeout`; `network`; `http` — not a 2xx; `host` — a redirect off the Treasury's hosts;
 * `redirects` — too many; `too_big`; `cut_off` — fewer bytes than the length said; `digest` — the body is not what the
 * response's `Digest` says; `not_sdn` — the file does not add up; `no_solana` — it does, with no Solana address.
 */
export type ReadFault = 'timeout' | 'network' | 'http' | 'host' | 'redirects' | 'too_big' | 'cut_off' | 'digest' | 'not_sdn' | 'no_solana';

type Failure = Readonly<{
  ok: false;
  reason: ReadFault;
  status: number;
  bytes: number;
  ms: number;
  host?: string;
  published?: string | null;
  records?: number | null;
  entries?: number;
}>;

export type ReadOutcome =
  | Readonly<{ ok: true; list: OfacList; records: number; rejected: number; oddTypes: number; bytes: number; ms: number; digest: boolean }>
  | Failure;

/**
 * One read of the list: from Treasury hosts, within the deadline and the size cap, held to the response's `Digest`
 * when it carries one, and only a file that is a list. The deadline covers the whole body, not only its first byte,
 * and holds even over a fetch that does not listen to it. Never throws: a read that gives no list says why.
 */
export async function readOfac(opts: ReadOptions = {}): Promise<ReadOutcome> {
  const clock = opts.now ?? Date.now;
  const maxBytes = opts.maxBytes ?? OFAC_MAX_BYTES;
  const started = performance.now();
  const signal = AbortSignal.timeout(opts.timeoutMs ?? OFAC_READ_TIMEOUT_MS);
  let status = 0;
  let bytes = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const stop = () => void reader?.cancel().catch(() => undefined);
  signal.addEventListener('abort', stop, { once: true });
  const ms = () => Math.round(performance.now() - started);
  const failed = (reason: ReadFault, more: Partial<Pick<Failure, 'host' | 'published' | 'records' | 'entries'>> = {}): Failure => ({
    ok: false,
    reason,
    status,
    bytes,
    ms: ms(),
    ...more,
  });
  try {
    const got = await fetchSdn(opts.url ?? OFAC_SDN_URL, { signal, fetchImpl: opts.fetchImpl });
    if (!got.ok) {
      status = got.status;
      return failed(got.reason, got.host ? { host: got.host } : {});
    }
    const body = got.response.body!;
    status = got.response.status;
    const stated = got.response.headers.get('content-length');
    const length = stated === null ? null : Number(stated);
    if (length !== null && length > maxBytes) {
      void body.cancel().catch(() => undefined);
      return failed('too_big');
    }
    reader = body.getReader();
    if (signal.aborted) return failed('timeout');
    const hash = createHash('sha256');
    const decoder = new TextDecoder();
    const scanner = sdnScanner();
    for (;;) {
      const { done, value } = await raced(reader.read(), signal);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) return failed('too_big');
      hash.update(value);
      scanner.push(decoder.decode(value, { stream: true }));
    }
    scanner.push(decoder.decode());
    reader = undefined;
    if (length !== null && Number.isFinite(length) && length !== bytes) return failed('cut_off');
    if (got.digest && got.digest !== hash.digest('hex')) return failed('digest');
    const scan = scanner.end();
    const fault = scanFault(scan);
    if (fault || !scan.published || !scan.records) {
      return failed(fault ?? 'not_sdn', { published: scan.published, records: scan.records, entries: scan.entries });
    }
    const list: OfacList = { published: scan.published, read: clock(), addresses: new Set(scan.addresses) };
    return { ok: true, list, records: scan.records, rejected: scan.rejected.length, oddTypes: scan.oddTypes, bytes, ms: ms(), digest: Boolean(got.digest) };
  } catch (error) {
    if (error instanceof NotSdnList) return failed('not_sdn');
    return failed(signal.aborted ? 'timeout' : 'network');
  } finally {
    signal.removeEventListener('abort', stop);
    // Let go without waiting: a body that never ends may never finish cancelling either.
    void reader?.cancel().catch(() => undefined);
  }
}

/** The daily check's account of one read (`probeOfac`), against the snapshot in the repository. */
export type ProbeEvent = Readonly<{
  event: 'probe';
  ok: boolean;
  reason?: ReadFault;
  status?: number;
  host?: string;
  published?: string | null;
  records?: number | null;
  addresses?: number;
  dropped?: number;
  rejected?: number;
  /** Ids of an unknown currency-address type — a renamed `idType` shows here first. */
  oddTypes?: number;
  bytes: number;
  ms: number;
  /** Whether the read would have landed within the gate's own deadline. */
  fits?: boolean;
  digest?: boolean;
  snapshot: string | null;
  snapshot_days: number | null;
}>;

/** What the list in the process tells the server's log: counts, dates and reasons — no field ever holds an address. */
export type OfacEvent =
  | Readonly<{
      event: 'read';
      published: string;
      records: number;
      /** Solana addresses in the file read. */
      addresses: number;
      /** Addresses the process now marks: the file's, and every one it held that left the file. */
      held: number;
      dropped: number;
      rejected: number;
      bytes: number;
      ms: number;
      digest: boolean;
    }>
  | Readonly<{
      event: 'read_failed';
      reason: ReadFault;
      status: number;
      bytes: number;
      ms: number;
      host?: string;
      published?: string | null;
      records?: number | null;
      entries?: number;
    }>
  | Readonly<{ event: 'read_rejected'; reason: 'no_solana' | 'older'; published: string | null; records: number | null; addresses: number; ms: number }>
  | Readonly<{ event: 'stale'; published: string | null; hours: number | null }>
  | ProbeEvent;

/** One line of the server's log for an event. A value that reads as an address is never written, whatever its field. */
export function ofacLine(event: OfacEvent): string {
  const parts = [`privacy gate ofac: ${event.event}`];
  for (const [key, value] of Object.entries(event)) {
    if (key === 'event' || value === undefined) continue;
    const text = value === null ? '-' : String(value);
    parts.push(`${key}=${isSolanaAddress(text) ? '?' : text.replace(/[^\w.:-]/g, '_').slice(0, 80)}`);
  }
  return parts.join(' ');
}

/** The list as the shared store keeps it — the snapshot's own shape, so it is read by the snapshot's own rules. */
export type StoredOfacList = Readonly<{ published: string; read: string; addresses: readonly string[] }>;

/** The shared copy of the list (the Guard store on the server): what one instance read, every instance answers from. */
export type OfacCache = Readonly<{
  /** The copy as it is kept, or nothing; checked by `listOfSnapshot` before it counts. */
  read(): Promise<unknown>;
  write(list: StoredOfacList): Promise<void>;
}>;

export function storedOf(list: OfacList): StoredOfacList {
  return { published: list.published, read: new Date(list.read).toISOString(), addresses: [...list.addresses].sort() };
}

/**
 * The daily check (`/api/cron/privacy-ofac`): one read as the gate makes it, with more room, held against the
 * snapshot — whether the server reaches the list, how long it takes, and what the list holds, in counts. A list it
 * reads is handed to `onList` — the shared copy every instance answers from; a copy that cannot be written
 * fails nothing.
 */
export async function probeOfac(opts: ReadOptions & Readonly<{ snapshot?: unknown; onList?: (list: OfacList) => Promise<void> }> = {}): Promise<ProbeEvent> {
  const now = opts.now ?? Date.now;
  const held = listOfSnapshot('snapshot' in opts ? opts.snapshot : SNAPSHOT, now());
  const outcome = await readOfac({ timeoutMs: OFAC_PROBE_TIMEOUT_MS, ...opts });
  if (outcome.ok) await opts.onList?.(outcome.list).catch(() => undefined);
  const snapshot = { snapshot: held?.published ?? null, snapshot_days: held ? Math.floor((now() - held.read) / DAY) : null };
  if (!outcome.ok) {
    const { reason, status, host, published, records, bytes, ms } = outcome;
    return { event: 'probe', ok: false, reason, status, host, published, records, bytes, ms, ...snapshot };
  }
  const { list } = outcome;
  return {
    event: 'probe',
    ok: true,
    published: list.published,
    records: outcome.records,
    addresses: list.addresses.size,
    dropped: held ? [...held.addresses].filter((a) => !list.addresses.has(a)).length : 0,
    rejected: outcome.rejected,
    oddTypes: outcome.oddTypes,
    bytes: outcome.bytes,
    ms: outcome.ms,
    fits: outcome.ms <= OFAC_READ_TIMEOUT_MS,
    digest: outcome.digest,
    ...snapshot,
  };
}

/**
 * The list as the gate sees it: the freshest one confirmed within 14 days, or `null`. `stale` — a list is held, but past
 * that age: why there is no answer.
 */
export type OfacFeed = Readonly<{ current(signal?: AbortSignal): Promise<OfacList | null>; stale(): boolean }>;

export type FeedOptions = ReadOptions &
  Readonly<{
    /** The snapshot to start from; the repository's own when not given, none when `null`. */
    snapshot?: unknown;
    /** Keeps the process alive until a background read lands (`after()` on the server). */
    keepAlive?: (run: Promise<void>) => void;
    /** Where the list's events go (the server's log); a log that throws never fails the gate. */
    log?: (event: OfacEvent) => void;
    /** The shared copy: taken before the file is read again, written after a read lands. */
    cache?: OfacCache;
  }>;

/** Waits for a promise until the signal ends the wait; `null` then. */
function until<T>(run: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return run;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const stop = () => resolve(null);
    signal.addEventListener('abort', stop, { once: true });
    run.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      () => resolve(null),
    );
  });
}

/**
 * The list kept in the process. It answers from what it holds while that is fresh and reads the file again in the
 * background once a day; only a list past 14 days makes a question wait — for a read already under way, up to the
 * question's own deadline — and without one the answer is none.
 */
export function ofacFeed(opts: FeedOptions = {}): OfacFeed {
  const now = opts.now ?? Date.now;
  const log = (event: OfacEvent): void => {
    try {
      opts.log?.(event);
    } catch {
      /* a log never fails the gate */
    }
  };
  let best = listOfSnapshot('snapshot' in opts ? opts.snapshot : SNAPSHOT, now());
  let tried = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | null = null;
  let staleSaid = Number.NEGATIVE_INFINITY;
  let cacheAsked = Number.NEGATIVE_INFINITY;

  const fresh = (list: OfacList, at: number): boolean => at - list.read <= OFAC_MAX_AGE_MS;

  /** A list comes in — read here or by another instance: never an older one, never one that clears an address held. */
  const take = (list: OfacList): readonly string[] | null => {
    if (best && (list.published < best.published || (list.published === best.published && list.read <= best.read))) return null;
    const left = best ? [...best.addresses].filter((a) => !list.addresses.has(a)) : [];
    // The later of the two moments: a newer list read earlier than the one held never makes a confirmed list look older.
    best = { published: list.published, read: Math.max(list.read, best?.read ?? list.read), addresses: left.length ? new Set([...list.addresses, ...left]) : list.addresses };
    return left;
  };

  /** The shared copy, asked at most once per `OFAC_CACHE_EVERY_MS`; a copy that is no list, or no newer, changes nothing. */
  const fromCache = async (at: number): Promise<void> => {
    if (!opts.cache || at - cacheAsked < OFAC_CACHE_EVERY_MS) return;
    cacheAsked = at;
    try {
      const copy = listOfSnapshot(await opts.cache.read(), at);
      if (copy) take(copy);
    } catch {
      /* the copy did not answer: the process's own list stands */
    }
  };

  /**
   * A read lands. A file with no Solana address is no list (`no_solana`): it replaces nothing and confirms nothing.
   * An older list than the one held is not taken either: it could miss addresses added since. A newer one is taken
   * with every address the held one had — one that left the file stays marked until the snapshot is written again.
   */
  const land = (outcome: ReadOutcome): void => {
    if (!outcome.ok) {
      if (outcome.reason === 'no_solana') {
        log({ event: 'read_rejected', reason: 'no_solana', published: outcome.published ?? null, records: outcome.records ?? null, addresses: 0, ms: outcome.ms });
      } else {
        const { reason, status, bytes, ms, host, published, records, entries } = outcome;
        log({ event: 'read_failed', reason, status, bytes, ms, host, published, records, entries });
      }
      return;
    }
    const { list } = outcome;
    if (best && list.published < best.published) {
      log({ event: 'read_rejected', reason: 'older', published: list.published, records: outcome.records, addresses: list.addresses.size, ms: outcome.ms });
      return;
    }
    // The same list read again confirms it: its moment moves on, its addresses stay.
    const left = take(list) ?? [];
    if (!best) return;
    // Every instance answers from what this one read; a copy that cannot be written fails nothing.
    const { cache } = opts;
    if (cache) {
      const copy = storedOf(best);
      const written = Promise.resolve()
        .then(() => cache.write(copy))
        .then(
          () => undefined,
          () => undefined,
        );
      // Kept alive like the read itself: a write left behind an answer would freeze with the function.
      try {
        opts.keepAlive?.(written);
      } catch {
        /* nothing to keep alive here */
      }
    }
    log({
      event: 'read',
      published: list.published,
      records: outcome.records,
      addresses: list.addresses.size,
      held: best.addresses.size,
      dropped: left.length,
      rejected: outcome.rejected,
      bytes: outcome.bytes,
      ms: outcome.ms,
      digest: outcome.digest,
    });
  };

  /**
   * Tries are paced: at most one per OFAC_RETRY_MS. A read ends by its own deadline (`raced` holds that even over a
   * fetch that does not listen), far inside the pause, so two reads never run at once.
   */
  const start = (at: number): void => {
    if (at - tried < OFAC_RETRY_MS) return;
    tried = at;
    const run: Promise<void> = readOfac({ timeoutMs: OFAC_BACKGROUND_TIMEOUT_MS, ...opts, now })
      .then(land, () => undefined)
      .finally(() => {
        if (reading === run) reading = null;
      });
    reading = run;
    try {
      opts.keepAlive?.(run);
    } catch {
      /* nothing to keep alive here */
    }
  };

  return {
    stale() {
      return best !== null && !fresh(best, now());
    },
    async current(signal) {
      const at = now();
      // A day-old list: first the copy another instance or the daily check wrote, and the file only when that is old too.
      const due = (moment: number): boolean => !best || moment - best.read >= OFAC_REFRESH_MS;
      if (due(at)) {
        if (!opts.cache) start(at);
        else if (best && fresh(best, at)) {
          // A list within its age answers at once: the copy is asked behind the answer, never in front of a person.
          const behind = fromCache(at).then(() => {
            if (due(now())) start(now());
          });
          try {
            opts.keepAlive?.(behind);
          } catch {
            /* nothing to keep alive here */
          }
        } else {
          // No list within its age: the question waits for the copy, a moment, before the file is asked for.
          await fromCache(at);
          if (due(at)) start(at);
        }
      }
      if (best && fresh(best, at)) return best;
      if (reading) {
        await until(reading, signal);
        if (best && fresh(best, now())) return best;
      }
      // No answer: said in the log once per pause, not on every question.
      if (at - staleSaid >= OFAC_RETRY_MS) {
        staleSaid = at;
        log({ event: 'stale', published: best?.published ?? null, hours: best ? Math.floor((at - best.read) / HOUR) : null });
      }
      return null;
    },
  };
}

/**
 * The SDN list, with the addresses given marked on top of it. A list not confirmed within 14 days is no answer for
 * any address — the hand-marked ones too: `unchecked` holds every move but «Return», as `flagged` would.
 */
export function ofacSource(feed: OfacFeed, extra: Iterable<string> = []): ListSource {
  const marked = new Set(extra);
  return Object.freeze({
    empty: false,
    flagged: async (asked: readonly string[], signal: AbortSignal) => {
      const list = await feed.current(signal);
      if (!list) return null;
      return new Set(asked.filter((a) => list.addresses.has(a) || marked.has(a)));
    },
    stale: () => feed.stale(),
  });
}
