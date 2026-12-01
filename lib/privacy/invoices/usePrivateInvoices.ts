/**
 * The recipient's private invoices, for «Money → Invoices» in its private mode: the invoices this wallet
 * made in this browser, each one's state, «waiting for …», and a new one.
 *
 * States come from three places only: the clock (waiting, expired), the recipient's own private history (a sum that
 * came — `status.ts`) and the payer's mark (paid — `mark.ts`, never the sum alone). A read that fails changes
 * nothing: every invoice keeps the state it had, and a payment once sealed stays.
 * Making an invoice signs nothing and sends nothing: it reads the slot, seals the invoice here and gives the link.
 */

import { create } from 'zustand';
import { loadPrivate } from '../sdk.client.ts';
import { PRIVATE_NET } from '../network.ts';
import { dropBook, invoiceSlot, payerOf, readInbound, takesPrivate } from './chain.client.ts';
import { encodeInvoice, payUrl } from './code.ts';
import { checkMark, decideMark, findMarked, type MarkRefusal } from './mark.ts';
import { makeInvoice, type NewInvoice } from './model.ts';
import { settle, type Paid, type Settled } from './status.ts';
import { keepInvoice, keptInvoices, markPaid, type KeptInvoice } from './store.client.ts';

/** How the private history was last read: not yet, now, fine, no keys in this browser, or it did not answer. */
export type InboundRead = 'idle' | 'reading' | 'ready' | 'nokeys' | 'failed';

/**
 * What a payer's mark came to: sealed as paid; the invoice was paid already; this browser holds no keys to read the
 * private history with; or it sealed nothing, and why (`mark.ts`).
 */
export type Confirmed =
  | Readonly<{ state: 'paid'; paid: Paid }>
  | Readonly<{ state: 'already'; paid: Paid | null }>
  | Readonly<{ state: 'nokeys' }>
  | Readonly<{ state: 'refused'; why: Exclude<MarkRefusal, 'already'> }>;

export type Made = Readonly<{ ok: true; kept: KeptInvoice; url: string }> | Readonly<{ ok: false; reason: 'closed' | 'invalid' | 'failed' }>;

type State = Readonly<{
  owner: string | null;
  /** Loading what this browser keeps. */
  loaded: boolean;
  kept: readonly KeptInvoice[];
  settled: ReadonlyMap<string, Settled>;
  read: InboundRead;
  making: boolean;
}>;

type Actions = Readonly<{
  follow: (owner: string | null) => void;
  /** Reads the private history again and settles what it can. */
  check: () => Promise<void>;
  /**
   * The payer's mark, brought by a link: held to the signature, this wallet's kept invoice, its own private history and
   * the paying transaction on chain — and only then sealed as paid (`decideMark`). `invoiceId` — the link's own invoice.
   */
  confirm: (markText: string, invoiceId: string) => Promise<Confirmed>;
  make: (form: Omit<NewInvoice, 'to'>) => Promise<Made>;
}>;

let ticket = 0;

export const usePrivateInvoices = create<State & Actions>((set, get) => {
  const resettle = (kept: readonly KeptInvoice[]) => set({ kept, settled: settle(kept, [], Date.now()) });

  async function load(owner: string): Promise<void> {
    const mine = ++ticket;
    const kept = await keptInvoices(owner).catch(() => [] as readonly KeptInvoice[]);
    if (mine !== ticket) return;
    set({ loaded: true });
    resettle(kept);
  }

  return {
    owner: null,
    loaded: false,
    kept: [],
    settled: new Map(),
    read: 'idle',
    making: false,

    follow: (owner) => {
      if (owner === get().owner) return;
      ticket += 1;
      dropBook();
      set({ owner, loaded: false, kept: [], settled: new Map(), read: 'idle', making: false });
      if (owner) void load(owner);
    },

    check: async () => {
      const owner = get().owner;
      if (!owner || get().read === 'reading') return;
      const mine = ticket;
      set({ read: 'reading' });
      try {
        const ctx = await loadPrivate();
        const inbound = await readInbound(ctx, owner);
        if (mine !== ticket) return;
        if (inbound === null) return set({ read: 'nokeys' });
        // A sum that came is shown as come; nothing is sealed as paid here — that is the mark's alone (`confirm`).
        set({ settled: settle(get().kept, inbound, Date.now()), read: 'ready' });
      } catch {
        if (mine === ticket) set({ read: 'failed', settled: settle(get().kept, [], Date.now()) });
      }
    },

    confirm: async (markText, invoiceId) => {
      const owner = get().owner;
      if (!owner) return { state: 'refused', why: 'notMine' };
      const mine = ticket;
      try {
        // The signature first: a text that is not a signed mark asks nothing of the ring or the chain.
        const check = await checkMark(markText);
        if (check.state === 'broken') return { state: 'refused', why: 'broken' };
        if (check.state === 'unchecked') return { state: 'refused', why: 'unchecked' };
        // The kept invoices as the browser has them now, not as the list last showed them.
        const kept = await keptInvoices(owner);
        const before = kept.find((k) => k.invoice.id === check.mark.id);
        if (check.mark.id === invoiceId && before?.paid) return { state: 'already', paid: before.paid };
        const ctx = await loadPrivate();
        const inbound = await readInbound(ctx, owner);
        if (inbound === null) return { state: 'nokeys' };
        const input = { check, net: PRIVATE_NET, invoiceId, kept, inbound };
        const found = findMarked(input);
        if (!found.ok) return found.why === 'already' ? { state: 'already', paid: null } : { state: 'refused', why: found.why };
        // Who paid that transaction, as the chain has it: a read that fails or finds nothing seals nothing.
        const chainPayer = await payerOf(ctx, found.mark.tx).catch(() => null);
        const decided = decideMark({ ...input, chainPayer });
        if (!decided.ok) return decided.why === 'already' ? { state: 'already', paid: null } : { state: 'refused', why: decided.why };
        // Sealed against the invoices as they are kept at this very moment: a payment another invoice took meanwhile seals nothing.
        if (!(await markPaid(owner, decided.id, decided.paid))) {
          const now = (await keptInvoices(owner)).find((k) => k.invoice.id === decided.id);
          return now?.paid ? { state: 'already', paid: now.paid } : { state: 'refused', why: 'taken' };
        }
        if (mine === ticket) {
          const next = kept.map((k) => (k.invoice.id === decided.id ? { ...k, paid: decided.paid } : k));
          set({ loaded: true, kept: next, settled: settle(next, inbound, Date.now()), read: 'ready' });
        }
        return { state: 'paid', paid: decided.paid };
      } catch {
        return { state: 'refused', why: 'unread' };
      }
    },

    make: async (form) => {
      const owner = get().owner;
      if (!owner || get().making) return { ok: false, reason: 'failed' };
      set({ making: true });
      const mine = ticket;
      try {
        const ctx = await loadPrivate();
        // The payment lands in the private balance: an invoice is made only for a wallet whose private balance is on.
        if (!(await takesPrivate(ctx, owner))) return { ok: false, reason: 'closed' };
        const sinceSlot = await invoiceSlot(ctx);
        const invoice = makeInvoice({ ...form, to: owner }, Date.now(), crypto.getRandomValues(new Uint8Array(8)));
        if (!invoice) return { ok: false, reason: 'invalid' };
        const fragment = await encodeInvoice(invoice);
        const kept = await keepInvoice(owner, invoice, sinceSlot, fragment);
        if (mine === ticket) resettle([...get().kept, kept]);
        return { ok: true, kept, url: payUrl(window.location.origin, fragment) };
      } catch {
        return { ok: false, reason: 'failed' };
      } finally {
        if (mine === ticket) set({ making: false });
      }
    },
  };
});

/** The link of a kept invoice, on this site. */
export function keptUrl(kept: Pick<KeptInvoice, 'fragment'>): string {
  return payUrl(window.location.origin, kept.fragment);
}
