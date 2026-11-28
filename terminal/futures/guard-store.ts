import { create } from 'zustand';

/** Where this browser keeps whether the Guard is on. */
export const GUARD_KEY = 'ryntra.futures.guard.v1';

type GuardStore = {
  /** On by default, as on RXN: a person turns it off, never on. */
  on: boolean;
  /** The stop the last Review was built with by the Guard (ticks as digits): the Review names it «Guard». */
  placed: Readonly<{ symbol: string; sl: string }> | null;
  setOn: (on: boolean) => void;
  hydrate: () => void;
  noteGuard: (placed: Readonly<{ symbol: string; sl: string }> | null) => void;
};

/**
 * The Guard's one switch for this browser and the stop the last Review carried. Storage can be shut (a private window,
 * cleared site data): the Guard then stays on and nothing is kept — never an error.
 */
export const useGuard = create<GuardStore>((set) => ({
  on: true,
  placed: null,
  setOn: (on) => {
    set({ on });
    try {
      window.localStorage.setItem(GUARD_KEY, on ? 'on' : 'off');
    } catch {
      /* Kept for this visit only. */
    }
  },
  hydrate: () => {
    try {
      const kept = window.localStorage.getItem(GUARD_KEY);
      if (kept === 'off') set({ on: false });
    } catch {
      /* Storage shut: the Guard stays on. */
    }
  },
  noteGuard: (placed) => set({ placed }),
}));
