/**
 * A trade's note and labels — the person's own, kept on this device only (in the browser's storage, one entry per
 * wallet), never sent anywhere. A storage that is closed or full keeps nothing and breaks nothing.
 */

/** A label's code — what is kept; its word is the screen's, in the language of the moment. */
export const LABEL_CODES = ['plan', 'rules', 'fomo', 'early', 'late', 'size'] as const;
export type LabelCode = (typeof LABEL_CODES)[number];
const isLabel = (value: unknown): value is LabelCode => typeof value === 'string' && (LABEL_CODES as readonly string[]).includes(value);

export type TripNote = Readonly<{ note: string; labels: readonly LabelCode[] }>;
export type TripNotes = Readonly<Record<string, TripNote>>;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const NOTE_MAX = 2000;
export const EMPTY_NOTE: TripNote = { note: '', labels: [] };

export const notesKey = (wallet: string): string => `ryntra.futures.journal.v1:${wallet}`;

const clean = (value: unknown): TripNote | null => {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as { note?: unknown; labels?: unknown };
  const note = typeof raw.note === 'string' ? raw.note.slice(0, NOTE_MAX) : '';
  const labels = Array.isArray(raw.labels) ? [...new Set(raw.labels.filter(isLabel))] : [];
  return note.trim() || labels.length ? { note, labels } : null;
};

/** Every note of one wallet; nothing when the storage is closed or holds something else. */
export function readNotes(storage: Storage | null, wallet: string): TripNotes {
  if (!storage) return {};
  try {
    const raw = JSON.parse(storage.getItem(notesKey(wallet)) ?? '{}') as unknown;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
    const out: Record<string, TripNote> = {};
    for (const [id, value] of Object.entries(raw)) {
      const note = clean(value);
      if (note) out[id] = note;
    }
    return out;
  } catch {
    return {};
  }
}

/** One trade's note written (an empty one removed); the notes as they now stand. */
export function writeNote(storage: Storage | null, wallet: string, tripId: string, next: TripNote): TripNotes {
  const all: Record<string, TripNote> = { ...readNotes(storage, wallet) };
  const note = clean(next);
  if (note) all[tripId] = note;
  else delete all[tripId];
  if (!storage) return all;
  try {
    if (Object.keys(all).length) storage.setItem(notesKey(wallet), JSON.stringify(all));
    else storage.removeItem(notesKey(wallet));
  } catch {
    /* A full or closed storage keeps nothing; the screen keeps what was typed until it closes. */
  }
  return all;
}

/** The browser's storage, or nothing where it is closed. */
export function deviceStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ «with a floor» */

/**
 * A trade opened «with a floor»: the perp and its bet went under one approval and both landed. Kept on this device beside
 * the notes, never sent; the journal finds the trade by its market, its side and the moment it opened.
 */
export type FloorMark = Readonly<{
  /** When the bet landed, on the device's clock. */
  at: number;
  symbol: string;
  side: 'long' | 'short';
  /** The floor's line, dollars. */
  line: number;
  /** The bet's event and market — the way to its page. */
  event: string;
  market: string;
}>;

export const floorsKey = (wallet: string): string => `ryntra.futures.floors.v1:${wallet}`;
/** The marks kept: the newest, for this long. */
export const FLOORS_MOST = 200;
export const FLOORS_KEEP_MS = 120 * 86_400_000;
/** The perp's first fill stands a little before the bet lands (the bet goes once the perp is on the chain). */
const FLOOR_BEFORE_MS = 10 * 60_000;
const FLOOR_AFTER_MS = 60_000;
const SYMBOL = /^[A-Za-z0-9]{1,20}$/;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const cleanFloor = (value: unknown): FloorMark | null => {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.at !== 'number' || !Number.isFinite(raw.at)) return null;
  if (typeof raw.symbol !== 'string' || !SYMBOL.test(raw.symbol) || (raw.side !== 'long' && raw.side !== 'short')) return null;
  if (typeof raw.line !== 'number' || !Number.isFinite(raw.line) || !(raw.line > 0)) return null;
  if (typeof raw.event !== 'string' || !ADDRESS.test(raw.event) || typeof raw.market !== 'string' || !ADDRESS.test(raw.market)) return null;
  return { at: raw.at, symbol: raw.symbol.toUpperCase(), side: raw.side, line: raw.line, event: raw.event, market: raw.market };
};

/** The floor marks of one wallet; nothing when the storage is closed or holds something else. */
export function readFloors(storage: Storage | null, wallet: string): FloorMark[] {
  if (!storage) return [];
  try {
    const raw = JSON.parse(storage.getItem(floorsKey(wallet)) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.map(cleanFloor).filter((one): one is FloorMark => one !== null) : [];
  } catch {
    return [];
  }
}

/** One more floor mark kept: the newest `FLOORS_MOST`, none older than `FLOORS_KEEP_MS`. */
export function keepFloor(storage: Storage | null, wallet: string, mark: FloorMark, now: number): FloorMark[] {
  const clean = cleanFloor(mark);
  const all = [...readFloors(storage, wallet), ...(clean ? [clean] : [])]
    .filter((one) => now - one.at <= FLOORS_KEEP_MS)
    .sort((a, b) => a.at - b.at)
    .slice(-FLOORS_MOST);
  try {
    storage?.setItem(floorsKey(wallet), JSON.stringify(all));
  } catch {
    /* Full or closed: this trade carries no mark. */
  }
  return all;
}

/** A trade's floor: the nearest mark of its market and side around its first fill; null — none. */
export function floorOf(trip: Readonly<{ symbol: string; side: 'long' | 'short'; openedAt: number }>, marks: readonly FloorMark[]): FloorMark | null {
  const market = trip.symbol.toUpperCase();
  let found: FloorMark | null = null;
  for (const mark of marks) {
    if (mark.symbol !== market || mark.side !== trip.side) continue;
    if (mark.at < trip.openedAt - FLOOR_AFTER_MS || mark.at > trip.openedAt + FLOOR_BEFORE_MS) continue;
    if (!found || Math.abs(mark.at - trip.openedAt) < Math.abs(found.at - trip.openedAt)) found = mark;
  }
  return found;
}
