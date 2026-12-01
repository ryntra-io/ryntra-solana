import { create } from 'zustand';

/**
 * «send 5 USDC privately» — the amount and the coin a sentence said, kept for the private «Send» form to take
 * once its coins are read: the private balance's coins are not the wallet's, so the money store's own fill (which writes
 * a coin only where the wallet holds it) cannot carry them. Taken once; nothing here signs or sends.
 */
export type SaidSend = Readonly<{ amount: string | null; symbol: string | null; at: number }>;

/** How long a said send waits for the form: a form opened much later never takes an old sentence. */
export const SAID_SEND_MS = 60_000;

/** Whether a said send is still the person's to take now. */
export function saidFresh(said: SaidSend | null, now: number = Date.now()): said is SaidSend {
  return said !== null && now - said.at < SAID_SEND_MS;
}

export const useSaidSend = create<{ said: SaidSend | null }>(() => ({ said: null }));

/** Keeps what the sentence said for the form; a newer sentence replaces it. */
export function saySend(said: SaidSend): void {
  useSaidSend.setState({ said });
}

/** The coin a said send names among the form's coins, by its ticker; null when it names none of them. */
export function saidCoin<T extends Readonly<{ mint: string; symbol: string }>>(said: Pick<SaidSend, 'symbol'>, coins: readonly T[]): T | null {
  if (!said.symbol) return null;
  const wanted = said.symbol.replace(/^\$+/u, '').toUpperCase();
  return coins.find((coin) => coin.symbol.replace(/^\$+/u, '').toUpperCase() === wanted) ?? null;
}
