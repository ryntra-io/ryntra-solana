/**
 * The entries' reader as the deployed server runs it: the DLMM Pro node through earning's one door to the
 * venue (`lib/earn-pro/venue.server.ts`, which asks the gate first), Meteora's DLMM index, the wallet's holdings for a
 * device's entry, and the store — the database through the secret-gated functions, the process's memory behind it.
 * Server only. Reads only: nothing here signs or sends, and no key is held.
 */

import "server-only";

import { PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";

import { earnOpen } from "../../city/lib/earn/flag.ts";
import { earnProGate, type EarnProNetwork } from "../earn-pro/gate.ts";
import { readPier, readPiers } from "../earn-pro/piers.server.ts";
import { earnProConnection, earnProVenue, proNftAccount, proPositionAccount, proPositionPools } from "../earn-pro/venue.server.ts";
import { readWalletDlmmPositions } from "../liquidity/catalog/chain.server.ts";
import { getTransactionAnyVersion } from "../solana/v1-tx.ts";
import { rpcResult } from "../supabase-rpc.ts";
import { dlmmEventsOf } from "./entries.ts";
import { proRecordOf, type DlmmHistory, type EntriesDeps, type Holdings, type ProChain } from "./entries.server.ts";
import { createFallbackEntryStore, createMemoryEntryStore, createSupabaseEntryStore, ENTRIES_KEEP_DAYS, entriesPurgeDue, type EntryStore } from "./entries-store.ts";

type Env = Readonly<Record<string, string | undefined>>;

const DLMM_DATA_API = "https://dlmm.datapi.meteora.ag";
const DLMM_MS = 6_000;

/*
 * The node is the whole deployment's — swaps, Launch and Earn read it too. Every call this reader makes draws from one
 * bucket per process: a burst of `BUCKET_MOST`, then `BUCKET_PER_S` a second, whatever is asked and by whom. An empty
 * bucket stops the read where it is — a record not given stops the fold, a list refused leaves what was kept — and the
 * next read goes on from there.
 */
const BUCKET_MOST = 60;
const BUCKET_PER_S = 8;
const bucket = { tokens: BUCKET_MOST, at: Date.now() };
function take(): boolean {
  const now = Date.now();
  bucket.tokens = Math.min(BUCKET_MOST, bucket.tokens + ((now - bucket.at) / 1000) * BUCKET_PER_S);
  bucket.at = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}
const spent = () => new Error("The node's share for positions' histories is spent for now.");

/** The node of a network as the Pro reader asks it. */
export function nodeProChain(network: EarnProNetwork, env: Env = process.env): ProChain {
  const connection = earnProConnection(network);
  const venue = earnProVenue(network, connection, env);
  return {
    positionOf: proPositionAccount,
    async pools(nftMints) {
      if (!take()) throw spent();
      return proPositionPools(connection, nftMints);
    },
    async list(address, options) {
      if (!take()) throw spent();
      const rows = await connection.getSignaturesForAddress(new PublicKey(address), { limit: options.limit, ...(options.before ? { before: options.before } : {}), ...(options.until ? { until: options.until } : {}) }, "confirmed");
      return rows.map((row) => ({ signature: row.signature, slot: row.slot, err: row.err }));
    },
    async record(signature, position) {
      if (!take()) return null;
      const tx: VersionedTransactionResponse | null = await getTransactionAnyVersion(connection, signature);
      if (!tx || !tx.meta) return null;
      const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
      const list: string[] = [];
      for (let index = 0; index < keys.length; index += 1) list.push(keys.get(index)?.toBase58() ?? "");
      return proRecordOf(
        { signature, slot: tx.slot, blockTime: tx.blockTime ?? null, fee: tx.meta.fee, keys: list, postBalances: tx.meta.postBalances },
        tx.meta.err ? [] : venue.events.decode(tx),
        { ...position, account: proPositionAccount(position.nftMint) },
        proNftAccount,
      );
    },
  };
}

/*
 * Meteora's index is the whole deployment's — the DLMM catalog and the pools' limits read it too, within one quota.
 * This reader draws from a bucket of its own per process (a burst of `INDEX_MOST`, then `INDEX_PER_S` a second), and
 * keeps what the index said of a position: a history half a minute, an empty one or a refusal ten minutes — a request
 * naming addresses at random asks the index once for each. `fresh` reads past what was kept, never past the bucket.
 */
const INDEX_MOST = 20;
const INDEX_PER_S = 4;
const indexBucket = { tokens: INDEX_MOST, at: Date.now() };
function takeIndex(): boolean {
  const now = Date.now();
  indexBucket.tokens = Math.min(INDEX_MOST, indexBucket.tokens + ((now - indexBucket.at) / 1000) * INDEX_PER_S);
  indexBucket.at = now;
  if (indexBucket.tokens < 1) return false;
  indexBucket.tokens -= 1;
  return true;
}
const INDEXED = new Map<string, Readonly<{ events: ReturnType<typeof dlmmEventsOf>; at: number; ms: number }>>();
const INDEXED_MS = 30_000;
const INDEXED_EMPTY_MS = 10 * 60_000;
const INDEXED_MOST = 5_000;
/* A long history (a bot's thousands of events) is not kept in the process's memory: it is asked again within the bucket. */
const INDEXED_EVENTS_MOST = 200;
/* `at` — when the index was asked: what it said is as old as that, kept or not. */
const keepIndexed = (position: string, events: ReturnType<typeof dlmmEventsOf>, at: number) => {
  if (events && events.length > INDEXED_EVENTS_MOST) return;
  INDEXED.delete(position);
  if (INDEXED.size >= INDEXED_MOST) INDEXED.delete(INDEXED.keys().next().value!);
  INDEXED.set(position, { events, at, ms: events && events.length > 0 ? INDEXED_MS : INDEXED_EMPTY_MS });
};

/** Meteora's index of a DLMM position's events, oldest first, and when it said them; null where it did not answer. */
export const meteoraDlmmHistory: DlmmHistory = async (position, options) => {
  const kept = INDEXED.get(position);
  if (kept && !options?.fresh && Date.now() - kept.at < kept.ms) return kept.events ? { events: kept.events, at: kept.at } : null;
  if (!takeIndex()) return null;
  const at = Date.now();
  const response = await fetch(`${DLMM_DATA_API}/positions/${encodeURIComponent(position)}/historical?order_direction=asc`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(DLMM_MS), cache: "no-store" });
  if (!response.ok) {
    keepIndexed(position, null, at);
    return null;
  }
  const events = dlmmEventsOf(await response.json().catch(() => null));
  keepIndexed(position, events, at);
  return events ? { events, at } : null;
};

let store: EntryStore | null = null;
/** The deployment's store: the database where it is configured, the process's memory behind it. */
export function entryStore(): EntryStore {
  const configured = !!(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY && process.env.BETA_APP_SECRET);
  store ??= createFallbackEntryStore(configured ? createSupabaseEntryStore((fn, args) => rpcResult("earn-entries", fn, args)) : null, createMemoryEntryStore());
  return store;
}

/**
 * The entries' broom, from a cron that runs each minute (`/api/cron/pro-pools`): once an hour the database
 * lets go of the rows nobody asked about for `ENTRIES_KEEP_DAYS`, wherever positions' entries are served. undefined —
 * not this pass; null — no database answered; else how many rows went.
 */
export async function purgeEntriesDue(now: number = Date.now(), env: Env = process.env): Promise<number | null | undefined> {
  if (!entriesPurgeDue(now)) return undefined;
  const gate = entriesGate(env);
  if (!gate.proNetwork && !gate.dlmmOpen) return undefined;
  const store = entryStore();
  return store.purge ? store.purge(ENTRIES_KEEP_DAYS).catch(() => null) : null;
}

/** What is served here: DLMM Pro's network where its gate stands open, DLMM where Earn is open. */
export function entriesGate(env: Env = process.env): Readonly<{ proNetwork: EarnProNetwork | null; dlmmOpen: boolean }> {
  const gate = earnProGate(env);
  return { proNetwork: gate.open ? gate.network : null, dlmmOpen: earnOpen(env.NEXT_PUBLIC_RYNTRA_CITY_EARN) };
}

/*
 * A pool's side of SOL — «not a pool of SOL» too — kept a while in the process: a request naming pools at random asks
 * the node once for each, not on every request. Only an answer is kept; a node that did not answer is asked again.
 */
const SIDES = new Map<string, Readonly<{ solIsX: boolean | null; at: number }>>();
const SIDE_MS = 10 * 60_000;
const SIDES_MOST = 2_000;

/** When each Pro position was last walked without a figure, in the process (`EntriesDeps.attempts`). */
const ATTEMPTS = new Map<string, number>();

/** Everything the reader needs, as the deployment has it. */
export function entriesDeps(env: Env = process.env): EntriesDeps {
  const { proNetwork, dlmmOpen } = entriesGate(env);
  return {
    proNetwork,
    dlmmOpen,
    attempts: ATTEMPTS,
    store: entryStore(),
    chain: proNetwork ? nodeProChain(proNetwork, env) : null,
    dlmmHistory: dlmmOpen ? meteoraDlmmHistory : null,
    /* The index's DLMM rows are kept for the proven wallet's own positions only: its DLMM positions, not its Pro ones. */
    holdings: dlmmOpen ? nodeHoldings(env, { pro: false }) : null,
    solIsXOf: async (pool) => {
      if (!proNetwork) return null;
      const key = `${proNetwork}:${pool}`;
      const kept = SIDES.get(key);
      if (kept && Date.now() - kept.at < SIDE_MS) return kept.solIsX;
      const listed = (await readPiers(proNetwork, { env }).catch(() => null))?.piers.find((pier) => pier.address === pool);
      /* A pool off the list is read from the node: from the same share as the histories. */
      if (!listed && !take()) throw spent();
      const solIsX = listed ? listed.solIsX : ((await readPier(proNetwork, pool, { env }))?.pier.solIsX ?? null);
      if (SIDES.size >= SIDES_MOST) SIDES.delete(SIDES.keys().next().value!);
      SIDES.set(key, { solIsX, at: Date.now() });
      return solIsX;
    },
  };
}

/**
 * What a proven wallet holds now on the chain: an indexed read a public node may refuse — then it throws. `kinds` — which
 * to read; a kind not read answers empty. The wallet's DLMM positions come through the catalog's own read, which keeps
 * a wallet's answer a while and shares one read out among those who ask at once.
 */
export function nodeHoldings(env: Env = process.env, kinds: Readonly<{ pro?: boolean; dlmm?: boolean }> = {}): Holdings {
  const gate = entriesGate(env);
  const proNetwork = kinds.pro === false ? null : gate.proNetwork;
  const dlmmOpen = kinds.dlmm === false ? false : gate.dlmmOpen;
  return async (owner) => {
    const [pro, dlmm] = await Promise.all([
      proNetwork ? earnProVenue(proNetwork, undefined, env).holdings.ofWallet(owner).then((held) => new Set(held.positions.map((entry) => entry.nftMint))) : Promise.resolve(new Set<string>()),
      /* A read that did not go through holds nothing here: nothing is kept on its word. */
      dlmmOpen ? readWalletDlmmPositions(owner).then((read) => new Set(read.ok ? read.value.map((position) => position.address) : [])) : Promise.resolve(new Set<string>()),
    ]);
    return { pro, dlmm };
  };
}
