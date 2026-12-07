/**
 * A wallet's stock orders that are signed and not over, as a screen draws them: an order placed now and filled later
 * holds the person's money while it waits — it leaves her wallet's balance, and nothing else on a screen would say
 * where it is. One line an order says it: what was put in, for which stock, and that it fills or the money comes back.
 *
 * Read from the market makers' lane's door (`GET /api/stocks/equities?wallet=`), which reads each order again from the
 * chain and the venue before it lists it — an order that ended is not there. Public data of a public address. Pure.
 */

export const OPEN_ORDERS_READ = '/api/stocks/equities';
/** How often an open screen reads a wallet's orders again while one stands, ms — and while none does. */
export const OPEN_ORDERS_AGAIN_MS = 5_000;
export const OPEN_ORDERS_IDLE_MS = 60_000;

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RAW = /^[1-9]\d{0,38}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

/** `landing` — its transaction is on its way; `placed` — on the chain, waiting for its fill or its money back. */
export type OpenOrder = Readonly<{ key: string; stage: 'landing' | 'placed'; ticker: string | null; buy: boolean; paidUsdcRaw: string | null; signature: string }>;

/** The door's answer as the rows a screen draws; anything that does not read as an order is left out. */
export function openOrdersOf(body: unknown): readonly OpenOrder[] {
  const orders = body && typeof body === 'object' ? (body as { orders?: unknown }).orders : null;
  if (!Array.isArray(orders)) return [];
  const rows: OpenOrder[] = [];
  for (const entry of orders) {
    const order = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    if (!order || typeof order.key !== 'string' || !/^[0-9a-f]{64}$/.test(order.key)) continue;
    if ((order.stage !== 'landing' && order.stage !== 'placed') || typeof order.signature !== 'string' || !SIGNATURE.test(order.signature)) continue;
    if (typeof order.inputMint !== 'string' || !ADDRESS.test(order.inputMint) || typeof order.outputMint !== 'string' || !ADDRESS.test(order.outputMint)) continue;
    const buy = order.inputMint === USDC_MINT;
    rows.push({
      key: order.key,
      stage: order.stage,
      ticker: typeof order.ticker === 'string' && /^[A-Z0-9.\-]{1,16}$/.test(order.ticker) ? order.ticker : null,
      buy,
      paidUsdcRaw: buy && typeof order.paidRaw === 'string' && RAW.test(order.paidRaw) ? order.paidRaw : null,
      signature: order.signature,
    });
  }
  return rows;
}

/** USDC's raw units as dollars and cents for the eye: «1,000», «12.5». */
export function usdcText(raw: string, lang: string): string {
  const value = BigInt(raw);
  const cents = (value + 5_000n) / 10_000n;
  return new Intl.NumberFormat(lang, { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(cents) / 100);
}

type Words = Readonly<{
  landing: (stock: string) => string;
  placedFor: (amount: string, stock: string) => string;
  placed: (stock: string) => string;
  stock: string;
}>;

/** One order's line: on its way, or placed with what it holds — and what becomes of it. */
export function openOrderLine(w: Words, order: OpenOrder, lang: string): string {
  const stock = order.ticker ?? w.stock;
  if (order.stage === 'landing') return w.landing(stock);
  return order.paidUsdcRaw ? w.placedFor(usdcText(order.paidUsdcRaw, lang), stock) : w.placed(stock);
}
