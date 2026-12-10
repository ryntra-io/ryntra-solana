/**
 * The private invoice as the part of its link after `#` — `/private/pay#i=<invoice+checksum>`.
 *
 * Browsers never send a fragment to a server, so the invoice — to whom, the coin, the exact sum, what it is for, until
 * when — reaches only whoever holds the link: the recipient who made it and the payer they gave it to. The payer's page
 * strips the fragment from its analytics before anything is sent (as the claim page does).
 *
 * A 4-byte SHA-256 checksum refuses a cut or changed link before anything is shown or signed. Base64url, no padding.
 * The link carries no secret: it holds nothing but the ask, and paying it still needs the payer's own wallet.
 * Pure: Web Crypto's `subtle.digest` only.
 */

import { ADDRESS, FOR_WHAT_MAX, INVOICE_ID, ITEMS_MAX, LONGEST_MS, MAX_UNITS, cartTotal, cleanForWhat, coinOf, type CartItem, type PrivateInvoice } from './model.ts';

const PREFIX = 'i=';
const VERSION = 1;

/** The payer's page. */
export const PAY_PATH = '/private/pay';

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

async function check4(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))).slice(0, 4);
}

/** The invoice on the wire: short keys, the sum as a decimal string of units, times in whole seconds. */
type Wire = { v: number; i: string; t: string; m: string; a: string; f?: string; c: number; e: number; l?: [string, number, string][] };

/** The most bytes an invoice and its checksum may take in a link: a longer one is no invoice (`decodeInvoice`). */
export const INVOICE_BYTES_MAX = 2048;

function bodyOf(invoice: PrivateInvoice): Uint8Array {
  const wire: Wire = {
    v: VERSION,
    i: invoice.id,
    t: invoice.to,
    m: invoice.mint,
    a: invoice.amount.toString(),
    ...(invoice.forWhat ? { f: invoice.forWhat } : {}),
    c: Math.floor(invoice.createdAt / 1000),
    e: Math.floor(invoice.expiresAt / 1000),
    // The till's lines, when there are any: name, how many, price of one in smallest units.
    ...(invoice.items?.length ? { l: invoice.items.map((item): [string, number, string] => [item.name, item.qty, item.price.toString()]) } : {}),
  };
  return new TextEncoder().encode(JSON.stringify(wire));
}

/**
 * Whether the invoice fits in its link: what the payer's page and the Solana Pay request read back is never longer than
 * `INVOICE_BYTES_MAX`, so a till of many long lines is refused when it is made, never after it was given out.
 */
export function invoiceFits(invoice: PrivateInvoice): boolean {
  return bodyOf(invoice).length + 4 <= INVOICE_BYTES_MAX;
}

/** `i=<invoice+checksum>` — the part of the link after `#`. */
export async function encodeInvoice(invoice: PrivateInvoice): Promise<string> {
  const body = bodyOf(invoice);
  return `${PREFIX}${toB64url(new Uint8Array([...body, ...(await check4(body))]))}`;
}

/**
 * The invoice from a link's hash (with or without `#`), or null when the link is cut, changed or asks for what no
 * invoice may: an unknown coin, a sum of nothing or past the ring's bound, a time back to front or longer than a month.
 */
export async function decodeInvoice(hash: string): Promise<PrivateInvoice | null> {
  const text = hash.replace(/^#/, '');
  if (!text.startsWith(PREFIX)) return null;
  const bytes = fromB64url(text.slice(PREFIX.length));
  if (!bytes || bytes.length < 5 || bytes.length > INVOICE_BYTES_MAX) return null;
  const body = bytes.slice(0, -4);
  const sum = bytes.slice(-4);
  const want = await check4(body);
  if (!sum.every((byte, index) => byte === want[index])) return null;
  let wire: Partial<Wire>;
  try {
    wire = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as Partial<Wire>;
  } catch {
    return null;
  }
  if (!wire || typeof wire !== 'object' || wire.v !== VERSION) return null;
  const { i, t, m, a, f, c, e, l } = wire;
  if (typeof i !== 'string' || !INVOICE_ID.test(i)) return null;
  if (typeof t !== 'string' || !ADDRESS.test(t)) return null;
  if (typeof m !== 'string' || !coinOf(m)) return null;
  if (typeof a !== 'string' || !/^[1-9]\d{0,19}$/.test(a) || BigInt(a) > MAX_UNITS) return null;
  if (f !== undefined && (typeof f !== 'string' || cleanForWhat(f) !== f || [...f].length > FOR_WHAT_MAX)) return null;
  if (!Number.isSafeInteger(c) || !Number.isSafeInteger(e) || (c as number) <= 0 || (e as number) <= (c as number)) return null;
  const createdAt = (c as number) * 1000;
  const expiresAt = (e as number) * 1000;
  if (expiresAt - createdAt > LONGEST_MS) return null;
  let items: CartItem[] | null = null;
  if (l !== undefined) {
    if (!Array.isArray(l) || l.length === 0 || l.length > ITEMS_MAX) return null;
    items = [];
    for (const row of l) {
      if (!Array.isArray(row) || row.length !== 3) return null;
      const [name, qty, price] = row;
      if (typeof name !== 'string' || typeof qty !== 'number' || typeof price !== 'string' || !/^[1-9]\d{0,19}$/.test(price)) return null;
      items.push(Object.freeze({ name, qty, price: BigInt(price) }));
    }
    // The lines must be valid and add up to the very sum asked: a changed line or a changed sum is no invoice.
    if (cartTotal(items) !== BigInt(a)) return null;
  }
  return Object.freeze({ id: i, to: t, mint: m, amount: BigInt(a), forWhat: f ?? null, createdAt, expiresAt, ...(items ? { items: Object.freeze(items) } : {}) });
}

/** The link a recipient sends: the payer's page on this site, the invoice after `#`. */
export function payUrl(origin: string, fragment: string): string {
  return `${origin}${PAY_PATH}#${fragment}`;
}
