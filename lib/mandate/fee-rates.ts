/**
 * The rates of Ryntra's fee on the agent's trades: fee policy v2's (`../core/fee-policy.ts`), the very table a
 * person's own swap pays by — the router's flows that carry a fee. Pure and client-safe, so the agent's window says the
 * same numbers the engine charges (`./fee.ts` holds where the fee lands and how it travels).
 */

import { FEE_POLICY_V2, FEE_RATES_BPS, classifySide, flowOfSides, type FeeFlow, type SideClass, type SideFacts } from "../core/fee-policy.ts";

/** The flows the agent trades: the router's lane, with a fee. */
export const AGENT_FEE_FLOWS: readonly FeeFlow[] = Object.freeze(
  (Object.keys(FEE_POLICY_V2) as FeeFlow[]).filter((flow) => FEE_POLICY_V2[flow].lane === "BUILD" && FEE_POLICY_V2[flow].bps > 0),
);

/**
 * The pairs the table charges nothing on that an agent still trades: SOL or a dollar into JUP, JLP or JupSOL, and SOL or
 * staked SOL into staked SOL. Every budget's policy pins Ryntra's fee account in the fee slot of Jupiter's route, and the
 * chain will not carry that account at no fee: `/build` leaves it out at 0 bps, and Jupiter's program refuses a route that
 * names it at 0 (custom error 6027 — simulated on mainnet, 2026-12-01, route_v2 and shared_accounts_route_v2 alike). So
 * the agent's trade of such a pair carries the rate it carried before the table of 2026-12-01 (`AGENT_CARRIER_BPS`); a
 * person's own swap of it pays nothing. Dollar to dollar stays no agent trade, as before.
 */
export const AGENT_CARRIED_FLOWS: readonly FeeFlow[] = Object.freeze(["PEGGED", "JUPITER"] as const);
/** What such a trade carries: the standard rate, as before. */
export const AGENT_CARRIER_BPS = FEE_RATES_BPS.standard;

/** Every rate an agent trade may carry, basis points. */
export const AGENT_FEE_RATES: readonly number[] = Object.freeze(
  [...new Set([...AGENT_FEE_FLOWS.map((flow) => FEE_POLICY_V2[flow].bps), AGENT_CARRIER_BPS])].sort((a, b) => a - b),
);

/**
 * The highest of them: what the chain lets a new mandate's trade carry at most. A mandate signed under an earlier,
 * higher table keeps its own ceiling on chain; every rate here is under it, so its trades pass both.
 */
export const AGENT_FEE_CEILING_BPS = AGENT_FEE_RATES.at(-1)!;
/** The lowest — what the window says the fee starts at. */
export const AGENT_FEE_FLOOR_BPS = AGENT_FEE_RATES[0]!;

/** The rate an agent trade of this flow pays; null — not an agent trade. */
export function agentFeeBps(flow: FeeFlow): number | null {
  if (AGENT_FEE_FLOWS.includes(flow)) return FEE_POLICY_V2[flow].bps;
  return AGENT_CARRIED_FLOWS.includes(flow) ? AGENT_CARRIER_BPS : null;
}

/** The stock classes whose flow the table sends by `/order`: Ondo's, and a stock of an issuer the table does not name. */
const ORDER_STOCKS: ReadonlySet<SideClass> = new Set(["ONDO", "OTHER_STOCK"]);

/**
 * A stock the agent's own rows name no rate for: an issuer whose flow a person's swap sends by `/order` — Ondo's, or
 * another issuer's tag (the table's `AS_NOW`). The agent trades through `/build` only, so its rows hold none of them. It
 * takes the very rate a person's swap names for that issuer's stock (`FEE_POLICY_V2`) — no new rate — and only for a
 * stock against money (SOL, a major, a dollar), every side read; never above the ceiling the chain holds every agent
 * trade to (`AGENT_FEE_CEILING_BPS`), and only a rate its table already holds. Null — not such a pair.
 */
function stockOrderBps(input: SideClass, output: SideClass): number | null {
  const money = (side: SideClass) => side === "SOL" || side === "MAJOR" || side === "DOLLAR";
  const stock = ORDER_STOCKS.has(input) ? input : ORDER_STOCKS.has(output) ? output : null;
  const other = stock === input ? output : input;
  if (stock === null || !money(other)) return null;
  const bps = FEE_POLICY_V2[flowOfSides(input, output)].bps;
  /* One of the rates the agent's signer already knows (`AGENT_FEE_RATES`), so its check of every trade stays as it is. */
  return bps > 0 && bps <= AGENT_FEE_CEILING_BPS && AGENT_FEE_RATES.includes(bps) ? bps : null;
}

/**
 * What the table is read from for one pair: the catalogue's facts of each side, as a person's swap reads them
 * (`readSideFacts`), and the time. A dollar or a major is known by its mint alone; facts of another mint than the side's are
 * no facts (the side is unread, and the pair is not an agent trade).
 */
export type FeeSides = Readonly<{ input: SideFacts | null; output: SideFacts | null; nowMs: number }>;

/**
 * The rate the table names for a trade of `budgetMint` into `outputMint`; null — not an agent trade. A stock of an issuer
 * the agent's own rows do not name pays what a person's swap names for it (`stockOrderBps`).
 */
export function pairFeeBps(budgetMint: string, outputMint: string, sides: FeeSides): number | null {
  const input = classifySide(budgetMint, sides.input, sides.nowMs);
  const output = classifySide(outputMint, sides.output, sides.nowMs);
  return agentFeeBps(flowOfSides(input, output)) ?? stockOrderBps(input, output);
}

/** The fee on `amount` of the budget: floor(amount × bps / 10 000), as Jupiter's program takes it. */
export const agentFeeRaw = (amount: bigint, bps: number): bigint => (amount * BigInt(bps)) / 10_000n;
