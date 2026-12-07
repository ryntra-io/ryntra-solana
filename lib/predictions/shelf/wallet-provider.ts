/**
 * A provider whose server builds the person's bytes itself — pm-AMM (`lib/predictions/pm-amm/provider.ts`) — as a
 * provider of the «Predictions» shelf. The shelf's list takes it in one line: `fromWalletProvider(pmAmmProvider, …)`.
 *
 * Such a provider checks and simulates its own bytes before it answers a ticket, so the shelf adds no check of its own
 * to them; it only puts the answer in the shelf's shape. A holding there has no account of its own to name — it is the
 * person's tokens of one side of one market — so its id on the shelf is `<market>:<side>`.
 */

import { failure } from "../failure.ts";
import type { PredictionEvent } from "../model.ts";
import type { PmAmmPosition, WalletPredictionProvider } from "../pm-amm/provider.ts";
import type { PmAmmTicket } from "../pm-amm/ticket.server.ts";
import type { MarketPrices, PayCoin, PositionState, Result, RiskLine, ShelfIntent, ShelfPosition, ShelfProvider, ShelfSide, ShelfTicket } from "./types.ts";

/** USDC on mainnet: what a wallet provider's markets are paid in unless its page says otherwise. */
const USDC: PayCoin = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 };

/** The provider as the shelf takes it: pm-AMM's own type, never a copy of it. */
export type WalletProvider = WalletPredictionProvider;

export type WalletProviderOptions = Readonly<{
  /** The provider's own switch; closed, it lists nothing. Open when there is none. */
  open?: () => boolean;
  /** The provider's own check of the bytes a wallet hands back (`ShelfProvider.accept`). */
  accept?: ShelfProvider["accept"];
  signableMs?: number;
}>;

type Refused = Readonly<{ ok: false; code: string; message: string }>;

/** A wallet provider's refusal, kept to the shelf's vocabulary. */
function passOn<T>(raw: Refused): Result<T> {
  const known = ["VALIDATION_ERROR", "NOT_FOUND", "RATE_LIMITED", "PROVIDER_UNAVAILABLE", "QUOTE_UNAVAILABLE", "QUOTE_EXPIRED", "ORDER_REFUSED", "UNAVAILABLE"] as const;
  const code = (known as readonly string[]).includes(raw.code) ? (raw.code as (typeof known)[number]) : "PROVIDER_UNAVAILABLE";
  return failure(code, raw.message);
}

/** The price of each side, micro-USD, from the market's probability of «Yes»: an automated market's own price. */
function pricesFrom(event: PredictionEvent): Record<string, MarketPrices> {
  const out: Record<string, MarketPrices> = {};
  for (const market of event.markets) {
    const yes = market.outcomes.find((o) => o.label === "Yes")?.probability ?? null;
    const at = (p: number | null) => (p === null ? null : Math.round(p * 1_000_000));
    out[market.id] = { buyYes: at(yes), sellYes: at(yes), buyNo: at(yes === null ? null : 1 - yes), sellNo: at(yes === null ? null : 1 - yes) };
  }
  return out;
}

function stateOf(position: PmAmmPosition, side: ShelfSide): PositionState {
  if (position.status === "resolved") return position.winner === side ? (position.claimable !== "0" ? "claimable" : "claimed") : "lost";
  return position.status === "open" ? "open" : "closed";
}

/** A holding's id on the shelf: the market and the side. */
export function walletPositionId(market: string, side: ShelfSide): string {
  return `${market}:${side}`;
}

/** What the provider's own check of the signed bytes needs of a ticket, kept under the ticket's seal. */
export function walletNote(ticket: Pick<PmAmmTicket, "side" | "amountIn" | "leastOut">): string {
  return `${ticket.side ?? ""}|${ticket.amountIn}|${ticket.leastOut}`;
}

/** A sealed note read back: the side, what goes in and the least that comes out; null when it is not one. */
export function walletNoteOf(note: string | null): Readonly<{ side: ShelfSide | null; amountIn: string; leastOut: string }> | null {
  const [side, amountIn, leastOut, ...rest] = (note ?? "").split("|");
  if (rest.length || (side !== "yes" && side !== "no" && side !== "") || !/^\d{1,20}$/.test(amountIn ?? "") || !/^\d{1,20}$/.test(leastOut ?? "")) return null;
  return { side: side === "" ? null : (side as ShelfSide), amountIn: amountIn!, leastOut: leastOut! };
}

export function fromWalletProvider(provider: WalletProvider, options: WalletProviderOptions = {}): ShelfProvider {
  const signableMs = options.signableMs ?? 45_000;
  const open = () => options.open?.() ?? true;
  const risk: RiskLine = { en: "", uk: "" };
  const ticketOf = (t: PmAmmTicket, intent: ShelfIntent, pay: PayCoin): ShelfTicket => ({
    provider: provider.id,
    action: t.kind,
    side: t.side ?? intent.side,
    owner: t.owner,
    event: intent.event,
    market: t.market,
    transaction: t.transaction,
    lastValidBlockHeight: t.lastValidBlockHeight,
    pay,
    payRaw: t.kind === "buy" ? t.amountIn : null,
    contractsMicro: t.kind === "buy" ? t.leastOut : t.kind === "sell" ? t.amountIn : null,
    limitMicroUsd: null,
    feeMicroUsd: t.fee,
    payoutMicroUsd: t.kind === "buy" ? t.leastOut : t.kind === "claim" ? t.expectedOut : null,
    track: null,
    // The provider's simulation proved the pay coin's move; it does not report the SOL the network takes, so none is shown.
    simulated: { payDelta: t.kind === "buy" ? `-${t.amountIn}` : t.expectedOut, solDelta: null, units: t.units },
    risk: t.risk,
    note: walletNote(t),
    at: Date.now(),
    signableMs,
  });
  let payOf = new Map<string, PayCoin>();
  return {
    id: provider.id,
    label: provider.label,
    risk,
    trading: async () => ({ ok: true, value: open() }),
    markets: async (query) => {
      // Switched off, the provider lists nothing: the shelf stands as it does with no market of its yet.
      if (!open()) return { ok: true, value: [] };
      const answer = await provider.markets();
      if (!answer.ok) return passOn(answer);
      const q = query.q?.trim().toLowerCase() ?? "";
      return { ok: true, value: q ? answer.value.filter((e) => e.title.toLowerCase().includes(q)) : answer.value };
    },
    page: async (id) => {
      const answer = await provider.market(id);
      if (!answer.ok) return passOn(answer);
      const { event, collateral } = answer.value;
      const pay = { mint: collateral.mint, symbol: collateral.symbol ?? USDC.symbol, decimals: collateral.decimals };
      payOf = new Map(payOf).set(id, pay);
      return { ok: true, value: { provider: provider.id, event, prices: pricesFrom(event), pay, minimumRaw: null, trading: event.status === "open" && open(), risk: answer.value.risk } };
    },
    positions: async (owner) => {
      const answer = await provider.positions(owner);
      if (!answer.ok) return passOn(answer);
      const rows: ShelfPosition[] = [];
      for (const p of answer.value) {
        for (const side of ["yes", "no"] as const) {
          const held = side === "yes" ? p.yes : p.no;
          if (held === "0") continue;
          const state = stateOf(p, side);
          rows.push({
            provider: provider.id,
            id: walletPositionId(p.market, side),
            event: p.market,
            market: p.market,
            title: p.title,
            question: null,
            image: null,
            side,
            contractsMicro: held,
            costMicroUsd: null,
            valueMicroUsd: null,
            pnlMicroUsd: null,
            payoutMicroUsd: state === "claimable" ? p.claimable : state === "lost" ? "0" : held,
            state,
            endsAt: null,
          });
        }
      }
      return { ok: true, value: rows };
    },
    // The server builds the bytes itself: the browser asks for nothing.
    request: () => null,
    ticket: async (intent) => {
      // A sell and a claim name the holding they are of: this market, this side.
      if (intent.action !== "buy" && intent.position !== walletPositionId(intent.market, intent.side)) return failure("VALIDATION_ERROR", "A position is required.");
      const pay = payOf.get(intent.event) ?? USDC;
      const answer =
        intent.action === "claim"
          ? await provider.claim(intent.owner, intent.market)
          : await provider.ticket({ owner: intent.owner, market: intent.market, kind: intent.action, side: intent.side, amount: BigInt(intent.amountRaw), slippageBps: intent.slippageBps });
      if (!answer.ok) return passOn(answer);
      return { ok: true, value: ticketOf(answer.value, intent, pay) };
    },
    ...(options.accept ? { accept: options.accept } : {}),
  };
}
