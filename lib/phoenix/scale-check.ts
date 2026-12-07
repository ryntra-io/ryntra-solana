/**
 * Pure browser-side verification of unsigned Scale (ladder) transactions before the user's wallet opens.
 *
 * Parses every transaction wire (legacy or Solana v1), checks fee payer, signers, Compute Budget / v1 priority fee
 * caps, exact chunk-0 deposit instructions (EmberDeposit + DepositFunds between the wallet's own accounts and trader
 * PDA — zero arbitrary token/Phoenix instructions), exact Phoenix / Flight accounts (trader, orderbook, spline,
 * Flight global/builder PDAs, plain proxy only), and decodes every Phoenix `PlaceLimitOrder` / `PostOnly` instruction
 * byte-for-byte (all 46 / 47 bytes including slide=0, cancelExisting=0, exact orderFlags, and zero option tags)
 * against the user-originated ladder expectations. Zero Node modules.
 */

import { PublicKey } from "@solana/web3.js";

import { viewOfWire, type TxView } from "../solana/v1-tx.ts";
import type { OrderReview, PerpSide } from "./orders-model.ts";

const PHOENIX_PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
const PHOENIX_LOG_AUTHORITY = "GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS";
const PHOENIX_GLOBAL_CONFIG = "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ";
const PHOENIX_GLOBAL_VAULT = "csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu";
const FLIGHT_PROGRAM = "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const EMBER_PROGRAM = "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
const EMBER_STATE = "6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz";
const EMBER_VAULT = "FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PHOENIX_USD_MINT = "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

const PLACE_LIMIT_TAG = Uint8Array.from([0x6c, 0xb0, 0x21, 0xba, 0x92, 0xe5, 0x01, 0xc5]);
const FLIGHT_PROXY_TAG = Uint8Array.from([0x18, 0x9a, 0x38, 0x68, 0x6a, 0x08, 0x23, 0x07]);
const DEPOSIT_FUNDS_TAG = Uint8Array.from([0xca, 0x27, 0x34, 0xd3, 0x35, 0x14, 0xfa, 0x58]);
const EMBER_DEPOSIT_TAG = Uint8Array.from([0xf2, 0x23, 0xc6, 0x89, 0x52, 0xe1, 0xf2, 0xb6]);
const REDUCE_ONLY_FLAG = 0x80;

const MAX_PRIORITY_LAMPORTS = 5_000_000n;
const MAX_COMPUTE_UNITS = 1_400_000;
const MAX_LOADED_BYTES = 64 * 1024 * 1024;

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

const startsWith = (data: Uint8Array, prefix: Uint8Array): boolean =>
  data.length >= prefix.length && prefix.every((byte, idx) => data[idx] === byte);

function readU32LE(data: Uint8Array, offset: number): number {
  const view = new DataView(data.buffer, data.byteOffset + offset, 4);
  return view.getUint32(0, true);
}

function readU64LE(data: Uint8Array, offset: number): bigint {
  const view = new DataView(data.buffer, data.byteOffset + offset, 8);
  const lo = BigInt(view.getUint32(0, true));
  const hi = BigInt(view.getUint32(4, true));
  return lo | (hi << 32n);
}

const PHOENIX_KEY = new PublicKey(PHOENIX_PROGRAM);
const FLIGHT_KEY = new PublicKey(FLIGHT_PROGRAM);
const TOKEN_KEY = new PublicKey(TOKEN_PROGRAM);
const ATA_KEY = new PublicKey(ATA_PROGRAM);

function traderPda(owner: string): string {
  const [pda] = PublicKey.findProgramAddressSync(
    [utf8("trader"), new PublicKey(owner).toBytes(), Uint8Array.from([0]), Uint8Array.from([0])],
    PHOENIX_KEY,
  );
  return pda.toBase58();
}

function ownAtaPda(owner: string, mint: string): string {
  const [pda] = PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBytes(), TOKEN_KEY.toBytes(), new PublicKey(mint).toBytes()],
    ATA_KEY,
  );
  return pda.toBase58();
}

let cachedFlightGlobal: string | null = null;
function flightGlobalPda(): string {
  if (!cachedFlightGlobal) {
    const [pda] = PublicKey.findProgramAddressSync([PHOENIX_KEY.toBytes(), utf8("global_state")], FLIGHT_KEY);
    cachedFlightGlobal = pda.toBase58();
  }
  return cachedFlightGlobal;
}

function flightBuilderStatePda(builder: string): string {
  const [pda] = PublicKey.findProgramAddressSync([PHOENIX_KEY.toBytes(), new PublicKey(builder).toBytes(), utf8("builder_state")], FLIGHT_KEY);
  return pda.toBase58();
}

let cachedFlightCollateralAuth: string | null = null;
function flightCollateralAuthPda(): string {
  if (!cachedFlightCollateralAuth) {
    const [pda] = PublicKey.findProgramAddressSync([utf8("collateral_transfer_authority"), PHOENIX_KEY.toBytes()], FLIGHT_KEY);
    cachedFlightCollateralAuth = pda.toBase58();
  }
  return cachedFlightCollateralAuth;
}

/** Validates compute-budget settings on both v1 header config and legacy ComputeBudget instructions. */
export function computeBudgetRefusal(view: TxView, maxPriorityLamports: bigint = MAX_PRIORITY_LAMPORTS): string | null {
  if (view.format === "v1") {
    const cfg = view.config;
    if (cfg) {
      if (cfg.heapSize !== null) return "Transaction requests extra heap.";
      if (cfg.priorityFeeLamports !== null && cfg.priorityFeeLamports > maxPriorityLamports) {
        return "Transaction priority fee exceeds safety cap.";
      }
      if (cfg.computeUnitLimit !== null && (cfg.computeUnitLimit < 1 || cfg.computeUnitLimit > MAX_COMPUTE_UNITS)) {
        return "Transaction compute unit limit is out of bounds.";
      }
      if (cfg.loadedAccountsDataSizeLimit !== null && cfg.loadedAccountsDataSizeLimit > MAX_LOADED_BYTES) {
        return "Transaction loaded account data limit is out of bounds.";
      }
    }
    for (const ix of view.instructions) {
      if (ix.programId === COMPUTE_BUDGET) return "Unexpected ComputeBudget instruction in v1 transaction.";
    }
    return null;
  }

  let unitLimit: number | null = null;
  let unitPriceMicroLamports: bigint | null = null;
  for (const ix of view.instructions) {
    if (ix.programId !== COMPUTE_BUDGET) continue;
    const bytes = new Uint8Array(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
    if (bytes.length < 1) return "Malformed ComputeBudget instruction.";
    const disc = bytes[0];
    if (disc === 2) {
      if (bytes.length !== 5) return "Malformed SetComputeUnitLimit instruction.";
      const units = readU32LE(bytes, 1);
      if (units < 1 || units > MAX_COMPUTE_UNITS) return "Compute unit limit out of bounds.";
      unitLimit = units;
    } else if (disc === 3) {
      if (bytes.length !== 9) return "Malformed SetComputeUnitPrice instruction.";
      unitPriceMicroLamports = readU64LE(bytes, 1);
    } else if (disc === 4) {
      if (bytes.length !== 5) return "Malformed SetLoadedAccountsDataSizeLimit instruction.";
      const limit = readU32LE(bytes, 1);
      if (limit > MAX_LOADED_BYTES) return "Loaded accounts data size limit out of bounds.";
    } else {
      return "Disallowed ComputeBudget instruction.";
    }
  }
  if (unitPriceMicroLamports !== null) {
    const units = BigInt(unitLimit ?? MAX_COMPUTE_UNITS);
    const feeLamports = (units * unitPriceMicroLamports + 999_999n) / 1_000_000n;
    if (feeLamports > maxPriorityLamports) return "Transaction priority fee exceeds safety cap.";
  }
  return null;
}

type DecodedLimit = Readonly<{
  postOnly: boolean;
  bid: boolean;
  priceTicks: bigint;
  sizeLots: bigint;
  reduceOnly: boolean;
}>;

/**
 * Decodes and strictly validates every byte of a Phoenix `PlaceLimitOrder` (`PostOnly` = 46 B or `Limit` = 47 B).
 * Rejects non-zero clientOrderId, slide=true, cancelExisting=true, unexpected orderFlags bits, non-zero
 * selfTradeBehavior, or option tags (matchLimit / lastValidSlot).
 */
function decodeLimitPacket(raw: Uint8Array): DecodedLimit | null {
  if (!startsWith(raw, PLACE_LIMIT_TAG) || raw.length < 46) return null;
  const kind = raw[8];
  if (kind !== 0 && kind !== 1) return null;
  const expectedLen = kind === 0 ? 46 : 47;
  if (raw.length !== expectedLen) return null;
  const sideByte = raw[9];
  if (sideByte !== 0 && sideByte !== 1) return null;
  const priceTicks = readU64LE(raw, 10);
  const sizeLots = readU64LE(raw, 18);
  if (priceTicks <= 0n || sizeLots <= 0n) return null;
  if (kind === 0) {
    /* PostOnly (46 B): [26..41]=clientOrderId (0), [42]=slide (0), [43]=lastValidSlot tag (0), [44]=orderFlags, [45]=cancelExisting (0). */
    for (let i = 26; i < 42; i += 1) {
      if (raw[i] !== 0) return null;
    }
    if (raw[42] !== 0 || raw[43] !== 0 || raw[45] !== 0) return null;
    const flags = raw[44]!;
    if (flags !== 0 && flags !== REDUCE_ONLY_FLAG) return null;
    return { postOnly: true, bid: sideByte === 0, priceTicks, sizeLots, reduceOnly: flags === REDUCE_ONLY_FLAG };
  }
  /* Limit (47 B): [26]=selfTradeBehavior (1=CancelProvide), [27]=matchLimit tag (0), [28..43]=clientOrderId (0), [44]=lastValidSlot tag (0), [45]=orderFlags, [46]=cancelExisting (0). */
  if (raw[26] !== 1 || raw[27] !== 0 || raw[44] !== 0 || raw[46] !== 0) return null;
  for (let i = 28; i < 44; i += 1) {
    if (raw[i] !== 0) return null;
  }
  const flags = raw[45]!;
  if (flags !== 0 && flags !== REDUCE_ONLY_FLAG) return null;
  return { postOnly: false, bid: sideByte === 0, priceTicks, sizeLots, reduceOnly: flags === REDUCE_ONLY_FLAG };
}

export type ScaleCheckExpectation = Readonly<{
  /** The wallet that owns the Phoenix trader account. Defaults to `payer` when non-delegated. */
  owner?: string;
  /** The transaction fee payer and sole signer (wallet or delegate). */
  payer: string;
  side: PerpSide;
  tif: "gtc" | "post_only";
  reduceOnly: boolean;
  /** Exact wallet USDC deposit in micro-dollars (0n when no deposit was requested). */
  depositMicro?: bigint;
  /** Backwards-compatible boolean flag when exact depositMicro is not passed in unit tests. */
  hasDeposit?: boolean;
  /** Expected Phoenix orderbook & spline public keys when known from the public market catalog. */
  orderbook?: string | null;
  spline?: string | null;
  /** Expected Flight builder pubkey; `null` forbids Flight routing; `undefined` pins consistency across rungs. */
  builder?: string | null;
  rungs: readonly Readonly<{ priceTicks: string; sizeLots: string }>[];
}>;

export type ScaleCheckResult = Readonly<{ ok: true }> | Readonly<{ ok: false; reason: string }>;

function checkPhoenixOrderKeys(
  keys: readonly Readonly<{ pubkey: string; isSigner: boolean; isWritable: boolean }>[],
  payer: string,
  trader: string,
  orderbook: string | null | undefined,
  spline: string | null | undefined,
): string | null {
  if (keys.length < 7) return "Phoenix order instruction has too few accounts.";
  if (keys[0]?.pubkey !== PHOENIX_PROGRAM || keys[1]?.pubkey !== PHOENIX_LOG_AUTHORITY || keys[2]?.pubkey !== PHOENIX_GLOBAL_CONFIG) {
    return "Phoenix order instruction has invalid program accounts.";
  }
  if (keys[3]?.pubkey !== payer || !keys[3]?.isSigner) return "Phoenix order is not signed by the expected authority.";
  if (keys[4]?.pubkey !== trader || !keys[4]?.isWritable) return "Phoenix order targets another trader account.";
  if (orderbook && keys[keys.length - 2]?.pubkey !== orderbook) return "Phoenix order targets another market orderbook.";
  if (spline && keys[keys.length - 1]?.pubkey !== spline) return "Phoenix order targets another market spline.";
  return null;
}

/**
 * Verifies every unsigned transaction of a Scale Review directly in the browser before wallet signing.
 */
export function verifyScaleWires(wires: readonly string[], expected: ScaleCheckExpectation): ScaleCheckResult {
  if (wires.length === 0 || expected.rungs.length < 2) return { ok: false, reason: "Empty scale review." };
  const owner = expected.owner ?? expected.payer;
  const payer = expected.payer;
  const delegated = payer !== owner;
  const depositMicro = expected.depositMicro ?? 0n;
  const expectDeposit = depositMicro > 0n || (expected.depositMicro === undefined && expected.hasDeposit === true);
  if (expectDeposit && delegated) return { ok: false, reason: "Delegated scale orders may not carry a wallet deposit." };

  let trader: string;
  let ownUsdc: string;
  let ownPhoenixUsd: string;
  try {
    trader = traderPda(owner);
    ownUsdc = ownAtaPda(owner, USDC_MINT);
    ownPhoenixUsd = ownAtaPda(owner, PHOENIX_USD_MINT);
  } catch {
    return { ok: false, reason: "Invalid owner address." };
  }

  const expectBid = (expected.side === "long") !== expected.reduceOnly;
  const expectPostOnly = expected.tif === "post_only";
  const decoded: DecodedLimit[] = [];
  let seenOrderbook: string | null = expected.orderbook ?? null;
  let seenSpline: string | null = expected.spline ?? null;
  let seenBuilder: string | null = expected.builder ?? null;

  for (let txIdx = 0; txIdx < wires.length; txIdx += 1) {
    let view: TxView;
    try {
      view = viewOfWire(wires[txIdx]!);
    } catch {
      return { ok: false, reason: "Unreadable transaction bytes." };
    }
    if (view.payer !== payer) return { ok: false, reason: "Unexpected transaction fee payer." };
    const budgetBad = computeBudgetRefusal(view);
    if (budgetBad) return { ok: false, reason: budgetBad };

    const allowDeposit = txIdx === 0 && expectDeposit;
    let emberCount = 0;
    let depositFundsCount = 0;
    let sawOrderInChunk = false;

    for (const ix of view.instructions) {
      for (const key of ix.keys) {
        if (key.isSigner && key.pubkey !== payer) return { ok: false, reason: "Unexpected extra signer." };
      }
      if (ix.programId === COMPUTE_BUDGET) continue;
      const bytes = new Uint8Array(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
      const keys = ix.keys;
      const pubkeys = keys.map((k) => k.pubkey);

      if (ix.programId === ATA_PROGRAM) {
        if (!allowDeposit || sawOrderInChunk) return { ok: false, reason: "Unexpected token account creation." };
        const own = (pubkeys[3] === USDC_MINT && pubkeys[1] === ownUsdc) || (pubkeys[3] === PHOENIX_USD_MINT && pubkeys[1] === ownPhoenixUsd);
        if (!(bytes.length === 1 && bytes[0] === 1 && pubkeys[0] === owner && pubkeys[2] === owner && own)) {
          return { ok: false, reason: "Token account creation is not for the wallet's own accounts." };
        }
        continue;
      }

      if (ix.programId === EMBER_PROGRAM) {
        if (!allowDeposit || sawOrderInChunk) return { ok: false, reason: "Unexpected Ember instruction." };
        if (bytes.length !== 16 || !startsWith(bytes, EMBER_DEPOSIT_TAG)) return { ok: false, reason: "Unexpected Ember operation." };
        const amount = readU64LE(bytes, 8);
        if (depositMicro > 0n ? amount !== depositMicro : amount <= 0n) return { ok: false, reason: "Ember deposit amount does not match requested margin." };
        const own =
          pubkeys[0] === owner &&
          pubkeys[1] === EMBER_STATE &&
          pubkeys[2] === USDC_MINT &&
          pubkeys[3] === PHOENIX_USD_MINT &&
          pubkeys[4] === ownUsdc &&
          pubkeys[5] === ownPhoenixUsd &&
          pubkeys[6] === EMBER_VAULT;
        if (!own) return { ok: false, reason: "Ember deposit does not move between the wallet's own accounts." };
        emberCount += 1;
        continue;
      }

      if (ix.programId === PHOENIX_PROGRAM) {
        if (startsWith(bytes, DEPOSIT_FUNDS_TAG)) {
          if (!allowDeposit || sawOrderInChunk) return { ok: false, reason: "Unexpected Phoenix deposit instruction." };
          if (bytes.length !== 16) return { ok: false, reason: "Malformed Phoenix deposit instruction." };
          const amount = readU64LE(bytes, 8);
          if (depositMicro > 0n ? amount !== depositMicro : amount <= 0n) return { ok: false, reason: "Phoenix deposit amount does not match requested margin." };
          const own = pubkeys[3] === owner && pubkeys[4] === ownPhoenixUsd && pubkeys[5] === trader && pubkeys[6] === PHOENIX_GLOBAL_VAULT;
          if (!own) return { ok: false, reason: "Phoenix deposit targets unexpected accounts." };
          depositFundsCount += 1;
          continue;
        }
        const parsed = decodeLimitPacket(bytes);
        if (!parsed) return { ok: false, reason: "Unexpected Phoenix instruction in scale ladder." };
        const keyBad = checkPhoenixOrderKeys(keys, payer, trader, seenOrderbook, seenSpline);
        if (keyBad) return { ok: false, reason: keyBad };
        seenOrderbook ??= keys[keys.length - 2]!.pubkey;
        seenSpline ??= keys[keys.length - 1]!.pubkey;
        sawOrderInChunk = true;
        decoded.push(parsed);
        continue;
      }

      if (ix.programId === FLIGHT_PROGRAM) {
        if (expected.builder === null) return { ok: false, reason: "Unexpected Flight builder routing." };
        if (!startsWith(bytes, FLIGHT_PROXY_TAG)) return { ok: false, reason: "Unexpected Flight instruction or fee override." };
        if (keys.length < 13) return { ok: false, reason: "Flight proxy instruction has too few accounts." };
        const builder = keys[2]!.pubkey;
        if (seenBuilder !== null && builder !== seenBuilder) return { ok: false, reason: "Inconsistent or unexpected Flight builder." };
        let expectedBuilderTrader: string;
        let expectedBuilderState: string;
        try {
          expectedBuilderTrader = traderPda(builder);
          expectedBuilderState = flightBuilderStatePda(builder);
        } catch {
          return { ok: false, reason: "Invalid Flight builder address." };
        }
        const expectedHead = [flightGlobalPda(), PHOENIX_PROGRAM, builder, expectedBuilderTrader, expectedBuilderState, delegated ? payer : owner];
        for (let k = 0; k < 6; k += 1) {
          if (keys[k]?.pubkey !== expectedHead[k]) return { ok: false, reason: "Flight proxy header accounts do not match expected builder and authority." };
        }
        let innerKeys = keys.slice(6);
        if (delegated) {
          if (innerKeys.length < 9) return { ok: false, reason: "Delegated Flight proxy missing collateral-transfer accounts." };
          const auth = innerKeys[innerKeys.length - 2]!;
          const perm = innerKeys[innerKeys.length - 1]!;
          if (auth.pubkey !== flightCollateralAuthPda() || auth.isSigner || auth.isWritable || perm.isSigner || !perm.isWritable) {
            return { ok: false, reason: "Delegated Flight proxy collateral-transfer accounts invalid." };
          }
          innerKeys = innerKeys.slice(0, -2);
        }
        const parsed = decodeLimitPacket(bytes.subarray(8));
        if (!parsed) return { ok: false, reason: "Unexpected proxied Phoenix instruction." };
        const keyBad = checkPhoenixOrderKeys(innerKeys, payer, trader, seenOrderbook, seenSpline);
        if (keyBad) return { ok: false, reason: keyBad };
        seenBuilder ??= builder;
        seenOrderbook ??= innerKeys[innerKeys.length - 2]!.pubkey;
        seenSpline ??= innerKeys[innerKeys.length - 1]!.pubkey;
        sawOrderInChunk = true;
        decoded.push(parsed);
        continue;
      }

      return { ok: false, reason: `Disallowed program ${ix.programId}.` };
    }

    if (allowDeposit && (emberCount !== 1 || depositFundsCount !== 1)) {
      return { ok: false, reason: "Scale deposit chunk is missing Ember or Phoenix deposit instructions." };
    }
    if (!allowDeposit && (emberCount > 0 || depositFundsCount > 0)) {
      return { ok: false, reason: "Unexpected deposit instruction on non-deposit chunk." };
    }
  }

  if (decoded.length !== expected.rungs.length) return { ok: false, reason: "Rung count does not match reviewed ladder." };
  for (let i = 0; i < decoded.length; i += 1) {
    const got = decoded[i]!;
    const want = expected.rungs[i]!;
    if (
      got.bid !== expectBid ||
      got.postOnly !== expectPostOnly ||
      got.reduceOnly !== expected.reduceOnly ||
      got.priceTicks.toString() !== want.priceTicks ||
      got.sizeLots.toString() !== want.sizeLots
    ) {
      return { ok: false, reason: `Scale rung ${i + 1} does not match reviewed order.` };
    }
  }
  return { ok: true };
}

export type ScaleClientContext = Readonly<{
  /** The user's wallet address (owner of the Phoenix trader account). */
  owner: string;
  /** The signer/fee-payer (owner wallet or delegate). */
  payer: string;
  /** User-requested order parameters (trusted client body, NOT server review response). */
  side: PerpSide;
  tif: "gtc" | "post_only";
  reduceOnly: boolean;
  depositMicro: bigint;
  rungs: readonly Readonly<{ priceTicks: string; sizeLots: string }>[];
  orderbook?: string | null;
  spline?: string | null;
  builder?: string | null;
}>;

/**
 * Verifies an `OrderReview` returned by `/api/solana/futures/orders/review` against trusted client-originated
 * expectations (when provided) or review fields (legacy test signature).
 */
export function scaleReviewWiresOk(review: OrderReview, context: string | ScaleClientContext): ScaleCheckResult {
  if (review.kind !== "scale" || !review.scale) return { ok: false, reason: "Not a scale review." };
  if (review.tif !== "gtc" && review.tif !== "post_only") return { ok: false, reason: "Unsupported scale order time-in-force." };
  const wires = Array.isArray(review.transactions) && review.transactions.length > 0 ? review.transactions.map((t) => t.wireBase64) : [review.transaction.wireBase64];
  if (typeof context === "string") {
    return verifyScaleWires(wires, {
      owner: context,
      payer: context,
      side: review.side,
      tif: review.tif,
      reduceOnly: review.scale.reduceOnly,
      hasDeposit: Boolean(review.depositUsd && review.depositUsd > 0),
      rungs: review.scale.rungs,
    });
  }
  /* Verify the server's review metadata itself matches what the user actually requested before checking wire bytes. */
  if (
    review.side !== context.side ||
    review.tif !== context.tif ||
    review.scale.reduceOnly !== context.reduceOnly ||
    review.scale.rungs.length !== context.rungs.length
  ) {
    return { ok: false, reason: "Reviewed scale terms do not match requested ladder." };
  }
  for (let i = 0; i < context.rungs.length; i += 1) {
    if (review.scale.rungs[i]!.priceTicks !== context.rungs[i]!.priceTicks || review.scale.rungs[i]!.sizeLots !== context.rungs[i]!.sizeLots) {
      return { ok: false, reason: `Reviewed rung ${i + 1} does not match requested ladder.` };
    }
  }
  return verifyScaleWires(wires, {
    owner: context.owner,
    payer: context.payer,
    side: context.side,
    tif: context.tif,
    reduceOnly: context.reduceOnly,
    depositMicro: context.depositMicro,
    orderbook: context.orderbook,
    spline: context.spline,
    builder: context.builder,
    rungs: context.rungs,
  });
}
