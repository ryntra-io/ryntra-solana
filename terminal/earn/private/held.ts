/**
 * Whether a flow from the private balance runs now. While it does, the Earn screen's ticket stays where it
 * is (`../ticket.ts`, `ticketHeld`): the withdrawal's proof and the wallet's prompts take seconds, and a pick of another
 * pool or position in between would hand the engine another target than the one the person pressed. No imports, so the
 * ticket's own tests read it as they read the rest.
 */

let running = false;
const listeners = new Set<() => void>();

export function privateFlowRunning(): boolean {
  return running;
}

export function holdForPrivateFlow(next: boolean): void {
  if (running === next) return;
  running = next;
  for (const listener of listeners) listener();
}

export function onPrivateFlow(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
