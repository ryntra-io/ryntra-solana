import { create } from 'zustand';

/**
 * The amount the person has typed in the market's ticket, as typed — the agent's «What you get» counts with it, so
 * the explanation follows the ticket without a field of its own. Empty until something is typed.
 */
export const useTypedAmount = create<Readonly<{ typed: string; set: (typed: string) => void }>>((set) => ({
  typed: '',
  set: (typed) => set({ typed }),
}));
