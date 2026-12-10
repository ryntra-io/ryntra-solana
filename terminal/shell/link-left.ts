import { create } from 'zustand';

/**
 * A link's sentence left for the person to say themselves, for the agent's own field: on a desk's home page the header's
 * line is hidden (`./shell.module.css`), so the Market's agent panel takes it (`terminal/market/HomeHero.tsx`); a phone
 * has no header's line at all, so the sentence goes to the Agent's screen and its panel takes it there. Fresh
 * for a few seconds — the page the link opens — and taken once.
 *
 * Its own small module: the home page reads it from the first frame, while the link's reading (`./LinkSay.tsx`,
 * with the line's whole grammar) comes after the screen has drawn.
 */
export const useLinkLeft = create<{ left: Readonly<{ said: string; at: number }> | null }>(() => ({ left: null }));

/** How long a left sentence waits for the home page's field, ms. */
export const LINK_LEFT_MS = 10_000;

/** The sentence a link left for the home page's field, once, while fresh; null otherwise. */
export function takeLinkLeft(now = Date.now()): string | null {
  const left = useLinkLeft.getState().left;
  if (!left) return null;
  useLinkLeft.setState({ left: null });
  return now - left.at <= LINK_LEFT_MS ? left.said : null;
}
