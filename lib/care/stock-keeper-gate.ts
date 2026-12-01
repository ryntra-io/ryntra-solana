/**
 * The switch of the stock pool's keeper. Closed, the care works exactly as it does without it: the
 * stop, the fees, and a range the agent never touches.
 *
 * `RYNTRA_STOCK_KEEPER` is only the emergency switch:
 * - unset, or any other value — the keeper works on the network the agent's care works on (`RYNTRA_AGENT_CARE`,
 *   `devnet` or `mainnet`); with the care closed there is nothing for it to work on, and it is closed too;
 * - `devnet` or `mainnet` — that network, named;
 * - `closed` (any case) — closed.
 * It works only where the agent's care itself is open on that same network (`RYNTRA_AGENT_CARE`, and for DLMM Pro
 * `RYNTRA_EARN_PRO`): the caller asks both (`./stock-keeper.server.ts`, `keeperGate`).
 *
 * Two keepers, by what the person signed (`keeperModeOf`):
 * - **pull** — puts nothing back: before the close and a dividend it takes the narrow liquidity out to the person's
 *   wallet, with the rights a care already has;
 * - **shift** — lays the range again with the person's money, from her spending approval on her own two accounts. The
 *   program does not hold that approval to the pool; Ryntra's signer does: the agent's key signs a move only after the
 *   lock on the message's own bytes (`keeperRefusalOf`, `lib/core/venues/meteora-dlmm-pro/range.server.ts`) — this
 *   pool, this position, a deposit only from the owner's own accounts, capped per move by her bounds and inside a band
 *   of the price — and the bounds she signed (`shiftRefusal`, `./range-limits.ts`). The person reads that one risk in
 *   the line before her signature (`keeperLine`).
 *
 * On mainnet both open: `STOCK_KEEPER_SHIFT_ON_MAINNET`: «доглядач пулу акцій не лише забирає, а й перекладає діапазон на mainnet». Its own emergency switch,
 * `RYNTRA_STOCK_KEEPER_SHIFT=closed`, drops mainnet back to a keeper that only takes out, with no new build.
 *
 * The way back: `RYNTRA_STOCK_KEEPER=closed`. A keeper that is closed signs nothing; what it laid stays the person's, in
 * her pool, and her stop and fees go on as before.
 *
 * Pure: reads only the environment it is given.
 */

import { keeperModeOf, type KeeperMode, type RangeLimits } from "./range-limits.ts";

export const STOCK_KEEPER_ENV = "RYNTRA_STOCK_KEEPER";
/** `closed` (any case): a keeper that lays the money back stops on mainnet; one that takes out goes on. */
export const STOCK_KEEPER_SHIFT_ENV = "RYNTRA_STOCK_KEEPER_SHIFT";
/** The care's own switch (`./service.server.ts`, `CARE_ENV`): the network the keeper follows when it names none. */
const CARE_NETWORK_ENV = "RYNTRA_AGENT_CARE";

/** A keeper that puts the person's money back, on mainnet: open. */
export const STOCK_KEEPER_SHIFT_ON_MAINNET = true;

export type StockKeeperGate = Readonly<{ open: false }> | Readonly<{ open: true; network: "devnet" | "mainnet"; modes: readonly KeeperMode[] }>;

type Env = Readonly<Record<string, string | undefined>>;

const networkOf = (value: string | undefined): "devnet" | "mainnet" | null => {
  const v = value?.trim().toLowerCase();
  return v === "devnet" || v === "mainnet" ? v : null;
};

/** Whether the shift's own emergency switch is thrown. */
export const stockKeeperShiftClosed = (env: Env): boolean => env[STOCK_KEEPER_SHIFT_ENV]?.trim().toLowerCase() === "closed";

export function stockKeeperGate(env: Env = process.env): StockKeeperGate {
  const raw = env[STOCK_KEEPER_ENV]?.trim().toLowerCase();
  if (raw === "closed") return { open: false };
  const network = networkOf(raw) ?? networkOf(env[CARE_NETWORK_ENV]);
  if (network === null) return { open: false };
  if (network === "devnet") return { open: true, network, modes: ["pull", "shift"] };
  const shift = STOCK_KEEPER_SHIFT_ON_MAINNET && !stockKeeperShiftClosed(env);
  return { open: true, network, modes: shift ? ["pull", "shift"] : ["pull"] };
}

/** Whether the switch lets a keeper of these bounds work on this network. */
export function stockKeeperAllowed(gate: StockKeeperGate, network: "devnet" | "mainnet", limits: Pick<RangeLimits, "maxPutBackPerShift">): boolean {
  return gate.open && gate.network === network && gate.modes.includes(keeperModeOf(limits));
}
