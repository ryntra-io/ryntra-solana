/**
 * A private invoice as a Solana Pay transaction request: the QR a seller shows at the till. Any wallet that
 * speaks Solana Pay scans it, asks Ryntra for the transaction and signs it — the invoice's exact sum goes from the
 * payer's wallet straight into the seller's private balance, the ring's deposit made out to the seller.
 *
 * What it is and is not, honestly: the payer and the sum are seen on chain, as for every deposit (`exposure.ts`,
 * `payIn`); what is hidden is the seller's balance from then on. A plain Solana Pay transfer request
 * (`solana:<address>?amount=`) would be an ordinary transfer to the seller's wallet — not this.
 *
 * A wallet brings no payer's mark (`mark.ts`), and the ring refuses a Solana Pay `reference` on its deposit (custom error
 * 7009 with one more read-only account — mainnet simulation without a signature, 8.12.2026), so the till cannot tie such
 * a payment to its invoice: it stays «Came in», never «Paid», and is refunded from «Send». That is why the till's QR is
 * the payer's page first and this one second, with a line saying so.
 *
 * The link is `solana:` + the encoded address of `/api/v1/privacy/pay?i=<invoice>` — the same `i=` the payer's page
 * carries after `#`. Here it rides in the query, because a wallet must fetch it: the server sees the ask (sum, coin,
 * to whom, what for), never anything of the payer's keys. Pure.
 */

import { ADDRESS, coinOf, unitsText, type PrivateInvoice } from './model.ts';

/** The transaction request's address on this site. */
export const SOLANA_PAY_PATH = '/api/v1/privacy/pay';

/** The QR's text: a Solana Pay transaction request for the invoice whose link part is `fragment` (`i=…`). */
export function solanaPayUrl(origin: string, fragment: string): string {
  const query = fragment.replace(/^#/, '');
  return `solana:${encodeURIComponent(`${origin}${SOLANA_PAY_PATH}?${query}`)}`;
}

/** The invoice's link part from the request's query: `i=…` exactly as the payer's page reads it after `#`. */
export function fragmentOfQuery(search: string): string | null {
  const value = new URLSearchParams(search).get('i');
  return value && /^[A-Za-z0-9_-]{8,2800}$/.test(value) ? `i=${value}` : null;
}

/** The payer's wallet address from the request's body (`{ "account": "<base58>" }`), or null. */
export function accountOf(body: unknown): string | null {
  const account = (body as { account?: unknown } | null)?.account;
  return typeof account === 'string' && ADDRESS.test(account) ? account : null;
}

/** The short line the payer's wallet shows beside the transaction: the sum and where it goes. */
export function payMessage(invoice: Pick<PrivateInvoice, 'mint' | 'amount' | 'forWhat'>): string {
  const coin = coinOf(invoice.mint);
  const sum = coin ? `${unitsText(invoice.amount, coin.decimals)} ${coin.symbol}` : '';
  const what = invoice.forWhat ? ` · ${invoice.forWhat}` : '';
  return `Pay ${sum}${what} · into a private balance on Ryntra`.slice(0, 200);
}

/** Why a request was not answered with a transaction — said to the wallet in its own `error` field. */
export type PayRefusal = 'closed' | 'invalid' | 'expired' | 'own' | 'unregistered' | 'held' | 'busy' | 'failed';

export const PAY_REFUSAL_TEXT: Readonly<Record<PayRefusal, string>> = Object.freeze({
  closed: 'Private payments are not open here.',
  invalid: 'This is not a Ryntra invoice.',
  expired: 'This invoice has ended.',
  own: 'This invoice is your own.',
  unregistered: "The seller's private balance is not on.",
  held: 'This payment is held by the rules before money.',
  busy: 'Too many requests right now. Try again in a minute.',
  failed: 'The payment could not be prepared. Try again.',
});
