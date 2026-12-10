/**
 * The Solana Pay transaction request of a private invoice (`solana-pay.ts`), answered on the server:
 *
 * - GET — the label and icon the payer's wallet shows (the Solana Pay spec);
 * - POST `{ account }` — the invoice read back from the query (its checksum, coin, sum and time held as the payer's page
 *   holds them), the rules before money asked of both addresses (the same list and pause as the relay's, `relayGate`),
 *   then the ring's deposit built for the payer's wallet as fee payer, made out to the seller, unsigned — and handed
 *   back as base64 for the wallet to sign and send. Ryntra signs nothing and holds no key; the server never sees the
 *   payer's keys. The deposit is built by the same SDK the page loads, talking to Helius with this server's key.
 *
 * Before anything reaches Helius the POST is counted as the relay counts a call with no sign-in (`count`,
 * `pay-count.server.ts`); before the bytes go back they are held to what a deposit for this payer must be
 * (`depositChecked`): the payer pays the fee and is the one signer, only the ring's programs and its helpers, and it fits.
 *
 * Nothing here moves money: the wallet asks its own person before anything is signed. The network is the private
 * balance's own (`openNetwork`), open unless `closed`.
 */

import { decodeInvoice } from './code.ts';
import { isExpired, type PrivateInvoice } from './model.ts';
import { PAY_REFUSAL_TEXT, accountOf, fragmentOfQuery, payMessage, type PayRefusal } from './solana-pay.ts';
import { RING_SOL, type PrivateNetwork } from '../network.ts';
import type { Mark } from '../gate/core.ts';
import { transactionVerdict } from '../relay-strict.ts';
import { readTransaction } from '../relay-tx.ts';

/**
 * What the count says of one POST (`pay-count.server.ts`): counted — go on; spent — this caller waits so many seconds;
 * refused — the store did not answer.
 */
export type PayCounted = Readonly<{ kind: 'counted' }> | Readonly<{ kind: 'spent'; retryAfterSeconds: number }> | Readonly<{ kind: 'refused' }>;

/** What the request needs from the server: the network open now, its count, the rules' answer, a deposit builder, the clock. */
export type PayDeps = Readonly<{
  network: () => PrivateNetwork | null;
  /** Counts the POST before it reaches Helius, as the relay counts a call with no sign-in. */
  count: (network: PrivateNetwork) => Promise<PayCounted>;
  gate: (addresses: readonly string[], network: PrivateNetwork) => Promise<Readonly<{ paused: boolean; stale: boolean; marks: Readonly<Record<string, Mark>> }>>;
  /** Whether the seller's private balance is on (the ring's registry). */
  registered: (network: PrivateNetwork, address: string) => Promise<boolean>;
  /** The deposit, unsigned, as wire bytes in base64. */
  deposit: (network: PrivateNetwork, input: Readonly<{ payer: string; invoice: PrivateInvoice }>) => Promise<string>;
  now: () => number;
  label: string;
  icon: string;
}>;

const HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' };

function json(body: unknown, status = 200, extra: Readonly<Record<string, string>> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });
}

function refuse(why: PayRefusal, status: number, extra?: Readonly<Record<string, string>>): Response {
  return json({ error: PAY_REFUSAL_TEXT[why], code: why }, status, extra);
}

/** The most bytes a transaction may take on the wire. */
export const WIRE_MAX = 1_232;

/**
 * Whether the deposit's bytes are what a deposit for this payer must be, before they go to the wallet — the checks the
 * simulation makes (`scripts/privacy/solana-pay-simulate.mjs`): at most `WIRE_MAX` bytes; the payer pays the network fee
 * and is the one signer; every program the ring's own or a helper the relay knows, the ring's among them
 * (`transactionVerdict`). Anything else — or bytes this cannot read — is no deposit to hand over.
 */
export function depositChecked(base64: string, payer: string): boolean {
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return false;
  let wire: Uint8Array;
  try {
    wire = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    return false;
  }
  if (wire.length > WIRE_MAX) return false;
  const read = readTransaction(wire);
  return read !== null && read.payer === payer && read.signers === 1 && transactionVerdict(wire) === 'ring';
}

/** The wallet's first call: who asks to be paid. */
export function payGet(deps: Pick<PayDeps, 'network' | 'label' | 'icon'>): Response {
  if (!deps.network()) return refuse('closed', 404);
  return json({ label: deps.label, icon: deps.icon });
}

/**
 * Whether the rules before money hold this payment — as the relay holds a deposit (`relay-gate.ts`): new deposits
 * paused, or any party not «clear» (flagged, or the list could not say).
 */
export function heldBy(answer: Readonly<{ paused: boolean; stale: boolean; marks: Readonly<Record<string, Mark>> }>, addresses: readonly string[]): boolean {
  if (answer.paused) return true;
  return addresses.some((address) => (answer.marks[address] ?? 'unchecked') !== 'clear');
}

/** The wallet's second call: the transaction to sign. */
export async function payPost(request: Request, deps: PayDeps): Promise<Response> {
  const network = deps.network();
  if (!network) return refuse('closed', 404);
  const fragment = fragmentOfQuery(new URL(request.url).search);
  const invoice = fragment ? await decodeInvoice(fragment) : null;
  if (!invoice) return refuse('invalid', 400);
  let body: unknown = null;
  try {
    const text = await request.text();
    body = text.length <= 4_096 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const payer = accountOf(body);
  if (!payer) return refuse('invalid', 400);
  if (isExpired(invoice, deps.now())) return refuse('expired', 400);
  if (payer === invoice.to) return refuse('own', 400);
  // Counted before anything reaches Helius: a caller in a loop slows here, a person who scans once passes.
  const counted = await deps.count(network).catch((): PayCounted => ({ kind: 'refused' }));
  if (counted.kind === 'spent') return refuse('busy', 429, { 'retry-after': String(Math.min(Math.max(1, counted.retryAfterSeconds), 3_600)) });
  if (counted.kind !== 'counted') return refuse('busy', 503);
  const parties = [payer, invoice.to];
  const rules = await deps.gate(parties, network).catch(() => null);
  if (!rules || heldBy(rules, parties)) return refuse('held', 403);
  if (!(await deps.registered(network, invoice.to).catch(() => false))) return refuse('unregistered', 400);
  let transaction: string;
  try {
    transaction = await deps.deposit(network, { payer, invoice });
  } catch {
    return refuse('failed', 502);
  }
  // Held to what a deposit for this payer must be before it goes to the wallet: anything else is not handed over.
  if (!depositChecked(transaction, payer)) return refuse('failed', 502);
  return json({ transaction, message: payMessage(invoice) });
}

/** The deposit's SDK input for an invoice: SOL by the ring's own name, any other coin by its mint. */
export function depositInput(payer: string, invoice: PrivateInvoice): Readonly<{ feePayer: string; recipient: string; amount: bigint; asset?: string }> {
  return { feePayer: payer, recipient: invoice.to, amount: invoice.amount, ...(invoice.mint === RING_SOL ? {} : { asset: invoice.mint }) };
}
