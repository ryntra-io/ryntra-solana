import { useEffect } from 'react';
import { create } from 'zustand';

/**
 * The list for the day: the one to three markets a person keeps in reach today — pinned from the day's analysis or from
 * any other view that offers it. It lives on this device only, by the day it was made: a new day starts it empty. Any
 * screen reads and changes it through `useDayList` — symbols, has, toggle — and nothing else.
 */

/** Where this device keeps the list. */
export const DAY_KEY = 'ryntra.futures.day.v1';

/** The most markets the day's list holds. */
export const DAY_MOST = 3;

export type DayList = Readonly<{ day: string; symbols: readonly string[] }>;

/** The person's own day, as the device's calendar has it: «2026-12-01». */
export function dayOf(now: number): string {
  const at = new Date(now);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

const symbolOf = (value: unknown): string | null => (typeof value === 'string' && /^[A-Za-z0-9]{1,20}$/.test(value.trim()) ? value.trim().toUpperCase() : null);

/** The kept list, as stored: the list of that day, or an empty one when it was another day's or anything else. */
export function readDayList(raw: string | null, today: string): DayList {
  try {
    const kept = raw ? (JSON.parse(raw) as { day?: unknown; symbols?: unknown }) : null;
    if (!kept || kept.day !== today || !Array.isArray(kept.symbols)) return { day: today, symbols: [] };
    const symbols = [...new Set(kept.symbols.map(symbolOf).filter((one): one is string => one !== null))].slice(0, DAY_MOST);
    return { day: today, symbols };
  } catch {
    return { day: today, symbols: [] };
  }
}

/**
 * The list with a market added or taken off. Full, a market not on it is not added: the list is unchanged and `added`
 * false — the screen says the list is full.
 */
export function toggled(list: DayList, symbol: string): Readonly<{ list: DayList; on: boolean; full: boolean }> {
  const key = symbolOf(symbol);
  if (!key) return { list, on: false, full: false };
  if (list.symbols.includes(key)) return { list: { ...list, symbols: list.symbols.filter((one) => one !== key) }, on: false, full: false };
  if (list.symbols.length >= DAY_MOST) return { list, on: false, full: true };
  return { list: { ...list, symbols: [...list.symbols, key] }, on: true, full: false };
}

type DayStore = DayList & { read: boolean };

const useDayStore = create<DayStore>(() => ({ day: '', symbols: [], read: false }));

function load(now: number = Date.now()): void {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(DAY_KEY);
  } catch {
    /* Storage shut: the list lives for this visit. */
  }
  useDayStore.setState({ ...readDayList(raw, dayOf(now)), read: true });
}

function keep(list: DayList): void {
  useDayStore.setState({ ...list, read: true });
  try {
    window.localStorage.setItem(DAY_KEY, JSON.stringify(list));
  } catch {
    /* Kept for this visit only. */
  }
}

export type DayListHand = Readonly<{
  /** Today's markets, in the order they were pinned. */
  symbols: readonly string[];
  has: (symbol: string) => boolean;
  /** Pins a market or takes it off; `full` — the list already holds the most and nothing changed. */
  toggle: (symbol: string) => Readonly<{ on: boolean; full: boolean }>;
}>;

/** Current symbols pinned for today on this device (pure store read, never touches network). */
export function currentDaySymbols(): readonly string[] {
  const now = Date.now();
  const st = useDayStore.getState();
  if (!st.read || st.day !== dayOf(now)) return [];
  return st.symbols;
}

/** Hydrates today's list from the server when this device has not pinned anything yet today. */
export function hydrateDayList(day: string, symbols: readonly string[]): void {
  const now = Date.now();
  const today = dayOf(now);
  if (day !== today || symbols.length === 0) return;
  const st = useDayStore.getState();
  if (!st.read || st.day !== today) load(now);
  const current = useDayStore.getState();
  if (current.symbols.length > 0) return;
  const clean = [...new Set(symbols.map(symbolOf).filter((one): one is string => one !== null))].slice(0, DAY_MOST);
  if (clean.length > 0) keep({ day: today, symbols: clean });
}

/** Replaces today's list when switching to another wallet that already has its own server-side list. */
export function replaceDayList(day: string, symbols: readonly string[]): void {
  const now = Date.now();
  const today = dayOf(now);
  if (day !== today) return;
  const clean = [...new Set(symbols.map(symbolOf).filter((one): one is string => one !== null))].slice(0, DAY_MOST);
  keep({ day: today, symbols: clean });
}

/** The day's list on any screen: read from the device once, the same list on every screen that shows it. */
export function useDayList(): DayListHand {
  const symbols = useDayStore((st) => st.symbols);
  const read = useDayStore((st) => st.read);
  useEffect(() => {
    if (!read) load();
  }, [read]);
  return {
    symbols,
    has: (symbol) => symbols.includes(symbol.toUpperCase()),
    toggle: (symbol) => {
      const now = Date.now();
      // Read from the device first when not yet read, or when the day has turned since.
      if (!useDayStore.getState().read || useDayStore.getState().day !== dayOf(now)) load(now);
      const st = useDayStore.getState();
      const current: DayList = { day: st.day, symbols: st.symbols };
      const next = toggled(current, symbol);
      if (next.list !== current) keep(next.list);
      return { on: next.on, full: next.full };
    },
  };
}
