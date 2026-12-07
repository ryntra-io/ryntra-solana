export const PRO_STORE_REST_STEPS_MS = [30_000, 120_000, 300_000] as const;

export type ProStoreBackoffSnapshot = Readonly<{
  consecutiveFails: number;
  restUntil: number;
}>;

export type ProStoreBackoff = Readonly<{
  isResting(now: number): boolean;
  recordFailure(now: number): Readonly<{ resting: true; escalated: boolean; consecutiveFails: number; restUntil: number }>;
  recordSuccess(startedAt?: number): boolean;
  reset(): void;
  snapshot(): ProStoreBackoffSnapshot;
}>;

/**
 * Bounded exponential back-off for the Pro pools database store (30s -> 2m -> 5m):
 * - Concurrent failures during an already-active rest window do not double-increment `consecutiveFails` or jump steps.
 * - `consecutiveFails` is capped at the schedule length.
 * - Any healthy store round-trip that started at or after the last failure resets back-off to zero, even on read-only
 *   instances that never run the indexer cron.
 */
export function createProStoreBackoff(steps: readonly number[] = PRO_STORE_REST_STEPS_MS): ProStoreBackoff {
  let restUntil = 0;
  let consecutiveFails = 0;
  let lastFailureAt = -Infinity;

  return {
    isResting(now: number): boolean {
      return now < restUntil;
    },
    recordFailure(now: number) {
      if (now < restUntil) {
        return { resting: true as const, escalated: false, consecutiveFails, restUntil };
      }
      const idx = Math.min(consecutiveFails, steps.length - 1);
      consecutiveFails = Math.min(consecutiveFails + 1, steps.length);
      restUntil = now + steps[idx]!;
      lastFailureAt = now;
      return { resting: true as const, escalated: true, consecutiveFails, restUntil };
    },
    recordSuccess(startedAt?: number): boolean {
      if (startedAt !== undefined && startedAt < lastFailureAt) return false;
      consecutiveFails = 0;
      restUntil = 0;
      lastFailureAt = -Infinity;
      return true;
    },
    reset(): void {
      consecutiveFails = 0;
      restUntil = 0;
      lastFailureAt = -Infinity;
    },
    snapshot(): ProStoreBackoffSnapshot {
      return { consecutiveFails, restUntil };
    },
  };
}

/**
 * A step that ran and only one pool's day or the broom ran past its time: the database answered every other call, so it
 * is not away. Resting the store for it (30 s, then 2 and 5 minutes) skipped the next steps whole — on 05.12 a busy
 * pool's day every step left the indexer one step in six, and what landed piled up unread.
 */
export function poolSlow(report: Readonly<{ ran: boolean; failed?: string }>): boolean {
  return report.ran && !!report.failed && /^pro_pool_(day|purge):/u.test(report.failed);
}
