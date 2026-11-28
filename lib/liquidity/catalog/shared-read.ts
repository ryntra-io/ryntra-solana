/**
 * One read of a key shared among those who ask at once, and its answer kept a short while where it went
 * through: a page's two blocks, a reload and the entries' work after the answer cost one scan of the chain, not one each.
 * `forget` lets go of both — what was kept and the read out: a read that began before it is answered, but neither kept
 * nor shared with whoever asks after.
 *
 * Pure: no clock unless given, nothing read but what `run` reads.
 */

export type SharedRead<T> = Readonly<{
  /** The kept answer while young; else the read out for this key; else `run`, shared with whoever asks while it runs. */
  read(key: string, run: () => Promise<T>): Promise<T>;
  /** After the key's owner acted: nothing kept answers, and the next ask reads anew. */
  forget(key: string): void;
}>;

export function createSharedRead<T>(options: Readonly<{ ttlMs: number; keep: (value: T) => boolean; most?: number; clock?: () => number }>): SharedRead<T> {
  const clock = options.clock ?? Date.now;
  const most = options.most ?? 512;
  const kept = new Map<string, Readonly<{ at: number; value: T }>>();
  const out = new Map<string, Promise<T>>();
  return {
    read(key, run) {
      const hit = kept.get(key);
      if (hit && clock() - hit.at < options.ttlMs) return Promise.resolve(hit.value);
      const pending = out.get(key);
      if (pending) return pending;
      /* The read's own promise, set before its first answer arrives: the test of whether it is still the key's read out. */
      let promise: Promise<T> | null = null;
      promise = (async () => {
        const value = await run();
        /* Kept only where it went through, and only while it is still the key's read out — never past a `forget`. */
        if (options.keep(value) && out.get(key) === promise) {
          kept.delete(key);
          if (kept.size >= most) kept.delete(kept.keys().next().value!);
          kept.set(key, { at: clock(), value });
        }
        return value;
      })().finally(() => {
        if (out.get(key) === promise) out.delete(key);
      });
      out.set(key, promise);
      return promise;
    },
    forget(key) {
      kept.delete(key);
      out.delete(key);
    },
  };
}
