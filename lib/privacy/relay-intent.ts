/**
 * Tracks when the current browser step is a proven wallet's exit («Return», taking one's own link back, or opening a
 * proven wallet's balance to return) so the SDK's relay fetch marks those calls with `RELAY_INTENT_HEADER: exit`.
 *
 * Pure in-memory counter — never persisted, never sent to Helius. On the relay, the header only unlocks a proven
 * wallet's small guaranteed exit reserve when the shared ceiling is spent, is ignored for link sessions, and is never
 * trusted for `sendTransaction` (where the relay verifies `ownWayBack` from the transaction's bytes).
 */

export type RelayIntent = 'exit';

let exitDepth = 0;

/** Runs `work` marked as a proven wallet's exit path so its relay reads and proofs draw from the exit reserve if needed. */
export async function withExitIntent<T>(work: () => Promise<T>): Promise<T> {
  exitDepth += 1;
  try {
    return await work();
  } finally {
    exitDepth = Math.max(0, exitDepth - 1);
  }
}

/** The active relay intent for the call in flight, or null for normal traffic. */
export function currentRelayIntent(): RelayIntent | null {
  return exitDepth > 0 ? 'exit' : null;
}
