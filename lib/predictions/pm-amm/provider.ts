/**
 * pm-AMM as a provider of the «Predictions» shelf.
 *
 * The AGG boundary (`../provider.ts`) is a hosted account: sign-in, a managed balance, routes and fills on the
 * provider's side. pm-AMM has none of that — every market is a program account, every trade is a transaction the
 * person's own wallet signs, and the outcome tokens sit in the person's wallet. So its provider is the smaller,
 * wallet-signed shape below: the reads answer the same view models every provider answers (`PredictionEventSummary`,
 * `PredictionEvent`), and the trading calls answer exact unsigned bytes with the figures the person reads and the risk
 * line. A shelf lists `markets()` beside the other providers' events and asks `ticket()` for the bytes of a trade.
 *
 * `RYNTRA_PMAMM=closed` is the emergency switch of new risk: the provider then lists nothing and builds no buy. A
 * person's way out is never switched off — a market they hold still reads, their positions still read, and a sell and
 * a claim are still built. Open is the default.
 */

import { PublicKey } from "@solana/web3.js";

import { failure, type PredictionFailure } from "../failure.ts";
import type { PredictionEvent, PredictionEventSummary } from "../model.ts";
import { pmAmmConnection, readGroups, readMarket, readMarkets, readTokenBalances, readVaults } from "./chain.server.ts";
import { ryntraRecordOf } from "./catalog.ts";
import { PM_AMM_LABEL, PM_AMM_RISK, PM_AMM_SWITCH_ENV, PM_AMM_VENUE, USDC_MINT } from "./constants.ts";
import { creatorAddress } from "./creator.server.ts";
import { ata, marketKeys, marketKeysHold, resultOf, type GroupState, type MarketState } from "./market.ts";
import { claimTicket, tradeTicket, validWallet, type PmAmmTicket, type TradeRequest } from "./ticket.server.ts";
import { withWholeQuestions } from "./question.server.ts";
import { eventOf, eventSummary, listable } from "./view.ts";

export type Result<T> = Readonly<{ ok: true; value: T }> | PredictionFailure;

/** A market's page: the event, what it is paid in, who decides it, and the risk line. */
export type PmAmmMarketView = Readonly<{
  event: PredictionEvent;
  collateral: Readonly<{ mint: string; symbol: string | null; decimals: number }>;
  /** The market's creator — the one wallet that names its result. */
  creator: string;
  /** A market Ryntra created: its rule and source are on record and in the creation's memo. */
  ryntra: boolean;
  risk: typeof PM_AMM_RISK;
}>;

/** A person's holding on one market: raw outcome tokens, and what they pay if the market resolves their way. */
export type PmAmmPosition = Readonly<{ market: string; title: string; yes: string; no: string; status: PredictionEventSummary["status"]; winner: "yes" | "no" | null; claimable: string }>;

/** The shape of a provider whose trades the person's wallet signs. */
export type WalletPredictionProvider = Readonly<{
  id: typeof PM_AMM_VENUE;
  label: string;
  markets(): Promise<Result<readonly PredictionEventSummary[]>>;
  market(id: string): Promise<Result<PmAmmMarketView>>;
  ticket(request: TradeRequest): Promise<Result<PmAmmTicket>>;
  claim(owner: string, market: string): Promise<Result<PmAmmTicket>>;
  positions(owner: string): Promise<Result<readonly PmAmmPosition[]>>;
}>;

export function pmAmmOpen(): boolean {
  return process.env[PM_AMM_SWITCH_ENV]?.trim().toLowerCase() !== "closed";
}

const closed = () => failure("UNAVAILABLE", "pm-AMM markets are switched off right now.");
const unavailable = () => failure("PROVIDER_UNAVAILABLE", "pm-AMM markets are unavailable right now.");
const now = () => Math.floor(Date.now() / 1000);

/** The order the shelf shows: open first (soonest end first), then waiting for a result, then resolved. */
function order(a: MarketState, b: MarketState, t: number): number {
  const rank = (m: MarketState) => (m.resolved ? 2 : m.endTs > t ? 0 : 1);
  return rank(a) - rank(b) || (rank(a) === 0 ? a.endTs - b.endTs : b.endTs - a.endTs);
}

async function markets(): Promise<Result<readonly PredictionEventSummary[]>> {
  if (!pmAmmOpen()) return closed();
  try {
    const t = now();
    /* A question longer than the program's 64 bytes is shown whole, as its creation's memo carries it. */
    const rows = await withWholeQuestions((await readMarkets()).filter((m) => marketKeysHold(m) && listable(m, t)));
    const creator = creatorAddress();
    const vaults = await readVaults(rows);
    return { ok: true, value: [...rows].sort((a, b) => order(a, b, t)).map((m) => eventSummary(m, t, creator, { held: vaults.get(m.address) ?? null })) };
  } catch {
    return unavailable();
  }
}

async function decimalsOf(mint: string): Promise<number> {
  if (mint === USDC_MINT) return 6;
  const info = await pmAmmConnection().getAccountInfo(new PublicKey(mint), "confirmed");
  if (!info || info.data.length < 45) throw new Error("mint unreadable");
  return info.data[44];
}

async function market(id: string): Promise<Result<PmAmmMarketView>> {
  /* Read whatever is switched off: a person who holds this market's tokens sells and claims from its page. */
  try {
    const read = await readMarket(id);
    if (!read || !marketKeysHold(read)) return failure("NOT_FOUND", "No such market.");
    const state = (await withWholeQuestions([read]))[0] ?? read;
    const [decimals, vaults] = await Promise.all([decimalsOf(state.collateralMint), readVaults([state])]);
    return {
      ok: true,
      value: {
        event: eventOf(state, now(), creatorAddress(), { held: vaults.get(state.address) ?? null, decimals }),
        collateral: { mint: state.collateralMint, symbol: state.collateralMint === USDC_MINT ? "USDC" : null, decimals },
        creator: state.authority,
        ryntra: ryntraRecordOf(state, creatorAddress()) !== null,
        risk: PM_AMM_RISK,
      },
    };
  } catch {
    return unavailable();
  }
}

async function positions(owner: string): Promise<Result<readonly PmAmmPosition[]>> {
  /* A person's holdings read whatever is switched off: they are what a sell or a claim is of. */
  if (!validWallet(owner)) return failure("VALIDATION_ERROR", "A wallet address is required.");
  try {
    const t = now();
    /* An outcome of a group is a market like any other: its tokens are a holding too. */
    const rows = (await readMarkets()).filter((m) => marketKeysHold(m));
    const creator = creatorAddress();
    const accounts = rows.flatMap((m) => {
      const keys = marketKeys(m.address);
      return [ata(keys.yesMint, owner), ata(keys.noMint, owner)];
    });
    const balances: (bigint | null)[] = [];
    for (let i = 0; i < accounts.length; i += 100) balances.push(...(await readTokenBalances(accounts.slice(i, i + 100))));
    /* An outcome of a group that has ended without a result of its own may have one from its group: read the groups then. */
    const waits = rows.some((m, i) => m.group && !m.resolved && m.endTs <= t && ((balances[2 * i] ?? 0n) > 0n || (balances[2 * i + 1] ?? 0n) > 0n));
    const groups = new Map<string, GroupState>(waits ? (await readGroups()).map((g) => [g.address, g]) : []);
    const out: PmAmmPosition[] = [];
    rows.forEach((m, i) => {
      const yes = balances[2 * i] ?? 0n;
      const no = balances[2 * i + 1] ?? 0n;
      if (yes === 0n && no === 0n) return;
      const won = resultOf(m, m.group ? (groups.get(m.group) ?? null) : null, t);
      const summary = eventSummary(m, t, creator);
      /* Its group's result is the outcome's result: the claim itself cascades it, so the holding is claimable now. */
      out.push({ market: m.address, title: summary.title, yes: yes.toString(), no: no.toString(), status: won ? "resolved" : summary.status, winner: won, claimable: (won === "yes" ? yes : won === "no" ? no : 0n).toString() });
    });
    return { ok: true, value: out };
  } catch {
    return unavailable();
  }
}

export const pmAmmProvider: WalletPredictionProvider = {
  id: PM_AMM_VENUE,
  label: PM_AMM_LABEL,
  markets,
  market,
  /* The switch holds a buy only: a sell and a claim are a person's way out. */
  ticket: (request) => (request.kind === "buy" && !pmAmmOpen() ? Promise.resolve(closed()) : tradeTicket(request)),
  claim: (owner, address) => claimTicket(owner, address),
  positions,
};
