/**
 * The income that landed in a wallet, read from the books the engine already keeps: the agent's book
 * (`agentMandates`: a regular buy's coins, the exit's, a budget grid's and a signal's sales), the copies with money
 * (`walletWatch`) and the creator's claim receipts (`launchClaims`). Read only: it builds nothing, signs nothing, and
 * changes no row of the engine's.
 *
 * What counts: a trade the chain confirmed, with what it read as landed in her wallet. A regular buy of a budget whose
 * agent keeps the coin in her vault (`heldOfRecord`) brought nothing to the wallet — only its sales do. Sales land in her
 * own account of the budget's token: for a SOL budget, wrapped SOL (`proceedsAccountOf`).
 */

import type { GuardStore } from '../../guard/store.ts';
import { heldOfRecord, readBook, type BookEntry } from '../../mandate/book.server.ts';
import { listCopyRows } from '../../wallet-watch/copy-money.server.ts';
import type { CopyMoneyRow } from '../../wallet-watch/copy-money.ts';
import { INCOME_ITEMS_MAX, WRAPPED_SOL, isIncomeItem, type IncomeItem, type IncomeSource } from './model.ts';
import type { PrivateNetwork } from '../network.ts';

const RAW = /^\d{1,20}$/;
const positive = (raw: string | null | undefined): raw is string => typeof raw === 'string' && RAW.test(raw) && BigInt(raw) > 0n;

/** The income of the agent's book: her regular buys' coins and her sales' proceeds. */
export function bookIncome(entries: readonly BookEntry[]): IncomeItem[] {
  const out: IncomeItem[] = [];
  for (const entry of entries) {
    const policy = entry.record.policy;
    // The agent that keeps what it buys in her vault brings her wallet only what it sells.
    const toWallet = heldOfRecord(entry.record) === null;
    if (toWallet) {
      for (const trade of entry.trades) {
        if (trade.status !== 'ok' || !trade.signature || !positive(trade.receivedRaw) || trade.unsettledRaw !== undefined) continue;
        out.push({ id: `buy:${policy}:${trade.signature}`, source: 'dca', mint: entry.receiveMint, raw: trade.receivedRaw, at: trade.at });
      }
    }
    for (const sale of entry.sales ?? []) {
      if (sale.status !== 'ok' || !sale.signature || !positive(sale.gotRaw) || sale.unsettled) continue;
      const source: IncomeSource = sale.why === 'grid' ? 'grid' : sale.why === 'signal' ? 'signal' : 'exit';
      out.push({ id: `sale:${policy}:${sale.signature}`, source, mint: WRAPPED_SOL, raw: sale.gotRaw, at: sale.at });
    }
  }
  return out;
}

/** The income of her copies with money: what the copy's sales got, in the budget's token. */
export function copyIncome(rows: readonly CopyMoneyRow[], owner: string): IncomeItem[] {
  const out: IncomeItem[] = [];
  for (const row of rows) {
    if (row.owner !== owner) continue;
    for (const order of row.orders) {
      if (order.side !== 'sell' || order.status !== 'ok' || !order.signature || !positive(order.receivedRaw)) continue;
      out.push({ id: `copy:${row.mandate.policy}:${order.signature}`, source: 'copy', mint: row.mandate.budgetMint, raw: order.receivedRaw, at: order.at });
    }
  }
  return out;
}

/** A creator's claim receipt as kept (`lib/launch/creator.server.ts` `claimReceipt`): only the fields read here. */
type ClaimRow = Readonly<{ signature?: unknown; at?: unknown; receivedRaw?: unknown; pair?: { mint?: unknown } | null }>;

/** The creator fees she took through Ryntra: what her wallet's account of the pair's currency received. */
export function claimIncome(rows: readonly ClaimRow[]): IncomeItem[] {
  const out: IncomeItem[] = [];
  for (const row of rows) {
    const signature = typeof row.signature === 'string' ? row.signature : null;
    const at = typeof row.at === 'string' ? Date.parse(row.at) : NaN;
    const mint = typeof row.pair?.mint === 'string' ? row.pair.mint : null;
    const raw = typeof row.receivedRaw === 'string' ? row.receivedRaw : null;
    if (!signature || !mint || !Number.isFinite(at) || !positive(raw)) continue;
    out.push({ id: `claim:${signature}`, source: 'creator', mint, raw, at });
  }
  return out;
}

/** The newest arrivals first, each once, at most `INCOME_ITEMS_MAX`. */
export function newestIncome(items: readonly IncomeItem[]): IncomeItem[] {
  const seen = new Set<string>();
  return items
    .filter((item) => isIncomeItem(item) && !seen.has(item.id) && Boolean(seen.add(item.id)))
    .sort((a, b) => b.at - a.at)
    .slice(0, INCOME_ITEMS_MAX);
}

/**
 * Every arrival of a wallet on the private balance's network. A book that does not answer counts as none — the screen
 * offers less, never more; the store's own failure for all three throws.
 */
export async function incomeOf(store: GuardStore, owner: string, network: PrivateNetwork): Promise<IncomeItem[]> {
  const [book, copies, claims] = await Promise.allSettled([
    readBook(store, network),
    listCopyRows(store, network),
    store.collection<ClaimRow>('launchClaims').valuesWithPrefix(`solana:${network}:${owner}:`),
  ]);
  if (book.status === 'rejected' && copies.status === 'rejected' && claims.status === 'rejected') throw book.reason;
  return newestIncome([
    ...(book.status === 'fulfilled' ? bookIncome(book.value.filter((entry) => entry.record.owner === owner)) : []),
    ...(copies.status === 'fulfilled' ? copyIncome(copies.value, owner) : []),
    ...(claims.status === 'fulfilled' ? claimIncome(claims.value) : []),
  ]);
}
