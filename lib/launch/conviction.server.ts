/**
 * «Conviction Pool» after a coin leaves its curve — the server's half: the quote, the build, the send, and
 * the read the coin's page and «Тримаю й вірю» stand on. The terms are `../core/launch/conviction.ts`; every
 * transaction is the DLMM Pro venue's own build (`../core/venues/meteora-dlmm-pro/`).
 *
 * **What a person gets.** The coins they name — for the creator, by default every coin of the first purchase still in
 * the wallet; for any other holder, the amount they name — become a ladder in the coin's DLMM Pro pool from ×X of the
 * price now upward, in the Bid-Ask shape, under a vesting lock: nothing before the cliff, then equal monthly parts. It
 * keeps earning the pool's fee all along; what the schedule releases comes out like any free liquidity.
 *
 * **The pool, one place (`poolFor`).** The coin's DLMM Pro pool against its pair (USDC):
 * - one that is there — from the default public static config, or the pair's launch pool — is used as it is, held to
 *   the coin's DAMM v2 price within two of its steps (arbitrage keeps two pools up to their fees apart) and to the coin being its token X;
 * - none: a pool from the public static config (`buildStaticPool`; 1 % taken in USDC, liquidity keeps 90 %),
 *   first priced at the DAMM v2 pool's price and held to the market's price from Jupiter — never from the request;
 * - the static config not on this cluster (the devnet stand): the pair's launch pool (1 %, a step of 1 %), the fallback.
 *
 * **One approval.** A new pool and the ladder are built together: the pool's transaction is simulated and the ladder
 * is built against the pool as that simulation leaves it (`overlayConnection`) — so the wallet signs every
 * transaction of it at once, and they are sent in order. The ladder's NFT is a fresh key made here, sealed with the
 * server's key until the wallet has signed (`sealCosigners`), and used once, over the exact message the wallet signed.
 * No key of Ryntra's signs anything; the wallet pays every fee and the rent.
 *
 * **Before a signature** the engine holds the build to the chain: the coin's DAMM v2 pool is there (the curve has
 * left), the DLMM Pro pool's price is the DAMM v2 price within a step, every range of the ladder stands above the price
 * now, the amount is above nothing and the wallet holds it, the schedule passes the program's own checks
 * (`vesting.ts`), and the wallet holds the fees and the rent of all of it.
 *
 * **Gating.** Open to people on every network since 27.11.2026, after its passes on mainnet bytes and the eyes on its
 * screens. A deployment closes mainnet at once with `RYNTRA_CONVICTION=closed` — the rollback switch: every route then
 * answers `NOT_OPEN` and nothing is built. The devnet stand is always open.
 *
 * **The read.** What the coin's page says is the chain's: a position Ryntra built is remembered by its NFT (the record
 * only says where to look), and counted only while the NFT is in the wallet it was built for, the position holds
 * liquidity and its account holds a schedule.
 */

import { randomBytes } from "node:crypto";

import { CpAmm } from "@meteora-ag/cp-amm-sdk";
import { DAMM_V2_MIGRATION_FEE_ADDRESS, DynamicBondingCurveClient, deriveDammV2PoolAddress } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { derivePosition, findNftAccount } from "@meteora-ag/dlmm-pro-sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, VersionedTransaction, type AccountInfo, type Connection } from "@solana/web3.js";

import type { ApiErrorCode } from "../api/v1/contract.ts";
import {
  CONVICTION_TERMS,
  ConvictionRefusal,
  convictionLine,
  convictionPlan,
  convictionVestingRequest,
  isConvictionLockMonths,
  isConvictionX,
  rawPriceOfTick,
  type ConvictionPlan,
} from "../core/launch/conviction.ts";
import { DLMM_PRO_PROGRAM, DlmmProRefusal } from "../core/venues/meteora-dlmm-pro/sdk.server.ts";
import { DEFAULT_STATIC_CONFIG } from "../core/venues/meteora-dlmm-pro/static-configs.server.ts";
import { getSqrtPriceFromTickId } from "@meteora-ag/dlmm-pro-sdk";
import { priceOfSqrtX64 } from "../core/venues/meteora-dlmm-pro/ticks.ts";
import { vestingFailureWords } from "../core/venues/meteora-dlmm-pro/vesting.ts";
import { createDlmmProVenue, type DlmmProVenue } from "../core/venues/meteora-dlmm-pro/venue.server.ts";
import type { DlmmProPool } from "../core/venues/meteora-dlmm-pro/pools.server.ts";
import { jupiterUsd } from "../earn-pools/market-price.ts";
import type { GuardStore } from "../guard/store.ts";
import type { Env } from "../liquidity/studio/gate.ts";
import { openCosigners, sealCosigners, ticketKeyConfigured } from "../liquidity/studio/ticket.ts";
import { signedAsBuilt } from "../launch-pool/engine.server.ts";
import { NEXT_TRANSACTION_MARGIN_MS, readBuildWindows, web3ChainReader } from "../solana/blockhash-life.ts";
import { launchPair, type LaunchNetwork, type LaunchPair } from "./config.server.ts";
import { accountOnChain, budgetLeft, readLaunchRecord, sendOnce, type LaunchRecord, type Sendable, type Sent } from "./flow.server.ts";

/* ------------------------------------------------------------- gating, deps */

/** The deployment's switch on mainnet: `open` serves the routes; anything else — `NOT_OPEN`. */
export const CONVICTION_FLAG = "RYNTRA_CONVICTION";

export type ConvictionDeps = Readonly<{
  network: LaunchNetwork;
  connection: Connection;
  store: GuardStore;
  now: () => Date;
  /** The server's environment: its key (`BETA_TOKEN_SECRET`) seals the ladder's fresh NFT key; `RYNTRA_CONVICTION` opens mainnet. */
  env: Env;
  second?: Connection | null;
  /** The market's dollar price of mints — the static pool's first price is held to it; absent — Jupiter. */
  market?: (mints: readonly string[]) => Promise<Readonly<Record<string, number>>>;
  /** How long one send may take, for a stand whose chain answers at once; absent — the route's budgets. */
  sendBudget?: Readonly<{ confirmMs: number; settleMs: number }>;
}>;

export function convictionOpenFor(network: Pick<LaunchNetwork, "cluster">, env: Env): boolean {
  return network.cluster !== "mainnet" || (env as Record<string, string | undefined> | null | undefined)?.[CONVICTION_FLAG] !== "closed";
}

export type ConvictionFailure = Readonly<{ ok: false; code: ApiErrorCode; message: string }>;
const fail = (code: ApiErrorCode, message: string): ConvictionFailure => ({ ok: false, code, message });

/* -------------------------------------------------------------- store */

/** The builds waiting for a signature, the one send of each, and the positions built (`<cluster>:<mint>:<nft>`) — where the read looks. */
export const CONVICTION_COLLECTIONS = { builds: "launchConvictionBuilds", sends: "launchConvictionSends", positions: "launchConviction" } as const;

/** A ladder Ryntra built: where it lives. Its facts are read from the chain, never from here. */
export type ConvictionPositionRecord = Readonly<{
  cluster: string;
  mint: string;
  owner: string;
  role: "creator" | "holder";
  pool: string;
  nftMint: string;
  position: string;
  signature: string | null;
  at: string;
  /** Where the NFT is held when not in the owner's own wallet — the vault of their smart account, for a ladder their agent put in. */
  holder?: string;
}>;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RAW = /^[1-9][0-9]{0,19}$/;
const buildKey = (cluster: string, id: string) => `${cluster}:${id}`;
/* Keyed by the owner too: the creator's own ladders are read apart from everyone else's, so no number of others pushes them out. */
const positionKey = (cluster: string, mint: string, owner: string, nft: string) => `${cluster}:${mint}:${owner}:${nft}`;

/** Remembers a ladder built outside these routes — one the person's agent put in from their smart account (`lib/conviction-auto/`) — so the read looks at it too. */
export async function rememberConviction(store: GuardStore, record: ConvictionPositionRecord): Promise<void> {
  await store.collection<ConvictionPositionRecord>(CONVICTION_COLLECTIONS.positions).set(positionKey(record.cluster, record.mint, record.owner, record.nftMint), record);
}

/** Forgets a ladder whose opening never landed. */
async function forgetConviction(store: GuardStore, record: ConvictionPositionRecord): Promise<void> {
  await store.collection<ConvictionPositionRecord>(CONVICTION_COLLECTIONS.positions).delete(positionKey(record.cluster, record.mint, record.owner, record.nftMint));
}

/* -------------------------------------------------------------- the request */

export type ConvictionRequest = Readonly<{ owner: string; x: number; lockMonths: number; amount?: string; ranges?: number }>;

export type ConvictionRange = Readonly<{ tickLowerId: number; tickUpperId: number; weight: number; priceLowerUsd: number; priceUpperUsd: number }>;
export type ConvictionScheduleView = Readonly<{ cliffAt: string; parts: number; periodSeconds: number; endsAt: string }>;

export type ConvictionQuote = Readonly<{
  ok: true;
  role: "creator" | "holder";
  pool: Readonly<{ kind: "static" | "launch"; address: string | null; exists: boolean }>;
  priceNowUsd: number;
  floorPriceUsd: number;
  topPriceUsd: number;
  ranges: readonly ConvictionRange[];
  amountRaw: string;
  coin: Readonly<{ symbol: string; decimals: number }>;
  rentLamports: number;
  feeLamports: number;
  schedule: ConvictionScheduleView;
  line: string;
}>;

export type ConvictionBuild = ConvictionQuote &
  Readonly<{
    buildId: string;
    unsignedWireBase64: readonly string[];
    expiresAt: string;
    /** 1.112.0: the ladder these bytes make, and the height after which none of them can land. */
    position: string;
    nftMint: string;
    lastValidBlockHeight: number;
  }>;

type BuiltTx = Readonly<{ wireBase64: string; validUntil: string; role: string; makes: Readonly<{ address: string; owner: string }> | null; config: false }>;

type ConvictionBuildRecord = Readonly<{
  id: string;
  cluster: string;
  mint: string;
  owner: string;
  role: "creator" | "holder";
  pool: string;
  nftMint: string;
  position: string;
  txs: readonly BuiltTx[];
  cosign: string;
  quote: ConvictionQuote;
  createdAt: string;
  expiresAt: string;
}>;

/** The longest a build waits for the signature; the bytes' own life is shorter. */
export const CONVICTION_BUILD_TTL_MS = 2 * 60 * 1000;
const ROUTE_MS = 50_000;
const FIRST_BUDGET = { confirmMs: 18_000, settleMs: 6_000 } as const;
/** The band of the price a ladder's deposit lands in: the ladder stands above the price, so a move inside it changes nothing it takes. */
const LADDER_SLIPPAGE_BPS = 100;
/** The launch pool's terms where it is the fallback: a fixed 1 % taken in the pair coin, a step of 1 %. */
const LAUNCH_POOL_TERMS = { tickSpacing: 100, feeBps: 100 } as const;
/**
 * How far a pool that is already there may price the coin from its DAMM v2 pool, in the pool's own steps: arbitrage
 * keeps two pools apart by up to both their fees (1 % and 1 % here), more than one step of 1.29 %. A new pool starts
 * within one step of the market (`buildStaticPool`).
 */
const EXISTING_POOL_STEPS = 2;
/** The most transactions one approval of a ladder holds — what `submit` takes back. */
const MAX_CONVICTION_TXS = 8;

function requestProblem(request: ConvictionRequest): string | null {
  if (!request || typeof request !== "object") return "The request names the wallet, X and the lock.";
  if (typeof request.owner !== "string" || !BASE58.test(request.owner)) return "The wallet is not an address.";
  if (!isConvictionX(request.x)) return "X is 1.25, 2 or 5.";
  if (!isConvictionLockMonths(request.lockMonths)) return "The lock is 3, 6 or 12 months.";
  if (request.amount !== undefined && (typeof request.amount !== "string" || !RAW.test(request.amount))) return "The amount is a whole number of the coin's smallest units, above zero.";
  if (request.ranges !== undefined && (!Number.isInteger(request.ranges) || request.ranges < 1 || request.ranges > CONVICTION_TERMS.maxRanges)) return `A ladder is held in 1 to ${CONVICTION_TERMS.maxRanges} ranges.`;
  return null;
}

/* -------------------------------------------------------------- the chain's facts */

type CoinFacts = Readonly<{ record: LaunchRecord; pair: LaunchPair; decimals: number; dammPool: string; dammSqrtPrice: bigint; dammPrice: number }>;

/** A whole-token price of a square-root price, as a plain decimal string — the form the venue takes. */
export function plainPriceOfSqrt(sqrtPriceX64: bigint, decimalsX: number, decimalsY: number): string {
  const SCALE = 30;
  const numerator = sqrtPriceX64 * sqrtPriceX64 * 10n ** BigInt(SCALE + Math.max(0, decimalsX - decimalsY));
  const denominator = (1n << 128n) * 10n ** BigInt(Math.max(0, decimalsY - decimalsX));
  const scaled = numerator / denominator;
  const text = scaled.toString().padStart(SCALE + 1, "0");
  const whole = text.slice(0, text.length - SCALE);
  const fraction = text.slice(text.length - SCALE).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/** A positive number as a plain decimal string, twelve significant figures — never an exponent. */
export function plainDecimal(value: number): string {
  if (!Number.isFinite(value) || value <= 0) throw new Error("A price is a positive number.");
  const digits = Math.max(0, 11 - Math.floor(Math.log10(value)));
  return value.toFixed(Math.min(100, digits)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

async function coinFacts(deps: ConvictionDeps, mint: string): Promise<CoinFacts | ConvictionFailure> {
  const record = await readLaunchRecord({ store: deps.store, connection: deps.connection, second: deps.second ?? null }, deps.network.cluster, mint);
  if (!record || record.state !== "LAUNCHED") return fail("LAUNCH_NOT_FOUND", "No Ryntra launch of this coin here.");
  let pair: LaunchPair;
  try {
    pair = launchPair(deps.network, record.preset, record.pairMint, deps.env as NodeJS.ProcessEnv);
  } catch {
    return fail("VALIDATION_ERROR", "This coin's pair is not offered for a ladder.");
  }
  if (!pair.dollar || pair.mint !== record.pairMint) return fail("VALIDATION_ERROR", "A ladder is offered for coins paired with USDC.");
  const config = await new DynamicBondingCurveClient(deps.connection, "confirmed").state.getPoolConfig(new PublicKey(record.config));
  if (!config) return fail("UNAVAILABLE", "The coin's curve was not read; nothing was built. Try again.");
  const dammConfig = DAMM_V2_MIGRATION_FEE_ADDRESS[config.migrationFeeOption];
  if (!dammConfig) return fail("CONVICTION_NOT_GRADUATED", "This coin's curve does not move to a pool.");
  const dammPool = deriveDammV2PoolAddress(dammConfig, new PublicKey(mint), new PublicKey(record.pairMint));
  const [dammInfo, mintInfo] = await deps.connection.getMultipleAccountsInfo([dammPool, new PublicKey(mint)], "confirmed");
  if (!dammInfo) return fail("CONVICTION_NOT_GRADUATED", "The coin is still on its curve: the ladder goes up once it moves to its pool.");
  if (!mintInfo || mintInfo.data.length < 45) return fail("UNAVAILABLE", "The coin's mint was not read; nothing was built. Try again.");
  const decimals = mintInfo.data[44]!;
  const state = await new CpAmm(deps.connection).fetchPoolState(dammPool);
  if (!state.tokenAMint.equals(new PublicKey(mint)) || !state.tokenBMint.equals(new PublicKey(record.pairMint))) return fail("UNAVAILABLE", "The coin's pool does not pair as its launch did.");
  const dammSqrtPrice = BigInt(state.sqrtPrice.toString());
  const dammPrice = priceOfSqrtX64(dammSqrtPrice, decimals, pair.decimals);
  if (!(dammPrice > 0)) return fail("UNAVAILABLE", "The coin's pool has no price yet.");
  return { record, pair, decimals, dammPool: dammPool.toBase58(), dammSqrtPrice, dammPrice };
}

/** The pool a ladder stands in: one that is there, or the one to make first — in a single place, the static pool before the launch pool. */
type PoolChoice = Readonly<{ kind: "static" | "launch"; address: string; existing: DlmmProPool | null }>;

async function poolFor(deps: ConvictionDeps, venue: DlmmProVenue, facts: CoinFacts, mint: string): Promise<PoolChoice | ConvictionFailure> {
  const staticAddress = venue.pools.configPoolAddress(DEFAULT_STATIC_CONFIG, mint, facts.pair.mint);
  const launchAddress = venue.pools.launchPoolAddress(mint, facts.pair.mint);
  const staticPool = await venue.pools.read(staticAddress);
  const held = (pool: DlmmProPool, kind: PoolChoice["kind"]): PoolChoice | ConvictionFailure => {
    if (pool.tokenX.mint !== mint || pool.tokenY.mint !== facts.pair.mint) return fail("CONVICTION_PRICE_APART", "This coin's DLMM Pro pool pairs the other way round; a ladder above the price cannot stand in it.");
    /* A schedule is in seconds: a pool that counts its time in slots would read the cliff as a slot. */
    if (pool.unit !== "timestamp") return fail("UNAVAILABLE", "This coin's DLMM Pro pool counts its time in slots; a lock by the calendar cannot stand in it.");
    /* A launch pool anybody may have made first, on terms of their own: one whose fee is more than the static pool's twice over is not offered. */
    if (kind === "launch" && pool.fee.baseBps > 2 * LAUNCH_POOL_TERMS.feeBps) return fail("UNAVAILABLE", "This coin's DLMM Pro pool was made by someone else with a fee above 2 %; a ladder is not offered in it.");
    const step = Math.pow(1.0001, pool.tickSpacing * EXISTING_POOL_STEPS);
    const ratio = pool.price / facts.dammPrice;
    if (!Number.isFinite(ratio) || ratio > step || ratio < 1 / step) return fail("CONVICTION_PRICE_APART", `This coin's DLMM Pro pool prices it ${((ratio - 1) * 100).toFixed(2)} % away from its main pool; a ladder goes up once the two agree.`);
    return { kind, address: pool.address, existing: pool };
  };
  /* The static pool first, made where it is not there yet; a launch pool — anybody's to take first — only where the static config is not on this cluster. */
  if (staticPool) return held(staticPool, "static");
  const config = await deps.connection.getAccountInfo(new PublicKey(DEFAULT_STATIC_CONFIG), "confirmed");
  if (config && config.owner.toBase58() === DLMM_PRO_PROGRAM) return { kind: "static", address: staticAddress, existing: null };
  const launchPool = await venue.pools.read(launchAddress);
  return launchPool ? held(launchPool, "launch") : { kind: "launch", address: launchAddress, existing: null };
}

/**
 * The same connection, with some accounts as a simulated transaction leaves them: a build of the next transaction of
 * one approval reads the pool the first one makes. Everything else is the chain's.
 */
export function overlayConnection(base: Connection, accounts: ReadonlyMap<string, AccountInfo<Buffer>>): Connection {
  const of = (key: PublicKey) => accounts.get(key.toBase58()) ?? null;
  return new Proxy(base, {
    get(target, prop) {
      if (prop === "getAccountInfo") return async (key: PublicKey, config?: unknown) => of(key) ?? target.getAccountInfo(key, config as never);
      if (prop === "getAccountInfoAndContext")
        return async (key: PublicKey, config?: unknown) => {
          const read = await target.getAccountInfoAndContext(key, config as never);
          return { ...read, value: of(key) ?? read.value };
        };
      if (prop === "getMultipleAccountsInfo")
        return async (keys: PublicKey[], config?: unknown) => {
          const read = await target.getMultipleAccountsInfo(keys, config as never);
          return keys.map((key, index) => of(key) ?? read[index] ?? null);
        };
      if (prop === "getMultipleAccountsInfoAndContext")
        return async (keys: PublicKey[], config?: unknown) => {
          const read = await target.getMultipleAccountsInfoAndContext(keys, config as never);
          return { ...read, value: keys.map((key, index) => of(key) ?? read.value[index] ?? null) };
        };
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

type SimulationAnswer = { result?: { value?: { err: unknown; logs?: string[] | null; accounts?: Array<{ data: [string, string]; owner: string; lamports: number; executable: boolean } | null> } }; error?: { message?: string } };

/** The accounts a transaction makes, as they stand after it — simulated, the wallet's signature not checked, nothing sent. */
async function simulatedAccounts(connection: Connection, wireBase64: string, addresses: readonly string[]): Promise<ReadonlyMap<string, AccountInfo<Buffer>> | string> {
  const rpc = connection as unknown as { _rpcRequest(method: string, args: unknown[]): Promise<SimulationAnswer> };
  const answer = await rpc._rpcRequest("simulateTransaction", [wireBase64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses } }]);
  const value = answer.result?.value;
  if (!value || answer.error) return `the network did not answer (${answer.error?.message ?? "no answer"})`;
  if (value.err) return `the network would refuse it (${(value.logs ?? []).filter((line) => /rror|failed|insufficient/i.test(line)).slice(-1)[0] ?? JSON.stringify(value.err)})`.slice(0, 300);
  const out = new Map<string, AccountInfo<Buffer>>();
  addresses.forEach((address, index) => {
    const account = value.accounts?.[index];
    if (account) out.set(address, { data: Buffer.from(account.data[0], "base64"), owner: new PublicKey(account.owner), lamports: account.lamports, executable: account.executable, rentEpoch: 0 });
  });
  return out;
}

const refusalWords = (error: unknown, fallback: string): ConvictionFailure => {
  if (error instanceof ConvictionRefusal) return fail(error.code === "NO_COINS" ? "CONVICTION_NO_COINS" : error.code === "BAD_PRICE" ? "CONVICTION_PRICE_APART" : "VALIDATION_ERROR", error.message);
  if (error instanceof DlmmProRefusal) {
    /* So few coins that the shape rounds them to no liquidity at all. */
    if (/non-zero liquidity/i.test(error.message)) return fail("CONVICTION_NO_COINS", "Too few coins to make a ladder of: name more.");
    if (error.code === "BALANCE_LOW") return fail("LAUNCH_BALANCE_LOW", error.message);
    if (error.code === "NOT_OPEN" || error.code === "PAUSED") return fail("UNAVAILABLE", "The pool takes no deposit now; nothing was built. Try again later.");
    if (error.code === "BAD_INPUT") return fail("VALIDATION_ERROR", error.message);
    return fail("UNAVAILABLE", `${fallback}: ${error.message}`.slice(0, 400));
  }
  return fail("UNAVAILABLE", `${fallback}; nothing was built. Try again.`);
};

/* -------------------------------------------------------------- the build, shared by the quote */

type Assembled = Readonly<{ quote: ConvictionQuote; txs: BuiltTx[]; nft: Keypair; position: string; pool: string; validUntil: string }>;

async function assemble(deps: ConvictionDeps, mint: string, request: ConvictionRequest): Promise<Assembled | ConvictionFailure> {
  if (!convictionOpenFor(deps.network, deps.env)) return fail("NOT_OPEN", "Holding coins above a price is not open here yet; nothing was built.");
  if (!BASE58.test(mint)) return fail("VALIDATION_ERROR", "The coin is not an address.");
  const problem = requestProblem(request);
  if (problem) return fail("VALIDATION_ERROR", problem);
  try {
    const facts = await coinFacts(deps, mint);
    if ("ok" in facts) return facts;
    const owner = new PublicKey(request.owner);
    const role: ConvictionQuote["role"] = request.owner === facts.record.creator ? "creator" : "holder";
    const venue = createDlmmProVenue({ connection: deps.connection, referralOwner: null });

    /* The coins: what the wallet holds of the coin, and what of it goes in. */
    const mintKey = new PublicKey(mint);
    const mintInfo = await deps.connection.getAccountInfo(mintKey, "confirmed");
    const account = await deps.connection.getAccountInfo(getAssociatedTokenAddressSync(mintKey, owner, true, mintInfo!.owner), "confirmed");
    const holds = account && account.data.length >= 72 ? Buffer.from(account.data).readBigUInt64LE(64) : 0n;
    let amount: bigint;
    if (request.amount !== undefined) amount = BigInt(request.amount);
    else if (role === "creator") amount = holds < BigInt(facts.record.firstBuyOutRaw) ? holds : BigInt(facts.record.firstBuyOutRaw);
    else return fail("VALIDATION_ERROR", "Name how many coins to hold above the price.");
    if (amount <= 0n) return fail("CONVICTION_NO_COINS", role === "creator" ? "The wallet holds none of the coins of the first purchase." : "There are no coins to put in the ladder.");
    if (amount > holds) return fail("CONVICTION_NO_COINS", `The wallet holds ${holds.toString()} of the coin's smallest units; the ladder asks for ${amount.toString()}.`);

    /* The pool: one that is there, held to the DAMM v2 price — or the one this approval makes first. */
    const choice = await poolFor(deps, venue, facts, mint);
    if ("ok" in choice) return choice;
    /* The market's price of the coin — Jupiter's, read here, never from the request: a new pool starts within one step of it, a pool that is there stands within two. */
    const usd = await (deps.market ?? jupiterUsd)([mint, facts.pair.mint]).catch(() => ({}) as Readonly<Record<string, number>>);
    const coinUsd = usd[mint];
    const pairUsd = usd[facts.pair.mint] ?? (facts.pair.dollar ? 1 : undefined);
    let market: number | null = coinUsd && pairUsd ? coinUsd / pairUsd : null;
    /* Off mainnet no market prices the coin: the stand's own pool is its market. */
    if (market === null && deps.network.cluster !== "mainnet") market = facts.dammPrice;
    const blockhash = await deps.connection.getLatestBlockhash("confirmed");
    const txs: BuiltTx[] = [];
    let feeLamports = 0;
    /* What the build makes, net of what comes back inside it; what the wallet must hold at the peak; and of the rent, the new pool's — which stays with the pool for ever. */
    let rentLamports = 0;
    let peakRentLamports = 0;
    let poolRentLamports = 0;
    let ladderVenue = venue;
    if (!choice.existing) {
      if (choice.kind === "static" && market === null) return fail("UNAVAILABLE", "The coin's market price could not be read now; nothing was built. Try again in a minute.");
      const created =
        choice.kind === "static"
          ? await venue.pools.buildStaticPool({ wallet: request.owner, tokenX: mint, tokenY: facts.pair.mint, price: plainPriceOfSqrt(facts.dammSqrtPrice, facts.decimals, facts.pair.decimals), marketPrice: plainDecimal(market!) }, { blockhash })
          : await venue.pools.buildLaunchPool(
              { wallet: request.owner, tokenX: mint, tokenY: facts.pair.mint, tickSpacing: LAUNCH_POOL_TERMS.tickSpacing, initialTickId: venue.pools.tickOfSqrtPrice(facts.dammSqrtPrice.toString()), baseFee: { kind: "fixed", bps: LAUNCH_POOL_TERMS.feeBps }, collectFee: "tokenY", opening: null },
              { blockhash },
            );
      const made = [created.pool, created.oracle, created.reserveX, created.reserveY, ...(created.bitmapExtension ? [created.bitmapExtension] : [])];
      const simulated = await simulatedAccounts(deps.connection, created.wireBase64, made);
      if (typeof simulated === "string") return fail("UNAVAILABLE", `The pool could not be made now: ${simulated}. Nothing was built.`);
      if (!simulated.get(created.pool)) return fail("UNAVAILABLE", "The pool was not read after its simulated creation; nothing was built. Try again.");
      ladderVenue = createDlmmProVenue({ connection: overlayConnection(deps.connection, simulated), referralOwner: null });
      /* No landing check by the account: a pool somebody else made at that address is not this transaction landed. */
      txs.push({ wireBase64: created.wireBase64, validUntil: String(created.validUntil), role: "POOL", makes: null, config: false });
      feeLamports += created.feeLamports;
      rentLamports += created.rentLamports - created.rentReturnedLamports;
      peakRentLamports += created.rentLamports;
      poolRentLamports += created.rentLamports - created.rentReturnedLamports;
    }
    const pool = (await ladderVenue.pools.read(choice.address, request.owner))!;
    if (!pool) return fail("UNAVAILABLE", "The pool was not read; nothing was built. Try again.");
    /* The pool's price is the main pool's: within one of its steps for the one just made, within two for one that was there. */
    const step = Math.pow(1.0001, pool.tickSpacing * (choice.existing ? EXISTING_POOL_STEPS : 1));
    const ratio = pool.price / facts.dammPrice;
    if (!(ratio <= step && ratio >= 1 / step)) return fail("CONVICTION_PRICE_APART", "The DLMM Pro pool's price stands away from the coin's main pool; nothing was built.");
    /* And one that was there, against the market's too, where it was read: two pools moved together are not the market. */
    const marketRatio = market === null ? 1 : pool.price / market;
    if (choice.existing && !(marketRatio <= step && marketRatio >= 1 / step)) return fail("CONVICTION_PRICE_APART", `This coin's DLMM Pro pool prices it ${((marketRatio - 1) * 100).toFixed(2)} % away from the market; a ladder goes up once the two agree.`);
    if (pool.unit !== "timestamp") return fail("UNAVAILABLE", "This coin's DLMM Pro pool counts its time in slots; a lock by the calendar cannot stand in it.");

    /* The ladder and its lock, against the pool's own price and clock. */
    const plan: ConvictionPlan = convictionPlan({ priceNow: pool.price, x: request.x, lockMonths: request.lockMonths, amountRaw: amount, decimals: facts.decimals, pairDecimals: facts.pair.decimals, binStepBps: pool.tickSpacing, ranges: request.ranges, lockAt: pool.at.unix });
    if (plan.minTickId <= pool.tickId) return fail("CONVICTION_PRICE_APART", "The price moved into the ladder's first range; build it again.");
    const nft = Keypair.generate();
    const opened = await ladderVenue.positions.open(
      { pool: choice.address, wallet: request.owner, nftMint: nft.publicKey.toBase58(), shape: { strategy: plan.strategy, minTickId: plan.minTickId, maxTickId: plan.maxTickId }, amountXRaw: plan.amountRaw, amountYRaw: "0", slippageBps: LADDER_SLIPPAGE_BPS, maxRanges: plan.maxRanges, vesting: convictionVestingRequest(plan.schedule, pool.at.unix) },
      { blockhash },
    );
    /* Held to the chain once more, on what was built: every range above the price, a schedule, nothing of the pair coin, no more coins than named. */
    if (!opened.vesting) return fail("UNAVAILABLE", "The ladder was built without its lock; nothing was built.");
    if (opened.shape.ranges.length === 0 || opened.shape.ranges.some((range) => range.tickLowerId <= pool.tickId)) return fail("CONVICTION_PRICE_APART", "A range of the ladder would stand at or below the price now; nothing was built.");
    if (BigInt(opened.deposit.maximumYRaw) !== 0n || BigInt(opened.deposit.maximumXRaw) > amount) return fail("UNAVAILABLE", "The ladder's deposit is not the coins named; nothing was built.");
    const positionAddress = opened.position;
    /* The coins and their lock land together, or not at all: a deposit never stands without its schedule. */
    const deposit = opened.packed.find((part) => part.roles.includes("DEPOSIT"));
    if (!deposit || !deposit.roles.includes("LOCK_VESTING")) return fail("VALIDATION_ERROR", "A ladder of this many ranges does not fit one transaction with its lock; choose fewer ranges.");
    for (const part of opened.packed) {
      txs.push({ wireBase64: part.wireBase64, validUntil: String(part.validUntil), role: part.roles.join("+"), makes: part.roles.includes("OPEN") ? { address: positionAddress, owner: DLMM_PRO_PROGRAM } : null, config: false });
      feeLamports += part.feeLamports;
    }
    if (txs.length > MAX_CONVICTION_TXS) return fail("VALIDATION_ERROR", "A ladder of this many ranges takes more transactions than one approval holds; choose fewer ranges.");
    rentLamports += opened.rentLamports - opened.rentReturnedLamports;
    peakRentLamports += opened.rentLamports;
    /* Each build was held to the wallet on its own; together they are held to it once more, at the peak of the rent they put up. */
    const lamports = await deps.connection.getBalance(owner, "confirmed");
    if (lamports < feeLamports + peakRentLamports) return fail("LAUNCH_BALANCE_LOW", `The wallet holds ${lamports} lamports; the ladder takes ${feeLamports + peakRentLamports} with its fees and the rent of what it creates.`);

    const toUsd = (tick: number) => rawPriceOfTick(tick) * 10 ** (facts.decimals - facts.pair.decimals);
    const ranges = opened.shape.ranges.map((range) => ({ tickLowerId: range.tickLowerId, tickUpperId: range.tickUpperId, weight: range.weight, priceLowerUsd: toUsd(range.tickLowerId), priceUpperUsd: toUsd(range.tickUpperId) }));
    const floorPriceUsd = Math.min(...ranges.map((range) => range.priceLowerUsd));
    const topPriceUsd = Math.max(...ranges.map((range) => range.priceUpperUsd));
    const cliffAt = new Date((pool.at.unix + plan.schedule.cliffSeconds) * 1000);
    const endsAt = new Date((pool.at.unix + plan.schedule.totalSeconds) * 1000);
    const quote: ConvictionQuote = {
      ok: true,
      role,
      pool: { kind: choice.kind, address: choice.address, exists: choice.existing !== null },
      priceNowUsd: pool.price,
      floorPriceUsd,
      topPriceUsd,
      ranges,
      amountRaw: plan.amountRaw,
      coin: { symbol: facts.record.symbol, decimals: facts.decimals },
      rentLamports,
      feeLamports,
      schedule: { cliffAt: cliffAt.toISOString(), parts: plan.schedule.periods, periodSeconds: plan.schedule.periodSeconds, endsAt: endsAt.toISOString() },
      line: convictionLine({ floorPrice: floorPriceUsd, dollar: true, endsAt, rentLamports, feeLamports, poolRentLamports }),
    };
    return { quote, txs, nft, position: positionAddress, pool: choice.address, validUntil: txs[0]!.validUntil };
  } catch (error) {
    return refusalWords(error, "The ladder was not built");
  }
}

/** What the ladder would be, and what it costs — nothing kept, nothing to sign. */
export async function quoteConviction(deps: ConvictionDeps, mint: string, request: ConvictionRequest): Promise<ConvictionQuote | ConvictionFailure> {
  const assembled = await assemble(deps, mint, request);
  return "quote" in assembled ? assembled.quote : assembled;
}

/** The ladder as unsigned transactions the wallet signs at once — the pool's first where it is new. */
export async function buildConviction(deps: ConvictionDeps, mint: string, request: ConvictionRequest): Promise<ConvictionBuild | ConvictionFailure> {
  if (!convictionOpenFor(deps.network, deps.env)) return fail("NOT_OPEN", "Holding coins above a price is not open here yet; nothing was built.");
  if (!ticketKeyConfigured(deps.env)) return fail("LAUNCH_PAUSED", "Building is paused; nothing was built.");
  const assembled = await assemble(deps, mint, request);
  if (!("quote" in assembled)) return assembled;
  const cosign = sealCosigners([{ index: 0, key: assembled.nft }], deps.env);
  if (!cosign) return fail("LAUNCH_PAUSED", "Building is paused; nothing was built.");
  await sweep(deps).catch(() => undefined);
  const windows = await readBuildWindows(web3ChainReader(deps.connection), assembled.validUntil, { transactions: assembled.txs.length, capMs: CONVICTION_BUILD_TTL_MS });
  const now = deps.now();
  const record: ConvictionBuildRecord = {
    id: randomBytes(16).toString("hex"),
    cluster: deps.network.cluster,
    mint,
    owner: request.owner,
    role: assembled.quote.role,
    pool: assembled.pool,
    nftMint: assembled.nft.publicKey.toBase58(),
    position: assembled.position,
    txs: assembled.txs,
    cosign,
    quote: assembled.quote,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + Math.max(0, windows.lifeMs - NEXT_TRANSACTION_MARGIN_MS * (assembled.txs.length - 1))).toISOString(),
  };
  await deps.store.collection<ConvictionBuildRecord>(CONVICTION_COLLECTIONS.builds).insertIfAbsent(buildKey(record.cluster, record.id), record);
  return {
    ...assembled.quote,
    buildId: record.id,
    unsignedWireBase64: assembled.txs.map((tx) => tx.wireBase64),
    expiresAt: record.expiresAt,
    position: record.position,
    nftMint: record.nftMint,
    /* The last of them to die: until then one may still land. */
    lastValidBlockHeight: Math.max(...assembled.txs.map((tx) => Number(tx.validUntil))),
  };
}

async function sweep(deps: ConvictionDeps): Promise<void> {
  const stale = deps.now().getTime() - 60 * 60 * 1000;
  const builds = deps.store.collection<ConvictionBuildRecord>(CONVICTION_COLLECTIONS.builds);
  for (const build of await builds.valuesWithPrefix(`${deps.network.cluster}:`)) if (Date.parse(build.expiresAt) < stale) await builds.delete(buildKey(build.cluster, build.id));
}

/* -------------------------------------------------------------- the send */

export type ConvictionSubmitted = Readonly<{
  ok: true;
  /** CONFIRMED — every transaction is on chain; PENDING — sent and not answered in time: read the coin before building again; FAILED — a transaction did not land, and those after it were not sent. */
  state: "CONFIRMED" | "PENDING" | "FAILED";
  signatures: readonly string[];
  reason?: string;
}>;

const sendableOf = (tx: VersionedTransaction): Sendable => ({ serialize: () => tx.serialize(), signatures: tx.signatures.map((signature) => ({ signature })), recentBlockhash: tx.message.recentBlockhash });

/** The program's error number in a refusal's text, where it names one. */
const programErrorOf = (text: string | null): number | null => {
  const match = /custom program error: 0x([0-9a-f]+)/i.exec(text ?? "") ?? /"Custom":(\d+)/.exec(text ?? "");
  if (!match) return null;
  return match[0].startsWith("custom") ? parseInt(match[1]!, 16) : Number(match[1]);
};

export async function submitConviction(deps: ConvictionDeps, input: Readonly<{ buildId: string; owner: string; signedWireBase64: readonly string[]; /** The coin the route names; absent — the build's. */ mint?: string }>): Promise<ConvictionSubmitted | ConvictionFailure> {
  if (!convictionOpenFor(deps.network, deps.env)) return fail("NOT_OPEN", "Holding coins above a price is not open here yet; nothing was sent.");
  const deadline = deps.now().getTime() + ROUTE_MS;
  if (typeof input?.buildId !== "string" || !/^[0-9a-f]{32}$/.test(input.buildId)) return fail("VALIDATION_ERROR", "The build is not one of these.");
  const build = await deps.store.collection<ConvictionBuildRecord>(CONVICTION_COLLECTIONS.builds).get(buildKey(deps.network.cluster, input.buildId));
  if (!build || build.cluster !== deps.network.cluster || (input.mint !== undefined && build.mint !== input.mint)) return fail("LAUNCH_NOT_FOUND", "This ladder was not built here.");
  if (build.owner !== input.owner) return fail("WALLET_MISMATCH", "This ladder was built for another wallet.");
  if (Date.parse(build.expiresAt) < deps.now().getTime()) return fail("LAUNCH_BUILD_EXPIRED", "The ladder waited too long for the signature; build it again.");
  if (!Array.isArray(input.signedWireBase64) || input.signedWireBase64.length !== build.txs.length) return fail("LAUNCH_SIGNED_OTHER_BYTES", "The wallet did not sign every transaction of the ladder.");
  const sealed = openCosigners(build.cosign, deps.env);
  if (!sealed) return fail("LAUNCH_BUILD_EXPIRED", "The ladder can no longer be signed; build it again.");
  const keys = sealed.map((cosigner) => cosigner.key);
  const txs: VersionedTransaction[] = [];
  for (const [index, built] of build.txs.entries()) {
    const signed = await signedAsBuilt(input.signedWireBase64[index]!, built, build.owner, keys, null);
    if ("ok" in signed) return { ok: false, code: signed.code, message: signed.message.replace("creator", "wallet") };
    txs.push(signed);
  }
  const sends = deps.store.collection<Readonly<{ cluster: string; id: string; at: string }>>(CONVICTION_COLLECTIONS.sends);
  if (!(await sends.insertIfAbsent(buildKey(build.cluster, build.id), { cluster: build.cluster, id: build.id, at: deps.now().toISOString() }))) return fail("LAUNCH_BUILD_USED", "This ladder was already sent.");
  /* Remembered before the first send: a ladder the network has not answered for yet is still found — the read counts it only from the chain. */
  const remembered: ConvictionPositionRecord = { cluster: build.cluster, mint: build.mint, owner: build.owner, role: build.role, pool: build.pool, nftMint: build.nftMint, position: build.position, signature: null, at: deps.now().toISOString() };
  await rememberConviction(deps.store, remembered);

  let state: ConvictionSubmitted["state"] = "CONFIRMED";
  let reason: string | undefined;
  const signatures: string[] = [];
  for (const [index, tx] of txs.entries()) {
    const built = build.txs[index]!;
    const budget = index === 0 ? (deps.sendBudget ?? FIRST_BUDGET) : (deps.sendBudget ?? budgetLeft(deadline, deps.now().getTime()));
    if (!budget) {
      state = "PENDING";
      reason = "Not every transaction was sent in time; read the coin before building again.";
      break;
    }
    const sent: Sent = await sendOnce(deps.connection, sendableOf(tx), Number(built.validUntil), deps.now, { ...budget, deadline }, {
      second: deps.second,
      ...(built.makes ? { landed: (minSlot: number | null, cap: () => number) => accountOnChain([deps.connection, deps.second], built.makes!.address, [built.makes!.owner], minSlot, cap) } : {}),
    });
    if (sent.outcome === "CONFIRMED" || sent.outcome === "UNKNOWN") signatures.push(sent.signature);
    if (sent.outcome === "CONFIRMED") continue;
    if (sent.outcome === "UNKNOWN") {
      state = "PENDING";
      reason = "The network has not answered yet; read the coin before building again.";
    } else {
      state = "FAILED";
      const code = programErrorOf(sent.detail ?? sent.reason);
      const words = ((built.role.includes("LOCK_VESTING") && code !== null ? vestingFailureWords(code) : null) ?? sent.reason ?? "The network refused it.").slice(0, 240);
      /* What landed before it is said: a pool made stays, and the next build finds it. */
      reason = index > 0 ? `${index} of ${txs.length} landed (${build.txs.slice(0, index).map((tx) => tx.role).join(", ")}); then: ${words}` : words;
    }
    break;
  }
  const openAt = build.txs.findIndex((tx) => tx.role.includes("OPEN"));
  /* The opening landed or may have: the record says where to look. It never was: the record goes — nobody's ladder is pushed out by sends that did not land. */
  if (openAt >= 0 && signatures[openAt]) await rememberConviction(deps.store, { ...remembered, signature: signatures[openAt]! });
  else await forgetConviction(deps.store, remembered);
  return { ok: true, state, signatures, ...(reason ? { reason } : {}) };
}

/* -------------------------------------------------------------- the read */

export type ConvictionView = Readonly<{
  owner: string;
  floorPriceUsd: number;
  lockedUntil: string;
  nextReleaseAt: string | null;
  coinsInLadderRaw: string;
  ladderShareOfFirstBuyBps: number | null;
  schedule: ConvictionScheduleView;
}>;

export type ConvictionPositionView = ConvictionView & Readonly<{ role: "creator" | "holder"; position: string; nftMint: string; pool: string }>;

export type ConvictionRead = Readonly<{
  mint: string;
  /** The creator's ladder; null — none, it is empty, or its NFT is in another wallet. */
  creator: ConvictionView | null;
  /** «Тримаю й вірю»: the other holders' ladders as the chain shows them. */
  holders: Readonly<{ count: number; coinsRaw: string; lowestFloorPriceUsd: number | null }>;
  positions: readonly ConvictionPositionView[];
  /** Every remembered ladder and the coin were read now; false — an absent ladder is not proof it is not there. */
  complete: boolean;
  /** The chain's confirmed block height at the read; null when it was not read. */
  blockHeight: number | null;
  observedAt: string;
}>;

/** The most remembered ladders one read looks at, newest first. */
export const CONVICTION_READ_LIMIT = 60;
/** The creator's own ladders one read looks at, newest first. */
export const CONVICTION_CREATOR_LIMIT = 8;
/** How many ladders are read at once. */
const CONVICTION_READ_BATCH = 8;
/** How long the coin's read waits for the creator's line. */
export const CONVICTION_LINE_MS = 4_000;

export type ConvictionReadDeps = Pick<ConvictionDeps, "network" | "connection" | "store" | "now" | "second">;

/** One remembered ladder as the chain shows it — or null where it does not stand: no NFT in the wallet, nothing in it, no schedule. */
async function positionOnChain(venue: DlmmProVenue, connection: Connection, record: ConvictionPositionRecord, facts: Readonly<{ decimals: number; pairDecimals: number; firstBuyOutRaw: string; creator: string }>): Promise<ConvictionPositionView | null> {
  const nft = new PublicKey(record.nftMint);
  const [nftAccount, positionAccount] = await connection.getMultipleAccountsInfo([findNftAccount(nft, new PublicKey(record.holder ?? record.owner)), derivePosition(nft, new PublicKey(DLMM_PRO_PROGRAM))], "confirmed");
  if (!positionAccount || !nftAccount || nftAccount.data.length < 72 || Buffer.from(nftAccount.data).readBigUInt64LE(64) !== 1n) return null;
  const view = await venue.positions.read({ pool: record.pool, nftMint: record.nftMint });
  const live = view.slots.filter((slot) => BigInt(slot.liquidity) > 0n);
  const vesting = view.vesting;
  if (live.length === 0 || !vesting || !vesting.endsAt || !vesting.cliffAt) return null;
  const floorTick = Math.min(...live.map((slot) => slot.tickLowerId));
  /* At the ladder's floor the whole position is coins: what it holds, whatever has traded since. */
  const worth = await venue.positions.worthAtPrice({ pool: record.pool, nftMint: record.nftMint, sqrtPriceX64: getSqrtPriceFromTickId(floorTick).toString() });
  const firstBuy = BigInt(facts.firstBuyOutRaw);
  const coins = BigInt(worth.xRaw);
  return {
    role: record.owner === facts.creator ? "creator" : "holder",
    owner: record.owner,
    position: view.position,
    nftMint: record.nftMint,
    pool: record.pool,
    floorPriceUsd: rawPriceOfTick(floorTick) * 10 ** (facts.decimals - facts.pairDecimals),
    lockedUntil: vesting.endsAt,
    nextReleaseAt: vesting.nextReleaseAt,
    coinsInLadderRaw: coins.toString(),
    ladderShareOfFirstBuyBps: record.owner === facts.creator && firstBuy > 0n ? Number(((coins > firstBuy ? firstBuy : coins) * 10_000n) / firstBuy) : null,
    schedule: { cliffAt: vesting.cliffAt, parts: vesting.numberOfPeriod, periodSeconds: vesting.periodFrequency, endsAt: vesting.endsAt },
  };
}

/** The chain's confirmed block height, as `blockhash-life` reads it; null where it was not read or is no height. */
async function chainHeight(connection: Connection, timeoutMs = 8_000): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The endpoint did not answer in time.")), timeoutMs);
    });
    const epoch = await Promise.race([connection.getEpochInfo("confirmed"), late]);
    const height = epoch.blockHeight;
    return typeof height === "number" && Number.isSafeInteger(height) && height >= 0 && height < epoch.absoluteSlot ? height : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The coin's ladders as the chain shows them: the creator's line, and «Тримаю й вірю» — how many hold above a price, and how much. */
export async function readConviction(
  deps: ConvictionReadDeps,
  mint: string,
  known: Pick<LaunchRecord, "creator" | "firstBuyOutRaw" | "pairMint" | "preset"> | null = null,
  /** `creator` — the creator's ladders alone, as the coin's own read needs them. */
  only: "all" | "creator" = "all",
): Promise<ConvictionRead | null> {
  const record = known ?? (await readLaunchRecord({ store: deps.store, connection: deps.connection, second: deps.second ?? null }, deps.network.cluster, mint));
  if (!record) return null;
  /*
   * The height first — before the records, so a send that lands between them is never read as past its bytes' height
   * and absent — and only for the whole read (the coin's own line needs none). As `blockhash-life` reads it: the epoch's
   * `blockHeight`, never `getBlockHeight` (one public endpoint answers its slot there); a height not below the slot is no
   * height.
   */
  const blockHeight = only === "all" ? await chainHeight(deps.connection) : null;
  const collection = deps.store.collection<ConvictionPositionRecord>(CONVICTION_COLLECTIONS.positions);
  const newest = (entries: readonly ConvictionPositionRecord[]) => entries.filter((entry) => entry.mint === mint).sort((a, b) => b.at.localeCompare(a.at));
  /* The creator's own ladders are read apart: no number of others' records pushes them out of the window. */
  const creatorsAll = newest(await collection.valuesWithPrefix(`${deps.network.cluster}:${mint}:${record.creator}:`));
  const othersAll = only === "creator" ? [] : newest(await collection.valuesWithPrefix(`${deps.network.cluster}:${mint}:`)).filter((entry) => entry.owner !== record.creator);
  const creatorsOwn = creatorsAll.slice(0, CONVICTION_CREATOR_LIMIT);
  const others = othersAll.slice(0, CONVICTION_READ_LIMIT);
  const remembered = [...creatorsOwn, ...others];
  /* A window that left records out is not a whole read: an absent ladder may be one of them. */
  const windowWhole = creatorsOwn.length === creatorsAll.length && others.length === othersAll.length;
  const empty = (complete: boolean): ConvictionRead => ({ mint, creator: null, holders: { count: 0, coinsRaw: "0", lowestFloorPriceUsd: null }, positions: [], complete, blockHeight, observedAt: deps.now().toISOString() });
  if (remembered.length === 0) return empty(true);
  const [mintInfo, pairInfo] = await deps.connection.getMultipleAccountsInfo([new PublicKey(mint), new PublicKey(record.pairMint)], "confirmed");
  if (!mintInfo || !pairInfo || mintInfo.data.length < 45 || pairInfo.data.length < 45) return empty(false);
  const facts = { decimals: mintInfo.data[44]!, pairDecimals: pairInfo.data[44]!, firstBuyOutRaw: record.firstBuyOutRaw, creator: record.creator };
  const venue = createDlmmProVenue({ connection: deps.connection, referralOwner: null });
  /* A few at a time: a coin with many ladders is read in batches, not one call after another. */
  const positions: ConvictionPositionView[] = [];
  /* A ladder that could not be read now is not a ladder that is not there: the read says it is not complete. */
  let complete = windowWhole;
  for (let at = 0; at < remembered.length; at += CONVICTION_READ_BATCH) {
    const views = await Promise.all(
      remembered.slice(at, at + CONVICTION_READ_BATCH).map((entry) =>
        positionOnChain(venue, deps.connection, entry, facts).catch(() => {
          complete = false;
          return null;
        }),
      ),
    );
    for (const view of views) if (view) positions.push(view);
  }
  const mine = positions.filter((entry) => entry.role === "creator").sort((a, b) => (BigInt(b.coinsInLadderRaw) > BigInt(a.coinsInLadderRaw) ? 1 : BigInt(b.coinsInLadderRaw) < BigInt(a.coinsInLadderRaw) ? -1 : 0))[0] ?? null;
  const holders = positions.filter((entry) => entry.role === "holder");
  const creator: ConvictionView | null = mine ? { owner: mine.owner, floorPriceUsd: mine.floorPriceUsd, lockedUntil: mine.lockedUntil, nextReleaseAt: mine.nextReleaseAt, coinsInLadderRaw: mine.coinsInLadderRaw, ladderShareOfFirstBuyBps: mine.ladderShareOfFirstBuyBps, schedule: mine.schedule } : null;
  return {
    mint,
    creator,
    holders: { count: new Set(holders.map((entry) => entry.owner)).size, coinsRaw: holders.reduce((sum, entry) => sum + BigInt(entry.coinsInLadderRaw), 0n).toString(), lowestFloorPriceUsd: holders.length ? Math.min(...holders.map((entry) => entry.floorPriceUsd)) : null },
    positions,
    complete,
    blockHeight,
    observedAt: deps.now().toISOString(),
  };
}

/** The creator's line for the coin's own read (`GET /api/v1/launch/{mint}`): null where there is none, or the chain was not read. */
export async function readConvictionLine(deps: ConvictionReadDeps, record: Pick<LaunchRecord, "token" | "creator" | "firstBuyOutRaw" | "pairMint" | "preset">, budgetMs = CONVICTION_LINE_MS): Promise<ConvictionView | null> {
  /* The coin's read waits for the line no longer than its budget: not read in time, said as nothing. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
  });
  const read = await Promise.race([readConviction(deps, record.token, record, "creator").catch(() => null), late]);
  clearTimeout(timer);
  return read?.creator ?? null;
}
