import { EARN_ACTIONS_ENV } from "../../earn/gate.ts";
import { EARN_PRO_ENV } from "../../earn-pro/gate.ts";
import { LIQUIDITY_ACTIONS_ENV } from "../../liquidity/studio/gate.ts";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * A gate on new money never holds the person's way out. Leaving a pool, a market or a
 * pier only brings her own money back to her own wallet — the bytes are held to that rule (`checks.ts`) before the
 * wallet sees them — so the gates of adding (`RYNTRA_LIQUIDITY_ACTIONS`, `RYNTRA_EARN_ACTIONS`, `RYNTRA_EARN_PRO`: their
 * canary, their wallet, their network) never hold an exit. An engine stopped with its own word `closed` holds its part;
 * the exit's own emergency stop is `RYNTRA_PORTFOLIO_EXIT=closed` (`service.ts`).
 *
 * Pure: the real ports (`ports.server.ts`) and the tests read the same rule.
 */
export const EXIT_STOPS = { pool: LIQUIDITY_ACTIONS_ENV, pro: EARN_PRO_ENV, lend: EARN_ACTIONS_ENV } as const;
export type StoppablePort = keyof typeof EXIT_STOPS;

/** Whether an engine's own word holds this part of the exit: only `closed`. */
export function exitStopped(port: StoppablePort, env: Env): boolean {
  return env[EXIT_STOPS[port]]?.trim().toLowerCase() === "closed";
}
