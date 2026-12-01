/**
 * Where earning on Meteora DLMM Pro is served.
 *
 * One switch on the server, `RYNTRA_EARN_PRO`:
 *
 * | Value | What it opens |
 * |---|---|
 * | `devnet` | the piers, positions and an agent's care on devnet — the stand the operator tries it on |
 * | `mainnet` | Until then a deployment that sets it opens nothing |
 * | anything else | closed: every route answers 404, the city draws nothing |
 *
 * The city's own switch (`NEXT_PUBLIC_RYNTRA_CITY_EARN_PRO=open`, `city/lib/earn/pro.ts`) only decides whether the
 * window asks; what is served is decided here.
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

export function earnProGate(env: Env, ownerWord: boolean = DLMM_PRO_EARN_ON_MAINNET): EarnProGate {
  const value = env[EARN_PRO_ENV]?.trim().toLowerCase();
  if (value === "devnet") return { open: true, network: "devnet" };
  if (value === "mainnet") return ownerWord ? { open: true, network: "mainnet" } : { open: false, reason: "owner-word" };
  return { open: false, reason: "closed" };
}

/** Whether new money is stopped: the stop never holds money in. */
export const earnProStopped = (env: Env): boolean => Boolean(env[EARN_PRO_STOP_ENV]?.trim());

/**
 * An opening from a shape of the person's own, painted on a grid. Open by default — the code's own state; `closed`
 * (exactly, any case) is only the emergency switch. The ticket seal and the protocol 15-range ceiling hold unchanged.
 * The terminal's own switch (`NEXT_PUBLIC_RYNTRA_EARN_PRO_SHAPE`) is open the same way.
 */
export const EARN_PRO_SHAPE_ENV = "RYNTRA_EARN_PRO_SHAPE";
export const earnProShapeOpen = (env: Env): boolean => env[EARN_PRO_SHAPE_ENV]?.trim().toLowerCase() !== "closed";

/**
 * Meteora's Wave as a goal (SDK 0.1.3): a new shape of money, so it waits for its own rehearsal. Closed unless a
 * deployment sets it to `open` (exactly); closed, a Review of it is refused as a closed shape of one's own is. The
 * terminal's own switch (`NEXT_PUBLIC_RYNTRA_EARN_PRO_WAVE=open`) only decides whether the ticket offers it.
 */
export const EARN_PRO_WAVE_ENV = "RYNTRA_EARN_PRO_WAVE";
export const earnProWaveOpen = (env: Env): boolean => env[EARN_PRO_WAVE_ENV]?.trim() === "open";

/**
 * A position of one's own in any pool of SOL against another coin (MET/SOL and the like), not only
 * against the coins Earn checked (USDC and the staked SOL). **Open** — the code's own state; `closed` (exactly, any case) is only the emergency switch, which stops new money into
 * the pools Earn did not check while taking out stays open. An agent's care stays where it knows the coin (`./coins.ts`):
 * in any other pool the person looks after the position. The terminal's own switch
 * (`NEXT_PUBLIC_RYNTRA_EARN_PRO_ANY_POOL`, `city/lib/earn/pro.ts`) is open the same way.
 */
export const EARN_PRO_ANY_POOL_ENV = "RYNTRA_EARN_PRO_ANY_POOL";
export const earnProAnyPool = (env: Env): boolean => env[EARN_PRO_ANY_POOL_ENV]?.trim().toLowerCase() !== "closed";

/**
 * A position of one's own in a DLMM Pro pool of SOL against a **checked stock** of the stocks engine's shelf
 * (`lib/stocks/**`: a listed company's token the venue verified and its issuer names — Anthropic's ANT by Backpack
 * Securities was the first), without opening every pool of SOL (`RYNTRA_EARN_PRO_ANY_POOL`). Closed unless a deployment
 * sets it to `open` (exactly). No agent looks after such a position (`./coins.ts` does not know the coin); taking out
 * stays open whatever this says. The terminal's own switch (`NEXT_PUBLIC_RYNTRA_EARN_PRO_STOCKS=open`) only decides
 * whether a screen offers it.
 */
export const EARN_PRO_STOCKS_ENV = "RYNTRA_EARN_PRO_STOCKS";
export const earnProStocks = (env: Env): boolean => env[EARN_PRO_STOCKS_ENV]?.trim() === "open";

/**
 * An opening from SOL in **one** transaction, through Meteora's Zap (`zap_in_dlmm_pro`): the swap and the
 * deposit land together or not at all. Closed unless a deployment sets it to `open` (exactly); closed — or where an
 * opening does not fit one transaction — the opening is the two transactions it always was. Opening it is a release
 * with a way back, the operator's own try, then his word.
 */
export const EARN_PRO_ZAP_ENV = "RYNTRA_EARN_PRO_ZAP";
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/**
 * `open` — for every wallet; `wallets:<address>,<address>` — only for the wallets named (the operator's own try on the
 * live site), closed for everyone else; anything else — closed. An entry that is not an address names nobody.
 *
 * `wallet` is the owner the Review's request names — the client says it; nothing here ties it to a session. Nothing
 * needs to: the bytes are built for that wallet, only its own signature lands them, and the relay checks it. A request
 * that names a listed wallet it does not hold gets bytes it cannot sign.
 */
export function earnProZapOpen(env: Env, wallet: string | null = null): boolean {
  const value = env[EARN_PRO_ZAP_ENV]?.trim() ?? "";
  if (value === "open") return true;
  if (!value.startsWith("wallets:") || wallet === null) return false;
  const named = value.slice("wallets:".length).split(",").map((entry) => entry.trim()).filter((entry) => ADDRESS.test(entry));
  return named.includes(wallet);
}

/** The actions a person's wallet signs here. The first three put money in or give a right; the rest take out or take back. */
export const EARN_PRO_ACTIONS = ["open", "compound", "care_on", "collect", "leave", "close", "care_off"] as const;
export type EarnProAction = (typeof EARN_PRO_ACTIONS)[number];
const BRINGS_IN: ReadonlySet<EarnProAction> = new Set(["open", "compound", "care_on"]);

/** Whether the action is one the stop holds back. */
export const heldByStop = (action: EarnProAction): boolean => BRINGS_IN.has(action);
