/**
 * The pm-AMM program's history, read from an RPC node: its signatures newest first, then each new transaction, oldest
 * first, made into an event (`events.ts`). Finalized blocks only, so what is read once never changes.
 *
 * Plain JSON-RPC over `fetch`: the same reader serves the server's numbers and the script that prints them. The node's
 * address comes from the caller; it is never written to a log or an answer (it can carry a key).
 */

import { PM_AMM_PROGRAM_ID } from "../pm-amm/constants.ts";
import { eventOf, type NumbersEvent, type RawTransaction } from "./events.ts";

export type SignatureInfo = Readonly<{ signature: string; slot: number; err: unknown; blockTime: number | null }>;

export type NumbersRpc = Readonly<{
  /** The program's signatures, newest first: before `before` (exclusive), down to `until` (exclusive). */
  signatures(options: Readonly<{ before?: string; until?: string; limit: number }>): Promise<readonly SignatureInfo[]>;
  /** One transaction in `json` encoding; null when the node does not have it. */
  transaction(signature: string): Promise<RawTransaction | null>;
}>;

/** A page of signatures, the node's most. */
export const SIGNATURE_PAGE = 1_000;
/** The most pages one read lists: a hundred thousand transactions. Past that the read says it is not whole. */
export const MAX_PAGES = 100;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A JSON-RPC client of `url`; a refused or limited call is asked again three times, slower each time. */
export function jsonRpc(url: string, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number; waitMs?: number }> = {}): NumbersRpc {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const waitMs = options.waitMs ?? 1_000;
  async function call<T>(method: string, params: unknown[]): Promise<T> {
    let last: unknown = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) await pause(waitMs * 2 ** (attempt - 1));
      try {
        const response = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status === 429 || response.status >= 500) {
          last = new Error(`${method}: the node answered ${response.status}`);
          continue;
        }
        const body = (await response.json()) as { result?: T; error?: { code?: number; message?: string } };
        if (body.error) throw new Error(`${method}: ${body.error.code ?? ""} ${body.error.message ?? ""}`.trim());
        return body.result as T;
      } catch (error) {
        last = error;
        if (error instanceof Error && !/answered|timeout|abort|fetch failed|network/i.test(`${error.name} ${error.message}`)) throw error;
      }
    }
    throw last instanceof Error ? last : new Error(`${method}: no answer`);
  }
  return {
    signatures: ({ before, until, limit }) =>
      call<SignatureInfo[]>("getSignaturesForAddress", [PM_AMM_PROGRAM_ID, { limit, commitment: "finalized", ...(before ? { before } : {}), ...(until ? { until } : {}) }]),
    transaction: (signature) => call<RawTransaction | null>("getTransaction", [signature, { commitment: "finalized", encoding: "json", maxSupportedTransactionVersion: 0 }]),
  };
}

export type Scan = Readonly<{
  /** The new events, oldest first. */
  events: readonly NumbersEvent[];
  /** Successful transactions of the program that hold no event of it (it was named, not called). */
  empty: readonly string[];
  /** Successful transactions newer than `until` still to read: the read stopped at its cap, or the node did not give one. */
  pending: number;
  /** Whether the listing reached `until` (or the program's first transaction): false — past `MAX_PAGES`. */
  listed: boolean;
}>;

/**
 * What the program did after `until` (null — since its first transaction): its successful transactions not in `known`,
 * at most `cap` of them read, oldest first, `concurrency` at a time. A failed transaction is never fetched.
 *
 * A listing the node refuses throws. A transaction the node does not give (it refused, or it does not have it yet) ends
 * the read there: what was read before it is kept, it and everything newer stay pending, so what a read returns is
 * always every new transaction up to a point and never one with a hole before it.
 */
export async function scanProgram(
  rpc: NumbersRpc,
  options: Readonly<{ until: string | null; known: ReadonlySet<string>; cap: number; concurrency?: number }>,
): Promise<Scan> {
  const newestFirst: SignatureInfo[] = [];
  let before: string | undefined;
  let listed = false;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = await rpc.signatures({ before, until: options.until ?? undefined, limit: SIGNATURE_PAGE });
    newestFirst.push(...rows);
    if (rows.length < SIGNATURE_PAGE) {
      listed = true;
      break;
    }
    before = rows[rows.length - 1]!.signature;
  }
  const todo = newestFirst
    .filter((row) => row.err === null || row.err === undefined)
    .filter((row) => !options.known.has(row.signature))
    .reverse();
  const take = todo.slice(0, Math.max(0, options.cap));
  const read: Readonly<{ event: NumbersEvent | null; signature: string }>[] = [];
  const width = Math.max(1, options.concurrency ?? 4);
  reading: for (let i = 0; i < take.length; i += width) {
    const batch = take.slice(i, i + width);
    const txs = await Promise.all(batch.map((row) => rpc.transaction(row.signature).catch(() => null)));
    for (const [j, row] of batch.entries()) {
      const tx = txs[j];
      if (!tx) break reading;
      read.push({ event: eventOf(tx), signature: row.signature });
    }
  }
  return {
    events: read.map((r) => r.event).filter((e): e is NumbersEvent => e !== null),
    empty: read.filter((r) => r.event === null).map((r) => r.signature),
    pending: todo.length - read.length,
    listed,
  };
}
