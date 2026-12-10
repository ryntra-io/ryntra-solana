/**
 * Where earning on Meteora DLMM Pro is served.
 *
 * Every switch here reads «open, until `closed`». One switch on the server, `RYNTRA_EARN_PRO`:
 *
 * | Value | What it opens |
 * |---|---|
 * | unset, `mainnet`, anything else | mainnet — where the venue's own constant says it is served (`DLMM_PRO_EARN_ON_MAINNET`, D-M4) |
 * | `devnet` | the piers, positions and an agent's care on devnet — a stand only |
 * | `closed` (exactly, any case) | the emergency switch: every route answers 404, the city draws nothing |
 *
 * The city's own switch (`NEXT_PUBLIC_RYNTRA_CITY_EARN_PRO`, `city/lib/earn/pro.ts`) only decides whether the window
 * asks; what is served is decided here.
 *
 * Pure: no I/O, no clock.
 */

import { DLMM_PRO_EARN_ON_MAINNET } from "../core/venues/meteora-dlmm-pro/gate.ts";

export const EARN_PRO_ENV = "RYNTRA_EARN_PRO";
/** Set to anything: new money stops at once — no opening, no adding, no new care. Taking out and taking back stay open. */
export const EARN_PRO_STOP_ENV = "RYNTRA_EARN_PRO_STOP";

export type EarnProNetwork = "devnet" | "mainnet";
export type EarnProGate = Readonly<{ open: true; network: EarnProNetwork }> | Readonly<{ open: false; reason: "closed" | "owner-word" }>;

type Env = Readonly<Record<string, string | undefined>>;

/** Whether a switch of this file is set to its emergency value: `closed`, exactly, in any case. */
const isClosed = (value: string | undefined): boolean => value?.trim().toLowerCase() === "closed";

export function earnProGate(env: Env, ownerWord: boolean = DLMM_PRO_EARN_ON_MAINNET): EarnProGate {
  const value = env[EARN_PRO_ENV]?.trim().toLowerCase();
  if (isClosed(value)) return { open: false, reason: "closed" };
  if (value === "devnet") return { open: true, network: "devnet" };
  return ownerWord ? { open: true, network: "mainnet" } : { open: false, reason: "owner-word" };
}

/** Whether new money is stopped: the stop never holds money in. */
export const earnProStopped = (env: Env): boolean => Boolean(env[EARN_PRO_STOP_ENV]?.trim());

/**
 * An opening from a shape of the person's own, painted on a grid. Open by default — the code's own state; `closed`
 * (exactly, any case) is only the emergency switch. The ticket seal and the protocol 15-range ceiling hold unchanged.
 * The terminal's own switch (`NEXT_PUBLIC_RYNTRA_EARN_PRO_SHAPE`) is open the same way.
 */
export const EARN_PRO_SHAPE_ENV = "RYNTRA_EARN_PRO_SHAPE";
export const earnProShapeOpen = (env: Env): boolean => !isClosed(env[EARN_PRO_SHAPE_ENV]);

/**
 * Meteora's Wave as a goal (SDK 0.1.3; rehearsed on mainnet's bytes, 97 of 97). Open — the code's own state; `closed`
 * (exactly, any case) is only the emergency switch, and closed, a Review of it is refused as a closed shape of one's
 * own is. The terminal's own switch (`NEXT_PUBLIC_RYNTRA_EARN_PRO_WAVE`) only decides whether the ticket offers it.
 */
export const EARN_PRO_WAVE_ENV = "RYNTRA_EARN_PRO_WAVE";
export const earnProWaveOpen = (env: Env): boolean => !isClosed(env[EARN_PRO_WAVE_ENV]);

/**
 * A position of one's own in any pool of SOL against another coin (MET/SOL and the like), not only
 * against the coins Earn checked (USDC and the staked SOL). **Open** — the code's own state; `closed` (exactly, any case) is only the emergency switch, which stops new money into
 * the pools Earn did not check while taking out stays open. An agent's care stays where it knows the coin (`./coins.ts`):
 * in any other pool the person looks after the position. The terminal's own switch
 * (`NEXT_PUBLIC_RYNTRA_EARN_PRO_ANY_POOL`, `city/lib/earn/pro.ts`) is open the same way.
 */
export const EARN_PRO_ANY_POOL_ENV = "RYNTRA_EARN_PRO_ANY_POOL";
export const earnProAnyPool = (env: Env): boolean => !isClosed(env[EARN_PRO_ANY_POOL_ENV]);

/**
 * A position of one's own in a DLMM Pro pool of SOL against a **checked stock** of the stocks engine's shelf
 * (`lib/stocks/**`: a listed company's token the venue verified and its issuer names — Anthropic's ANT by Backpack
 * Securities was the first). Open — the code's own state; `closed` (exactly, any case) is only the emergency switch.
 * Taking out stays open whatever this says. The terminal's own switch (`NEXT_PUBLIC_RYNTRA_EARN_PRO_STOCKS`) only decides
 * whether a screen offers it.
 */
export const EARN_PRO_STOCKS_ENV = "RYNTRA_EARN_PRO_STOCKS";
export const earnProStocks = (env: Env): boolean => !isClosed(env[EARN_PRO_STOCKS_ENV]);

/**
 * An opening from SOL in **one** transaction, through Meteora's Zap (`zap_in_dlmm_pro`): the swap and the
 * deposit land together or not at all. Open for every wallet — the code's own state; `closed` (exactly, any case) is only
 * the emergency switch: closed — or where an opening does not fit one transaction — the opening is the two transactions
 * it always was. A list of wallets is no state a function is left in: any other value is open.
 *
 * `wallet` stays in the signature for the callers that name the Review's owner; nothing here depends on it.
 */
export const EARN_PRO_ZAP_ENV = "RYNTRA_EARN_PRO_ZAP";
export function earnProZapOpen(env: Env, _wallet: string | null = null): boolean {
  return !isClosed(env[EARN_PRO_ZAP_ENV]);
}

/** The actions a person's wallet signs here. The first three put money in or give a right; the rest take out or take back. */
export const EARN_PRO_ACTIONS = ["open", "compound", "care_on", "collect", "leave", "close", "care_off"] as const;
export type EarnProAction = (typeof EARN_PRO_ACTIONS)[number];
const BRINGS_IN: ReadonlySet<EarnProAction> = new Set(["open", "compound", "care_on"]);

/** Whether the action is one the stop holds back. */
export const heldByStop = (action: EarnProAction): boolean => BRINGS_IN.has(action);
