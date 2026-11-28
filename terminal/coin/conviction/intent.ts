import { create } from 'zustand';
import { LOCK_CHOICES, LOCK_DEFAULT, X_CHOICES, X_DEFAULT, type LockMonths, type Multiple } from './conviction-view.ts';

/**
 * The creator's word on the Launch form, «Hold my coins above ×N», kept until the coin reaches its pool:
 * the switch and its terms while the form is open, then — once the coin is out — the terms under its mint in this
 * browser, so «My coins» says the moment it is in its pool and one tap opens the ladder's one signature. Nothing here is
 * sent: the engine builds the ladder only when the person presses (or their agent).
 */

export type Intent = Readonly<{ x: Multiple; months: LockMonths; at: number }>;
/** `agent` — the person's agent puts the ladder in when the coin reaches its pool (one approval now); off — she signs it herself then. */
export type FormHold = Readonly<{ on: boolean; x: Multiple; months: LockMonths; agent: boolean }>;

export const INTENT_KEY = 'ryntra.terminal.conviction.v1';
/** A word older than this is let go: a curve that never reached its pool in a year is not waited on. */
export const INTENT_DAYS = 365;

/** The kept words, read back: only well-formed terms, only young enough. */
export function intentsOf(text: string | null, now: number): Record<string, Intent> {
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const kept: Record<string, Intent> = {};
  for (const [mint, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || typeof value !== 'object' || value === null) continue;
    const { x, months, at } = value as { x?: unknown; months?: unknown; at?: unknown };
    if (!(X_CHOICES as readonly unknown[]).includes(x) || !(LOCK_CHOICES as readonly unknown[]).includes(months) || typeof at !== 'number') continue;
    if (now - at > INTENT_DAYS * 86_400_000) continue;
    kept[mint] = { x: x as Multiple, months: months as LockMonths, at };
  }
  return kept;
}

const load = (): Record<string, Intent> => {
  try {
    return intentsOf(window.localStorage.getItem(INTENT_KEY), Date.now());
  } catch {
    return {};
  }
};
const keep = (all: Record<string, Intent>) => {
  try {
    window.localStorage.setItem(INTENT_KEY, JSON.stringify(all));
  } catch {
    // A browser that keeps nothing: the word lives for this page only.
  }
};

type Store = {
  form: FormHold;
  kept: Record<string, Intent> | null;
  setForm: (next: Partial<FormHold>) => void;
  /** The words, read from the browser once it is there. */
  wake: () => void;
  /** The coin is out: its creator's word is kept under its mint. */
  remember: (mint: string, hold: FormHold) => void;
  /** The ladder landed, or the creator let it go. */
  forget: (mint: string) => void;
};

export const useIntent = create<Store>((set, get) => ({
  form: { on: false, x: X_DEFAULT, months: LOCK_DEFAULT, agent: true },
  kept: null,
  setForm: (next) => set((st) => ({ form: { ...st.form, ...next } })),
  wake: () => {
    if (get().kept === null && typeof window !== 'undefined') set({ kept: load() });
  },
  remember: (mint, hold) => {
    if (!hold.on) return;
    const all = { ...(get().kept ?? load()), [mint]: { x: hold.x, months: hold.months, at: Date.now() } };
    keep(all);
    set({ kept: all });
  },
  forget: (mint) => {
    const all = { ...(get().kept ?? load()) };
    if (!(mint in all)) return;
    delete all[mint];
    keep(all);
    set({ kept: all });
  },
}));
