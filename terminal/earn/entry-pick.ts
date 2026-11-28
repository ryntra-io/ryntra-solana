import type { DlmmEntry, DlmmEntryRow, EntryStatus, ProEntryRow } from '../../lib/earn/entries.ts';
import type { PositionEntry } from '../../lib/liquidity/catalog/track.ts';
import type { ProLedger } from '../../lib/portfolio/pool-result.ts';

/**
 * Which entry a position's result is counted from: the one this device keeps, where it keeps one — it moves
 * with every action the person takes here, at once; else the engine's, read from the chain, for a position opened or
 * moved elsewhere. Pure: the screens and the tests read it alike.
 */

/** The engine's entries of a wallet's positions (`./entries.ts`): by a Pro position's NFT, by a DLMM position's account. */
export type EngineEntries = Readonly<{
  pro: ReadonlyMap<string, ProEntryRow>;
  dlmm: ReadonlyMap<string, DlmmEntryRow>;
}>;

export const NO_ENGINE_ENTRIES: EngineEntries = { pro: new Map(), dlmm: new Map() };

/** A Pro position's entry: this device's where it keeps one, else the engine's; and the engine's word on it, when it is the engine's. */
export function proEntryFor(nftMint: string, engine: EngineEntries, device: ReadonlyMap<string, ProLedger>): Readonly<{ ledger: ProLedger | null; status: EntryStatus | null }> {
  const own = device.get(nftMint);
  if (own) return { ledger: own, status: null };
  const row = engine.pro.get(nftMint);
  if (row && row.status !== 'unknown' && row.ledger) return { ledger: row.ledger, status: row.status };
  return { ledger: null, status: null };
}

/** A DLMM entry from the engine in the device's own shape (`lib/liquidity/catalog/track.ts`): read by Ryntra, not typed. */
const asPositionEntry = (entry: DlmmEntry): PositionEntry => ({ x: entry.x, y: entry.y, usd: entry.usd, claimedUsd: entry.claimedUsd, at: entry.at, source: 'ryntra' });

/* ── what this device hands the engine ───────────────────────────────────────────────────────────────────────────── */

/** A Pro entry's figures as one text — the fields the engine keeps of a device's entry: two the same are the same entry. */
const proFigures = (ledger: ProLedger): string => JSON.stringify([ledger.pool, ledger.openedAt, ledger.in.xRaw, ledger.in.yRaw, ledger.in.lamports, ledger.addedLamports, ledger.collectedLamports, ledger.costsLamports, ledger.rentLamports]);
const dlmmFigures = (entry: DlmmEntry): string => JSON.stringify([entry.x, entry.y, entry.usd, entry.claimedUsd, entry.at]);

export type DeviceHand = Readonly<{
  pro: readonly ProLedger[];
  dlmm: readonly Readonly<{ position: string; entry: DlmmEntry }>[];
  /** What is handed, by wallet, position and figures: the same entry is not handed twice. */
  keys: readonly string[];
}>;

/**
 * Which of this device's entries go to the engine: where the engine knows nothing of the position, and where
 * what the engine keeps of this device's word (`source: 'device'`) is no longer what the device keeps — a take, an add or
 * a cost since. Never where the engine answers from the chain; an entry already handed (`handed`) is handed again only
 * once its figures change.
 */
export function entriesToHand(owner: string, engine: EngineEntries, proLedgers: ReadonlyMap<string, ProLedger>, poolEntries: ReadonlyMap<string, PositionEntry>, handed: ReadonlySet<string>): DeviceHand {
  const keys: string[] = [];
  const pro: ProLedger[] = [];
  for (const row of engine.pro.values()) {
    const ledger = proLedgers.get(row.nftMint);
    if (!ledger || ledger.lost) continue;
    const figures = proFigures(ledger);
    const stale = row.status === 'unknown' || (row.source === 'device' && (!row.ledger || proFigures(row.ledger) !== figures));
    const key = `${owner}:${row.nftMint}:${figures}`;
    if (!stale || handed.has(key)) continue;
    keys.push(key);
    pro.push(ledger);
  }
  const dlmm: { position: string; entry: DlmmEntry }[] = [];
  for (const row of engine.dlmm.values()) {
    const own = poolEntries.get(row.position);
    if (!own || own.pending) continue;
    const entry: DlmmEntry = { x: own.x, y: own.y, usd: own.usd, claimedUsd: own.claimedUsd, at: own.at };
    const figures = dlmmFigures(entry);
    const stale = row.status === 'unknown' || (row.source === 'device' && (!row.entry || dlmmFigures(row.entry) !== figures));
    const key = `${owner}:${row.position}:${figures}`;
    if (!stale || handed.has(key)) continue;
    keys.push(key);
    dlmm.push({ position: row.position, entry });
  }
  return { pro, dlmm, keys };
}

/**
 * Hands entries through `send` (true — the engine took them): their keys stand as handed while it is in flight — the
 * same entry is not sent twice at once — and stay so only where it went through. Not taken (no proof, a 429 or 503, no
 * network), they are let go: the next turn hands them again.
 */
export async function handOnce(keys: readonly string[], handed: Set<string>, send: () => Promise<boolean>): Promise<boolean> {
  for (const key of keys) handed.add(key);
  const taken = await send().catch(() => false);
  if (!taken) for (const key of keys) handed.delete(key);
  return taken;
}

/** A DLMM position's entry: this device's where it keeps one, else the engine's; and the engine's word on it, when it is the engine's. */
export function poolEntryFor(position: string, engine: EngineEntries, device: ReadonlyMap<string, PositionEntry>): Readonly<{ entry: PositionEntry | null; status: EntryStatus | null }> {
  const own = device.get(position);
  if (own) return { entry: own, status: null };
  const row = engine.dlmm.get(position);
  if (row && row.status !== 'unknown' && row.entry) return { entry: asPositionEntry(row.entry), status: row.status };
  return { entry: null, status: null };
}
