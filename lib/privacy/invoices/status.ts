/**
 * How the recipient learns an invoice is paid: by the payer's mark, held against their own private balance — never by
 * the sum alone (before it, the first incoming payment of the invoice's exact sum «paid» it).
 *
 * A private transfer shows its two addresses on chain and neither its coin nor its sum — so nothing public could say
 * which invoice it paid. The recipient's own private history (the SDK's `getPrivateTransactions` after a sync) lists every
 * payment that came in, with its coin, its exact sum, its slot and its signature — but not what it was for: two clients
 * asked for the same sum look alike there, and so does the recipient's own «Hide» of that sum. So:
 *
 * - **paid** — only by the invoice's mark (`mark.ts`): the payer's signed word that one transaction paid this invoice,
 *   checked against this history and the chain, then sealed in the recipient's browser (`store.client.ts`), so a later
 *   read never moves it. An invoice sealed as paid before the mark existed stays paid, as it was.
 * - **came** — a payment of exactly the invoice's coin and sum came in after the invoice was made, and no mark names it.
 *   The screen says so and shows the transaction; it is not «paid». Invoices are matched oldest first and one payment
 *   stands under one invoice only, so two invoices of one sum never both show the same payment.
 * - **waiting** / **expired** — nothing of the kind came; the clock says which.
 *
 * Pure: the private history and the clock are handed in.
 */

import type { PrivateInvoice } from './model.ts';

/** One payment that came into the private balance, as the SDK's history records it. */
export type Inbound = Readonly<{ key: string; signature: string; slot: bigint; mint: string; amount: bigint }>;

/**
 * The settling payment of an invoice: which transaction, at what slot. `by: 'mark'` and `payer` — it was sealed by the
 * payer's mark (`mark.ts`), signed by that wallet; a record without them was sealed before the mark existed.
 */
export type Paid = Readonly<{ signature: string; slot: bigint; key: string; by?: 'mark'; payer?: string }>;

/** A payment of the invoice's coin and sum that came in with no mark: shown, never taken as «paid». */
export type Came = Readonly<{ signature: string; slot: bigint; key: string }>;

/** A refund the seller sent back to the payer: the transaction, how much, when. */
export type Refund = Readonly<{ signature: string; amount: bigint; at: number }>;

/**
 * A refund reserved before its transfer is signed: its own id, how much, since when. Sealed with the invoice,
 * so another tab, a second press or a reload finds it and sends nothing more; it becomes a `Refund` once the transfer
 * landed and goes only when nothing moved. One at a time per invoice.
 */
export type RefundHold = Readonly<{ id: string; amount: bigint; at: number }>;

/**
 * An invoice as its recipient keeps it: the invoice, the slot it was made at, its payment once matched, its refunds,
 * and the refund on its way, if any.
 */
export type Kept = Readonly<{ invoice: PrivateInvoice; sinceSlot: bigint; paid: Paid | null; refunds?: readonly Refund[]; held?: RefundHold | null }>;

/** What of a paid invoice may still be refunded: the sum less every refund and the one on its way; 0 while it is not paid. */
export function refundLeft(kept: Pick<Kept, 'invoice' | 'paid' | 'refunds' | 'held'>): bigint {
  if (!kept.paid) return 0n;
  const back = (kept.refunds ?? []).reduce((sum, one) => sum + one.amount, 0n) + (kept.held?.amount ?? 0n);
  return back >= kept.invoice.amount ? 0n : kept.invoice.amount - back;
}

/** Whether a refund of the invoice is on its way, or went and was not written: no other refund passes it. */
export function refundHeld(kept: Pick<Kept, 'held'>): boolean {
  return Boolean(kept.held);
}

/**
 * The invoice with what is left of it reserved for one refund, before anything is signed — or null: not paid by a
 * mark (no payer known), a refund already on its way, nothing left.
 */
export function holdRefund<K extends Kept>(kept: K, id: string, at: number): K | null {
  if (!refundTo(kept) || kept.held) return null;
  const amount = refundLeft(kept);
  return amount > 0n ? { ...kept, held: { id, amount, at } } : null;
}

/** The invoice once the held refund landed: written as a refund with its transaction. Null — the hold is not this one. */
export function landRefund<K extends Kept>(kept: K, id: string, signature: string, at: number): K | null {
  if (!kept.held || kept.held.id !== id || !signature) return null;
  return { ...kept, held: null, refunds: [...(kept.refunds ?? []), { signature, amount: kept.held.amount, at }] };
}

/** The invoice once the held refund moved nothing: the hold goes. Null — the hold is not this one. */
export function dropRefund<K extends Kept>(kept: K, id: string): K | null {
  return kept.held && kept.held.id === id ? { ...kept, held: null } : null;
}

/**
 * Whether a private step that failed may still have sent its transaction: only a confirmation that did not come
 * (`CLIENT_RPC`, the SDK's «signature not confirmed») or a failure nothing names. Every other failure — the wallet said
 * no, a rule before money, the relay's ceiling, a build the SDK refused — came before anything was sent.
 */
export function mayHaveSent(failure: Readonly<{ code: string }> | null): boolean {
  return failure !== null && (failure.code === 'CLIENT_RPC' || failure.code === 'UNKNOWN');
}

/**
 * Whom a refund goes to: the payer the mark named and signed for — never a guess from the chain. Null while the
 * invoice is not paid by a mark (sealed before marks existed), so there is no one to send it back to.
 */
export function refundTo(kept: Pick<Kept, 'paid'>): string | null {
  return kept.paid?.by === 'mark' && kept.paid.payer ? kept.paid.payer : null;
}

export type InvoiceState = 'waiting' | 'came' | 'paid' | 'expired';

export type Settled = Readonly<{ state: InvoiceState; paid: Paid | null; came: Came | null }>;

const KINDS = new Set(['deposit', 'privateTransfer']);

function big(value: unknown): bigint | null {
  try {
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  } catch {
    /* not a number */
  }
  return null;
}

/**
 * The payments that came in, from the SDK's private history: inbound, confirmed, a deposit or a private transfer,
 * with a signature, a slot and a positive sum. Anything else — what the person sent, split or merged — is not a payment
 * to them.
 */
export function inboundOf(records: readonly unknown[]): readonly Inbound[] {
  const out: Inbound[] = [];
  for (const raw of records) {
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as { id?: { signature?: unknown; slot?: unknown; index?: unknown }; kind?: unknown; direction?: unknown; status?: unknown; asset?: unknown; amount?: unknown };
    if (record.direction !== 'inbound' || record.status !== 'confirmed' || !KINDS.has(String(record.kind))) continue;
    const signature = typeof record.id?.signature === 'string' ? record.id.signature : null;
    const slot = big(record.id?.slot);
    const index = big(record.id?.index) ?? 0n;
    const amount = big(record.amount);
    if (!signature || slot === null || amount === null || amount <= 0n || record.asset === undefined || record.asset === null) continue;
    out.push(Object.freeze({ key: `${signature}#${index}`, signature, slot, mint: String(record.asset), amount }));
  }
  return out;
}

/**
 * Every kept invoice's state now: paid (sealed by its mark, or before the mark existed), came (the same sum, no mark),
 * waiting, or expired with nothing come. Nothing here makes an invoice «paid»: that is the mark's alone (`decideMark`).
 */
export function settle(kept: readonly Kept[], inbound: readonly Inbound[], now: number): ReadonlyMap<string, Settled> {
  const out = new Map<string, Settled>();
  const used = new Set<string>();
  for (const one of kept) if (one.paid) used.add(one.paid.key);
  const payments = [...inbound].sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const sealed = new Set<string>();
  const oldestFirst = [...kept].sort((a, b) => a.invoice.createdAt - b.invoice.createdAt || (a.invoice.id < b.invoice.id ? -1 : 1));
  for (const one of oldestFirst) {
    const { invoice } = one;
    // One payment pays one invoice: a second record sealed with the same payment does not read as paid.
    if (one.paid && !sealed.has(one.paid.key)) {
      sealed.add(one.paid.key);
      out.set(invoice.id, { state: 'paid', paid: one.paid, came: null });
      continue;
    }
    const match = payments.find((p) => !used.has(p.key) && p.mint === invoice.mint && p.amount === invoice.amount && p.slot >= one.sinceSlot);
    if (match) {
      // One payment stands under one invoice — the oldest it fits — and only as «came».
      used.add(match.key);
      out.set(invoice.id, { state: 'came', paid: null, came: { signature: match.signature, slot: match.slot, key: match.key } });
      continue;
    }
    out.set(invoice.id, { state: now >= invoice.expiresAt ? 'expired' : 'waiting', paid: null, came: null });
  }
  return out;
}

/** Whether an invoice still asks for its money: waiting, or a sum came that no mark names. */
export function isOpen(state: InvoiceState | undefined): boolean {
  return state === 'waiting' || state === 'came';
}

/** «Waiting for …»: the sums not yet paid — waiting, or come without a mark — by coin, in the order the coins first appear. */
export function waitingTotals(kept: readonly Kept[], settled: ReadonlyMap<string, Settled>): readonly (Readonly<{ mint: string; amount: bigint }>)[] {
  const totals = new Map<string, bigint>();
  for (const { invoice } of kept) {
    if (!isOpen(settled.get(invoice.id)?.state)) continue;
    totals.set(invoice.mint, (totals.get(invoice.mint) ?? 0n) + invoice.amount);
  }
  return [...totals].map(([mint, amount]) => ({ mint, amount }));
}

/** The list as the screen shows it: the unpaid first (soonest to expire on top), then paid and expired, newest first. */
export function listOrder<T extends Kept>(kept: readonly T[], settled: ReadonlyMap<string, Settled>): readonly T[] {
  const rank = (one: T) => (isOpen(settled.get(one.invoice.id)?.state) ? 0 : 1);
  return [...kept].sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.invoice.expiresAt - b.invoice.expiresAt : b.invoice.createdAt - a.invoice.createdAt));
}
