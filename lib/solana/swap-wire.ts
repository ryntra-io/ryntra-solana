/**
 * Shared browser/server decoder for Solana v0 and v1 swap wire transactions.
 *
 * Uses `@solana/kit-v8`, which decodes legacy, v0, and v1 (SIMD-0385) messages
 * cleanly without `node:` built-ins. Every swap check — provider wire validation,
 * pre-sign firewall, wallet adoption, signature extraction, and message diffing —
 * reads through this one normalized view so v0 and v1 obey identical invariants.
 */

import {
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
  getTransactionMessageComputeUnitLimit,
  getTransactionMessageHeapSize,
  getTransactionMessageLoadedAccountsDataSizeLimit,
  getTransactionMessagePriorityFeeLamports,
  TRANSACTION_CONFIG_COMPUTE_UNIT_LIMIT_BIT_MASK,
  TRANSACTION_CONFIG_HEAP_SIZE_BIT_MASK,
  TRANSACTION_CONFIG_LOADED_ACCOUNTS_DATA_SIZE_LIMIT_BIT_MASK,
  TRANSACTION_CONFIG_PRIORITY_FEE_LAMPORTS_BIT_MASK,
} from "@solana/kit-v8";

export const V0_MAX_WIRE_BYTES = 1_232;
export const V1_MAX_WIRE_BYTES = 4_096;
export const SWAP_MAX_COMPUTE_UNITS = 1_400_000;
export const SWAP_MAX_LOADED_ACCOUNTS_DATA = 64 * 1024 * 1024;

const LOADED_PAGE_BYTES = 32 * 1024;
const LOADED_MIN_BYTES = 64 * 1024;
const LOADED_DEFAULT_BYTES = 8 * 1024 * 1024;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const KNOWN_V1_CONFIG_BITS =
  TRANSACTION_CONFIG_PRIORITY_FEE_LAMPORTS_BIT_MASK |
  TRANSACTION_CONFIG_COMPUTE_UNIT_LIMIT_BIT_MASK |
  TRANSACTION_CONFIG_LOADED_ACCOUNTS_DATA_SIZE_LIMIT_BIT_MASK |
  TRANSACTION_CONFIG_HEAP_SIZE_BIT_MASK;

export type SwapWireInstruction = Readonly<{
  programAddressIndex: number;
  accountIndices: readonly number[];
  data: Uint8Array;
}>;

export type SwapWireLookup = Readonly<{
  lookupTableAddress: string;
  writableIndexes: readonly number[];
  readonlyIndexes: readonly number[];
}>;

export type SwapV1Config = Readonly<{
  computeUnitLimit: number | null;
  loadedAccountsDataSizeLimit: number | null;
  priorityFeeLamports: bigint | null;
  heapSize: number | null;
}>;

export type DecodedSwapWire = Readonly<{
  version: 0 | 1;
  header: Readonly<{
    numSignerAccounts: number;
    numReadonlySignerAccounts: number;
    numReadonlyNonSignerAccounts: number;
  }>;
  staticAccounts: readonly string[];
  lifetimeToken: string;
  instructions: readonly SwapWireInstruction[];
  addressTableLookups: readonly SwapWireLookup[];
  v1Config: SwapV1Config | null;
  messageBytes: Uint8Array;
  signatures: Readonly<Record<string, Uint8Array | null>>;
  wireBytes: number;
}>;

export type SwapWireDecodeResult =
  | Readonly<{ ok: true; wire: DecodedSwapWire }>
  | Readonly<{ ok: false; kind: "UNREADABLE" | "TOO_LARGE" | "VERSION_UNSUPPORTED"; version?: unknown; reason: string }>;

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** Browser-safe canonical base64 decode: refuses non-canonical padding, tails, and whitespace. */
export function decodeCanonicalWireBase64(value: string): Uint8Array | null {
  if (!BASE64_PATTERN.test(value) || value.length % 4 !== 0) return null;
  try {
    if (typeof Buffer !== "undefined") {
      const bytes = Buffer.from(value, "base64");
      if (bytes.toString("base64") !== value) return null;
      return new Uint8Array(bytes);
    }
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    let reencoded = "";
    for (const byte of bytes) reencoded += String.fromCharCode(byte);
    if (btoa(reencoded) !== value) return null;
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Compute a safe `loadedAccountsDataSizeLimit` from a simulation's observed
 * `loadedAccountsDataSize`: 1.25× rounded up to 32 KiB pages, bounded to
 * [64 KiB, 64 MiB] (8 MiB fallback when the RPC omits the figure).
 */
export function loadedAccountsDataLimitOf(observed: number | null | undefined): number {
  if (typeof observed !== "number" || !Number.isFinite(observed) || observed <= 0) {
    return LOADED_DEFAULT_BYTES;
  }
  const padded = Math.ceil((observed * 1.25) / LOADED_PAGE_BYTES) * LOADED_PAGE_BYTES;
  return Math.max(LOADED_MIN_BYTES, Math.min(SWAP_MAX_LOADED_ACCOUNTS_DATA, padded));
}

/** Decode transaction envelope (messageBytes + signatures) across legacy, v0, and v1. */
export function decodeAnyWireTransaction(
  bytes: Uint8Array,
): Readonly<{ messageBytes: Uint8Array; signatures: Readonly<Record<string, Uint8Array | null>> }> {
  const decoded = getTransactionDecoder().decode(bytes);
  return {
    messageBytes: Uint8Array.from(decoded.messageBytes as unknown as Uint8Array),
    signatures: decoded.signatures as unknown as Readonly<Record<string, Uint8Array | null>>,
  };
}

/**
 * Decode a Solana v0 or v1 wire transaction into one normalized structure.
 * For v1, also enforces canonical wire encoding, exact message end, and known
 * config mask bits only.
 */
export function decodeSwapWire(bytes: Uint8Array): SwapWireDecodeResult {
  let decoded: ReturnType<ReturnType<typeof getTransactionDecoder>["decode"]>;
  let messageBytes: Uint8Array;
  let signatures: Readonly<Record<string, Uint8Array | null>>;
  let typedCompiled: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["read"]>[0];
  let compiled: Record<string, unknown>;
  let messageEnd: number;
  try {
    decoded = getTransactionDecoder().decode(bytes);
    messageBytes = Uint8Array.from(decoded.messageBytes as unknown as Uint8Array);
    signatures = decoded.signatures as unknown as Readonly<Record<string, Uint8Array | null>>;
    const [rawCompiled, end] = getCompiledTransactionMessageDecoder().read(messageBytes, 0);
    typedCompiled = rawCompiled;
    compiled = rawCompiled as unknown as Record<string, unknown>;
    messageEnd = end;
  } catch {
    return { ok: false, kind: "UNREADABLE", reason: "The transaction does not decode as a Solana wire transaction." };
  }

  if (messageEnd !== messageBytes.byteLength) {
    return { ok: false, kind: "UNREADABLE", reason: "The transaction carries trailing bytes after its compiled message." };
  }

  const version = compiled.version;
  if (version !== 0 && version !== 1) {
    return {
      ok: false,
      kind: "VERSION_UNSUPPORTED",
      version,
      reason: `The swap path reviews v0 and v1 messages only; the transaction carries version ${String(version)}.`,
    };
  }

  const maxWireBytes = version === 1 ? V1_MAX_WIRE_BYTES : V0_MAX_WIRE_BYTES;
  if (bytes.byteLength > maxWireBytes) {
    return {
      ok: false,
      kind: "TOO_LARGE",
      version,
      reason: `The v${version} transaction (${bytes.byteLength} bytes) exceeds Solana's ${maxWireBytes}-byte ceiling.`,
    };
  }

  /* Strict canonical message & envelope check across BOTH v0 and v1 (blocks non-canonical shortU16 and trailing padding). */
  try {
    const reencodedMessage = Uint8Array.from(getCompiledTransactionMessageEncoder().encode(compiled as never));
    if (!bytesEqual(reencodedMessage, messageBytes)) {
      return { ok: false, kind: "UNREADABLE", reason: `The v${version} transaction message is not in canonical encoding.` };
    }
    const reencodedTx = Uint8Array.from(getTransactionEncoder().encode(decoded));
    if (!bytesEqual(reencodedTx, bytes)) {
      return { ok: false, kind: "UNREADABLE", reason: `The v${version} transaction envelope is not in canonical wire encoding.` };
    }
  } catch {
    return { ok: false, kind: "UNREADABLE", reason: `The v${version} transaction could not be re-encoded canonically.` };
  }

  const header = compiled.header as DecodedSwapWire["header"];
  const staticAccounts = (compiled.staticAccounts as readonly unknown[]).map(String);
  const lifetimeToken = String(compiled.lifetimeToken ?? "");

  /* Header bounds and unique static accounts prevent readonly fee payers, out-of-range roles, and signature slot aliasing. */
  if (
    !Number.isInteger(header?.numSignerAccounts) ||
    !Number.isInteger(header?.numReadonlySignerAccounts) ||
    !Number.isInteger(header?.numReadonlyNonSignerAccounts) ||
    header.numSignerAccounts < 1 ||
    header.numReadonlySignerAccounts < 0 ||
    header.numReadonlyNonSignerAccounts < 0 ||
    header.numReadonlySignerAccounts >= header.numSignerAccounts ||
    header.numSignerAccounts + header.numReadonlyNonSignerAccounts > staticAccounts.length
  ) {
    return { ok: false, kind: "UNREADABLE", reason: "The transaction header bounds are invalid for its static account list." };
  }
  if (new Set(staticAccounts).size !== staticAccounts.length) {
    return { ok: false, kind: "UNREADABLE", reason: "The transaction names duplicate static accounts." };
  }

  if (version === 0) {
    const rawInstructions = (compiled.instructions ?? []) as readonly Readonly<{
      programAddressIndex: number;
      accountIndices?: readonly number[];
      data?: Uint8Array;
    }>[];
    const rawLookups = (compiled.addressTableLookups ?? []) as readonly Readonly<{
      lookupTableAddress: string;
      writableIndexes?: readonly number[];
      readonlyIndexes?: readonly number[];
    }>[];
    const addressTableLookups: SwapWireLookup[] = rawLookups.map((entry) => ({
      lookupTableAddress: String(entry.lookupTableAddress),
      writableIndexes: Array.from(entry.writableIndexes ?? []),
      readonlyIndexes: Array.from(entry.readonlyIndexes ?? []),
    }));
    const totalLookupAccounts = addressTableLookups.reduce(
      (sum, entry) => sum + entry.writableIndexes.length + entry.readonlyIndexes.length,
      0,
    );
    const maxAccountIndex = staticAccounts.length + totalLookupAccounts;
    const instructions: SwapWireInstruction[] = [];
    for (const ix of rawInstructions) {
      const accountIndices = Array.from(ix.accountIndices ?? []);
      if (
        ix.programAddressIndex < 0 ||
        ix.programAddressIndex >= staticAccounts.length ||
        accountIndices.some((idx) => idx < 0 || idx >= maxAccountIndex)
      ) {
        return { ok: false, kind: "UNREADABLE", reason: "A v0 instruction references an account index outside the message." };
      }
      instructions.push({
        programAddressIndex: ix.programAddressIndex,
        accountIndices,
        data: ix.data ? Uint8Array.from(ix.data) : new Uint8Array(),
      });
    }
    return {
      ok: true,
      wire: {
        version: 0,
        header,
        staticAccounts,
        lifetimeToken,
        instructions,
        addressTableLookups,
        v1Config: null,
        messageBytes,
        signatures,
        wireBytes: bytes.byteLength,
      },
    };
  }

  /* v1 (SIMD-0385): known config bits only, no lookup tables, all instruction indices in staticAccounts. */
  const configMask = Number(compiled.configMask ?? 0);
  if ((configMask & ~KNOWN_V1_CONFIG_BITS) !== 0) {
    return { ok: false, kind: "UNREADABLE", reason: "The v1 transaction carries an unknown message config bit." };
  }

  const headers = (compiled.instructionHeaders ?? []) as readonly Readonly<{ programAccountIndex: number }>[];
  const payloads = (compiled.instructionPayloads ?? []) as readonly Readonly<{
    instructionAccountIndices?: readonly number[];
    instructionData?: Uint8Array;
  }>[];
  if (headers.length !== payloads.length) {
    return { ok: false, kind: "UNREADABLE", reason: "The v1 transaction instruction headers and payloads disagree in length." };
  }
  const instructions: SwapWireInstruction[] = [];
  for (let index = 0; index < headers.length; index += 1) {
    const programAddressIndex = headers[index]!.programAccountIndex;
    const accountIndices = Array.from(payloads[index]?.instructionAccountIndices ?? []);
    if (
      programAddressIndex < 0 ||
      programAddressIndex >= staticAccounts.length ||
      accountIndices.some((idx) => idx < 0 || idx >= staticAccounts.length)
    ) {
      return { ok: false, kind: "UNREADABLE", reason: "A v1 instruction references an account index outside staticAccounts." };
    }
    instructions.push({
      programAddressIndex,
      accountIndices,
      data: payloads[index]?.instructionData ? Uint8Array.from(payloads[index]!.instructionData!) : new Uint8Array(),
    });
  }

  let v1Config: SwapV1Config;
  try {
    if (typedCompiled.version !== 1) {
      return { ok: false, kind: "UNREADABLE", reason: "The compiled message is not version 1." };
    }
    const message = decompileTransactionMessage(typedCompiled);
    const priority = getTransactionMessagePriorityFeeLamports(message);
    v1Config = {
      computeUnitLimit: getTransactionMessageComputeUnitLimit(message) ?? null,
      loadedAccountsDataSizeLimit: getTransactionMessageLoadedAccountsDataSizeLimit(message) ?? null,
      priorityFeeLamports: priority === undefined ? null : BigInt(priority),
      heapSize: getTransactionMessageHeapSize(message) ?? null,
    };
  } catch {
    return { ok: false, kind: "UNREADABLE", reason: "The v1 transaction config could not be read." };
  }

  return {
    ok: true,
    wire: {
      version: 1,
      header,
      staticAccounts,
      lifetimeToken,
      instructions,
      addressTableLookups: [],
      v1Config,
      messageBytes,
      signatures,
      wireBytes: bytes.byteLength,
    },
  };
}

export function decodeSwapWireBase64(wireBase64: string): SwapWireDecodeResult {
  const bytes = decodeCanonicalWireBase64(wireBase64);
  if (!bytes) {
    return { ok: false, kind: "UNREADABLE", reason: "The transaction is not canonical base64." };
  }
  return decodeSwapWire(bytes);
}

const ATA_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const MAX_SIMULATE_STATE_ACCOUNTS = 100;

/**
 * Select up to 100 non-program static accounts to read back from `simulateTransaction`,
 * prioritizing accounts opened by Associated Token `Create`/`CreateIdempotent` for the
 * fee payer so exact rent proof never misses an opened ATA even on large v1 routes.
 */
export function simulationStateAddressesOf(
  wireBase64: string,
  staticAccounts: readonly string[],
  programs: readonly string[],
): readonly string[] {
  const programSet = new Set(programs);
  const prioritized: string[] = [];
  const seen = new Set<string>();
  const add = (account: string | undefined) => {
    if (!account || programSet.has(account) || seen.has(account)) return;
    seen.add(account);
    prioritized.push(account);
  };
  const decoded = decodeSwapWireBase64(wireBase64);
  if (decoded.ok) {
    for (const ix of decoded.wire.instructions) {
      if (decoded.wire.staticAccounts[ix.programAddressIndex] !== ATA_PROGRAM_ID) continue;
      const disc = ix.data.length > 0 ? ix.data[0] : 0;
      if ((disc === 0 || disc === 1) && ix.accountIndices[0] === 0 && ix.accountIndices[2] === 0) {
        add(decoded.wire.staticAccounts[ix.accountIndices[1] ?? -1]);
      }
    }
  }
  for (const account of staticAccounts) {
    if (prioritized.length >= MAX_SIMULATE_STATE_ACCOUNTS) break;
    add(account);
  }
  return prioritized.slice(0, MAX_SIMULATE_STATE_ACCOUNTS);
}
