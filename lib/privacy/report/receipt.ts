/**
 * A receipt for one payment: a payout line, or a private invoice that was paid. A short text file the person hands to
 * whoever asks — the recipient, the payer, an accountant.
 *
 * What it can be, by probe 2 (`docs/research/private-payments-2026-11-19/PROBE-2.md`, points 1–2):
 * - the viewing key of one transaction opens every output of the payout and the payer's change, so it is never given;
 * - the per-output disclosure a third party could check against the chain needs the private balance's own viewing key
 *   bytes and parts of the ring's library this site does not carry yet; keys that come from the wallet do not give
 *   those bytes. So this receipt is made from the person's own record and names the transaction — the chain shows that
 *   the transfer took place, not the sum. It says exactly that, in one line, and nothing of other payments.
 *
 * Pure.
 */

import { PRIVATE_NETWORKS, type PrivateNetwork } from '../network.ts';
import { stamp, type ReportRow } from './report.ts';

export type ReceiptWords = Readonly<{
  title: string;
  date: string;
  from: string;
  to: string;
  amount: string;
  forWhat: string;
  tx: string;
  /** One line: what the receipt shows. */
  shows: string;
  /** One line: what it does not show. */
  hides: string;
}>;

/** Only a payment that surely went, with its transaction, gets a receipt. */
export function canReceipt(row: Pick<ReportRow, 'state' | 'signature' | 'kind'>): boolean {
  return row.kind !== 'fee' && row.state === 'paid' && !!row.signature;
}

/**
 * The receipt's text. `owner` is the person's wallet: the payer of a payout; for an invoice it is the recipient, and the
 * payer is not in the person's record, so no «from» line is written. `explorer` is the transaction's page.
 */
export function receiptText(row: ReportRow, owner: string, words: ReceiptWords, explorer: string | null, offsetMinutes: number): string | null {
  if (!canReceipt(row)) return null;
  const lines: string[] = [words.title, ''];
  lines.push(`${words.date}: ${stamp(row.at, offsetMinutes)}`);
  if (row.kind === 'payout') lines.push(`${words.from}: ${owner}`);
  lines.push(`${words.to}: ${row.name ? `${row.name} · ` : ''}${row.to}`);
  lines.push(`${words.amount}: ${row.amount} ${row.coin}`);
  if (row.note) lines.push(`${words.forWhat}: ${row.note}`);
  lines.push(`${words.tx}: ${row.signature}`);
  if (explorer) lines.push(explorer);
  lines.push('', words.shows, words.hides, '');
  return lines.join('\r\n');
}

/** The receipt's file name: the day and the transaction's first characters. */
export function receiptFileName(row: Pick<ReportRow, 'at' | 'signature'>, offsetMinutes: number): string {
  return `ryntra-receipt-${stamp(row.at, offsetMinutes).slice(0, 10)}-${(row.signature ?? '').slice(0, 8)}.txt`;
}

/* ---------------- a receipt as a link ---------------- */

/*
 * What the ring can give for one payment, read on `@heliuslabs/spr@0.9.0-alpha` (`ViewingKey.transactionViewingKey`) and
 * probe 2 (V1, V2): the viewing key of one transaction is derived from the payer's viewing key and the transaction's
 * first nullifier, and it opens every output of it — all of a payout's people and the payer's change (16 of 16). Handed
 * to one recipient it would show the others' amounts and what the payer had, so it is never put in a link.
 *
 * What opens one payment only is narrower: the key of that one output's slot (44 bytes, probe 2, V2 (b)) or the
 * output's disclosure — coin, amount and blinding, which anyone checks against the output's hash on chain. Both need
 * pieces of the ring's library the bundle this site loads does not export (`decodeOutputData`,
 * `decryptConfidentialAsSender`, `Utxo`, `Data` from `@heliuslabs/spr/transaction`); a rebuilt bundle is its own step.
 *
 * Until then the link carries this one payment from the person's own record and names its transaction — nothing of
 * another payment, no key. It rides in the `#fragment`, which the browser never sends to a server; the page that opens
 * it reads nothing from anywhere.
 */

/** The page a receipt link opens. */
export const RECEIPT_PATH = '/private/receipt';

/** One payment, as the link carries it. */
export type ReceiptLink = Readonly<{
  v: 1;
  /** The private balance's network the payment went on. */
  net: PrivateNetwork;
  /** When, ms. */
  at: number;
  kind: 'payout' | 'invoice';
  /** The payer: the person's wallet for a payout; not in the record for an invoice. */
  from: string | null;
  to: string;
  name: string | null;
  /** Exact decimal text in the coin. */
  amount: string;
  coin: string;
  note: string | null;
  tx: string;
}>;

const NAME_MAX = 60;
const NOTE_MAX = 140;
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const DECIMAL = /^\d{1,20}(\.\d{1,18})?$/;
const SYMBOL = /^[A-Za-z0-9]{1,12}$/;

/** Words of a person's own, as a receipt shows them: no control characters, spaces folded, at most `max`; null when empty. */
function said(text: unknown, max: number): string | null {
  if (typeof text !== 'string') return null;
  const folded = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = [...folded].slice(0, max).join('').trim();
  return cut === '' ? null : cut;
}

/** The link's payment from a report row; null for a row that gets no receipt (`canReceipt`). */
export function receiptOf(row: ReportRow, owner: string, net: ReceiptLink['net']): ReceiptLink | null {
  if (!canReceipt(row) || (row.kind !== 'payout' && row.kind !== 'invoice')) return null;
  return {
    v: 1,
    net,
    at: row.at,
    kind: row.kind,
    from: row.kind === 'payout' ? owner : null,
    to: row.to,
    name: said(row.name, NAME_MAX),
    amount: row.amount,
    coin: row.coin,
    note: said(row.note, NOTE_MAX),
    tx: row.signature as string,
  };
}

/** Is this a payment a link may carry — every field its own shape? */
export function isReceiptLink(value: unknown): value is ReceiptLink {
  const r = value as ReceiptLink | null;
  return (
    !!r &&
    r.v === 1 &&
    PRIVATE_NETWORKS.includes(r.net) &&
    Number.isSafeInteger(r.at) &&
    r.at > 0 &&
    // A date a calendar can show: up to the year 9999.
    r.at < 253_402_300_800_000 &&
    (r.kind === 'payout' || r.kind === 'invoice') &&
    // A payout names its payer (who signs it); an invoice's payer is not in the record.
    (r.kind === 'invoice' ? r.from === null : typeof r.from === 'string' && BASE58_ADDRESS.test(r.from)) &&
    typeof r.to === 'string' &&
    BASE58_ADDRESS.test(r.to) &&
    (r.name === null || said(r.name, NAME_MAX) === r.name) &&
    typeof r.amount === 'string' &&
    DECIMAL.test(r.amount) &&
    typeof r.coin === 'string' &&
    SYMBOL.test(r.coin) &&
    (r.note === null || said(r.note, NOTE_MAX) === r.note) &&
    typeof r.tx === 'string' &&
    BASE58_SIGNATURE.test(r.tx)
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '='));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The payment as the link carries it: base64url JSON, fields in one order — what the signer signs. */
export function receiptPayload(r: ReceiptLink): string {
  const ordered: ReceiptLink = { v: 1, net: r.net, at: r.at, kind: r.kind, from: r.from, to: r.to, name: r.name, amount: r.amount, coin: r.coin, note: r.note, tx: r.tx };
  return toBase64Url(new TextEncoder().encode(JSON.stringify(ordered)));
}

/**
 * Whose record the receipt is from, and so whose wallet signs it: the payer for a payout, the person paid for an invoice.
 * Anyone can write a link; only this wallet's signature makes the page say «Paid».
 */
export function receiptSigner(r: ReceiptLink): string {
  return r.kind === 'payout' && r.from ? r.from : r.to;
}

/** Did the wallet sign the very text — not a wrapper of it (some hardware wallets sign an envelope the page cannot check)? */
export function signedAsIs(message: string, signedMessage: Uint8Array): boolean {
  const text = new TextEncoder().encode(message);
  return text.length === signedMessage.length && text.every((byte, i) => byte === signedMessage[i]);
}

/** The text the wallet signs: the payment's own bytes, said to be a Ryntra receipt — never a transaction. */
export function receiptMessage(r: ReceiptLink): string {
  return `Ryntra receipt\n${receiptPayload(r)}`;
}

/** The `#fragment` of a receipt link: `#r=`, the payment, and the signer's signature of `receiptMessage` after a dot. */
export function receiptFragment(r: ReceiptLink, signature?: Uint8Array): string {
  return `#r=${receiptPayload(r)}${signature ? `.${toBase64Url(signature)}` : ''}`;
}

/** The whole link on `origin`. */
export function receiptUrl(origin: string, r: ReceiptLink, signature?: Uint8Array): string {
  return `${origin.replace(/\/+$/, '')}${RECEIPT_PATH}${receiptFragment(r, signature)}`;
}

const FRAGMENT = /^#?r=([A-Za-z0-9_-]{1,2400})(?:\.([A-Za-z0-9_-]{86}))?$/;

function payloadOf(text: string): ReceiptLink | null {
  const bytes = fromBase64Url(text);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return isReceiptLink(value) ? value : null;
  } catch {
    return null;
  }
}

/** The payment a link's fragment carries; null for anything that is not one. Whether it is signed — `checkReceipt`. */
export function readReceiptFragment(hash: string): ReceiptLink | null {
  const m = FRAGMENT.exec(hash.trim());
  return m ? payloadOf(m[1]) : null;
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

export type ReceiptCheck =
  | Readonly<{ state: 'signed'; receipt: ReceiptLink }>
  /** This browser cannot check an Ed25519 signature: the payment is shown, never as «Paid». */
  | Readonly<{ state: 'unchecked'; receipt: ReceiptLink }>
  /** Not a receipt, not signed, or signed by another wallet than the record's. */
  | Readonly<{ state: 'broken' }>;

/**
 * The link's payment and whether its signer signed it — in this browser (WebCrypto Ed25519), nothing asked of any server.
 * `subtle` is handed in by tests; the page passes `crypto.subtle`.
 */
export async function checkReceipt(hash: string, subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle): Promise<ReceiptCheck> {
  const m = FRAGMENT.exec(hash.trim());
  const receipt = m ? payloadOf(m[1]) : null;
  if (!m || !receipt || !m[2]) return { state: 'broken' };
  const signature = fromBase64Url(m[2]);
  const signer = addressBytes(receiptSigner(receipt));
  if (!signature || signature.length !== 64 || !signer) return { state: 'broken' };
  if (!subtle) return { state: 'unchecked', receipt };
  let key: CryptoKey;
  try {
    key = await subtle.importKey('raw', new Uint8Array(signer), { name: 'Ed25519' }, false, ['verify']);
  } catch {
    return { state: 'unchecked', receipt };
  }
  try {
    const ok = await subtle.verify({ name: 'Ed25519' }, key, new Uint8Array(signature), new TextEncoder().encode(`Ryntra receipt\n${m[1]}`));
    return ok ? { state: 'signed', receipt } : { state: 'broken' };
  } catch {
    return { state: 'broken' };
  }
}
