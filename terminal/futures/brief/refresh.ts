/**
 * When a page asks for its shared read again: once as it opens, then once an interval — only while the page is seen.
 * A hidden page asks nothing; back in view it asks once if its read is older than the interval, else when it turns
 * that old. Nothing here asks sooner than the interval on its own, whatever the answer said: a short round is asked
 * again by the person («Try again») or by the next interval, never by a timer of its own.
 *
 * Pure of the browser: the clock, the page's visibility and the timers come in, so the rule is tested as it is.
 */

/** The server shares a round of reads for a minute: asking sooner brings the same answer. */
export const REFRESH_MS = 60_000;

export type RefreshEnv = Readonly<{
  now: () => number;
  /** Whether the page is seen now. */
  visible: () => boolean;
  /** Calls back whenever the page is shown or hidden; returns the way to stop. */
  onVisibility: (changed: () => void) => () => void;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  /** When the read was last asked for, ms — by this rule or by the person; null — never. */
  askedAt: () => number | null;
  /** Asks now. */
  ask: () => void;
}>;

/** Starts the rule; returns the way to stop it. */
export function startRefresh(env: RefreshEnv, interval: number = REFRESH_MS): () => void {
  let timer: unknown = null;
  let stopped = false;
  const clear = () => {
    if (timer === null) return;
    env.clearTimer(timer);
    timer = null;
  };
  const look = () => {
    clear();
    if (stopped || !env.visible()) return;
    const asked = env.askedAt();
    const wait = asked === null ? 0 : asked + interval - env.now();
    if (wait <= 0) env.ask();
    timer = env.setTimer(look, wait <= 0 ? interval : wait);
  };
  const unwatch = env.onVisibility(look);
  look();
  return () => {
    stopped = true;
    clear();
    unwatch();
  };
}
