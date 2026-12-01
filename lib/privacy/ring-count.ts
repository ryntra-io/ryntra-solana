/**
 * The ring's counter: how much money is in the ring now (SOL and every registered SPL / Token-2022 coin vault) and how
 * many private balances there are — the honest measure of how easy a hidden amount is to guess («the fewer people in
 * the ring, the easier to guess»). Read on the server only, through Helius with the server's key; kept a minute in the
 * warm instance and at the edge, so a page that opens it costs the ring nothing more.
 *
 * First JSON-RPC batch (three reads):
 * - the SOL in the ring: the balance of the ring's SOL vault — the fixed address the SDK names for every SOL deposit
 *   and withdrawal (`CiNm…pLXE`, the bundle's `Wu()`);
 * - the private balances: the address registry's user records — accounts of 100 bytes that start with byte 1, as the
 *   SDK reads one (`WALLET_INVALID_USER_RECORD` otherwise) — counted without their data;
 * - the ring's SPL / Token-2022 coins: the pool program's `splAssetRegistry` records — accounts of 48 bytes starting
 *   with byte 5 (`oq()` in the SDK bundle: 1-byte discriminator, 7 reserved bytes, 32-byte mint, 8-byte assetId).
 *
 * When SPL / Token-2022 coins are registered, one follow-up `getMultipleAccounts` batch reads every coin's `spl_asset_vault`
 * PDA balance (u64 LE at byte 64) and its mint decimals (u8 at byte 44). On the network the private balance runs on
 * (`network.ts`) — the ring's programs carry the same addresses on both networks; each network's read is kept apart.
 * A read that fails says «unknown» (null), never zero.
 */

import { PublicKey } from '@solana/web3.js';
import { RING_SOL, type PrivateNetwork } from './network.ts';
import { upstreamUrl } from './relay.ts';

export const RING_SOL_VAULT = 'CiNmas621VuyofiDSrEPfTXHKrdZuB6jMKECyNiMpLXE';
export const RING_POOL = 'ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW';
export const RING_REGISTRY = 'regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ';
/** A user record of the registry: its size and its first byte (base58 of byte 1). */
export const USER_RECORD_BYTES = 100;
const USER_RECORD_MARK = '2';
/** An `splAssetRegistry` account of the pool program: 48 bytes, first byte 5 (base58 `'6'`). */
export const ASSET_REGISTRY_BYTES = 48;
export const ASSET_REGISTRY_MARK = '6';
const ASSET_REGISTRY_DISCRIMINATOR = 5;
const TOKEN_AMOUNT_OFFSET = 64;
const MINT_DECIMALS_OFFSET = 44;
const ACCOUNTS_PER_CALL = 100;

/** How long a read is kept before the next one asks the chain again. */
export const RING_COUNT_KEEP_MS = 60_000;
const READ_TIMEOUT_MS = 8_000;

export type RingCoinCount = Readonly<{
  /** Coin mint in the ring (`RING_SOL` for SOL, SPL or Token-2022 mint address for tokens). */
  mint: string;
  /** Raw smallest-unit balance held in the ring's vault as a decimal string. */
  amount: string;
  /** Mint decimals (9 for SOL); null if the mint account could not be parsed. */
  decimals: number | null;
}>;

export type RingCount = Readonly<{
  network: PrivateNetwork;
  /** SOL in the ring, in lamports as a decimal string; null when it could not be read. */
  lamports: string | null;
  /** Private balances in the registry; null when they could not be counted. */
  balances: number | null;
  /** Every coin registered in the ring (SOL + registered SPL/Token-2022 vaults); null when asset registries or vaults could not be read. */
  coins?: readonly RingCoinCount[] | null;
  /** Number of coins currently holding non-zero balance in the ring; null when unknown. */
  coinCount?: number | null;
  /** When the chain was read. */
  readAt: string;
}>;

/** The batch the counter sends: SOL vault balance, user records without data, and registered SPL/Token-2022 asset records. */
export function ringCountBatch(): readonly Readonly<Record<string, unknown>>[] {
  return [
    { jsonrpc: '2.0', id: 'vault', method: 'getBalance', params: [RING_SOL_VAULT, { commitment: 'confirmed' }] },
    {
      jsonrpc: '2.0',
      id: 'registry',
      method: 'getProgramAccounts',
      params: [RING_REGISTRY, { commitment: 'confirmed', encoding: 'base64', dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: USER_RECORD_BYTES }, { memcmp: { offset: 0, bytes: USER_RECORD_MARK } }] }],
    },
    {
      jsonrpc: '2.0',
      id: 'assets',
      method: 'getProgramAccounts',
      params: [RING_POOL, { commitment: 'confirmed', encoding: 'base64', filters: [{ dataSize: ASSET_REGISTRY_BYTES }, { memcmp: { offset: 0, bytes: ASSET_REGISTRY_MARK } }] }],
    },
  ];
}

const POOL_KEY = new PublicKey(RING_POOL);

/** The pool program's `spl_asset_vault` PDA for an SPL or Token-2022 mint (matches the SDK's `Fk`). */
export function splVaultOf(mint: string): string {
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from('spl_asset_vault'), new PublicKey(mint).toBuffer()], POOL_KEY);
  return vault.toBase58();
}

function answerOf(batch: unknown, id: string): unknown {
  if (!Array.isArray(batch)) return undefined;
  const found = batch.find((item) => item && typeof item === 'object' && (item as { id?: unknown }).id === id) as { result?: unknown; error?: unknown } | undefined;
  return found && found.error === undefined ? found.result : undefined;
}

function decodeBase64Data(account: unknown): Buffer | null {
  if (!account || typeof account !== 'object') return null;
  const data = (account as { data?: unknown }).data;
  const raw = Array.isArray(data) ? data[0] : typeof data === 'string' ? data : null;
  if (typeof raw !== 'string') return null;
  return Buffer.from(raw, 'base64');
}

/** The vault's lamports from the batch's answer, or null. */
export function lamportsFrom(batch: unknown): string | null {
  const result = answerOf(batch, 'vault') as { value?: unknown } | number | undefined;
  const value = typeof result === 'number' ? result : (result as { value?: unknown } | undefined)?.value;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
}

/** The count of user records from the batch's answer, or null. */
export function balancesFrom(batch: unknown): number | null {
  const result = answerOf(batch, 'registry') as unknown;
  const list = Array.isArray(result) ? result : Array.isArray((result as { value?: unknown } | undefined)?.value) ? (result as { value: unknown[] }).value : null;
  return list ? list.length : null;
}

/** Registered SPL/Token-2022 mints from the batch's `assets` answer, ordered by `assetId`; null when unread. */
export function mintsFrom(batch: unknown): readonly string[] | null {
  const result = answerOf(batch, 'assets') as unknown;
  const list = Array.isArray(result) ? result : Array.isArray((result as { value?: unknown } | undefined)?.value) ? (result as { value: unknown[] }).value : null;
  if (!list) return null;
  const entries: { mint: string; assetId: bigint }[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const account = item && typeof item === 'object' ? (item as { account?: unknown }).account : null;
    const buf = decodeBase64Data(account);
    if (!buf || buf.length !== ASSET_REGISTRY_BYTES || buf[0] !== ASSET_REGISTRY_DISCRIMINATOR) continue;
    const mint = new PublicKey(buf.subarray(8, 40)).toBase58();
    if (seen.has(mint)) continue;
    seen.add(mint);
    entries.push({ mint, assetId: buf.readBigUInt64LE(40) });
  }
  entries.sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0));
  return entries.map((e) => e.mint);
}

/** Token account balance (u64 LE at byte 64) from a `getMultipleAccounts` entry; `'0'` for an absent vault; null if malformed. */
export function parseVaultBalance(account: unknown): string | null {
  if (account === null) return '0';
  const buf = decodeBase64Data(account);
  if (!buf || buf.length < TOKEN_AMOUNT_OFFSET + 8) return null;
  return buf.readBigUInt64LE(TOKEN_AMOUNT_OFFSET).toString();
}

/** Mint decimals (u8 at byte 44) from a `getMultipleAccounts` entry; null if absent or malformed. */
export function parseMintDecimals(account: unknown): number | null {
  const buf = decodeBase64Data(account);
  if (!buf || buf.length < MINT_DECIMALS_OFFSET + 1) return null;
  return buf[MINT_DECIMALS_OFFSET];
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const kept = new Map<PrivateNetwork, Readonly<{ at: number; count: RingCount }>>();
const flights = new Map<PrivateNetwork, Promise<RingCount | null>>();

/** Forget the kept read (tests). */
export function forgetRingCount(): void {
  kept.clear();
  flights.clear();
}

/** Reads every registered SPL/Token-2022 coin's vault balance and mint decimals in chunked `getMultipleAccounts` calls. */
async function readSplCoins(url: URL, mints: readonly string[], fetchImpl: Fetch): Promise<readonly RingCoinCount[] | null> {
  if (mints.length === 0) return [];
  const keys = [...mints.map(splVaultOf), ...mints];
  const calls: Record<string, unknown>[] = [];
  for (let i = 0; i < keys.length; i += ACCOUNTS_PER_CALL) {
    calls.push({
      jsonrpc: '2.0',
      id: `m${i}`,
      method: 'getMultipleAccounts',
      params: [keys.slice(i, i + ACCOUNTS_PER_CALL), { commitment: 'confirmed', encoding: 'base64' }],
    });
  }
  const answer = await fetchImpl(url.href, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(calls),
    cache: 'no-store',
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  }).catch(() => null);
  const batch: unknown = answer?.ok ? await answer.json().catch(() => null) : null;
  if (!Array.isArray(batch)) return null;
  const accounts: unknown[] = [];
  for (let i = 0; i < keys.length; i += ACCOUNTS_PER_CALL) {
    const res = answerOf(batch, `m${i}`) as { value?: unknown } | undefined;
    const values = Array.isArray(res?.value) ? res.value : null;
    if (!values || values.length !== Math.min(ACCOUNTS_PER_CALL, keys.length - i)) return null;
    accounts.push(...values);
  }
  const out: RingCoinCount[] = [];
  for (let i = 0; i < mints.length; i += 1) {
    const amount = parseVaultBalance(accounts[i]);
    if (amount === null) return null;
    const decimals = parseMintDecimals(accounts[mints.length + i]);
    out.push({ mint: mints[i], amount, decimals });
  }
  return out;
}

/**
 * The ring's counter on a network: the kept read while it is fresh, else a batch to Helius (plus vault balances when
 * SPL/Token-2022 coins are registered). Without a key — null. A read that fails keeps the last good one if there is
 * one, else null.
 */
export async function readRingCount({ key, network = 'devnet', fetchImpl = fetch, now = Date.now }: { key: string; network?: PrivateNetwork; fetchImpl?: Fetch; now?: () => number }): Promise<RingCount | null> {
  const last = kept.get(network);
  if (last && now() - last.at < RING_COUNT_KEEP_MS) return last.count;
  const url = upstreamUrl('rpc', [], '', key, network);
  if (!url) return null;
  const flying = flights.get(network);
  if (flying) return flying;
  const read = (async (): Promise<RingCount | null> => {
    const answer = await fetchImpl(url.href, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(ringCountBatch()),
      cache: 'no-store',
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    }).catch(() => null);
    const batch: unknown = answer?.ok ? await answer.json().catch(() => null) : null;
    const lamports = lamportsFrom(batch);
    const balances = balancesFrom(batch);
    const mints = mintsFrom(batch);
    let coins: readonly RingCoinCount[] | null = null;
    if (mints !== null) {
      const spl = await readSplCoins(url, mints, fetchImpl);
      if (spl !== null) {
        coins = [...(lamports !== null ? [{ mint: RING_SOL, amount: lamports, decimals: 9 }] : []), ...spl];
      }
    }
    const coinCount = coins !== null ? coins.filter((c) => c.amount !== '0').length : null;
    if (lamports === null && balances === null && coins === null) return kept.get(network)?.count ?? null;
    const count: RingCount = { network, lamports, balances, coins, coinCount, readAt: new Date(now()).toISOString() };
    kept.set(network, { at: now(), count });
    return count;
  })().finally(() => {
    flights.delete(network);
  });
  flights.set(network, read);
  return read;
}
