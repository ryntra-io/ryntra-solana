/**
 * Where private invoices live: in the browser that made or paid them, sealed in the private balance's own vault
 * (`../vault.client.ts` — AES-GCM under a key the browser keeps to itself). Nothing here goes to a server.
 *
 * - The recipient keeps each invoice they made: the invoice itself with «what it is for», the slot it was made at (a
 *   payment before it pays nothing), its link, and — once the payer's mark names it (`mark.ts`) — the payment
 *   that settled it, with the wallet that signed the mark. A record sealed as paid before the mark existed carries
 *   neither and reads as it always did.
 * - The payer keeps a note of each invoice paid from this browser, so the page says «Paid» instead of asking again —
 *   and, once their wallet signed it, the confirmation they hand the recipient, so it is signed once.
 *
 * Clearing the site's data clears them; the invoice itself still stands whole in the link the recipient sent.
 */

import { forget, ids, seal, unseal } from '../vault.client.ts';
import type { PrivateInvoice } from './model.ts';
import { dropRefund, holdRefund, landRefund, type Kept, type Paid, type RefundHold } from './status.ts';
import { PRIVATE_NET } from '../network.ts';

const NETWORK = PRIVATE_NET;

const keptPrefix = (owner: string) => `invoice:${NETWORK}:${owner}:`;
const keptId = (owner: string, id: string) => `${keptPrefix(owner)}${id}`;
const paidHereId = (id: string) => `invoice-paid:${NETWORK}:${id}`;

type StoredInvoice = Readonly<{
  invoice: Readonly<{ id: string; to: string; mint: string; amount: string; forWhat: string | null; createdAt: number; expiresAt: number; items?: readonly (readonly [string, number, string])[] }>;
  /** The seller's refunds of this invoice: each a private transfer back to the payer. */
  refunds?: readonly Readonly<{ signature: string; amount: string; at: number }>[];
  /** The refund on its way (`RefundHold`): reserved before it was signed, until it is written or moved nothing. */
  held?: Readonly<{ id: string; amount: string; at: number }>;
  sinceSlot: string;
  fragment: string;
  /** `by` and `payer` — sealed by the payer's mark; absent on a record from before the mark. */
  paid: Readonly<{ signature: string; slot: string; key: string; by?: 'mark'; payer?: string }> | null;
}>;

/** A stored payment as the page holds it; the mark's two fields only when the record carries both, whole. */
function paidFrom(stored: NonNullable<StoredInvoice['paid']>): Paid {
  const base = { signature: stored.signature, slot: BigInt(stored.slot), key: stored.key };
  return stored.by === 'mark' && typeof stored.payer === 'string' ? { ...base, by: 'mark', payer: stored.payer } : base;
}

function paidTo(paid: Paid): NonNullable<StoredInvoice['paid']> {
  const base = { signature: paid.signature, slot: paid.slot.toString(), key: paid.key };
  return paid.by === 'mark' && paid.payer ? { ...base, by: 'mark', payer: paid.payer } : base;
}

/** A kept invoice and the part of its link after `#`. */
export type KeptInvoice = Kept & Readonly<{ fragment: string }>;

function fromStored(stored: StoredInvoice): KeptInvoice | null {
  try {
    const { invoice } = stored;
    const { items, ...plain } = invoice;
    return {
      invoice: Object.freeze({ ...plain, amount: BigInt(invoice.amount), ...(items?.length ? { items: Object.freeze(items.map(([name, qty, price]) => Object.freeze({ name, qty, price: BigInt(price) }))) } : {}) }),
      sinceSlot: BigInt(stored.sinceSlot),
      fragment: stored.fragment,
      paid: stored.paid ? paidFrom(stored.paid) : null,
      ...(stored.refunds?.length ? { refunds: Object.freeze(stored.refunds.map((one) => Object.freeze({ signature: one.signature, amount: BigInt(one.amount), at: one.at }))) } : {}),
      ...(stored.held ? { held: Object.freeze({ id: stored.held.id, amount: BigInt(stored.held.amount), at: stored.held.at }) } : {}),
    };
  } catch {
    return null;
  }
}

function toStored(kept: KeptInvoice): StoredInvoice {
  const { invoice } = kept;
  return {
    invoice: {
      id: invoice.id,
      to: invoice.to,
      mint: invoice.mint,
      amount: invoice.amount.toString(),
      forWhat: invoice.forWhat,
      createdAt: invoice.createdAt,
      expiresAt: invoice.expiresAt,
      ...(invoice.items?.length ? { items: invoice.items.map((item) => [item.name, item.qty, item.price.toString()] as const) } : {}),
    },
    sinceSlot: kept.sinceSlot.toString(),
    fragment: kept.fragment,
    paid: kept.paid ? paidTo(kept.paid) : null,
    ...(kept.refunds?.length ? { refunds: kept.refunds.map((one) => ({ signature: one.signature, amount: one.amount.toString(), at: one.at })) } : {}),
    ...(kept.held ? { held: { id: kept.held.id, amount: kept.held.amount.toString(), at: kept.held.at } } : {}),
  };
}

/** Every invoice this wallet made in this browser. */
export async function keptInvoices(owner: string): Promise<readonly KeptInvoice[]> {
  const out: KeptInvoice[] = [];
  for (const id of await ids(keptPrefix(owner))) {
    const stored = await unseal<StoredInvoice>(id);
    const kept = stored ? fromStored(stored) : null;
    if (kept) out.push(kept);
  }
  return out;
}

export async function keepInvoice(owner: string, invoice: PrivateInvoice, sinceSlot: bigint, fragment: string): Promise<KeptInvoice> {
  const kept: KeptInvoice = { invoice, sinceSlot, fragment, paid: null };
  await seal(keptId(owner, invoice.id), toStored(kept));
  return kept;
}

/** Seals a payment found for an invoice; one already sealed is never replaced. */
/**
 * Seals an invoice as paid by `paid` — and says whether it did. One payment pays one invoice: the kept invoices are read
 * again at the very moment of sealing, and a payment that already stands under another invoice seals nothing (the
 * review: two marks naming one transaction, checked side by side, would each have found both unpaid). Where
 * the browser has locks, the read and the seal run under one, so two tabs cannot both pass that check.
 */
export async function markPaid(owner: string, id: string, paid: Paid): Promise<boolean> {
  const sealIt = async (): Promise<boolean> => {
    const all = await keptInvoices(owner);
    const kept = all.find((one) => one.invoice.id === id);
    if (!kept || kept.paid) return false;
    if (all.some((one) => one.invoice.id !== id && one.paid?.key === paid.key)) return false;
    await seal(keptId(owner, id), toStored({ ...kept, paid }));
    return true;
  };
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request(`ryntra-invoice-seal:${NETWORK}:${owner}`, sealIt) : sealIt();
}

/**
 * One change to one kept invoice, read again at that very moment and sealed under the same lock as the seal of «paid»:
 * two tabs never both pass the check. `change` gives the invoice as it is to be kept, or null — nothing is written.
 */
async function changeKept(owner: string, id: string, change: (kept: KeptInvoice) => KeptInvoice | null): Promise<KeptInvoice | null> {
  const write = async (): Promise<KeptInvoice | null> => {
    const kept = (await keptInvoices(owner)).find((one) => one.invoice.id === id);
    const next = kept ? change(kept) : null;
    if (!next) return null;
    await seal(keptId(owner, id), toStored(next));
    return next;
  };
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request(`ryntra-invoice-seal:${NETWORK}:${owner}`, write) : write();
}

/**
 * Reserves what is left of a paid invoice for one refund, before anything is signed: sealed with the
 * invoice, so a second tab, a second press or a reload finds it and sends nothing. Null — nothing may be refunded now
 * (not paid by a mark, nothing left, a refund already on its way). A seal that fails throws: nothing is sent then.
 */
export async function holdKeptRefund(owner: string, id: string, at: number): Promise<RefundHold | null> {
  const hold = crypto.getRandomValues(new Uint8Array(8)).reduce((text, byte) => text + byte.toString(16).padStart(2, '0'), '');
  return (await changeKept(owner, id, (kept) => holdRefund(kept, hold, at)))?.held ?? null;
}

/** The held refund landed: written as a refund with its transaction, so the list, the receipt and the report show it. */
export async function landKeptRefund(owner: string, id: string, hold: string, signature: string, at: number): Promise<boolean> {
  return (await changeKept(owner, id, (kept) => landRefund(kept, hold, signature, at))) !== null;
}

/** The held refund moved nothing: the hold goes, what is left is as it was. */
export async function dropKeptRefund(owner: string, id: string, hold: string): Promise<boolean> {
  return (await changeKept(owner, id, (kept) => dropRefund(kept, hold))) !== null;
}

export async function forgetInvoice(owner: string, id: string): Promise<void> {
  await forget(keptId(owner, id));
}

/** `confirmation` — the signed mark of this payment (`mark.ts`), kept once the payer's wallet signed it. */
export type PaidHere = Readonly<{ signature: string; payer: string; at: number; confirmation?: string }>;

/** The payer's note: this browser paid this invoice, with this transaction. */
export async function rememberPayment(id: string, mark: PaidHere): Promise<void> {
  await seal(paidHereId(id), mark);
}

export async function paymentHere(id: string): Promise<PaidHere | null> {
  try {
    return await unseal<PaidHere>(paidHereId(id));
  } catch {
    return null;
  }
}
