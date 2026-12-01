/**
 * What to do when the wallet hands back a different transaction.
 *
 * Wallet Standard models browser wallets as transaction-MODIFYING signers, and
 * the one this product is used with does exactly that: it re-prices the
 * compute budget and attaches Lighthouse assertions before it signs.
 *
 * The Send path's comparator (`wallet-modification.ts`) proves a wallet's
 * reply is honest by matching every instruction account for account. That
 * works because Ryntra builds those transactions itself and they carry no
 * address lookup tables. A provider-built swap is almost entirely lookup
 * tables, and attaching a guard shifts every index in the message — the wallet
 * must rewrite the tables' own index lists to keep the same accounts resolving
 * to the same places. Compared byte for byte, that reads as
 * `LOOKUP_TABLES_CHANGED` on a transaction where nothing about the trade moved
 * at all, which is what refused every swap this product is actually used for.
 *
 * So the swap proves the same thing a different way, and a stronger one. The
 * structural checks here bound WHAT KIND of modification is tolerated: same
 * fee payer, same signers, same blockhash, same lookup tables by address, the
 * same sequence of business programs, and nothing added but a bounded compute
 * budget and recognised Lighthouse assertions — a program that can only read
 * and abort, never move value. What the transaction actually DOES to the
 * signer is then proved by re-simulating these exact bytes and reducing the
 * result to their own asset deltas, which the execute route does next and
 * which no index rewrite can talk its way past.
 *
 * It is browser/server shared, decides nothing on its own, and holds no key.
 */

import {
  decodeSwapWireBase64,
  SWAP_MAX_COMPUTE_UNITS,
  SWAP_MAX_LOADED_ACCOUNTS_DATA,
  type DecodedSwapWire,
  type SwapWireInstruction,
} from "./swap-wire.ts";
import { COMPUTE_BUDGET_PROGRAM, LIGHTHOUSE_PROGRAM } from "./wallet-modification.ts";

const MAX_COMPUTE_UNITS = SWAP_MAX_COMPUTE_UNITS;
const MAX_LOADED_ACCOUNTS_DATA = SWAP_MAX_LOADED_ACCOUNTS_DATA;
const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;
const MAX_V1_LIGHTHOUSE_GUARDS = 8;

/**
 * The Lighthouse instruction variants a wallet may attach on v0:
 * `AssertAccountInfoMulti` (6) and `AssertTokenAccountMulti` (10), both read-only.
 * On v1 (SIMD-0385), Phantom may emit any read-only Lighthouse assertion (variants
 * 2..13; 0 = MemoryWrite and 1 = MemoryClose are always refused).
 */
const LIGHTHOUSE_ASSERTION_VARIANTS = new Set([6, 10]);
const LIGHTHOUSE_V1_FIRST_ASSERTION = 2;
const LIGHTHOUSE_V1_LAST_ASSERTION = 13;

/**
 * The most a wallet may add to the network fee before this refuses.
 *
 * A swap competes for inclusion against everyone else trading the same pair,
 * so a wallet raising the priority fee under congestion is ordinary rather
 * than suspicious — but it is still the signer's money, so it is bounded. One
 * thousandth of a SOL is roughly ten cents at $100/SOL, well above the 75,000
 * lamports this wallet was captured requesting, and far below anything that
 * could matter beside the trade itself.
 */
export const MAX_SWAP_WALLET_PRIORITY_FEE_LAMPORTS = 1_000_000n;

export type SwapAdoptionRefusalCode =
  | "WALLET_MODIFIED_BYTES"
  | "WALLET_PRIORITY_FEE_TOO_HIGH"
  | "WALLET_BUDGET_UNREADABLE";

export type SwapAdoptionResult =
  | Readonly<{ ok: true; lane: "EXACT"; detail: string }>
  | Readonly<{
      ok: true;
      lane: "WALLET_GUARDS";
      detail: string;
      /** What the wallet's own compute budget can cost, in lamports. */
      priorityFeeLamports: string;
      addedPrograms: readonly string[];
    }>
  | Readonly<{ ok: false; code: SwapAdoptionRefusalCode; reason: string }>;

type CompiledInstruction = SwapWireInstruction;
type CompiledMessage = DecodedSwapWire;

function refuse(code: SwapAdoptionRefusalCode, reason: string): SwapAdoptionResult {
  return { ok: false, code, reason };
}

function decode(
  wireBase64: string,
): Readonly<{ message: CompiledMessage; bytes: Uint8Array; signatures: Readonly<Record<string, Uint8Array | null>> }> | null {
  const decoded = decodeSwapWireBase64(wireBase64);
  if (!decoded.ok) return null;
  return {
    message: decoded.wire,
    bytes: decoded.wire.messageBytes,
    signatures: decoded.wire.signatures,
  };
}

function hasPresignedCoSigner(
  decoded: Readonly<{ message: CompiledMessage; signatures: Readonly<Record<string, Uint8Array | null>> }>,
): boolean {
  const feePayer = String(decoded.message.staticAccounts[0] ?? "");
  for (const [signer, sig] of Object.entries(decoded.signatures)) {
    if (signer === feePayer || !sig) continue;
    if (sig.some((byte) => byte !== 0)) return true;
  }
  return false;
}

function programOf(message: CompiledMessage, instruction: CompiledInstruction): string {
  return String(message.staticAccounts[instruction.programAddressIndex] ?? "unknown");
}

const isGuard = (program: string) => program === COMPUTE_BUDGET_PROGRAM || program === LIGHTHOUSE_PROGRAM;

function lookupTables(message: CompiledMessage): readonly string[] {
  return (message.addressTableLookups ?? []).map((lookup) => String(lookup.lookupTableAddress));
}

/** The wallet's effective compute budget, or null when it cannot be priced. */
function computeBudget(
  instructions: readonly CompiledInstruction[],
): Readonly<{ unitLimit: number; microLamportsPerUnit: bigint; maximumPriorityFeeLamports: bigint }> | null {
  let unitLimit: number | null = null;
  let price: bigint | null = null;
  let loadedLimit: number | null = null;
  try {
    for (const instruction of instructions) {
      const data = instruction.data;
      if (!data || data.length === 0) return null;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      if (data[0] === 2 && data.length === 5 && unitLimit === null) {
        unitLimit = view.getUint32(1, true);
        if (unitLimit <= 0 || unitLimit > MAX_COMPUTE_UNITS) return null;
        continue;
      }
      if (data[0] === 3 && data.length === 9 && price === null) {
        price = view.getBigUint64(1, true);
        continue;
      }
      if (data[0] === 4 && data.length === 5 && loadedLimit === null) {
        loadedLimit = view.getUint32(1, true);
        if (loadedLimit <= 0 || loadedLimit > MAX_LOADED_ACCOUNTS_DATA) return null;
        continue;
      }
      /* A ComputeBudget instruction this version does not recognise — or a
         duplicate of one it does — is not priced and therefore not adopted. */
      return null;
    }
  } catch {
    return null;
  }
  const limit = BigInt(unitLimit ?? MAX_COMPUTE_UNITS);
  const perUnit = price ?? 0n;
  return {
    unitLimit: unitLimit ?? MAX_COMPUTE_UNITS,
    microLamportsPerUnit: perUnit,
    maximumPriorityFeeLamports: (limit * perUnit + MICRO_LAMPORTS_PER_LAMPORT - 1n) / MICRO_LAMPORTS_PER_LAMPORT,
  };
}

function staticRole(message: CompiledMessage, index: number): string {
  const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = message.header;
  const signer = index < numSignerAccounts;
  const writable = signer
    ? index < numSignerAccounts - numReadonlySignerAccounts
    : index < message.staticAccounts.length - numReadonlyNonSignerAccounts;
  return `${signer ? "S" : "N"}:${writable ? "W" : "R"}`;
}

function grouped(value: bigint | number): string {
  return value.toLocaleString("en-US");
}

/**
 * Decide the lane, or refuse.
 *
 * `EXACT` keeps the venue's managed execution, which is the better path when
 * it is available. `WALLET_GUARDS` is the narrow, recognised case. Anything
 * else is refused, and the caller names the difference separately so a person
 * sees what their wallet did rather than that it did something.
 */
export function assessSwapWalletAdoption(args: {
  reviewedWireBase64: string;
  signedWireBase64: string;
}): SwapAdoptionResult {
  const reviewed = decode(args.reviewedWireBase64);
  const signed = decode(args.signedWireBase64);
  if (!reviewed || !signed) {
    return refuse("WALLET_MODIFIED_BYTES", "The wallet's reply or the reviewed transaction could not be decoded.");
  }
  if (
    reviewed.bytes.length === signed.bytes.length &&
    reviewed.bytes.every((byte, index) => byte === signed.bytes[index])
  ) {
    return { ok: true, lane: "EXACT", detail: "The wallet signed the exact reviewed message bytes." };
  }

  const before = reviewed.message;
  const after = signed.message;

  if (before.version !== after.version) {
    return refuse("WALLET_MODIFIED_BYTES", "The wallet changed the transaction message version.");
  }
  if (before.lifetimeToken !== after.lifetimeToken) {
    return refuse(
      "WALLET_MODIFIED_BYTES",
      "The wallet replaced the transaction's blockhash, so these are not the reviewed bytes. Ask for a fresh order and sign that one.",
    );
  }
  if (String(before.staticAccounts[0]) !== String(after.staticAccounts[0])) {
    return refuse("WALLET_MODIFIED_BYTES", "The wallet changed which account pays for this transaction.");
  }

  const beforeSigners = before.staticAccounts.slice(0, before.header.numSignerAccounts).map(String);
  const afterSigners = after.staticAccounts.slice(0, after.header.numSignerAccounts).map(String);
  if (
    beforeSigners.length !== afterSigners.length ||
    beforeSigners.some((signer, index) => signer !== afterSigners[index])
  ) {
    return refuse("WALLET_MODIFIED_BYTES", "The wallet changed who has to sign this transaction.");
  }

  /* Modifying message bytes on a co-signed transaction (such as a market-maker RFQ) cryptographically
     invalidates the co-signer's signature and cannot be broadcast via the adopted RPC lane. */
  if (beforeSigners.length > 1 || hasPresignedCoSigner(reviewed)) {
    return refuse(
      "WALLET_MODIFIED_BYTES",
      "The wallet modified a co-signed transaction, which invalidates the co-signer's signature.",
    );
  }

  /* The tables themselves must be the same tables. Their index lists may be
     rewritten — attaching a guard shifts every index in the message, and the
     wallet has to keep the same accounts resolving to the same places. */
  const beforeTables = lookupTables(before);
  const afterTables = lookupTables(after);
  if (
    beforeTables.length !== afterTables.length ||
    beforeTables.some((table, index) => table !== afterTables[index])
  ) {
    return refuse("WALLET_MODIFIED_BYTES", "The wallet introduced or removed an address lookup table.");
  }

  /* Nothing new may be invoked except a compute budget (v0) and a guard. */
  const addedPrograms = [
    ...new Set(
      after.instructions
        .map((instruction) => programOf(after, instruction))
        .filter((program) => !before.instructions.some((entry) => programOf(before, entry) === program)),
    ),
  ];
  const unexpected = addedPrograms.filter((program) =>
    after.version === 1 ? program !== LIGHTHOUSE_PROGRAM : !isGuard(program),
  );
  if (unexpected.length > 0) {
    return refuse(
      "WALLET_MODIFIED_BYTES",
      `The wallet added a program this path does not accept: ${unexpected.join(", ")}.`,
    );
  }
  if (
    after.version === 1 &&
    after.instructions.some((instruction) => programOf(after, instruction) === COMPUTE_BUDGET_PROGRAM)
  ) {
    return refuse("WALLET_MODIFIED_BYTES", "A v1 transaction carries its budget in message config, not ComputeBudget instructions.");
  }

  /*
   * The trade itself must be the same instructions, byte for byte.
   *
   * On v0, programs and DATA are compared (account indices renumber behind ALTs
   * when a guard is attached, and re-simulation proves every asset delta). On v1,
   * every account is static so every business instruction's resolved account
   * addresses and signer/writable roles are pinned in exact order too.
   */
  const business = (message: CompiledMessage) =>
    message.instructions
      .filter((instruction) => !isGuard(programOf(message, instruction)))
      .map((instruction) => ({
        program: programOf(message, instruction),
        data: Array.from(instruction.data ?? []).join(","),
        accounts:
          message.version === 1
            ? instruction.accountIndices.map(
                (index) => `${message.staticAccounts[index] ?? `missing:${index}`}|${staticRole(message, index)}`,
              )
            : null,
      }));
  const businessBefore = business(before);
  const businessAfter = business(after);
  if (
    businessBefore.length !== businessAfter.length ||
    businessBefore.some(
      (instruction, index) =>
        instruction.program !== businessAfter[index].program ||
        instruction.data !== businessAfter[index].data ||
        (instruction.accounts !== null &&
          (businessAfter[index].accounts === null ||
            instruction.accounts.length !== businessAfter[index].accounts.length ||
            instruction.accounts.some((entry, at) => entry !== businessAfter[index].accounts![at]))),
    )
  ) {
    return refuse("WALLET_MODIFIED_BYTES", "The wallet changed what the trade itself does.");
  }

  /* A guard may only assert. Lighthouse variants that do anything else, or a
     variant this version does not recognise, are refused. */
  const feePayer = String(after.staticAccounts[0] ?? "");
  let guardCount = 0;
  for (const instruction of after.instructions) {
    if (programOf(after, instruction) !== LIGHTHOUSE_PROGRAM) continue;
    guardCount += 1;
    const variant = instruction.data?.[0];
    if (after.version === 1) {
      if (
        guardCount > MAX_V1_LIGHTHOUSE_GUARDS ||
        variant === undefined ||
        variant < LIGHTHOUSE_V1_FIRST_ASSERTION ||
        variant > LIGHTHOUSE_V1_LAST_ASSERTION ||
        instruction.accountIndices.some(
          (index) => index < after.header.numSignerAccounts && after.staticAccounts[index] !== feePayer,
        )
      ) {
        return refuse(
          "WALLET_MODIFIED_BYTES",
          `The wallet attached a guard instruction this path does not recognise (variant ${variant ?? "none"}).`,
        );
      }
    } else if (variant === undefined || !LIGHTHOUSE_ASSERTION_VARIANTS.has(variant)) {
      return refuse(
        "WALLET_MODIFIED_BYTES",
        `The wallet attached a guard instruction this path does not recognise (variant ${variant ?? "none"}).`,
      );
    }
  }

  let maxPriorityFeeLamports: bigint;
  if (after.version === 1) {
    const config = after.v1Config;
    if (
      !config ||
      config.heapSize !== null ||
      (config.computeUnitLimit !== null && (config.computeUnitLimit <= 0 || config.computeUnitLimit > MAX_COMPUTE_UNITS)) ||
      (config.loadedAccountsDataSizeLimit !== null &&
        (config.loadedAccountsDataSizeLimit <= 0 || config.loadedAccountsDataSizeLimit > MAX_LOADED_ACCOUNTS_DATA))
    ) {
      return refuse(
        "WALLET_BUDGET_UNREADABLE",
        "The wallet's v1 message configuration could not be priced or exceeds Solana's ceilings.",
      );
    }
    maxPriorityFeeLamports = config.priorityFeeLamports ?? 0n;
  } else {
    const budget = computeBudget(
      after.instructions.filter((instruction) => programOf(after, instruction) === COMPUTE_BUDGET_PROGRAM),
    );
    if (!budget) {
      return refuse(
        "WALLET_BUDGET_UNREADABLE",
        "The wallet's compute budget could not be priced, so its cost to you is unknown.",
      );
    }
    maxPriorityFeeLamports = budget.maximumPriorityFeeLamports;
  }
  if (maxPriorityFeeLamports > MAX_SWAP_WALLET_PRIORITY_FEE_LAMPORTS) {
    return refuse(
      "WALLET_PRIORITY_FEE_TOO_HIGH",
      `Your wallet asks for up to ${grouped(maxPriorityFeeLamports)} lamports of priority fee, above the ${grouped(MAX_SWAP_WALLET_PRIORITY_FEE_LAMPORTS)} this path accepts. Lower the priority setting in the wallet and sign again.`,
    );
  }

  return {
    ok: true,
    lane: "WALLET_GUARDS",
    priorityFeeLamports: maxPriorityFeeLamports.toString(),
    addedPrograms,
    detail: `Your wallet kept the same trade, the same blockhash and the same signer, and set its own priority fee of at most ${grouped(maxPriorityFeeLamports)} lamports${guardCount > 0 ? ` plus ${guardCount} of its own safety checks` : ""}.`,
  };
}
