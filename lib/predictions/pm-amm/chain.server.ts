/**
 * pm-AMM on mainnet, read: the markets, one market, a wallet's balances, and the one question the adapter asks of a
 * transaction before a wallet sees it — what would it do, run now (a simulation without a signature).
 *
 * One web3.js connection per process on the configured mainnet endpoint. The list of markets walks the program's
 * accounts (`getProgramAccounts`, filtered to the current `Market` layout); an endpoint that declines the scan is
 * followed by the scan endpoint the rest of Ryntra uses. Nothing here signs or sends.
 */

import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";

import { resolveEndpoint } from "../../solana/rpc.ts";
import { GROUP_ACCOUNT_SIZE, GROUP_DISCRIMINATOR, MARKET_ACCOUNT_SIZE, MARKET_DISCRIMINATOR, PM_AMM_PROGRAM_ID } from "./constants.ts";
import { base58 } from "./base58.ts";
import { tokenAmount } from "./effects.ts";
import { creationMemoIn } from "./ix.ts";
import { decodeGroup, decodeLpPosition, decodeMarket, LP_POSITION_DISCRIMINATOR, LP_POSITION_SIZE, lpPositionAddress, marketKeys, metadataAddress, type GroupState, type LpPositionState, type MarketState } from "./market.ts";

const SCAN_ENV = "RYNTRA_SOLANA_RPC_MAINNET_SCAN";
const PUBLIC_SCAN = "https://api.mainnet-beta.solana.com";

let cached: { url: string; connection: Connection } | null = null;
let scanCached: { url: string; connection: Connection } | null = null;

export function pmAmmConnection(): Connection {
  const url = resolveEndpoint("mainnet");
  if (!cached || cached.url !== url) cached = { url, connection: new Connection(url, { commitment: "confirmed", disableRetryOnRateLimit: true }) };
  return cached.connection;
}

function scanConnection(): Connection {
  const url = process.env[SCAN_ENV]?.trim() || PUBLIC_SCAN;
  if (!scanCached || scanCached.url !== url) scanCached = { url, connection: new Connection(url, { commitment: "confirmed", disableRetryOnRateLimit: true }) };
  return scanCached.connection;
}

type Memcmp = Readonly<{ offset: number; bytes: string }>;

/** The program's accounts of one kind — by size and discriminator, and any further bytes; a declined scan goes to the scan endpoint. */
async function scan(size: number, discriminator: readonly number[], more: readonly Memcmp[], connection: Connection) {
  const filters = [{ dataSize: size }, { memcmp: { offset: 0, bytes: base58(Uint8Array.from(discriminator)) } }, ...more.map((memcmp) => ({ memcmp }))];
  const program = new PublicKey(PM_AMM_PROGRAM_ID);
  try {
    return await connection.getProgramAccounts(program, { filters, commitment: "confirmed" });
  } catch {
    return await scanConnection().getProgramAccounts(program, { filters, commitment: "confirmed" });
  }
}

const MARKETS_TTL_MS = 15_000;
let marketsCache: { at: number; markets: readonly MarketState[] } | null = null;

/** Every market of the current layout, newest first; held for fifteen seconds. */
export async function readMarkets(connection: Connection = pmAmmConnection()): Promise<readonly MarketState[]> {
  if (marketsCache && Date.now() - marketsCache.at < MARKETS_TTL_MS) return marketsCache.markets;
  const accounts = await scan(MARKET_ACCOUNT_SIZE, MARKET_DISCRIMINATOR, [], connection);
  const markets = accounts
    .map((row) => decodeMarket(row.pubkey.toBase58(), row.account.data))
    .filter((m): m is MarketState => m !== null)
    .sort((a, b) => b.startTs - a.startTs);
  marketsCache = { at: Date.now(), markets };
  return markets;
}

export async function readMarket(address: string, connection: Connection = pmAmmConnection()): Promise<MarketState | null> {
  const info = await connection.getAccountInfo(new PublicKey(address), "confirmed");
  if (!info || info.owner.toBase58() !== PM_AMM_PROGRAM_ID) return null;
  return decodeMarket(address, info.data);
}

/** One wallet's LP position on one market; null when it has none. */
export async function readLpPosition(market: string, owner: string, connection: Connection = pmAmmConnection()): Promise<LpPositionState | null> {
  const info = await connection.getAccountInfo(new PublicKey(lpPositionAddress(market, owner)), "confirmed");
  if (!info || info.owner.toBase58() !== PM_AMM_PROGRAM_ID) return null;
  return decodeLpPosition(info.data);
}

/** Every LP position of the program, or — with `owner` — one wallet's. A scan each time: screens read `readAllLpPositions`. */
export async function readLpPositions(owner: string | null = null, connection: Connection = pmAmmConnection()): Promise<readonly LpPositionState[]> {
  const accounts = await scan(LP_POSITION_SIZE, LP_POSITION_DISCRIMINATOR, owner ? [{ offset: 8, bytes: owner }] : [], connection);
  return accounts.map((row) => decodeLpPosition(row.account.data)).filter((p): p is LpPositionState => p !== null);
}

const SCAN_TTL_MS = 15_000;

/** One scan held for fifteen seconds, with one read in flight at a time: whoever asks meanwhile shares it. */
function held<T>(read: () => Promise<T>): () => Promise<T> {
  let cache: { at: number; value: T } | null = null;
  let flight: Promise<T> | null = null;
  return async () => {
    if (cache && Date.now() - cache.at < SCAN_TTL_MS) return cache.value;
    flight ??= read()
      .then((value) => {
        cache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        flight = null;
      });
    return flight;
  };
}

/** Every LP position of the program, shared by every screen that reads them: one scan in fifteen seconds. */
export const readAllLpPositions: () => Promise<readonly LpPositionState[]> = held(() => readLpPositions());

/** Every group of the program: an event of several outcomes, each outcome a market of its own. One scan in fifteen seconds. */
export const readGroups: () => Promise<readonly GroupState[]> = held(async () => {
  const accounts = await scan(GROUP_ACCOUNT_SIZE, GROUP_DISCRIMINATOR, [], pmAmmConnection());
  return accounts.map((row) => decodeGroup(row.pubkey.toBase58(), row.account.data)).filter((g): g is GroupState => g !== null);
});

/** One group as the chain holds it now; null when the address is not one. */
export async function readGroup(address: string, connection: Connection = pmAmmConnection()): Promise<GroupState | null> {
  const info = await connection.getAccountInfo(new PublicKey(address), "confirmed");
  if (!info || info.owner.toBase58() !== PM_AMM_PROGRAM_ID) return null;
  return decodeGroup(address, info.data);
}

/**
 * The memo of a market's creation — the rule and the source its creator wrote, if any. The creation is found by the
 * metadata account of the market's «Yes» token: the creation makes it and nothing writes to it again, so its one
 * signature is the creation's. `read: false` when that cannot be told — the endpoint keeps no such history, or the
 * account has more signatures than a creation leaves; then nothing is said about a memo rather than «none».
 */
export async function readCreationMemo(market: string, connection: Connection = pmAmmConnection()): Promise<Readonly<{ read: boolean; memo: string | null }>> {
  const metadata = new PublicKey(metadataAddress(marketKeys(market).yesMint));
  const signatures = await connection.getSignaturesForAddress(metadata, { limit: 5 }, "confirmed");
  if (signatures.length === 0 || signatures.length === 5) return { read: false, memo: null };
  const tx = await connection.getTransaction(signatures[signatures.length - 1]!.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx || tx.meta?.err) return { read: false, memo: null };
  const message = tx.transaction.message;
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  return { read: true, memo: creationMemoIn(keys, message.compiledInstructions, market) };
}

/** A classic SPL mint as the chain holds it: its decimals and supply; null when the address is not one. */
export async function readMint(mint: string, connection: Connection = pmAmmConnection()): Promise<Readonly<{ decimals: number; supply: bigint }> | null> {
  const info = await connection.getAccountInfo(new PublicKey(mint), "confirmed");
  if (!info || info.owner.toBase58() !== "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" || info.data.length !== 82) return null;
  return { decimals: info.data[44], supply: info.data.readBigUInt64LE(36) };
}

/** The supply of each classic SPL mint (null — no such mint), in reads of a hundred. */
export async function readSupplies(mints: readonly string[], connection: Connection = pmAmmConnection()): Promise<readonly (bigint | null)[]> {
  const out: (bigint | null)[] = [];
  for (let i = 0; i < mints.length; i += 100) {
    const infos = await connection.getMultipleAccountsInfo(mints.slice(i, i + 100).map((m) => new PublicKey(m)), "confirmed");
    for (const info of infos) out.push(info && info.data.length === 82 ? info.data.readBigUInt64LE(36) : null);
  }
  return out;
}

/** Raw balances of token accounts (null — no account), in one read. */
export async function readTokenBalances(addresses: readonly string[], connection: Connection = pmAmmConnection()): Promise<readonly (bigint | null)[]> {
  const infos = await connection.getMultipleAccountsInfo(addresses.map((a) => new PublicKey(a)), "confirmed");
  return infos.map((info) => tokenAmount(info?.data ?? null));
}

/**
 * What each market's vault holds now, raw collateral, by the market's address — the vaults read a hundred at a time. A
 * read that fails leaves its markets out: a card then shows no figure rather than a wrong one.
 */
export async function readVaults(markets: readonly Pick<MarketState, "address" | "vault">[], connection: Connection = pmAmmConnection()): Promise<ReadonlyMap<string, bigint>> {
  const held = new Map<string, bigint>();
  for (let at = 0; at < markets.length; at += 100) {
    const part = markets.slice(at, at + 100);
    const balances = await readTokenBalances(part.map((m) => m.vault), connection).catch(() => null);
    balances?.forEach((raw, i) => {
      if (raw !== null) held.set(part[i]!.address, raw);
    });
  }
  return held;
}

/** Whether each account exists. */
export async function accountsExist(addresses: readonly string[], connection: Connection = pmAmmConnection()): Promise<readonly boolean[]> {
  const infos = await connection.getMultipleAccountsInfo(addresses.map((a) => new PublicKey(a)), "confirmed");
  return infos.map((info) => info !== null);
}

export async function lamportsOf(address: string, connection: Connection = pmAmmConnection()): Promise<number> {
  return connection.getBalance(new PublicKey(address), "confirmed");
}

export type Simulation = Readonly<{
  ok: boolean;
  error: string | null;
  logs: readonly string[];
  unitsConsumed: number | null;
  /** Post-state token balances of the `watch` accounts, in order (null — no account after the run). */
  balances: readonly (bigint | null)[];
  /** Post-state lamports of the `watch` accounts, in order (0 — no account after the run). */
  lamports: readonly number[];
}>;

/**
 * Runs the exact bytes against mainnet now, without a signature and without sending: the signer's real balances,
 * the program as deployed. `watch` — token accounts whose balances after the run are returned.
 */
export async function simulate(bytes: Uint8Array, watch: readonly string[], connection: Connection = pmAmmConnection()): Promise<Simulation> {
  const tx = VersionedTransaction.deserialize(bytes);
  const { value } = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: [...watch] },
  });
  const balances = (value.accounts ?? []).map((account) => {
    if (!account) return null;
    const raw = Array.isArray(account.data) ? account.data[0] : null;
    return typeof raw === "string" ? tokenAmount(Buffer.from(raw, "base64")) : null;
  });
  const lamports = (value.accounts ?? []).map((account) => account?.lamports ?? 0);
  return {
    ok: value.err === null,
    error: value.err === null ? null : JSON.stringify(value.err),
    logs: value.logs ?? [],
    unitsConsumed: typeof value.unitsConsumed === "number" ? value.unitsConsumed : null,
    balances,
    lamports,
  };
}

export async function latestBlockhash(connection: Connection = pmAmmConnection()): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: number }>> {
  return connection.getLatestBlockhash("confirmed");
}
