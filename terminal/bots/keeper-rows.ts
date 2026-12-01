import type { KeeperStatus } from '../../lib/care/stock-keeper-terms.ts';
import { workerPath, type MineRow } from '../agents/rows.ts';
import { doorLine, type DoorLine } from '../earn/keeper/model.ts';

/**
 * «Pool keeper» in «Bots»: the pools the keeper looks after for the connected wallet, one row a pool — from
 * what the terminal already reads. The care's rows are «My agents»' own (`terminal/agents/rows.ts` `keeperRows`, through
 * `useAgentsData`), each with the «Stop» it already carries; a stock pool's keeper is the position screen's own read
 * (`terminal/earn/keeper/store.ts`), stopped where its bounds stand — on its pool's page. Nothing new is asked of the
 * engine, and a row says only what was read. Pure.
 */

/** Where a keeper is turned on: the pools of the Earn shelf — a position there carries the keeper and its one signature. */
export const KEEPER_START = workerPath('keeper');

/** What the keeper does at a pool now, as one of the screen's own words. */
export type KeptLine = 'earning' | 'moving' | 'left' | Exclude<DoorLine, 'off' | 'stopped'>;

export type KeptRow = Readonly<{
  key: string;
  /** A pool's care, or a stock pool's keeper by the exchange's hours. */
  kind: 'pool' | 'stock';
  /** The pool's own page: its chart, the position and what the keeper may do there. */
  href: string;
  line: KeptLine;
  /** At work; false — stopped with rules or money still to take back. */
  working: boolean;
  /** The day's fees collected and put back, in lamports; null — none yet, or not counted for this keeper. */
  dayRaw: string | null;
  /** The row «Stop» takes back from here (`stopAgent`); null — this keeper is stopped on its pool's page. */
  stop: MineRow | null;
}>;

/** The pools under the care, from «My agents»' rows: only the keeper's, each with its own «Stop» (or «Withdraw»). */
export function careKept(rows: readonly MineRow[]): KeptRow[] {
  return rows
    .filter((row) => row.role === 'keeper')
    .map((row) => ({
      key: row.key,
      kind: 'pool' as const,
      href: workerPath('keeper', row.poolAddress ?? null),
      line: row.left ? ('left' as const) : row.pool === 'moving' ? ('moving' as const) : ('earning' as const),
      working: row.left !== true && row.state === 'working',
      dayRaw: row.left ? null : row.dayRaw,
      stop: row.stop ? row : null,
    }));
}

/** The stock pools' keepers at work, as the position screen reads them; one that stopped is not a row. */
export function stockKept(status: Pick<KeeperStatus, 'keepers'> | null): KeptRow[] {
  return (status?.keepers ?? [])
    .filter((view) => view.status === 'working')
    .map((view) => {
      const line = doorLine(view);
      return {
        key: `stock:${view.key}`,
        kind: 'stock' as const,
        href: workerPath('keeper', view.pool),
        line: line === 'off' || line === 'stopped' ? ('reading' as const) : line,
        working: true,
        dayRaw: null,
        stop: null,
      };
    });
}

/** Every pool the keeper looks after: the cares first, then the stock pools'. */
export function keptRows(rows: readonly MineRow[], status: Pick<KeeperStatus, 'keepers'> | null): KeptRow[] {
  return [...careKept(rows), ...stockKept(status)];
}

/** How many of them work now — the number beside the tab and over the list. */
export const keptWorking = (rows: readonly KeptRow[]): number => rows.filter((row) => row.working).length;

/**
 * What the list says in place of rows: `connect` — no wallet; `reading` — the first read is on its way (a row's place is
 * kept, never a false «none»); `unread` — the read did not answer; `none` — nothing is looked after yet; null — rows.
 */
export type KeptEmpty = 'connect' | 'reading' | 'unread' | 'none';

export function keptEmpty(input: Readonly<{ owner: string | null; rows: number; careOpen: boolean; careRead: boolean; careFailed: boolean }>): KeptEmpty | null {
  if (!input.owner) return 'connect';
  if (input.rows > 0) return null;
  if (input.careOpen && input.careFailed) return 'unread';
  if (input.careOpen && !input.careRead) return 'reading';
  return 'none';
}
