/**
 * The order actions of «Ф'ючерси»: a Review that checks the wallet may act, plans the order from Phoenix's own
 * facts, builds it with Phoenix's SDK, checks every instruction against the plan, simulates it on the chain as it stands
 * and seals the bytes in a ticket; and a relay that sends the wallet's signed bytes — those and no others — once, and
 * reads what they filled. The collateral's flow (`collateral-actions.ts`) for an order.
 *
 * What a Review shows comes from the chain, not from a formula: the same simulation, with Phoenix's own view program
 * (Hawkeye, SDK `hawkeye.ts`) read after the order's instructions, gives the account's margin, the position, the price
 * at which Phoenix liquidates it and the funding rate as the program itself counts them — once without the order (the
 * «before») and once after it. A market order that the book would not fill in full within its tolerance is refused
 * here, not on the chain. The person's wallet signs; the server holds no key at all.
 */

import { decodeHawkeyeReturnData, type HawkeyeAssetReturn, type HawkeyeFundingReturn, type HawkeyeLiquidationPriceReturn, type HawkeyeMarginReturn } from "@ellipsis-labs/rise";
import { ComputeBudgetProgram, PublicKey, Transaction, type Connection, type TransactionInstruction } from "@solana/web3.js";

import { networkFeeOf, redacted, signatureStates } from "../liquidity/studio/actions.ts";
import { BLOCKHASH_LIFE_BLOCKS, BLOCKHASH_LIFE_MS, BLOCKHASH_SUBMIT_MARGIN_MS, readBlockhashLife, signableWindowMs, web3ChainReader, type ChainReader } from "../solana/blockhash-life.ts";
import { buildV1Wire, setLoadedAccountsDataSizeLimit, viewOfWire, type TxView, type V1Limits } from "../solana/v1-tx.ts";

import { loadedDataLimit, PRIORITY_MICRO_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS, tokenAmountOf } from "./collateral-actions.ts";
import { sendSigned } from "./send.ts";
import { admitCollateral, checkSignedBatch, collateralCallsOnly, collateralDigest, ownAta, PHOENIX_PROGRAM, PHOENIX_USD_MINT, traderAccountOf, USDC_MINT, web3Instruction, type KitInstruction } from "./collateral.ts";
import { MAX_SCALE_TXS, SCALE_CHUNK_LEGACY_DIRECT, SCALE_CHUNK_LEGACY_FLIGHT, SCALE_CHUNK_V1 } from "./scale.ts";
import {
  addsRisk,
  admitDelegate,
  admitOrders,
  bestPriceOf,
  bookFill,
  builderFeeUsd,
  builderOf,
  conditionalOrdersOf,
  FLIGHT_PROGRAM,
  fundingOf,
  issueOrderTicket,
  legsSideOk,
  leverageOf,
  LIMIT_FAR_BPS,
  MIN_ORDER_NOTIONAL_USD,
  notionalMicroOf,
  orderCallsOnly,
  orderTicketKeyConfigured,
  parseOrderRequest,
  perpFeeUsd,
  planOrder,
  priceImpactPercent,
  readOrderTicket,
  ticksFromUsd,
  tifMakerOnly,
  tifTakesPart,
  unitsTextFromLots,
  usdFromTicks,
  worstPriceUsd,
  type BookLevels,
  type ConditionalFacts,
  type Env,
  type OrderRelay,
  type OrderRequest,
  type OrderReview,
  type PerpAfter,
  type PerpFill,
  type PerpSide,
  type PerpUnits,
  type PlanStep,
  type PositionFacts,
  type RestingFacts,
  type ScaleReviewSummary,
  type ScaleRungView,
} from "./orders.ts";

export type ActionFailure = Readonly<{ ok: false; status: number; code: string; reason: string }>;
const failure = (status: number, code: string, reason: string): ActionFailure => ({ ok: false, status, code, reason });

/** One market as Phoenix's market list and stats give it: what an order needs to be built and shown. */
export type MarketFacts = Readonly<{
  symbol: string;
  assetId: number;
  units: PerpUnits;
  orderbook: string;
  spline: string;
  /** Fractions of the notional: 0.00035 is 3.5 bps. */
  takerRate: number | null;
  makerRate: number | null;
  markUsd: number | null;
  indexUsd: number | null;
  status: "active" | "gated";
  isolatedOnly: boolean;
  fundingIntervalSeconds: number | null;
}>;

/** The wallet's trader account as Phoenix's trader state reads it, on one market, subaccount 0. */
export type TraderFacts =
  | Readonly<{ found: false }>
  | Readonly<{
      found: true;
      /** Phoenix lets the account take more risk now (`riskIncreasingTrade.immediate`), and take risk away (`riskReducingTrade`). */
      canAddRisk: boolean;
      canReduceRisk: boolean;
      position: PositionFacts | null;
      orders: readonly RestingFacts[];
      /** Every order resting in this market's book, the ones a TP/SL placed among them: «cancel all»'s scope. */
      resting?: readonly RestingFacts[];
      /** The position's conditional orders: what a cancel of one of them names. */
      conditionals?: readonly ConditionalFacts[];
    }>;

export type HawkeyeViews = Readonly<{ margin: KitInstruction; asset: KitInstruction; liquidation: KitInstruction; funding: KitInstruction }>;

export type OrderDeps = Readonly<{
  env: Env;
  /** The endpoints in the order they are tried; the relay sends through the first. */
  connections: readonly Connection[];
  readMarket: (symbol: string) => Promise<MarketFacts | null>;
  readTrader: (owner: string, symbol: string) => Promise<TraderFacts | null>;
  /**
   * Phoenix's book of one market, uncut by the execution band: the Review's price impact and the refusal of a
   * post-only order that would cross. A book that does not answer leaves the impact unknown, never made up.
   */
  readBook: (symbol: string) => Promise<BookLevels | null>;
  /** Phoenix's SDK: one instruction per step, the routed ones through the builder when one is given. */
  build: (owner: string, symbol: string, steps: readonly PlanStep[], builder: string | null, signer?: string | null) => Promise<readonly KitInstruction[]>;
  /**
   * The trader account's position authority as the chain holds it: the wallet itself when none is named,
   * the delegate when one is; null when the account is not Phoenix's or not there. A delegate's order is built only
   * when this names exactly the delegate that asks.
   */
  readPositionAuthority?: (owner: string, connection: Connection) => Promise<string | null>;
  /**
   * The trader account's swap lock as the chain holds it: a delegate's order that adds risk is built only on
   * an account no delegate can swap the collateral of; null — not read. An exit is never held by it and does not read it.
   */
  readSwapLocked?: (owner: string, connection: Connection) => Promise<boolean | null>;
  /** Phoenix's root authority from the same snapshot the SDK wraps a delegate's order with (its permission for Flight). */
  flightRoot?: () => Promise<string | null>;
  /** Phoenix's SDK: a deposit of the wallet's USDC into its own account (Ember, then Phoenix) — the margin an order brings. */
  buildDeposit?: (owner: string, amountMicro: bigint) => Promise<readonly KitInstruction[]>;
  /** Phoenix's view program's instructions for this wallet on this market (SDK `buildHawkeyeView*`). */
  views: (owner: string, symbol: string) => Promise<HawkeyeViews>;
  /** The builder's registered fee in bps as the chain holds it; null when it is not active or not readable. */
  builderBps: (builder: string, connection: Connection) => Promise<number | null>;
  /**
   * Phoenix's record of what a landed signature filled; null when Phoenix did not answer. `symbol` — the order's own
   * market, so its facts are read beside the record rather than after it.
   */
  readFills: (owner: string, signature: string, symbol?: string) => Promise<readonly PerpFill[] | null>;
  now?: () => number;
  relayMs?: number;
  callMs?: number;
  pollMs?: number;
  /** The pause before the same bytes go again after a refusal for the rate (tests hand in their own). */
  sleep?: (ms: number) => Promise<void>;
  chainReader?: (connection: Connection) => ChainReader;
}>;

const UNIT_ROOM = 1.2;
const MAX_UNITS = 1_400_000;
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const LOADED_MAX = 64 * 1024 * 1024;
const CALL_MS = 8_000;
const RELAY_MS = 40_000;
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The endpoint did not answer in time.")), Math.max(1, ms));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function onFirstAnswering<T>(connections: readonly Connection[], run: (connection: Connection) => Promise<T>): Promise<Readonly<{ value: T; connection: Connection }>> {
  let last: unknown = new Error("No Solana endpoint is configured.");
  for (const connection of connections) {
    try {
      return { value: await run(connection), connection };
    } catch (error) {
      if (error instanceof Refusal) throw error;
      last = error;
    }
  }
  throw last;
}

/* ------------------------------------------------------------ simulation */

type RpcRequest = (method: string, args: unknown[]) => Promise<{ result?: { value?: Record<string, unknown> } & Record<string, unknown>; error?: { message?: string } }>;
type Simulated = Readonly<{ err: unknown; logs: readonly string[] | null; unitsConsumed: number | null; loadedAccountsDataSize: number | null; returnData: Buffer | null; lamports: readonly (bigint | null)[] }>;

/**
 * A simulation of base64 wire bytes through the endpoint's own JSON-RPC (web3.js 1.98 cannot carry v1, the endpoint
 * can), with the program's return data — Hawkeye's answer — and the lamports the named accounts hold after it.
 */
async function simulateWire(connection: Connection, wireBase64: string, watched: readonly string[] = [], replaceBlockhash = false): Promise<Simulated> {
  const request = (connection as unknown as { _rpcRequest: RpcRequest })._rpcRequest;
  const answer = await request.call(connection, "simulateTransaction", [
    wireBase64,
    { encoding: "base64", sigVerify: false, commitment: "confirmed", ...(replaceBlockhash ? { replaceRecentBlockhash: true } : {}), ...(watched.length ? { accounts: { addresses: watched, encoding: "base64" } } : {}) },
  ]);
  if (answer.error || !answer.result?.value) throw new Error(`simulateTransaction: ${answer.error?.message ?? "no answer"}`);
  const value = answer.result.value;
  const returned = value.returnData as { data?: [string, string] } | null | undefined;
  const accounts = (value.accounts as (Readonly<{ lamports?: number }> | null)[] | undefined) ?? [];
  return {
    err: value.err ?? null,
    logs: (value.logs as string[] | null | undefined) ?? null,
    unitsConsumed: typeof value.unitsConsumed === "number" ? value.unitsConsumed : null,
    loadedAccountsDataSize: typeof value.loadedAccountsDataSize === "number" ? value.loadedAccountsDataSize : null,
    returnData: returned?.data?.[0] ? Buffer.from(returned.data[0], "base64") : null,
    lamports: watched.map((_, index) => (typeof accounts[index]?.lamports === "number" ? BigInt(accounts[index]!.lamports!) : null)),
  };
}

const legacyWire = (owner: string, blockhash: string, lastValidBlockHeight: number, instructions: readonly TransactionInstruction[]) =>
  new Transaction({ feePayer: new PublicKey(owner), blockhash, lastValidBlockHeight }).add(...instructions).serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");

/** Hawkeye's answer to one view, run after `before` (the order's instructions, or none); null when it did not answer. */
async function viewAfter(connection: Connection, owner: string, blockhash: string, before: readonly KitInstruction[], view: KitInstruction): Promise<ReturnType<typeof decodeHawkeyeReturnData> | null> {
  /* The view rides after the order: legacy bytes as before; where margin, an order and its TP/SL with the view outgrow
     1,232 bytes, the same instructions as v1 bytes — only simulated here, never signed. */
  let wire: string;
  try {
    wire = legacyWire(owner, blockhash, 0, [ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_UNITS }), ...before.map(web3Instruction), web3Instruction(view)]);
  } catch {
    wire = buildV1Wire({ owner, instructions: [...before, view], blockhash, lastValidBlockHeight: 0, limits: { computeUnitLimit: MAX_UNITS, loadedAccountsDataSizeLimit: LOADED_MAX, priorityFeeLamports: 0n } });
  }
  const simulated = await within(simulateWire(connection, wire, [], true), CALL_MS);
  if (simulated.err || !simulated.returnData) return null;
  try {
    return decodeHawkeyeReturnData(Uint8Array.from(simulated.returnData));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------- Hawkeye → page */

const QUOTE = 1_000_000;

/** The position's signed size in the asset, from Hawkeye's lots. */
const positionUnitsOf = (asset: HawkeyeAssetReturn | null, units: PerpUnits): string => (asset ? unitsTextFromLots(asset.baseLots, units.baseLotsDecimals) : "0");

/**
 * The account after an order, from Phoenix's view program: the margin's collateral and value, the position on this
 * market and where Phoenix liquidates it. `before` is the same views without the order, for what the order changes.
 */
export function afterFromHawkeye(
  views: Readonly<{ margin: HawkeyeMarginReturn | null; asset: HawkeyeAssetReturn | null; liquidation: HawkeyeLiquidationPriceReturn | null }>,
  before: HawkeyeMarginReturn | null,
  units: PerpUnits,
): PerpAfter {
  const { margin, asset, liquidation } = views;
  const collateral = margin ? Number(margin.collateralQuoteLots) / QUOTE : null;
  const value = margin ? Number(margin.effectiveCollateralQuoteLots) / QUOTE : null;
  const positionValue = asset ? Number(asset.positionValueQuoteLots) / QUOTE : null;
  const found = liquidation?.status.label === "found" && liquidation.liquidationPriceTicks > 0n;
  const flat = !asset || asset.baseLots === 0n;
  return {
    positionUnits: positionUnitsOf(asset, units),
    entryUsd: asset && !flat && asset.entryPriceQuoteLotsPerBaseLot > 0n ? (Number(asset.entryPriceQuoteLotsPerBaseLot) / QUOTE) * 10 ** units.baseLotsDecimals : null,
    positionValueUsd: flat ? 0 : positionValue,
    liquidationUsd: found ? usdFromTicks(liquidation!.liquidationPriceTicks, units) : null,
    liquidationStatus: liquidation?.status.label ?? "unknown",
    leverage: flat ? null : leverageOf(positionValue, value),
    collateralUsd: collateral,
    accountValueUsd: value,
    collateralChangeUsd: collateral !== null && before ? collateral - Number(before.collateralQuoteLots) / QUOTE : null,
    freeCollateralUsd: margin ? Number(margin.freeCollateralQuoteLots) / QUOTE : null,
    initialMarginUsd: margin ? Number(margin.initialMarginQuoteLots) / QUOTE : null,
    riskTier: margin && margin.riskTier.label !== "unknown" ? margin.riskTier.label : null,
  };
}

const asMargin = (value: unknown): HawkeyeMarginReturn | null => ((value as { kind?: string } | null)?.kind === "view_margin" ? (value as HawkeyeMarginReturn) : null);
const asAsset = (value: unknown): HawkeyeAssetReturn | null => ((value as { kind?: string } | null)?.kind === "view_margin_for_asset" ? (value as HawkeyeAssetReturn) : null);
const asLiquidation = (value: unknown): HawkeyeLiquidationPriceReturn | null => ((value as { kind?: string } | null)?.kind === "view_liquidation_price" ? (value as HawkeyeLiquidationPriceReturn) : null);
const asFunding = (value: unknown): HawkeyeFundingReturn | null => ((value as { kind?: string } | null)?.kind === "view_funding" ? (value as HawkeyeFundingReturn) : null);

/* ----------------------------------------------------------------- build */

type Built = Readonly<{
  wire: string;
  view: TxView;
  networkFeeLamports: bigint;
  rentLamports: bigint;
  lastValidBlockHeight: number;
  before: Readonly<{ margin: HawkeyeMarginReturn | null; asset: HawkeyeAssetReturn | null; liquidation: HawkeyeLiquidationPriceReturn | null }> | null;
  after: Readonly<{ margin: HawkeyeMarginReturn | null; asset: HawkeyeAssetReturn | null; liquidation: HawkeyeLiquidationPriceReturn | null; funding: HawkeyeFundingReturn | null }> | null;
}>;

/** One endpoint's build: the transaction with its limits, simulated twice, and Phoenix's views before and after it. */
async function buildOn(
  connection: Connection,
  request: OrderRequest,
  kit: readonly KitInstruction[],
  views: HawkeyeViews | null,
  opensConditional: boolean,
  /* The blockhash, asked of this same endpoint while the order was being planned and built. */
  latestRead: Promise<Readonly<{ blockhash: string; lastValidBlockHeight: number }>>,
): Promise<Built> {
  const owner = request.owner;
  /* Who pays the network and signs: the wallet, or its delegate — the views are run on the same payer. */
  const payer = request.signer ?? owner;
  const depositMicro = request.kind === "open" ? request.depositMicro : 0n;
  /* The margin the order brings: the wallet holds it, and its Phoenix dollar account is opened on its rent if it is not there. */
  let depositRent = 0n;
  if (depositMicro > 0n) {
    const [usdc, phoenixUsd] = await within(connection.getMultipleAccountsInfo([new PublicKey(ownAta(owner, USDC_MINT)), new PublicKey(ownAta(owner, PHOENIX_USD_MINT))], "confirmed"), CALL_MS);
    if (tokenAmountOf(usdc?.data) < depositMicro) throw new Refusal(422, "INSUFFICIENT_USDC", "The wallet holds less USDC than the margin the order brings.");
    depositRent = phoenixUsd ? 0n : TOKEN_ACCOUNT_RENT_LAMPORTS;
  }
  /* The TP/SL account this order opens, when it opens one: its lamports after the run are the rent the wallet pays. */
  const watched = opensConditional ? [conditionalOrdersOf(traderAccountOf(owner))] : [];
  const instructions = kit.map(web3Instruction);
  const latest = await latestRead;
  const v1 = request.format === "v1";
  const v1Wire = (limits: V1Limits) => buildV1Wire({ owner: payer, instructions: kit, blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight, limits });
  let draftWire: string;
  try {
    draftWire = v1
      ? v1Wire({ computeUnitLimit: MAX_UNITS, loadedAccountsDataSizeLimit: LOADED_MAX, priorityFeeLamports: 0n })
      : legacyWire(payer, latest.blockhash, latest.lastValidBlockHeight, [ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_UNITS }), ...instructions]);
  } catch (error) {
    /* A legacy transaction holds 1,232 bytes: margin, an order and its TP/SL together may not fit — the margin goes first, apart. */
    /* Over a format's size — legacy's 1,232 bytes or v1's 4,096: the margin goes first, apart. Anything else is not the size's. */
    if (depositMicro > 0n && (!v1 || /too large|exceed|size/i.test(String((error as Error)?.message)))) throw new Refusal(422, "TOO_LARGE", "The margin and the order do not fit in one transaction this wallet signs.");
    throw error;
  }
  const simulated = await within(simulateWire(connection, draftWire), CALL_MS);
  /* A wallet with no SOL cannot pay the network: the chain names its account not found, or the fee unpaid. */
  /* The payer itself short: no SOL for the fee, or the fee would take it under its rent floor (account 0 is the payer). */
  const payerShort = simulated.err === "AccountNotFound" || simulated.err === "InsufficientFundsForFee" || (simulated.err as { InsufficientFundsForRent?: { account_index?: number } } | null)?.InsufficientFundsForRent?.account_index === 0;
  if (payerShort) {
    throw request.signer ? new Refusal(422, "DELEGATE_NEEDS_SOL", "The delegate has no SOL left for the network fee.") : new Refusal(422, "NEEDS_SOL", "The wallet has no SOL for the network fee.");
  }
  if (simulated.err) {
    console.warn(`phoenix orders: ${request.kind} simulation refused — ${JSON.stringify(simulated.err).slice(0, 160)}; ${refusalLines(simulated.logs)}`);
    /* A delegate short of the rent of the TP/SL account it opens: the system program's own refusal, said as that. */
    if (request.signer && (simulated.logs ?? []).some((line) => /insufficient lamports/i.test(line))) throw new Refusal(422, "DELEGATE_NEEDS_SOL", "The delegate has too little SOL for this order.");
    throw phoenixRefusal(simulated.err, simulated.logs, Boolean(request.signer));
  }
  const units = Math.min(MAX_UNITS, Math.ceil((simulated.unitsConsumed ?? 200_000) * UNIT_ROOM) + 10_000);
  const loaded = loadedDataLimit(simulated.loadedAccountsDataSize);
  const priorityLamports = (BigInt(units) * BigInt(PRIORITY_MICRO_LAMPORTS) + 999_999n) / 1_000_000n;
  let wire: string;
  try {
    wire = v1
      ? v1Wire({ computeUnitLimit: units, loadedAccountsDataSizeLimit: loaded, priorityFeeLamports: priorityLamports })
      : legacyWire(payer, latest.blockhash, latest.lastValidBlockHeight, [
          ComputeBudgetProgram.setComputeUnitLimit({ units }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
          setLoadedAccountsDataSizeLimit(loaded),
          ...instructions,
        ]);
  } catch (error) {
    /* Over a format's size — legacy's 1,232 bytes or v1's 4,096: the margin goes first, apart. Anything else is not the size's. */
    if (depositMicro > 0n && (!v1 || /too large|exceed|size/i.test(String((error as Error)?.message)))) throw new Refusal(422, "TOO_LARGE", "The margin and the order do not fit in one transaction this wallet signs.");
    throw error;
  }
  const networkFeeLamports = v1 ? 5_000n + priorityLamports : networkFeeOf(wire);
  /* The bytes the wallet will see, with every limit set, run once more; Phoenix's views beside them. */
  const at = (view: KitInstruction, before: readonly KitInstruction[]) => viewAfter(connection, payer, latest.blockhash, before, view).catch(() => null);
  const [finalRun, marginBefore, assetBefore, liquidationBefore, marginAfter, assetAfter, liquidationAfter, funding] = await Promise.all([
    within(simulateWire(connection, wire, watched), CALL_MS),
    views ? at(views.margin, []) : null,
    views ? at(views.asset, []) : null,
    views ? at(views.liquidation, []) : null,
    views ? at(views.margin, kit) : null,
    views ? at(views.asset, kit) : null,
    views ? at(views.liquidation, kit) : null,
    views ? at(views.funding, kit) : null,
  ]);
  if (finalRun.err) {
    console.warn(`phoenix orders: ${request.kind} final simulation refused — ${JSON.stringify(finalRun.err).slice(0, 160)}; ${refusalLines(finalRun.logs)}`);
    throw phoenixRefusal(finalRun.err, finalRun.logs, Boolean(request.signer));
  }
  /* An account this order opens and the simulation did not show is not one to show a person. */
  const rent = opensConditional ? finalRun.lamports[0] : 0n;
  if (rent === null || rent === undefined) throw new Error("The simulation did not show the TP/SL account it opens.");
  return {
    wire,
    view: viewOfWire(wire),
    networkFeeLamports,
    rentLamports: rent + depositRent,
    lastValidBlockHeight: latest.lastValidBlockHeight,
    before: views ? { margin: asMargin(marginBefore), asset: asAsset(assetBefore), liquidation: asLiquidation(liquidationBefore) } : null,
    after: views ? { margin: asMargin(marginAfter), asset: asAsset(assetAfter), liquidation: asLiquidation(liquidationAfter), funding: asFunding(funding) } : null,
  };
}

/**
 * The built transaction in two halves: the first `count` instructions past the compute budget — the margin's deposit —
 * and the rest with the budget — the order. Each half keeps the payer and lifetime, so each rule reads it whole.
 */
export function splitDeposit(view: TxView, count: number): Readonly<{ deposit: TxView; order: TxView }> {
  const budget = view.instructions.filter((instruction) => instruction.programId === COMPUTE_BUDGET);
  const rest = view.instructions.filter((instruction) => instruction.programId !== COMPUTE_BUDGET);
  return { deposit: { ...view, instructions: rest.slice(0, count) }, order: { ...view, instructions: [...budget, ...rest.slice(count)] } };
}

/* ----------------------------------------------------------------- review */

const sideBuys = (request: OrderRequest, held: PerpSide | null): boolean =>
  request.kind === "open"
    ? request.side === "long"
    : request.kind === "scale"
      ? (request.side === "long") !== request.reduceOnly
      : held === "short";

type ScaleChunkBuilt = Readonly<{
  wire: string;
  view: TxView;
  steps: readonly PlanStep[];
  depositCount: number;
  units: number;
  loaded: number;
  priorityLamports: bigint;
  networkFeeLamports: bigint;
  rentLamports: bigint;
  lastValidBlockHeight: number;
}>;

const isCuExceeded = (err: unknown, logs: readonly string[] | null): boolean =>
  /ComputationalBudgetExceeded|exceeded CUs meter/i.test(`${JSON.stringify(err ?? "")} ${(logs ?? []).join(" ")}`);

/**
 * Packs a scale ladder's instructions into the fewest valid Solana transactions (respecting both wire-byte limits and
 * the 1.4M CU compute budget), simulates every transaction on-chain, and reads Hawkeye before/after views.
 */
async function buildScaleOn(
  connection: Connection,
  request: Extract<OrderRequest, { kind: "scale" }>,
  depositKit: readonly KitInstruction[],
  orderKit: readonly KitInstruction[],
  steps: readonly PlanStep[],
  units: PerpUnits,
  views: HawkeyeViews,
  builder: string | null,
  latestRead: Promise<Readonly<{ blockhash: string; lastValidBlockHeight: number }>>,
): Promise<Readonly<{ chunks: readonly ScaleChunkBuilt[]; before: Built["before"]; after: Built["after"]; lastValidBlockHeight: number; partialAfter: boolean }>> {
  const owner = request.owner;
  const payer = request.signer ?? owner;
  const depositMicro = request.depositMicro;
  let depositRent = 0n;
  if (depositMicro > 0n) {
    const [usdc, phoenixUsd] = await within(connection.getMultipleAccountsInfo([new PublicKey(ownAta(owner, USDC_MINT)), new PublicKey(ownAta(owner, PHOENIX_USD_MINT))], "confirmed"), CALL_MS);
    if (tokenAmountOf(usdc?.data) < depositMicro) throw new Refusal(422, "INSUFFICIENT_USDC", "The wallet holds less USDC than the margin the order brings.");
    depositRent = phoenixUsd ? 0n : TOKEN_ACCOUNT_RENT_LAMPORTS;
  }
  const packStartedAt = Date.now();
  let latest = await latestRead;
  const v1 = request.format === "v1";
  const maxPerChunk = v1 ? SCALE_CHUNK_V1 : builder ? SCALE_CHUNK_LEGACY_FLIGHT : SCALE_CHUNK_LEGACY_DIRECT;
  const maxWireBytes = v1 ? 4_096 : 1_232;

  const makeWire = (kit: readonly KitInstruction[], unitsCount: number, loaded: number, priorityLamports: bigint): string =>
    v1
      ? buildV1Wire({ owner: payer, instructions: kit, blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight, limits: { computeUnitLimit: unitsCount, loadedAccountsDataSizeLimit: loaded, priorityFeeLamports: priorityLamports } })
      : legacyWire(payer, latest.blockhash, latest.lastValidBlockHeight, [
          ComputeBudgetProgram.setComputeUnitLimit({ units: unitsCount }),
          ...(priorityLamports > 0n ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }), setLoadedAccountsDataSizeLimit(loaded)] : []),
          ...kit.map(web3Instruction),
        ]);

  const chunks: ScaleChunkBuilt[] = [];
  let cursor = 0;
  let depositLeft = depositKit;
  let effectiveMax = maxPerChunk;

  while (cursor < orderKit.length) {
    if (chunks.length >= MAX_SCALE_TXS) throw new Refusal(422, "TOO_LARGE", "Too many transactions for one approval; use fewer scale orders.");
    let take = Math.min(depositLeft.length > 0 ? maxPerChunk : effectiveMax, orderKit.length - cursor);
    let builtChunk: ScaleChunkBuilt | null = null;
    while (take >= 1) {
      const sliceKit = orderKit.slice(cursor, cursor + take);
      const sliceSteps = steps.slice(cursor, cursor + take);
      const fullKit = depositLeft.length > 0 ? [...depositLeft, ...sliceKit] : sliceKit;
      let draftWire: string;
      try {
        draftWire = makeWire(fullKit, MAX_UNITS, LOADED_MAX, 0n);
        if (Buffer.from(draftWire, "base64").length > maxWireBytes) throw new Error("too large");
      } catch (error) {
        if (take > 1) {
          take -= 1;
          continue;
        }
        if (depositLeft.length > 0) throw new Refusal(422, "TOO_LARGE", "The margin and the order do not fit in one transaction this wallet signs.");
        throw error;
      }
      let simulated = await within(simulateWire(connection, draftWire), CALL_MS);
      let usedShadow = false;
      if (simulated.err && chunks.length > 0 && depositKit.length > 0 && phoenixRefusalCode(simulated.err, simulated.logs) === "MARGIN_SHORT") {
        /* Chunk 0 brings the wallet margin on-chain before chunk k>0 is sent; verify chunk k succeeds once that deposit lands. */
        const shadowWire = buildV1Wire({
          owner: payer,
          instructions: [...depositKit, ...sliceKit],
          blockhash: latest.blockhash,
          lastValidBlockHeight: latest.lastValidBlockHeight,
          limits: { computeUnitLimit: MAX_UNITS, loadedAccountsDataSizeLimit: LOADED_MAX, priorityFeeLamports: 0n },
        });
        const shadow = await within(simulateWire(connection, shadowWire), CALL_MS);
        /* Propagate both shadow success AND shadow CU-exceeded so halving triggers instead of misreporting MARGIN_SHORT. */
        if (!shadow.err || isCuExceeded(shadow.err, shadow.logs)) {
          simulated = shadow;
          usedShadow = true;
        }
      }
      if (simulated.err && take > 1 && isCuExceeded(simulated.err, simulated.logs)) {
        take = take > 5 ? Math.floor(take / 2) : take - 1;
        continue;
      }
      const payerShort = simulated.err === "AccountNotFound" || simulated.err === "InsufficientFundsForFee" || (simulated.err as { InsufficientFundsForRent?: { account_index?: number } } | null)?.InsufficientFundsForRent?.account_index === 0;
      if (payerShort) {
        throw request.signer ? new Refusal(422, "DELEGATE_NEEDS_SOL", "The delegate has no SOL left for the network fee.") : new Refusal(422, "NEEDS_SOL", "The wallet has no SOL for the network fee.");
      }
      if (simulated.err) {
        console.warn(`phoenix orders: scale simulation refused — ${JSON.stringify(simulated.err).slice(0, 160)}; ${refusalLines(simulated.logs)}`);
        throw phoenixRefusal(simulated.err, simulated.logs, Boolean(request.signer));
      }
      const chunkUnits = Math.min(MAX_UNITS, Math.ceil((simulated.unitsConsumed ?? 200_000) * UNIT_ROOM) + 10_000);
      const loaded = loadedDataLimit(simulated.loadedAccountsDataSize);
      const priorityLamports = (BigInt(chunkUnits) * BigInt(PRIORITY_MICRO_LAMPORTS) + 999_999n) / 1_000_000n;
      let wire: string;
      try {
        wire = makeWire(fullKit, chunkUnits, loaded, priorityLamports);
        if (Buffer.from(wire, "base64").length > maxWireBytes) throw new Error("too large");
      } catch (error) {
        if (take > 1) {
          take -= 1;
          continue;
        }
        if (depositLeft.length > 0) throw new Refusal(422, "TOO_LARGE", "The margin and the order do not fit in one transaction this wallet signs.");
        throw error;
      }
      const finalRun = usedShadow
        ? await within(
            simulateWire(
              connection,
              buildV1Wire({
                owner: payer,
                instructions: [...depositKit, ...sliceKit],
                blockhash: latest.blockhash,
                lastValidBlockHeight: latest.lastValidBlockHeight,
                limits: { computeUnitLimit: Math.min(MAX_UNITS, chunkUnits + 120_000), loadedAccountsDataSizeLimit: loaded, priorityFeeLamports: priorityLamports },
              }),
            ),
            CALL_MS,
          )
        : await within(simulateWire(connection, wire), CALL_MS);
      if (finalRun.err) {
        if (take > 1 && isCuExceeded(finalRun.err, finalRun.logs)) {
          take = take > 5 ? Math.floor(take / 2) : take - 1;
          continue;
        }
        console.warn(`phoenix orders: scale final simulation refused — ${JSON.stringify(finalRun.err).slice(0, 160)}; ${refusalLines(finalRun.logs)}`);
        throw phoenixRefusal(finalRun.err, finalRun.logs, Boolean(request.signer));
      }
      const networkFeeLamports = v1 ? 5_000n + priorityLamports : networkFeeOf(wire);
      builtChunk = {
        wire,
        view: viewOfWire(wire),
        steps: sliceSteps,
        depositCount: depositLeft.length,
        units: chunkUnits,
        loaded,
        priorityLamports,
        networkFeeLamports,
        rentLamports: depositLeft.length > 0 ? depositRent : 0n,
        lastValidBlockHeight: latest.lastValidBlockHeight,
      };
      break;
    }
    if (!builtChunk) throw new Refusal(422, "TOO_LARGE", "The scale order does not fit a Solana transaction.");
    if (depositLeft.length === 0) effectiveMax = Math.min(effectiveMax, builtChunk.steps.length);
    chunks.push(builtChunk);
    cursor += builtChunk.steps.length;
    depositLeft = [];
  }

  /* Refresh blockhash across all built chunks if multi-chunk packing consumed >5s so signing window stays fresh. */
  if (chunks.length > 1 && Date.now() - packStartedAt > 5_000) {
    const fresh = await within(connection.getLatestBlockhash("confirmed"), CALL_MS).catch(() => null);
    if (fresh && fresh.blockhash !== latest.blockhash) {
      latest = fresh;
      let offset = 0;
      for (let i = 0; i < chunks.length; i += 1) {
        const ch = chunks[i]!;
        const sliceKit = orderKit.slice(offset, offset + ch.steps.length);
        const fullKit = ch.depositCount > 0 ? [...depositKit, ...sliceKit] : sliceKit;
        offset += ch.steps.length;
        const rebuiltWire = makeWire(fullKit, ch.units, ch.loaded, ch.priorityLamports);
        chunks[i] = {
          ...ch,
          wire: rebuiltWire,
          view: viewOfWire(rebuiltWire),
          networkFeeLamports: v1 ? 5_000n + ch.priorityLamports : networkFeeOf(rebuiltWire),
          lastValidBlockHeight: latest.lastValidBlockHeight,
        };
      }
    }
  }

  const allKit = [...depositKit, ...orderKit];
  let combinedVerified = chunks.length <= 1 || request.reduceOnly;
  if (!combinedVerified) {
    /* Verify the cumulative ladder's margin together (when it fits inside one v1 simulation) so chunk 2+ cannot surprise with MARGIN_SHORT. */
    try {
      const combinedWire = buildV1Wire({
        owner: payer,
        instructions: allKit,
        blockhash: latest.blockhash,
        lastValidBlockHeight: latest.lastValidBlockHeight,
        limits: { computeUnitLimit: MAX_UNITS, loadedAccountsDataSizeLimit: LOADED_MAX, priorityFeeLamports: 0n },
      });
      if (Buffer.from(combinedWire, "base64").length <= 4_096) {
        const combined = await within(simulateWire(connection, combinedWire), CALL_MS);
        if (!combined.err) {
          combinedVerified = true;
        } else if (!isCuExceeded(combined.err, combined.logs)) {
          console.warn(`phoenix orders: scale cumulative simulation refused — ${JSON.stringify(combined.err).slice(0, 160)}; ${refusalLines(combined.logs)}`);
          throw phoenixRefusal(combined.err, combined.logs, Boolean(request.signer));
        }
      }
    } catch (error) {
      if (error instanceof Refusal) throw error;
    }
  }
  const at = (view: KitInstruction, before: readonly KitInstruction[]) => viewAfter(connection, payer, latest.blockhash, before, view).catch(() => null);
  const [marginBefore, assetBefore, liquidationBefore, marginAfterAll, assetAfterAll, liquidationAfterAll, fundingAll] = await Promise.all([
    at(views.margin, []),
    at(views.asset, []),
    at(views.liquidation, []),
    at(views.margin, allKit),
    at(views.asset, allKit),
    at(views.liquidation, allKit),
    at(views.funding, allKit),
  ]);
  /* If a very large multi-tx ladder exceeds one view simulation's CU, fall back to chunk 0's post-state and flag partialAfter. */
  const partialAfter = !(marginAfterAll && assetAfterAll && liquidationAfterAll);
  const firstKit = [...depositKit, ...orderKit.slice(0, chunks[0]!.steps.length)];
  const [marginAfter, assetAfter, liquidationAfter, funding] = !partialAfter
    ? [marginAfterAll, assetAfterAll, liquidationAfterAll, fundingAll]
    : await Promise.all([at(views.margin, firstKit), at(views.asset, firstKit), at(views.liquidation, firstKit), at(views.funding, firstKit)]);

  /* Analytical cumulative initial-margin check whenever combinedWire exceeded CU/wire limits on a multi-tx risk-adding ladder. */
  const parsedBefore = asMargin(marginBefore);
  const parsedAfter = asMargin(marginAfter);
  if (!combinedVerified && parsedBefore && parsedAfter) {
    const totalNotionalMicro = request.orders.reduce((sum, o) => sum + notionalMicroOf(o.sizeLots, o.priceTicks, units), 0n);
    const firstNotionalMicro = request.orders
      .slice(0, chunks[0]!.steps.length)
      .reduce((sum, o) => sum + notionalMicroOf(o.sizeLots, o.priceTicks, units), 0n);
    const deltaIm = parsedAfter.initialMarginQuoteLots - parsedBefore.initialMarginQuoteLots;
    const freeAvailable = parsedBefore.freeCollateralQuoteLots + depositMicro;
    if (partialAfter && deltaIm > 0n && firstNotionalMicro > 0n) {
      const estimatedTotalIm = (deltaIm * totalNotionalMicro + firstNotionalMicro - 1n) / firstNotionalMicro;
      if (estimatedTotalIm > freeAvailable) {
        throw new Refusal(422, "MARGIN_SHORT", "Not enough free margin to cover every order in this scale ladder.");
      }
    } else if (!partialAfter && parsedAfter.freeCollateralQuoteLots < 0n) {
      throw new Refusal(422, "MARGIN_SHORT", "Not enough free margin to cover every order in this scale ladder.");
    }
  }

  return {
    chunks,
    lastValidBlockHeight: latest.lastValidBlockHeight,
    partialAfter,
    before: { margin: parsedBefore, asset: asAsset(assetBefore), liquidation: asLiquidation(liquidationBefore) },
    after: { margin: parsedAfter, asset: asAsset(assetAfter), liquidation: asLiquidation(liquidationAfter), funding: asFunding(funding) },
  };
}

/** A market order's worst price in ticks: the mark moved by the tolerance, rounded so the tolerance is never widened. */
export function worstTicksOf(markUsd: number | null, buys: boolean, slippageBps: number, units: PerpUnits): bigint | null {
  if (markUsd === null || !(markUsd > 0)) return null;
  const worst = worstPriceUsd(buys ? "long" : "short", markUsd, slippageBps);
  return ticksFromUsd(worst.toFixed(12), units, buys ? "floor" : "ceil");
}

export async function reviewOrder(body: unknown, deps: OrderDeps): Promise<Readonly<{ ok: true; value: OrderReview }> | ActionFailure> {
  const env = deps.env;
  const now = deps.now ?? Date.now;
  const request = parseOrderRequest(body);
  if (!request) return failure(400, "BAD_REQUEST", "The order is not one this route builds.");
  const scaleReduceOnly = request.kind === "scale" && request.reduceOnly;
  const risky = addsRisk(request.kind, scaleReduceOnly);
  /* The emergency stop holds back what adds risk only: a cut, a close, a reduce-only scale, TP/SL and a cancel stand whatever it says. */
  if (risky && !admitOrders(request.owner, env).ok) return failure(403, "ORDERS_CLOSED", "New positions are stopped for now. Closing stays open.");
  if (!orderTicketKeyConfigured(env)) return failure(503, "ORDERS_UNAVAILABLE", "The server cannot seal a Review now.");
  /*
   * A delegate's order: only where its own gate is open, only from the account's own collateral — the
   * delegate moves nothing from the wallet — and only when the chain names this very delegate (read below).
   */
  const signer = request.signer ?? null;
  if (signer) {
    if (risky && !admitDelegate(request.owner, env).ok) return failure(403, "DELEGATE_CLOSED", "Trades in one tap are stopped for now.");
    if ((request.kind === "open" || request.kind === "scale") && request.depositMicro > 0n) return failure(422, "DELEGATE_DEPOSIT", "Margin from the wallet is signed by the wallet, not its delegate.");
    /* The swap lock is read only for an order that adds risk: an exit never waits on it (see the lock's rule below). */
    if (!deps.readPositionAuthority || (risky && !deps.readSwapLocked)) return failure(503, "UNAVAILABLE", "The delegate cannot be checked here. Nothing was built.");
  }

  const [market, trader, book] = await Promise.all([
    deps.readMarket(request.symbol).catch(() => null),
    deps.readTrader(request.owner, request.symbol).catch(() => null),
    deps.readBook(request.symbol).catch(() => null),
  ]);
  if (!market || !trader) return failure(503, "PHOENIX_UNAVAILABLE", "Phoenix did not answer. Nothing was built.");
  if (market.status !== "active") return failure(409, "MARKET_GATED", "Phoenix does not take orders on this market now.");
  if ((request.kind === "open" || (request.kind === "scale" && !request.reduceOnly)) && market.isolatedOnly) return failure(409, "ISOLATED_ONLY", "This market trades on isolated margin only; Ryntra opens cross-margin positions.");
  /* Phoenix opens a trader account by an invite, a referral or a builder's onboarding: without one there is nowhere to trade. */
  if (!trader.found) return failure(409, "ACCOUNT_NEEDED", "This wallet has no Phoenix account yet.");
  if (risky ? !trader.canAddRisk : !trader.canReduceRisk) return failure(409, "TRADING_CLOSED", "Phoenix does not take this order on this account now.");
  /* Margin from the wallet in the same signature: the collateral's own stop holds for it, as for a deposit. */
  const depositMicro = request.kind === "open" || (request.kind === "scale" && !request.reduceOnly) ? request.depositMicro : 0n;
  if (depositMicro > 0n) {
    if (!admitCollateral(request.owner, env, "deposit").ok) return failure(403, "ACTIONS_CLOSED", "Deposits are stopped for now. Withdrawals stay open.");
    if (!deps.buildDeposit) return failure(503, "UNAVAILABLE", "The margin cannot be built here. Nothing was built.");
  }

  const units = market.units;
  const held = trader.position && trader.position.lots !== 0n ? (trader.position.lots > 0n ? "long" : "short") : null;
  const buys = sideBuys(request, held);
  const slippageBps = request.kind === "open" ? (request.type === "market" ? request.slippageBps : null) : request.kind === "reduce" ? request.slippageBps : null;
  const worstTicks = slippageBps === null ? null : worstTicksOf(market.markUsd, buys, slippageBps, units);

  /*
   * The notional the order trades, at the highest price it may fill at: the minimum and the fees count it. A buy fills
   * at its limit or below; a sell at the book, which may stand far above a low limit — so a sell counts at the mark
   * when that is higher. A limit that crosses the mark by more than a market order's widest tolerance is a market order
   * without its guard: refused.
   */
  const markTicks = market.markUsd !== null && market.markUsd > 0 ? ticksFromUsd(market.markUsd.toFixed(12), units, "ceil") : null;
  let sizeLots = request.kind === "open" ? request.sizeLots : request.kind === "reduce" ? (request.close ? (trader.position ? (trader.position.lots < 0n ? -trader.position.lots : trader.position.lots) : 0n) : request.sizeLots) : 0n;
  const priceTicks = request.kind === "open" && request.type === "limit" ? request.priceTicks : worstTicks;
  let notionalMicro: bigint | null = null;
  let notionalUsd: number | null = null;
  let scaleSummary: ScaleReviewSummary | null = null;

  if (request.kind === "open" && request.type === "limit") {
    if (markTicks === null) return failure(503, "PRICE_UNKNOWN", "Phoenix's mark price did not arrive. Nothing was built.");
    const far = (markTicks * BigInt(LIMIT_FAR_BPS)) / 10_000n;
    if (buys ? request.priceTicks! > markTicks + far : request.priceTicks! < markTicks - far) return failure(422, "LIMIT_FAR", "The limit crosses the price by more than 5 %: send it as a market order with the tolerance you choose.");
    /* A post-only order never takes liquidity: a price that crosses the book is Phoenix's `PostOnlyCross`, refused here. */
    if (tifMakerOnly(request.tif)) {
      const best = bestPriceOf(request.side, book);
      const priceUsd = usdFromTicks(request.priceTicks!, units);
      if (best !== null && (buys ? priceUsd >= best : priceUsd <= best)) {
        return failure(422, "POST_ONLY_CROSS", "A post-only order would cross the book at this price: it can only rest. Nothing was built.");
      }
    }
  }

  if (request.kind === "scale") {
    if (markTicks === null) return failure(503, "PRICE_UNKNOWN", "Phoenix's mark price did not arrive. Nothing was built.");
    const far = (markTicks * BigInt(LIMIT_FAR_BPS)) / 10_000n;
    const scaleMakerOnly = tifMakerOnly(request.tif);
    const best = scaleMakerOnly ? bestPriceOf(buys ? "long" : "short", book) : null;
    const rungs: ScaleRungView[] = [];
    let totalLots = 0n;
    let exactNotionalMicro = 0n;
    let worstNotionalMicro = 0n;
    for (const entry of request.orders) {
      if (buys ? entry.priceTicks > markTicks + far : entry.priceTicks < markTicks - far) {
        return failure(422, "LIMIT_FAR", "A scale order crosses the price by more than 5 %: move the range closer to market.");
      }
      const rungPriceUsd = usdFromTicks(entry.priceTicks, units);
      if (scaleMakerOnly && best !== null && (buys ? rungPriceUsd >= best : rungPriceUsd <= best)) {
        return failure(422, "POST_ONLY_CROSS", "A post-only scale order would cross the book at this price: move the range to rest.");
      }
      const rungMicro = notionalMicroOf(entry.sizeLots, entry.priceTicks, units);
      const rungUsd = Number(rungMicro) / QUOTE;
      if (rungUsd < MIN_ORDER_NOTIONAL_USD) {
        return failure(422, "BELOW_MINIMUM", "Each scale order must be at least one dollar of notional.");
      }
      const countTick = !buys && markTicks > entry.priceTicks ? markTicks : entry.priceTicks;
      totalLots += entry.sizeLots;
      exactNotionalMicro += rungMicro;
      worstNotionalMicro += notionalMicroOf(entry.sizeLots, countTick, units);
      rungs.push({
        priceTicks: entry.priceTicks.toString(),
        priceUsd: rungPriceUsd,
        sizeLots: entry.sizeLots.toString(),
        sizeUnits: unitsTextFromLots(entry.sizeLots, units.baseLotsDecimals),
        notionalUsd: rungUsd,
      });
    }
    sizeLots = totalLots;
    notionalMicro = worstNotionalMicro;
    notionalUsd = Number(exactNotionalMicro) / QUOTE;
    const totalBase = Number(totalLots) * 10 ** -units.baseLotsDecimals;
    const averageUsd = totalBase > 0 ? notionalUsd / totalBase : rungs[0]!.priceUsd;
    scaleSummary = {
      count: rungs.length,
      fromUsd: rungs[0]!.priceUsd,
      toUsd: rungs[rungs.length - 1]!.priceUsd,
      averageUsd,
      shape: request.shape,
      reduceOnly: request.reduceOnly,
      rungs,
    };
  } else {
    const countTicks = priceTicks === null ? null : !buys && markTicks !== null && markTicks > priceTicks ? markTicks : priceTicks;
    notionalMicro = countTicks !== null && sizeLots > 0n ? notionalMicroOf(sizeLots, countTicks, units) : null;
    notionalUsd = notionalMicro === null ? null : Number(notionalMicro) / QUOTE;
    if (request.kind === "open") {
      if (notionalUsd === null) return failure(503, "PRICE_UNKNOWN", "Phoenix's mark price did not arrive. Nothing was built.");
      if (notionalUsd < MIN_ORDER_NOTIONAL_USD) return failure(422, "BELOW_MINIMUM", "An order opens at least one dollar of notional.");
    }
  }
  /* TP/SL on the side they guard: a long's take profit above the mark and its stop below; a short's the other way. */
  const legSide: PerpSide | null = request.kind === "open" ? request.side : request.kind === "protect" ? held : null;
  const tpTicks = request.kind === "open" || request.kind === "protect" ? request.tpTicks : null;
  const slTicks = request.kind === "open" || request.kind === "protect" ? request.slTicks : null;
  /* Without the mark the sides cannot be checked: a stop on the wrong side would fire at once. A limit's TP/SL stand
     for what it fills, so they sit on either side of the limit's own price. */
  const legsAt = request.kind === "open" && request.type === "limit" ? usdFromTicks(request.priceTicks!, units) : market.markUsd;
  if (legSide && (tpTicks !== null || slTicks !== null) && legsAt === null) return failure(503, "PRICE_UNKNOWN", "Phoenix's mark price did not arrive. Nothing was built.");
  if (legSide && legsAt !== null && (tpTicks !== null || slTicks !== null)) {
    const wrong = legsSideOk(legSide, legsAt, tpTicks === null ? null : usdFromTicks(tpTicks, units), slTicks === null ? null : usdFromTicks(slTicks, units));
    if (wrong) return failure(422, wrong, wrong === "TP_SIDE" ? "The take profit is on the wrong side of the price." : "The stop loss is on the wrong side of the price.");
  }

  const builder = builderOf(env);
  const order = request.kind === "cancel" ? (trader.orders.find((entry) => entry.orderSequenceNumber === request.orderSequenceNumber) ?? null) : null;
  const conditional = request.kind === "cancelConditional" ? ((trader.conditionals ?? []).find((entry) => entry.index === request.index) ?? null) : null;
  const needsLegs = tpTicks !== null || slTicks !== null;
  /* A cancel of any shape takes risk away: Phoenix's view of the account after it is not what the person is deciding on. */
  const cancels = request.kind === "cancel" || request.kind === "cancelAll" || request.kind === "cancelConditional";
  /* What «cancel all» would take: every order of this wallet resting in this market's book, as Phoenix holds them now. */
  const resting = trader.resting ?? trader.orders;

  let connection: Connection;
  let builtValue: Built | null = null;
  let scaleBuilt: Readonly<{ chunks: readonly ScaleChunkBuilt[]; before: Built["before"]; after: Built["after"]; lastValidBlockHeight: number; partialAfter: boolean }> | null = null;
  let steps: readonly PlanStep[];
  let planSide: PerpSide;
  let clearsLegs: boolean;
  let builderBps = 0;
  let depositCount = 0;
  let flightRoot: string | null = null;
  try {
    const answer = await onFirstAnswering(deps.connections, async (candidate) => {
      /* The blockhash is asked with the chain's other reads, not after them: one round trip less before the bytes are
         built. A refusal before it is awaited leaves it unread, never unhandled. */
      const latest = within(candidate.getLatestBlockhash("confirmed"), CALL_MS);
      latest.catch(() => undefined);
      /* The lock is the rule of an order that adds risk; an exit does not ask the chain for it at all. */
      const locks = Boolean(signer) && risky;
      const [conditionalAccount, bps, authority, flightRoot, swapLocked] = await Promise.all([
        needsLegs ? within(candidate.getAccountInfo(new PublicKey(conditionalOrdersOf(traderAccountOf(request.owner))), "confirmed"), CALL_MS).then((info) => info !== null) : Promise.resolve(true),
        builder ? deps.builderBps(builder, candidate) : Promise.resolve(0),
        signer ? within(deps.readPositionAuthority!(request.owner, candidate), CALL_MS) : Promise.resolve(null),
        signer && builder ? (deps.flightRoot ? within(deps.flightRoot(), CALL_MS) : Promise.resolve(null)) : Promise.resolve(null),
        locks ? within(deps.readSwapLocked!(request.owner, candidate), CALL_MS) : Promise.resolve(null),
      ]);
      if (bps === null) throw new Refusal(503, "BUILDER_UNAVAILABLE", "Ryntra's builder on Phoenix is not active. Nothing was built.");
      /* The chain's word, not the browser's: another app on this account, a «Stop» elsewhere — the wallet signs instead. */
      if (signer && authority !== signer) throw new Refusal(409, "DELEGATE_MISMATCH", "The account's delegate is not this device's key. Nothing was built.");
      if (locks && swapLocked !== true) throw new Refusal(409, "DELEGATE_UNLOCKED", "The account's swap lock is not on. The wallet signs instead. Nothing was built.");
      if (signer && builder && !flightRoot) throw new Refusal(503, "PHOENIX_UNAVAILABLE", "Phoenix did not answer. Nothing was built.");
      const plan = planOrder({ request, assetId: market.assetId, worstTicks, position: trader.position, order, resting: trader.resting ?? trader.orders, conditionals: trader.conditionals ?? [], conditionalAccount });
      if (!plan.ok) throw new Refusal(plan.code === "PRICE_UNKNOWN" ? 503 : 409, plan.code, plan.reason);
      /* Phoenix's views are asked while the order is built, not after it. */
      const viewsRead = cancels ? Promise.resolve(null) : deps.views(request.owner, request.symbol).catch(() => null);
      let orderKit: readonly KitInstruction[];
      let depositKit: readonly KitInstruction[];
      try {
        orderKit = await deps.build(request.owner, request.symbol, plan.steps, builder, signer);
        /* The margin lands first, so the order that follows stands on it — one transaction, one signature. */
        depositKit = depositMicro > 0n ? await deps.buildDeposit!(request.owner, depositMicro) : [];
      } catch (error) {
        console.warn(`phoenix orders: ${request.kind} build — ${redacted(error)}`);
        throw new Refusal(503, "PHOENIX_UNAVAILABLE", "Phoenix did not answer. Nothing was built.");
      }
      const views = await viewsRead;
      if (!cancels && !views) throw new Refusal(503, "PHOENIX_UNAVAILABLE", "Phoenix did not answer. Nothing was built.");
      if (request.kind === "scale") {
        if (orderKit.length !== plan.steps.length) throw new Refusal(500, "BUILD_REFUSED", "Scale order instructions did not match the planned rungs.");
        const built = await buildScaleOn(candidate, request, depositKit, orderKit, plan.steps, units, views!, builder, latest);
        return { built: null as Built | null, scaleBuilt: built, plan, bps, depositCount: depositKit.length, flightRoot };
      }
      const built = await buildOn(candidate, request, [...depositKit, ...orderKit], views, plan.steps.some((step) => step.ix === "createConditional"), latest);
      return { built, scaleBuilt: null, plan, bps, depositCount: depositKit.length, flightRoot };
    });
    connection = answer.connection;
    builtValue = answer.value.built;
    scaleBuilt = answer.value.scaleBuilt;
    steps = answer.value.plan.steps;
    planSide = answer.value.plan.side;
    clearsLegs = answer.value.plan.clearsLegs;
    builderBps = answer.value.bps;
    depositCount = answer.value.depositCount;
    flightRoot = answer.value.flightRoot;
  } catch (error) {
    if (error instanceof Refusal) return failure(error.status, error.code, error.message);
    console.warn(`phoenix orders: ${request.kind} — ${redacted(error)}`);
    return failure(503, "UNAVAILABLE", "Solana did not answer. Nothing was built.");
  }

  let messages: readonly string[];
  let totalNetworkFeeLamports: bigint;
  let totalRentLamports: bigint;
  let lastValidBlockHeight: number;
  let before: Built["before"];
  let after: Built["after"];
  let primaryWire: string;
  let extraTransactions: readonly { wireBase64: string; rungs: number }[] | undefined;

  if (scaleBuilt) {
    let verifiedStepCount = 0;
    for (let chunkIdx = 0; chunkIdx < scaleBuilt.chunks.length; chunkIdx += 1) {
      const chunk = scaleBuilt.chunks[chunkIdx]!;
      const expectDepositHere = chunkIdx === 0 && depositMicro > 0n;
      if (expectDepositHere ? chunk.depositCount <= 0 : chunk.depositCount !== 0) {
        return failure(500, "BUILD_REFUSED", "Scale deposit instructions were misplaced.");
      }
      const halves = splitDeposit(chunk.view, chunk.depositCount);
      if (expectDepositHere) {
        const margin = collateralCallsOnly(halves.deposit, { action: "deposit", owner: request.owner, amountMicro: depositMicro });
        if (!margin.ok) return failure(500, "BUILD_REFUSED", margin.reason);
      }
      const calls = orderCallsOnly(halves.order, { owner: request.owner, steps: chunk.steps, orderbook: market.orderbook, spline: market.spline, builder, signer, flightRoot });
      if (!calls.ok) return failure(500, "BUILD_REFUSED", calls.reason);
      verifiedStepCount += chunk.steps.length;
    }
    if (verifiedStepCount !== steps.length) return failure(500, "BUILD_REFUSED", "Scale chunks did not cover every planned rung.");
    if (scaleSummary && scaleBuilt.partialAfter) scaleSummary = { ...scaleSummary, partialAfter: true };
    messages = scaleBuilt.chunks.map((chunk) => collateralDigest(chunk.view));
    totalNetworkFeeLamports = scaleBuilt.chunks.reduce((sum, chunk) => sum + chunk.networkFeeLamports, 0n);
    totalRentLamports = scaleBuilt.chunks.reduce((sum, chunk) => sum + chunk.rentLamports, 0n);
    lastValidBlockHeight = scaleBuilt.lastValidBlockHeight;
    before = scaleBuilt.before;
    after = scaleBuilt.after;
    primaryWire = scaleBuilt.chunks[0]!.wire;
    extraTransactions = scaleBuilt.chunks.map((chunk) => ({ wireBase64: chunk.wire, rungs: chunk.steps.length }));
  } else {
    /* Two halves, each held to its own rule: the margin as a deposit of exactly its amount, then the order as planned. */
    const halves = splitDeposit(builtValue!.view, depositCount);
    if (depositMicro > 0n) {
      const margin = collateralCallsOnly(halves.deposit, { action: "deposit", owner: request.owner, amountMicro: depositMicro });
      if (!margin.ok) return failure(500, "BUILD_REFUSED", margin.reason);
    }
    const calls = orderCallsOnly(halves.order, { owner: request.owner, steps, orderbook: market.orderbook, spline: market.spline, builder, signer, flightRoot });
    if (!calls.ok) return failure(500, "BUILD_REFUSED", calls.reason);
    messages = [collateralDigest(builtValue!.view)];
    totalNetworkFeeLamports = builtValue!.networkFeeLamports;
    totalRentLamports = builtValue!.rentLamports;
    lastValidBlockHeight = builtValue!.lastValidBlockHeight;
    before = builtValue!.before;
    after = builtValue!.after;
    primaryWire = builtValue!.wire;
  }

  /* What Phoenix's own view says the order does: a market order the book would not fill in full is refused here. */
  if (!cancels && (!before?.margin || !after?.margin || !after.asset || !after.liquidation)) return failure(503, "PHOENIX_UNAVAILABLE", "Phoenix's view of the account did not answer. Nothing was built.");
  if ((request.kind === "open" && request.type === "market") || request.kind === "reduce") {
    const moved = (after!.asset!.baseLots ?? 0n) - (before!.asset?.baseLots ?? 0n);
    const expected = buys ? sizeLots : -sizeLots;
    /* A fill-or-kill moves the whole size or it is not an order; an immediate-or-cancel takes what the book gives,
       so any part of it in the order's own direction is an order — but nothing at all is not. */
    const partial = request.kind === "open" && tifTakesPart(request.tif);
    const sameWay = expected === 0n ? moved === 0n : (moved > 0n) === (expected > 0n) && (moved < 0n ? -moved : moved) <= (expected < 0n ? -expected : expected);
    if (partial ? moved === 0n || !sameWay : moved !== expected) return failure(422, "NOT_FILLABLE", "The book cannot fill this size within the tolerance now. Nothing was built.");
  }

  const life = await readBlockhashLife((deps.chainReader ?? ((c: Connection) => web3ChainReader(c, CALL_MS)))(connection), lastValidBlockHeight);
  if (life.state === "EXPIRED") return failure(503, "UNAVAILABLE", "Solana answered with a blockhash that has already expired. Nothing was built.");
  const ttlMs = Math.min(life.state === "LIVE" ? life.msLeft : BLOCKHASH_LIFE_BLOCKS * life.msPerSlot, BLOCKHASH_LIFE_MS);
  const signableMs = Math.min(signableWindowMs(life), Math.max(0, ttlMs - BLOCKHASH_SUBMIT_MARGIN_MS));
  const issuedAt = now();
  const ticket = issueOrderTicket(
    {
      owner: request.owner,
      ...(signer ? { signer } : {}),
      kind: request.kind,
      ...(scaleReduceOnly ? { reduceOnly: true } : {}),
      symbol: request.symbol,
      notionalMicro: (notionalMicro ?? 0n).toString(),
      ...(depositMicro > 0n ? { depositMicro: depositMicro.toString() } : {}),
      messages,
    },
    env,
    issuedAt,
    ttlMs,
  );
  if (!ticket) return failure(503, "ORDERS_UNAVAILABLE", "The server cannot seal a Review now.");

  const taker = request.kind === "open" || request.kind === "scale" || request.kind === "reduce";
  /* A post-only order can only ever rest: Phoenix charges it the maker rate and Flight charges it nothing. */
  const makerOnly = ((request.kind === "open" && request.type === "limit") || request.kind === "scale") && tifMakerOnly(request.tif);
  /* An order that takes liquidity now — a market order, a cut, a close: its fees are known, and so is its impact. */
  const takesNow = (request.kind === "open" && request.type === "market") || request.kind === "reduce";
  const sizeUnitsNumber = Number(unitsTextFromLots(sizeLots, units.baseLotsDecimals));
  const fillSide: PerpSide = buys ? "long" : "short";
  const walk = takesNow && sizeUnitsNumber > 0 ? bookFill(fillSide, sizeUnitsNumber, book) : null;
  const bestUsd = bestPriceOf(fillSide, book);
  const impactPercent = walk && walk !== "thin" ? priceImpactPercent(fillSide, walk.averageUsd, bestUsd) : null;
  const fundingRead = after?.funding ?? null;
  const tif = request.kind === "open" || request.kind === "scale" ? request.tif : request.kind === "reduce" ? "fok" : null;
  return {
    ok: true,
    value: {
      kind: request.kind,
      symbol: request.symbol,
      tif,
      side: planSide,
      type: request.kind === "open" ? request.type : request.kind === "scale" ? "limit" : "market",
      sizeLots: sizeLots.toString(),
      sizeUnits: unitsTextFromLots(sizeLots, units.baseLotsDecimals),
      priceUsd: scaleSummary ? scaleSummary.averageUsd : priceTicks === null || !taker ? null : usdFromTicks(priceTicks, units),
      markUsd: market.markUsd,
      indexUsd: market.indexUsd,
      slippageBps,
      notionalUsd: taker ? notionalUsd : null,
      depositUsd: depositMicro > 0n ? Number(depositMicro) / QUOTE : null,
      ...(scaleSummary ? { scale: scaleSummary, reduceOnly: request.kind === "scale" ? request.reduceOnly : false } : {}),
      before: before?.margin
        ? {
            collateralUsd: Number(before.margin.collateralQuoteLots) / QUOTE,
            accountValueUsd: Number(before.margin.effectiveCollateralQuoteLots) / QUOTE,
            liquidationUsd: before.liquidation?.status.label === "found" && before.liquidation.liquidationPriceTicks > 0n ? usdFromTicks(before.liquidation.liquidationPriceTicks, units) : null,
            positionUnits: positionUnitsOf(before.asset, units),
            initialMarginUsd: Number(before.margin.initialMarginQuoteLots) / QUOTE,
          }
        : null,
      after: after?.margin ? afterFromHawkeye(after, before?.margin ?? null, units) : null,
      fees: {
        takerRate: market.takerRate,
        makerRate: market.makerRate,
        /* Phoenix's own fee at the rate that applies: the maker's for a post-only order, the taker's for the rest. */
        venueUsd: !taker
          ? 0
          : notionalUsd === null
            ? null
            : makerOnly
              ? market.makerRate === null
                ? null
                : perpFeeUsd(notionalUsd, market.makerRate)
              : market.takerRate === null
                ? null
                : perpFeeUsd(notionalUsd, market.takerRate),
        venueLiquidity: makerOnly ? "maker" : (request.kind === "open" && request.type === "limit") || request.kind === "scale" ? "mixed" : "taker",
        builderBps: builder ? builderBps : 0,
        /* A plain limit pays the builder only on the part that crosses the book: its share is not known before it
           fills. A post-only order crosses nothing, so it pays the builder nothing at all. */
        builderUsd: !builder || makerOnly || !taker ? 0 : notionalUsd !== null && takesNow ? builderFeeUsd(notionalUsd, builderBps) : null,
      },
      funding: (() => {
        const rate = fundingRead ? fundingOf(fundingRead.projected1hFundingRateMicroBps, market.markUsd, market.indexUsd) : null;
        return rate ? { ...rate, intervalSeconds: market.fundingIntervalSeconds } : null;
      })(),
      tpUsd: tpTicks === null ? null : usdFromTicks(tpTicks, units),
      slUsd: slTicks === null ? null : usdFromTicks(slTicks, units),
      tpPercent: tpTicks === null || (request.kind !== "open" && request.kind !== "protect") ? null : request.tpPercent,
      slPercent: slTicks === null || (request.kind !== "open" && request.kind !== "protect") ? null : request.slPercent,
      clearsLegs,
      impact: walk && walk !== "thin" && bestUsd !== null && impactPercent !== null ? { averageUsd: walk.averageUsd, bestUsd, percent: impactPercent } : null,
      /* What the book said, so the screen tells its silence from its answer — and a resting order from a crossing one. */
      book: !taker ? "resting" : makerOnly ? "resting" : !takesNow ? "unsure" : walk === "thin" ? "thin" : walk && bestUsd !== null && impactPercent !== null ? "walked" : "quiet",
      order: order ? { id: order.orderSequenceNumber.toString(), side: order.side, priceUsd: usdFromTicks(order.priceTicks, units), sizeUnits: order.sizeLots === null ? null : unitsTextFromLots(order.sizeLots, units.baseLotsDecimals) } : null,
      cancelAll:
        request.kind === "cancelAll"
          ? {
              count: resting.length,
              /* The magnitudes of both sides added, and null the moment one row's remainder did not come: a sum that
                 silently leaves a row out would understate what the one instruction removes. */
              sizeUnits: resting.some((entry) => entry.sizeLots === null)
                ? null
                : unitsTextFromLots(
                    resting.reduce((sum, entry) => sum + (entry.sizeLots! < 0n ? -entry.sizeLots! : entry.sizeLots!), 0n),
                    units.baseLotsDecimals,
                  ),
            }
          : null,
      conditional: conditional
        ? {
            index: conditional.index,
            legs: conditional.legs,
            tpUsd: conditional.tpTicks === null ? null : usdFromTicks(conditional.tpTicks, units),
            slUsd: conditional.slTicks === null ? null : usdFromTicks(conditional.slTicks, units),
          }
        : null,
      rentLamports: totalRentLamports.toString(),
      networkFeeLamports: totalNetworkFeeLamports.toString(),
      traderAccount: traderAccountOf(request.owner),
      transaction: { wireBase64: primaryWire },
      ...(extraTransactions ? { transactions: extraTransactions } : {}),
      ticket,
      expiresAt: issuedAt + signableMs,
      signableMs,
    },
  };
}

/* ------------------------------------------------------------- refusals */

/**
 * Phoenix's own refusals of an order, by the code its program returns — each read live in a simulation of a trader's
 * account on mainnet (03–04.12.2026) — and the engine's code for each, so a person reads what stopped it and what to do:
 * «Invalid margin after trade» (0x5001), a change that would worsen the account's margin (0x5002) and Flight's builder
 * share finding no free collateral after the fill (0x5004) are the margin short; an IOC or FOK order the book cannot fill within its price bound (0x6002) is not
 * fillable; a cut larger than the position (0x600c) is over the position. Flight hands Phoenix's code through as its own.
 */
export const PHOENIX_REFUSALS: Readonly<Record<number, string>> = {
  0x5001: "MARGIN_SHORT",
  0x5002: "MARGIN_SHORT",
  0x5004: "MARGIN_SHORT",
  0x6002: "NOT_FILLABLE",
  0x600c: "OVER_POSITION",
};

/** The engine's code for a simulation's refusal: Phoenix's own, read from the program that failed; anything else is not known. */
export function phoenixRefusalCode(err: unknown, logs: readonly string[] | null | undefined): string {
  const text = JSON.stringify(err ?? null);
  const custom = (err as { InstructionError?: [number, { Custom?: unknown } | string] } | null)?.InstructionError?.[1];
  const code = typeof custom === "object" && custom !== null && typeof custom.Custom === "number" ? custom.Custom : null;
  /* Only Phoenix's code, or Flight's handing it through: another program's number means another thing. */
  const failed = [...(logs ?? [])].reverse().find((line) => / failed: custom program error: 0x[0-9a-f]+/i.test(line)) ?? "";
  const ours = failed.includes(PHOENIX_PROGRAM) || failed.includes(FLIGHT_PROGRAM);
  if (code !== null && ours) {
    /* A code not read live stays not known: its neighbours' meaning is not taken on a guess. */
    const known = PHOENIX_REFUSALS[code];
    if (known) return known;
  }
  /* An account the order leaves under its rent floor: SOL the signer lacks, not margin. */
  if (/InsufficientFundsForRent/.test(text)) return "NEEDS_SOL";
  if (/InsufficientFunds/.test(text)) return "MARGIN_SHORT";
  return "SIMULATION_FAILED";
}

const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  MARGIN_SHORT: "The collateral cannot carry this order with its fees.",
  NEEDS_SOL: "The wallet has too little SOL for this order.",
  DELEGATE_NEEDS_SOL: "The delegate has too little SOL for this order.",
  NOT_FILLABLE: "The book cannot fill this size within the price bound now.",
  OVER_POSITION: "More than the position holds.",
  SIMULATION_FAILED: "The network would refuse this order now.",
};

function phoenixRefusal(err: unknown, logs: readonly string[] | null | undefined, delegated = false): Refusal {
  const read = phoenixRefusalCode(err, logs);
  const code = read === "NEEDS_SOL" && delegated ? "DELEGATE_NEEDS_SOL" : read;
  return new Refusal(422, code, REFUSAL_WORDS[code] ?? REFUSAL_WORDS.SIMULATION_FAILED!);
}

/** Phoenix's own lines of a refusal for the server's log: its error's name and the margin it counted, not the CPI noise. */
function refusalLines(logs: readonly string[] | null | undefined): string {
  const lines = (logs ?? []).filter((line) => /Program log: (?!Instruction)/.test(line) || / failed: /.test(line));
  return lines.slice(-8).join(" | ").slice(0, 600);
}

/* ------------------------------------------------------------------ relay */

/*
 * How often the chain is asked for a sent signature: a transaction confirms within a second or so, so the first
 * seconds are asked closely — the screen hears «landed» as it happens, not on the next slow beat — then at the steady one.
 */
const POLL_FAST_MS = 400;
const POLL_FAST_FOR_MS = 6_000;
const POLL_MS = 1_500;

async function landed(connection: Connection, signature: string, deadline: number, pollMs: number | undefined): Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; reason: string | null }>> {
  const from = Date.now();
  while (Date.now() < deadline) {
    const [status] = await signatureStates(connection, [signature], Math.min(CALL_MS, deadline - Date.now())).catch(() => [undefined]);
    if (status && status.state !== "UNKNOWN") return status;
    await new Promise((resolve) => setTimeout(resolve, pollMs ?? (Date.now() - from < POLL_FAST_FOR_MS ? POLL_FAST_MS : POLL_MS)));
  }
  return { state: "UNKNOWN", reason: null };
}

/**
 * The wallet's signed bytes, held to the ticket, sent once. A refusal before the send means nothing moved; once the
 * bytes have left, a timeout is answered by reading the signature, never by a second send. Landed, Phoenix's record of
 * the fills is read for the receipt; a record that has not arrived yet is the status route's to read again.
 */
export async function submitOrder(body: unknown, deps: OrderDeps): Promise<Readonly<{ ok: true; value: OrderRelay }> | ActionFailure> {
  const env = deps.env;
  const now = deps.now ?? Date.now;
  if (!body || typeof body !== "object") return failure(400, "BAD_REQUEST", "A relay takes a ticket and the signed transaction.");
  const { ticket: sealed, signed } = body as Record<string, unknown>;
  if (!Array.isArray(signed)) return failure(400, "BAD_REQUEST", "A relay takes a ticket and the signed transaction.");
  const read = readOrderTicket(sealed, env, now());
  if (!read.ok) return read.code === "TICKET_EXPIRED" ? failure(410, "TICKET_EXPIRED", "The Review is older than its transaction; review again.") : failure(400, "TICKET_INVALID", "The Review's ticket is not one this server sealed.");
  const { ticket } = read;
  const risky = addsRisk(ticket.kind, ticket.reduceOnly === true);
  /* The stop as it stands now: an order that adds risk, stopped meanwhile, sends nothing; one that takes risk away goes. */
  if (risky && !admitOrders(ticket.owner, env).ok) return failure(403, "ORDERS_CLOSED", "New positions are stopped for now. Closing stays open.");
  /* A delegate's order: never with margin from the wallet; one that adds risk, only while its own stop is not set. */
  if (ticket.signer && (ticket.depositMicro !== undefined || (risky && !admitDelegate(ticket.owner, env).ok))) return failure(403, "DELEGATE_CLOSED", "Trades in one tap are stopped for now.");
  const depositMicro = BigInt(ticket.depositMicro ?? "0");
  if (depositMicro > 0n && !admitCollateral(ticket.owner, env, "deposit").ok) return failure(403, "ACTIONS_CLOSED", "Deposits are stopped for now. Withdrawals stay open.");
  /* The bytes are held to whoever the ticket says signs and pays: the wallet, or its delegate. */
  const checked = checkSignedBatch({ owner: ticket.signer ?? ticket.owner, messages: ticket.messages }, signed);
  if (!checked.ok) return failure(422, checked.code, checked.code === "NOT_SIGNED" ? "A signature is missing or does not match." : "The signed bytes are not the ones Review showed.");

  if (!deps.connections[0]) return failure(503, "UNAVAILABLE", "No Solana endpoint is configured.");
  const deadline = Date.now() + (deps.relayMs ?? RELAY_MS);
  const results: Array<OrderRelay["results"][number]> = [];

  for (let i = 0; i < checked.items.length; i += 1) {
    const item = checked.items[i]!;
    /* Never fire a subsequent batch into a 1ms timeout blind-broadcast race when the relay deadline is exhausted. */
    if (i > 0 && Date.now() + 1_000 >= deadline) {
      for (let j = i; j < checked.items.length; j += 1) results.push({ signature: checked.items[j]!.signature, state: "NOT_SENT", reason: null });
      break;
    }
    /* A refusal for the rate took nothing: the same bytes go again after a pause, never 40 s on a signature never sent. */
    const sent = await sendSigned(Buffer.from(item.wire, "base64"), { connections: deps.connections, signature: item.signature, deadline, callMs: deps.callMs ?? CALL_MS, ...(deps.sleep ? { sleep: deps.sleep } : {}) });
    if (sent.kind === "refused") {
      console.warn(`phoenix orders relay: ${ticket.kind} [${i + 1}/${checked.items.length}] refused before sending — ${sent.message}`);
      if (i === 0) return failure(422, sent.code, "The network refused the order before it was sent. Nothing moved.");
      results.push({ signature: item.signature, state: "FAILED", reason: sent.message });
      for (let j = i + 1; j < checked.items.length; j += 1) results.push({ signature: checked.items[j]!.signature, state: "NOT_SENT", reason: null });
      break;
    }
    if (sent.kind === "busy") {
      console.warn(`phoenix orders relay: ${ticket.kind} [${i + 1}/${checked.items.length}] refused for the rate on every try — nothing sent`);
      if (i === 0) return failure(429, "RATE_LIMITED", "The network is busy. Nothing was sent; send again in a moment.");
      results.push({ signature: item.signature, state: "FAILED", reason: "RATE_LIMITED" });
      for (let j = i + 1; j < checked.items.length; j += 1) results.push({ signature: checked.items[j]!.signature, state: "NOT_SENT", reason: null });
      break;
    }
    const answer = await landed(sent.connection, item.signature, deadline, deps.pollMs);
    console.info(`phoenix orders relay: ${ticket.kind} ${ticket.symbol} [${i + 1}/${checked.items.length}] ${item.signature.slice(0, 8)}=${answer.state}`);
    results.push({ signature: item.signature, ...answer });
    if (answer.state !== "LANDED" && i < checked.items.length - 1) {
      for (let j = i + 1; j < checked.items.length; j += 1) results.push({ signature: checked.items[j]!.signature, state: "NOT_SENT", reason: null });
      break;
    }
  }
  /* Read fills AFTER all chunks are sent so sequential fill HTTP calls never eat the shared blockhash lifetime. */
  if (results.length === 1 && results[0]!.state === "LANDED") {
    const fills = await deps.readFills(ticket.owner, results[0]!.signature, ticket.symbol).catch(() => null);
    results[0] = { ...results[0]!, fills };
  }
  return { ok: true, value: { results, settled: results.length > 0 && results.every((entry) => entry.state === "LANDED") } };
}
