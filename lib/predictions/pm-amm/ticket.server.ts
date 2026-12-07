/**
 * A person's pm-AMM ticket: the exact bytes their wallet will be asked to sign, and what those bytes do.
 *
 * The path is the one every Ryntra trade walks: intent → estimate → exact bytes on the server →
 * byte check and simulation on mainnet → the wallet signs. Here:
 *
 * 1. the market is read from the chain, and must trade now;
 * 2. a first build carries the smallest minimum (1 raw unit) and the network's full compute limit, and is simulated
 *    on mainnet against the person's real balances — what the program actually pays out is read from the simulation,
 *    not from the curve's estimate;
 * 3. the least the person accepts is that amount less *their* slippage; the final bytes carry it, with a compute limit
 *    from the measured units, and are checked (`check.ts`) and simulated again; the simulated moves of the person's
 *    own accounts are judged (`effects.ts`);
 * 4. the ticket carries the unsigned bytes, the figures the person reads, and the protocol's risk in one line.
 *
 * The server never signs and never sends a person's trade. A simulation that fails is a refusal with its reason (not
 * enough USDC, the market moved, the market closed), never bytes for a wallet.
 */

import { PublicKey } from "@solana/web3.js";

import { failure, type PredictionFailure } from "../failure.ts";
import { budgetFor, claimBytes, tradeBytes, unitsFromSimulation, type OwnAccounts } from "./build.ts";
import { accountsExist, latestBlockhash, readGroup, readMarket, readTokenBalances, simulate } from "./chain.server.ts";
import { checkPersonTransaction } from "./check.ts";
import { MAX_UNITS, PM_AMM_RISK, UNITS_FALLBACK } from "./constants.ts";
import { effectsOf, judgeEffects, type Balances } from "./effects.ts";
import { ata, cascadeFor, daoFeeAccount, marketKeys, marketKeysHold, marketPhase, winner, type MarketState } from "./market.ts";
import { estimateBuy, estimateSell, feeOf, feeSplit, leastOf, poolNow } from "./math.ts";

export type Result<T> = Readonly<{ ok: true; value: T }> | PredictionFailure;

/** The slippage a ticket uses when the person names none, basis points. The person may set any other. */
export const DEFAULT_SLIPPAGE_BPS = 100;

export type TradeRequest = Readonly<{
  owner: string;
  market: string;
  kind: "buy" | "sell";
  side: "yes" | "no";
  /** Raw units: collateral on a buy, outcome tokens on a sell. */
  amount: bigint;
  slippageBps?: number;
}>;

export type PmAmmTicket = Readonly<{
  provider: "pm-amm";
  kind: "buy" | "sell" | "claim";
  side: "yes" | "no" | null;
  market: string;
  owner: string;
  /** The unsigned transaction, base64 — the exact bytes the wallet signs. */
  transaction: string;
  blockhash: string;
  lastValidBlockHeight: number;
  /** Raw amounts as decimal strings. */
  amountIn: string;
  /** What the simulation paid out on mainnet just now. */
  expectedOut: string;
  /** The least the bytes accept (the person's slippage applied). */
  leastOut: string;
  /** The program's 2 % fee on the collateral leg, and its split. */
  fee: string;
  feeSplit: Readonly<{ protocol: string; creator: string }>;
  /** Whether the simulation paid the fee to the protocol and the creator exactly as split. */
  feeProven: boolean;
  /** The price of «Yes» now and after the trade, 0–1; null on a claim. */
  yesNow: number | null;
  yesAfter: number | null;
  units: number;
  /** The protocol's risk, one line, beside the button. */
  risk: typeof PM_AMM_RISK;
}>;

const toB64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

export function validWallet(address: string): boolean {
  try {
    return PublicKey.isOnCurve(new PublicKey(address).toBytes());
  } catch {
    return false;
  }
}

/** The program's or the token program's refusal, in the words the person reads. */
export function simulationRefusal(logs: readonly string[], error: string | null): PredictionFailure {
  const text = logs.join("\n");
  const code = /Error Code: (\w+)/.exec(text)?.[1] ?? null;
  if (/insufficient funds|InsufficientBalance/i.test(text)) return failure("ORDER_REFUSED", "Not enough balance for this amount.");
  if (/insufficient lamports|InsufficientFundsForRent|AccountNotFound/i.test(text) || error?.includes("AccountNotFound")) return failure("ORDER_REFUSED", "Not enough SOL for the network fee.");
  if (code === "SlippageExceeded" || code === "InsufficientOutput") return failure("QUOTE_EXPIRED", "The price moved; ask for a fresh ticket.");
  if (code === "MarketExpired" || code === "MarketAlreadyResolved") return failure("ORDER_REFUSED", "The market no longer trades.");
  if (code === "InsufficientVault") return failure("ORDER_REFUSED", "The market cannot take a trade this large.");
  if (code === "MarketNotResolved") return failure("ORDER_REFUSED", "The market has no result yet.");
  return failure("QUOTE_UNAVAILABLE", code ? `The market refused: ${code}.` : "The market refused this trade.");
}

type Watch = Readonly<{ addresses: readonly string[]; read: (values: readonly (bigint | null)[]) => Balances }>;

function watchFor(owner: string, market: MarketState): Watch {
  const keys = marketKeys(market.address);
  const creatorIsOwner = owner === market.authority;
  const addresses = [ata(market.collateralMint, owner), ata(keys.yesMint, owner), ata(keys.noMint, owner), daoFeeAccount(market.collateralMint), ...(creatorIsOwner ? [] : [ata(market.collateralMint, market.authority, true)])];
  return {
    addresses,
    read: (v) => ({ collateral: v[0] ?? null, yes: v[1] ?? null, no: v[2] ?? null, dao: v[3] ?? null, creator: creatorIsOwner ? null : (v[4] ?? null) }),
  };
}

async function ownAccounts(owner: string, market: MarketState): Promise<OwnAccounts> {
  const keys = marketKeys(market.address);
  const [collateral, yes, no] = await accountsExist([ata(market.collateralMint, owner), ata(keys.yesMint, owner), ata(keys.noMint, owner)]);
  return { collateral: Boolean(collateral), yes: Boolean(yes), no: Boolean(no) };
}

async function tradeable(address: string, nowSeconds: number): Promise<Result<MarketState>> {
  let market: MarketState | null;
  try {
    market = await readMarket(address);
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "The market is unavailable right now.");
  }
  if (!market || !marketKeysHold(market)) return failure("NOT_FOUND", "No such market.");
  const phase = marketPhase(market, nowSeconds);
  if (phase !== "open") return failure("ORDER_REFUSED", phase === "empty" ? "The market has no liquidity yet." : "The market no longer trades.");
  return { ok: true, value: market };
}

/** A buy or a sell: exact bytes, checked and simulated on mainnet. */
export async function tradeTicket(request: TradeRequest, nowSeconds = Math.floor(Date.now() / 1000)): Promise<Result<PmAmmTicket>> {
  if (!validWallet(request.owner)) return failure("VALIDATION_ERROR", "A wallet address is required.");
  if (request.amount <= 0n) return failure("VALIDATION_ERROR", "Enter an amount.");
  const slippage = request.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  if (!Number.isFinite(slippage) || slippage < 0 || slippage > 10_000) return failure("VALIDATION_ERROR", "Slippage is 0–100 %.");
  const read = await tradeable(request.market, nowSeconds);
  if (!read.ok) return read;
  const market = read.value;
  const pool = poolNow(market, nowSeconds);
  const estimate = pool ? (request.kind === "buy" ? estimateBuy(pool, request.side, request.amount) : estimateSell(pool, request.side, request.amount)) : null;

  try {
    const [exist, { blockhash, lastValidBlockHeight }] = await Promise.all([ownAccounts(request.owner, market), latestBlockhash()]);
    const watch = watchFor(request.owner, market);
    const before = watch.read(await readTokenBalances(watch.addresses));
    const build = (minOutput: bigint, units: number) =>
      tradeBytes({ owner: request.owner, market, kind: request.kind, side: request.side, amountIn: request.amount, minOutput, exist, blockhash, budget: budgetFor(units) });

    /* 1 — what the program pays out for these exact accounts and amount, now. */
    const draft = await simulate(build(1n, MAX_UNITS), watch.addresses);
    if (!draft.ok) return simulationRefusal(draft.logs, draft.error);
    const drafted = effectsOf(before, watch.read(draft.balances));
    const paid = request.kind === "buy" ? (request.side === "yes" ? drafted.yes : drafted.no) : drafted.collateral;
    if (paid <= 0n) return failure("QUOTE_UNAVAILABLE", "The market pays nothing for this amount.");

    /* 2 — the final bytes: the person's least, the measured units. */
    const least = [leastOf(paid, slippage), 1n].reduce((a, b) => (a > b ? a : b));
    const units = unitsFromSimulation(draft.unitsConsumed, UNITS_FALLBACK.swap);
    const bytes = build(least, units);
    const checked = checkPersonTransaction(bytes, { kind: request.kind, owner: request.owner, market, side: request.side, amountIn: request.amount, leastOut: least });
    if (!checked.ok) return failure("ORDER_REFUSED", `The ticket failed its own check (${checked.reason}).`);

    const final = await simulate(bytes, watch.addresses);
    if (!final.ok) return simulationRefusal(final.logs, final.error);
    const effects = effectsOf(before, watch.read(final.balances));
    const creatorHalf = request.owner === market.authority ? feeSplit(feeOf(request.amount)).creator : 0n;
    const feeFromSim = effects.fee.protocol + effects.fee.creator;
    const fee = request.kind === "buy" ? feeOf(request.amount) : feeOf(effects.collateral + feeFromSim);
    const verdict = judgeEffects(
      effects,
      request.kind === "buy"
        ? { kind: "buy", side: request.side, amountIn: request.amount, leastOut: least, keeps: creatorHalf }
        : { kind: "sell", side: request.side, amountIn: request.amount, leastOut: least },
      request.owner === market.authority ? null : fee,
    );
    if (!verdict.ok) return failure("ORDER_REFUSED", `The simulation disagrees with the ticket: ${verdict.detail}.`);
    const split = feeSplit(fee);
    return {
      ok: true,
      value: {
        provider: "pm-amm",
        kind: request.kind,
        side: request.side,
        market: market.address,
        owner: request.owner,
        transaction: toB64(bytes),
        blockhash,
        lastValidBlockHeight,
        amountIn: request.amount.toString(),
        expectedOut: verdict.received.toString(),
        leastOut: least.toString(),
        fee: fee.toString(),
        feeSplit: { protocol: split.protocol.toString(), creator: split.creator.toString() },
        feeProven: verdict.feeProven,
        yesNow: pool?.yes ?? null,
        yesAfter: estimate?.yesAfter ?? null,
        units,
        risk: PM_AMM_RISK,
      },
    };
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "The market is unavailable right now.");
  }
}

/**
 * After the result: the person's winning tokens paid out, the losing ones burned, the emptied accounts closed. An
 * outcome of a resolved group has its result only once someone cascades it (`resolve_group_leg`, which anyone may
 * send): when no one has, the claim sends the cascade first, in the same transaction.
 */
export async function claimTicket(owner: string, address: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<Result<PmAmmTicket>> {
  if (!validWallet(owner)) return failure("VALIDATION_ERROR", "A wallet address is required.");
  let market: MarketState | null;
  try {
    market = await readMarket(address);
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "The market is unavailable right now.");
  }
  if (!market || !marketKeysHold(market)) return failure("NOT_FOUND", "No such market.");
  let cascade: ReturnType<typeof cascadeFor> = null;
  if (!market.resolved && market.group) {
    try {
      cascade = cascadeFor(market, await readGroup(market.group), nowSeconds);
    } catch {
      return failure("PROVIDER_UNAVAILABLE", "The market is unavailable right now.");
    }
  }
  const side = winner(market) ?? cascade?.side ?? null;
  if (!side) return failure("ORDER_REFUSED", "The market has no result yet.");
  const first = cascade ? { group: cascade.group, leg: cascade.leg } : null;
  try {
    const watch = watchFor(owner, market);
    const before = watch.read(await readTokenBalances(watch.addresses));
    const winning = (side === "yes" ? before.yes : before.no) ?? 0n;
    const losing = (side === "yes" ? before.no : before.yes) ?? 0n;
    if (winning === 0n && losing === 0n) return failure("ORDER_REFUSED", "Nothing to claim on this market.");
    const [exist, { blockhash, lastValidBlockHeight }] = await Promise.all([ownAccounts(owner, market), latestBlockhash()]);
    const draft = await simulate(claimBytes(owner, market, exist, blockhash, budgetFor(MAX_UNITS), first), watch.addresses);
    if (!draft.ok) return simulationRefusal(draft.logs, draft.error);
    const units = unitsFromSimulation(draft.unitsConsumed, UNITS_FALLBACK.claim);
    const bytes = claimBytes(owner, market, exist, blockhash, budgetFor(units), first);
    const checked = checkPersonTransaction(bytes, { kind: "claim", owner, market, cascade: cascade?.leg ?? null });
    if (!checked.ok) return failure("ORDER_REFUSED", `The ticket failed its own check (${checked.reason}).`);
    const final = await simulate(bytes, watch.addresses);
    if (!final.ok) return simulationRefusal(final.logs, final.error);
    const verdict = judgeEffects(effectsOf(before, watch.read(final.balances)), { kind: "claim", winning }, null);
    if (!verdict.ok) return failure("ORDER_REFUSED", `The simulation disagrees with the ticket: ${verdict.detail}.`);
    return {
      ok: true,
      value: {
        provider: "pm-amm",
        kind: "claim",
        side,
        market: market.address,
        owner,
        transaction: toB64(bytes),
        blockhash,
        lastValidBlockHeight,
        amountIn: "0",
        expectedOut: verdict.received.toString(),
        leastOut: verdict.received.toString(),
        fee: "0",
        feeSplit: { protocol: "0", creator: "0" },
        feeProven: false,
        yesNow: null,
        yesAfter: null,
        units,
        risk: PM_AMM_RISK,
      },
    };
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "The market is unavailable right now.");
  }
}
