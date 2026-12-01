/**
 * The bots' own records, read for the drive and the day's report: the copies with money and their stops
 * (`walletWatch`), the grids (`gridAuto`), the care of a pool, of a DLMM Pro position and the keeper of a stock pool
 * (`agentCare`, rows `c:`, `p:`, `k:`), the money autopilots (`moneyPilots`). Seven reads by prefix for a whole network,
 * whatever the number of bots; nothing is written, nothing is asked of the chain.
 *
 * **Each bot's read fails alone**: a store that does not answer for one bot leaves that bot's part `null` — not read —
 * and never stops the others, nor the mandate's own notes. A row that does not read as its bot's is passed over.
 *
 * The collections' names are the bots' own (`GRID_AUTO_BOOK`, `CARE_BOOK` — kept beside each bot's engine, whose
 * modules build transactions and are not loaded here; the tests hold these names to theirs).
 */

import type { BotsDay } from "../../../city/lib/autopilot/report.ts";
import type { GuardStore, GuardVersionedRecord } from "../../guard/store.ts";
import { PILOT_BOOK } from "../../pilot/book.server.ts";
import { parseCopyRow, type CopyMoneyRow } from "../../wallet-watch/copy-money.ts";
import { copyStopPrefix, parseCopyStop, type CopyStopRecord } from "../../wallet-watch/copy-stop.ts";
import { WALLET_WATCH_COLLECTION } from "../../wallet-watch/store.ts";
import { copyDay, copyEvents } from "./copy.ts";
import type { BotEvent } from "./event.ts";
import { gridDay, gridEvents, type GridSeen } from "./grid.ts";
import { careEvents, keeperDay, proCareEvents, stockKeeperEvents, type CareSeen, type ProCareSeen, type StockKeeperSeen } from "./keeper.ts";
import { pilotEvents, type PilotSeen } from "./pilot.ts";

export const BOT_GRID_BOOK = "gridAuto" as const;
export const BOT_CARE_BOOK = "agentCare" as const;

type Cluster = "devnet" | "mainnet";

/** Every bot's records on a network; a part that is `null` was not read this time. */
export type BotRows = Readonly<{
  copies: readonly CopyMoneyRow[] | null;
  /** The copies' own stops, by the buy's policy. */
  stops: ReadonlyMap<string, CopyStopRecord> | null;
  grids: readonly GridSeen[] | null;
  cares: readonly CareSeen[] | null;
  pros: readonly ProCareSeen[] | null;
  keepers: readonly StockKeeperSeen[] | null;
  pilots: readonly PilotSeen[] | null;
}>;

export const NO_BOT_ROWS: BotRows = Object.freeze({ copies: null, stops: null, grids: null, cares: null, pros: null, keepers: null, pilots: null });

type Loose = Readonly<Record<string, unknown>> | null | undefined;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const journal = (row: Loose): boolean => Array.isArray(row?.events);
const part = (value: unknown): Loose => (typeof value === "object" && value !== null ? (value as Loose) : null);

const starts = (value: unknown, prefix: string): boolean => typeof value === "string" && value.startsWith(prefix);

const isGrid = (row: Loose): boolean => row?.v === 1 && starts(row.key, "g:") && journal(row) && text(part(row.grid)?.owner) && text(part(part(row.grid)?.pool)?.mintX);
const isCare = (row: Loose): boolean => row?.v === 1 && starts(row.key, "c:") && journal(row) && text(part(row.care)?.owner) && text(part(part(row.care)?.pool)?.address);
const isPro = (row: Loose): boolean => row?.v === 1 && row.kind === "dlmm-pro" && text(row.key) && text(row.owner) && text(row.pool) && journal(row);
const isKeeper = (row: Loose): boolean => row?.v === 1 && row.kind === "stock-keeper" && text(row.key) && text(row.owner) && text(row.pool) && journal(row);
const isPilot = (row: Loose): boolean => row?.v === 1 && text(row.owner) && journal(row);

const unread = () => null;

/** The bots' records on a network: each part read by itself, `null` where its store did not answer. */
export async function readBotRows(store: GuardStore, cluster: Cluster): Promise<BotRows> {
  const watch = store.versioned<GuardVersionedRecord & Record<string, unknown>>(WALLET_WATCH_COLLECTION);
  const care = store.collection<Loose>(BOT_CARE_BOOK);
  const of = <T>(read: Promise<readonly Loose[]>, is: (row: Loose) => boolean): Promise<readonly T[] | null> => read.then((rows) => rows.filter(is) as unknown as readonly T[], unread);
  /* A read that throws before it is a promise is a part not read too. */
  const safe = <T>(read: () => Promise<T | null>): Promise<T | null> => Promise.resolve().then(read).catch(unread);
  const [copies, stops, grids, cares, pros, keepers, pilots] = await Promise.all([
    safe(async () => (await watch.valuesWithPrefix(`copy-money:${cluster}:`)).flatMap((row) => {
      const parsed = parseCopyRow(row);
      return parsed && parsed.cluster === cluster ? [parsed] : [];
    })),
    safe(async () => {
      const found = new Map<string, CopyStopRecord>();
      for (const row of await watch.valuesWithPrefix(copyStopPrefix(cluster))) {
        const parsed = parseCopyStop(row);
        if (parsed && parsed.cluster === cluster) found.set(parsed.policy, parsed);
      }
      return found;
    }),
    safe(() => of<GridSeen>(store.collection<Loose>(BOT_GRID_BOOK).valuesWithPrefix(`g:${cluster}:`), isGrid)),
    safe(() => of<CareSeen>(care.valuesWithPrefix(`c:${cluster}:`), isCare)),
    safe(() => of<ProCareSeen>(care.valuesWithPrefix(`p:${cluster}:`), isPro)),
    safe(() => of<StockKeeperSeen>(care.valuesWithPrefix(`k:${cluster}:`), isKeeper)),
    safe(() => of<PilotSeen>(store.collection<Loose>(PILOT_BOOK).valuesWithPrefix(`p:${cluster}:`), isPilot)),
  ]);
  return { copies, stops, grids, cares, pros, keepers, pilots };
}

/** How many of the bots' parts were not read. */
export const botsUnread = (rows: BotRows): number => Object.values(rows).filter((value) => value === null).length;

/** One record's moves; a record that does not read as its adapter expects tells nothing and stops nobody. */
const each = <T>(rows: readonly T[] | null, events: (row: T) => readonly BotEvent[]): readonly BotEvent[] =>
  (rows ?? []).flatMap((row) => {
    try {
      return events(row);
    } catch {
      return [];
    }
  });

/** Every bot's moves worth telling now, from the records read. */
export function botEventsOf(rows: BotRows, now: number): readonly BotEvent[] {
  return [
    /* A stop's record not read is not «no stop»: the copy's adapter is told so (`./copy.ts`). */
    ...each(rows.copies, (row) => copyEvents(row, rows.stops === null ? undefined : (rows.stops.get(row.mandate.policy) ?? null), now)),
    ...each(rows.grids, (row) => gridEvents(row, now)),
    ...each(rows.cares, (row) => careEvents(row, now)),
    ...each(rows.pros, (row) => proCareEvents(row, now)),
    ...each(rows.keepers, (row) => stockKeeperEvents(row, now)),
    ...each(rows.pilots, (row) => pilotEvents(row, now)),
  ];
}

/* ------------------------------------------------------------------ the day's report */

/** What a person's bots did in a span: a part of the day's report for each that did something; null — it did nothing, or was not read. */
export type BotDay = BotsDay;

export const NO_BOT_DAY: BotDay = Object.freeze({ copy: null, grid: null, keeper: null });

/** Whether her bots did anything the day's report would say. */
export const botDayWorth = (day: BotDay | null | undefined): day is BotDay => Boolean(day && (day.copy || day.grid || day.keeper));

/** Her bots' span from the records read: every copy, grid and keeper of hers summed, each bot one line. */
export function botDayOf(rows: BotRows, owner: string, since: number, until: number): BotDay {
  const copy = (rows.copies ?? []).filter((row) => row.owner === owner).map((row) => copyDay(row, since, until)).reduce((sum, day) => ({ buys: sum.buys + day.buys, sells: sum.sells + day.sells }), { buys: 0, sells: 0 });
  const levels = (rows.grids ?? []).filter((row) => row.grid.owner === owner).reduce((sum, row) => sum + gridDay(row, since, until), 0);
  const journals = [...(rows.cares ?? []).filter((row) => row.care.owner === owner), ...(rows.pros ?? []).filter((row) => row.owner === owner), ...(rows.keepers ?? []).filter((row) => row.owner === owner)];
  const keeper = journals.map((row) => keeperDay(row.events, since, until)).reduce((sum, day) => ({ moves: sum.moves + day.moves, outs: sum.outs + day.outs, fees: sum.fees + day.fees }), { moves: 0, outs: 0, fees: 0 });
  return {
    copy: copy.buys + copy.sells > 0 ? copy : null,
    grid: levels > 0 ? { levels } : null,
    keeper: keeper.moves + keeper.outs + keeper.fees > 0 ? keeper : null,
  };
}
