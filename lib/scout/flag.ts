/**
 * The Scout's switch and its ceilings on this deployment. Off unless the deployment turns it on:
 *
 *   RYNTRA_SCOUT=paper           the pass runs (the cron), on paper only — no money, no signature
 *   RYNTRA_SCOUT_DAY_USD=0.5     the model's day ceiling in dollars, lower than the code's (`SCOUT_THESIS.dayUsd`), never higher
 *   RYNTRA_SCOUT_MODEL=…         the model the thesis asks, else the assistant provider's everyday one
 *
 * The model is the assistant's provider (`RYNTRA_ASSISTANT_PROVIDER` with its key); without a key the pass still screens
 * and reads the chain, and every coin that reaches the thesis is journalled as «watch: the model is off» — the Scout
 * takes nothing without a thesis.
 *
 * **with money**: the Scout itself still moves none. A coin it holds on paper carries «With money» on the
 * screen: the person signs that coin's budget once — the agent's own mandate with the coin kept in her vault
 * (`../mandate/terms.ts` `heldCoin`), her own sums, the Scout's exits (`../mandate/exit.ts` `SCOUT_EXIT`) — and the agent
 * buys it and leaves by itself. One signature a coin: the chain lets the agent sell only a coin a policy of hers names,
 * and only her signature writes a policy (`../mandate/terms.ts`). Open wherever the agent sells by itself; the variable
 * is the emergency switch only:
 *
 *   NEXT_PUBLIC_RYNTRA_SCOUT_MONEY=closed   «With money» is not drawn
 *
 * Pure: the environment is handed in.
 */

import { SCOUT_THESIS } from "./rules.ts";

export const SCOUT_SWITCH_ENV = "RYNTRA_SCOUT";
export const SCOUT_DAY_USD_ENV = "RYNTRA_SCOUT_DAY_USD";
export const SCOUT_MODEL_ENV = "RYNTRA_SCOUT_MODEL";

export const SCOUT_MONEY_PUBLIC_ENV = "NEXT_PUBLIC_RYNTRA_SCOUT_MONEY";

/** Whether «With money» is drawn beside the Scout's coins: yes, unless the switch says `closed`. */
export const scoutMoneyOpen = (value: string | undefined): boolean => value?.trim().toLowerCase() !== "closed";

/** The term a Scout's coin is signed for, days: past the Scout's own clock (a day), so the sale by the clock still has its policy. */
export const SCOUT_MONEY_DAYS = 2;

export type ScoutMode = "off" | "paper";

type Env = Readonly<Record<string, string | undefined>>;

/** `paper` only when the switch says so; anything else is off. */
export function scoutModeOf(env: Env): ScoutMode {
  return env[SCOUT_SWITCH_ENV]?.trim().toLowerCase() === "paper" ? "paper" : "off";
}

/** The model's day ceiling in dollars: the deployment's, when it is lower than the code's. */
export function dayUsdOf(env: Env): number {
  const set = Number(env[SCOUT_DAY_USD_ENV]?.trim());
  return Number.isFinite(set) && set > 0 ? Math.min(set, SCOUT_THESIS.dayUsd) : SCOUT_THESIS.dayUsd;
}

const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{1,63}(\/[a-z0-9][a-z0-9._:-]{1,63})?$/i;

/** The model the deployment names for the thesis, or null. */
export function namedScoutModel(env: Env): string | null {
  const named = env[SCOUT_MODEL_ENV]?.trim();
  return named && MODEL_NAME.test(named) ? named : null;
}

export type TokenPrice = Readonly<{ input: number; output: number }>;

/**
 * How many model calls a day may make: the day's dollars over the dearest one call can cost — its input at most
 * `inputTokens`, its output at most `outputTokens`, at the model's price per million tokens — and never more than
 * `dayCalls`. An unknown price is the dearest the book knows, never free.
 */
export function thesisCallsAllowed(input: Readonly<{ dayUsd: number; price: TokenPrice; inputTokens: number; outputTokens: number; dayCalls?: number }>): number {
  const perCall = (input.inputTokens * input.price.input + input.outputTokens * input.price.output) / 1_000_000;
  const ceiling = input.dayCalls ?? SCOUT_THESIS.dayCalls;
  if (!(perCall > 0)) return 0;
  return Math.max(0, Math.min(ceiling, Math.floor(input.dayUsd / perCall)));
}
