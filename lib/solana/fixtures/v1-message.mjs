// A message an agent's rule passes, written again as a transaction message of version 1 (SIMD-0385).
//
// Version 1 has no lookup tables and no Compute Budget instructions: the instructions are read whole (with the lookup
// tables the caller hands), the Compute Budget ones dropped, and the priority fee — lamports, the whole of it — and the
// compute-unit limit put in the message's config. The layout is the one web3.js 1.99's `MessageV1.deserialize` reads:
// the version byte 0x81, the header, a four-byte config mask, the blockhash, the counts of instructions and of keys,
// the keys, the config's values, a header per instruction (program, accounts, two bytes of data length), then each
// instruction's accounts and data. Test-only: nothing in the product builds a version-1 message for an agent.
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedMessage } from "@solana/web3.js";

const PRIORITY_FEE_BITS = 0b00011;
const COMPUTE_UNIT_LIMIT_BIT = 0b00100;

const u16 = (value) => [value & 0xff, value >> 8];
const u32 = (value) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
const u64 = (value) => Array.from({ length: 8 }, (_, index) => Number((BigInt(value) >> BigInt(8 * index)) & 0xffn));

/** `messageBytes` (legacy or version 0) as version 1, its fee and limit in the config. */
export function asVersionOne(messageBytes, { lookupTables = [], priorityFeeLamports = 1_000_000_000n, computeUnitLimit = 200_000 } = {}) {
  const read = TransactionMessage.decompile(VersionedMessage.deserialize(messageBytes), { addressLookupTableAccounts: [...lookupTables] });
  read.instructions = read.instructions.filter((instruction) => !instruction.programId.equals(ComputeBudgetProgram.programId));
  const compiled = read.compileToLegacyMessage();
  const keys = compiled.accountKeys;
  const instructions = compiled.compiledInstructions;
  const bytes = [
    0x81,
    compiled.header.numRequiredSignatures,
    compiled.header.numReadonlySignedAccounts,
    compiled.header.numReadonlyUnsignedAccounts,
    ...u32(PRIORITY_FEE_BITS | COMPUTE_UNIT_LIMIT_BIT),
    ...new PublicKey(compiled.recentBlockhash).toBytes(),
    instructions.length,
    keys.length,
    ...keys.flatMap((key) => [...key.toBytes()]),
    ...u64(priorityFeeLamports),
    ...u32(computeUnitLimit),
    ...instructions.flatMap((ix) => [ix.programIdIndex, ix.accountKeyIndexes.length, ...u16(ix.data.length)]),
    ...instructions.flatMap((ix) => [...ix.accountKeyIndexes, ...ix.data]),
  ];
  return Uint8Array.from(bytes);
}

/** Whether the installed web3.js reads a version-1 message at all (1.99 and on); before it, `deserialize` throws. */
export function readsVersionOne() {
  const empty = [0x81, 1, 0, 0, 0, 0, 0, 0, ...new Uint8Array(32), 0, 1, ...new Uint8Array(32)];
  try {
    VersionedMessage.deserialize(Uint8Array.from(empty));
    return true;
  } catch {
    return false;
  }
}

/**
 * What a rule must say of a version-1 message: refused for its version wherever web3.js reads one; where it does not,
 * refused as unreadable — the rule never reaches its bounds either way.
 */
export function refusedAsVersionOne(said, refusal) {
  return readsVersionOne() ? said === refusal : typeof said === "string" && said.startsWith("not a transaction message");
}
