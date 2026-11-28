/**
 * The private pocket's reads of income (`/api/v1/privacy/income`): what her bots and launches brought her
 * wallet, her word on income going private, and the mark of what she already put away. Nothing here builds, signs or
 * moves money; the mark asks the wallet's proof — one signed message — only when the server has none.
 */

import { proveWallet } from '../../../city/lib/trade/proof.ts';
import { isIncomeItem, readHiddenUntil, type HiddenUntil, type IncomeItem } from './model.ts';

export type IncomeAnswer = Readonly<{ owner: string | null; incomePrivate: boolean | null; hiddenUntil: HiddenUntil; items: readonly IncomeItem[] }>;

const INCOME = '/api/v1/privacy/income';

/** The answer as the server may give it: what does not read as an arrival is left out. */
export function readIncomeAnswer(body: unknown): IncomeAnswer | null {
  const b = body as { owner?: unknown; incomePrivate?: unknown; hiddenUntil?: unknown; items?: unknown } | null;
  if (typeof b !== 'object' || b === null || !Array.isArray(b.items)) return null;
  return {
    owner: typeof b.owner === 'string' ? b.owner : null,
    incomePrivate: typeof b.incomePrivate === 'boolean' ? b.incomePrivate : null,
    hiddenUntil: readHiddenUntil(b.hiddenUntil),
    items: b.items.filter(isIncomeItem),
  };
}

/**
 * The proven wallet's income: the answer; `proof` — this wallet has not proved itself to Ryntra yet (one signed message
 * from her tap shows it); or null — not read. An answer for another wallet than `owner` is no answer.
 */
export async function readIncome(owner: string): Promise<IncomeAnswer | 'proof' | null> {
  try {
    const response = await fetch(INCOME, { cache: 'no-store', credentials: 'same-origin' });
    if (response.status === 401) return 'proof';
    if (!response.ok) return null;
    const answer = readIncomeAnswer(await response.json());
    if (!answer) return null;
    return answer.owner === owner ? answer : 'proof';
  } catch {
    return null;
  }
}

/** The wallet's one signed message, from her tap — never a transaction. */
export async function proveIncome(connection: Readonly<{ wallet: string; address: string }>): Promise<boolean> {
  return (await proveWallet(connection).catch(() => null))?.ok === true;
}

/** A «Hide» of one coin's income landed: its mark moves up to `until`. Null — the mark was not kept (it is asked again). */
export async function markIncome(connection: Readonly<{ wallet: string; address: string }>, mint: string, until: number): Promise<HiddenUntil | null> {
  const send = () => fetch(INCOME, { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint, until }) });
  try {
    let response = await send();
    if (response.status === 401) {
      const proof = await proveWallet(connection);
      if (!proof.ok) return null;
      response = await send();
    }
    if (!response.ok) return null;
    return readHiddenUntil(((await response.json()) as { hiddenUntil?: unknown } | null)?.hiddenUntil);
  } catch {
    return null;
  }
}
