/*
 * A module of the pool's page whose code comes after the page's first (`later.tsx` draws its parts): asked
 * for once at a time, kept once it came, and every error of an ask that failed known as the part's own. Pure of React:
 * what a part's boundary does with an error is decided here (`fallOf`).
 */

/**
 * A module's code, asked for again on a network that dropped it — twice, a moment apart — before the error is given up.
 */
export function retryImport<T>(load: () => Promise<T>, left = 2, pause = 800): Promise<T> {
  return load().catch((error: unknown) => (left > 0 ? new Promise<void>((done) => setTimeout(done, pause)).then(() => retryImport(load, left - 1, pause)) : Promise.reject(error)));
}

export type LaterCode<M> = Readonly<{
  /** The module: asked for (anew, after an ask that failed), or the one ask in flight. */
  get: () => Promise<M>;
  /** The module, once it came; null before. */
  here: () => M | null;
  /** Whether an error is one an ask of this module failed with — a part's own fall, never the page's. */
  fellWith: (error: unknown) => boolean;
}>;

export function laterCode<M>(load: () => Promise<M>, pause = 800): LaterCode<M> {
  let kept: M | null = null;
  let asked: Promise<M> | null = null;
  // Every error an ask failed with, kept by itself: a part that fell knows its fall for what it is whatever came after
  // it — another ask in flight, the code come since (a flag of «the last ask» did not: the fall went up to the page).
  const fell = new WeakSet<object>();
  return {
    get: () =>
      (asked ??= retryImport(load, 2, pause).then(
        (came) => {
          kept = came;
          return came;
        },
        (error: unknown) => {
          asked = null;
          const lost = error instanceof Error ? error : new Error('A part of the page did not load', { cause: error });
          fell.add(lost);
          throw lost;
        },
      )),
    here: () => kept,
    fellWith: (error) => typeof error === 'object' && error !== null && fell.has(error),
  };
}

/**
 * What a part's boundary does with an error: anything but its own code's fall is the page's (`page`); its code still
 * not here — its frame with «Try again» (`again`); its code come since — another pool's page asked it, another part, a
 * tap — the part stands again (`back`), never its old fall sent up to the page.
 */
export function fallOf(code: Pick<LaterCode<unknown>, 'here' | 'fellWith'>, error: unknown): 'page' | 'again' | 'back' {
  if (!code.fellWith(error)) return 'page';
  return code.here() !== null ? 'back' : 'again';
}
