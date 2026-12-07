/**
 * The providers of the «Predictions» shelf, in the order the shelf lists their markets. The shelf reads every provider
 * through this list and `types.ts`, never through a provider's SDK. A provider joins in one line.
 *
 * The shelf stands on pm-AMM alone: every market on it is a pm-AMM pool — the markets Ryntra creates and the ones other
 * people created on the same program.
 *
 * - pm-AMM builds its bytes on the server, checks them with its own byte check and simulates them itself; its own
 *   switch (`RYNTRA_PMAMM=closed`) switches it off whole, and then it lists nothing here.
 * - The adapter of Jupiter's prediction markets (`./jupiter/**`) stays in the repository, unlisted: nothing of it is
 *   read by the shelf.
 *
 * `RYNTRA_PREDICTIONS=closed` is the emergency stop of the shelf's new risk: open unless closed. Stopped, no provider
 * builds or sends a buy. The markets still read, positions stay readable, and a person's way out — selling a holding,
 * collecting a payout — stays open: the stop never holds an exit.
 */

import { pmAmmOpen, pmAmmProvider } from "../pm-amm/provider.ts";
import { pmAmmAccept } from "./pm-amm-signed.server.ts";
import type { ShelfAction, ShelfProvider } from "./types.ts";
import { fromWalletProvider } from "./wallet-provider.ts";

export const SHELF_PROVIDERS: readonly ShelfProvider[] = [fromWalletProvider(pmAmmProvider, { open: pmAmmOpen, accept: pmAmmAccept })];

export const PREDICTIONS_SWITCH_ENV = "RYNTRA_PREDICTIONS";

type Env = Readonly<Record<string, string | undefined>>;

/** Whether the shelf takes new risk now; reading never stops. */
export function shelfTradingOpen(env: Env = process.env): boolean {
  return env[PREDICTIONS_SWITCH_ENV]?.trim().toLowerCase() !== "closed";
}

/** Whether an action may be built and sent now: a buy only while the shelf is open, a sell and a claim always. */
export function shelfActionOpen(action: ShelfAction, env: Env = process.env): boolean {
  return action !== "buy" || shelfTradingOpen(env);
}

export function providerOf(id: string, providers: readonly ShelfProvider[] = SHELF_PROVIDERS): ShelfProvider | null {
  return providers.find((p) => p.id === id) ?? null;
}
