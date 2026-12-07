/**
 * pm-AMM's numbers through Ryntra, served: `GET /api/predictions/numbers` — `NumbersSummary` (`summary.ts`), public,
 * the same for everyone, cached at the edge for a minute.
 *
 * The chain is the only source. Each successful transaction of the program is read once, made into an event and kept
 * in the Guard store (`pmAmmNumbers`, a value in the same column, no DDL):
 * `tx:<cluster>:v<event version>:<slot, twelve digits>:<signature>`. A server starting cold reads those rows once, then
 * lists the program's whole history and reads every successful transaction the rows do not hold — so a row the store
 * missed is read again, never lost. Once it has read all of it, at most once a minute it lists only what is newer than
 * its newest event. Every read takes at most `READ_CAP` transactions, oldest first; the answer says when it is not whole.
 * The rows are compact public data (wallet, kind, amounts, signature) and never change, since only finalized blocks are
 * read; a change in how an event is read is a new event version, so the old rows are left behind and read again. Should
 * the store refuse, the server answers from what it read itself; should the node refuse, from what it read before.
 *
 * Ryntra's own wallets (the pari keys' fund and judge, Ryntra's creator wallet) come from the environment; they are
 * counted apart from people.
 */

import { getGuardRuntime } from "../../guard/runtime.ts";
import type { GuardStore } from "../../guard/store.ts";
import { publicCacheHeaders } from "../../http-control.ts";
import { resolveEndpoint } from "../../solana/rpc.ts";
import { failure } from "../failure.ts";
import { keep } from "../pm-amm/bet/chain.server.ts";
import { judgeAddress } from "../pm-amm/bet/action.server.ts";
import { creatorAddress } from "../pm-amm/creator.server.ts";
import { shelfError, shelfJson } from "../shelf/http.server.ts";
import { pariAddress } from "../signer/keys.server.ts";
import { jsonRpc, scanProgram, type NumbersRpc } from "./chain.ts";
import { NUMBERS_EVENT_VERSION, readEvent, type NumbersEvent } from "./events.ts";
import { summarize, type NumbersSummary } from "./summary.ts";

export const PM_AMM_NUMBERS = "pmAmmNumbers";
export const NUMBERS_CLUSTER = "mainnet";
/** How long one answer is shared by every request on a server, ms. */
export const NUMBERS_ANSWER_MS = 60_000;
/** The most transactions one read fetches; the rest wait for the next read, and the answer says it is not whole. */
export const READ_CAP = 200;

/** Where this version's rows of a cluster live. */
export const rowPrefix = (cluster = NUMBERS_CLUSTER) => `tx:${cluster}:v${NUMBERS_EVENT_VERSION}:`;
export const rowKey = (e: NumbersEvent, cluster = NUMBERS_CLUSTER) => `${rowPrefix(cluster)}${String(e.slot).padStart(12, "0")}:${e.signature}`;

/** Ryntra's own wallets as this server is configured: the pari fund, the judge, the creator wallet. */
export function ownWallets(): ReadonlySet<string> {
  return new Set([pariAddress("markets"), judgeAddress(), creatorAddress()].filter((w): w is string => typeof w === "string" && w.length > 0));
}

/**
 * What one server holds: the events it has read or loaded, the transactions that held none, and whether it has read the
 * program's whole history once (until then each read lists all of it).
 */
export type NumbersMemory = { loaded: boolean; whole: boolean; events: Map<string, NumbersEvent>; empty: Set<string> };
export const numbersMemory = (): NumbersMemory => ({ loaded: false, whole: false, events: new Map(), empty: new Set() });

export type NumbersDeps = Readonly<{
  store: () => GuardStore | null;
  rpc: () => NumbersRpc;
  now: () => number;
  own: () => ReadonlySet<string>;
  memory: NumbersMemory;
}>;

async function load(deps: NumbersDeps): Promise<void> {
  if (deps.memory.loaded) return;
  try {
    const store = deps.store();
    if (store) {
      const rows = await store.collection<unknown>(PM_AMM_NUMBERS).valuesWithPrefix(rowPrefix());
      for (const row of rows) {
        const event = readEvent(row);
        if (event) deps.memory.events.set(event.signature, event);
      }
    }
  } catch {
    /* The store refused: what this server reads itself still counts. */
  }
  deps.memory.loaded = true;
}

async function keepAll(deps: NumbersDeps, events: readonly NumbersEvent[]): Promise<void> {
  let store: GuardStore | null = null;
  try {
    store = deps.store();
  } catch {
    store = null;
  }
  if (!store) return;
  const rows = store.collection<NumbersEvent>(PM_AMM_NUMBERS);
  for (let i = 0; i < events.length; i += 10) {
    try {
      await Promise.all(events.slice(i, i + 10).map((e) => rows.insertIfAbsent(rowKey(e), e)));
    } catch {
      return;
    }
  }
}

/** The numbers now: the rows kept, then what the chain holds that they do not. */
export async function readNumbers(deps: NumbersDeps): Promise<NumbersSummary> {
  await load(deps);
  const memory = deps.memory;
  let newest: NumbersEvent | null = null;
  for (const e of memory.events.values()) if (!newest || e.slot > newest.slot) newest = e;
  const known = new Set([...memory.events.keys(), ...memory.empty]);
  const summary = (complete: boolean) => summarize([...memory.events.values()], { now: deps.now(), own: deps.own(), complete });
  let scan;
  try {
    scan = await scanProgram(deps.rpc(), { until: memory.whole ? (newest?.signature ?? null) : null, known, cap: READ_CAP });
  } catch (error) {
    /* The node refused to list: what this server read before still stands; with nothing read, there is no answer. */
    if (memory.events.size === 0) throw error;
    return summary(false);
  }
  for (const e of scan.events) memory.events.set(e.signature, e);
  for (const signature of scan.empty) memory.empty.add(signature);
  const complete = scan.listed && scan.pending === 0;
  if (complete) memory.whole = true;
  await keepAll(deps, scan.events);
  return summary(complete);
}

const shared = keep<NumbersSummary>(NUMBERS_ANSWER_MS, 1);
const sharedMemory = numbersMemory();
const live = (): NumbersDeps => ({
  store: () => getGuardRuntime().store,
  rpc: () => jsonRpc(resolveEndpoint("mainnet")),
  now: () => Math.floor(Date.now() / 1000),
  own: ownWallets,
  memory: sharedMemory,
});

/** `GET /api/predictions/numbers`. */
export async function ryntraNumbersAnswer(given: Partial<NumbersDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  try {
    const summary = Object.keys(given).length > 0 ? await readNumbers(deps) : await shared("numbers", () => readNumbers(deps));
    return shelfJson(summary, publicCacheHeaders(60, 300));
  } catch {
    return shelfError(failure("PROVIDER_UNAVAILABLE", "numbers"));
  }
}
