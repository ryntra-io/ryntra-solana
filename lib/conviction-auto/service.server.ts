/**
 * «Say it. Your agent does the rest.» for the Conviction Pool: the person says «launch me a token Kite and hold my
 * coins above 2x until summer», signs once, and walks away; when $KITE leaves its curve for its pool, the agent makes
 * the coin's DLMM Pro pool where it is not there yet, puts the ladder in from the person's coins and locks it — inside
 * the one policy the person signed (`./terms.ts`) — and the coin's page reads it as any ladder of the engine's.
 *
 * The door asks for five things, and each the person's wallet signs and this server only relays:
 * - `review` — the approval's transactions: the smart account (when there is none), the ladder's vault with the coins
 *   and the SOL for the rent, the policy — one approval — and what it costs in SOL; with `resume`, the rest of an
 *   approval that landed only in part;
 * - `submit` — the signed transactions, each checked to be the built one, relayed in order; what landed is read back
 *   from the chain: the policy and the coins — the agent watches; part of it — «partial»;
 * - `status` — the ladders of a wallet as the chain holds them: watching, standing, partial, checking, stopped;
 * - `stop` — everything back, built from the chain: the policy removed, the ladder's NFT (and its lock) to the person's
 *   own wallet, the coins and the spare SOL back. While the person signs it the agent waits;
 * - `relay` — the signed stop, or a stop cancelled in the wallet.
 *
 * The agent's round (`convictionAutoMinute`, the cron of ladders) reads each ladder it watches: the curve still on —
 * nothing; the pool not there — the pool; then the opening, the deposit and the lock; the ladder standing — registered
 * with the engine (`rememberConviction`) so the coin's line reads it. Before each send it writes what it sends; the next
 * round asks the chain about it first and never builds again over a send that may still land.
 *
 * Every action is the proven wallet's own: the door (`../care/door.server.ts`) hands these functions only the address
 * the wallet proved. Ryntra's fee is the pool's own; the ladder adds none.
 */

import { createHash } from "node:crypto";
import { CpAmm } from "@meteora-ag/cp-amm-sdk";
import { getBase58Decoder } from "@solana/kit";
import { DAMM_V2_MIGRATION_FEE_ADDRESS, DynamicBondingCurveClient, deriveDammV2PoolAddress } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type Connection, type TransactionInstruction } from "@solana/web3.js";

import { convictionPlan, convictionSchedule, isConvictionLockMonths, isConvictionX, type ConvictionLockMonths, type ConvictionPlan, type ConvictionX } from "../core/launch/conviction.ts";
import { priceOfSqrtX64 } from "../core/venues/meteora-dlmm-pro/ticks.ts";
import { DEFAULT_STATIC_CONFIG, staticConfigRowOf, staticConfigTermsOf } from "../core/venues/meteora-dlmm-pro/static-configs.server.ts";
import { DLMM_PRO_PROGRAM } from "../core/venues/meteora-dlmm-pro/sdk.server.ts";
import { createDlmmProVenue, type DlmmProVenue } from "../core/venues/meteora-dlmm-pro/venue.server.ts";
import { jupiterUsd } from "../earn-pools/market-price.ts";
import { getGuardRuntime } from "../guard/runtime.ts";
import type { GuardStore } from "../guard/store.ts";
import { launchConnection, launchNetwork, launchPair, type LaunchNetwork } from "../launch/config.server.ts";
import { rememberConviction } from "../launch/conviction.server.ts";
import { readLaunchRecord, type LaunchRecord } from "../launch/flow.server.ts";
import { openCosigners, sealCosigners, ticketKeyConfigured } from "../liquidity/studio/ticket.ts";
import type { KeySigner } from "../launch/signer/signer.server.ts";
import { agentKeyFor } from "../mandate/agent-service.server.ts";
import { MAX_TRANSACTION_BYTES, unsignedTransaction, type SmartAccount } from "../mandate/human.ts";
import { readProgramConfig, readSettings, refusalOf, ssaAddress } from "../mandate/ssa.ts";
import { depositInner, ladderExecute, ladderInner, poolInner } from "./build.server.ts";
import { ladderLanded, ladderLeft, ladderStanding, readLadderOnChain, type LadderOnChain } from "./chain.server.ts";
import { TOKEN_2022_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS, convictionEntryCost } from "./costs.ts";
import { ownAccount, planConvictionEnable, planConvictionResume, planConvictionStop, type ConvictionAuto } from "./enable.ts";
import { convictionAutoGate, type ConvictionAutoNetwork } from "./gate.ts";
import { bandRefusal } from "./judge.ts";
import { convictionAutoSigner, type LadderSigner } from "./signer.server.ts";
import { CONVICTION_VAULT_BASE, CONVICTION_VAULT_LAST, TOKEN_2022_PROGRAM, floorTickOf, ladderLockBound, ladderRangesFor, rawPriceOfSqrtX64, type ConvictionAutoTerms } from "./terms.ts";

type Env = Readonly<Record<string, string | undefined>>;

export const CONVICTION_AUTO_BOOK = "convictionAuto" as const;
/** The width of one agent round's claim: two instances never act on the same ladder in one window. */
export const LADDER_TICK_MS = 4 * 60_000;
/** How long one round's read of the main pool's price stands for the next round's: two ticks and a minute of slack. */
export const MAIN_SEEN_MS = 2 * LADDER_TICK_MS + 60_000;

/**
 * The main pool's price a ladder goes in on: the higher of this round's read and the last round's, where that one is
 * fresh — so a pool sold down for one round and bought back moves no ladder lower; only a price that stays down for two
 * rounds does. With no fresh read before it, null: the price is read once more before anything goes in.
 */
export function steadyMainPrice(now: bigint, seen: LadderEntry["mainSeen"], at: number): bigint | null {
  if (!seen || at - seen.at > MAIN_SEEN_MS || at < seen.at) return null;
  const before = BigInt(seen.sqrt);
  return before > now ? before : now;
}
/** How long the agent waits on a stop the person is signing. */
export const LADDER_STOP_HOLD_MS = 10 * 60_000;
/** How long transactions built for the person may still land when their blockhash's last block is not known. */
export const LADDER_BLOCKHASH_HOLD_MS = 3 * 60_000;
const EVENTS_KEPT = 40;
/** How long one send of the agent waits for the chain's word before it leaves it to the next round. */
const SEND_WAIT_MS = 20_000;
/** How long one pass over the ladders may take of the cron's minute. */
const MINUTE_BUDGET_MS = 35_000;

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

export type LadderJson = Readonly<{
  cluster: ConvictionAutoNetwork;
  owner: string;
  agent: string;
  coin: string;
  settings: string;
  vaultIndex: number;
  vault: string;
  policy: string;
  seed: string;
  /** The ladder's one position NFT: its mint here, its key sealed in the row (`nftSealed`). */
  nftMint: string;
  pool: Readonly<{ address: string; mintX: string; mintY: string; programX: string; programY: string; kind: "static" | "launch"; config: string | null; tickSpacing: number }>;
  x: ConvictionX;
  lockMonths: ConvictionLockMonths;
  floorTick: number;
  lockBound: Readonly<{ cliffLatest: string; periodMost: string; periodsMost: number }>;
  expiresAt: string | null;
}>;

/**
 * `signing` — built, nothing of it on the chain; `partial` — the approval landed in part; `checking` — the person's
 * transactions went out and the chain was not read after them; `watching` — the agent waits for the pool and puts the
 * ladder in; `standing` — the ladder stands, locked; `stopping` — a stop is being signed, the agent waits; `stopped` —
 * no policy stands, whatever is left is the person's to take back.
 */
export type LadderStatus = "signing" | "partial" | "checking" | "watching" | "standing" | "stopping" | "stopped";

export type LadderEvent = Readonly<{ at: number; did: RoundLine["did"]; signature: string | null; why: string | null }>;

/** What the agent sent last and has not seen answered: the next round asks the chain about it before anything else. */
export type LadderPending = Readonly<{ did: RoundLine["did"]; signature: string; lastValidBlockHeight: number; at: number }>;

export type LadderEntry = Readonly<{
  v: 1;
  key: string;
  ladder: LadderJson;
  status: LadderStatus;
  symbol: string;
  role: "creator" | "holder";
  /** The coins the approval puts in the vault, the coin's smallest units, and the coin's and the pair's decimals. */
  coinsRaw: string;
  decimals: Readonly<{ coin: number; pair: number }>;
  /** The coin's main pool after the curve, and the price the chain's floor stands on (Q64.64): the graduation's from the curve's config, or the main pool's at the approval where higher. */
  mainPool: string;
  graduationSqrtPrice: string;
  stoppingAt?: number;
  stoppedFrom?: LadderStatus;
  checking?: "approval" | "stop";
  sentAt?: number;
  lastValidBlockHeight?: number;
  messages: readonly string[];
  /** The ladder's NFT key, sealed with the server's key (`../liquidity/studio/ticket.ts`): the agent opens the position with it, nobody else can. */
  nftSealed: string;
  pending?: LadderPending;
  /** The ladder once it stands: its NFT, its position. */
  standing?: Readonly<{ nftMint: string; position: string; signature: string | null }>;
  /** The main pool's price as the last round read it (Q64.64) and when: the next round's price is the higher of it and its own. */
  mainSeen?: Readonly<{ sqrt: string; at: number }>;
  events: readonly LadderEvent[];
  createdAt: number;
  updatedAt: number;
}>;

const bookOf = (store: GuardStore) => store.collection<LadderEntry>(CONVICTION_AUTO_BOOK);
const keyOf = (cluster: string, owner: string, vaultIndex: number) => `l:${cluster}:${owner}:${vaultIndex}`;
const stopKey = (key: string) => `s:${key}`;

export function ladderToJson(ladder: ConvictionAuto): LadderJson {
  const t = ladder.terms;
  return {
    cluster: ladder.cluster,
    owner: t.human.toBase58(),
    agent: t.agent.toBase58(),
    coin: t.coin.toBase58(),
    settings: ladder.settings.toBase58(),
    vaultIndex: ladder.vaultIndex,
    vault: ladder.vault.toBase58(),
    policy: ladder.policy.toBase58(),
    seed: ladder.seed.toString(),
    nftMint: t.nftMint.toBase58(),
    pool: { address: t.pool.address.toBase58(), mintX: t.pool.mintX.toBase58(), mintY: t.pool.mintY.toBase58(), programX: t.pool.programX.toBase58(), programY: t.pool.programY.toBase58(), kind: t.pool.kind, config: t.pool.config?.toBase58() ?? null, tickSpacing: t.pool.tickSpacing },
    x: t.x,
    lockMonths: t.lockMonths,
    floorTick: t.floorTick,
    lockBound: { cliffLatest: t.lockBound.cliffLatest.toString(), periodMost: t.lockBound.periodMost.toString(), periodsMost: t.lockBound.periodsMost },
    expiresAt: t.expiresAt === null ? null : t.expiresAt.toString(),
  };
}

export function ladderFromJson(json: LadderJson): ConvictionAuto {
  const pk = (value: string) => new PublicKey(value);
  return {
    cluster: json.cluster,
    terms: {
      human: pk(json.owner),
      agent: pk(json.agent),
      coin: pk(json.coin),
      nftMint: pk(json.nftMint),
      pool: { address: pk(json.pool.address), mintX: pk(json.pool.mintX), mintY: pk(json.pool.mintY), programX: pk(json.pool.programX), programY: pk(json.pool.programY), kind: json.pool.kind, config: json.pool.config ? pk(json.pool.config) : null, tickSpacing: json.pool.tickSpacing },
      x: json.x,
      lockMonths: json.lockMonths,
      floorTick: json.floorTick,
      lockBound: { cliffLatest: BigInt(json.lockBound.cliffLatest), periodMost: BigInt(json.lockBound.periodMost), periodsMost: json.lockBound.periodsMost },
      expiresAt: json.expiresAt === null ? null : BigInt(json.expiresAt),
    },
    settings: pk(json.settings),
    vaultIndex: json.vaultIndex,
    vault: pk(json.vault),
    policy: pk(json.policy),
    seed: BigInt(json.seed),
  };
}

export async function laddersOf(store: GuardStore, cluster: string, owner: string): Promise<readonly LadderEntry[]> {
  return (await bookOf(store).valuesWithPrefix(`l:${cluster}:${owner}:`)).filter((row) => row && row.v === 1 && typeof row.key === "string" && row.key.startsWith("l:"));
}

/** Where a ladder stands now, the clock read: a stop being signed past its hold goes back to what the ladder was. */
export function standingOf(entry: Pick<LadderEntry, "status" | "stoppingAt" | "stoppedFrom">, nowMs: number): LadderStatus {
  if (entry.status === "stopping" && nowMs - (entry.stoppingAt ?? 0) > LADDER_STOP_HOLD_MS) return entry.stoppedFrom ?? "watching";
  return entry.status;
}

/** Whether the transactions built for an entry can no longer land. Unread, they still may. */
export function blockhashGone(entry: Pick<LadderEntry, "lastValidBlockHeight" | "updatedAt">, height: number | null, nowMs: number): boolean {
  if (entry.lastValidBlockHeight !== undefined) return height !== null && height > entry.lastValidBlockHeight;
  return nowMs - entry.updatedAt > LADDER_BLOCKHASH_HOLD_MS;
}

/** The book's state an approval's landing leaves: the policy and the coins — watching; part of it — partial; nothing — still signing. */
export function entryStateOf(chain: Pick<LadderOnChain, "policy" | "coin" | "lamports" | "pair" | "positions">): "watching" | "partial" | "signing" {
  if (chain.policy && (chain.coin.amount > 0n || chain.positions.length > 0)) return "watching";
  return ladderLanded(chain as LadderOnChain) ? "partial" : "signing";
}

/* ------------------------------------------------------------------ the deps */

export type Deps = Readonly<{
  env?: Env;
  store?: GuardStore;
  connection?: Connection;
  network?: LaunchNetwork;
  now?: () => number;
  /** The market's dollar price of mints; absent — Jupiter on mainnet, the main pool on devnet. */
  market?: (mints: readonly string[]) => Promise<Readonly<Record<string, number>>>;
  /** How long a send of the agent waits for the chain's word. */
  sendWaitMs?: number;
}>;

const networkOf = (deps: Deps, env: Env): LaunchNetwork | null => deps.network ?? launchNetwork(env as NodeJS.ProcessEnv);
const connectionOf = (deps: Deps, network: LaunchNetwork): Connection => deps.connection ?? launchConnection(network);
const venueOf = (connection: Connection): DlmmProVenue => createDlmmProVenue({ connection, referralOwner: null });

/* ------------------------------------------------------------------ the coin */

type CoinFacts = Readonly<{ record: LaunchRecord; pairDecimals: number; decimals: number; programX: PublicKey; programY: PublicKey; mainPool: PublicKey; graduationSqrtPrice: bigint }>;

async function coinFacts(connection: Connection, store: GuardStore, network: LaunchNetwork, env: Env, mint: string): Promise<CoinFacts | ReturnType<typeof fail>> {
  const record = await readLaunchRecord({ store, connection }, network.cluster, mint);
  if (!record || record.state !== "LAUNCHED") return fail("LAUNCH_NOT_FOUND", "No Ryntra launch of this coin here.");
  let pair;
  try {
    pair = launchPair(network, record.preset, record.pairMint, env as NodeJS.ProcessEnv);
  } catch {
    return fail("LADDER_PAIR", "This coin's pair is not offered for a ladder.");
  }
  if (!pair.dollar || pair.mint !== record.pairMint) return fail("LADDER_PAIR", "A ladder is offered for coins paired with USDC.");
  const config = await new DynamicBondingCurveClient(connection, "confirmed").state.getPoolConfig(new PublicKey(record.config));
  if (!config) return fail("LADDER_UNREAD", "The coin's curve was not read. Try again.");
  const dammConfig = DAMM_V2_MIGRATION_FEE_ADDRESS[config.migrationFeeOption];
  if (!dammConfig) return fail("LADDER_NO_POOL", "This coin's curve does not move to a pool.");
  const sqrt = BigInt(config.migrationSqrtPrice.toString());
  if (sqrt <= 0n) return fail("LADDER_UNREAD", "The coin's curve names no graduation price.");
  const [mintInfo, pairInfo] = await connection.getMultipleAccountsInfo([new PublicKey(mint), new PublicKey(record.pairMint)], "confirmed");
  if (!mintInfo || !pairInfo || mintInfo.data.length < 45 || pairInfo.data.length < 45) return fail("LADDER_UNREAD", "The coin's mint was not read. Try again.");
  return { record, pairDecimals: pairInfo.data[44]!, decimals: mintInfo.data[44]!, programX: mintInfo.owner, programY: pairInfo.owner, mainPool: deriveDammV2PoolAddress(dammConfig, new PublicKey(mint), new PublicKey(record.pairMint)), graduationSqrtPrice: sqrt };
}

/** The pool the ladder stands in, known before it is made: the static pool where the config is on this cluster, else the pair's launch pool. */
async function poolTermsOf(connection: Connection, venue: DlmmProVenue, mint: string, pairMint: string): Promise<Pick<ConvictionAutoTerms["pool"], "kind" | "config" | "tickSpacing"> & Readonly<{ address: PublicKey; stands: boolean }>> {
  const staticAddress = new PublicKey(venue.pools.configPoolAddress(DEFAULT_STATIC_CONFIG, mint, pairMint));
  const [config, staticPool] = await connection.getMultipleAccountsInfo([new PublicKey(DEFAULT_STATIC_CONFIG), staticAddress], "confirmed");
  if (config && config.owner.toBase58() === DLMM_PRO_PROGRAM) {
    const spacing = staticConfigTermsOf(staticConfigRowOf(config.data).row).tickSpacing;
    return { kind: "static", config: new PublicKey(DEFAULT_STATIC_CONFIG), tickSpacing: spacing, address: staticAddress, stands: Boolean(staticPool) };
  }
  const launchAddress = new PublicKey(venue.pools.launchPoolAddress(mint, pairMint));
  const launch = await connection.getAccountInfo(launchAddress, "confirmed");
  return { kind: "launch", config: null, tickSpacing: 100, address: launchAddress, stands: Boolean(launch) };
}

/* ------------------------------------------------------------------ review · submit */

export type LadderReviewInput = Readonly<{ owner: string; coin: string; x: number; lockMonths: number; amount?: string; resume?: string }>;

export type LadderReview = Readonly<{
  ok: true;
  key: string;
  /** The network the wallet signs on. */
  cluster: ConvictionAutoNetwork;
  transactions: readonly string[];
  vault: string;
  /** What leaves the wallet: the coins into the vault and the SOL. */
  goesIn: Readonly<{ coinRaw: string; lamports: string }>;
  costs: Readonly<{ totalLamports: string; backLamports: string }>;
  /** The line the screen says once it is signed. */
  line: string;
}>;

const RAW = /^[1-9][0-9]{0,19}$/;

/** The vault a new ladder takes: past every one the book holds anything of, or that may still be landed in. */
export function vaultIndexOf(rows: readonly Readonly<{ entry: Pick<LadderEntry, "status" | "lastValidBlockHeight" | "updatedAt"> & Readonly<{ ladder: Pick<LadderJson, "vaultIndex"> }>; landed: boolean | null }>[], height: number | null, nowMs: number): number {
  const free = (row: (typeof rows)[number]) => row.entry.status === "signing" && row.landed === false && blockhashGone(row.entry, height, nowMs);
  const taken = rows.filter((row) => !free(row)).map((row) => row.entry.ladder.vaultIndex);
  return taken.length ? Math.max(CONVICTION_VAULT_BASE - 1, ...taken) + 1 : CONVICTION_VAULT_BASE;
}

/** The screen's one line: what the agent will do, or what it did. */
export function ladderLine(status: LadderStatus, symbol: string): string {
  const coin = `$${symbol}`;
  if (status === "standing") return `Your agent put the ladder in for ${coin}`;
  if (status === "stopped") return `Your agent no longer holds ${coin}`;
  if (status === "partial") return `Finish the approval so your agent can hold ${coin}`;
  return `Your agent puts the ladder in when ${coin} reaches its pool`;
}

export async function reviewLadder(input: LadderReviewInput, deps: Deps = {}): Promise<LadderReview | ReturnType<typeof fail>> {
  const env = deps.env ?? process.env;
  const gate = convictionAutoGate(env);
  if (!gate.open) return fail("LADDER_CLOSED", "The agent does not put ladders in here yet.");
  const network = networkOf(deps, env);
  if (!network || network.cluster !== gate.network) return fail("LADDER_CLOSED", "The agent does not put ladders in here yet.");
  const owner = addressOf(input.owner);
  const coin = addressOf(input.coin);
  if (!owner || !coin) return fail("BAD_REQUEST", "The wallet and the coin are addresses.");
  if (!isConvictionX(input.x)) return fail("BAD_REQUEST", "X is 1.25, 2 or 5.");
  if (!isConvictionLockMonths(input.lockMonths)) return fail("BAD_REQUEST", "The lock is 3, 6 or 12 months.");
  if (input.amount !== undefined && (typeof input.amount !== "string" || !RAW.test(input.amount))) return fail("BAD_REQUEST", "The amount is a whole number of the coin's smallest units, above zero.");
  const connection = connectionOf(deps, network);
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now?.() ?? Date.now();
  const nowSeconds = BigInt(Math.floor(now / 1000));
  if (input.resume) return resumeLadder(input.resume, owner, connection, store, now);
  if (!ticketKeyConfigured(env)) return fail("LADDER_PAUSED", "Building is paused here; nothing was built.");
  /* One ladder a coin: a second ask for a coin the agent already holds for this wallet is not a second vault. */
  const held = (await laddersOf(store, gate.network, owner.toBase58())).find((row) => row.ladder.coin === coin.toBase58() && (row.status === "watching" || row.status === "standing" || row.status === "partial" || row.status === "checking" || row.status === "stopping"));
  if (held) return fail("LADDER_TAKEN", "Your agent already holds this coin for you.");
  const facts = await coinFacts(connection, store, network, env, coin.toBase58());
  if ("ok" in facts) return facts;
  const venue = venueOf(connection);
  const pool = await poolTermsOf(connection, venue, coin.toBase58(), facts.record.pairMint);
  const role: LadderEntry["role"] = owner.toBase58() === facts.record.creator ? "creator" : "holder";
  /* The coins: what the wallet holds of the coin, and what of it the ladder takes — for the creator by default the first purchase. */
  const ownCoin = await connection.getAccountInfo(ownAccount(owner, coin, facts.programX), "confirmed");
  const holds = ownCoin && ownCoin.data.length >= 72 ? Buffer.from(ownCoin.data).readBigUInt64LE(64) : 0n;
  let coins: bigint;
  if (input.amount !== undefined) coins = BigInt(input.amount);
  else if (role === "creator") coins = holds < BigInt(facts.record.firstBuyOutRaw) ? holds : BigInt(facts.record.firstBuyOutRaw);
  else return fail("BAD_REQUEST", "Name how many coins your agent holds above the price.");
  if (coins <= 0n) return fail("LADDER_NO_COINS", "The wallet holds none of the coin.");
  if (coins > holds) return fail("LADDER_NO_COINS", `The wallet holds ${holds.toString()} of the coin's smallest units; the ladder asks for ${coins.toString()}.`);
  /*
   * The floor the chain holds: ×X of the graduation — or, for a holder who signs once the coin is already on its pool, ×X
   * of the main pool's price at that moment, where higher. The ladder never goes in below it.
   */
  const mainAtReview = await mainPriceOf(connection, facts.mainPool)().catch(() => null);
  const floorSqrt = mainAtReview !== null && mainAtReview > facts.graduationSqrtPrice ? mainAtReview : facts.graduationSqrtPrice;
  const floorTick = floorTickOf(rawPriceOfSqrtX64(floorSqrt), input.x, pool.tickSpacing);
  const height = await connection.getBlockHeight("confirmed").catch(() => null);
  const rows = [];
  for (const entry of await laddersOf(store, gate.network, owner.toBase58())) {
    const chain = await readLadderOnChain(connection, venue, ladderFromJson(entry.ladder)).catch(() => null);
    rows.push({ entry, landed: chain ? ladderLanded(chain) : null });
  }
  const vaultIndex = vaultIndexOf(rows, height, now);
  if (vaultIndex > CONVICTION_VAULT_LAST) return fail("LADDER_FULL", "This wallet holds as many ladders as it can.");
  const account = await smartAccountOf(connection, store, gate.network, owner, rows.map((row) => row.entry));
  if (!account) return fail("LADDER_UNREAD", "The smart account program was not read. Try again.");
  const nft = Keypair.generate();
  const nftSealed = sealCosigners([{ index: 0, key: nft }], env);
  if (!nftSealed) return fail("LADDER_PAUSED", "Building is paused here; nothing was built.");
  const terms: ConvictionAutoTerms = {
    human: owner,
    agent: gate.agent,
    coin,
    nftMint: nft.publicKey,
    pool: { address: pool.address, mintX: coin, mintY: new PublicKey(facts.record.pairMint), programX: facts.programX, programY: facts.programY, kind: pool.kind, config: pool.config, tickSpacing: pool.tickSpacing },
    x: input.x,
    lockMonths: input.lockMonths,
    floorTick,
    expiresAt: null,
    lockBound: ladderLockBound(input.lockMonths, nowSeconds),
  };
  let plan;
  try {
    plan = planConvictionEnable({ cluster: gate.network, terms, account: account.account, coins, decimals: facts.decimals, nowSeconds, vaultIndex, poolStands: pool.stands });
  } catch (error) {
    return fail("LADDER_TERMS", error instanceof Error ? error.message : "The ladder is not written.");
  }
  const key = keyOf(gate.network, owner.toBase58(), vaultIndex);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const txs = plan.transactions.map((instructions) => unsignedTransaction(owner, instructions, blockhash, []));
  const ladder = ladderToJson(plan.ladder);
  const accountRent = (program: PublicKey) => (program.equals(TOKEN_2022_PROGRAM) ? TOKEN_2022_ACCOUNT_RENT_LAMPORTS : TOKEN_ACCOUNT_RENT_LAMPORTS);
  const costs = convictionEntryCost({ poolStands: pool.stands, vaultAccounts: [accountRent(facts.programX), accountRent(facts.programY)], smartAccountFee: account.fee });
  await bookOf(store).set(key, {
    v: 1,
    key,
    ladder,
    status: "signing",
    symbol: facts.record.symbol,
    role,
    coinsRaw: coins.toString(),
    decimals: { coin: facts.decimals, pair: facts.pairDecimals },
    mainPool: facts.mainPool.toBase58(),
    graduationSqrtPrice: floorSqrt.toString(),
    messages: txs.map((tx) => sha(tx.message.serialize())),
    nftSealed,
    lastValidBlockHeight,
    events: [],
    createdAt: now,
    updatedAt: now,
  });
  return {
    ok: true,
    key,
    cluster: gate.network,
    transactions: txs.map((tx) => Buffer.from(tx.serialize()).toString("base64")),
    vault: ladder.vault,
    goesIn: { coinRaw: coins.toString(), lamports: (costs.parts.poolRent + costs.parts.ladderRent + costs.parts.agentFees).toString() },
    costs: { totalLamports: costs.totalLamports.toString(), backLamports: costs.backLamports.toString() },
    line: ladderLine("watching", facts.record.symbol),
  };
}

/** The smart account a new ladder lives in: the person's own where the chain holds one — made by a ladder, a grid or a care — or a new one. */
async function smartAccountOf(connection: Connection, store: GuardStore, cluster: ConvictionAutoNetwork, owner: PublicKey, rows: readonly LadderEntry[]): Promise<Readonly<{ account: SmartAccount; fee: bigint | null }> | null> {
  const grids = (await store.collection<Readonly<{ v?: number; grid?: { settings?: string } }>>("gridAuto").valuesWithPrefix(`g:${cluster}:${owner.toBase58()}:`).catch(() => [])).filter((row) => row?.v === 1);
  const cares = (await store.collection<Readonly<{ v?: number; care?: { settings?: string } }>>("agentCare").valuesWithPrefix(`c:${cluster}:${owner.toBase58()}:`).catch(() => [])).filter((row) => row?.v === 1);
  const candidates = [...[...rows].sort((a, b) => b.createdAt - a.createdAt).map((row) => row.ladder.settings), ...grids.map((row) => row.grid?.settings), ...cares.map((row) => row.care?.settings)].filter((key): key is string => typeof key === "string");
  for (const known of new Set(candidates)) {
    const info = await connection.getAccountInfo(new PublicKey(known), "confirmed");
    if (!info) continue;
    const state = readSettings(info.data);
    if (state.signers.some((signer) => signer.key.equals(owner))) return { account: { kind: "present", settings: new PublicKey(known), state }, fee: null };
  }
  const config = await connection.getAccountInfo(ssaAddress.programConfig(), "confirmed");
  if (!config) return null;
  const read = readProgramConfig(config.data);
  return { account: { kind: "absent", config: read }, fee: read.creationFee };
}

/** The rest of an approval that landed in part: the policy, with the seed the account counts now, for the same vault. */
async function resumeLadder(key: string, owner: PublicKey, connection: Connection, store: GuardStore, now: number): Promise<LadderReview | ReturnType<typeof fail>> {
  const entry = await bookOf(store).get(key);
  if (!entry || entry.ladder.owner !== owner.toBase58() || (entry.status !== "partial" && entry.status !== "signing")) return fail("LADDER_UNKNOWN", "Nothing to continue here.");
  const ladder = ladderFromJson(entry.ladder);
  const chain = await readLadderOnChain(connection, venueOf(connection), ladder).catch(() => null);
  if (!chain) return fail("LADDER_UNREAD", "The ladder was not read. Try again.");
  if (!chain.settings || !ladderLanded(chain)) return fail("LADDER_UNKNOWN", "Nothing of it landed: start it again.");
  const empty = { ok: true as const, key, cluster: entry.ladder.cluster, transactions: [], vault: entry.ladder.vault, goesIn: { coinRaw: "0", lamports: "0" }, costs: { totalLamports: "0", backLamports: "0" }, line: ladderLine("watching", entry.symbol) };
  if (chain.policy) {
    await bookOf(store).set(key, { ...entry, status: "watching", checking: undefined, updatedAt: now });
    return empty;
  }
  const info = await connection.getAccountInfo(ladder.settings, "confirmed");
  if (!info) return fail("LADDER_UNREAD", "The ladder was not read. Try again.");
  let plan;
  try {
    plan = planConvictionResume(ladder, readSettings(info.data), BigInt(Math.floor(now / 1000)));
  } catch (error) {
    return fail("LADDER_TERMS", error instanceof Error ? error.message : "The ladder is not resumed.");
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const txs = plan.transactions.map((instructions) => unsignedTransaction(owner, instructions, blockhash, []));
  await bookOf(store).set(key, { ...entry, ladder: ladderToJson(plan.ladder), status: "partial", checking: undefined, messages: txs.map((tx) => sha(tx.message.serialize())), lastValidBlockHeight, updatedAt: now });
  return { ...empty, transactions: txs.map((tx) => Buffer.from(tx.serialize()).toString("base64")) };
}

type Relayed = Readonly<{ signatures: readonly string[]; failure: Readonly<{ code: string; reason: string }> | null }>;

/** The chain's word on a signature, asked until the budget ends: landed, refused, or not known yet. */
async function statusOf(connection: Connection, signature: string, waitMs: number): Promise<"landed" | "refused" | "unknown"> {
  const until = Date.now() + waitMs;
  for (;;) {
    const read = await connection.getSignatureStatuses([signature]).catch(() => null);
    const status = read?.value?.[0] ?? null;
    if (status?.err) return "refused";
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return "landed";
    if (Date.now() >= until) return "unknown";
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
}

/** The person's transactions, signed, relayed in order — each one a built message, each awaited to land. */
async function relayInOrder(connection: Connection, messages: readonly string[], signed: readonly string[], waitMs: number, beforeSend: () => Promise<void> = async () => undefined): Promise<Relayed> {
  if (signed.length !== messages.length) return { signatures: [], failure: { code: "LADDER_SIGNED", reason: "Not the transactions that were built." } };
  const transactions: VersionedTransaction[] = [];
  for (const [index, wire] of signed.entries()) {
    let tx: VersionedTransaction;
    try {
      tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    } catch {
      return { signatures: [], failure: { code: "LADDER_SIGNED", reason: "A transaction could not be read." } };
    }
    if (sha(tx.message.serialize()) !== messages[index]) return { signatures: [], failure: { code: "LADDER_SIGNED", reason: "Not the transactions that were built." } };
    transactions.push(tx);
  }
  await beforeSend();
  const signatures: string[] = [];
  for (const [index, tx] of transactions.entries()) {
    const id = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 5 }).catch((error: unknown) => (error instanceof Error ? error : new Error("refused")));
    if (id instanceof Error) return { signatures, failure: { code: "LADDER_RELAY", reason: `The chain refused transaction ${index + 1} of ${transactions.length}: ${id.message.split("\n")[0]}` } };
    const landed = await statusOf(connection, id, waitMs);
    if (landed === "refused") return { signatures, failure: { code: "LADDER_RELAY", reason: `The chain refused transaction ${index + 1} of ${transactions.length}.` } };
    signatures.push(id);
    if (landed === "unknown") return { signatures, failure: null };
  }
  return { signatures, failure: null };
}

/** The signed approval, relayed; then the chain says where the ladder stands. */
export async function submitLadder(input: Readonly<{ owner: string; key: string; signed: readonly string[] }>, deps: Deps = {}) {
  const env = deps.env ?? process.env;
  const gate = convictionAutoGate(env);
  if (!gate.open) return fail("LADDER_CLOSED", "The agent does not put ladders in here yet.");
  const network = networkOf(deps, env);
  if (!network || network.cluster !== gate.network) return fail("LADDER_CLOSED", "The agent does not put ladders in here yet.");
  const store = deps.store ?? getGuardRuntime().store;
  const entry = await bookOf(store).get(input.key);
  if (!entry || entry.ladder.owner !== input.owner || entry.ladder.cluster !== gate.network || (entry.status !== "signing" && entry.status !== "partial")) return fail("LADDER_UNKNOWN", "Nothing to sign here.");
  const connection = connectionOf(deps, network);
  const now = deps.now?.() ?? Date.now();
  let sent: LadderEntry = entry;
  const relayed = await relayInOrder(connection, entry.messages, input.signed, deps.sendWaitMs ?? SEND_WAIT_MS, async () => {
    /* From here the approval may land whatever this request hears back: the row is checked from the chain, seen, and counted as this coin's ladder. */
    sent = { ...entry, status: "checking", checking: "approval", sentAt: entry.sentAt ?? now, updatedAt: now };
    await bookOf(store).set(entry.key, sent);
  });
  if (relayed.failure?.code === "LADDER_SIGNED") return fail(relayed.failure.code, relayed.failure.reason);
  const chain = await readLadderOnChain(connection, venueOf(connection), ladderFromJson(entry.ladder)).catch(() => null);
  const state = chain ? entryStateOf(chain) : null;
  if (state === "watching") {
    await bookOf(store).set(entry.key, { ...sent, status: "watching", checking: undefined, updatedAt: now });
    return { ok: true as const, signatures: relayed.signatures, line: ladderLine("watching", entry.symbol) };
  }
  if (state === "partial") {
    await bookOf(store).set(entry.key, { ...sent, status: "partial", checking: undefined, updatedAt: now });
    return fail("LADDER_PARTIAL", `${relayed.signatures.length} of ${input.signed.length} landed: the coins are in your smart account, the agent is not on them yet. Continue or take them back.`);
  }
  if (state === null || !relayed.failure) {
    await bookOf(store).set(entry.key, { ...sent, status: "checking", checking: "approval", updatedAt: now });
    return fail("LADDER_CHECKING", `${relayed.signatures.length} of ${input.signed.length} sent; the chain has not shown them yet. Checking what landed.`);
  }
  return fail(relayed.failure.code, relayed.failure.reason);
}

/* ------------------------------------------------------------------ the agent's round */

export type RoundLine = Readonly<{ did: "nothing" | "waiting" | "pool" | "opened" | "deposited" | "standing" | "refused" | "unknown"; signature?: string | null; why?: string | null }>;

export class LadderSendRefused extends Error {}

/** One action of the agent: its judged signature, the fresh NFT's, the chain's answer — landed, refused, or not known yet. */
export function ladderSend(connection: Connection, signer: LadderSigner, waitMs: number) {
  return async (instructions: readonly TransactionInstruction[], fresh: readonly Keypair[], remember: (pending: Omit<LadderPending, "did" | "at">) => Promise<void>): Promise<Readonly<{ signature: string; landed: boolean }>> => {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({ payerKey: signer.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...instructions] }).compileToV0Message();
    const bytes = message.serialize();
    let signature: Uint8Array;
    try {
      signature = await signer.signMessage(bytes);
    } catch (error) {
      throw new LadderSendRefused(error instanceof Error ? error.message : "the signer refused");
    }
    const tx = new VersionedTransaction(message);
    tx.addSignature(signer.publicKey, signature);
    if (fresh.length) tx.sign([...fresh]);
    const wire = tx.serialize();
    if (wire.length > MAX_TRANSACTION_BYTES) throw new LadderSendRefused("the transaction is over the packet");
    const base58 = getBase58Decoder().decode(tx.signatures[0]!);
    /* Written before the send: a round cut off mid-way, or a node that never answers, leaves the next round a signature to ask about. */
    await remember({ signature: base58, lastValidBlockHeight });
    await connection.sendRawTransaction(wire, { maxRetries: 3 }).catch((error: unknown) => {
      const logs = (error as { logs?: unknown } | null)?.logs;
      const text = error instanceof Error ? error.message : String(error);
      if (Array.isArray(logs) || /simulation failed|custom program error|Blockhash not found|insufficient funds/i.test(text)) throw new LadderSendRefused(refusalOf(Array.isArray(logs) ? logs : [])?.reason ?? text.split("\n")[0]!);
      /* A transport that failed says nothing of the chain: the next round asks about the signature. */
      return base58;
    });
    const landed = await statusOf(connection, base58, waitMs);
    if (landed === "refused") throw new LadderSendRefused("the chain refused it");
    return { signature: base58, landed: landed === "landed" };
  };
}

export async function claimLadderTick(store: GuardStore, key: string, now: number, tickMs: number = LADDER_TICK_MS): Promise<boolean> {
  return store.collection<Readonly<{ at: number }>>(CONVICTION_AUTO_BOOK).insertIfAbsent(`t:${key}:${Math.floor(now / tickMs)}`, { at: now });
}

/** The main pool's price now, Q64.64; null where the curve has not left for it. */
export const mainPriceOf = (connection: Connection, mainPool: PublicKey) => async (): Promise<bigint | null> => {
  const info = await connection.getAccountInfo(mainPool, "confirmed");
  if (!info) return null;
  const state = await new CpAmm(connection).fetchPoolState(mainPool);
  return BigInt(state.sqrtPrice.toString());
};

export type RoundDeps = Readonly<{
  connection: Connection;
  venue: DlmmProVenue;
  store: GuardStore;
  signer: LadderSigner;
  network: ConvictionAutoNetwork;
  market: (mints: readonly string[]) => Promise<Readonly<Record<string, number>>>;
  /** The ladder's NFT key, opened from its seal; null — the server's key cannot open it. */
  nft: (entry: LadderEntry) => Keypair | null;
  sendWaitMs: number;
  now: () => number;
}>;

const plainDecimal = (value: number): string => {
  const digits = Math.max(0, 11 - Math.floor(Math.log10(value)));
  return value.toFixed(Math.min(100, digits)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
};

/**
 * One round of one ladder, from the chain: the send the last round left unanswered first; then, once the curve has left
 * for its pool, the next step — the pool, the opening, the deposit with its lock — and the ladder registered once it
 * stands. Nothing is built twice: what the vault already holds is read, never assumed.
 */
export async function ladderRound(entry: LadderEntry, deps: RoundDeps): Promise<readonly RoundLine[]> {
  const ladder = ladderFromJson(entry.ladder);
  const book = bookOf(deps.store);
  const lines: RoundLine[] = [];
  const write = async (patch: Partial<LadderEntry>) => {
    const latest = (await book.get(entry.key)) ?? entry;
    await book.set(entry.key, { ...latest, ...patch, updatedAt: deps.now() });
  };
  /* A send of the last round the chain has not answered for: asked first; while it may still land, nothing is built. */
  if (entry.pending) {
    const status = await deps.connection.getSignatureStatuses([entry.pending.signature]).catch(() => null);
    const read = status?.value?.[0] ?? null;
    const height = await deps.connection.getBlockHeight("confirmed").catch(() => null);
    const settled = read !== null && (read.err !== null || read.confirmationStatus === "confirmed" || read.confirmationStatus === "finalized");
    if (!settled && (height === null || height <= entry.pending.lastValidBlockHeight)) return [{ did: "waiting", signature: entry.pending.signature, why: "the last send may still land" }];
    await write({ pending: undefined });
  }
  let chain = await readLadderOnChain(deps.connection, deps.venue, ladder);
  if (!chain.policy) return [{ did: "nothing", why: "the policy is gone" }];
  const standing = ladderStanding(chain);
  if (standing) return [await register(entry, ladder, standing, deps, write)];
  const mainPool = new PublicKey(entry.mainPool);
  const main = await mainPriceOf(deps.connection, mainPool)();
  if (main === null) return [{ did: "nothing", why: "the coin is still on its curve" }];
  const send = ladderSend(deps.connection, deps.signer, deps.sendWaitMs);
  const step = async (did: RoundLine["did"], instructions: readonly TransactionInstruction[], fresh: readonly Keypair[] = []) => {
    const sent = await send(instructions, fresh, (pending) => write({ pending: { ...pending, did, at: deps.now() } }));
    if (sent.landed) await write({ pending: undefined });
    lines.push({ did: sent.landed ? did : "unknown", signature: sent.signature });
    return sent.landed;
  };
  const decimals = entry.decimals;
  /* The watch's year is over: the lock's cliff would pass the bound the person signed — no pool is made, the coins wait for her Stop. */
  if (BigInt(Math.floor(deps.now() / 1000)) + BigInt(convictionSchedule(ladder.terms.lockMonths).cliffSeconds) > ladder.terms.lockBound.cliffLatest) return [{ did: "nothing", why: "the watch the person signed for is over; Stop returns her coins" }];
  if (!chain.pool) {
    const mainPrice = priceOfSqrtX64(main, decimals.coin, decimals.pair);
    let market: number | null = null;
    if (deps.network === "mainnet") {
      const usd = await deps.market([ladder.terms.coin.toBase58(), ladder.terms.pool.mintY.toBase58()]).catch(() => ({}) as Readonly<Record<string, number>>);
      const coinUsd = usd[ladder.terms.coin.toBase58()];
      const pairUsd = usd[ladder.terms.pool.mintY.toBase58()] ?? 1;
      market = coinUsd ? coinUsd / pairUsd : null;
    } else market = mainPrice;
    if (market === null) return [{ did: "nothing", why: "the coin's market price was not read" }];
    const inner = await poolInner(deps.venue, ladder, { price: plainDecimal(mainPrice), marketPrice: plainDecimal(market), initialTickId: deps.venue.pools.tickOfSqrtPrice(main.toString()) });
    if (!(await step("pool", [ladderExecute(ladder, inner)]))) return lines;
    chain = await readLadderOnChain(deps.connection, deps.venue, ladder);
    if (!chain.pool) return [...lines, { did: "unknown", why: "the pool was not read after it was made" }];
  }
  const pool = chain.pool!;
  if (!pool.coinIsX) return [...lines, { did: "nothing", why: "the coin's DLMM Pro pool pairs the other way round; a ladder above the price cannot stand in it" }];
  const band = bandRefusal({ mainSqrtPrice: main, poolSqrtPrice: pool.sqrtPriceX64 }, pool.spacing);
  if (band) return [...lines, { did: "nothing", why: band }];
  if (pool.unit !== "timestamp") return [...lines, { did: "nothing", why: "the pool counts its time in slots; a lock by the calendar cannot stand in it" }];
  /*
   * The main pool's price held across two rounds (`steadyMainPrice`): one round's dip does not move the ladder lower.
   * Each round's read is kept for the next; with none fresh before it, nothing goes in this round.
   */
  const steady = steadyMainPrice(main, entry.mainSeen, deps.now());
  await write({ mainSeen: { sqrt: main.toString(), at: deps.now() } });
  if (steady === null) return [...lines, { did: "nothing", why: "the main pool's price is read once more before the ladder goes in" }];
  /* The ladder's price of the moment: the graduation's or the main pool's, whichever is higher — the floor only rises. Never this pool's: anyone may make it at any price. */
  const raws = [rawPriceOfSqrtX64(BigInt(entry.graduationSqrtPrice)), rawPriceOfSqrtX64(steady)];
  const priceNow = Math.max(...raws) * 10 ** (decimals.coin - decimals.pair);
  if (BigInt(pool.point) + BigInt(convictionSchedule(ladder.terms.lockMonths).cliffSeconds) > ladder.terms.lockBound.cliffLatest) return [...lines, { did: "nothing", why: "the watch the person signed for is over; Stop returns her coins" }];
  /*
   * The ladder's position opened and empty: filled only while it stands above the floor of the moment — ×X of the main
   * pool's price now — and above this pool's price. Below it, nothing goes in this round; one NFT a ladder, so it is read
   * again next round, and the person's Stop returns it whenever she wants.
   */
  const held = chain.positions.find((position) => position.empty);
  const mainRawNow = rawPriceOfSqrtX64(steady);
  const floorNow = mainRawNow > 0 ? Math.max(ladder.terms.floorTick, floorTickOf(mainRawNow, ladder.terms.x, ladder.terms.pool.tickSpacing)) : ladder.terms.floorTick;
  if (held && (held.lowestTick < floorNow || held.lowestTick <= pool.tick)) return [...lines, { did: "nothing", why: "the ladder's opened position stands below the floor of the moment or the price" }];
  const lockAt = Number(pool.point);
  const coins = chain.coin.amount;
  if (coins <= 0n) return [...lines, { did: "nothing", why: "the vault holds none of the coin" }];
  let plan: ConvictionPlan;
  try {
    plan = convictionPlan({ priceNow, x: ladder.terms.x, lockMonths: ladder.terms.lockMonths, amountRaw: coins, decimals: decimals.coin, pairDecimals: decimals.pair, binStepBps: pool.spacing, ranges: ladderRangesFor(ladder.terms.floorTick), lockAt });
  } catch (error) {
    return [...lines, { did: "nothing", why: error instanceof Error ? error.message : "no ladder stands on this price" }];
  }
  if (held) {
    const deposit = await depositInner(deps.venue, ladder, { nftMint: held.nftMint, plan, lockAt });
    if (!(await step("deposited", [ladderExecute(ladder, deposit)]))) return lines;
  } else {
    const nft = deps.nft(entry);
    if (!nft || !nft.publicKey.equals(ladder.terms.nftMint)) return [...lines, { did: "nothing", why: "the ladder's NFT key could not be opened here" }];
    const built = await ladderInner(deps.venue, ladder, { plan, nftMint: nft.publicKey, lockAt });
    const whole = ladderExecute(ladder, [...built.open, ...built.deposit], [nft.publicKey]);
    /* One transaction where the three fit, else the opening first and the deposit with its lock right after. */
    if (fitsAgent(ladder.terms.agent, [whole], 2)) {
      if (!(await step("deposited", [whole], [nft]))) return lines;
    } else {
      if (!(await step("opened", [ladderExecute(ladder, built.open, [nft.publicKey])], [nft]))) return lines;
      if (!(await step("deposited", [ladderExecute(ladder, built.deposit)]))) return lines;
    }
  }
  chain = await readLadderOnChain(deps.connection, deps.venue, ladder);
  const stood = ladderStanding(chain);
  if (stood) lines.push(await register(entry, ladder, stood, deps, write, lines.at(-1)?.signature ?? null));
  return lines;
}

/** Whether a message of the agent with these instructions fits the packet, its signers counted. */
function fitsAgent(agent: PublicKey, instructions: readonly TransactionInstruction[], signers: number): boolean {
  try {
    const message = new TransactionMessage({ payerKey: agent, recentBlockhash: PublicKey.default.toBase58(), instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...instructions] }).compileToV0Message();
    return message.serialize().length + 1 + 64 * signers <= MAX_TRANSACTION_BYTES;
  } catch {
    return false;
  }
}

/** The ladder that stands, told to the engine so the coin's line reads it, and to the book. */
async function register(entry: LadderEntry, ladder: ConvictionAuto, standing: Readonly<{ nftMint: PublicKey; position: PublicKey }>, deps: RoundDeps, write: (patch: Partial<LadderEntry>) => Promise<void>, signature: string | null = null): Promise<RoundLine> {
  await rememberConviction(deps.store, {
    cluster: ladder.cluster,
    mint: ladder.terms.coin.toBase58(),
    owner: ladder.terms.human.toBase58(),
    holder: ladder.vault.toBase58(),
    role: entry.role,
    pool: ladder.terms.pool.address.toBase58(),
    nftMint: standing.nftMint.toBase58(),
    position: standing.position.toBase58(),
    signature,
    at: new Date(deps.now()).toISOString(),
  });
  /* A stop the person asked for meanwhile stays: the ladder is told standing, the row's state is hers. */
  const latest = (await bookOf(deps.store).get(entry.key)) ?? entry;
  const stopped = latest.status === "stopping" || latest.status === "stopped";
  if (latest.standing?.nftMint !== standing.nftMint.toBase58() || (!stopped && latest.status !== "standing")) await write({ ...(stopped ? {} : { status: "standing" as const }), standing: { nftMint: standing.nftMint.toBase58(), position: standing.position.toBase58(), signature } });
  return { did: "standing", signature };
}

/** The agent's pass over the book (the cron of ladders): each ladder it watches, one round; one ladder's failure never stops the others. */
export async function convictionAutoMinute(env: Env = process.env, deps: Readonly<{ store?: GuardStore; connection?: Connection; network?: LaunchNetwork; now?: () => number; key?: KeySigner | null; tickMs?: number; market?: Deps["market"]; sendWaitMs?: number; budgetMs?: number }> = {}) {
  const gate = convictionAutoGate(env);
  if (!gate.open) return { ran: false, reason: "closed" } as const;
  const network = deps.network ?? launchNetwork(env as NodeJS.ProcessEnv);
  if (!network || network.cluster !== gate.network) return { ran: false, reason: "not the gate's network" } as const;
  const keyGate = (gate.network === "devnet" ? { open: true, network: "devnet", pool: PublicKey.default, agent: gate.agent } : { open: true, network: "mainnet", pool: null, agent: gate.agent }) as Parameters<typeof agentKeyFor>[1];
  const key = deps.key === undefined ? agentKeyFor(env, keyGate) : deps.key;
  if (!key) return { ran: false, reason: "no agent key here" } as const;
  const connection = deps.connection ?? launchConnection(network);
  const store = deps.store ?? getGuardRuntime().store;
  const venue = venueOf(connection);
  const now = deps.now ?? (() => Date.now());
  const journal = store.collection<object>("agentSignatures");
  const all = (await bookOf(store).valuesWithPrefix(`l:${gate.network}:`)).filter((row) => row?.v === 1 && typeof row.key === "string" && row.key.startsWith("l:"));
  const rows: LadderEntry[] = [];
  for (const found of all) {
    let row = found;
    if (row.status === "checking") row = await settleChecking(connection, venue, store, row, now()).catch(() => row);
    const standing = standingOf(row, now());
    if (standing !== row.status) await bookOf(store).set(row.key, { ...row, status: standing, stoppingAt: undefined, stoppedFrom: undefined, updatedAt: now() }).catch(() => undefined);
    if (standing === "watching") rows.push(row);
  }
  const lines: { key: string; did: RoundLine["did"]; signature: string | null; why: string | null }[] = [];
  let acted = 0;
  /* The pass shares the cron with the limit orders: past its budget the rest wait for the next minute. */
  const deadline = Date.now() + (deps.budgetMs ?? MINUTE_BUDGET_MS);
  for (const row of rows) {
    if (Date.now() > deadline) {
      lines.push({ key: row.key, did: "nothing", signature: null, why: "the pass's minute is up; the next one reads it" });
      continue;
    }
    if (!(await claimLadderTick(store, row.key, now(), deps.tickMs).catch(() => false))) continue;
    try {
      const ladder = ladderFromJson(row.ladder);
      if (!ladder.terms.agent.equals(gate.agent)) continue;
      const active = async () => {
        const latest = await bookOf(store).get(row.key);
        return Boolean(latest) && standingOf(latest!, now()) === "watching";
      };
      const signer = convictionAutoSigner(key, { ladder, connection, venue, journal: async (line) => journal.set(`ladder:${line.cluster}:${line.messageSha256}:${line.outcome}`, line), active, mainPrice: mainPriceOf(connection, new PublicKey(row.mainPool)) });
      const nft = (entry: LadderEntry) => openCosigners(entry.nftSealed, env)?.[0]?.key ?? null;
      const round = await ladderRound(row, { connection, venue, store, signer, network: gate.network, market: deps.market ?? jupiterUsd, nft, sendWaitMs: deps.sendWaitMs ?? SEND_WAIT_MS, now });
      lines.push(...round.map((line) => ({ key: row.key, did: line.did, signature: line.signature ?? null, why: line.why ?? null })));
      const events = round.filter((line) => line.did !== "nothing" && line.did !== "waiting").map((line): LadderEvent => ({ at: now(), did: line.did, signature: line.signature ?? null, why: line.why ?? null }));
      if (events.length) {
        const latest = await bookOf(store).get(row.key);
        if (latest) await bookOf(store).set(row.key, { ...latest, events: [...latest.events, ...events].slice(-EVENTS_KEPT), updatedAt: now() });
        acted += 1;
      }
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200);
      lines.push({ key: row.key, did: error instanceof LadderSendRefused ? "refused" : "unknown", signature: null, why });
    }
  }
  return { ran: true, ladders: rows.length, acted, lines } as const;
}

/**
 * A row whose transactions went out and whose chain was not read after them, set right by the chain: an approval that
 * landed — watching (or partial); a stop that landed — stopped; nothing of it once its transactions can no longer land —
 * back to what it was (an approval to signing, a stop to the ladder's own state), so the person is offered it again.
 */
export async function settleChecking(connection: Connection, venue: DlmmProVenue, store: GuardStore, row: LadderEntry, nowMs: number): Promise<LadderEntry> {
  if (row.status !== "checking") return row;
  const chain = await readLadderOnChain(connection, venue, ladderFromJson(row.ladder));
  const set = async (next: LadderEntry) => {
    await bookOf(store).set(row.key, next);
    return next;
  };
  const height = await connection.getBlockHeight("confirmed").catch(() => null);
  const gone = blockhashGone(row, height, nowMs);
  if (row.checking === "stop") {
    if (!chain.policy) return set({ ...row, status: "stopped", checking: undefined, stoppedFrom: undefined, updatedAt: nowMs });
    if (gone) return set({ ...row, status: ladderStanding(chain) ? "standing" : (row.stoppedFrom ?? "watching"), checking: undefined, stoppedFrom: undefined, updatedAt: nowMs });
    return row;
  }
  const state = entryStateOf(chain);
  if (state === "watching" || state === "partial") return set({ ...row, status: state, checking: undefined, updatedAt: nowMs });
  if (gone) return set({ ...row, status: "signing", checking: undefined, sentAt: undefined, updatedAt: nowMs });
  return row;
}

/* ------------------------------------------------------------------ status · stop */

export type LadderView = Readonly<{
  key: string;
  cluster: ConvictionAutoNetwork;
  coin: string;
  symbol: string;
  status: LadderStatus;
  line: string;
  x: number;
  lockMonths: number;
  settings: string;
  vaultIndex: number;
  /** Whether anything of the ladder is still in the vault to take back; null — not read. */
  left: boolean | null;
  coinsRaw: string;
  standing: LadderEntry["standing"] | null;
  events: readonly LadderEvent[];
}>;

export async function ladderStatus(owner: string, deps: Deps = {}) {
  const env = deps.env ?? process.env;
  const network = networkOf(deps, env);
  if (!network) return { ok: true as const, ladders: [] };
  const store = deps.store ?? getGuardRuntime().store;
  const connection = connectionOf(deps, network);
  const venue = venueOf(connection);
  const now = deps.now?.() ?? Date.now();
  const views: LadderView[] = [];
  for (const found of await laddersOf(store, network.cluster, owner)) {
    const entry = found.status === "checking" ? await settleChecking(connection, venue, store, found, now).catch(() => found) : found;
    if (entry.status === "signing") continue;
    const chain = await readLadderOnChain(connection, venue, ladderFromJson(entry.ladder)).catch(() => null);
    let status = standingOf(entry, now);
    if (chain && status !== "stopping" && !chain.policy && entry.status !== "partial" && entry.status !== "checking") status = "stopped";
    views.push({ key: entry.key, cluster: entry.ladder.cluster, coin: entry.ladder.coin, symbol: entry.symbol, status, line: ladderLine(status, entry.symbol), x: entry.ladder.x, lockMonths: entry.ladder.lockMonths, settings: entry.ladder.settings, vaultIndex: entry.ladder.vaultIndex, left: chain ? ladderLeft(chain) : null, coinsRaw: entry.coinsRaw, standing: entry.standing ?? null, events: entry.events.slice(-8) });
  }
  return { ok: true as const, ladders: views };
}

type StopTicket = Readonly<{ v: 1; messages: readonly string[]; at: number; lastValidBlockHeight?: number }>;

/**
 * The person's stop as the chain stands now, unsigned — the way back, open whatever the switch says: the policy removed,
 * the ladder's NFT to their own wallet (a lock that stands goes with it), the coins and the spare SOL back. While the
 * person signs it the agent waits; a stop cancelled or never sent lets it watch on.
 */
export async function stopLadder(input: Readonly<{ owner: string; key: string }>, deps: Deps = {}) {
  const env = deps.env ?? process.env;
  const network = networkOf(deps, env);
  const store = deps.store ?? getGuardRuntime().store;
  const entry = await bookOf(store).get(input.key);
  if (!network || !entry || entry.ladder.owner !== input.owner || entry.ladder.cluster !== network.cluster) return fail("LADDER_UNKNOWN", "No such ladder.");
  const connection = connectionOf(deps, network);
  const ladder = ladderFromJson(entry.ladder);
  const chain = await readLadderOnChain(connection, venueOf(connection), ladder).catch(() => null);
  if (!chain) return fail("LADDER_UNREAD", "The ladder was not read. Try again.");
  /* An approval still signing or on its way, nothing of it seen yet: no stop — it is built once the chain shows what landed. */
  if ((entry.status === "signing" || (entry.status === "checking" && entry.checking === "approval")) && !ladderLanded(chain)) return fail("LADDER_UNKNOWN", "Nothing of it landed yet.");
  /* The agent mid-step — a send it has not seen answered: the stop is built once the chain shows what landed, so nothing of it is left behind. */
  if (entry.pending) {
    const read = (await connection.getSignatureStatuses([entry.pending.signature]).catch(() => null))?.value?.[0] ?? null;
    const height = await connection.getBlockHeight("confirmed").catch(() => null);
    const settled = read !== null && (read.err !== null || read.confirmationStatus === "confirmed" || read.confirmationStatus === "finalized");
    if (!settled && (height === null || height <= entry.pending.lastValidBlockHeight)) return fail("LADDER_BUSY", "Your agent is mid-step; try again in a minute.");
  }
  const at = deps.now?.() ?? Date.now();
  const groups = planConvictionStop(ladder, { policy: chain.policy, coin: chain.coin, pair: chain.pair, lamports: chain.lamports, nfts: chain.positions.map((position) => position.nftMint), ownCoin: chain.ownCoin }, entry.decimals);
  if (!groups.length) {
    if (entry.status !== "stopped") await bookOf(store).set(entry.key, { ...entry, status: "stopped", updatedAt: at });
    return { ok: true as const, transactions: [] };
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const txs = groups.map((instructions) => unsignedTransaction(ladder.terms.human, instructions, blockhash, []));
  await store.collection<StopTicket>(CONVICTION_AUTO_BOOK).set(stopKey(entry.key), { v: 1, messages: txs.map((tx) => sha(tx.message.serialize())), at, lastValidBlockHeight });
  const standing = standingOf(entry, at);
  await bookOf(store).set(entry.key, { ...entry, status: "stopping", stoppingAt: at, stoppedFrom: standing === "stopping" ? (entry.stoppedFrom ?? "watching") : standing, updatedAt: at });
  return { ok: true as const, transactions: txs.map((tx) => Buffer.from(tx.serialize()).toString("base64")) };
}

/** The person's signed stop, relayed only when each transaction is one that was built; `cancelled` — the wallet said no. */
export async function relayLadderStop(input: Readonly<{ owner: string; key: string; signed: readonly string[]; cancelled?: boolean }>, deps: Deps = {}) {
  const env = deps.env ?? process.env;
  const network = networkOf(deps, env);
  const store = deps.store ?? getGuardRuntime().store;
  const entry = await bookOf(store).get(input.key);
  if (!network || !entry || entry.ladder.owner !== input.owner || entry.ladder.cluster !== network.cluster) return fail("LADDER_UNKNOWN", "Nothing to send here.");
  const now = deps.now?.() ?? Date.now();
  const back = (to: LadderStatus) => bookOf(store).set(entry.key, { ...entry, status: to, stoppingAt: undefined, stoppedFrom: undefined, updatedAt: now });
  if (input.cancelled) {
    if (entry.status === "stopping") await back(entry.stoppedFrom ?? "watching");
    return { ok: true as const, signatures: [], stopped: false };
  }
  const ticket = await store.collection<StopTicket>(CONVICTION_AUTO_BOOK).get(stopKey(entry.key));
  if (!ticket?.messages?.length) return fail("LADDER_UNKNOWN", "Nothing to send here.");
  const connection = connectionOf(deps, network);
  const relayed = await relayInOrder(connection, ticket.messages, input.signed, deps.sendWaitMs ?? SEND_WAIT_MS);
  if (relayed.failure?.code === "LADDER_SIGNED") {
    if (entry.status === "stopping") await back(entry.stoppedFrom ?? "watching");
    return fail(relayed.failure.code, relayed.failure.reason);
  }
  const chain = await readLadderOnChain(connection, venueOf(connection), ladderFromJson(entry.ladder)).catch(() => null);
  if (!chain) {
    await bookOf(store).set(entry.key, { ...entry, status: "checking", checking: "stop", stoppingAt: undefined, stoppedFrom: entry.status === "stopping" ? (entry.stoppedFrom ?? "watching") : entry.status, lastValidBlockHeight: ticket.lastValidBlockHeight, updatedAt: now });
    return fail("LADDER_CHECKING", `${relayed.signatures.length} of ${input.signed.length} sent; the chain has not shown them yet. Checking what landed.`);
  }
  if (!chain.policy) {
    await back("stopped");
    /* The ladder's NFT moved to the person's own wallet: the coin's line reads it there now. */
    if (entry.standing && !chain.positions.some((position) => position.nftMint.toBase58() === entry.standing!.nftMint)) {
      await rememberConviction(store, { cluster: entry.ladder.cluster, mint: entry.ladder.coin, owner: entry.ladder.owner, role: entry.role, pool: entry.ladder.pool.address, nftMint: entry.standing.nftMint, position: entry.standing.position, signature: entry.standing.signature, at: new Date(now).toISOString() });
    }
  } else if (entry.status === "stopping") await back(entry.stoppedFrom ?? "watching");
  if (relayed.failure) return fail(relayed.failure.code, relayed.failure.reason);
  return { ok: true as const, signatures: relayed.signatures, stopped: !chain.policy, left: ladderLeft(chain) };
}

/** What each action of the ladder's door asks (`/api/bots/conviction-auto`, `../care/door.server.ts`), for the proven wallet. */
export function convictionAutoActions(deps: Deps = {}) {
  const signedOf = (body: Readonly<Record<string, unknown>>) => (Array.isArray(body.signed) ? body.signed.map(String) : []);
  const keyIn = (body: Readonly<Record<string, unknown>>) => String(body.key ?? "");
  return {
    review: (owner: string, body: Readonly<Record<string, unknown>>) =>
      reviewLadder({ owner, coin: String(body.coin ?? ""), x: Number(body.x), lockMonths: Number(body.lockMonths), ...(typeof body.amount === "string" ? { amount: body.amount } : {}), ...(typeof body.resume === "string" ? { resume: body.resume } : {}) }, deps),
    submit: (owner: string, body: Readonly<Record<string, unknown>>) => submitLadder({ owner, key: keyIn(body), signed: signedOf(body) }, deps),
    stop: (owner: string, body: Readonly<Record<string, unknown>>) => stopLadder({ owner, key: keyIn(body) }, deps),
    relay: (owner: string, body: Readonly<Record<string, unknown>>) => relayLadderStop({ owner, key: keyIn(body), signed: signedOf(body), cancelled: body.cancelled === true }, deps),
    status: (owner: string) => ladderStatus(owner, deps),
  };
}

export const __forTests = Object.freeze({ fitsAgent, plainDecimal, sha });
