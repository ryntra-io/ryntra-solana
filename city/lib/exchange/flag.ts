/**
 * The Exchange on Phoenix, by the deployment's switch (`NEXT_PUBLIC_RYNTRA_CITY_EXCHANGE`):
 *
 * - `open` — the whole Exchange: the window, «Trade futures» on a tower card, the address `?open=exchange`.
 * - `exit`: nothing of the Exchange is shown, except to a wallet
 *   that still holds something on Phoenix — a position, an order or collateral. Its window then only takes risk away and
 *   brings the money home: cut, close, cancel, withdraw. Nothing opens or adds, no collateral goes in.
 * - anything else — closed: no window, no button, and nothing of Phoenix is read or built from the city.
 *
 * The operator opens it after §18.3 of the specification: paper or devnet, then the operator's canary with a small amount, then
 * the receipts checked. The switch is the city's own. Who may place an order or move collateral stays the engine's gate on
 * the server (`RYNTRA_PHOENIX_ORDERS`, `RYNTRA_PHOENIX_COLLATERAL`): an open city with a closed engine shows the engine's
 * answer.
 */
export type ExchangeMode = 'open' | 'exit' | 'closed';

export function exchangeMode(value: string | undefined): ExchangeMode {
  const mode = value?.trim();
  return mode === 'open' || mode === 'exit' ? mode : 'closed';
}

export function exchangeOpen(value: string | undefined): boolean {
  return exchangeMode(value) === 'open';
}

export const EXCHANGE_MODE = exchangeMode(process.env.NEXT_PUBLIC_RYNTRA_CITY_EXCHANGE);
export const EXCHANGE_OPEN = EXCHANGE_MODE === 'open';
/** Closing out only: the window stands for a wallet with something on Phoenix, and opens nothing new. */
export const EXCHANGE_EXIT = EXCHANGE_MODE === 'exit';
/** The window can stand at all: to trade, or to close out. */
export const EXCHANGE_SHOWN = EXCHANGE_MODE !== 'closed';

/**
 * Whether the Exchange's logic closes out only, now: the city's `exit` by default. The terminal's own Futures screen
 * (its switch `NEXT_PUBLIC_RYNTRA_FUTURES`) trades in full on the same logic — it turns this off while it stands and
 * gives the city's mode back when it goes, so the city's window keeps closing out only.
 */
/**
 * Margin from the wallet in the order's own signature: the terminal's «Ф'ючерси» turns it on while it
 * stands; every other window of the Exchange counts the account's own collateral only, as before.
 */
let walletMargin = false;
export const walletMarginNow = (): boolean => walletMargin;
export function setWalletMargin(on: boolean): void {
  walletMargin = on;
}

/**
 * Trades in one tap through the trader's delegate: the terminal's «Ф'ючерси» sets this while the device's key
 * is the account's delegate on the chain. An order then goes with `signer` and is signed by the key, not the wallet —
 * never one that brings margin from the wallet. `refused` hears the engine's word when the chain no longer names the key
 * (another app, a «Stop» elsewhere, no SOL left): the order is then built again for the wallet.
 *
 * `opens` — whether the key also signs an order that adds risk. A key named on an account without the swap lock signs
 * the way out only — a close, a cut, a cancel, TP/SL — and the wallet signs an open until the lock is set.
 */
export type OrderDelegate = Readonly<{
  owner: string;
  signer: string;
  opens: boolean;
  sign: (unsignedWireBase64: string) => Promise<Readonly<{ ok: true; signed: string }> | Readonly<{ ok: false; timedOut?: boolean }>>;
  refused: (code: string) => void;
}>;
let orderDelegate: OrderDelegate | null = null;
export const orderDelegateFor = (owner: string): OrderDelegate | null => (orderDelegate && orderDelegate.owner === owner ? orderDelegate : null);
/**
 * The delegate that signs an order of this kind for this wallet now: any exit while the key is named; an open only
 * while the key opens too — and never one that brings margin from the wallet, which is the wallet's to sign.
 */
export function delegateFor(owner: string, order: Readonly<{ kind: string; deposit?: string; reduceOnly?: boolean }>): OrderDelegate | null {
  const delegate = orderDelegateFor(owner);
  if (!delegate) return null;
  if (order.kind === 'open' || (order.kind === 'scale' && !order.reduceOnly)) return delegate.opens && !order.deposit ? delegate : null;
  return delegate;
}
export function setOrderDelegate(next: OrderDelegate | null): void {
  orderDelegate = next;
}

let closingOnly = EXCHANGE_EXIT;
export const closingOnlyNow = (): boolean => closingOnly;
export function setClosingOnly(on: boolean): void {
  closingOnly = on;
}
