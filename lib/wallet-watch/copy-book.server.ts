/**
 * A copy with money as the other budgets of her smart account see it at a stop. Every budget of hers — regular buys, a bot, the autopilot, a copy — may stand on the
 * same account of vault 0. A stop takes home only what no other budget there counts on, and so it asks each of them its
 * book: the agent's book knows its own budgets (`agentBooks`); a copy's record knows what she moved in for it and what its
 * buys spent (`../wallet-watch/copy-money.ts` `copyFundOf`, `copySpent`). So the stop of any budget beside a copy — and of
 * a copy beside a copy — takes home exactly what is free, where before a copy was a budget no book accounted for.
 *
 * Reads only the book; no chain, no key. A book that does not answer throws: the stop then takes the rules off and leaves
 * the money where it is, as for every budget.
 */

import type { GuardStore, GuardVersionedRecord } from "../guard/store.ts";
import { agentBooks, type BooksOf } from "../mandate/shared-vault.server.ts";
import { copyFundOf, copyMoneyKey, copySpent, parseCopyRow } from "./copy-money.ts";
import { WALLET_WATCH_COLLECTION } from "./store.ts";

/**
 * `BooksOf` from the copies' records: the copy whose buy's policy this is — hers, on this smart account, spending from this
 * account. Its sales' policies never spend the budget (`spends`), so they are never asked. A copy of before, which does not
 * know what was moved in for it, says so (`fund: null`) — the stop then counts it as not known, as before.
 */
export const copyBooks =
  (deps: Readonly<{ store: GuardStore; network: "devnet" | "mainnet" }>): BooksOf =>
  async ({ owner, settings, account, policy }) => {
    const row = parseCopyRow(await deps.store.versioned<GuardVersionedRecord & Record<string, unknown>>(WALLET_WATCH_COLLECTION).get(copyMoneyKey(deps.network, policy.toBase58())));
    if (!row || row.cluster !== deps.network || row.mandate.policy !== policy.toBase58() || row.owner !== owner.toBase58() || row.mandate.settings !== settings.toBase58() || row.mandate.budget !== account.toBase58()) return null;
    const fund = copyFundOf(row);
    const { spent, pending } = copySpent(row);
    return { fund, spent, pending, perTrade: BigInt(row.mandate.perTrade), whole: fund !== null };
  };

/** Every budget of hers a stop may find beside it: the agent's book first, then the copies' records. */
export const vaultBooks = (deps: Readonly<{ store: GuardStore; network: "devnet" | "mainnet" }>): BooksOf => {
  const agent = agentBooks(deps);
  const copy = copyBooks(deps);
  return async (input) => (await agent(input)) ?? copy(input);
};
