/**
 * The invoice's mark: the payer's own word «this transaction paid this invoice», which is what makes an
 * invoice «paid» — never the sum alone. Two clients asked for the same sum, or the recipient's own «Hide» of that sum,
 * look alike in the private history; the mark names the one payment.
 *
 * What it is: `{ v, net, id, tx, payer }` — the invoice's id, the paying transaction's signature and the payer's wallet —
 * signed by that wallet as a message (`Ryntra payment\n<payload>`), never a transaction. It rides after the invoice in
 * the link's `#fragment` (`#i=<invoice>&m=<mark>.<signature>`), which the browser never sends to a server. The payer's
 * page makes it after the payment landed; the recipient opens the link in the browser that keeps their invoices.
 *
 * What the recipient's page holds it to before it seals «paid» (`decideMark`), all of it:
 * (a) the mark is signed by the wallet it names (Ed25519, checked in this browser);
 * (b) the invoice with that id is one this wallet keeps, and it is not paid yet;
 * (c) the recipient's own private history holds an incoming payment with that very transaction, of the invoice's coin
 *     and exact sum, after the invoice was made, that no other invoice took;
 * (d) the transaction's payer on chain is the wallet that signed the mark. Without (d) anyone could sign a mark with a
 *     wallet of their own and claim another client's payment of the same sum.
 *
 * It changes no transaction: nothing is added to the payment, and nothing is asked of any server but the one read of
 * the paying transaction for (d). Pure: the history, the kept invoices and the chain's answer are handed in; Web
 * Crypto's `subtle` only.
 */

import { PRIVATE_NETWORKS, type PrivateNetwork } from '../network.ts';
import { ADDRESS, INVOICE_ID } from './model.ts';
import type { Inbound, Kept, Paid } from './status.ts';

export type PaymentMark = Readonly<{
  v: 1;
  /** The private balance's network the payment went on. */
  net: PrivateNetwork;
  /** The invoice it pays. */
  id: string;
  /** The paying transaction's signature. */
  tx: string;
  /** The wallet that paid, and signs the mark. */
  payer: string;
}>;

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
/** `<payload>.<signature>`: the payload is a few hundred characters, an Ed25519 signature is 86 in base64url. */
const MARK = /^([A-Za-z0-9_-]{1,600})\.([A-Za-z0-9_-]{86})$/;
const INVOICE_PART = 'i=';
const MARK_PART = 'm=';

function toB64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Is this a mark — every field its own shape, and no field besides? */
export function isPaymentMark(value: unknown): value is PaymentMark {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  if (Object.keys(m).length !== 5) return false;
  return (
    m.v === 1 &&
    typeof m.net === 'string' &&
    (PRIVATE_NETWORKS as readonly string[]).includes(m.net) &&
    typeof m.id === 'string' &&
    INVOICE_ID.test(m.id) &&
    typeof m.tx === 'string' &&
    SIGNATURE.test(m.tx) &&
    typeof m.payer === 'string' &&
    ADDRESS.test(m.payer)
  );
}

/** The mark as the link carries it: base64url JSON, fields in one order — what the payer signs. */
export function markPayload(mark: PaymentMark): string {
  const ordered: PaymentMark = { v: 1, net: mark.net, id: mark.id, tx: mark.tx, payer: mark.payer };
  return toB64url(new TextEncoder().encode(JSON.stringify(ordered)));
}

/** The text the payer's wallet signs: the mark's own bytes, said to be a Ryntra payment — never a transaction. */
export function markMessage(mark: PaymentMark): string {
  return `Ryntra payment\n${markPayload(mark)}`;
}

/** The signed mark as text: the payload, a dot, the payer's signature of `markMessage`. */
export function encodeMark(mark: PaymentMark, signature: Uint8Array): string {
  if (signature.length !== 64) throw new Error('mark: a signature is 64 bytes');
  return `${markPayload(mark)}.${toB64url(signature)}`;
}

/** The part of the link after `#`: the invoice as it was, then the mark. */
export function markedFragment(invoiceFragment: string, markText: string): string {
  return `${invoiceFragment.replace(/^#/, '')}&${MARK_PART}${markText}`;
}

/**
 * A pay link's hash in its parts: the invoice (`i=…`, as `decodeInvoice` reads it) and the signed mark after it, when
 * the link carries one. A link without a mark comes back as it was, so every older link reads as before.
 */
export function splitPayHash(hash: string): Readonly<{ invoice: string; mark: string | null }> {
  const parts = hash.replace(/^#/, '').split('&');
  const invoice = parts.find((part) => part.startsWith(INVOICE_PART)) ?? parts[0] ?? '';
  const marks = parts.filter((part) => part.startsWith(MARK_PART));
  return { invoice, mark: marks.length === 1 ? marks[0].slice(MARK_PART.length) : null };
}

function markOf(payload: string): PaymentMark | null {
  const bytes = fromB64url(payload);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    // Only the one way of writing it: the bytes signed are the bytes this page would have written.
    return isPaymentMark(value) && markPayload(value) === payload ? value : null;
  } catch {
    return null;
  }
}

/** The mark a text carries, signed or not — whether its payer signed it is `checkMark`'s to say. */
export function readMark(text: string): PaymentMark | null {
  const m = MARK.exec(text.trim());
  return m ? markOf(m[1]) : null;
}

/** A base58 address as its 32 bytes; null when it is not one. */
function addressBytes(text: string): Uint8Array | null {
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let value = 0n;
  for (const c of text) {
    const digit = B58.indexOf(c);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return value === 0n ? out : null;
}

export type MarkCheck =
  | Readonly<{ state: 'signed'; mark: PaymentMark }>
  /** This browser cannot check an Ed25519 signature: the mark seals nothing. */
  | Readonly<{ state: 'unchecked'; mark: PaymentMark }>
  /** Not a mark, cut, not signed, or signed by another wallet than the one it names. */
  | Readonly<{ state: 'broken' }>;

/**
 * The mark and whether the wallet it names signed it — in this browser (WebCrypto Ed25519), nothing asked of any
 * server. `subtle` is handed in by tests; the page passes `crypto.subtle`.
 */
export async function checkMark(text: string, subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle): Promise<MarkCheck> {
  const m = MARK.exec(text.trim());
  const mark = m ? markOf(m[1]) : null;
  if (!m || !mark) return { state: 'broken' };
  const signature = fromB64url(m[2]);
  const signer = addressBytes(mark.payer);
  if (!signature || signature.length !== 64 || !signer) return { state: 'broken' };
  if (!subtle) return { state: 'unchecked', mark };
  let key: CryptoKey;
  try {
    key = await subtle.importKey('raw', new Uint8Array(signer), { name: 'Ed25519' }, false, ['verify']);
  } catch {
    return { state: 'unchecked', mark };
  }
  try {
    const ok = await subtle.verify({ name: 'Ed25519' }, key, new Uint8Array(signature), new TextEncoder().encode(markMessage(mark)));
    return ok ? { state: 'signed', mark } : { state: 'broken' };
  } catch {
    return { state: 'broken' };
  }
}

/**
 * Why a mark seals nothing: `broken` — not a signed mark; `unchecked` — this browser cannot check the signature;
 * `network` — made on another network; `other` — it names another invoice than the link's; `notMine` — this wallet keeps
 * no such invoice; `already` — the invoice is paid; `noPayment` — the private history holds no such payment of the
 * invoice's coin and sum (yet); `taken` — another invoice took that payment; `unread` — the paying transaction could not
 * be read from the chain; `payer` — the transaction was paid by another wallet than the one that signed the mark.
 */
export type MarkRefusal = 'broken' | 'unchecked' | 'network' | 'other' | 'notMine' | 'already' | 'noPayment' | 'taken' | 'unread' | 'payer';

export type MarkFound = Readonly<{ ok: true; mark: PaymentMark; one: Kept; payment: Inbound }> | Readonly<{ ok: false; why: MarkRefusal }>;

export type MarkInput = Readonly<{
  check: MarkCheck;
  /** The private balance's network of this build. */
  net: PrivateNetwork;
  /** The id of the invoice the link itself carries. */
  invoiceId: string;
  /** The invoices this wallet keeps in this browser. */
  kept: readonly Kept[];
  /** The recipient's own private history: the payments that came in. */
  inbound: readonly Inbound[];
}>;

/**
 * Points (a) to (c): the signed mark, the kept invoice it names, and the one incoming payment it points at — or why
 * not. Nothing of the chain is needed yet, so a mark that fails here costs no read.
 */
export function findMarked(input: MarkInput): MarkFound {
  const { check, net, invoiceId, kept, inbound } = input;
  if (check.state === 'broken') return { ok: false, why: 'broken' };
  if (check.state === 'unchecked') return { ok: false, why: 'unchecked' };
  const { mark } = check;
  if (mark.net !== net) return { ok: false, why: 'network' };
  if (mark.id !== invoiceId) return { ok: false, why: 'other' };
  const one = kept.find((k) => k.invoice.id === mark.id);
  if (!one) return { ok: false, why: 'notMine' };
  if (one.paid) return { ok: false, why: 'already' };
  const { invoice } = one;
  const fits = inbound.filter((p) => p.signature === mark.tx && p.mint === invoice.mint && p.amount === invoice.amount && p.slot >= one.sinceSlot);
  if (fits.length === 0) return { ok: false, why: 'noPayment' };
  const used = new Set(kept.flatMap((k) => (k.paid ? [k.paid.key] : [])));
  const payment = fits.find((p) => !used.has(p.key));
  if (!payment) return { ok: false, why: 'taken' };
  return { ok: true, mark, one, payment };
}

export type MarkDecision = Readonly<{ ok: true; id: string; paid: Paid }> | Readonly<{ ok: false; why: MarkRefusal }>;

/**
 * The whole decision, (a) to (d). `chainPayer` — the paying transaction's fee payer as the chain has it; null — it could
 * not be read, and then nothing is sealed.
 */
export function decideMark(input: MarkInput & Readonly<{ chainPayer: string | null }>): MarkDecision {
  const found = findMarked(input);
  if (!found.ok) return found;
  if (input.chainPayer === null) return { ok: false, why: 'unread' };
  if (input.chainPayer !== found.mark.payer) return { ok: false, why: 'payer' };
  const { payment, mark, one } = found;
  return { ok: true, id: one.invoice.id, paid: { signature: payment.signature, slot: payment.slot, key: payment.key, by: 'mark', payer: mark.payer } };
}
