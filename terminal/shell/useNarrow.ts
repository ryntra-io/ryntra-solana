import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from 'react';

/** The phone's width, where the frame trades its rail for five tabs (the same line as the frame's sheet: 767 px). */
export const NARROW = '(max-width: 767px)';

/**
 * The server's guess of a phone (`narrow.server.ts`): the page is painted in the phone's shape from the first
 * frame, and hydration reads the same guess, so a phone's screens do not change their shape when the page comes alive.
 */
const NarrowGuessed = createContext(false);

/** The frame's guess for every screen under it. */
export function NarrowGiven({ guess, children }: { guess: boolean; children: ReactNode }) {
  return createElement(NarrowGuessed.Provider, { value: guess }, children);
}

function subscribe(change: () => void): () => void {
  const query = window.matchMedia(NARROW);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}

/** Whether the screen is a phone's; the server and the first paint say the server's guess, the next render knows. */
export function useNarrow(): boolean {
  const guess = useContext(NarrowGuessed);
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW).matches,
    () => guess,
  );
}

/** A phone's width where the header's agent line has room for a short word beside the icons (360–479 px). */
export const TINY = '(max-width: 479px)';

function subscribeTiny(change: () => void): () => void {
  const query = window.matchMedia(TINY);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}

/** Whether the screen is a small phone's (360 px and the like); the server and the first paint say no. */
export function useTiny(): boolean {
  return useSyncExternalStore(
    subscribeTiny,
    () => window.matchMedia(TINY).matches,
    () => false,
  );
}
