import { create } from 'zustand';
import { lockOf, monthsOf, type HoldAsk, type HoldMonths, type HoldX } from '../command/hold.ts';

/**
 * What the agent wrote for the Conviction Pool's form: «… and hold my coins above ×2 until summer» said to the
 * agent leaves here the multiple and the lock taken from it, for the screen that stands to take once. The screen turns its switch on with these values and says which were taken, then shows its own
 * «Filled by your agent». Nothing here builds, signs or sends: the person reads the form and signs there, and the
 * engine's own routes
 * take exactly these two values.
 */
export type HoldFill = Readonly<{
  /** The coin the form is about: null — the coin being launched; else a coin's mint (its «Hold & believe»). */
  mint: string | null;
  /** The engine's multiple and lock, as its routes take them. */
  x: HoldX;
  lockMonths: HoldMonths;
  /** What the person said, for the screen to tell them what was taken: the multiple, and the term in months. */
  xSaid: number | null;
  monthsSaid: number | null;
  /**
   * How many of the coin go in, as said — a holder names it: a count of the coin (`amount`), or a
   * share of what the wallet holds, 1–100 (`share`); both null — not said, the form asks. The launch's own coins are
   * the first purchase's: none is said for them.
   */
  amount: string | null;
  share: number | null;
  /**
   * The agent was asked to do it: once the launch lands (or at once, for a coin already held), the form asks the one
   * approval of the agent's ladder (`./agent-ladder.ts`) — the agent puts it in when the coin reaches its pool — and says
   * the one line of it. A door that answers closed leaves the form's own way.
   */
  byAgent: boolean;
  /** Each fill is new: a screen that took one never takes it twice. */
  id: number;
  /** When it was said, ms: a fill not taken within `HOLD_FILL_MS` is let go — no later form picks up an old sentence. */
  at: number;
}>;

type State = { fill: HoldFill | null };

export const useHoldFill = create<State>(() => ({ fill: null }));

let next = 1;

/** How long a fill waits for its form: the screen it was said for opens within seconds. */
export const HOLD_FILL_MS = 2 * 60_000;

/** The fill for a sentence, read at `now` — «until summer» is a number of months only once there is a moment. */
export type HoldAmount = Readonly<{ amount: string | null; share: number | null }>;
const NONE: HoldAmount = { amount: null, share: null };

export function holdFillOf(mint: string | null, ask: HoldAsk, now: Date, said: HoldAmount = NONE): HoldFill {
  const months = ask.term ? monthsOf(ask.term, now) : null;
  return { mint, x: ask.x, lockMonths: lockOf(ask.term, now), xSaid: ask.xSaid, monthsSaid: months === null ? null : Math.round(months * 10) / 10, amount: said.amount, share: said.share, byAgent: true, id: next++, at: now.getTime() };
}

/** Leaves the agent's fill for the form of `mint` (null — the launch's own coin); a newer sentence replaces one not taken. */
export function leaveHold(mint: string | null, ask: HoldAsk, now: Date = new Date(), said: HoldAmount = NONE): HoldFill {
  const fill = holdFillOf(mint, ask, now, said);
  useHoldFill.setState({ fill });
  return fill;
}

/** Takes the fill waiting for the form of `mint`, once; null when there is none for it. */
export function takeHold(mint: string | null, now: Date = new Date()): HoldFill | null {
  const fill = useHoldFill.getState().fill;
  if (fill && now.getTime() - fill.at > HOLD_FILL_MS) useHoldFill.setState({ fill: null });
  if (!fill || fill.mint !== mint || now.getTime() - fill.at > HOLD_FILL_MS) return null;
  useHoldFill.setState({ fill: null });
  return fill;
}

/** A fill not taken is let go — the person changed the form themselves, or another sentence came. */
export function dropHold(): void {
  useHoldFill.setState({ fill: null });
}

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') Object.assign(window, { __holdFill: useHoldFill });
