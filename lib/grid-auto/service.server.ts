/**
 * «the grid by itself», behind the Grid screen: the person draws a grid once in «Orders», says «By itself»,
 * signs once, and walks away; the agent places it, collects what fills and places it again on the other side, inside
 * the two policies the person signed (`./terms.ts`).
 *
 * The window asks for five things, and each the person's wallet signs and this server only relays:
 * - `review` — the grid's transactions: the smart account (when there is none), the vault with both coins and the SOL for
 *   its orders' rent, the two policies — one approval — with what it costs in SOL and what comes back; with `resume`,
 *   the rest of an approval that landed only in part;
 * - `submit` — the signed transactions, each checked to be the built one, relayed in order; what landed is read back
 *   from the chain: both policies — the grid works; part of it — the grid is «partial», shown with «Continue» and
 *   «Return», and its vault is never written over;
 * - `status` — the grids of a wallet as the chain holds them: working, partial, checking, expired, stopped — and whether
 *   anything is left to take back. A policy counts as the grid's only when its bytes carry the grid's own rules
 *   (`./chain.server.ts`): a care's at the same address is never worked, never revoked;
 * - `stop` — `keep: true` revokes the agent and leaves the money where it is; otherwise everything back to the person,
 *   built from the chain. While the person signs it, the agent pauses; a stop cancelled in the wallet (`relay` with
 *   `cancelled`) or never sent lets the grid work on;
 * - `relay` — the signed stop.
 * The agent's round (`gridAutoMinute`, the cron of ladders) reads each working grid and does what `./cycle.ts` says.
 *
 * Every action is the proven wallet's own: the door (`../care/door.server.ts`) hands these functions only the address the
 * wallet proved. The switch (`./gate.ts`) closed, no grid starts and the agent runs none — but the way back is always
 * open: `status`, `stop` and `relay` answer for the grids already there. Ryntra's fee is the order's referral (D-M3),
 * as on every DLMM Pro limit order; the grid adds none.
 */

import { createHash } from "node:crypto";
import { CollectFeeMode, type DlmmProClient } from "@meteora-ag/dlmm-pro-sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type Connection, type TransactionInstruction } from "@solana/web3.js";

import { ATTRIBUTION_REGISTRY } from "../attribution/registry.ts";
import { decimalsOf, tokenProgramOf } from "../core/venues/meteora-dlmm-pro/pools.server.ts";
import { dlmmProClientOf } from "../core/venues/meteora-dlmm-pro/sdk.server.ts";
import { createDlmmProVenue } from "../core/venues/meteora-dlmm-pro/venue.server.ts";
import { getGuardRuntime } from "../guard/runtime.ts";
import type { GuardStore } from "../guard/store.ts";
import { gridPlan, type GridShape } from "../grid/plan.ts";
import { agentKeyFor } from "../mandate/agent-service.server.ts";
import { unsignedTransaction, type SmartAccount } from "../mandate/human.ts";
import { mandateConnection, onNetwork } from "../mandate/service.server.ts";
import { readProgramConfig, readSettings, refusalOf, ssaAddress } from "../mandate/ssa.ts";
import { programOnly } from "./build.server.ts";
import { entryStateOf, gridLanded, gridLeft, readGridOnChain, type GridOnChain } from "./chain.server.ts";
import { TOKEN_2022_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS, gridEntryCost, GRID_POLICIES_RENT_LAMPORTS, GRID_POLICIES_RENT_LAMPORTS_CAPPED } from "./costs.ts";
import { GridSendRefused, firstQueue, freshState, gridPass, referralFor, type GridBook, type GridPassState, type OrderRead, type PassLine } from "./cycle.ts";
import { GRID_AGENT_FEE_LAMPORTS, GRID_RENT_LAMPORTS, ownAccount, planGridEnable, planGridResume, planGridRevoke, planGridStop, type GridAuto } from "./enable.ts";
import { GRID_AUTO_ENV, gridAutoGate, type GridAutoNetwork } from "./gate.ts";
import { gridAutoSigner } from "./signer.server.ts";
import { GRID_MAX_DAYS, GRID_VAULT_BASE, GRID_VAULT_LAST, TOKEN_2022_PROGRAM } from "./terms.ts";

type Env = Readonly<Record<string, string | undefined>>;

export const GRID_AUTO_BOOK = "gridAuto" as const;
/**
 * The width of one agent round's claim: two instances never act on the same grid in one window. A minute — the
 * grid's own cron (`/api/cron/grid-auto`) comes every minute, so her stop and a filled level are seen within one; a round
 * still at work from the window before holds the grid (`GRID_ROUND_HOLD_MS`).
 */
export const GRID_TICK_MS = 60_000;
/** How long a round that took a grid and has not said it is done holds it from the next window's round: past the cron's own minute, no round lives. */
export const GRID_ROUND_HOLD_MS = 90_000;
/** The minute's pass takes no new grid after this: a pass ends before the next minute's begins. */
export const GRID_PASS_BUDGET_MS = 35_000;
/** How long the agent waits on a stop the person is signing: past it, a stop never sent lets the grid work on. */
export const GRID_STOP_HOLD_MS = 10 * 60_000;
/** How long transactions built for the person may still land when their blockhash's last block is not known (some 150 blocks). */
export const GRID_BLOCKHASH_HOLD_MS = 3 * 60_000;
const EVENTS_KEPT = 60;

const fail = (code: string, reason: string) => ({ ok: false as const, code, reason });
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const addressOf = (text: unknown): PublicKey | null => {
  if (typeof text !== "string") return null;
  try {
    const key = new PublicKey(text.trim());
    return key.toBase58() === text.trim() ? key : null;
  } catch {
    return null;
  }
};

/* ------------------------------------------------------------------ the book */

export type GridJson = Readonly<{
  cluster: GridAutoNetwork;
  owner: string;
  agent: string;
  settings: string;
  vaultIndex: number;
  vault: string;
  placePolicy: string;
  tendPolicy: string;
  placeSeed: string;
  tendSeed: string;
  pool: Readonly<{ address: string; mintX: string; mintY: string; programX: string; programY: string }>;
  referral: Readonly<{ owner: string; accounts: readonly string[] }> | null;
  /** Only on a grid approved before 27.11 (its policy bounded the sums); a new grid has none of the three. */
  perOrder?: Readonly<{ x: string; y: string }>;
  daily?: Readonly<{ x: string; y: string }>;
  rentDaily?: string;
  levels: readonly number[];
  /** Null — the agent's rules have no end date (every grid from 27.11 on). */
  expiresAt: string | null;
}>;

export type GridStatus = "signing" | "partial" | "working" | "stopping" | "checking" | "expired" | "stopped";

export type GridEvent = Readonly<{ at: number; did: PassLine["did"]; side: "ask" | "bid" | null; signature: string | null; why: string | null }>;

export type GridEntry = Readonly<{
  v: 1;
  key: string;
  grid: GridJson;
  /**
   * `signing` — built, nothing of it on the chain; `partial` — the approval landed in part: the vault holds money, a
   * policy is missing; `working`; `stopping` — a stop is being signed, the agent waits; `checking` — the person's
   * transactions went out and the chain was not read after them: the next read settles it, the agent waits; `expired` —
   * past the grid's end; `stopped` — no policy stands, whatever money is left is the person's to take back.
   */
  status: GridStatus;
  /** When a stop was built, and the state the grid goes back to if it is never sent. */
  stoppingAt?: number;
  stoppedFrom?: GridStatus;
  /** What a `checking` entry waits to read back: the approval (or its rest) or the stop. */
  checking?: "approval" | "stop";
  /** When the signed approval first went out: before it, nothing of a `signing` entry can be on the chain. */
  sentAt?: number;
  /** The last block the transactions built for the person can land in: till then their vault's index stays theirs. */
  lastValidBlockHeight?: number;
  /** The hashes of the messages the person was asked to sign, in order — only those are relayed. */
  messages: readonly string[];
  /** The band the person drew and what each level rests at the start: the quote under the price, the coin over it. */
  shape: GridShape;
  amount: number;
  perLevel: Readonly<{ x: string; y: string }>;
  decimals: Readonly<{ x: number; y: number }>;
  events: readonly GridEvent[];
  /**
   * Her stop, as her ticket showed it: so many percent under the band's lower price — that price, and the
   * pool's tick it falls on. Under it the agent cancels every order and ends the round (`./cycle.ts`). Kept in the book
   * with the grid she signed for, not on the chain: it only ever makes the agent do less. Absent — none.
   */
  stop?: GridStop;
  /** Her stop has done its work: no order stands, the agent places nothing more. The money is hers to take back. */
  halted?: Readonly<{ at: number }>;
  createdAt: number;
  updatedAt: number;
}>;

export type GridStop = Readonly<{ pct: number; price: number; belowTick: number }>;

/** Her stop's bounds, percent under the band's lower price: any figure between them is hers to set. */
export const GRID_STOP_PCT = Object.freeze({ min: 0.5, max: 90 });

const bookOf = (store: GuardStore) => store.collection<GridEntry>(GRID_AUTO_BOOK);
const keyOf = (cluster: string, owner: string, vaultIndex: number) => `g:${cluster}:${owner}:${vaultIndex}`;
const passKey = (key: string) => `p:${key}`;
const stopKey = (key: string) => `s:${key}`;

export function gridToJson(grid: GridAuto): GridJson {
  const t = grid.terms;
  return {
    cluster: grid.cluster,
    owner: t.human.toBase58(),
    agent: t.agent.toBase58(),
    settings: grid.settings.toBase58(),
    vaultIndex: grid.vaultIndex,
    vault: grid.vault.toBase58(),
    placePolicy: grid.placePolicy.toBase58(),
    tendPolicy: grid.tendPolicy.toBase58(),
    placeSeed: grid.placeSeed.toString(),
    tendSeed: grid.tendSeed.toString(),
    pool: { address: t.pool.address.toBase58(), mintX: t.pool.mintX.toBase58(), mintY: t.pool.mintY.toBase58(), programX: t.pool.programX.toBase58(), programY: t.pool.programY.toBase58() },
    referral: t.referral ? { owner: t.referral.owner.toBase58(), accounts: t.referral.accounts.map((key) => key.toBase58()) } : null,
    ...(t.caps ? { perOrder: { x: t.caps.perOrder.x.toString(), y: t.caps.perOrder.y.toString() }, daily: { x: t.caps.daily.x.toString(), y: t.caps.daily.y.toString() }, rentDaily: t.caps.rentDaily.toString() } : {}),
    levels: [...t.levels],
    expiresAt: t.expiresAt === null ? null : t.expiresAt.toString(),
  };
}

/**
 * The bounds a grid approved before 27.11 was written with: all three, or none (a new grid). A row with only part of
 * them is broken — read as «new» its old policy would be taken for a stranger's, and «Stop» would not revoke it.
 */
function capsOf(json: GridJson): GridAuto["terms"]["caps"] {
  const present = [json.perOrder, json.daily, json.rentDaily].filter((field) => field !== undefined && field !== null).length;
  if (present === 0) return null;
  if (present !== 3 || !json.perOrder || !json.daily || json.rentDaily == null) throw new Error("The grid's row carries only part of its bounds.");
  return { perOrder: { x: BigInt(json.perOrder.x), y: BigInt(json.perOrder.y) }, daily: { x: BigInt(json.daily.x), y: BigInt(json.daily.y) }, rentDaily: BigInt(json.rentDaily) };
}

export function gridFromJson(json: GridJson): GridAuto {
  const pk = (value: string) => new PublicKey(value);
  return {
    cluster: json.cluster,
    terms: {
      human: pk(json.owner),
      agent: pk(json.agent),
      pool: { address: pk(json.pool.address), mintX: pk(json.pool.mintX), mintY: pk(json.pool.mintY), programX: pk(json.pool.programX), programY: pk(json.pool.programY) },
      referral: json.referral ? { owner: pk(json.referral.owner), accounts: json.referral.accounts.map(pk) } : null,
      caps: capsOf(json),
      levels: [...json.levels],
      expiresAt: json.expiresAt === null || json.expiresAt === undefined ? null : BigInt(json.expiresAt),
    },
    settings: pk(json.settings),
    vaultIndex: json.vaultIndex,
    vault: pk(json.vault),
    placePolicy: pk(json.placePolicy),
    tendPolicy: pk(json.tendPolicy),
    placeSeed: BigInt(json.placeSeed),
    tendSeed: BigInt(json.tendSeed),
  };
}

/** The agent's round, kept beside the row: the pass rewrites it often, the row only when the person acts. */
export const gridBookOf = (store: GuardStore): GridBook => ({
  read: async (key) => ((await store.collection<GridPassState>(GRID_AUTO_BOOK).get(passKey(key))) as GridPassState | undefined) ?? null,
  write: async (key, state) => store.collection<GridPassState>(GRID_AUTO_BOOK).set(passKey(key), state),
});

export async function gridsOf(store: GuardStore, cluster: string, owner: string): Promise<readonly GridEntry[]> {
  return (await bookOf(store).valuesWithPrefix(`g:${cluster}:${owner}:`)).filter((row) => row && row.v === 1 && typeof row.key === "string" && row.key.startsWith("g:"));
}

/**
 * Where a grid stands now, the clock read: a stop being signed past its hold goes back to what the grid was; a working
 * grid past its end has expired. The agent and its signer act on «working» alone.
 */
export function standingOf(entry: Pick<GridEntry, "status" | "stoppingAt" | "stoppedFrom" | "grid">, nowMs: number): GridStatus {
  if (entry.status === "stopping" && nowMs - (entry.stoppingAt ?? 0) > GRID_STOP_HOLD_MS) return entry.stoppedFrom ?? "working";
  if (entry.status === "working" && entry.grid.expiresAt != null && BigInt(Math.floor(nowMs / 1000)) >= BigInt(entry.grid.expiresAt)) return "expired";
  return entry.status;
}

/**
 * Whether the transactions built for an entry can no longer land: the chain is past their blockhash's last block — or,
 * where that block is not known, its time has passed. Unread, they still may.
 */
export function blockhashGone(entry: Pick<GridEntry, "lastValidBlockHeight" | "updatedAt">, height: number | null, nowMs: number): boolean {
  if (entry.lastValidBlockHeight !== undefined) return height !== null && height > entry.lastValidBlockHeight;
  return nowMs - entry.updatedAt > GRID_BLOCKHASH_HOLD_MS;
}

/** The grid starts working: its first orders wait to be placed, unless the agent's round already holds them. */
async function becomeWorking(store: GuardStore, connection: Connection, entry: GridEntry, now: number): Promise<GridEntry> {
  const grid = gridFromJson(entry.grid);
  if (!(await gridBookOf(store).read(entry.key))) {
    const pool = await dlmmProClientOf(connection).state.fetchPool(grid.terms.pool.address);
    await gridBookOf(store).write(entry.key, freshState(firstQueue(grid.terms.levels, pool.tickCurrentId, { x: BigInt(entry.perLevel.x), y: BigInt(entry.perLevel.y) }, pool.tickSpacing)));
  }
  const next: GridEntry = { ...entry, status: "working", checking: undefined, updatedAt: now };
  await bookOf(store).set(entry.key, next);
  return next;
}

type Height = () => Promise<number | null>;
/** The chain's block height, read once for all the entries one request settles. */
const heightOf = (connection: Pick<Connection, "getBlockHeight">): Height => {
  let read: Promise<number | null> | null = null;
  return () => (read ??= connection.getBlockHeight("confirmed").catch(() => null));
};

/**
 * An entry set right by the chain's word on it — the grid's own policies only, read from their bytes:
 * - an approval (`signing` once it went out, `partial`, `checking` of an approval): both policies — working; part of it —
 *   partial; nothing — as it was, and once its transactions can no longer land a `checking` is `signing` again and a
 *   `signing` stops being read;
 * - a stop (`checking` of a stop): no policy of the grid's — stopped, its round cleared when nothing is left; a policy
 *   still there once the stop can no longer land — back to what the grid was;
 * - `stopping` whose stop the chain shows done — no policy, nothing left — stopped.
 * A `signing` entry never sent is left alone: nothing of it can be on the chain, whatever accounts stand there.
 */
async function settleEntry(store: GuardStore, connection: Connection, entry: GridEntry, chain: GridOnChain, now: number, height: Height): Promise<GridEntry> {
  const set = async (next: GridEntry) => {
    await bookOf(store).set(entry.key, next);
    return next;
  };
  const approval = entry.status === "partial" || (entry.status === "signing" && entry.sentAt !== undefined) || (entry.status === "checking" && entry.checking !== "stop");
  if (approval) {
    const state = entryStateOf(chain);
    if (state === "working") return becomeWorking(store, connection, entry, now);
    if (state === "partial") return entry.status === "partial" ? entry : set({ ...entry, status: "partial", checking: undefined, updatedAt: now });
    if (entry.status === "checking" && blockhashGone(entry, await height(), now)) return set({ ...entry, status: "signing", checking: undefined, sentAt: undefined, updatedAt: now });
    if (entry.status === "signing" && blockhashGone(entry, await height(), now)) return set({ ...entry, sentAt: undefined, updatedAt: now });
    return entry;
  }
  if (entry.status === "checking") {
    if (!chain.place && !chain.tend) {
      if (!gridLeft(chain)) await gridBookOf(store).write(entry.key, freshState());
      return set({ ...entry, status: "stopped", checking: undefined, stoppingAt: undefined, stoppedFrom: undefined, updatedAt: now });
    }
    if (blockhashGone(entry, await height(), now)) return set({ ...entry, status: entry.stoppedFrom ?? "working", checking: undefined, stoppingAt: undefined, stoppedFrom: undefined, updatedAt: now });
    return entry;
  }
  if (entry.status === "stopping" && !chain.place && !chain.tend && !gridLeft(chain)) return set({ ...entry, status: "stopped", stoppingAt: undefined, stoppedFrom: undefined, updatedAt: now });
  return entry;
}

/**
 * Each grid of a wallet with the chain's word on it, each set right in the book (`settleEntry`). One grid's failure — its
 * pool unread as it starts, the book not written — never hides the others: that one reads as `checking`, and the next
 * read settles it.
 */
async function entriesOnChain(connection: Connection, store: GuardStore, cluster: string, owner: string, now: number, height: Height = heightOf(connection)): Promise<readonly Readonly<{ entry: GridEntry; chain: GridOnChain | null }>[]> {
  const out: { entry: GridEntry; chain: GridOnChain | null }[] = [];
  for (const entry of await gridsOf(store, cluster, owner)) {
    const chain = await readGridOnChain(connection, gridFromJson(entry.grid)).catch(() => null);
    let row = entry;
    if (chain) {
      row = await settleEntry(store, connection, entry, chain, now, height).catch((): GridEntry => (entry.status === "signing" || entry.status === "partial" ? { ...entry, status: "checking", checking: "approval" } : entry));
    }
    out.push({ entry: row, chain });
  }
  return out;
}

/* ------------------------------------------------------------------ the pool, the levels, the bounds */

type PoolRead = Readonly<{ address: PublicKey; mintX: PublicKey; mintY: PublicKey; programX: PublicKey; programY: PublicKey; decimals: { x: number; y: number }; tickSpacing: number; tickCurrent: number; price: number; feeOnlyY: boolean }>;

async function poolOf(connection: Connection, client: DlmmProClient, address: PublicKey): Promise<PoolRead | null> {
  const pool = await client.state.fetchPool(address).catch(() => null);
  if (!pool) return null;
  const decimals = await decimalsOf(connection, [pool.tokenXMint, pool.tokenYMint]).catch(() => null);
  const x = decimals?.get(pool.tokenXMint.toBase58());
  const y = decimals?.get(pool.tokenYMint.toBase58());
  if (x === undefined || y === undefined) return null;
  const sqrt = Number(BigInt(pool.sqrtPrice.toString())) / 2 ** 64;
  return {
    address,
    mintX: pool.tokenXMint,
    mintY: pool.tokenYMint,
    programX: tokenProgramOf(pool.tokenXFlag),
    programY: tokenProgramOf(pool.tokenYFlag),
    decimals: { x, y },
    tickSpacing: pool.tickSpacing,
    tickCurrent: pool.tickCurrentId,
    price: sqrt * sqrt * 10 ** (x - y),
    feeOnlyY: pool.collectFeeMode === CollectFeeMode.OnlyY,
  };
}

/** A level's price, quote per whole coin, as the pool's tick nearest to it on the pool's spacing. */
export function tickOfPrice(price: number, decimals: Readonly<{ x: number; y: number }>, tickSpacing: number): number {
  const raw = price * 10 ** (decimals.y - decimals.x);
  return Math.round(Math.log(raw) / Math.log(1.0001) / tickSpacing) * tickSpacing;
}

/** Ryntra's referral owner — the registry's on mainnet, the lane's devnet variable on devnet — as the limit orders name it. */
function referralOwnerOf(network: GridAutoNetwork, env: Env): PublicKey | null {
  if (network === "mainnet") return addressOf(ATTRIBUTION_REGISTRY.find((row) => row.id === "solana-launch-fee-claimer" && row.end === null)?.address ?? null);
  return addressOf(env.RYNTRA_PRO_LIMITS_DEVNET_REFERRAL ?? null);
}

/* ------------------------------------------------------------------ review · submit */

export type GridReviewInput = Readonly<{ owner: string; pool: string; lower: number; upper: number; levels: number; amount: number; days?: number; resume?: string; /** Her stop, percent under the band's lower price; absent — none. */ stopPct?: number }>;

type Deps = Readonly<{ env?: Env; store?: GuardStore; connection?: Connection; now?: () => number }>;
const connectionFor = (deps: Deps, cluster: GridAutoNetwork): Connection => deps.connection ?? mandateConnection(cluster);

/**
 * The smart account a new grid lives in, and its vault: the person's own account where the chain holds one — made by an
 * earlier grid, even one whose approval landed only in part, or by a care — and a vault past every one the book or the
 * chain holds anything of. A vault with money in it is never handed out again.
 */
async function smartAccountOf(connection: Connection, store: GuardStore, cluster: GridAutoNetwork, owner: PublicKey, rows: readonly Readonly<{ entry: GridEntry; chain: GridOnChain | null }>[], height: number | null, now: number): Promise<Readonly<{ account: SmartAccount; vaultIndex: number; settingsLamports: bigint | null }>> {
  const newest = [...rows].sort((a, b) => b.entry.createdAt - a.entry.createdAt);
  const cares = (await store.collection<Readonly<{ v?: number; status?: string; care?: { settings?: string } }>>("agentCare").valuesWithPrefix(`c:${cluster}:${owner.toBase58()}:`).catch(() => [])).filter((row) => row?.v === 1);
  const candidates = [...newest.filter((row) => row.chain?.settings).map((row) => row.entry.grid.settings), ...cares.map((row) => row.care?.settings).filter((key): key is string => typeof key === "string")];
  const vaultIndex = vaultIndexOf(rows, height, now);
  for (const known of candidates) {
    const info = await connection.getAccountInfo(new PublicKey(known), "confirmed");
    if (info) return { account: { kind: "present", settings: new PublicKey(known), state: readSettings(info.data) }, vaultIndex, settingsLamports: null };
  }
  const config = await connection.getAccountInfo(ssaAddress.programConfig(), "confirmed");
  if (!config) throw new Error("the smart account program is not here");
  const read = readProgramConfig(config.data);
  return { account: { kind: "absent", config: read }, vaultIndex, settingsLamports: read.creationFee };
}

type EntryRow = Readonly<{ entry: Readonly<{ status: GridStatus; grid: Readonly<{ vaultIndex: number }>; lastValidBlockHeight?: number; updatedAt: number }>; chain: Pick<GridOnChain, "place" | "tend" | "lamports" | "x" | "y"> | null }>;

/**
 * Whether an entry gives its vault's index back: it is still signing, the chain was read and holds nothing of it, and
 * its transactions can no longer land — a signed approval whose landing was not seen (a confirmation that never came,
 * a function cut off mid-way) may still land in that vault until its blockhash is past.
 */
const indexFree = (row: EntryRow, height: number | null, nowMs: number): boolean => row.entry.status === "signing" && row.chain !== null && !gridLanded(row.chain as GridOnChain) && blockhashGone(row.entry, height, nowMs);

/** The vault a new grid takes: past every one the book or the chain holds anything of, or that may still be landed in. */
export function vaultIndexOf(rows: readonly EntryRow[], height: number | null, nowMs: number): number {
  const taken = rows.filter((row) => !indexFree(row, height, nowMs)).map((row) => row.entry.grid.vaultIndex);
  return taken.length ? Math.max(GRID_VAULT_BASE - 1, ...taken) + 1 : GRID_VAULT_BASE;
}

/** For the tests: the hash a built message is kept by, and the vault a new grid takes. */
export const __forTests = Object.freeze({ sha: (bytes: Uint8Array) => sha(bytes), vaultIndexOf, blockhashGone });

export type GridCostJson = Readonly<{ totalLamports: string; backLamports: string; parts: Readonly<Record<"vaultRent" | "agentFees" | "policies" | "accounts" | "smartAccount", string>> }>;

export type GridReview = Readonly<{
  ok: true;
  key: string;
  transactions: readonly string[];
  vault: string;
  /** What leaves the wallet: the coin and the quote into the vault, the SOL for rent and the agent's fees. */
  goesIn: Readonly<{ coinRaw: string; quoteRaw: string; lamports: string }>;
  /** The approval's SOL to the lamport: all of it, and what comes back. */
  costs: GridCostJson;
  /** Unix seconds when the agent's rules end; null — they do not. */
  expiresAt: number | null;
  /** Her stop as the book keeps it with this grid — the screen holds it against her ticket; null — none. */
  stop: Readonly<{ pct: number; price: number }> | null;
}>;

const costJson = (cost: ReturnType<typeof gridEntryCost>): GridCostJson => ({
  totalLamports: cost.totalLamports.toString(),
  backLamports: cost.backLamports.toString(),
  parts: { vaultRent: cost.parts.vaultRent.toString(), agentFees: cost.parts.agentFees.toString(), policies: cost.parts.policies.toString(), accounts: cost.parts.accounts.toString(), smartAccount: cost.parts.smartAccount.toString() },
});
/** Her stop as a review says it back — its percent and price; null — none. */
const stopSaid = (entry: Pick<GridEntry, "stop">): Readonly<{ pct: number; price: number }> | null => (entry.stop ? { pct: entry.stop.pct, price: entry.stop.price } : null);
const endOf = (json: Pick<GridJson, "expiresAt">): number | null => (json.expiresAt == null ? null : Number(json.expiresAt));
const accountRent = (program: PublicKey) => (program.equals(TOKEN_2022_PROGRAM) ? TOKEN_2022_ACCOUNT_RENT_LAMPORTS : TOKEN_ACCOUNT_RENT_LAMPORTS);

/**
 * Where the switch says nothing (open by default), a new grid is taken on only by a deployment that holds the
 * agent's key: one that could never run its rounds — a preview, a stand without the key — takes no money into a vault
 * nothing tends. A switch that names its network is the deployment's own word, as before. Her way back never asks this.
 */
function runsHere(env: Env, gate: Extract<ReturnType<typeof gridAutoGate>, { open: true }>): boolean {
  if (gate.network !== "mainnet" || env[GRID_AUTO_ENV]?.trim()) return true;
  return agentKeyFor(env, { open: true, network: "mainnet", pool: null, agent: gate.agent } as Parameters<typeof agentKeyFor>[1]) !== null;
}

export async function reviewGrid(input: GridReviewInput, deps: Deps = {}): Promise<GridReview | ReturnType<typeof fail>> {
  const env = deps.env ?? process.env;
  const gate = gridAutoGate(env);
  if (!gate.open || !runsHere(env, gate)) return fail("GRID_AUTO_CLOSED", "The grid does not run by itself here yet.");
  const owner = addressOf(input.owner);
  if (!owner) return fail("BAD_REQUEST", "The wallet is not an address.");
  const connection = connectionFor(deps, gate.network);
  if (!(await onNetwork(connection, gate.network))) return fail("NOT_NETWORK", `The endpoint is not ${gate.network}.`);
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now?.() ?? Date.now();
  const nowSeconds = BigInt(Math.floor(now / 1000));
  if (input.resume) return resumeGrid(input.resume, owner, connection, store, now);
  const poolKey = addressOf(input.pool);
  if (!poolKey) return fail("BAD_REQUEST", "The pool is not an address.");
  const client = dlmmProClientOf(connection);
  const pool = await poolOf(connection, client, poolKey);
  if (!pool) return fail("GRID_POOL", "The grid runs on a pool of Meteora DLMM Pro.");
  const shape: GridShape = { lower: input.lower, upper: input.upper, levels: input.levels };
  const plan = gridPlan(shape, input.amount, { price: pool.price, coinDecimals: pool.decimals.x, quoteDecimals: pool.decimals.y });
  if (plan.issue) return fail("GRID_SHAPE", `The grid is not drawn: ${plan.issue}.`);
  const levels = plan.prices.map((price) => tickOfPrice(price, pool.decimals, pool.tickSpacing));
  if (new Set(levels).size !== levels.length) return fail("GRID_SHAPE", "Two levels fall on one tick of the pool: draw fewer or a wider band.");
  /* Her stop — a price under the band's lowest level, on the pool's own tick; a figure that is not one is refused, never rounded into another. */
  let stop: GridStop | undefined;
  if (input.stopPct !== undefined) {
    if (!Number.isFinite(input.stopPct) || input.stopPct < GRID_STOP_PCT.min || input.stopPct > GRID_STOP_PCT.max) return fail("GRID_STOP", "The stop is a share under the band's lower price.");
    const price = input.lower * (1 - input.stopPct / 100);
    const belowTick = tickOfPrice(price, pool.decimals, pool.tickSpacing);
    if (!(price > 0) || !Number.isFinite(belowTick) || belowTick >= Math.min(...levels)) return fail("GRID_STOP", "The stop stands under the grid's lowest level.");
    stop = { pct: input.stopPct, price, belowTick };
  }
  const buys = plan.split.buys.length;
  const sells = plan.split.sells.length;
  const perLevel = { x: sells ? plan.put.coinRaw / BigInt(sells) : 0n, y: buys ? plan.put.quoteRaw / BigInt(buys) : 0n };
  /* No cap on an order or a day: the grid's money is what goes into its vault. */
  /* No end date unless a caller asks for one; the window never does — «Stop» and «Revoke» are always there. */
  const days = typeof input.days === "number" && Number.isFinite(input.days) ? Math.min(GRID_MAX_DAYS, Math.max(1, Math.round(input.days))) : null;
  const height = heightOf(connection);
  const rows = await entriesOnChain(connection, store, gate.network, owner.toBase58(), now, height);
  const blockHeight = await height();
  const { account, vaultIndex, settingsLamports } = await smartAccountOf(connection, store, gate.network, owner, rows, blockHeight, now);
  if (vaultIndex > GRID_VAULT_LAST) return fail("GRID_FULL", "This wallet runs as many grids as it can.");
  const referralOwner = referralOwnerOf(gate.network, env);
  const feeCoins = pool.feeOnlyY ? [{ mint: pool.mintY, program: pool.programY }] : [{ mint: pool.mintX, program: pool.programX }, { mint: pool.mintY, program: pool.programY }];
  const referral = referralOwner ? { owner: referralOwner, accounts: feeCoins.map((coin) => getAssociatedTokenAddressSync(coin.mint, referralOwner, true, coin.program)) } : null;
  let plan2;
  try {
    plan2 = planGridEnable({
      cluster: gate.network,
      terms: { human: owner, agent: gate.agent, pool: { address: poolKey, mintX: pool.mintX, mintY: pool.mintY, programX: pool.programX, programY: pool.programY }, referral, caps: null, levels, expiresAt: days === null ? null : nowSeconds + BigInt(days) * 86_400n },
      account,
      fund: { x: perLevel.x * BigInt(sells), y: perLevel.y * BigInt(buys) },
      decimals: pool.decimals,
      nowSeconds,
      vaultIndex,
    });
  } catch (error) {
    return fail("GRID_TERMS", error instanceof Error ? error.message : "The grid is not written.");
  }
  const key = keyOf(gate.network, owner.toBase58(), vaultIndex);
  const existing = rows.find((row) => row.entry.key === key);
  /* Never written over: a grid at work, a vault with money in it, one the chain did not answer for, or one still landing. */
  if (existing && !indexFree(existing, blockHeight, now)) return fail("GRID_TAKEN", "This grid is already there.");
  const own = await connection.getMultipleAccountsInfo([ownAccount(owner, pool.mintX, pool.programX), ownAccount(owner, pool.mintY, pool.programY)], "confirmed");
  const costs = gridEntryCost({
    vaultAccounts: [accountRent(pool.programX), accountRent(pool.programY)],
    ownAccounts: [own[0] ? null : accountRent(pool.programX), own[1] ? null : accountRent(pool.programY)].filter((rent): rent is bigint => rent !== null),
    smartAccountFee: settingsLamports,
  });
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const txs = plan2.transactions.map((instructions) => unsignedTransaction(owner, instructions, blockhash, []));
  const grid = gridToJson(plan2.grid);
  await bookOf(store).set(key, { v: 1, key, grid, status: "signing", messages: txs.map((tx) => sha(tx.message.serialize())), lastValidBlockHeight, shape, amount: input.amount, perLevel: { x: perLevel.x.toString(), y: perLevel.y.toString() }, decimals: pool.decimals, events: [], ...(stop ? { stop } : {}), createdAt: now, updatedAt: now });
  return {
    ok: true,
    key,
    transactions: txs.map((tx) => Buffer.from(tx.serialize()).toString("base64")),
    vault: grid.vault,
    goesIn: { coinRaw: (perLevel.x * BigInt(sells)).toString(), quoteRaw: (perLevel.y * BigInt(buys)).toString(), lamports: (GRID_RENT_LAMPORTS + GRID_AGENT_FEE_LAMPORTS).toString() },
    costs: costJson(costs),
    expiresAt: endOf(grid),
    stop: stop ? { pct: stop.pct, price: stop.price } : null,
  };
}

/**
 * The rest of an approval that landed only in part: the smart account and the vault's money stand, a policy does not.
 * Built from the chain as it stands — the policies still missing, with the seeds the account counts now — for the same
 * vault, so the money already there is the grid's.
 */
async function resumeGrid(key: string, owner: PublicKey, connection: Connection, store: GuardStore, now: number): Promise<GridReview | ReturnType<typeof fail>> {
  const entry = await bookOf(store).get(key);
  if (!entry || entry.grid.owner !== owner.toBase58() || (entry.status !== "partial" && entry.status !== "signing")) return fail("GRID_UNKNOWN", "Nothing to continue here.");
  const grid = gridFromJson(entry.grid);
  const chain = await readGridOnChain(connection, grid).catch(() => null);
  if (!chain) return fail("GRID_UNREAD", "The grid was not read. Try again.");
  if (!chain.settings || !gridLanded(chain)) return fail("GRID_UNKNOWN", "Nothing of it landed: start it again.");
  if (chain.place && chain.tend) {
    await becomeWorking(store, connection, entry, now);
    return { ok: true, key, transactions: [], vault: entry.grid.vault, goesIn: { coinRaw: "0", quoteRaw: "0", lamports: "0" }, costs: costJson(gridEntryCost({ vaultAccounts: [], ownAccounts: [], smartAccountFee: null })), expiresAt: endOf(entry.grid), stop: stopSaid(entry) };
  }
  const info = await connection.getAccountInfo(grid.settings, "confirmed");
  if (!info) return fail("GRID_UNREAD", "The grid was not read. Try again.");
  let plan;
  try {
    plan = planGridResume(grid, readSettings(info.data), { place: chain.place, tend: chain.tend }, BigInt(Math.floor(now / 1000)));
  } catch (error) {
    return fail("GRID_TERMS", error instanceof Error ? error.message : "The grid is not resumed.");
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const txs = plan.transactions.map((instructions) => unsignedTransaction(owner, instructions, blockhash, []));
  const json = gridToJson(plan.grid);
  await bookOf(store).set(key, { ...entry, grid: json, status: "partial", checking: undefined, messages: txs.map((tx) => sha(tx.message.serialize())), lastValidBlockHeight, updatedAt: now });
  const missing = (chain.place ? 0n : 1n) + (chain.tend ? 0n : 1n);
  /* The rules it lacks are the ones its approval wrote: a grid approved before 27.11 gets its bounds back, at their rent. */
  const policies = ((grid.terms.caps ? GRID_POLICIES_RENT_LAMPORTS_CAPPED : GRID_POLICIES_RENT_LAMPORTS) * missing) / 2n;
  return {
    ok: true,
    key,
    transactions: txs.map((tx) => Buffer.from(tx.serialize()).toString("base64")),
    vault: json.vault,
    goesIn: { coinRaw: "0", quoteRaw: "0", lamports: "0" },
    costs: { totalLamports: policies.toString(), backLamports: policies.toString(), parts: { vaultRent: "0", agentFees: "0", policies: policies.toString(), accounts: "0", smartAccount: "0" } },
    expiresAt: endOf(json),
    /* The stop she picked at the first approval stays the grid's. */
    stop: stopSaid(entry),
  };
}

type Relayed = Readonly<{ signatures: readonly string[]; failure: Readonly<{ code: string; reason: string }> | null }>;

/**
 * The person's transactions, signed, relayed in order — each one a built message, each awaited to land. The first the
 * chain refuses stops the rest (they were built on what it would have done); what landed before it is told.
 */
async function relayInOrder(connection: Connection, messages: readonly string[], signed: readonly string[], beforeSend: () => Promise<void> = async () => undefined): Promise<Relayed> {
  if (signed.length !== messages.length) return { signatures: [], failure: { code: "GRID_SIGNED", reason: "Not the transactions that were built." } };
  const transactions: VersionedTransaction[] = [];
  for (const [index, wire] of signed.entries()) {
    let tx: VersionedTransaction;
    try {
      tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    } catch {
      return { signatures: [], failure: { code: "GRID_SIGNED", reason: "A transaction could not be read." } };
    }
    if (sha(tx.message.serialize()) !== messages[index]) return { signatures: [], failure: { code: "GRID_SIGNED", reason: "Not the transactions that were built." } };
    transactions.push(tx);
  }
  /* From here the person's transactions may land, whatever this function hears back. */
  await beforeSend();
  const signatures: string[] = [];
  for (const [index, tx] of transactions.entries()) {
    const id = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 5 }).catch((error: unknown) => (error instanceof Error ? error : new Error("refused")));
    if (id instanceof Error) return { signatures, failure: { code: "GRID_RELAY", reason: `The chain refused transaction ${index + 1} of ${transactions.length}: ${id.message.split("\n")[0]}` } };
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const landed = await connection.confirmTransaction({ signature: id, blockhash, lastValidBlockHeight }, "confirmed").catch(() => null);
    if (landed?.value?.err) return { signatures, failure: { code: "GRID_RELAY", reason: `The chain refused transaction ${index + 1} of ${transactions.length}.` } };
    signatures.push(id);
  }
  return { signatures, failure: null };
}

/**
 * The signed approval, relayed; then the chain says where the grid stands. Both policies — it works. Part of it — it is
 * «partial»: the money is in the person's vault, the agent has no rules yet, and the window offers «Continue» (the rest,
 * `review` with `resume`) or «Return» (`stop`). Nothing — it is still to sign.
 */
export async function submitGrid(input: Readonly<{ owner: string; key: string; signed: readonly string[] }>, deps: Deps = {}) {
  const gate = gridAutoGate(deps.env ?? process.env);
  if (!gate.open) return fail("GRID_AUTO_CLOSED", "The grid does not run by itself here yet.");
  const store = deps.store ?? getGuardRuntime().store;
  const entry = await bookOf(store).get(input.key);
  if (!entry || entry.grid.owner !== input.owner || entry.grid.cluster !== gate.network || (entry.status !== "signing" && entry.status !== "partial")) return fail("GRID_UNKNOWN", "Nothing to sign here.");
  const connection = connectionFor(deps, gate.network);
  const now = deps.now?.() ?? Date.now();
  let sent: GridEntry = entry;
  const relayed = await relayInOrder(connection, entry.messages, input.signed, async () => {
    sent = { ...entry, sentAt: entry.sentAt ?? now, updatedAt: now };
    await bookOf(store).set(entry.key, sent);
  });
  if (relayed.failure?.code === "GRID_SIGNED") return fail(relayed.failure.code, relayed.failure.reason);
  const chain = await readGridOnChain(connection, gridFromJson(entry.grid)).catch(() => null);
  const state = chain ? entryStateOf(chain) : null;
  /* Sent, and the chain not read — or read with nothing of a relay that met no refusal: the next read settles it. */
  const checking = async () => {
    await bookOf(store).set(entry.key, { ...sent, status: "checking", checking: "approval", updatedAt: now });
    return fail("GRID_CHECKING", `${relayed.signatures.length} of ${input.signed.length} sent; the chain has not shown them yet. Checking what landed.`);
  };
  if (state === "working") {
    const working = await becomeWorking(store, connection, sent, now).catch(() => null);
    if (!working) return checking();
    return { ok: true as const, signatures: relayed.signatures };
  }
  if (state === "partial") {
    await bookOf(store).set(entry.key, { ...sent, status: "partial", checking: undefined, updatedAt: now });
    return fail("GRID_PARTIAL", `${relayed.signatures.length} of ${input.signed.length} landed: the money is in your smart account, the agent is not on it yet. Continue or return it.`);
  }
  if (state === null || !relayed.failure) return checking();
  return fail(relayed.failure.code, relayed.failure.reason);
}

/* ------------------------------------------------------------------ the agent's round */

/** The venue's read of an order, or null where no order stands at the NFT any more. */
const orderReader = (connection: Connection, grid: GridAuto, referralOwner: PublicKey | null) => {
  const venue = createDlmmProVenue({ connection, referralOwner: referralOwner?.toBase58() ?? null });
  return async (nftMint: PublicKey): Promise<OrderRead | null> => {
    try {
      return (await venue.orders.read({ pool: grid.terms.pool.address.toBase58(), nftMint: nftMint.toBase58() })) as OrderRead;
    } catch (error) {
      if (/No limit order/.test(error instanceof Error ? error.message : "")) return null;
      throw error;
    }
  };
};

/** Sends one action of the agent: its judged signature, the fresh order's, the chain's answer — refused, landed or unknown. */
export function agentSend(connection: Connection, signer: Readonly<{ publicKey: PublicKey; signMessage(message: Uint8Array): Promise<Uint8Array> }>) {
  return async (instructions: readonly TransactionInstruction[], fresh: readonly Keypair[]): Promise<string> => {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({ payerKey: signer.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }), ...instructions] }).compileToV0Message();
    const bytes = message.serialize();
    let signature: Uint8Array;
    try {
      signature = await signer.signMessage(bytes);
    } catch (error) {
      throw new GridSendRefused(error instanceof Error ? error.message : "the signer refused");
    }
    const tx = new VersionedTransaction(message);
    tx.addSignature(signer.publicKey, signature);
    if (fresh.length) tx.sign([...fresh]);
    /*
     * A simulation the chain ran and failed is a refusal: nothing was sent, and the round may build again. A transport
     * that failed — a socket, a timeout, a busy node — says nothing of the chain: the send may have landed, so the round
     * keeps it pending and reads the chain for it next time.
     */
    const id = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 }).catch((error: unknown) => {
      const logs = (error as { logs?: unknown } | null)?.logs;
      const text = error instanceof Error ? error.message : String(error);
      if (Array.isArray(logs) || /simulation failed|custom program error|Blockhash not found|insufficient funds/i.test(text)) throw new GridSendRefused(refusalOf(Array.isArray(logs) ? logs : [])?.reason ?? text.split("\n")[0]!);
      throw error instanceof Error ? error : new Error(text);
    });
    const landed = await connection.confirmTransaction({ signature: id, blockhash, lastValidBlockHeight }, "confirmed");
    if (landed.value.err) throw new GridSendRefused("the chain refused it");
    return id;
  };
}

/**
 * A round's claim on a grid: when it took the grid, the grid's key (the pass reads every grid's last round from
 * them at once, `lastRounds`), whether it is done, and whether it left the grid in the middle of her stop (`halting`).
 */
type GridClaim = Readonly<{ at: number; key?: string; done?: true; halting?: true }>;

export async function claimGridTick(store: GuardStore, key: string, now: number, tickMs: number = GRID_TICK_MS): Promise<boolean> {
  const claims = store.collection<GridClaim>(GRID_AUTO_BOOK);
  const window = Math.floor(now / tickMs);
  /* The window before's round, taken and not done, still holds the grid — until it is long past any round's life. */
  const before = await claims.get(`t:${key}:${window - 1}`);
  if (before && before.done !== true && now - before.at < GRID_ROUND_HOLD_MS) return false;
  if (!(await claims.insertIfAbsent(`t:${key}:${window}`, { at: now, key }))) return false;
  /* The window before is over and holds nothing now: a grid keeps one claim, not one a minute for ever. */
  if (before) await claims.delete(`t:${key}:${window - 1}`).catch(() => undefined);
  return true;
}

/**
 * The round of this window is over — the next window's round may take the grid at once. `halting` — it left the
 * grid in the middle of her stop: the next pass takes it first.
 */
export async function doneGridTick(store: GuardStore, key: string, claimedAt: number, tickMs: number = GRID_TICK_MS, halting = false): Promise<void> {
  await store.collection<GridClaim>(GRID_AUTO_BOOK).set(`t:${key}:${Math.floor(claimedAt / tickMs)}`, { at: claimedAt, key, done: true, ...(halting ? { halting: true as const } : {}) });
}

/** Every grid's last round on this network, read at once — when it was taken, and whether her stop is under way. */
async function lastRounds(store: GuardStore, network: string): Promise<ReadonlyMap<string, GridClaim>> {
  const out = new Map<string, GridClaim>();
  for (const claim of await store.collection<GridClaim>(GRID_AUTO_BOOK).valuesWithPrefix(`t:g:${network}:`)) {
    if (!claim || typeof claim.key !== "string" || typeof claim.at !== "number") continue;
    const had = out.get(claim.key);
    if (!had || claim.at > had.at) out.set(claim.key, claim);
  }
  return out;
}

/**
 * The order of a pass: first a grid in the middle of her stop, then one whose price is under her stop now, then
 * every other by its last round, the oldest first (a grid never taken — first of all). A pass that runs out of its minute
 * leaves the newest-served grids for the next, so no grid waits for ever, and her stop is never the one left.
 */
export function passOrder<T extends Readonly<{ key: string }>>(rows: readonly T[], last: ReadonlyMap<string, Readonly<{ at: number; halting?: true }>>, underStop: ReadonlySet<string>): T[] {
  const rank = (row: T) => (last.get(row.key)?.halting ? 0 : underStop.has(row.key) ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b) || (last.get(a.key)?.at ?? 0) - (last.get(b.key)?.at ?? 0));
}

/** The grids whose price is under her stop now — each pool read once, in parallel; a pool not read says nothing. */
async function underStopNow(client: DlmmProClient, rows: readonly GridEntry[]): Promise<ReadonlySet<string>> {
  const stopped = rows.filter((row) => row.stop);
  const pools = [...new Set(stopped.map((row) => row.grid.pool.address))];
  const ticks = new Map<string, number>();
  await Promise.all(
    pools.map(async (address) => {
      const pool = await client.state.fetchPool(new PublicKey(address)).catch(() => null);
      if (pool) ticks.set(address, pool.tickCurrentId);
    }),
  );
  return new Set(stopped.filter((row) => (ticks.get(row.grid.pool.address) ?? Number.POSITIVE_INFINITY) < row.stop!.belowTick).map((row) => row.key));
}

/** The agent's pass over the book (the cron of ladders): each working grid, one round; a grid's failure never stops the others. */
export async function gridAutoMinute(env: Env = process.env, deps: Readonly<{ store?: GuardStore; connection?: Connection; now?: () => number; key?: ReturnType<typeof agentKeyFor>; tickMs?: number; budgetMs?: number }> = {}) {
  /* The pass's clock starts first — the reads before the rounds count against its minute too. */
  const started = deps.now?.() ?? Date.now();
  const late = () => (deps.now?.() ?? Date.now()) - started > (deps.budgetMs ?? GRID_PASS_BUDGET_MS);
  const gate = gridAutoGate(env);
  if (!gate.open) return { ran: false, reason: "closed" } as const;
  const connection = deps.connection ?? mandateConnection(gate.network);
  if (!(await onNetwork(connection, gate.network))) return { ran: false, reason: "not the gate's network" } as const;
  const keyGate = (gate.network === "devnet" ? { open: true, network: "devnet", pool: PublicKey.default, agent: gate.agent } : { open: true, network: "mainnet", pool: null, agent: gate.agent }) as Parameters<typeof agentKeyFor>[1];
  const key = deps.key ?? agentKeyFor(env, keyGate);
  if (!key) return { ran: false, reason: "no agent key here" } as const;
  const store = deps.store ?? getGuardRuntime().store;
  const client = dlmmProClientOf(connection);
  const referralOwner = referralOwnerOf(gate.network, env);
  const journal = store.collection<object>("agentSignatures");
  const all = (await bookOf(store).valuesWithPrefix(`g:${gate.network}:`)).filter((row) => row?.v === 1 && typeof row.key === "string" && row.key.startsWith("g:"));
  const rows: GridEntry[] = [];
  const height = heightOf(connection);
  for (const found of all) {
    const nowMs = deps.now?.() ?? Date.now();
    let row = found;
    /*
     * A grid «checking» — its approval or stop sent, the chain not read after — is read now; the agent acts only once it
     * reads working. Past the pass's clock it is read the next minute.
     */
    if (row.status === "checking" && !late()) {
      const chain = await readGridOnChain(connection, gridFromJson(row.grid)).catch(() => null);
      if (chain) row = await settleEntry(store, connection, row, chain, nowMs, height).catch(() => found);
    }
    const standing = standingOf(row, nowMs);
    /* Past its end the grid is told so and left alone; a stop never sent lets it work on. */
    if (standing !== row.status && (standing === "expired" || row.status === "stopping")) await bookOf(store).set(row.key, { ...row, status: standing, updatedAt: nowMs }).catch(() => undefined);
    /* A grid her stop ended is left alone — no order of it stands, and nothing is placed again. */
    if (standing === "working" && !row.halted) rows.push(row);
  }
  let acted = 0;
  let skipped = 0;
  const lines: { key: string; did: PassLine["did"]; side: string | null; signature: string | null; why: string | null }[] = [];
  /* Her stop first, then the grid served longest ago (`passOrder`). */
  const last = await lastRounds(store, gate.network).catch(() => new Map<string, GridClaim>());
  const under = late() ? new Set<string>() : await underStopNow(client, rows).catch(() => new Set<string>());
  for (const row of passOrder(rows, last, under)) {
    const now = deps.now?.() ?? Date.now();
    /* The pass ends before the next minute's begins — a grid not taken now is among the next minute's first. */
    if (late()) {
      skipped += 1;
      continue;
    }
    if (!(await claimGridTick(store, row.key, now, deps.tickMs).catch(() => false))) {
      skipped += 1;
      continue;
    }
    /* Whether the round leaves her stop under way: the pass state it last read or wrote says so. */
    let halting = false;
    const passBook = gridBookOf(store);
    const book: GridBook = {
      read: async (key) => {
        const state = await passBook.read(key);
        halting = state?.halting === true;
        return state;
      },
      write: async (key, state) => {
        halting = state.halting === true;
        await passBook.write(key, state);
      },
    };
    try {
      const grid = gridFromJson(row.grid);
      if (!grid.terms.agent.equals(gate.agent)) continue;
      const working = async () => {
        const latest = await bookOf(store).get(row.key);
        return Boolean(latest) && standingOf(latest!, deps.now?.() ?? Date.now()) === "working";
      };
      const signer = gridAutoSigner(key, { grid, connection, journal: async (line) => journal.set(`grid:${line.cluster}:${line.messageSha256}:${line.outcome}`, line), working, readTick: async () => (await client.state.fetchPool(grid.terms.pool.address)).tickCurrentId });
      const round = await gridPass({ client, grid, now: () => Math.floor((deps.now?.() ?? Date.now()) / 1000), nftMint: () => Keypair.generate(), send: agentSend(connection, signer), book, read: orderReader(connection, grid, referralOwner), key: row.key, ...(row.stop ? { stop: { belowTick: row.stop.belowTick } } : {}) });
      lines.push(...round.map((line) => ({ key: row.key, did: line.did, side: line.side ?? null, signature: line.signature ?? null, why: line.why ?? null })));
      const events = round.filter((line) => line.did !== "nothing" && line.did !== "waiting").map((line): GridEvent => ({ at: now, did: line.did, side: line.side ?? null, signature: line.signature ?? null, why: line.why ?? null }));
      if (events.length) {
        const latest = await bookOf(store).get(row.key);
        /* Her stop's work done — marked, so the agent never places for this grid again. */
        const halted = round.some((line) => line.did === "halted");
        if (latest) await bookOf(store).set(row.key, { ...latest, events: [...latest.events, ...events].slice(-EVENTS_KEPT), ...(halted ? { halted: { at: now } } : {}), updatedAt: now });
        if (halted) halting = false;
        acted += 1;
      }
    } catch (error) {
      /* The next round reads this grid again; the answer says why this one stopped. */
      lines.push({ key: row.key, did: "unknown", side: null, signature: null, why: (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200) });
    } finally {
      await doneGridTick(store, row.key, now, deps.tickMs, halting).catch(() => undefined);
    }
  }
  return { ran: true, grids: rows.length, acted, skipped, lines } as const;
}

/* ------------------------------------------------------------------ status · stop */

export type GridView = Readonly<{
  key: string;
  pool: string;
  /** The pool's coin: the screen names the grid by it. */
  coin: string;
  /** Where the grid lives — what a withdrawal without Ryntra asks for (`docs/grid-auto/WITHDRAW.md`). */
  settings: string;
  vaultIndex: number;
  status: GridStatus;
  /** Whether the chain still carries a policy of the grid; null — not read. */
  policies: boolean | null;
  /** Whether anything of the grid is still on the chain to take back; null — not read. */
  left: boolean | null;
  /** The vault's orders on the chain. */
  orders: number;
  vault: Readonly<{ coinRaw: string; quoteRaw: string; lamports: string }>;
  expiresAt: number | null;
  shape: GridShape;
  amount: number;
  events: readonly GridEvent[];
  /** Her stop — percent under the band and its price; null — none. `halted` — it has ended the grid's round. */
  stop: Readonly<{ pct: number; price: number }> | null;
  halted: boolean;
}>;

/** The networks a request reads grids on: the switch's where it is open; with it closed, every one the book may hold. */
const clustersOf = (env: Env): readonly GridAutoNetwork[] => {
  const gate = gridAutoGate(env);
  return gate.open ? [gate.network] : ["mainnet", "devnet"];
};

export async function gridStatus(owner: string, deps: Deps = {}) {
  const env = deps.env ?? process.env;
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now?.() ?? Date.now();
  const views: GridView[] = [];
  for (const cluster of clustersOf(env)) {
    if (!(await gridsOf(store, cluster, owner)).length) continue;
    const connection = connectionFor(deps, cluster);
    for (const { entry, chain } of await entriesOnChain(connection, store, cluster, owner, now)) {
      if (entry.status === "signing") continue;
      views.push({
        key: entry.key,
        pool: entry.grid.pool.address,
        coin: entry.grid.pool.mintX,
        settings: entry.grid.settings,
        vaultIndex: entry.grid.vaultIndex,
        status: standingOf(entry, now),
        policies: chain ? chain.place || chain.tend : null,
        left: chain ? gridLeft(chain) : null,
        orders: chain ? chain.orders.length : 0,
        vault: { coinRaw: (chain?.x.amount ?? 0n).toString(), quoteRaw: (chain?.y.amount ?? 0n).toString(), lamports: (chain?.lamports ?? 0n).toString() },
        expiresAt: endOf(entry.grid),
        shape: entry.shape,
        amount: entry.amount,
        events: entry.events.slice(-12),
        stop: entry.stop ? { pct: entry.stop.pct, price: entry.stop.price } : null,
        halted: entry.halted !== undefined,
      });
    }
  }
  return { ok: true as const, grids: views };
}

type StopTicket = Readonly<{ v: 1; messages: readonly string[]; at: number; lastValidBlockHeight?: number }>;

/**
 * The person's stop as the chain stands now, unsigned — the way back, open whatever the switch says. `keep` — the
 * revoke alone: the agent stops, the vault keeps its orders and money for the person to take later. Otherwise
 * everything back: the person's missing token accounts made and every policy still standing removed, first; then each
 * order the vault holds on the chain — the book's, one the agent sent and never wrote, any — collected straight into
 * the person's accounts and closed with its rent to them; then the vault emptied, a withheld transfer fee harvested so
 * its account closes. Nothing left — nothing to sign, and the grid is stopped.
 *
 * While the person signs, the grid is «stopping» and the agent waits; a stop cancelled in the wallet, or never sent,
 * lets it work on (`relayGridStop` with `cancelled`, or `GRID_STOP_HOLD_MS`).
 */
export async function stopGrid(input: Readonly<{ owner: string; key: string; keep?: boolean }>, deps: Deps = {}) {
  const store = deps.store ?? getGuardRuntime().store;
  const entry = await bookOf(store).get(input.key);
  if (!entry || entry.grid.owner !== input.owner) return fail("GRID_UNKNOWN", "No such grid.");
  const connection = connectionFor(deps, entry.grid.cluster);
  const grid = gridFromJson(entry.grid);
  const chain = await readGridOnChain(connection, grid).catch(() => null);
  if (!chain) return fail("GRID_UNREAD", "The grid was not read. Try again.");
  if (entry.status === "signing" && !gridLanded(chain)) return fail("GRID_UNKNOWN", "Nothing of it landed.");
  const at = deps.now?.() ?? Date.now();
  /* Only the grid's own policies, read from their bytes: one of a care's at the same address is never removed. */
  const policies = [...(chain.place ? [grid.placePolicy] : []), ...(chain.tend ? [grid.tendPolicy] : [])];
  const groups: (readonly TransactionInstruction[])[] = [];
  if (input.keep) {
    if (policies.length) groups.push(planGridRevoke(grid, policies));
  } else {
    const client = dlmmProClientOf(connection);
    const human = grid.terms.human;
    const p = grid.terms.pool;
    const read = orderReader(connection, grid, referralOwnerOf(entry.grid.cluster, deps.env ?? process.env));
    const orders = [];
    for (const order of chain.orders) {
      const view = await read(order.nftMint).catch(() => null);
      const calls: TransactionInstruction[] = [];
      if (order.liveTicks.length) {
        const built = await client.limitOrder.cancelLimitOrder({ pool: p.address, nftMint: order.nftMint, owner: grid.vault, signer: grid.vault, tokenXMint: p.mintX, tokenYMint: p.mintY, tokenXProgram: p.programX, tokenYProgram: p.programY, userTokenX: ownAccount(human, p.mintX, p.programX), userTokenY: ownAccount(human, p.mintY, p.programY), tickIds: [...order.liveTicks], referralToken: view ? referralFor(grid, view) : null });
        calls.push(...programOnly(built.tx.instructions));
      }
      calls.push(...programOnly((await client.limitOrder.closeLimitOrder({ pool: p.address, nftMint: order.nftMint, owner: grid.vault, rentReceiver: human })).tx.instructions));
      orders.push({ calls });
    }
    const ensureOwn = [...(chain.own.x ? [] : [{ mint: p.mintX, program: p.programX }]), ...(chain.own.y ? [] : [{ mint: p.mintY, program: p.programY }])];
    const harvest = [...(chain.feeCoins.x && chain.x.exists ? [{ mint: p.mintX, program: p.programX }] : []), ...(chain.feeCoins.y && chain.y.exists ? [{ mint: p.mintY, program: p.programY }] : [])];
    groups.push(...planGridStop(grid, orders, { x: chain.x, y: chain.y, lamports: chain.lamports }, entry.decimals, { policies, ensureOwn, harvest }));
  }
  if (!groups.length) {
    if (entry.status !== "stopped" && !policies.length) await bookOf(store).set(entry.key, { ...entry, status: "stopped", updatedAt: at });
    return { ok: true as const, transactions: [] };
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const txs = groups.map((instructions) => unsignedTransaction(grid.terms.human, instructions, blockhash, []));
  await store.collection<StopTicket>(GRID_AUTO_BOOK).set(stopKey(entry.key), { v: 1, messages: txs.map((tx) => sha(tx.message.serialize())), at, lastValidBlockHeight });
  /* The agent waits while the person signs. */
  const standing = standingOf(entry, at);
  await bookOf(store).set(entry.key, { ...entry, status: "stopping", stoppingAt: at, stoppedFrom: standing === "stopping" ? (entry.stoppedFrom ?? "working") : standing, updatedAt: at });
  return { ok: true as const, transactions: txs.map((tx) => Buffer.from(tx.serialize()).toString("base64")) };
}

/**
 * The person's signed stop, relayed only when each transaction is one that was built; then the chain says where the
 * grid stands — no policy: stopped, and with nothing left its round is cleared; a policy still there (the stop did not
 * land): back to what it was. `cancelled` — the wallet said no: the grid goes back to what it was, nothing is sent.
 */
export async function relayGridStop(input: Readonly<{ owner: string; key: string; signed: readonly string[]; cancelled?: boolean }>, deps: Deps = {}) {
  const store = deps.store ?? getGuardRuntime().store;
  const entry = await bookOf(store).get(input.key);
  if (!entry || entry.grid.owner !== input.owner) return fail("GRID_UNKNOWN", "Nothing to send here.");
  const now = deps.now?.() ?? Date.now();
  const back = (to: GridStatus) => bookOf(store).set(entry.key, { ...entry, status: to, stoppingAt: undefined, stoppedFrom: undefined, updatedAt: now });
  if (input.cancelled) {
    if (entry.status === "stopping") await back(entry.stoppedFrom ?? "working");
    return { ok: true as const, signatures: [], revoked: false, left: true };
  }
  const ticket = await store.collection<StopTicket>(GRID_AUTO_BOOK).get(stopKey(entry.key));
  if (!ticket?.messages?.length) return fail("GRID_UNKNOWN", "Nothing to send here.");
  const connection = connectionFor(deps, entry.grid.cluster);
  const relayed = await relayInOrder(connection, ticket.messages, input.signed);
  if (relayed.failure?.code === "GRID_SIGNED") {
    if (entry.status === "stopping") await back(entry.stoppedFrom ?? "working");
    return fail(relayed.failure.code, relayed.failure.reason);
  }
  const chain = await readGridOnChain(connection, gridFromJson(entry.grid)).catch(() => null);
  if (!chain) {
    /* The stop went out and the chain was not read after it: not working again — the agent waits, the next read settles it. */
    await bookOf(store).set(entry.key, { ...entry, status: "checking", checking: "stop", stoppingAt: undefined, stoppedFrom: entry.status === "stopping" ? (entry.stoppedFrom ?? "working") : entry.status, lastValidBlockHeight: ticket.lastValidBlockHeight, updatedAt: now });
    return fail("GRID_CHECKING", `${relayed.signatures.length} of ${input.signed.length} sent; the chain has not shown them yet. Checking what landed.`);
  }
  const revoked = !(chain.place || chain.tend);
  const left = gridLeft(chain);
  if (revoked) {
    await back("stopped");
    if (!left) await gridBookOf(store).write(entry.key, freshState());
  } else if (entry.status === "stopping") await back(entry.stoppedFrom ?? "working");
  if (relayed.failure) return fail(relayed.failure.code, relayed.failure.reason);
  return { ok: true as const, signatures: relayed.signatures, revoked, left };
}

/** What each action of the grid's door asks (`/api/bots/grid-auto`, `../care/door.server.ts`), for the proven wallet. */
export function gridAutoActions(deps: Deps = {}) {
  const signedOf = (body: Readonly<Record<string, unknown>>) => (Array.isArray(body.signed) ? body.signed.map(String) : []);
  const keyIn = (body: Readonly<Record<string, unknown>>) => String(body.key ?? "");
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : Number.NaN);
  return {
    review: (owner: string, body: Readonly<Record<string, unknown>>) =>
      /* No end date from the door: a tab of an older build that still sends «days» starts a grid without one. */
      reviewGrid({ owner, pool: String(body.pool ?? ""), lower: number(body.lower), upper: number(body.upper), levels: number(body.levels), amount: number(body.amount), ...(typeof body.resume === "string" ? { resume: body.resume } : {}), ...(body.stopPct === undefined || body.stopPct === null ? {} : { stopPct: number(body.stopPct) }) }, deps),
    submit: (owner: string, body: Readonly<Record<string, unknown>>) => submitGrid({ owner, key: keyIn(body), signed: signedOf(body) }, deps),
    stop: (owner: string, body: Readonly<Record<string, unknown>>) => stopGrid({ owner, key: keyIn(body), keep: body.keep === true }, deps),
    relay: (owner: string, body: Readonly<Record<string, unknown>>) => relayGridStop({ owner, key: keyIn(body), signed: signedOf(body), cancelled: body.cancelled === true }, deps),
    status: (owner: string) => gridStatus(owner, deps),
  };
}
