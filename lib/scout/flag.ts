/**
 * The Scout's switch and its ceilings on this deployment. On wherever it is deployed:
 *
 *   RYNTRA_SCOUT=closed          the pass stops (the cron reads nothing); `off` says the same; any other word — on
 *   RYNTRA_SCOUT_DAY_USD=0.5     the model's day ceiling in dollars, lower than the code's (`SCOUT_THESIS.dayUsd`), never higher
 *   RYNTRA_SCOUT_MODEL=…         the model the thesis asks, else the assistant provider's everyday one
 *
 * The model is the assistant's provider (`RYNTRA_ASSISTANT_PROVIDER` with its key); without a key the pass still screens
 * and reads the chain, and every coin that reaches the thesis is journalled as «watch: the model is off» — the Scout
 * takes nothing without a thesis.
 *
 * **With money**: the person signs the Scout's budget once — her day, her trade, her term, any — and the agent buys the
 * coins the Scout finds and sells them by the Scout's own exits, every sale back to her wallet (`./money.server.ts`). The
 * chain holds it: the budget and the coins live in the Scout's own vault of her smart account (`../mandate/terms.ts`
 * `openCoins`), the buy's policy caps her day, and the open sale's policy — with no spending limit, so no coin needs naming
 * — pays only her own account. She stops it any time, and her keys stay hers. Open wherever the agent's mandate is
 * mainnet's; the variable is the emergency switch only:
 *
 *   NEXT_PUBLIC_RYNTRA_SCOUT_MONEY=closed   no new budget is taken (her stop and her freeze stay open)
 *
 * Pure: the environment is handed in.
 */

import { SCOUT_THESIS } from "./rules.ts";

export const SCOUT_SWITCH_ENV = "RYNTRA_SCOUT";
export const SCOUT_DAY_USD_ENV = "RYNTRA_SCOUT_DAY_USD";
export const SCOUT_MODEL_ENV = "RYNTRA_SCOUT_MODEL";

export const SCOUT_MONEY_PUBLIC_ENV = "NEXT_PUBLIC_RYNTRA_SCOUT_MONEY";

/** Whether the Scout takes a new budget with money: yes, unless the switch says `closed`. */
export const scoutMoneyOpen = (value: string | undefined): boolean => value?.trim().toLowerCase() !== "closed";

export type ScoutMode = "off" | "on";

type Env = Readonly<Record<string, string | undefined>>;

/** On unless the switch says `closed` (or `off`): the desk is the Scout's brain, with money or without. */
export function scoutModeOf(env: Env): ScoutMode {
  const said = env[SCOUT_SWITCH_ENV]?.trim().toLowerCase();
  return said === "closed" || said === "off" ? "off" : "on";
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
