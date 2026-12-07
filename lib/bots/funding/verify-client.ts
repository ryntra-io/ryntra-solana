/**
 * Client-and-server wire byte verifier for the funding bot's multi-transaction batches.
 *
 * Runs BEFORE the browser wallet ever opens (and again in tests / server smoke checks).
 * Decodes legacy, v0, and v1 (SIMD-0385) Solana wires via `lib/solana/swap-wire.ts`
 * without any Node built-ins. Every instruction is allowlisted and inspected against strict invariants:
 * - Fee payer must equal the user's wallet on every transaction.
 * - Inline Phoenix registration is forbidden in funding entry batches (registration runs on its own route).
 * - Phoenix FOK short leg: no ALTs, 1 signer (wallet), strictly allowlisted instructions only
 *   (ComputeBudget + optional exact EmberDeposit/DepositFunds/own-ATA for reviewed depositMicro +
 *   exactly 1 PlaceMarketOrder with Side.Ask, priceInTicks > 0, numQuoteLots = None,
 *   exact `numBaseLots === sizeLots`, `minBaseLotsToFill === sizeLots` (FOK), exact `orderFlags === 0`,
 *   `cancelExisting === 0`, exact positional Phoenix/Flight accounts targeting owner's trader PDA
 *   and the reviewed market orderbook/spline).
 * - Phoenix unwind / exit close leg: no ALTs, 1 signer (wallet), strictly ComputeBudget +
 *   exactly 1 PlaceMarketOrder with Side.Bid, exact `numBaseLots === sizeLots`, exact
 *   `orderFlags === ReduceOnly (0x80)`, exact positional Phoenix/Flight accounts (can never open a long).
 * - Spot leg (DFlow Spot, DFlow Equities, or Jupiter): fee payer = wallet, bounded priority fee,
 *   strict top-level program allowlist (must include a known swap/RFQ router), strict Token/Token-2022/
 *   ATA/System/Lighthouse instruction validation forbidding Approve/SetAuthority/Burn/Mint/Freeze or
 *   unauthorized CloseAccount/SOL transfer, and co-signer enforcement when `allowMakerCoSigner`.
 */

import {
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
} from "@solana/kit-v8";
import { PublicKey } from "@solana/web3.js";

import {
  decodeCanonicalWireBase64,
  decodeSwapWire,
  SWAP_MAX_LOADED_ACCOUNTS_DATA,
  V0_MAX_WIRE_BYTES,
  type DecodedSwapWire,
  type SwapWireInstruction,
} from "../../solana/swap-wire.ts";

/* ---------------------------------------------------------------- constants */

export const PHOENIX_PROGRAM_ID = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
export const PHOENIX_LOG_AUTHORITY_ID = "GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS";
export const PHOENIX_GLOBAL_CONFIG_ID = "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ";
export const PHOENIX_GLOBAL_VAULT_ID = "csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu";
export const PHOENIX_USD_MINT_ID = "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A";
export const USDC_MINT_ID = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const FLIGHT_PROGRAM_ID = "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W";
export const EMBER_PROGRAM_ID = "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
export const EMBER_STATE_ID = "6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz";
export const EMBER_VAULT_ID = "FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const MEMO_V1_PROGRAM_ID = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
export const LIGHTHOUSE_PROGRAM_ID = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
export const DFLOW_ROUTER_PROGRAM_ID = "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH";
export const JUPITER_V6_PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const JUPITER_ULTRA_ORDER_ENGINE = "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH";
export const DFLOW_RFQ_ORDER_PROGRAMS = [
  "8dybMBo3dhQR49ACuWzZej9WiRzPpNkmpdjH7iBk6ip3",
  "DF1owRfqRoL3MrMETrzP7dxFKcQUwB15NGZ2HAggQFfA",
] as const;

/** Phoenix PlaceMarketOrder 8-byte discriminant (`DISCRIMINANTS.PLACE_MARKET_ORDER`). */
const PLACE_MARKET_ORDER_TAG = new Uint8Array([90, 118, 192, 252, 192, 99, 39, 145]);
/** Flight proxy instruction 8-byte discriminant (`flight.FLIGHT_DISCRIMINANTS.PROXY_INSTRUCTION`). */
const FLIGHT_PROXY_TAG = new Uint8Array([24, 154, 56, 104, 106, 8, 35, 7]);
/** Phoenix `DepositFunds` 8-byte discriminant (`ca2734d33514fa58`). */
const DEPOSIT_FUNDS_TAG = new Uint8Array([0xca, 0x27, 0x34, 0xd3, 0x35, 0x14, 0xfa, 0x58]);
/** Ember `EmberDeposit` 8-byte discriminant (`f223c68952e1f2b6`). */
const EMBER_DEPOSIT_TAG = new Uint8Array([0xf2, 0x23, 0xc6, 0x89, 0x52, 0xe1, 0xf2, 0xb6]);

/** Phoenix `ImmediateOrCancel` packet kind byte inside `PlaceMarketOrder`. */
const PHOENIX_PACKET_IOC = 2;
/** Phoenix Side enum values (`Side.Bid = 0`, `Side.Ask = 1`). */
const PHOENIX_SIDE_BID = 0;
const PHOENIX_SIDE_ASK = 1;
/** Phoenix OrderFlags bitmask (`OrderFlags.ReduceOnly = 128 = 0x80`). */
const PHOENIX_FLAG_REDUCE_ONLY = 0x80;

/** Priority fee cap matching Ryntra's swap and Phoenix relay ceiling (300_000 lamports). */
const MAX_PRIORITY_FEE_LAMPORTS = 300_000n;
const MAX_COMPUTE_UNITS = 1_400_000;
const DEFAULT_CU_PER_IX = 200_000;
const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;

const PERP_ONLY_PROGRAMS = new Set([COMPUTE_BUDGET_PROGRAM_ID, PHOENIX_PROGRAM_ID, FLIGHT_PROGRAM_ID]);
const PERP_WITH_DEPOSIT_PROGRAMS = new Set([
  COMPUTE_BUDGET_PROGRAM_ID,
  PHOENIX_PROGRAM_ID,
  FLIGHT_PROGRAM_ID,
  EMBER_PROGRAM_ID,
  ATA_PROGRAM_ID,
]);
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);
// Top-level SPL Token / Token-2022 discriminants permitted on spot swaps (never Transfer/TransferChecked/Approve/SetAuthority/Burn/Mint/Freeze):
// 1 = InitializeAccount, 16 = InitializeAccount2, 17 = SyncNative, 18 = InitializeAccount3, 21 = InitializeImmutableOwner, 22 = InitializeAccount3/Immutable.
const ALLOWED_SWAP_TOKEN_DISCRIMINANTS = new Set([1, 16, 17, 18, 21, 22]);
const RFQ_PROGRAM_SET = new Set<string>(DFLOW_RFQ_ORDER_PROGRAMS);
const SPOT_ROUTER_PROGRAMS = new Set<string>([
  DFLOW_ROUTER_PROGRAM_ID,
  JUPITER_V6_PROGRAM_ID,
  JUPITER_ULTRA_ORDER_ENGINE,
  ...DFLOW_RFQ_ORDER_PROGRAMS,
]);
const SPOT_HELPER_PROGRAMS = new Set<string>([
  COMPUTE_BUDGET_PROGRAM_ID,
  ATA_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  MEMO_PROGRAM_ID,
  MEMO_V1_PROGRAM_ID,
  LIGHTHOUSE_PROGRAM_ID,
]);

const TEXT_ENCODER = new TextEncoder();

/* -------------------------------------------------------------------- types */

export type ByteCheckResult = Readonly<{ ok: true }> | Readonly<{ ok: false; reason: string }>;

export type EntryBundleExpectation = Readonly<{
  owner: string;
  sizeLots: string;
  orderbook: string;
  /** Optional market spline PDA from review; when supplied, pinned at the final Phoenix account slot. */
  spline?: string;
  /** Optional Ryntra Flight builder address; when supplied (`string` or `null`), pins Flight vs direct Phoenix routing. */
  builder?: string | null;
  allowDeposit: boolean;
  /** Exact micro-USDC deposit expected inside Leg 1 when `allowDeposit === true`. */
  depositMicro?: string;
  /** True when the spot leg uses a co-signed route (DFlow Equities RFQ or JupiterZ maker co-signer). */
  allowMakerCoSigner: boolean;
  /** Optional Phoenix register tx wire (when trader account does not exist yet). */
  registerWire: string | null;
  /** Leg 1: Phoenix FOK short (+ optional USDC deposit). */
  perpShortWire: string;
  /** Leg 2: Spot buy via DFlow / DFlow Equities / Jupiter. */
  spotBuyWire: string;
  /** Leg 3: Conditional unwind — Phoenix reduce-only buy for exact sizeLots. */
  perpUnwindWire: string;
}>;

export type ExitBundleExpectation = Readonly<{
  owner: string;
  sizeLots: string;
  orderbook: string;
  /** Optional market spline PDA from review. */
  spline?: string;
  /** Optional Ryntra Flight builder address. */
  builder?: string | null;
  allowMakerCoSigner: boolean;
  /**
   * Maximum native SOL lamports permitted in a SystemProgram self-wrap transfer on exit.
   * `"0"` forbids all SystemProgram transfers (used for all non-SOL spot sells); when omitted,
   * strictly bounded self-wrap ordering (`transfer < sync < router < close`) still applies.
   */
  maxSolWrapLamports?: string | null;
  /** Leg 1: Phoenix reduce-only buy closing the short (null when spot-only exit). */
  perpCloseWire: string | null;
  /** Leg 2: Spot sell back to USDC (null when unwind-only short close). */
  spotSellWire: string | null;
}>;

/* ----------------------------------------------------------- PDA derivation */

function deriveOwnAta(owner: string, mint: string): string | null {
  try {
    const [pda] = PublicKey.findProgramAddressSync(
      [new PublicKey(owner).toBytes(), new PublicKey(TOKEN_PROGRAM_ID).toBytes(), new PublicKey(mint).toBytes()],
      new PublicKey(ATA_PROGRAM_ID),
    );
    return pda.toBase58();
  } catch {
    return null;
  }
}

function deriveTraderAccount(owner: string): string | null {
  try {
    const [pda] = PublicKey.findProgramAddressSync(
      [TEXT_ENCODER.encode("trader"), new PublicKey(owner).toBytes(), new Uint8Array([0]), new Uint8Array([0])],
      new PublicKey(PHOENIX_PROGRAM_ID),
    );
    return pda.toBase58();
  } catch {
    return null;
  }
}

let cachedFlightGlobalState: string | null = null;
function deriveFlightGlobalState(): string {
  if (!cachedFlightGlobalState) {
    const [pda] = PublicKey.findProgramAddressSync(
      [new PublicKey(PHOENIX_PROGRAM_ID).toBytes(), TEXT_ENCODER.encode("global_state")],
      new PublicKey(FLIGHT_PROGRAM_ID),
    );
    cachedFlightGlobalState = pda.toBase58();
  }
  return cachedFlightGlobalState;
}

function deriveFlightBuilderState(builder: string): string | null {
  try {
    const [pda] = PublicKey.findProgramAddressSync(
      [new PublicKey(PHOENIX_PROGRAM_ID).toBytes(), new PublicKey(builder).toBytes(), TEXT_ENCODER.encode("builder_state")],
      new PublicKey(FLIGHT_PROGRAM_ID),
    );
    return pda.toBase58();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ helpers */

const fail = (reason: string): ByteCheckResult => ({ ok: false, reason });

function bytesPrefixMatch(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (data[i] !== prefix[i]) return false;
  }
  return true;
}

function readU64LE(data: Uint8Array, offset: number): bigint | null {
  if (offset < 0 || offset + 8 > data.length) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getBigUint64(offset, true);
}

function readU32LE(data: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > data.length) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getUint32(offset, true);
}

/**
 * Decodes a Phoenix `ImmediateOrCancelOrderPacket` payload immediately following the
 * 8-byte `PLACE_MARKET_ORDER` discriminant (or Flight proxy wrapper).
 *
 * Layout from `@ellipsis-labs/rise` `getImmediateOrCancelOrderPacketEncoder()`:
 * - [0]      u8  packet kind (2 = ImmediateOrCancel)
 * - [1]      u8  side (0 = Bid, 1 = Ask)
 * - [2]      u8  option tag for priceInTicks (1 = Some -> +8 bytes u64)
 * -          u64 numBaseLots
 * -          u8  option tag for numQuoteLots (0 = None, 1 = Some -> +8 bytes)
 * -          u64 minBaseLotsToFill
 * -          u64 minQuoteLotsToFill
 * -          u8  selfTradeBehavior
 * -          u8  option tag for matchLimit (0 = None, 1 = Some -> +8 bytes)
 * -          u128 clientOrderId (16 bytes)
 * -          u8  option tag for lastValidSlot (0 = None, 1 = Some -> +8 bytes)
 * -          u8  orderFlags (bit 7 = 0x80 = ReduceOnly)
 * -          u8  cancelExisting (bool)
 */
type DecodedPhoenixMarketPacket = Readonly<{
  side: number;
  priceInTicks: bigint | null;
  numBaseLots: bigint;
  numQuoteLots: bigint | null;
  minBaseLotsToFill: bigint;
  orderFlags: number;
  cancelExisting: number;
}>;

function decodeMarketOrderPacket(payload: Uint8Array): DecodedPhoenixMarketPacket | null {
  let pos = 0;
  if (pos + 2 > payload.length) return null;
  if (payload[pos]! !== PHOENIX_PACKET_IOC) return null;
  pos += 1;
  const side = payload[pos]!;
  pos += 1;
  if (side !== PHOENIX_SIDE_BID && side !== PHOENIX_SIDE_ASK) return null;

  // Option<u64> priceInTicks
  if (pos >= payload.length) return null;
  const hasPrice = payload[pos]!;
  pos += 1;
  let priceInTicks: bigint | null = null;
  if (hasPrice === 1) {
    priceInTicks = readU64LE(payload, pos);
    if (priceInTicks === null) return null;
    pos += 8;
  } else if (hasPrice !== 0) {
    return null;
  }

  const numBaseLots = readU64LE(payload, pos);
  if (numBaseLots === null) return null;
  pos += 8;

  // Option<u64> numQuoteLots
  if (pos >= payload.length) return null;
  const hasQuote = payload[pos]!;
  pos += 1;
  let numQuoteLots: bigint | null = null;
  if (hasQuote === 1) {
    numQuoteLots = readU64LE(payload, pos);
    if (numQuoteLots === null) return null;
    pos += 8;
  } else if (hasQuote !== 0) {
    return null;
  }

  const minBaseLotsToFill = readU64LE(payload, pos);
  if (minBaseLotsToFill === null) return null;
  pos += 8;

  // minQuoteLotsToFill (u64) + selfTradeBehavior (u8)
  if (pos + 9 > payload.length) return null;
  pos += 9;

  // Option<u64> matchLimit
  if (pos >= payload.length) return null;
  const hasMatchLimit = payload[pos]!;
  pos += 1;
  if (hasMatchLimit === 1) pos += 8;
  else if (hasMatchLimit !== 0) return null;

  // clientOrderId (u128 = 16 bytes)
  if (pos + 16 > payload.length) return null;
  pos += 16;

  // Option<u64> lastValidSlot
  if (pos >= payload.length) return null;
  const hasLastSlot = payload[pos]!;
  pos += 1;
  if (hasLastSlot === 1) pos += 8;
  else if (hasLastSlot !== 0) return null;

  if (pos + 2 !== payload.length) return null;
  const orderFlags = payload[pos]!;
  const cancelExisting = payload[pos + 1]!;
  if (cancelExisting !== 0 && cancelExisting !== 1) return null;
  return { side, priceInTicks, numBaseLots, numQuoteLots, minBaseLotsToFill, orderFlags, cancelExisting };
}

export type DecodedFundingWire = Readonly<Omit<DecodedSwapWire, "version"> & { version: "legacy" | 0 | 1 }>;

function bytesEqualExact(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let i = 0; i < left.byteLength; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/**
 * Browser-and-server canonical decoder supporting legacy, v0, and v1 Solana wire transactions.
 * Reuses `decodeSwapWire` for v0/v1 and applies the same strict canonical message, envelope,
 * header, static-key uniqueness, and instruction-index bounds checks for legacy transactions.
 */
export function decodeFundingWire(wireBase64: string): DecodedFundingWire | null {
  const raw = decodeCanonicalWireBase64(wireBase64);
  if (!raw || raw.byteLength === 0) return null;
  const swapDecoded = decodeSwapWire(raw);
  if (swapDecoded.ok) return swapDecoded.wire;
  if (swapDecoded.kind !== "VERSION_UNSUPPORTED" || swapDecoded.version !== "legacy") return null;
  if (raw.byteLength > V0_MAX_WIRE_BYTES) return null;

  try {
    const decoded = getTransactionDecoder().decode(raw);
    const messageBytes = Uint8Array.from(decoded.messageBytes as unknown as Uint8Array);
    const [compiled, messageEnd] = getCompiledTransactionMessageDecoder().read(messageBytes, 0);
    if (messageEnd !== messageBytes.byteLength || compiled.version !== "legacy") return null;
    const reencodedMsg = Uint8Array.from(getCompiledTransactionMessageEncoder().encode(compiled as never));
    if (!bytesEqualExact(reencodedMsg, messageBytes)) return null;
    const reencodedTx = Uint8Array.from(getTransactionEncoder().encode(decoded));
    if (!bytesEqualExact(reencodedTx, raw)) return null;

    const staticAccounts = compiled.staticAccounts.map(String);
    const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = compiled.header;
    if (
      staticAccounts.length === 0 ||
      numSignerAccounts < 1 ||
      numSignerAccounts > staticAccounts.length ||
      numReadonlySignerAccounts >= numSignerAccounts ||
      numReadonlyNonSignerAccounts > staticAccounts.length - numSignerAccounts
    ) {
      return null;
    }
    if (new Set(staticAccounts).size !== staticAccounts.length) return null;
    const signatures = decoded.signatures as unknown as Readonly<Record<string, Uint8Array | null>>;
    if (Object.keys(signatures).length !== numSignerAccounts) return null;

    const instructions: SwapWireInstruction[] = [];
    for (const ix of compiled.instructions ?? []) {
      if (ix.programAddressIndex < 0 || ix.programAddressIndex >= staticAccounts.length) return null;
      const accountIndices = ix.accountIndices ? [...ix.accountIndices] : [];
      if (accountIndices.some((idx) => idx < 0 || idx >= staticAccounts.length)) return null;
      instructions.push({
        programAddressIndex: ix.programAddressIndex,
        accountIndices,
        data: ix.data ? Uint8Array.from(ix.data) : new Uint8Array(),
      });
    }

    return {
      version: "legacy",
      header: {
        numSignerAccounts,
        numReadonlySignerAccounts,
        numReadonlyNonSignerAccounts,
      },
      staticAccounts,
      lifetimeToken: String(compiled.lifetimeToken),
      instructions,
      addressTableLookups: [],
      v1Config: null,
      messageBytes,
      signatures,
      wireBytes: raw.byteLength,
    };
  } catch {
    return null;
  }
}

function isStaticSigner(wire: DecodedFundingWire, index: number): boolean {
  return index >= 0 && index < wire.header.numSignerAccounts;
}

function isStaticWritable(wire: DecodedFundingWire, index: number): boolean {
  const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = wire.header;
  if (index < 0 || index >= wire.staticAccounts.length) return false;
  if (index < numSignerAccounts) {
    return index < numSignerAccounts - numReadonlySignerAccounts;
  }
  return index < wire.staticAccounts.length - numReadonlyNonSignerAccounts;
}

/** Verifies ComputeBudget / v1 config priority fee and runtime bounds for any legacy/v0/v1 transaction. */
function checkPriorityFee(wire: DecodedFundingWire): ByteCheckResult {
  if (wire.version === 1) {
    const cfg = wire.v1Config;
    if (!cfg) return fail("v1 transaction is missing its message config.");
    if (cfg.heapSize !== null) return fail("v1 heap size override is not permitted.");
    if (cfg.computeUnitLimit !== null && (cfg.computeUnitLimit <= 0 || cfg.computeUnitLimit > MAX_COMPUTE_UNITS)) {
      return fail("v1 compute unit limit is out of bounds.");
    }
    if (
      cfg.loadedAccountsDataSizeLimit !== null &&
      (cfg.loadedAccountsDataSizeLimit <= 0 || cfg.loadedAccountsDataSizeLimit > SWAP_MAX_LOADED_ACCOUNTS_DATA)
    ) {
      return fail("v1 loaded accounts data size limit is out of bounds.");
    }
    if ((cfg.priorityFeeLamports ?? 0n) > MAX_PRIORITY_FEE_LAMPORTS) {
      return fail("v1 priority fee exceeds ceiling.");
    }
    for (const ix of wire.instructions) {
      if ((wire.staticAccounts[ix.programAddressIndex] ?? "") === COMPUTE_BUDGET_PROGRAM_ID) {
        return fail("v1 transaction must not invoke ComputeBudget program directly.");
      }
    }
    return { ok: true };
  }

  let unitLimit: number | null = null;
  let unitPrice: bigint | null = null;
  let loadedLimit: number | null = null;
  let nonBudgetCount = 0;
  for (const ix of wire.instructions) {
    const program = wire.staticAccounts[ix.programAddressIndex] ?? "";
    if (program !== COMPUTE_BUDGET_PROGRAM_ID) {
      nonBudgetCount += 1;
      continue;
    }
    const data = ix.data;
    if (!data || data.length === 0) return fail("Empty ComputeBudget instruction.");
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data[0] === 2 && data.length === 5 && unitLimit === null) {
      unitLimit = view.getUint32(1, true);
      if (unitLimit <= 0 || unitLimit > MAX_COMPUTE_UNITS) return fail("Compute unit limit out of bounds.");
      continue;
    }
    if (data[0] === 3 && data.length === 9 && unitPrice === null) {
      unitPrice = view.getBigUint64(1, true);
      continue;
    }
    if (data[0] === 4 && data.length === 5 && loadedLimit === null) {
      loadedLimit = view.getUint32(1, true);
      if (loadedLimit <= 0 || loadedLimit > SWAP_MAX_LOADED_ACCOUNTS_DATA) {
        return fail("Loaded accounts data size limit out of bounds.");
      }
      continue;
    }
    return fail("Unsupported or duplicate ComputeBudget instruction.");
  }

  const effectiveLimit = unitLimit ?? Math.min(MAX_COMPUTE_UNITS, Math.max(1, nonBudgetCount) * DEFAULT_CU_PER_IX);
  const feeLamports =
    (BigInt(effectiveLimit) * (unitPrice ?? 0n) + MICRO_LAMPORTS_PER_LAMPORT - 1n) / MICRO_LAMPORTS_PER_LAMPORT;
  if (feeLamports > MAX_PRIORITY_FEE_LAMPORTS) {
    return fail("Transaction priority fee exceeds safety ceiling.");
  }
  return { ok: true };
}

function checkPhoenixOrderTx(
  wireBase64: string,
  expected: Readonly<{
    owner: string;
    sizeLots: bigint;
    orderbook: string;
    spline?: string;
    builder?: string | null;
    side: "short" | "close";
    requireFok: boolean;
    requireReduceOnly: boolean;
    allowDeposit: boolean;
    depositMicro: bigint | null;
  }>,
): ByteCheckResult {
  const wire = decodeFundingWire(wireBase64);
  if (!wire) return fail("Phoenix order wire could not be decoded.");
  if (wire.addressTableLookups.length > 0) return fail("Phoenix order must not use address lookup tables.");
  if (wire.staticAccounts[0] !== expected.owner) return fail("Phoenix order fee payer does not match wallet.");
  if (wire.header.numSignerAccounts !== 1) return fail("Phoenix order must require exactly 1 signer (wallet).");
  if (wire.instructions.length === 0) return fail("Phoenix order has no instructions.");
  const feeOk = checkPriorityFee(wire);
  if (!feeOk.ok) return feeOk;

  const trader = deriveTraderAccount(expected.owner);
  const ownUsdc = deriveOwnAta(expected.owner, USDC_MINT_ID);
  const ownPhoenixUsd = deriveOwnAta(expected.owner, PHOENIX_USD_MINT_ID);
  if (!trader || !ownUsdc || !ownPhoenixUsd) {
    return fail("Invalid wallet address for Phoenix PDA derivation.");
  }

  const allowed = expected.allowDeposit ? PERP_WITH_DEPOSIT_PROGRAMS : PERP_ONLY_PROGRAMS;
  let matchedOrders = 0;
  let emberDepositCount = 0;
  let phoenixDepositCount = 0;

  for (const ix of wire.instructions) {
    const program = wire.staticAccounts[ix.programAddressIndex] ?? "";
    if (!allowed.has(program)) {
      return fail(`Phoenix transaction calls unexpected program ${program}.`);
    }
    const keys = ix.accountIndices.map((idx) => wire.staticAccounts[idx] ?? "");
    for (const idx of ix.accountIndices) {
      if (isStaticSigner(wire, idx) && wire.staticAccounts[idx] !== expected.owner) {
        return fail("Phoenix transaction names a signer other than the wallet.");
      }
    }

    if (program === COMPUTE_BUDGET_PROGRAM_ID) continue;

    if (program === ATA_PROGRAM_ID) {
      if (!expected.allowDeposit) return fail("Unexpected ATA creation inside Phoenix transaction.");
      const ownMintMatch =
        (keys[3] === USDC_MINT_ID && keys[1] === ownUsdc) ||
        (keys[3] === PHOENIX_USD_MINT_ID && keys[1] === ownPhoenixUsd);
      if (
        !(
          ix.data.length === 1 &&
          ix.data[0] === 1 &&
          keys[0] === expected.owner &&
          keys[2] === expected.owner &&
          ownMintMatch
        )
      ) {
        return fail("ATA instruction inside Phoenix transaction is not owner's USDC/PhoenixUSD CreateIdempotent.");
      }
      continue;
    }

    if (program === EMBER_PROGRAM_ID) {
      if (!expected.allowDeposit) return fail("Unexpected Ember instruction inside Phoenix transaction.");
      if (!bytesPrefixMatch(ix.data, EMBER_DEPOSIT_TAG) || ix.data.length !== 16) {
        return fail("Ember instruction is not EmberDeposit.");
      }
      const amount = readU64LE(ix.data, 8);
      if (amount === null || amount <= 0n) return fail("EmberDeposit carries invalid amount.");
      if (expected.depositMicro !== null && amount !== expected.depositMicro) {
        return fail("EmberDeposit amount does not match reviewed deposit.");
      }
      const exactKeys =
        keys[0] === expected.owner &&
        keys[1] === EMBER_STATE_ID &&
        keys[2] === USDC_MINT_ID &&
        keys[3] === PHOENIX_USD_MINT_ID &&
        keys[4] === ownUsdc &&
        keys[5] === ownPhoenixUsd &&
        keys[6] === EMBER_VAULT_ID;
      if (!exactKeys) return fail("EmberDeposit accounts do not match wallet's USDC and PhoenixUSD accounts.");
      emberDepositCount += 1;
      continue;
    }

    if (program === PHOENIX_PROGRAM_ID && bytesPrefixMatch(ix.data, DEPOSIT_FUNDS_TAG)) {
      if (!expected.allowDeposit) return fail("Unexpected DepositFunds instruction inside Phoenix transaction.");
      if (ix.data.length !== 16) return fail("Phoenix DepositFunds instruction has invalid length.");
      const amount = readU64LE(ix.data, 8);
      if (amount === null || amount <= 0n) return fail("Phoenix DepositFunds carries invalid amount.");
      if (expected.depositMicro !== null && amount !== expected.depositMicro) {
        return fail("Phoenix DepositFunds amount does not match reviewed deposit.");
      }
      const exactKeys =
        keys[3] === expected.owner &&
        keys[4] === ownPhoenixUsd &&
        keys[5] === trader &&
        keys[6] === PHOENIX_GLOBAL_VAULT_ID;
      if (!exactKeys) return fail("Phoenix DepositFunds accounts do not match wallet's trader account.");
      phoenixDepositCount += 1;
      continue;
    }

    // Must be either direct Phoenix PlaceMarketOrder or Flight-wrapped PlaceMarketOrder — NEVER fall through silently!
    let phoenixKeys: readonly string[];
    let phoenixIndices: readonly number[];
    let packetBytes: Uint8Array;

    if (program === FLIGHT_PROGRAM_ID) {
      if (expected.builder === null) {
        return fail("Phoenix transaction routes through Flight when no builder is expected.");
      }
      if (!bytesPrefixMatch(ix.data, FLIGHT_PROXY_TAG)) {
        return fail("Flight instruction is not a standard ProxyInstruction.");
      }
      const inner = ix.data.subarray(FLIGHT_PROXY_TAG.length);
      if (!bytesPrefixMatch(inner, PLACE_MARKET_ORDER_TAG)) {
        return fail("Flight ProxyInstruction does not wrap Phoenix PlaceMarketOrder.");
      }
      if (keys.length < 13) return fail("Flight ProxyInstruction has too few accounts.");
      const builderKey = keys[2] ?? "";
      if (typeof expected.builder === "string" && expected.builder.length > 0 && builderKey !== expected.builder) {
        return fail("Flight ProxyInstruction names an unexpected builder.");
      }
      const builderTrader = deriveTraderAccount(builderKey);
      const builderState = deriveFlightBuilderState(builderKey);
      const flightGlobal = deriveFlightGlobalState();
      if (
        !builderTrader ||
        !builderState ||
        keys[0] !== flightGlobal ||
        keys[1] !== PHOENIX_PROGRAM_ID ||
        keys[3] !== builderTrader ||
        keys[4] !== builderState ||
        keys[5] !== expected.owner
      ) {
        return fail("Flight ProxyInstruction header accounts do not match expected Phoenix Flight layout.");
      }
      phoenixKeys = keys.slice(6);
      phoenixIndices = ix.accountIndices.slice(6);
      packetBytes = inner.subarray(PLACE_MARKET_ORDER_TAG.length);
    } else if (program === PHOENIX_PROGRAM_ID) {
      if (typeof expected.builder === "string" && expected.builder.length > 0) {
        return fail("Phoenix transaction bypassed expected Flight builder.");
      }
      if (!bytesPrefixMatch(ix.data, PLACE_MARKET_ORDER_TAG)) {
        return fail("Phoenix transaction carries an unexpected Phoenix instruction.");
      }
      phoenixKeys = keys;
      phoenixIndices = ix.accountIndices;
      packetBytes = ix.data.subarray(PLACE_MARKET_ORDER_TAG.length);
    } else {
      return fail(`Unexpected instruction for program ${program}.`);
    }

    // Strict positional Phoenix PlaceMarketOrder account checks (matches lib/phoenix/orders.ts:604-618).
    const n = phoenixKeys.length;
    if (
      n < 7 ||
      phoenixKeys[0] !== PHOENIX_PROGRAM_ID ||
      phoenixKeys[1] !== PHOENIX_LOG_AUTHORITY_ID ||
      phoenixKeys[2] !== PHOENIX_GLOBAL_CONFIG_ID ||
      phoenixKeys[3] !== expected.owner ||
      !isStaticSigner(wire, phoenixIndices[3]!) ||
      phoenixKeys[4] !== trader ||
      !isStaticWritable(wire, phoenixIndices[4]!) ||
      phoenixKeys[n - 2] !== expected.orderbook ||
      (expected.spline && phoenixKeys[n - 1] !== expected.spline)
    ) {
      return fail("Phoenix PlaceMarketOrder accounts do not match wallet, trader account, or reviewed market.");
    }

    const packet = decodeMarketOrderPacket(packetBytes);
    if (!packet) return fail("Phoenix PlaceMarketOrder packet could not be decoded.");

    const wantSide = expected.side === "short" ? PHOENIX_SIDE_ASK : PHOENIX_SIDE_BID;
    if (packet.side !== wantSide) {
      return fail(`Phoenix order side mismatch: expected ${expected.side}.`);
    }
    if (packet.priceInTicks === null || packet.priceInTicks <= 0n) {
      return fail("Phoenix market order must carry an explicit priceInTicks bound.");
    }
    if (packet.numQuoteLots !== null) {
      return fail("Phoenix market order must not specify numQuoteLots.");
    }
    if (packet.cancelExisting !== 0) {
      return fail("Phoenix market order must not cancel unrelated resting orders.");
    }
    if (packet.numBaseLots !== expected.sizeLots) {
      return fail("Phoenix order sizeLots does not match reviewed size.");
    }
    if (expected.requireFok && packet.minBaseLotsToFill !== expected.sizeLots) {
      return fail("Phoenix short leg must be Fill-Or-Kill (minBaseLotsToFill === sizeLots).");
    }
    const wantFlags = expected.requireReduceOnly ? PHOENIX_FLAG_REDUCE_ONLY : 0;
    if (packet.orderFlags !== wantFlags) {
      return fail(
        expected.requireReduceOnly
          ? "Phoenix unwind/exit leg must carry exact ReduceOnly flag."
          : "Phoenix entry short leg must carry exact OrderFlags.None.",
      );
    }
    matchedOrders += 1;
  }

  if (matchedOrders !== 1) {
    return fail(`Expected exactly 1 Phoenix market order instruction, found ${matchedOrders}.`);
  }
  if (expected.allowDeposit) {
    if (emberDepositCount !== 1 || phoenixDepositCount !== 1) {
      return fail("Phoenix deposit leg must carry exactly one EmberDeposit and one DepositFunds instruction.");
    }
  } else if (emberDepositCount !== 0 || phoenixDepositCount !== 0) {
    return fail("Phoenix order carries unexpected deposit instructions.");
  }
  return { ok: true };
}

function checkSpotSwapTx(
  wireBase64: string,
  expected: Readonly<{ owner: string; allowMakerCoSigner: boolean; maxSolWrapLamports: bigint | null }>,
): ByteCheckResult {
  const wire = decodeFundingWire(wireBase64);
  if (!wire) return fail("Spot swap wire could not be decoded.");
  if (wire.staticAccounts[0] !== expected.owner) return fail("Spot swap fee payer does not match wallet.");
  let ownerBytes: Uint8Array;
  try {
    ownerBytes = new PublicKey(expected.owner).toBytes();
  } catch {
    return fail("Spot swap expected owner is not a valid Solana public key.");
  }
  const maxSigners = expected.allowMakerCoSigner ? 2 : 1;
  if (wire.header.numSignerAccounts < 1 || wire.header.numSignerAccounts > maxSigners) {
    return fail(`Spot swap signer count ${wire.header.numSignerAccounts} exceeds allowed ${maxSigners}.`);
  }
  if (wire.instructions.length === 0) return fail("Spot swap has no instructions.");
  const feeOk = checkPriorityFee(wire);
  if (!feeOk.ok) return feeOk;

  // Track exact instruction positions so CloseAccount can NEVER precede InitializeAccount*/System.transfer/SyncNative/Router.
  const syncedPositions = new Map<number, number[]>();
  const closeEntries: Array<{ ix: SwapWireInstruction; pos: number }> = [];
  const takerCreatedIndices = new Set<number>();
  const routerPositions: number[] = [];

  for (let pos = 0; pos < wire.instructions.length; pos += 1) {
    const ix = wire.instructions[pos]!;
    const program = wire.staticAccounts[ix.programAddressIndex] ?? "";
    if (SPOT_ROUTER_PROGRAMS.has(program)) {
      routerPositions.push(pos);
    }
    if (TOKEN_PROGRAMS.has(program)) {
      if (ix.data[0] === 17 && typeof ix.accountIndices[0] === "number") {
        const list = syncedPositions.get(ix.accountIndices[0]);
        if (list) list.push(pos);
        else syncedPositions.set(ix.accountIndices[0], [pos]);
      } else if (ix.data[0] === 9) {
        closeEntries.push({ ix, pos });
      }
    }
    if (program === ATA_PROGRAM_ID) {
      const disc = ix.data.length > 0 ? ix.data[0] : 0;
      const isCreate = ix.data.length === 0 || (ix.data.length === 1 && (disc === 0 || disc === 1));
      if (!isCreate || ix.accountIndices[0] !== 0 || ix.accountIndices[2] !== 0 || typeof ix.accountIndices[1] !== "number") {
        return fail("Spot swap ATA instruction does not create a token account owned and paid by the wallet.");
      }
      if (ix.accountIndices[1] > 0) takerCreatedIndices.add(ix.accountIndices[1]);
    }
  }

  if (closeEntries.length > 1) {
    return fail("Spot swap closes more than one token account.");
  }

  let closedWrapIndex: number | null = null;
  let closedWrapPos: number | null = null;
  if (closeEntries.length === 1) {
    const { ix: closeIx, pos: closePos } = closeEntries[0]!;
    const [sourceIdx, destIdx, authIdx] = closeIx.accountIndices;
    if (sourceIdx === undefined || sourceIdx === 0 || destIdx !== 0 || authIdx !== 0) {
      return fail("Spot swap CloseAccount does not return lamports to the wallet under wallet authority.");
    }
    // CloseAccount MUST happen after at least one swap/RFQ router instruction so it only unwraps/sweeps after the trade.
    if (routerPositions.length === 0 || !routerPositions.some((rp) => rp < closePos)) {
      return fail("Spot swap CloseAccount appears before any swap router instruction.");
    }
    closedWrapIndex = sourceIdx;
    closedWrapPos = closePos;
  }

  const isTakerAccountIndex = (idx: number | undefined): boolean =>
    typeof idx === "number" && (idx === closedWrapIndex || takerCreatedIndices.has(idx));

  let routerCount = 0;
  let rfqCount = 0;
  let totalSolWrapLamports = 0n;

  for (let pos = 0; pos < wire.instructions.length; pos += 1) {
    const ix = wire.instructions[pos]!;
    const program = wire.staticAccounts[ix.programAddressIndex] ?? "";
    if (!program) return fail("Spot swap instruction names an out-of-range program.");

    if (SPOT_ROUTER_PROGRAMS.has(program)) {
      routerCount += 1;
      if (RFQ_PROGRAM_SET.has(program)) rfqCount += 1;
      continue;
    }

    if (!SPOT_HELPER_PROGRAMS.has(program)) {
      return fail(`Spot swap calls unapproved top-level program ${program}.`);
    }

    if (program === COMPUTE_BUDGET_PROGRAM_ID || program === ATA_PROGRAM_ID) continue;

    if (program === MEMO_PROGRAM_ID || program === MEMO_V1_PROGRAM_ID) {
      for (const idx of ix.accountIndices) {
        if (isStaticSigner(wire, idx) && wire.staticAccounts[idx] !== expected.owner) {
          return fail("Spot swap Memo instruction names an unexpected signer.");
        }
      }
      continue;
    }

    if (program === LIGHTHOUSE_PROGRAM_ID) {
      if (ix.data.length === 0 || ix.data[0]! < 2 || ix.data[0]! > 13) {
        return fail("Spot swap carries an unsafe Lighthouse instruction.");
      }
      continue;
    }

    if (TOKEN_PROGRAMS.has(program)) {
      const tag = ix.data[0];
      if (tag === 9) continue; // Already validated above.
      if (ix.data.length === 0 || tag === undefined || !ALLOWED_SWAP_TOKEN_DISCRIMINANTS.has(tag)) {
        return fail("Spot swap carries a forbidden top-level token mutation (Transfer/Approve/SetAuthority/Burn/Mint/Freeze).");
      }
      const targetIdx = ix.accountIndices[0];
      if (!isTakerAccountIndex(targetIdx)) {
        return fail("Spot swap token initialize/sync is not bound to an account opened or closed for the wallet.");
      }
      if (closedWrapIndex !== null && targetIdx === closedWrapIndex && closedWrapPos !== null && pos >= closedWrapPos) {
        return fail("Spot swap token initialize/sync appears after CloseAccount on the same account.");
      }
      if (tag === 1) {
        // InitializeAccount: [account, mint, owner, rent]
        if (ix.accountIndices.length < 3 || ix.accountIndices[2] !== 0) {
          return fail("Spot swap InitializeAccount does not assign ownership to the wallet.");
        }
      } else if (tag === 16 || tag === 18) {
        // InitializeAccount2 / InitializeAccount3: [tag (1 byte), owner pubkey (32 bytes)]
        if (ix.data.length !== 33 || !bytesEqualExact(ix.data.subarray(1, 33), ownerBytes)) {
          return fail("Spot swap InitializeAccount2/3 does not assign ownership to the wallet.");
        }
      }
      continue;
    }

    if (program === SYSTEM_PROGRAM_ID) {
      const transferTag = readU32LE(ix.data, 0);
      const lamports = readU64LE(ix.data, 4);
      const destIdx = ix.accountIndices[1];
      if (
        expected.maxSolWrapLamports === 0n ||
        ix.data.length !== 12 ||
        transferTag !== 2 ||
        lamports === null ||
        lamports <= 0n ||
        ix.accountIndices[0] !== 0 ||
        destIdx === undefined ||
        closedWrapIndex === null ||
        closedWrapPos === null ||
        destIdx !== closedWrapIndex ||
        pos >= closedWrapPos
      ) {
        return fail("Spot swap System instruction is not a bounded wallet self-wrap transfer.");
      }
      // Require SyncNative on destIdx strictly between this transfer and CloseAccount, and a router call before CloseAccount.
      const syncs = syncedPositions.get(destIdx) ?? [];
      if (!syncs.some((sp) => sp > pos && sp < closedWrapPos)) {
        return fail("Spot swap self-wrap transfer is not followed by SyncNative before CloseAccount.");
      }
      totalSolWrapLamports += lamports;
      if (expected.maxSolWrapLamports !== null && totalSolWrapLamports > expected.maxSolWrapLamports) {
        return fail("Spot swap self-wrap SOL transfer exceeds reviewed sell amount.");
      }
      continue;
    }
  }

  if (routerCount === 0) {
    return fail("Spot swap contains no recognized swap or RFQ router instruction.");
  }

  if (wire.header.numSignerAccounts === 2) {
    if (!expected.allowMakerCoSigner) {
      return fail("Spot swap has an unexpected co-signer.");
    }
    const coSigner = wire.staticAccounts[1];
    const coSig = coSigner ? wire.signatures[coSigner] : null;
    const isPreSigned = Boolean(coSig && coSig.some((b) => b !== 0));
    const isRfqReadonlyMaker = rfqCount > 0 && wire.header.numReadonlySignerAccounts >= 1;
    if (!isRfqReadonlyMaker && !isPreSigned) {
      return fail("Spot swap second signer must be a read-only RFQ maker or a pre-signed router co-signer.");
    }
  }

  return { ok: true };
}

/* ----------------------------------------------------------- public exports */

/**
 * Verifies every transaction in an entry batch BEFORE opening the wallet prompt.
 */
export function verifyFundingEntryBytes(expected: EntryBundleExpectation): ByteCheckResult {
  if (!/^\d{1,20}$/.test(expected.sizeLots) || BigInt(expected.sizeLots) <= 0n) {
    return fail("Invalid expected sizeLots.");
  }
  const sizeLots = BigInt(expected.sizeLots);
  let depositMicro: bigint | null = null;
  if (expected.allowDeposit) {
    if (
      typeof expected.depositMicro !== "string" ||
      !/^\d{1,20}$/.test(expected.depositMicro) ||
      BigInt(expected.depositMicro) <= 0n
    ) {
      return fail("Invalid or missing expected depositMicro.");
    }
    depositMicro = BigInt(expected.depositMicro);
  }

  if (expected.registerWire !== null) {
    return fail("Inline Phoenix registration is not permitted in funding entry batches.");
  }

  const leg1 = checkPhoenixOrderTx(expected.perpShortWire, {
    owner: expected.owner,
    sizeLots,
    orderbook: expected.orderbook,
    ...(expected.spline !== undefined ? { spline: expected.spline } : {}),
    ...(expected.builder !== undefined ? { builder: expected.builder } : {}),
    side: "short",
    requireFok: true,
    requireReduceOnly: false,
    allowDeposit: expected.allowDeposit,
    depositMicro,
  });
  if (!leg1.ok) return leg1;

  // Entry spot buy ALWAYS pays USDC, never native SOL -> strictly forbid SystemProgram.transfer (`maxSolWrapLamports: 0n`).
  const leg2 = checkSpotSwapTx(expected.spotBuyWire, {
    owner: expected.owner,
    allowMakerCoSigner: expected.allowMakerCoSigner,
    maxSolWrapLamports: 0n,
  });
  if (!leg2.ok) return leg2;

  const leg3 = checkPhoenixOrderTx(expected.perpUnwindWire, {
    owner: expected.owner,
    sizeLots,
    orderbook: expected.orderbook,
    ...(expected.spline !== undefined ? { spline: expected.spline } : {}),
    ...(expected.builder !== undefined ? { builder: expected.builder } : {}),
    side: "close",
    requireFok: false,
    requireReduceOnly: true,
    allowDeposit: false,
    depositMicro: null,
  });
  if (!leg3.ok) return leg3;

  return { ok: true };
}

/**
 * Verifies every transaction in an exit or unwind batch BEFORE opening the wallet prompt.
 */
export function verifyFundingExitBytes(expected: ExitBundleExpectation): ByteCheckResult {
  if (!expected.perpCloseWire && !expected.spotSellWire) {
    return fail("Exit batch contains no transactions.");
  }
  if (expected.perpCloseWire) {
    if (!/^\d{1,20}$/.test(expected.sizeLots) || BigInt(expected.sizeLots) <= 0n) {
      return fail("Invalid expected sizeLots for short close.");
    }
    const closeCheck = checkPhoenixOrderTx(expected.perpCloseWire, {
      owner: expected.owner,
      sizeLots: BigInt(expected.sizeLots),
      orderbook: expected.orderbook,
      ...(expected.spline !== undefined ? { spline: expected.spline } : {}),
      ...(expected.builder !== undefined ? { builder: expected.builder } : {}),
      side: "close",
      requireFok: false,
      requireReduceOnly: true,
      allowDeposit: false,
      depositMicro: null,
    });
    if (!closeCheck.ok) return closeCheck;
  }
  if (expected.spotSellWire) {
    // Fail closed: forbid SystemProgram.transfer (`0n`) unless caller supplies an explicit non-zero cap for a SOL exit.
    let maxSolWrapLamports = 0n;
    if (expected.maxSolWrapLamports !== undefined && expected.maxSolWrapLamports !== null) {
      if (!/^\d{1,20}$/.test(expected.maxSolWrapLamports)) {
        return fail("Invalid expected maxSolWrapLamports.");
      }
      maxSolWrapLamports = BigInt(expected.maxSolWrapLamports);
    }
    const spotCheck = checkSpotSwapTx(expected.spotSellWire, {
      owner: expected.owner,
      allowMakerCoSigner: expected.allowMakerCoSigner,
      maxSolWrapLamports,
    });
    if (!spotCheck.ok) return spotCheck;
  }
  return { ok: true };
}
