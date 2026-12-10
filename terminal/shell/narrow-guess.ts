/**
 * Whether a request comes from a phone, from what the browser says of itself: Chrome's own hint
 * (`Sec-CH-UA-Mobile: ?1`, sent with every request on a phone), else a phone's user agent. The server paints the phone's
 * layout from the first frame where it guesses a phone, so the screens do not change their shape when the page comes
 * alive; a guess that misses (a phone held wide, a tablet that calls itself a phone) changes it after hydration, as
 * every screen did before.
 *
 * Pure, no imports: read on the server (`narrow.server.ts`) and in `node --test`.
 */
export function narrowGuess(mobileHint: string | null | undefined, userAgent: string | null | undefined): boolean {
  const hint = (mobileHint ?? '').trim();
  if (hint === '?1') return true;
  if (hint === '?0') return false;
  const ua = userAgent ?? '';
  if (/iPad|Tablet/i.test(ua)) return false;
  return /iPhone|iPod|Android.+Mobile|Mobile Safari|Windows Phone|Mobi\b/i.test(ua);
}
