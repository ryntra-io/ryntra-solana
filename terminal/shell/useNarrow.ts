import { useSyncExternalStore } from 'react';

/** The phone's width, where the frame trades its rail for five tabs (the same line as the frame's sheet: 767 px). */
export const NARROW = '(max-width: 767px)';

function subscribe(change: () => void): () => void {
  const query = window.matchMedia(NARROW);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}

/** Whether the screen is a phone's; the server and the first paint say no, the next render knows. */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW).matches,
    () => false,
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
