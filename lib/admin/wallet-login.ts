import { verifyAsync } from "@noble/ed25519";
import { PublicKey, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";

/**
 * The admin's door is the operator's own wallet — a Ledger included.
 *
 * The wallet signs one transaction this server built: a single memo naming
 * the site, a server-issued nonce and an expiry. It is never sent to the
 * network, so it moves nothing and costs nothing; the signature over its bytes
 * is the proof that whoever holds the key is here now.
 *
 * Why a transaction and not a signed message: a hardware wallet signs a
 * transaction through every Solana wallet (Backpack, Phantom, Solflare), while
 * message signing on a Ledger depends on the wallet and the device app, and
 * some of them wrap the text in an envelope the server never sees. A memo is
 * an instruction the Ledger Solana app reads out on its own screen.
 *
 * The rules, all checked here before anything else is trusted:
 *   - exactly one signature, by the fee payer, over the exact message bytes;
 *   - no address-table lookups;
 *   - exactly one memo, its text the one this server issues for this site;
 *   - nothing else but compute-budget instructions a wallet may add.
 *
 * Nonce issuance (HMAC) and single use (database) are the caller's: this file
 * stays free of the store so node tests it on its own.
 */

export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
export const ADMIN_WALLET_LOGIN_TTL_MS = 5 * 60 * 1000;
/** The nonce context: an admin sign-in nonce is never a product sign-in nonce. */
export const ADMIN_WALLET_NONCE_CONTEXT = JSON.stringify(["solana", "admin_signin"]);

const MEMO_RE = /^(?<domain>[a-z0-9.:-]+) admin sign-in\. Moves nothing\. Nonce (?<nonce>[0-9A-Za-z]{24})\. Until (?<until>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;

/** The memo text: ASCII only, so the Ledger shows it as it is. */
export function adminLoginMemo(input: Readonly<{ domain: string; nonce: string; expiresAt: number }>): string {
  return `${input.domain} admin sign-in. Moves nothing. Nonce ${input.nonce}. Until ${new Date(input.expiresAt).toISOString()}`;
}

export function parseAdminLoginMemo(text: string): { domain: string; nonce: string; expiresAt: number } | null {
  const g = MEMO_RE.exec(text)?.groups;
  if (!g) return null;
  const expiresAt = Date.parse(g.until);
  return Number.isFinite(expiresAt) ? { domain: g.domain, nonce: g.nonce, expiresAt } : null;
}

/** The unsigned transaction, as base64 wire bytes, for `solana:signTransaction`. */
export function buildAdminLoginTransaction(input: Readonly<{ address: string; memo: string; blockhash: string }>): string {
  const signer = new PublicKey(input.address);
  const tx = new Transaction({ feePayer: signer, recentBlockhash: input.blockhash });
  tx.add(new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(input.memo, "utf8"),
  }));
  return Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
}

function readCompactU16(bytes: Uint8Array, at: number): { value: number; next: number } | null {
  let value = 0;
  for (let i = 0; i < 3; i += 1) {
    if (at + i >= bytes.length) return null;
    const byte = bytes[at + i];
    value |= (byte & 0x7f) << (7 * i);
    if ((byte & 0x80) === 0) return { value, next: at + i + 1 };
  }
  return null;
}

export type AdminLoginProof =
  | Readonly<{ ok: true; address: string; nonce: string; expiresAt: number }>
  | Readonly<{ ok: false; reason: "unparseable" | "shape" | "payer" | "memo" | "domain" | "expired" | "signature" }>;

/**
 * Read and verify a signed admin sign-in transaction.
 *
 * `expected.address` is the address the person said they sign with;
 * `expected.domain` this server's host. Every structural rule is checked
 * before the curve is asked.
 */
export async function verifyAdminLoginTransaction(input: Readonly<{
  signedWireBase64: string;
  expected: Readonly<{ address: string; domain: string }>;
  now: number;
}>): Promise<AdminLoginProof> {
  let bytes: Uint8Array;
  let tx: VersionedTransaction;
  try {
    bytes = new Uint8Array(Buffer.from(input.signedWireBase64, "base64"));
    tx = VersionedTransaction.deserialize(bytes);
  } catch {
    return { ok: false, reason: "unparseable" };
  }
  const count = readCompactU16(bytes, 0);
  if (!count || count.value !== 1) return { ok: false, reason: "shape" };
  const messageBytes = bytes.slice(count.next + 64);

  const message = tx.message;
  if (message.header.numRequiredSignatures !== 1) return { ok: false, reason: "shape" };
  if (message.addressTableLookups.length > 0) return { ok: false, reason: "shape" };
  const keys = message.staticAccountKeys.map((key) => key.toBase58());
  if (keys[0] !== input.expected.address) return { ok: false, reason: "payer" };

  let memo: string | null = null;
  for (const ix of message.compiledInstructions) {
    const program = keys[ix.programIdIndex];
    if (program === COMPUTE_BUDGET_PROGRAM_ID) continue;
    if (program !== MEMO_PROGRAM_ID || memo !== null) return { ok: false, reason: "shape" };
    memo = new TextDecoder("utf-8", { fatal: false }).decode(ix.data);
  }
  if (memo === null) return { ok: false, reason: "memo" };
  const parsed = parseAdminLoginMemo(memo);
  if (!parsed) return { ok: false, reason: "memo" };
  if (parsed.domain !== input.expected.domain) return { ok: false, reason: "domain" };
  if (parsed.expiresAt <= input.now || parsed.expiresAt - input.now > ADMIN_WALLET_LOGIN_TTL_MS + 60_000) return { ok: false, reason: "expired" };

  const signature = tx.signatures[0];
  if (!signature || signature.length !== 64) return { ok: false, reason: "signature" };
  let valid = false;
  try {
    valid = await verifyAsync(signature, messageBytes, new PublicKey(input.expected.address).toBytes());
  } catch {
    valid = false;
  }
  return valid ? { ok: true, address: input.expected.address, nonce: parsed.nonce, expiresAt: parsed.expiresAt } : { ok: false, reason: "signature" };
}
