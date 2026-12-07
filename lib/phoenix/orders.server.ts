/**
 * The order actions wired for the routes: Phoenix's SDK (`@ellipsis-labs/rise`, the exact version in package.json
 * — B7a §10) builds each step's instruction from Phoenix's public API alone, no key; Phoenix's API gives the market and
 * the wallet's trader state; the configured Solana endpoints read, simulate and send. The logic is `orders-actions.ts`.
 */

import "server-only";

import { buildCancelConditionalOrderIx, decodeTrader, flight, type PhoenixClient } from "@ellipsis-labs/rise";
import { PublicKey, type Connection } from "@solana/web3.js";


import { sharedPhoenixClient } from "./client.server.ts";
import { collateralConnections } from "./collateral.server.ts";
import { PHOENIX_PROGRAM, traderAccountOf, type KitInstruction } from "./collateral.ts";
import { traderGuardOf } from "./delegate.ts";
import { marketFactsFrom, traderFactsFrom, fillsFrom, positionReadFrom } from "./orders-facts.ts";
import type { PerpFill } from "./orders-model.ts";
import { readFuturesBook } from "./read.server.ts";
import { reviewOrder as review, submitOrder as submit, type MarketFacts, type OrderDeps } from "./orders-actions.ts";
import { admitDelegate, admitOrders, builderOf, conditionalOrdersOf, flightBuilderState, orderTicketKeyConfigured, type OrderStates, type PlanStep } from "./orders.ts";
import { symbolKey } from "./market-data.ts";
import { getJson } from "./read.server.ts";

/* The server's one SDK client per builder setting (`client.server.ts`): made again every ten minutes, and let go at once
   when its snapshot failed. */
function phoenix(builder: string | null): PhoenixClient {
  return sharedPhoenixClient(builder);
}

/** One market's facts: the list and the stats read at once, each fresh. */
async function readMarket(symbol: string): Promise<MarketFacts | null> {
  const [config, stats] = await Promise.all([getJson("/v1/view/exchange/markets"), getJson("/v1/markets/stats/latest")]);
  if (!config.ok) return null;
  return marketFactsFrom(config.value, stats.ok ? stats.value : null, symbol);
}

/** Phoenix's book of one market for the Review's price impact and a post-only order's cross check. */
async function readBook(symbol: string) {
  const read = await readFuturesBook(symbol);
  return read.ok ? { bids: read.value.bids, asks: read.value.asks } : null;
}

async function readTrader(owner: string, symbol: string) {
  const state = await getJson(`/v1/trader/state/${encodeURIComponent(owner)}?traderPdaIndex=0`);
  if (!state.ok) return state.code === "NOT_FOUND" ? { found: false as const } : null;
  return traderFactsFrom(state.value, symbol);
}

/**
 * Each step's instruction from the SDK; the TP/SL cancel from its resolved builder, on the market's book. With a
 * delegate the SDK puts it where the wallet would sign and pay — the trader account stays the wallet's —
 * and routes its orders through Flight's position-authority path, so the builder's fee still moves.
 */
async function build(owner: string, symbol: string, steps: readonly PlanStep[], builder: string | null, signer: string | null = null): Promise<readonly KitInstruction[]> {
  const client = phoenix(builder);
  const authority = owner as never;
  const signs = signer ? { positionAuthority: signer as never } : {};
  const pays = signer ? { positionAuthority: signer as never, payer: signer as never } : {};
  const out: KitInstruction[] = [];
  for (const step of steps) {
    switch (step.ix) {
      case "market":
        out.push((await client.ixs.buildPlaceMarketOrder({ authority, ...signs, symbol: symbol as never, orderPacket: step.packet })) as unknown as KitInstruction);
        break;
      case "limit":
        out.push((await client.ixs.buildPlaceLimitOrder({ authority, ...signs, symbol: symbol as never, orderPacket: step.packet })) as unknown as KitInstruction);
        break;
      case "postOnly":
        out.push((await client.ixs.buildPlacePostOnlyOrder({ authority, ...signs, symbol: symbol as never, orderPacket: step.packet })) as unknown as KitInstruction);
        break;
      case "cancelAll":
        out.push((await client.ixs.buildCancelAll({ authority, ...signs, symbol: symbol as never })) as unknown as KitInstruction);
        break;
      case "cancelOrders":
        out.push((await client.ixs.buildCancelOrdersById({ authority, ...signs, symbol: symbol as never, orders: step.orders.map((order) => ({ priceInTicks: order.priceInTicks, orderSequenceNumber: order.orderSequenceNumber })) })) as unknown as KitInstruction);
        break;
      case "createConditional":
        out.push((await client.ixs.buildCreateConditionalOrdersAccount({ authority, ...pays, capacity: step.capacity })) as unknown as KitInstruction);
        break;
      case "cancelConditional": {
        await client.exchange.ready();
        const context = client.exchange.instructionContext(symbol);
        if (!context) throw new Error(`Phoenix's snapshot has no market ${symbol}.`);
        const trader = traderAccountOf(owner);
        out.push(buildCancelConditionalOrderIx({ traderAccount: trader as never, traderWallet: (signer ?? owner) as never, orderbook: context.market.marketPubkey as never, traderConditionalOrders: conditionalOrdersOf(trader) as never, conditionalOrderIndex: step.index, disableFirst: true, disableSecond: true }) as unknown as KitInstruction);
        break;
      }
      case "positionConditional":
        out.push((await client.ixs.buildPlacePositionConditionalOrder({ authority, ...pays, symbol: symbol as never, greaterTriggerOrder: step.greater, lessTriggerOrder: step.less, sizePercent: step.sizePercent })) as unknown as KitInstruction);
        break;
      case "limitLegs":
        out.push((await client.ixs.buildPlaceLimitOrderWithConditionals({ authority, ...pays, symbol: symbol as never, orderPacket: step.packet, greaterTriggerOrder: step.greater, lessTriggerOrder: step.less })) as unknown as KitInstruction);
        break;
    }
  }
  return out;
}

async function views(owner: string, symbol: string) {
  const client = phoenix(null);
  const authority = owner as never;
  const [margin, asset, liquidation, funding] = await Promise.all([
    client.ixs.buildHawkeyeViewMargin({ authority }),
    client.ixs.buildHawkeyeViewMarginForAsset({ authority, symbol: symbol as never }),
    client.ixs.buildHawkeyeViewLiquidationPrice({ authority, symbol: symbol as never }),
    client.ixs.buildHawkeyeViewFunding({ authority, symbol: symbol as never }),
  ]);
  return { margin, asset, liquidation, funding } as unknown as { margin: KitInstruction; asset: KitInstruction; liquidation: KitInstruction; funding: KitInstruction };
}

/** The builder's registered fee as the chain holds it: active, collecting into its own PDA-0 trader account, under Flight's ceiling. */
async function builderBps(builder: string, connection: Connection): Promise<number | null> {
  const info = await connection.getAccountInfo(new PublicKey(flightBuilderState(builder)), "confirmed");
  if (!info) return null;
  try {
    const state = flight.decodeBuilderState(Uint8Array.from(info.data));
    if (!state.isActive || state.authorityKey !== builder || state.traderKey !== traderAccountOf(builder)) return null;
    const bps = Number(state.feeBps);
    return Number.isInteger(bps) && bps >= 0 && bps <= 10 ? bps : null;
  } catch {
    return null;
  }
}

/**
 * Phoenix's record of a signature's fills, on PDA index 0; the market's mark and rate hold its units to account. `hint`
 * — the order's own market as its ticket names it: its facts are read beside the record, not after it; the record's own
 * word decides which market the fills are counted on.
 */
async function readFills(owner: string, signature: string, hint?: string) {
  const [history, hinted] = await Promise.all([getJson(`/v1/trader/${encodeURIComponent(owner)}/trades-history?pdaIndex=0&limit=25`), hint ? readMarket(hint).catch(() => null) : Promise.resolve(null)]);
  if (!history.ok) return null;
  const items = (history.value as { data?: unknown[] } | null)?.data ?? [];
  const symbol = items.map((item) => (item as { signature?: unknown; marketSymbol?: unknown }) ?? {}).find((item) => item.signature === signature)?.marketSymbol;
  /* Not in Phoenix's record yet: unknown, never «filled nothing» — the receipt asks again. */
  if (typeof symbol !== "string") return null;
  const market = hinted && symbolKey(hinted.symbol) === symbolKey(symbol) ? hinted : await readMarket(symbol);
  if (!market) return null;
  const fills = fillsFrom(history.value, signature, market.units, market.markUsd, market.takerRate);
  /* Rows this page cannot read whole are not known; neither is a record with no move in it: asked again, never «nothing». */
  return fills && fills.length > 0 ? fills : null;
}

const STATUS_CALL_MS = 8_000;

/** Each signature's word on the chain with the slot it landed in — the slot the position is read no earlier than. */
async function landingStates(connection: Connection, signatures: readonly string[]) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Solana did not answer in time.")), STATUS_CALL_MS);
  });
  const answer = await Promise.race([connection.getSignatureStatuses([...signatures], { searchTransactionHistory: true }), late]).finally(() => clearTimeout(timer));
  return answer.value.map((status) => {
    if (status?.err) return { state: "FAILED" as const, reason: JSON.stringify(status.err).slice(0, 200), slot: null };
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return { state: "LANDED" as const, reason: null, slot: Number.isSafeInteger(status.slot) ? status.slot : null };
    return { state: "UNKNOWN" as const, reason: null, slot: null };
  });
}

/** The margin an order brings from the wallet: Phoenix's own deposit — Ember, then Phoenix — for exactly the amount. */
export async function buildDeposit(owner: string, amountMicro: bigint): Promise<readonly KitInstruction[]> {
  const built = await phoenix(null).ixs.buildDepositIxs({ authority: owner as never, amount: amountMicro, traderPdaIndex: 0, traderSubaccountIndex: 0 });
  return built.instructions as unknown as readonly KitInstruction[];
}

/**
 * The trader account's position authority as the chain holds it: read from the account's own bytes, held to
 * the wallet it belongs to. Null — no such account of Phoenix's, or bytes this SDK does not read.
 */
export async function readPositionAuthority(owner: string, connection: Connection): Promise<string | null> {
  const info = await connection.getAccountInfo(new PublicKey(traderAccountOf(owner)), "confirmed");
  if (!info || info.owner.toBase58() !== PHOENIX_PROGRAM) return null;
  try {
    const trader = decodeTrader(Uint8Array.from(info.data));
    return String(trader.authority) === owner ? String(trader.positionAuthority) : null;
  } catch {
    return null;
  }
}

/** The trader account's swap lock as the chain holds it: read from the account's own bytes; null — not read. */
export async function readSwapLocked(owner: string, connection: Connection): Promise<boolean | null> {
  const info = await connection.getAccountInfo(new PublicKey(traderAccountOf(owner)), "confirmed");
  if (!info || info.owner.toBase58() !== PHOENIX_PROGRAM) return null;
  return traderGuardOf(Uint8Array.from(info.data), owner)?.swapLocked ?? null;
}

/** Phoenix's root authority from the builder client's snapshot — the one its Flight wrap derives the permission from. */
async function flightRoot(): Promise<string | null> {
  const builder = builderOf(process.env);
  if (!builder) return null;
  const client = phoenix(builder);
  await client.exchange.ready();
  const root = client.exchange.snapshot().exchange.currentAuthorities.rootAuthority;
  return typeof root === "string" && root.length > 0 ? root : null;
}

function deps(): OrderDeps {
  return { env: process.env, connections: collateralConnections(), readMarket, readTrader, readBook, build, buildDeposit, views, builderBps, readFills, readPositionAuthority, readSwapLocked, flightRoot };
}

export function reviewOrder(body: unknown) {
  return review(body, deps());
}

export function submitOrder(body: unknown) {
  return submit(body, deps());
}

/* The builder's fee as last read from the chain, for the ticket's preview: five minutes old at most, one read at a time. */
const BUILDER_BPS_TTL_MS = 5 * 60_000;
/* The gate's answer never waits on the chain longer than this: the fee is then «not read», and the Review reads it. */
const BUILDER_BPS_WAIT_MS = 1_500;
let builderBpsSeen: Readonly<{ builder: string; bps: number | null; at: number }> | null = null;
let builderBpsReading: Readonly<{ builder: string; read: Promise<number | null> }> | null = null;

async function previewBuilderBps(builder: string): Promise<number | null> {
  const now = Date.now();
  if (builderBpsSeen && builderBpsSeen.builder === builder && now - builderBpsSeen.at < BUILDER_BPS_TTL_MS) return builderBpsSeen.bps;
  if (!builderBpsReading || builderBpsReading.builder !== builder) {
    const [connection] = collateralConnections();
    if (!connection) return null;
    const read = builderBps(builder, connection)
      .catch(() => null)
      .then((bps) => {
        /* A failed read is asked again within half a minute, not in five. */
        builderBpsSeen = { builder, bps, at: bps === null ? Date.now() - BUILDER_BPS_TTL_MS + 30_000 : Date.now() };
        return bps;
      })
      .finally(() => {
        if (builderBpsReading?.read === read) builderBpsReading = null;
      });
    builderBpsReading = { builder, read };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), BUILDER_BPS_WAIT_MS);
  });
  try {
    return await Promise.race([builderBpsReading.read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What this wallet may do with orders now, and the builder's fee the orders would carry (the Review reads it again).
 * The fee is read only for a wallet the gate admits, and never holds the gate's answer past a second and a half.
 */
export async function readOrderStates(owner: string | null): Promise<OrderStates> {
  const env = orderTicketKeyConfigured(process.env) ? process.env : {};
  const admitted = admitOrders(owner, env);
  const builder = builderOf(env);
  return {
    open: admitted.ok,
    maxNotionalUsd: null,
    builder: builder !== null,
    builderAddress: builder,
    builderBps: builder === null ? null : await previewBuilderBps(builder),
    delegate: admitDelegate(owner, env).ok,
  };
}

/**
 * The chain's word on a relay's signature(s) — for a receipt whose answer was lost on the way back — and, once landed,
 * its fills. Fetches Phoenix's trades-history, trader state, and market metadata ONCE regardless of how many signatures
 * are queried (avoiding N× upstream amplification on multi-tx scale batches).
 */
export async function readOrderSignatures(owner: string, signatures: readonly string[], symbol?: string) {
  const [connection] = collateralConnections();
  if (!connection) return null;
  try {
    const states = await landingStates(connection, signatures);
    const anyLanded = states.some((entry) => entry.state === "LANDED");
    if (!anyLanded) return states.map(({ slot: _slot, ...state }) => state);
    const anyWithSlot = symbol ? states.some((entry) => entry.state === "LANDED" && entry.slot !== null) : false;
    const [history, traderState, hintedMarket] = await Promise.all([
      getJson(`/v1/trader/${encodeURIComponent(owner)}/trades-history?pdaIndex=0&limit=25`).catch(() => ({ ok: false as const, value: null })),
      anyWithSlot ? getJson(`/v1/trader/state/${encodeURIComponent(owner)}?traderPdaIndex=0`).catch(() => ({ ok: false as const, value: null })) : Promise.resolve({ ok: false as const, value: null }),
      symbol ? readMarket(symbol).catch(() => null) : Promise.resolve(null),
    ]);
    const items = history.ok ? ((history.value as { data?: unknown[] } | null)?.data ?? []) : [];
    const marketsByKey = new Map<string, Awaited<ReturnType<typeof readMarket>>>();
    if (hintedMarket) marketsByKey.set(symbolKey(hintedMarket.symbol), hintedMarket);
    const marketFor = async (sym: string) => {
      const key = symbolKey(sym);
      if (marketsByKey.has(key)) return marketsByKey.get(key) ?? null;
      const fetched = await readMarket(sym).catch(() => null);
      marketsByKey.set(key, fetched);
      return fetched;
    };
    const posRead = traderState.ok && hintedMarket ? positionReadFrom(traderState.value, hintedMarket.symbol, hintedMarket.units.baseLotsDecimals) : null;
    return await Promise.all(
      states.map(async ({ slot, ...state }, index) => {
        if (state.state !== "LANDED") return state;
        const sig = signatures[index]!;
        let fills: readonly PerpFill[] | null = null;
        if (history.ok) {
          const row = items.map((item) => (item as { signature?: unknown; marketSymbol?: unknown }) ?? {}).find((item) => item.signature === sig);
          if (typeof row?.marketSymbol === "string") {
            const market = await marketFor(row.marketSymbol);
            if (market) {
              const parsed = fillsFrom(history.value, sig, market.units, market.markUsd, market.takerRate);
              fills = parsed && parsed.length > 0 ? parsed : null;
            }
          }
        }
        const position = posRead && slot !== null && posRead.units !== null && posRead.slot !== null && posRead.slot > slot ? { units: posRead.units, slot: posRead.slot } : null;
        return fills ? { ...state, fills } : { ...state, fills, position };
      }),
    );
  } catch {
    return null;
  }
}
