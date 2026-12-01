import { useEffect } from 'react';
import type { KeeperStatus } from '@/lib/care/stock-keeper-terms';
import { useKeeper } from '@/terminal/earn/keeper/store';

/**
 * The stock pools' keepers of a wallet, through the position screen's own store
 * (`terminal/earn/keeper/store.ts`): one read a wallet, kept fresh there — nothing is asked twice. null — no wallet, not
 * read yet, or the keeper does not work on this deployment.
 *
 * `ask` — the keeper's own page asks for the read; the section's tabs only count what is already read (`ask` false), so
 * a turn of the tabs spends nothing of the door's budget that a «Stop» shares.
 */
export function useStockKeepers(owner: string | null, ask = true): KeeperStatus | null {
  const loaded = useKeeper((st) => st.loaded);
  useEffect(() => {
    if (owner && ask) void useKeeper.getState().load(owner);
  }, [owner, ask]);
  return owner && loaded.status === 'ready' && loaded.owner === owner ? loaded.value : null;
}
