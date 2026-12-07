/**
 * What a pari key is asked to sign, read from the message's own bytes — never from what the caller says it does.
 *
 * The launch signers (`lib/launch/signer/message.ts`) read legacy and v1 messages and refuse v0, because a v0 message
 * may hide accounts in lookup tables. A pari transaction is v0 (`lib/predictions/pm-amm/build.ts` seals it so), but
 * with no lookup table at all: every account is in the message itself. So this reader takes a legacy message or a v0
 * message without lookups, and refuses a v0 message that names a table — what it does could not be read from it.
 *
 * Pure: no network, no key.
 */

import { VersionedMessage } from "@solana/web3.js";

export type ViewKey = Readonly<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
export type ViewIx = Readonly<{ programId: string; keys: readonly ViewKey[]; data: Uint8Array }>;

export type PariMessageView = Readonly<{
  version: "legacy" | 0;
  /** The account that pays the fee: the first static account. */
  feePayer: string;
  /** Every account whose signature the message requires, in order. */
  signers: readonly string[];
  /** Every account the message writes. */
  writable: readonly string[];
  instructions: readonly ViewIx[];
  blockhash: string;
}>;

const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The message's own reading; throws when the bytes are not one whole legacy or v0 message without lookup tables. */
export function pariMessageView(message: Uint8Array): PariMessageView {
  const read = VersionedMessage.deserialize(message);
  if (!equal(read.serialize(), message)) throw new Error("bytes beside the message");
  if (read.version === 0 && read.addressTableLookups.length > 0) throw new Error("a lookup table hides accounts the bounds must see");
  const keys = read.staticAccountKeys.map((key) => key.toBase58());
  if (keys.length === 0 || read.header.numRequiredSignatures < 1) throw new Error("a message without a fee payer");
  const writable = keys.filter((_, index) => read.isAccountWritable(index));
  const instructions = read.compiledInstructions.map((ix) => ({
    programId: keys[ix.programIdIndex] ?? "",
    keys: ix.accountKeyIndexes.map((index) => ({ pubkey: keys[index] ?? "", isSigner: read.isAccountSigner(index), isWritable: read.isAccountWritable(index) })),
    data: Uint8Array.from(ix.data),
  }));
  return {
    version: read.version === 0 ? 0 : "legacy",
    feePayer: keys[0]!,
    signers: keys.slice(0, read.header.numRequiredSignatures),
    writable,
    instructions,
    blockhash: read.recentBlockhash,
  };
}
