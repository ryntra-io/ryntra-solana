/**
 * Pari on mainnet, read: one vault, every vault, a wallet's positions, what a vault's creation wrote down, who launched
 * its market and what that cost them, and a run of exact bytes without a signature that returns the accounts it
 * touched as they are after it. Nothing here signs or sends. Every scan is shared and kept a few seconds; what a
 * creation or a launch wrote never changes and is kept for good, and an answer that could not be told is kept for ten
 * minutes, so no page view costs more than a handful of reads.
 */

import { Connection, PublicKey, VersionedTransaction, type GetProgramAccountsFilter } from "@solana/web3.js";

import { getTransactionAnyVersion } from "../../../solana/v1-tx.ts";
import { ruleOnChain } from "../../rule/hash.ts";
import { readMemo } from "../../rule/rule.ts";
import { base58 } from "../base58.ts";
import { pmAmmConnection } from "../chain.server.ts";
import { MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID, SYSTEM_PROGRAM_ID } from "../constants.ts";
import { BET_POSITION_DISCRIMINATOR, BET_POSITION_SIZE, BET_VAULT_DISCRIMINATOR, BET_VAULT_SIZE } from "./constants.ts";
import { readInitializeBetVault, readLaunchBetVault } from "./ix.ts";
import { betPositionAddress, decodeBetPosition, decodeBetVault, vaultAddressHolds, type BetPositionState, type BetVaultState } from "./vault.ts";
import { NO_ORIGIN, type PariLaunch, type PariOrigin } from "./view.ts";

const SCAN_ENV = "RYNTRA_SOLANA_RPC_MAINNET_SCAN";
const PUBLIC_SCAN = "https://api.mainnet-beta.solana.com";

let scanCached: { url: string; connection: Connection } | null = null;
function scanConnection(): Connection {
  const url = process.env[SCAN_ENV]?.trim() || PUBLIC_SCAN;
  if (!scanCached || scanCached.url !== url) scanCached = { url, connection: new Connection(url, { commitment: "confirmed", disableRetryOnRateLimit: true }) };
  return scanCached.connection;
}

async function scan(size: number, discriminator: readonly number[], more: readonly Readonly<{ offset: number; bytes: string }>[], connection: Connection) {
  const filters: GetProgramAccountsFilter[] = [{ dataSize: size }, { memcmp: { offset: 0, bytes: base58(Uint8Array.from(discriminator)) } }, ...more.map((memcmp) => ({ memcmp }))];
  const program = new PublicKey(PM_AMM_PROGRAM_ID);
  try {
    return await connection.getProgramAccounts(program, { filters, commitment: "confirmed" });
  } catch {
    return await scanConnection().getProgramAccounts(program, { filters, commitment: "confirmed" });
  }
}

/** A vault as the chain holds it; null when the address is not one, or its own id does not derive it. */
export async function readBetVault(address: string, connection: Connection = pmAmmConnection()): Promise<BetVaultState | null> {
  const info = await connection.getAccountInfo(new PublicKey(address), "confirmed");
  if (!info || info.owner.toBase58() !== PM_AMM_PROGRAM_ID) return null;
  const vault = decodeBetVault(address, info.data);
  return vault && vaultAddressHolds(vault) ? vault : null;
}

/** A wallet's position in a vault; null when it has none. */
export async function readBetPosition(vault: string, owner: string, connection: Connection = pmAmmConnection()): Promise<BetPositionState | null> {
  const address = betPositionAddress(vault, owner);
  const info = await connection.getAccountInfo(new PublicKey(address), "confirmed");
  if (!info || info.owner.toBase58() !== PM_AMM_PROGRAM_ID) return null;
  const position = decodeBetPosition(address, info.data);
  return position && position.vault === vault && position.owner === owner ? position : null;
}

const VAULTS_TTL_MS = 15_000;
let vaultsCache: { at: number; vaults: readonly BetVaultState[] } | null = null;
let vaultsFlight: Promise<readonly BetVaultState[]> | null = null;

/** Every vault of the program, the latest collection first; one scan in fifteen seconds, shared by whoever asks. */
export async function readBetVaults(connection: Connection = pmAmmConnection()): Promise<readonly BetVaultState[]> {
  if (vaultsCache && Date.now() - vaultsCache.at < VAULTS_TTL_MS) return vaultsCache.vaults;
  vaultsFlight ??= scan(BET_VAULT_SIZE, BET_VAULT_DISCRIMINATOR, [], connection)
    .then((rows) => {
      const vaults = rows
        .map((row) => decodeBetVault(row.pubkey.toBase58(), row.account.data))
        .filter((v): v is BetVaultState => v !== null && vaultAddressHolds(v))
        .sort((a, b) => b.commitEndTs - a.commitEndTs);
      vaultsCache = { at: Date.now(), vaults };
      return vaults;
    })
    .finally(() => {
      vaultsFlight = null;
    });
  return vaultsFlight;
}

/**
 * A small keep of answers by key: each kept `ttl` ms — or for as long as `ttl(answer)` says, 0 for an answer not to
 * keep at all — the same question in flight asked once, at most `max` keys (the oldest goes first).
 */
export function keep<T>(ttl: number | ((value: T) => number), max: number) {
  const kept = new Map<string, { at: number; ms: number; value: T }>();
  const flights = new Map<string, Promise<T>>();
  const ttlOf = typeof ttl === "number" ? () => ttl : ttl;
  return (key: string, read: () => Promise<T>, now = Date.now()): Promise<T> => {
    const hit = kept.get(key);
    if (hit && now - hit.at < hit.ms) return Promise.resolve(hit.value);
    let flight = flights.get(key);
    if (!flight) {
      flight = read()
        .then((value) => {
          kept.delete(key);
          const ms = ttlOf(value);
          if (ms > 0) kept.set(key, { at: now, ms, value });
          while (kept.size > max) kept.delete(kept.keys().next().value as string);
          return value;
        })
        .finally(() => flights.delete(key));
      flights.set(key, flight);
    }
    return flight;
  };
}

const POSITIONS_TTL_MS = 10_000;
const positionsKeep = keep<readonly BetPositionState[]>(POSITIONS_TTL_MS, 5_000);

/** Every position of one wallet (owner at offset 40); one scan per wallet in ten seconds, shared by whoever asks. */
export async function readPositionsOf(owner: string, connection: Connection = pmAmmConnection()): Promise<readonly BetPositionState[]> {
  return positionsKeep(owner, async () => {
    const rows = await scan(BET_POSITION_SIZE, BET_POSITION_DISCRIMINATOR, [{ offset: 40, bytes: owner }], connection);
    return rows.map((row) => decodeBetPosition(row.pubkey.toBase58(), row.account.data)).filter((p): p is BetPositionState => p !== null && p.owner === owner);
  });
}

/* ------------------------------------------------------------------ what the creation wrote down */

type Message = Readonly<{
  keys: readonly string[];
  instructions: readonly Readonly<{ programIdIndex: number; accountKeyIndexes: readonly number[]; data: Uint8Array }>[];
}>;

/**
 * What a vault's creation wrote down, from its own message: the memo beside `initialize_bet_vault` of exactly this
 * vault — a rule read back only when the vault's name gives a rule whose hash is the memo's — and the creator's
 * transfer to the vault's resolver, which is the rent put aside for the launch. Null when the message is not
 * this vault's creation.
 */
export function originIn(message: Message, vault: Pick<BetVaultState, "address" | "authority" | "resolver" | "name" | "marketEndTs">): PariOrigin | null {
  const { keys, instructions } = message;
  const at = (ix: Message["instructions"][number], i: number) => keys[ix.accountKeyIndexes[i] ?? -1];
  const creates = instructions.some((ix) => keys[ix.programIdIndex] === PM_AMM_PROGRAM_ID && readInitializeBetVault(ix.data) !== null && at(ix, 1) === vault.address);
  if (!creates) return null;
  let memo: string | null = null;
  for (const ix of instructions) {
    if (keys[ix.programIdIndex] !== MEMO_PROGRAM_ID) continue;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(ix.data);
    } catch {
      continue;
    }
    const parsed = readMemo(text);
    if (parsed && (parsed.kind === "pari" || parsed.kind === "call")) {
      memo = text;
      break;
    }
    if (memo === null) memo = text;
  }
  const read = ruleOnChain(vault.name, memo, vault.marketEndTs);
  let launchRent: PariOrigin["launchRent"] = null;
  if (vault.resolver !== vault.authority) {
    for (const ix of instructions) {
      if (keys[ix.programIdIndex] !== SYSTEM_PROGRAM_ID || ix.data.length !== 12 || ix.data[0] !== 2 || ix.data[1] !== 0 || ix.data[2] !== 0 || ix.data[3] !== 0) continue;
      if (at(ix, 0) !== vault.authority || at(ix, 1) !== vault.resolver) continue;
      launchRent = { paidBy: vault.authority, lamports: new DataView(ix.data.buffer, ix.data.byteOffset, 12).getBigUint64(4, true) };
      break;
    }
  }
  return { rule: read.rule, ruleHash: read.hash, launchRent };
}

const ORIGIN_PAGES = 20;
/** An address made less than this long ago, seconds, is young: its history may not be readable yet. */
export const YOUNG_SECONDS = 300;
/**
 * How long an answer that could not be told is kept before an address is read again, ms: seconds for a young address
 * (its creator opens the page right after signing), half a minute when the network did not answer, ten minutes for an
 * old address whose history does not tell.
 */
export const UNTOLD_YOUNG_MS = 5_000;
export const UNTOLD_DOWN_MS = 30_000;
export const UNTOLD_OLD_MS = 10 * 60_000;

/** One read of what a creation or a launch wrote: the answer, or none and when to ask again. */
export type Telling<T> = Readonly<{ value: T | null; againMs: number }>;

/** Kept for good: what a creation or a launch wrote never changes. Untold: kept as long as its reading says. */
export function forGood<T>() {
  const told = new Map<string, T>();
  const untold = keep<Telling<T>>((reading) => (reading.value === null ? reading.againMs : 0), 20_000);
  return async (key: string, read: () => Promise<Telling<T>>, now = Date.now()): Promise<T | null> => {
    const known = told.get(key);
    if (known !== undefined) return known;
    const reading = await untold(
      key,
      async () => {
        const got = await read().catch((): Telling<T> => ({ value: null, againMs: UNTOLD_DOWN_MS }));
        if (got.value !== null) told.set(key, got.value);
        return got;
      },
      now,
    );
    return told.get(key) ?? reading.value;
  };
}

type Oldest = Readonly<{ keys: string[]; instructions: Message["instructions"]; pre: readonly number[]; post: readonly number[] }>;

/**
 * An address's oldest transaction — the one that made it — read back; `tx` null when it cannot be told. `young` — the
 * address has no history yet, or its oldest transaction is less than `YOUNG_SECONDS` old: an address that exists and
 * has no signature was made moments ago.
 */
async function oldestOf(address: string, connection: Connection, nowSeconds = Math.floor(Date.now() / 1000)): Promise<Readonly<{ tx: Oldest | null; young: boolean }>> {
  const key = new PublicKey(address);
  let before: string | undefined;
  let oldest: string | null = null;
  let madeAt: number | null = null;
  for (let page = 0; page < ORIGIN_PAGES; page += 1) {
    const rows = await connection.getSignaturesForAddress(key, { limit: 1_000, before }, "confirmed");
    if (rows.length === 0) break;
    const last = rows[rows.length - 1]!;
    oldest = last.signature;
    madeAt = last.blockTime ?? null;
    if (rows.length < 1_000) break;
    before = oldest;
  }
  if (!oldest) return { tx: null, young: true };
  const young = madeAt === null || nowSeconds - madeAt < YOUNG_SECONDS;
  const tx = await getTransactionAnyVersion(connection, oldest, { commitment: "confirmed" });
  if (!tx || tx.meta?.err) return { tx: null, young };
  const accountKeys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
  const keys: string[] = [];
  for (let i = 0; i < accountKeys.length; i += 1) keys.push(accountKeys.get(i)?.toBase58() ?? "");
  return { tx: { keys, instructions: tx.transaction.message.compiledInstructions, pre: tx.meta?.preBalances ?? [], post: tx.meta?.postBalances ?? [] }, young };
}

/** What an oldest transaction told, and when to ask again when it told nothing. */
const telling = <T>(value: T | null, young: boolean): Telling<T> => ({ value, againMs: young ? UNTOLD_YOUNG_MS : UNTOLD_OLD_MS });

const originKeep = forGood<PariOrigin>();

/**
 * What a vault's creation wrote down: its oldest transaction, read once. `NO_ORIGIN` when it cannot be told yet — for a
 * vault made moments ago, asked again within seconds.
 */
export async function readOrigin(vault: BetVaultState, connection: Connection = pmAmmConnection()): Promise<PariOrigin> {
  const origin = await originKeep(vault.address, async () => {
    const { tx, young } = await oldestOf(vault.address, connection);
    return telling(tx ? originIn(tx, vault) : null, young);
  });
  return origin ?? NO_ORIGIN;
}

/**
 * Who launched a vault's market and what the launch cost them, from the market's own creation: the `launch_bet_vault` of
 * exactly this vault and market, its payer, and the SOL that left the payer in that transaction (the market's rent, the
 * network's fee, any priority fee). Null when the transaction is not that launch.
 */
export function launchIn(tx: Message & Readonly<{ pre: readonly number[]; post: readonly number[] }>, vault: Pick<BetVaultState, "address" | "market">): PariLaunch | null {
  const { keys, instructions } = tx;
  const launch = instructions.find((ix) => keys[ix.programIdIndex] === PM_AMM_PROGRAM_ID && readLaunchBetVault(ix.data) !== null);
  if (!launch) return null;
  const at = (i: number) => launch.accountKeyIndexes[i] ?? -1;
  if (keys[at(1)] !== vault.address || keys[at(2)] !== vault.market) return null;
  const by = keys[at(0)];
  const pre = tx.pre[at(0)];
  const post = tx.post[at(0)];
  if (!by || typeof pre !== "number" || typeof post !== "number" || post > pre) return null;
  return { by, spentLamports: BigInt(pre - post) };
}

const launchKeep = forGood<PariLaunch>();

/** Who launched a vault's market and what it cost them; null before a launch or when it cannot be told yet. */
export async function readLaunch(vault: BetVaultState, connection: Connection = pmAmmConnection()): Promise<PariLaunch | null> {
  if (!vault.launched || !vault.market) return null;
  const market = vault.market;
  return launchKeep(market, async () => {
    const { tx, young } = await oldestOf(market, connection);
    return telling(tx ? launchIn(tx, vault) : null, young);
  });
}

/* ------------------------------------------------------------------ a run without a signature */

export type RawSimulation = Readonly<{
  ok: boolean;
  error: string | null;
  logs: readonly string[];
  unitsConsumed: number | null;
  /** Each watched account's data after the run (null — no account after it). */
  data: readonly (Uint8Array | null)[];
  /** Each watched account's lamports after the run (0 — no account). */
  lamports: readonly number[];
}>;

/** Runs the exact bytes against mainnet now, without a signature and without sending; the watched accounts as they are after. */
export async function simulateRaw(bytes: Uint8Array, watch: readonly string[], connection: Connection = pmAmmConnection()): Promise<RawSimulation> {
  const tx = VersionedTransaction.deserialize(bytes);
  const { value } = await connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [...watch] } });
  const data = (value.accounts ?? []).map((account) => {
    if (!account) return null;
    const raw = Array.isArray(account.data) ? account.data[0] : null;
    return typeof raw === "string" ? Uint8Array.from(Buffer.from(raw, "base64")) : null;
  });
  return {
    ok: value.err === null,
    error: value.err === null ? null : JSON.stringify(value.err),
    logs: value.logs ?? [],
    unitsConsumed: typeof value.unitsConsumed === "number" ? value.unitsConsumed : null,
    data,
    lamports: (value.accounts ?? []).map((account) => account?.lamports ?? 0),
  };
}
