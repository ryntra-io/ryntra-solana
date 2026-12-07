import { VersionedTransaction } from '@solana/web3.js';

import { isV1Wire, readV1, withV1Signature, type ViewInstruction } from '../../lib/solana/v1-tx.ts';

/**
 * This device's key for trades in one tap: the key the wallet names its Phoenix account's delegate.
 *
 * Made in this browser by WebCrypto as an Ed25519 key that cannot be exported — its secret never exists as bytes our code
 * can read, and it is never sent anywhere: not to the server, a log, analytics or another tab's storage. IndexedDB keeps
 * the key object itself (the browser holds the secret), one per wallet on this device. What leaves is only its public
 * address and its signatures, over bytes the engine built and checked for this wallet's account.
 *
 * It signs only transactions it pays for and alone signs, and only of two kinds — a delegate's order (Phoenix's order,
 * cancel and TP/SL instructions, directly or through Flight's plain proxy, and a compute budget) and the sweep of its
 * SOL back to this very wallet; anything else is refused before the browser is asked. That is a second line behind the
 * engine's byte checks, not instead of them. Clearing the site's data forgets the key: «Stop» from the wallet still
 * works, and the little SOL the key held for fees is lost (said in the «i» before the first signature).
 */

const PHOENIX = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const FLIGHT = 'F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const SYSTEM = '11111111111111111111111111111111';

/**
 * The Phoenix instructions a delegate's order is made of, by their tags (`sha256("global:<name>")`, first eight bytes;
 * `delegate.test.mjs` holds them to the SDK's own): market and limit orders (a post-only order is a limit's tag), cancels,
 * the TP/SL account and a position's TP/SL and its cancel, and a limit with its TP/SL attached. Never a
 * withdrawal, a swap, a transfer, a preference bit or `DelegateTrader`.
 */
export const ORDER_TAGS: readonly string[] = [
  '5a76c0fcc0632791', // place_market_order
  '6cb021ba92e501c5', // place_limit_order
  '62bf4bdc732847ed', // cancel_all
  'eacc7e5ede168d18', // cancel_orders_by_id
  'c906703de70f39f8', // create_conditional_orders_account
  '416c53814cc15c8f', // place_position_conditional_order
  '52681933f83642b8', // cancel_conditional_order
  '5f2d44a8e8dad25c', // place_limit_order_with_conditionals
];
/** Flight's plain proxy (no fee override): its tag, then the Phoenix instruction it carries. */
export const PROXY_TAG = '189a38686a082307';

const tagOf = (data: Uint8Array, at = 0): string => Array.from(data.subarray(at, at + 8), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** The most priority a delegate's order may pay, lamports: the engine's own is ≈70 000 at its widest (1.4 M units). */
export const MAX_PRIORITY_LAMPORTS = 200_000;

/** The priority a legacy compute budget asks: its unit limit times its price (micro-lamports a unit). */
function priorityOf(instructions: readonly ViewInstruction[]): number {
  let units = 200_000;
  let price = 0;
  for (const instruction of instructions) {
    if (instruction.programId !== COMPUTE_BUDGET) continue;
    const data = instruction.data;
    if (data[0] === 2 && data.length >= 5) units = new DataView(data.buffer, data.byteOffset + 1, 4).getUint32(0, true);
    if (data[0] === 3 && data.length >= 9) price = Number(new DataView(data.buffer, data.byteOffset + 1, 8).getBigUint64(0, true));
  }
  return Math.ceil((units * price) / 1_000_000);
}

/**
 * Whether every instruction is one a delegate's order or the key's sweep may carry, for this key and this wallet: at
 * least one real step, a compute budget only beside an order and within its ceiling, Flight's plain proxy only into
 * Phoenix. `priorityLamports` — a v1 config's priority, which lives outside the instructions.
 */
export function keyMaySign(instructions: readonly ViewInstruction[], key: Pick<DeviceKey, 'owner' | 'address'>, priorityLamports: bigint | null = null): boolean {
  const sweep = instructions.some((instruction) => instruction.programId === SYSTEM);
  if (!instructions.some((instruction) => instruction.programId !== COMPUTE_BUDGET)) return false;
  if (priorityOf(instructions) > MAX_PRIORITY_LAMPORTS || (priorityLamports !== null && priorityLamports > BigInt(MAX_PRIORITY_LAMPORTS))) return false;
  return instructions.every((instruction) => {
    const { programId, data } = instruction;
    if (programId === COMPUTE_BUDGET) return !sweep;
    if (programId === PHOENIX) return !sweep && ORDER_TAGS.includes(tagOf(data));
    if (programId === FLIGHT) return !sweep && tagOf(data) === PROXY_TAG && ORDER_TAGS.includes(tagOf(data, 8)) && instruction.keys[1]?.pubkey === PHOENIX;
    if (programId === SYSTEM) {
      /* The sweep alone: a transfer (tag 2) from this key to this very wallet, nothing beside it. */
      const keys = instruction.keys.map((entry) => entry.pubkey);
      return instructions.length === 1 && data.length === 12 && data[0] === 2 && data[1] === 0 && data[2] === 0 && data[3] === 0 && keys.length === 2 && keys[0] === key.address && keys[1] === key.owner;
    }
    return false;
  });
}

/**
 * What the chain says of «one tap» for this wallet, as the engine's status reads it (`lib/phoenix/delegate-flow.ts`).
 * `swapLocked` — the account's `disablePositionAuthoritySwap` bit; null — not read.
 */
export type OneTapFacts = Readonly<{ open: boolean; active: boolean; swapLocked: boolean | null }>;

/**
 * Whether this device's key signs the way OUT now — a close, a cut, a cancel, TP/SL: the chain names the key and one
 * tap is not stopped. The swap lock is not asked: the key is the account's position authority either way, and holding
 * an exit back for the lock would only keep the person in the position, waiting on a wallet window. The engine holds
 * the same rule (`lib/phoenix/orders-actions.ts`).
 */
export const keyExits = (status: OneTapFacts | null): boolean => Boolean(status?.active && status.open);

/**
 * Whether the key also signs what ADDS risk — a new or larger position: only while the account's swap lock does not
 * read as off. A key named on an account without the lock — one tap turned on before the lock existed —
 * opens nothing: the engine would refuse it (`DELEGATE_UNLOCKED`), so the wallet signs an open until the person renews
 * one tap, which sets the lock with one signature. Its exits go by the key meanwhile.
 */
export const keyTrades = (status: OneTapFacts | null): boolean => keyExits(status) && status?.swapLocked !== false;

/** One tap is on but its account has no swap lock: «Renew» sets it with one signature. */
export const needsLock = (status: OneTapFacts | null): boolean => Boolean(status?.active && status.swapLocked === false);

/**
 * What one tap has to say where a person leaves a position — beside the positions and the orders, not only in the open
 * form — and the one action that goes with it; null — nothing to say:
 * `renew` — the key is named but the account has no swap lock: exits go by the key, new trades by the wallet, until one
 * signature sets the lock; `elsewhere` — the chain names another key (one tap turned on in another app, another browser,
 * or this browser's key was cleared): every action here asks the wallet until one tap is turned on here again.
 * Said only where the action can be taken: one tap open to this wallet, in a browser that makes such keys.
 */
export type OneTapNote = 'renew' | 'elsewhere';
export function oneTapNote(status: (OneTapFacts & Readonly<{ elsewhere?: boolean }>) | null, supported: boolean | null): OneTapNote | null {
  if (!supported || !status?.open) return null;
  if (needsLock(status)) return 'renew';
  return !status.active && status.elsewhere === true ? 'elsewhere' : null;
}

export type DeviceKey = Readonly<{ owner: string; address: string; privateKey: CryptoKey }>;

/** Where the keys live: the browser's own IndexedDB, or what a test hands in. */
export type KeyStore = Readonly<{
  get: (owner: string) => Promise<Readonly<{ address: string; privateKey: CryptoKey }> | null>;
  put: (owner: string, value: Readonly<{ address: string; privateKey: CryptoKey }>) => Promise<void>;
  remove: (owner: string) => Promise<void>;
}>;

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let text = '';
  while (value > 0n) {
    text = ALPHABET[Number(value % 58n)] + text;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    text = `1${text}`;
  }
  return text;
}

const DB = 'ryntra-futures-delegate';
const STORE = 'keys';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = act(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(request.result);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      }),
  );
}

/** The browser's IndexedDB: the key object as WebCrypto made it, structured-cloned — never its bytes. */
export const browserKeyStore: KeyStore = {
  get: async (owner) => {
    const held = (await run<unknown>('readonly', (store) => store.get(owner))) as { address?: unknown; privateKey?: unknown } | undefined;
    return held && typeof held.address === 'string' && held.privateKey instanceof CryptoKey ? { address: held.address, privateKey: held.privateKey } : null;
  },
  put: async (owner, value) => {
    await run('readwrite', (store) => store.put({ address: value.address, privateKey: value.privateKey }, owner));
  },
  remove: async (owner) => {
    await run('readwrite', (store) => store.delete(owner));
  },
};

/** Whether this browser makes Ed25519 keys in WebCrypto: without it, trades in one tap are not offered here. */
export async function deviceKeysSupported(subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle): Promise<boolean> {
  if (!subtle) return false;
  try {
    await subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
    return true;
  } catch {
    return false;
  }
}

/** This wallet's key on this device, if one was made here. */
export async function deviceKey(owner: string, store: KeyStore = browserKeyStore): Promise<DeviceKey | null> {
  try {
    const held = await store.get(owner);
    return held ? { owner, ...held } : null;
  } catch {
    return null;
  }
}

/**
 * This wallet's key on this device: the one already kept here (another tab may have made it, and it may hold SOL), or a
 * new one, its secret unexportable. Never overwrites a kept key. The browser is asked to keep the site's storage.
 */
export async function makeDeviceKey(owner: string, store: KeyStore = browserKeyStore, subtle: SubtleCrypto = crypto.subtle): Promise<DeviceKey> {
  const kept = await store.get(owner).catch(() => null);
  if (kept) return { owner, ...kept };
  const pair = (await subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  if (pair.privateKey.extractable) throw new Error('The device key must not be exportable.');
  const address = base58(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
  await store.put(owner, { address, privateKey: pair.privateKey });
  return { owner, address, privateKey: pair.privateKey };
}

/** Forget this wallet's key on this device (after «Stop» and the sweep). */
export async function forgetDeviceKey(owner: string, store: KeyStore = browserKeyStore): Promise<void> {
  try {
    await store.remove(owner);
  } catch {
    /* Nothing kept — nothing to forget. */
  }
}

const decode = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
const encode = (bytes: Uint8Array): string => {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

/**
 * The key's signature over unsigned bytes the engine built: only a transaction this key pays for and alone signs —
 * legacy or v1 — and nothing else. Null — not one this key signs; the bytes are then not sent.
 */
export async function signWire(unsignedBase64: string, key: DeviceKey, subtle: SubtleCrypto = crypto.subtle): Promise<string | null> {
  let bytes: Uint8Array;
  try {
    bytes = decode(unsignedBase64);
  } catch {
    return null;
  }
  const sign = async (message: Uint8Array) => new Uint8Array(await subtle.sign({ name: 'Ed25519' }, key.privateKey, message as BufferSource));
  try {
    if (isV1Wire(bytes)) {
      const read = readV1(bytes);
      if (read.signers.length !== 1 || read.signers[0] !== key.address || read.view.payer !== key.address || !keyMaySign(read.view.instructions, key, read.view.config?.priorityFeeLamports ?? null)) return null;
      return encode(withV1Signature(bytes, key.address, await sign(read.messageBytes)));
    }
    /* Legacy: the message exactly as the engine laid it out — never compiled again, which could reorder it. */
    const transaction = VersionedTransaction.deserialize(bytes);
    if (transaction.version !== 'legacy' || transaction.message.header.numRequiredSignatures !== 1 || transaction.message.staticAccountKeys[0]?.toBase58() !== key.address) return null;
    const accounts = transaction.message.staticAccountKeys.map((account) => account.toBase58());
    const instructions: ViewInstruction[] = transaction.message.compiledInstructions.map((instruction) => ({
      programId: accounts[instruction.programIdIndex] ?? '',
      keys: instruction.accountKeyIndexes.map((index) => ({ pubkey: accounts[index] ?? '', isSigner: false, isWritable: false })),
      data: Buffer.from(instruction.data),
    }));
    if (!keyMaySign(instructions, key)) return null;
    transaction.signatures[0] = await sign(transaction.message.serialize());
    return encode(transaction.serialize());
  } catch {
    return null;
  }
}
