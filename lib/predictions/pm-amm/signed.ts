/**
 * The bytes a wallet hands back, before anything sends them.
 *
 * A wallet may change a message before it signs: re-price the compute budget, or add its own Lighthouse assertions
 * after the rest (Phantom does both). An assertion can only make the transaction fail — it reads one account and
 * moves nothing. So the message is read twice: the wallet's own assertions, and only those, are set aside as the shared
 * wallet comparator bounds them (`lib/solana/wallet-modification.ts`: two read-only assertion kinds, each about an
 * account the message already names), and what is left must pass the same byte check the unsigned bytes passed. Then
 * the signature must be the signer's over exactly the message the wallet signed. Anything else is another
 * transaction, and is refused.
 */

import { verifyAsync } from "@noble/ed25519";
import { PublicKey, TransactionMessage, VersionedTransaction, type MessageV0, type VersionedMessage } from "@solana/web3.js";

import { compareWalletTransaction, LIGHTHOUSE_PROGRAM } from "../../solana/wallet-modification.ts";
import { base58 } from "./base58.ts";
import { checkPersonTransaction, type CheckReason, type PersonIntent } from "./check.ts";
import type { MarketState } from "./market.ts";
import type { PmAmmTicket } from "./ticket.server.ts";

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

export type WalletCore = Readonly<{ ok: true; core: Uint8Array; guarded: boolean }> | Readonly<{ ok: false; detail: string }>;

/**
 * The unsigned message the byte check judges: the signed one, with the wallet's own Lighthouse assertions taken out
 * when the shared comparator accepts them as guards only. A message with no assertion is returned as it is; a message
 * the check cannot read (another version, lookup tables) is returned as it is too, and the check refuses it.
 */
export function walletCore(message: VersionedMessage): WalletCore {
  const unsigned = new VersionedTransaction(message).serialize();
  if (message.version !== 0 || (message as MessageV0).addressTableLookups.length > 0) return { ok: true, core: unsigned, guarded: false };
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  if (!message.compiledInstructions.some((ix) => keys[ix.programIdIndex] === LIGHTHOUSE_PROGRAM)) return { ok: true, core: unsigned, guarded: false };
  let core: Uint8Array;
  try {
    const decompiled = TransactionMessage.decompile(message);
    const kept = decompiled.instructions.filter((ix) => ix.programId.toBase58() !== LIGHTHOUSE_PROGRAM);
    core = new VersionedTransaction(new TransactionMessage({ payerKey: decompiled.payerKey, recentBlockhash: decompiled.recentBlockhash, instructions: kept }).compileToV0Message()).serialize();
  } catch {
    return { ok: false, detail: "the wallet's message does not read" };
  }
  const compared = compareWalletTransaction({ expectedWireBase64: b64(core), actualWireBase64: b64(unsigned), guardPolicy: "BOUNDED" });
  if (compared.verdict !== "EXACT" && compared.verdict !== "WALLET_GUARDS_ONLY") return { ok: false, detail: compared.detail };
  return { ok: true, core, guarded: true };
}

export type SignedVerdict = Readonly<{ ok: true; signature: string; changedByWallet: boolean }> | Readonly<{ ok: false; reason: CheckReason | "SIGNATURE" | "UNREADABLE" | "WALLET" }>;

/** What of a ticket its signed bytes are held to: the trade it is, and the bytes it handed out. */
export type SignedTicket = Pick<PmAmmTicket, "kind" | "side" | "market" | "owner" | "transaction" | "amountIn" | "leastOut">;

/**
 * A person's signed bytes for their ticket. `market` — the market as read for the ticket. The message is checked
 * against the ticket's own intent whether or not the wallet changed it, so bytes that did not come from the ticket are
 * refused even when they arrive looking unchanged.
 */
export async function acceptSigned(ticket: SignedTicket, signedBase64: string, market: MarketState): Promise<SignedVerdict> {
  let signed: VersionedTransaction;
  let built: VersionedTransaction;
  try {
    signed = VersionedTransaction.deserialize(Buffer.from(signedBase64, "base64"));
    built = VersionedTransaction.deserialize(Buffer.from(ticket.transaction, "base64"));
  } catch {
    return { ok: false, reason: "UNREADABLE" };
  }
  if (market.address !== ticket.market) return { ok: false, reason: "ACCOUNTS" };
  const message = signed.message.serialize();
  const changedByWallet = !equalBytes(message, built.message.serialize());
  const core = walletCore(signed.message);
  if (!core.ok) return { ok: false, reason: "WALLET" };
  const intent: PersonIntent =
    ticket.kind === "claim"
      ? { kind: "claim", owner: ticket.owner, market }
      : { kind: ticket.kind, owner: ticket.owner, market, side: ticket.side ?? "yes", amountIn: BigInt(ticket.amountIn), leastOut: BigInt(ticket.leastOut) };
  const checked = checkPersonTransaction(core.core, intent);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  const signature = signed.signatures[0];
  if (!signature || signature.every((b) => b === 0)) return { ok: false, reason: "SIGNATURE" };
  const valid = await verifyAsync(signature, message, new PublicKey(ticket.owner).toBytes()).catch(() => false);
  if (!valid) return { ok: false, reason: "SIGNATURE" };
  return { ok: true, signature: base58(signature), changedByWallet };
}
