/**
 * Which Jupiter lane a swap takes, and with which Ryntra fee — fee policy v2
 * on the server (`../fee-policy.ts` is the table).
 *
 *     sides read → flow → lane (/build or /order) → both asked where both may win
 *       → the better price net of Jupiter's share → one answer
 *
 * The person's own order and the card's read-only quote take the same
 * decision, so the price on the card is the price of the lane the Review will
 * be built on. A side the catalogue could not read, a flow the table does not
 * name — each takes the lane production ran before this policy («as now»),
 * never a guess. A flow whose `/build` fee cannot be carried here — neither
 * side is a mint the fee wallet takes, or its account is not on chain — asks
 * `/order` with the flow's own rate where Jupiter allows it, and no fee where
 * that rate is under Jupiter's minimum: never more than the flow's rate.
 *
 * The phone takes the same decision as the web: it was kept on «as now»
 * until its client read the contract that names `/build` (1.24.0, line B's
 * M30), and since 2026-10-05 (line B's request 41) who carries the request no
 * longer picks the lane.
 */

import { associatedTokenAccount } from "../../attribution/ata.ts";
import { feeWalletOf } from "../../attribution/registry.ts";
import { kitChainReader } from "../../solana/blockhash-life.ts";
import {
  dflowSpotModeInForce,
  fetchDFlowSpotOrder,
  fetchDFlowSpotQuote,
  resolveDFlowSpotEndpoint,
  type DFlowSpotEndpoint,
  type DFlowSpotMode,
} from "../../solana/dflow.ts";
import { askOnceMoreAfterRate, rateWaitOf } from "../../solana/jupiter-ask-again.ts";
import { JUPITER_ORDER_RETRY_WAIT_MAX_MS, JUPITER_RETRY_WAIT_MAX_MS, jupiterBudget } from "../../solana/jupiter-budget.ts";
import { assembleJupiterBuildOrder, fetchJupiterBuild, type JupiterBuildFee, type JupiterBuildResult } from "../../solana/jupiter-build.ts";
import {
  JUPITER_REFERRAL_FEE_MIN_BPS,
  fetchJupiterExecutableOrder,
  fetchJupiterOrder,
  type JupiterExecutableOrder,
  type JupiterExecutableOrderFailure,
  type JupiterOrderQuote,
  type JupiterOrderResult,
  type JupiterReferral,
  type JupiterSwapEndpoint,
  type JupiterSwapEndpointSelection,
} from "../../solana/quotes.ts";
import { verifiedJupiterReferral } from "../../solana/referral-account.server.ts";
import { withRpcDiscipline, type SolanaRpcHandle } from "../../solana/rpc.ts";
import { inspectJupiterSwapTransaction } from "../../solana/swap-transaction-check.ts";
import { readSpotMarket } from "../../spot/markets.server.ts";
import { findStockRow } from "../../stocks/universe.server.ts";
import { serviceFeeAbsent, type ServiceFeeConfig } from "../../swap/service-fee.ts";
import {
  DOLLAR_MINTS,
  FEE_POLICY_V2,
  MAJOR_MINTS,
  USDC_MINT,
  USDT_MINT,
  WRAPPED_SOL_MINT,
  buildFeeSide,
  classifyPair,
  discountedFeeBps,
  preferOrder,
  productOfFlow,
  type FeeFlow,
  type SideFacts,
} from "../fee-policy.ts";

/**
 * The operator's switch for the policy, beside the swap lane's own stop:
 * `as-now` puts every swap back on the lane production ran before fee policy
 * v2 — `/order` with the referral fee — without a release. Anything else,
 * absent included, is v2. It changes which lane carries a swap, never what a
 * Review shows about it.
 */
export const FEE_POLICY_ENV = "RYNTRA_FEE_POLICY";
export function feePolicyInForce(env: Record<string, string | undefined> = process.env): "v2" | "as-now" {
  return env[FEE_POLICY_ENV]?.trim() === "as-now" ? "as-now" : "v2";
}

/**
 * How many lanes a `/build` flow asks (swap speed, 18.11), beside `RYNTRA_FEE_POLICY`.
 * `/order` is asked only when
 * `/build` could not answer for a reason other than the request window. `both` is the rollback: both lanes, the better
 * net price (fee policy v2 as first written).
 *
 * Why: on production 18.11 Ryntra's Jupiter window was ten requests for the whole site, spent by two a price and two
 * an order; and the MAJOR flow's `/order` cannot carry its 0.10 % (Jupiter refuses a referral under 50 bps), so whenever
 * `/order` won the swap carried no Ryntra fee and the card's fee line jumped between «Fee 0.1%» and «No Ryntra fee» on
 * the same pair. Measured the same day on 20 quotes a pair: `/order` won 10 of 16 USDC→SOL quotes (JupiterZ), 1–2 of
 * the rest — each one a swap with no fee.
 *
 * What it costs: `/build` states no dollar value of the input, which `/order` lent it beside; under `build` the value
 * is read from the market Ryntra already keeps (`inputDollarsOf`), and stays empty when that has no price. And `/order`
 * as a stand-in is asked only after `/build` failed: two slow answers in a row outlast the card's eight seconds.
 */
export const SWAP_LANES_ENV = "RYNTRA_SWAP_LANES";
export type SwapLanes = "both" | "build";
export function swapLanesInForce(env: Record<string, string | undefined> = process.env): SwapLanes {
  return env[SWAP_LANES_ENV]?.trim() === "both" ? "both" : "build";
}

/** How long the input's dollar value may be waited for beside a `/build` answer: the market keeps it, warm. */
const INPUT_DOLLARS_WAIT_MS = 600;

/**
 * The input's dollar value for a `/build` answer `/order` did not price: a dollar coin is its own amount; any other is
 * its amount at the price of the market Ryntra keeps (`readSpotMarket`, served from its cache), when that answers within
 * `INPUT_DOLLARS_WAIT_MS` with a price and the coin's decimals. Never a guess: no price, no value.
 */
export async function inputDollarsOf(
  mint: string,
  amountRaw: string,
  read: (mint: string) => Promise<Readonly<{ ok: boolean; market?: Readonly<{ price: number | null; decimals: number | null }> | null }>> = readSpotMarket,
): Promise<string | null> {
  if (!/^\d{1,40}$/.test(amountRaw)) return null;
  const units = (decimals: number) => Number(amountRaw) / 10 ** decimals;
  if (mint === USDC_MINT || mint === USDT_MINT) return units(6).toFixed(6);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), INPUT_DOLLARS_WAIT_MS);
  });
  const answer = await Promise.race([read(mint).catch(() => null), late]);
  clearTimeout(timer);
  const market = answer && answer.ok ? (answer.market ?? null) : null;
  // The fee mints' decimals are Ryntra's own (`FEE_MINT_FACTS`); only another coin takes the catalogue's.
  const decimals = FEE_MINT_FACTS[mint]?.decimals ?? market?.decimals ?? null;
  if (!market || typeof market.price !== "number" || !Number.isFinite(market.price) || market.price <= 0 || decimals === null) return null;
  return (units(decimals) * market.price).toFixed(6);
}

/** A `/build` answer carrying the input's dollar value: `/order`'s for the same amount, else the market's. */
async function withInputDollars<T extends JupiterOrderQuote | JupiterExecutableOrder>(build: T, order: Pick<JupiterOrderQuote, "inputMint" | "inAmountRaw" | "inUsdValue"> | null, dollars: Promise<string | null> | null): Promise<T> {
  const lent = withInputValue(build, order);
  if (lent.inUsdValue !== null || dollars === null || build.inAmountRaw !== lent.inAmountRaw) return lent;
  const value = await dollars;
  return value === null ? lent : { ...lent, inUsdValue: value };
}

/** Whether `/order` is asked beside `/build` for this flow under the lanes in force. */
function orderAskedBeside(rule: Readonly<{ orderMayWin: boolean }>, lanes: SwapLanes): boolean {
  return rule.orderMayWin && lanes === "both";
}

/** Under `build` alone: `/order` stands in when `/build` failed for anything but the request window (which `/order` shares). */
function orderStandsIn(build: Readonly<{ ok: boolean; code?: string }>, lanes: SwapLanes): boolean {
  return lanes === "build" && !build.ok && build.code !== "RATE_LIMITED";
}

/**
 * What is said when neither lane gave a swap: `/order`'s own refusal, as it always was — except where the router said
 * it has no route and `/order` only refused with a 4xx that names no reason this code knows. Then the router's «no
 * route» is the answer: the same coin, told plainly, never a provider's refusal turned into a 5xx (a pump
 * coin's sale reached the Swap card as «Jupiter refused the order with HTTP 400»). A full window, a venue that did not
 * answer, a 5xx stay `/order`'s. Only the refusal is chosen here: nothing about a route, a fee or bytes.
 */
export function laneFailure<O extends Readonly<{ ok: false; code: string; status: number | null }>, B extends Readonly<{ ok: false; code: string }>>(order: O | null, build: B): O | B {
  if (!order) return build;
  const plainRefusal = order.code === "REFUSED" && order.status !== null && order.status >= 400 && order.status < 500 && order.status !== 429;
  return build.code === "NO_ROUTE" && plainRefusal ? build : order;
}

const FEE_MINT_FACTS: Readonly<Record<string, Readonly<{ decimals: number; symbol: string }>>> = {
  [WRAPPED_SOL_MINT]: { decimals: 9, symbol: "SOL" },
  [USDC_MINT]: { decimals: 6, symbol: "USDC" },
  [USDT_MINT]: { decimals: 6, symbol: "USDT" },
};

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/* ---------------------------------------------------------------- sides */

/**
 * What the catalogue says of a side that is neither a dollar nor a major; null
 * when it could not say. A stock the catalogue could not be asked about —
 * its shared budget spent, a timeout — is still known by the stock universe,
 * which names its issuer: a company's rate never falls back for a busy
 * catalogue.
 */
export async function readSideFacts(
  mint: string,
  read: typeof readSpotMarket = readSpotMarket,
  stock: (mint: string) => Promise<string | null> = stockIssuerOf,
): Promise<SideFacts | null> {
  if (DOLLAR_MINTS.has(mint) || MAJOR_MINTS.has(mint)) return { mint, verified: true, tags: [], firstPoolAt: null };
  try {
    const answer = await read(mint);
    if (answer.ok && answer.market) return { mint, verified: answer.market.verified, tags: answer.market.tags, firstPoolAt: answer.market.firstPoolAt };
  } catch {
    /* The stock universe below is the second witness. */
  }
  const issuer = await stock(mint).catch(() => null);
  return issuer ? { mint, verified: true, tags: [issuer], firstPoolAt: null } : null;
}

/** The issuer the stock universe names for a mint — `xstocks`, `ondo`, `prestocks`, `backpack` — or null. */
async function stockIssuerOf(mint: string): Promise<string | null> {
  const found = await findStockRow(mint);
  return found.ok && found.row && found.row.representation.mint === mint ? found.row.representation.issuer.id : null;
}

export async function flowOfSwap(
  inputMint: string,
  outputMint: string,
  deps: Readonly<{ read?: typeof readSpotMarket; stock?: (mint: string) => Promise<string | null>; nowMs?: number }> = {},
): Promise<FeeFlow> {
  const [input, output] = await Promise.all([readSideFacts(inputMint, deps.read, deps.stock), readSideFacts(outputMint, deps.read, deps.stock)]);
  return classifyPair({ inputMint, outputMint, input, output, nowMs: deps.nowMs ?? Date.now() });
}

/* ------------------------------------------------------------ fee accounts */

type FeeAccount = Readonly<{ mint: string; account: string; exists: boolean }>;
let accountsCache: Readonly<{ owner: string; readAt: number; accounts: readonly FeeAccount[] }> | null = null;
const FEE_ACCOUNTS_TTL_MS = 5 * 60_000;

export function resetFeeAccountCache(): void {
  accountsCache = null;
}

/**
 * The fee wallet's canonical accounts and whether each exists as a token
 * account of the fee wallet. A fee is never asked into an account the chain
 * does not show: Jupiter would build a swap that fails on its first
 * instruction. Kept five minutes; a read that fails is not kept.
 */
export async function feeWalletAccounts(owner: string, handle: SolanaRpcHandle): Promise<readonly FeeAccount[] | null> {
  if (accountsCache && accountsCache.owner === owner && Date.now() - accountsCache.readAt < FEE_ACCOUNTS_TTL_MS) return accountsCache.accounts;
  const mints = Object.keys(FEE_MINT_FACTS);
  const addresses = await Promise.all(mints.map((mint) => associatedTokenAccount(owner, mint)));
  try {
    const read = await withRpcDiscipline(handle, (abortSignal) =>
      handle.rpc.getMultipleAccounts(addresses as never, { encoding: "jsonParsed", commitment: "confirmed" }).send({ abortSignal }),
    );
    const accounts = mints.map((mint, index): FeeAccount => {
      const entry = read.value[index] as { owner?: string; data?: { parsed?: { info?: { mint?: string; owner?: string } } } } | null;
      const info = entry?.data?.parsed?.info;
      return { mint, account: addresses[index], exists: entry !== null && entry.owner === TOKEN_PROGRAM && info?.mint === mint && info?.owner === owner };
    });
    accountsCache = { owner, readAt: Date.now(), accounts };
    return accounts;
  } catch {
    return null;
  }
}

/**
 * The fee a `/build` swap of this flow carries, or why it carries none here. `bps` is the flow's rate unless the
 * person's discount lowered it (`../referee-discount.ts`); the wallet and the product stay the flow's.
 */
export async function buildFeeFor(
  flow: FeeFlow,
  inputMint: string,
  outputMint: string,
  handle: SolanaRpcHandle,
  bps: number = FEE_POLICY_V2[flow].bps,
): Promise<Readonly<{ ok: true; fee: JupiterBuildFee | null }> | Readonly<{ ok: false; reason: string }>> {
  if (bps <= 0) return { ok: true, fee: null };
  const side = buildFeeSide(inputMint, outputMint);
  if (!side) return { ok: false, reason: "Neither side is a mint the fee wallet takes." };
  const owner = feeWalletOf(productOfFlow(flow));
  if (!owner) return { ok: false, reason: "The registry names no fee wallet for this product." };
  const accounts = await feeWalletAccounts(owner, handle);
  const account = accounts?.find((entry) => entry.mint === side.mint);
  if (!account?.exists) return { ok: false, reason: accounts === null ? "The fee wallet's accounts could not be read." : "The fee wallet has no account for this mint." };
  const facts = FEE_MINT_FACTS[side.mint];
  return { ok: true, fee: { bps, side: side.side, mint: side.mint, owner, account: account.account, decimals: facts?.decimals ?? null, symbol: facts?.symbol ?? null } };
}

/* ------------------------------------------------------------ the choice */

/** A taker order `/order` built that this lane can sign: the person pays every fee it names, and none of it is gasless. */
export function orderSignableByTaker(order: Pick<JupiterExecutableOrder, "gasless" | "signatureFeePayer" | "priorityFeePayer" | "taker">): boolean {
  if (order.gasless) return false;
  return [order.signatureFeePayer, order.priorityFeePayer].every((payer) => payer === null || payer === order.taker);
}

/**
 * The referral `/order` asks for on this flow: the flow's rate — or the
 * person's discounted one — on the verified account. A rate under Jupiter's
 * minimum goes to the order client as asked, which keeps it off the wire and
 * records why — so the order says «under the provider's minimum», never «not
 * configured», and the person pays no Ryntra fee there rather than more than
 * their rate. A flow with no fee asks for none.
 */
async function referralFor(flow: FeeFlow | null, config: ServiceFeeConfig, bps: number | null = flow === null ? null : FEE_POLICY_V2[flow].bps): Promise<JupiterReferral | null> {
  const verified = (await verifiedJupiterReferral(config)).referral;
  if (!verified || flow === null || bps === null) return verified;
  return bps > 0 ? { account: verified.account, feeBps: bps } : null;
}

/** The `/order` dollar figure for the same input carried onto the `/build` quote: the provider's valuation of exactly this amount, nothing derived. */
function withInputValue<T extends JupiterOrderQuote | JupiterExecutableOrder>(build: T, order: Pick<JupiterOrderQuote, "inputMint" | "inAmountRaw" | "inUsdValue"> | null): T {
  if (!order || order.inputMint !== build.inputMint || order.inAmountRaw !== build.inAmountRaw || order.inUsdValue === null) return build;
  return { ...build, inUsdValue: order.inUsdValue };
}

/** What the choice asks the world, replaceable in tests; the defaults are the lane's own calls. */
export type LaneChoiceDeps = Readonly<{
  policy?: "v2" | "as-now";
  lanes?: SwapLanes;
  dollars?: (mint: string, amountRaw: string) => Promise<string | null>;
  flow?: (inputMint: string, outputMint: string) => Promise<FeeFlow>;
  fee?: typeof buildFeeFor;
  referral?: (flow: FeeFlow | null, config: ServiceFeeConfig, bps?: number | null) => Promise<JupiterReferral | null>;
  fetchBuild?: typeof fetchJupiterBuild;
  fetchOrder?: typeof fetchJupiterExecutableOrder;
  fetchQuote?: typeof fetchJupiterOrder;
  assemble?: typeof assembleJupiterBuildOrder;
  /** DFlow Spot venue override for tests; `undefined` reads env (`RYNTRA_DFLOW_API_KEY`), `null` disables DFlow. */
  dflow?: DFlowSpotEndpoint | null;
  dflowMode?: DFlowSpotMode;
  fetchDFlowQuote?: typeof fetchDFlowSpotQuote;
  fetchDFlowOrder?: typeof fetchDFlowSpotOrder;
  /** Pre-selection byte & simulation check for DFlow executable orders before choosing them over Jupiter. */
  verifyDFlow?: (
    order: JupiterExecutableOrder,
    handle: SolanaRpcHandle,
    allowV1: boolean,
  ) => Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; reason: string }>>;
  /** Confirmed chain block height reader for clamping DFlow `lastValidBlockHeight` to `height + 150`. */
  chainBlockHeight?: () => Promise<bigint | null>;
  jupiterLow?: () => boolean;
}>;

const asNowReferral = async (config: ServiceFeeConfig): Promise<JupiterReferral | null> => (await verifiedJupiterReferral(config)).referral;

/**
 * A flow the table charges nothing on says so on its order: `/order` asked no
 * referral there by design, and its own answer would read «not configured».
 */
function withFlowFee<T extends JupiterOrderQuote | JupiterExecutableOrder>(order: T, flow: FeeFlow): T {
  if (FEE_POLICY_V2[flow].bps !== 0 || order.ryntraFee.state !== "UNCONFIGURED") return order;
  return { ...order, ryntraFee: serviceFeeAbsent("Dollar to dollar: Ryntra charges no fee on this swap.") };
}

/** Sleeps the provider's bounded rate pause once and re-asks once — never fires an immediate unpaused second request into a 429 window. */
async function retryBuildAfterRate(
  first: JupiterBuildResult,
  askOnce: () => Promise<JupiterBuildResult>,
  maxWaitMs: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
): Promise<JupiterBuildResult> {
  const wait = rateWaitOf(first, maxWaitMs);
  if (wait === null) return first;
  await sleep(wait);
  return askOnce();
}

export type LaneChoice<T> = Readonly<{ ok: true; order: T; flow: FeeFlow; lane: "BUILD" | "ORDER" }> | Readonly<{ ok: false; failure: JupiterExecutableOrderFailure; flow: FeeFlow }>;

/**
 * The person's own order, on the web and the phone alike: the flow's lane, both lanes where both
 * may win, the better net price, and — when `/build` wins — its bytes
 * assembled for the wallet. A refusal is the lane's own answer.
 *
 * `feeDiscountBps` is the discount a partner's friend gets on Ryntra's fee
 * (`../referee-discount.ts`), read for the taker by the caller. Each lane is
 * asked at the discounted rate where that lane can carry it, so the price
 * compared, the bytes built and the fee the Review states are that rate's.
 * The discount never takes a lane under its smallest fee: `/order` refuses a
 * referral under Jupiter's minimum, so a 50 bps flow asks it the full 50 —
 * and then `/order` cannot win over a `/build` that carries the discount; it
 * stays the swap only where `/build` cannot be. Absent or 0, the table's rate.
 */
/** Max v0 wire size before re-asking Jupiter /build with `maxBytes` headroom for wallet Lighthouse guards. */
const V0_LIGHTHOUSE_SAFE_MAX_BYTES = 1_100;
const JUPITER_V0_HEADROOM_MAX_BYTES = 1_050;
/** Primary-attempt DFlow timeouts leave comfortable headroom for Jupiter fallback inside client quote (8 s) and order (15 s) budgets. */
const DFLOW_PRIMARY_QUOTE_TIMEOUT_MS = 3_000;
const DFLOW_PRIMARY_ORDER_TIMEOUT_MS = 4_500;

function isV1SizeOrFormatError(failure: Readonly<{ code: string; reason: string }>): boolean {
  return failure.code === "BUILD_FAILED" && !/does not simulate for this wallet/i.test(failure.reason);
}

/** Reads confirmed chain block height (never a slot) so DFlow `lastValidBlockHeight` is clamped to `height + 150`. */
async function readChainBlockHeight(handle: SolanaRpcHandle): Promise<bigint | null> {
  if (!handle?.rpc || typeof handle.rpc.getEpochInfo !== "function") return null;
  try {
    const info = await kitChainReader(handle).epochInfo();
    const height = typeof info.blockHeight === "bigint" ? info.blockHeight : typeof info.blockHeight === "number" && Number.isSafeInteger(info.blockHeight) ? BigInt(info.blockHeight) : null;
    const slot = typeof info.absoluteSlot === "bigint" ? info.absoluteSlot : typeof info.absoluteSlot === "number" && Number.isSafeInteger(info.absoluteSlot) ? BigInt(info.absoluteSlot) : null;
    if (height === null || slot === null || height <= 0n || height >= slot) return null;
    return height;
  } catch {
    return null;
  }
}

/**
 * Verifies a DFlow executable order's wire bytes and RPC simulation before choosing it over Jupiter, so an
 * invalid or non-simulating DFlow transaction falls back cleanly to Jupiter instead of surfacing HTTP 409.
 */
async function defaultVerifyDFlowOrder(
  order: JupiterExecutableOrder,
  handle: SolanaRpcHandle,
  allowV1: boolean,
): Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; reason: string }>> {
  if (typeof order.transactionBase64 !== "string" || order.transactionBase64.length === 0) {
    return { ok: false, reason: "DFlow order carried empty transaction bytes." };
  }
  const inspection = await inspectJupiterSwapTransaction({
    wireBase64: order.transactionBase64,
    expectedTaker: order.taker,
    allowV1,
  });
  if (!inspection.ok) {
    return { ok: false, reason: `DFlow order failed byte check (${inspection.code}): ${inspection.reason}` };
  }
  if (!handle?.rpc || typeof handle.rpc.simulateTransaction !== "function") {
    return { ok: true };
  }
  try {
    const simulated = await withRpcDiscipline(handle, (abortSignal) =>
      handle.rpc
        .simulateTransaction(order.transactionBase64 as never, {
          encoding: "base64",
          sigVerify: false,
          replaceRecentBlockhash: false,
          commitment: "confirmed",
        })
        .send({ abortSignal }),
    );
    if (simulated.value.err !== null && simulated.value.err !== undefined) {
      const err = JSON.stringify(simulated.value.err, (_key, entry) => (typeof entry === "bigint" ? entry.toString() : entry)).slice(0, 300);
      return { ok: false, reason: `DFlow order failed simulation: ${err}` };
    }
    return { ok: true };
  } catch {
    /* RPC outage is handled by the downstream effect firewall as 503 SIMULATION_UNAVAILABLE rather than a venue refusal. */
    return { ok: true };
  }
}

export async function chooseExecutableOrder(args: Readonly<{
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  taker: string;
  slippageBps?: number;
  endpoint: JupiterSwapEndpoint;
  handle: SolanaRpcHandle;
  config: ServiceFeeConfig;
  feeDiscountBps?: number;
  txFormat?: "v0" | "v1";
}>, deps: LaneChoiceDeps = {}): Promise<LaneChoice<JupiterExecutableOrder>> {
  const { inputMint, outputMint, amountRaw, taker, slippageBps, endpoint, handle, config, txFormat } = args;
  const discount = args.feeDiscountBps ?? 0;
  const fetchOrder = deps.fetchOrder ?? fetchJupiterExecutableOrder;
  const askOrderOnce = (referral: JupiterReferral | null, format: "v0" | "v1" | undefined) =>
    askOnceMoreAfterRate(
      () =>
        fetchOrder(
          {
            inputMint,
            outputMint,
            amountRaw,
            taker,
            referral,
            ...(slippageBps !== undefined ? { slippageBps } : {}),
            ...(format === "v1" ? { txFormat: "v1" as const } : {}),
          },
          endpoint,
        ),
      { maxWaitMs: JUPITER_ORDER_RETRY_WAIT_MAX_MS },
    );
  const askOrder = async (referral: JupiterReferral | null) => {
    const first = await askOrderOnce(referral, txFormat);
    if (!first.ok && txFormat === "v1" && (first.code === "REFUSED" || first.code === "NO_ROUTE" || first.code === "BUILD_FAILED")) {
      return askOrderOnce(referral, "v0");
    }
    return first;
  };
  /* One product, one fee: the phone reads contract 1.24.0 (line B, M30), so who carries the request no longer picks the lane. */
  if ((deps.policy ?? feePolicyInForce()) === "as-now") {
    const asNow = deps.referral ? await deps.referral(null, config) : await asNowReferral(config);
    const result = await askOrder(asNow && discount > 0 ? { ...asNow, feeBps: discountedFeeBps(asNow.feeBps, discount, JUPITER_REFERRAL_FEE_MIN_BPS) } : asNow);
    return result.ok ? { ok: true, order: result.order, flow: "AS_NOW", lane: "ORDER" } : { ok: false, failure: result, flow: "AS_NOW" };
  }
  const flow = await (deps.flow ?? flowOfSwap)(inputMint, outputMint);
  const rule = FEE_POLICY_V2[flow];
  const buildBps = discountedFeeBps(rule.bps, discount);
  const orderBps = discountedFeeBps(rule.bps, discount, JUPITER_REFERRAL_FEE_MIN_BPS);
  /* `/order` charges this flow but cannot carry the discount `/build` carries: it never wins on price then. */
  const orderLacksDiscount = buildBps < rule.bps && orderBps === rule.bps && orderBps >= JUPITER_REFERRAL_FEE_MIN_BPS;
  const dflowMode = deps.dflowMode ?? dflowSpotModeInForce();
  const dflowEndpoint = dflowMode === "closed" ? null : deps.dflow === undefined ? resolveDFlowSpotEndpoint() : deps.dflow;
  const jupiterIsLow = deps.jupiterLow ? deps.jupiterLow() : jupiterBudget("shared").low;
  const askBuildFee = rule.lane === "BUILD" || dflowEndpoint !== null;
  /* Neither waits on the other: the fee wallet's accounts, referral, and chain height are read at once. */
  const [fee, referral, tipHeight] = await Promise.all([
    askBuildFee ? (deps.fee ?? buildFeeFor)(flow, inputMint, outputMint, handle, buildBps) : Promise.resolve(null),
    (deps.referral ?? referralFor)(flow, config, orderBps),
    dflowEndpoint !== null ? (deps.chainBlockHeight ? deps.chainBlockHeight() : readChainBlockHeight(handle)).catch(() => null) : Promise.resolve(null),
  ]);
  const checkDFlowOrder = async (order: JupiterExecutableOrder): Promise<boolean> => {
    const verdict = await (deps.verifyDFlow ?? defaultVerifyDFlowOrder)(order, handle, txFormat === "v1").catch(() => ({
      ok: false as const,
      reason: "DFlow verification threw.",
    }));
    return verdict.ok;
  };
  const dflowOrderDeps = {
    timeoutMs: DFLOW_PRIMARY_ORDER_TIMEOUT_MS,
    ...(tipHeight !== null ? { chainBlockHeight: tipHeight } : {}),
  };

  const shouldOrderWin = (candidate: Pick<JupiterOrderQuote, "outAmountRaw" | "ryntraFee">, orderUsable: JupiterExecutableOrder | null): boolean =>
    orderUsable !== null &&
    !orderLacksDiscount &&
    preferOrder(
      { outputRaw: candidate.outAmountRaw, feeBps: candidate.ryntraFee.basisPoints },
      { outputRaw: orderUsable.outAmountRaw, feeBps: orderUsable.ryntraFee.basisPoints, referral: orderUsable.ryntraFee.mechanism === "JUPITER_REFERRAL" && orderUsable.ryntraFee.state === "QUOTED" },
    );

  /* Flows whose Jupiter lane is `/order` (ONDO, PRESTOCK, AS_NOW) still route through DFlow when DFlow is configured and
     Ryntra's fee mint is on either side: primary mode tries DFlow first (0% DFlow cut vs /order's 20% cut); auto mode
     races DFlow against `/order` and picks via `preferOrder` so Jupiter RFQ competes honestly. */
  if (rule.lane !== "BUILD") {
    if (dflowEndpoint && fee?.ok) {
      const dollars = (deps.dollars ?? inputDollarsOf)(inputMint, amountRaw).catch(() => null);
      const dflowReq = {
        inputMint,
        outputMint,
        amountRaw,
        taker,
        fee: fee.fee,
        ...(slippageBps !== undefined ? { slippageBps } : {}),
        ...(txFormat ? { txFormat } : {}),
      };
      if (dflowMode === "primary" || jupiterIsLow) {
        const dflowRes = await (deps.fetchDFlowOrder ?? fetchDFlowSpotOrder)(dflowReq, dflowEndpoint, dflowOrderDeps);
        if (dflowRes.ok && (await checkDFlowOrder(dflowRes.order))) {
          return { ok: true, order: await withInputDollars(dflowRes.order, null, dollars), flow, lane: "BUILD" };
        }
      } else {
        const [dflowRes, orderRes] = await Promise.all([
          (deps.fetchDFlowOrder ?? fetchDFlowSpotOrder)(dflowReq, dflowEndpoint, dflowOrderDeps),
          askOrder(referral),
        ]);
        const orderUsable = orderRes.ok && orderSignableByTaker(orderRes.order) ? orderRes.order : null;
        if (dflowRes.ok) {
          if (shouldOrderWin(dflowRes.order, orderUsable) && orderUsable) {
            return { ok: true, order: withFlowFee(orderUsable, flow), flow, lane: "ORDER" };
          }
          if (await checkDFlowOrder(dflowRes.order)) {
            return { ok: true, order: await withInputDollars(dflowRes.order, orderRes.ok ? orderRes.order : null, dollars), flow, lane: "BUILD" };
          }
        }
        return orderRes.ok ? { ok: true, order: orderRes.order, flow, lane: "ORDER" } : { ok: false, failure: orderRes, flow };
      }
    }
    const result = await askOrder(referral);
    return result.ok ? { ok: true, order: result.order, flow, lane: "ORDER" } : { ok: false, failure: result, flow };
  }

  if (!fee || !fee.ok) {
    const result = await askOrder(referral);
    return result.ok ? { ok: true, order: result.order, flow, lane: "ORDER" } : { ok: false, failure: result, flow };
  }
  const lanes = deps.lanes ?? swapLanesInForce();
  const skipJupiterFirst = dflowEndpoint !== null && (dflowMode === "primary" || jupiterIsLow);

  /* Under `/build` alone (or DFlow) the input's dollar value is read beside it, never after it. */
  const dollars = lanes === "build" || dflowEndpoint !== null ? (deps.dollars ?? inputDollarsOf)(inputMint, amountRaw).catch(() => null) : null;
  const baseBuildReq = {
    inputMint,
    outputMint,
    amountRaw,
    taker,
    fee: fee.fee,
    ...(slippageBps !== undefined ? { slippageBps } : {}),
    ...(txFormat ? { txFormat } : {}),
  };
  const askBuildFor = (req: typeof baseBuildReq & Readonly<{ maxBytes?: number }>) =>
    (deps.fetchBuild ?? fetchJupiterBuild)(req, endpoint);
  const askBuildOnce = () => askBuildFor(baseBuildReq);
  const askBuildWithRetry = () =>
    askOnceMoreAfterRate(askBuildOnce, { maxWaitMs: JUPITER_ORDER_RETRY_WAIT_MAX_MS }) as Promise<JupiterBuildResult>;
  const askV0FallbackBuild = async () => {
    const tighter = await askBuildFor({ ...baseBuildReq, txFormat: "v0", maxBytes: JUPITER_V0_HEADROOM_MAX_BYTES });
    if (tighter.ok || (tighter.code !== "NO_ROUTE" && tighter.code !== "REFUSED")) return tighter;
    return askBuildFor({ ...baseBuildReq, txFormat: "v0" });
  };
  const assembleBuild = async (answer: Extract<JupiterBuildResult, { ok: true }>["answer"]) => {
    const assembleFn = deps.assemble ?? assembleJupiterBuildOrder;
    const first = await assembleFn(answer, handle);
    if (first.ok) {
      /* On v0, if Jupiter packed the transaction close to 1 232 bytes, re-ask once with maxBytes=1050 so Phantom
         Lighthouse assertions fit cleanly; keep the first valid order if the tighter build refuses. */
      if (
        answer.request?.txFormat !== "v1" &&
        answer.request?.maxBytes === undefined &&
        typeof first.order.transactionBase64 === "string" &&
        Buffer.from(first.order.transactionBase64, "base64").length > V0_LIGHTHOUSE_SAFE_MAX_BYTES
      ) {
        const tighter = await askBuildFor({ ...baseBuildReq, txFormat: "v0", maxBytes: JUPITER_V0_HEADROOM_MAX_BYTES });
        if (tighter.ok) {
          const tighterAssembled = await assembleFn(tighter.answer, handle);
          if (tighterAssembled.ok) return tighterAssembled;
        }
      }
      return first;
    }
    /* If a v1 assembly failed for size/headroom (never for wallet-state simulation errors like InsufficientFunds),
       fall back cleanly to v0 with Lighthouse headroom, then unconstrained v0 if 1 050 B has no route. */
    if (answer.request?.txFormat === "v1" && isV1SizeOrFormatError(first)) {
      const v0Build = await askV0FallbackBuild();
      if (v0Build.ok) return assembleFn(v0Build.answer, handle);
    }
    return first;
  };
  const askDFlowOrder = () =>
    dflowEndpoint
      ? (deps.fetchDFlowOrder ?? fetchDFlowSpotOrder)(baseBuildReq, dflowEndpoint, dflowOrderDeps)
      : Promise.resolve(null);

  if (skipJupiterFirst) {
    /* When Jupiter's shared window is low, avoid burning a parallel /order call against the same bucket. */
    const askBeside = orderAskedBeside(rule, lanes) && !jupiterIsLow;
    const [dflowRes, beside] = await Promise.all([
      askDFlowOrder(),
      askBeside ? askOrder(referral) : Promise.resolve(null),
    ]);
    const orderUsable = beside?.ok && orderSignableByTaker(beside.order) ? beside.order : null;
    if (dflowRes?.ok) {
      if (shouldOrderWin(dflowRes.order, orderUsable) && orderUsable) {
        return { ok: true, order: withFlowFee(orderUsable, flow), flow, lane: "ORDER" };
      }
      if (await checkDFlowOrder(dflowRes.order)) {
        return { ok: true, order: await withInputDollars(dflowRes.order, beside?.ok ? beside.order : null, dollars), flow, lane: "BUILD" };
      }
    }
    /* DFlow failed or did not pass pre-selection checks — fall back transparently to Jupiter /build → /order. */
    let build = await askBuildWithRetry();
    if (!build.ok && txFormat === "v1" && (build.code === "NO_ROUTE" || build.code === "REFUSED")) {
      build = await askV0FallbackBuild();
    }
    const order = beside ?? (orderStandsIn(build, lanes) ? await askOrder(referral) : null);
    const fallbackOrderUsable = order?.ok && orderSignableByTaker(order.order) ? order.order : null;
    if (build.ok) {
      if (shouldOrderWin(build.answer.quote, fallbackOrderUsable) && fallbackOrderUsable) {
        return { ok: true, order: withFlowFee(fallbackOrderUsable, flow), flow, lane: "ORDER" };
      }
      const assembled = await assembleBuild(build.answer);
      if (assembled.ok) return { ok: true, order: await withInputDollars(assembled.order, order?.ok ? order.order : null, dollars), flow, lane: "BUILD" };
      const standIn = order ?? (lanes === "build" ? await askOrder(referral) : null);
      if (standIn?.ok) return { ok: true, order: withFlowFee(standIn.order, flow), flow, lane: "ORDER" };
      return { ok: false, failure: assembled, flow };
    }
    if (order?.ok) return { ok: true, order: withFlowFee(order.order, flow), flow, lane: "ORDER" };
    return { ok: false, failure: laneFailure(order && !order.ok ? order : null, build), flow };
  }

  const [initialBuild, dflowRes, beside] = await Promise.all([
    dflowEndpoint ? askBuildOnce() : askBuildWithRetry(),
    askDFlowOrder(),
    orderAskedBeside(rule, lanes) ? askOrder(referral) : Promise.resolve(null),
  ]);
  const recoverJupiterBuild = async (current: typeof initialBuild): Promise<typeof initialBuild> => {
    let next = current;
    if (dflowEndpoint && !next.ok && next.code === "RATE_LIMITED") {
      next = await retryBuildAfterRate(next, askBuildOnce, JUPITER_ORDER_RETRY_WAIT_MAX_MS);
    }
    if (!next.ok && txFormat === "v1" && (next.code === "NO_ROUTE" || next.code === "REFUSED")) {
      next = await askV0FallbackBuild();
    }
    return next;
  };
  /* If DFlow did not answer, immediately run Jupiter /build's bounded rate-limit retry and v1->v0 fallback. */
  let build = !dflowRes || !dflowRes.ok ? await recoverJupiterBuild(initialBuild) : initialBuild;
  const hasBuildCandidate = build.ok || Boolean(dflowRes?.ok);
  const order = beside ?? (!hasBuildCandidate && orderStandsIn(build, lanes) ? await askOrder(referral) : null);
  const orderUsable = order?.ok && orderSignableByTaker(order.order) ? order.order : null;
  let dflowVerified: boolean | null = null;
  const dflowPasses = async (): Promise<boolean> => {
    if (!dflowRes?.ok) return false;
    if (dflowVerified === null) dflowVerified = await checkDFlowOrder(dflowRes.order);
    return dflowVerified;
  };

  if (dflowRes?.ok && (!build.ok || BigInt(dflowRes.order.outAmountRaw) >= BigInt(build.answer.quote.outAmountRaw))) {
    if (shouldOrderWin(dflowRes.order, orderUsable) && orderUsable) {
      return { ok: true, order: withFlowFee(orderUsable, flow), flow, lane: "ORDER" };
    }
    if (await dflowPasses()) {
      return { ok: true, order: await withInputDollars(dflowRes.order, order?.ok ? order.order : null, dollars), flow, lane: "BUILD" };
    }
  }
  /* DFlow failed pre-selection verification while Jupiter /build had deferred its rate-limit retry or v1->v0 fallback: recover Jupiter /build now. */
  if (!build.ok && dflowVerified === false) {
    build = await recoverJupiterBuild(build);
  }
  if (build.ok) {
    if (shouldOrderWin(build.answer.quote, orderUsable) && orderUsable) {
      return { ok: true, order: withFlowFee(orderUsable, flow), flow, lane: "ORDER" };
    }
    const assembled = await assembleBuild(build.answer);
    if (assembled.ok) return { ok: true, order: await withInputDollars(assembled.order, order?.ok ? order.order : null, dollars), flow, lane: "BUILD" };
    /* Jupiter /build failed to assemble: verify DFlow and compare against any already-fetched signable /order before choosing DFlow. */
    if (dflowRes?.ok && (await dflowPasses())) {
      if (shouldOrderWin(dflowRes.order, orderUsable) && orderUsable) {
        return { ok: true, order: withFlowFee(orderUsable, flow), flow, lane: "ORDER" };
      }
      return { ok: true, order: await withInputDollars(dflowRes.order, order?.ok ? order.order : null, dollars), flow, lane: "BUILD" };
    }
    /* The router priced it and its bytes would not assemble for this wallet: `/order`, when it answered, is the swap —
       under `build` alone it is asked now, as it would have been beside. */
    const standIn = order ?? (lanes === "build" ? await askOrder(referral) : null);
    if (standIn?.ok) return { ok: true, order: withFlowFee(standIn.order, flow), flow, lane: "ORDER" };
    return { ok: false, failure: assembled, flow };
  }
  /* DFlow failed verification and Jupiter /build also failed — give `/order` one fallback chance under `build` lane. */
  const finalOrder = order ?? (lanes === "build" && dflowVerified === false && orderStandsIn(build, lanes) ? await askOrder(referral) : null);
  /* `/order`'s own answer stands as it always did when neither router could price — the guard judges it. */
  if (finalOrder?.ok) return { ok: true, order: withFlowFee(finalOrder.order, flow), flow, lane: "ORDER" };
  return { ok: false, failure: laneFailure(finalOrder && !finalOrder.ok ? finalOrder : null, build), flow };
}

/**
 * The routers the signable `/order` never takes (`fetchJupiterExecutableOrder`: the swap path does not implement
 * JupiterZ's market-maker co-signature). The read-only quote leaves them out too, so the price on the card is one the
 * order can build. Measured on production 18.11: the quote's `/order` answered by JupiterZ on every SOL↔USDC quote — a
 * price with no Ryntra fee the order then could not build — and the card turned from «No Ryntra fee» to «Fee 0.1%»,
 * or said «The price moved», the moment the exact order arrived.
 */
export const QUOTE_EXCLUDED_ROUTERS: readonly string[] = ["jupiterz"];

/**
 * The read-only quote, on the web's card and the phone alike: the same decision, with `/build`
 * asked under its stand-in taker and `/order` without one — over the routers the signable order may take
 * (`QUOTE_EXCLUDED_ROUTERS`). Nothing here can be signed.
 */
export async function chooseQuote(args: Readonly<{
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  selection: JupiterSwapEndpointSelection;
  handle: SolanaRpcHandle;
  config: ServiceFeeConfig;
}>, deps: LaneChoiceDeps = {}): Promise<Readonly<{ ok: true; order: JupiterOrderQuote; flow: FeeFlow; lane: "BUILD" | "ORDER" }> | Readonly<{ ok: false; failure: Exclude<JupiterOrderResult, { ok: true }> | JupiterExecutableOrderFailure; flow: FeeFlow }>> {
  const { inputMint, outputMint, amountRaw, selection, handle, config } = args;
  const fetchQuote = deps.fetchQuote ?? fetchJupiterOrder;
  if ((deps.policy ?? feePolicyInForce()) === "as-now") {
    const referral = deps.referral ? await deps.referral(null, config) : await asNowReferral(config);
    const result = await askOnceMoreAfterRate(() => fetchQuote({ inputMint, outputMint, amountRaw, referral, excludeRouters: QUOTE_EXCLUDED_ROUTERS }, selection));
    return result.ok ? { ok: true, order: result.order, flow: "AS_NOW", lane: "ORDER" } : { ok: false, failure: result, flow: "AS_NOW" };
  }
  const flow = await (deps.flow ?? flowOfSwap)(inputMint, outputMint);
  const rule = FEE_POLICY_V2[flow];
  const dflowMode = deps.dflowMode ?? dflowSpotModeInForce();
  const dflowEndpoint = dflowMode === "closed" ? null : deps.dflow === undefined ? resolveDFlowSpotEndpoint() : deps.dflow;
  const jupiterIsLow = deps.jupiterLow ? deps.jupiterLow() : jupiterBudget("shared").low;
  const productionJupiter = selection.ok && selection.access === "production";
  const askBuildFee = productionJupiter && (rule.lane === "BUILD" || dflowEndpoint !== null);
  /* Read at once, as the order's choice reads them. */
  const [referral, fee] = await Promise.all([
    (deps.referral ?? referralFor)(flow, config),
    askBuildFee ? (deps.fee ?? buildFeeFor)(flow, inputMint, outputMint, handle) : Promise.resolve(null),
  ]);
  const askOrder = () => askOnceMoreAfterRate(() => fetchQuote({ inputMint, outputMint, amountRaw, referral, excludeRouters: QUOTE_EXCLUDED_ROUTERS }, selection));
  /* Mirror chooseExecutableOrder: ONDO / PRESTOCK / AS_NOW route through DFlow first in primary mode and race /order in auto mode. */
  if (rule.lane !== "BUILD") {
    if (dflowEndpoint && fee?.ok) {
      const dollars = (deps.dollars ?? inputDollarsOf)(inputMint, amountRaw).catch(() => null);
      if (dflowMode === "primary" || jupiterIsLow) {
        const dflowRes = await (deps.fetchDFlowQuote ?? fetchDFlowSpotQuote)({ inputMint, outputMint, amountRaw, fee: fee.fee }, dflowEndpoint, {
          timeoutMs: DFLOW_PRIMARY_QUOTE_TIMEOUT_MS,
        });
        if (dflowRes.ok) {
          return { ok: true, order: await withInputDollars(dflowRes.quote, null, dollars), flow, lane: "BUILD" };
        }
      } else {
        const [dflowRes, orderRes] = await Promise.all([
          (deps.fetchDFlowQuote ?? fetchDFlowSpotQuote)({ inputMint, outputMint, amountRaw, fee: fee.fee }, dflowEndpoint, {
            timeoutMs: DFLOW_PRIMARY_QUOTE_TIMEOUT_MS,
          }),
          askOrder(),
        ]);
        if (dflowRes.ok) {
          if (
            orderRes.ok &&
            preferOrder(
              { outputRaw: dflowRes.quote.outAmountRaw, feeBps: dflowRes.quote.ryntraFee.basisPoints },
              { outputRaw: orderRes.order.outAmountRaw, feeBps: orderRes.order.ryntraFee.basisPoints, referral: orderRes.order.ryntraFee.mechanism === "JUPITER_REFERRAL" && orderRes.order.ryntraFee.state === "QUOTED" },
            )
          ) {
            return { ok: true, order: withFlowFee(orderRes.order, flow), flow, lane: "ORDER" };
          }
          return { ok: true, order: await withInputDollars(dflowRes.quote, orderRes.ok ? orderRes.order : null, dollars), flow, lane: "BUILD" };
        }
        return orderRes.ok ? { ok: true, order: orderRes.order, flow, lane: "ORDER" } : { ok: false, failure: orderRes, flow };
      }
    }
    const result = await askOrder();
    return result.ok ? { ok: true, order: result.order, flow, lane: "ORDER" } : { ok: false, failure: result, flow };
  }
  if (!fee || !fee.ok) {
    const result = await askOrder();
    return result.ok ? { ok: true, order: result.order, flow, lane: "ORDER" } : { ok: false, failure: result, flow };
  }
  const lanes = deps.lanes ?? swapLanesInForce();
  const skipJupiterFirst = dflowEndpoint !== null && (dflowMode === "primary" || jupiterIsLow);

  const dollars = lanes === "build" || dflowEndpoint !== null ? (deps.dollars ?? inputDollarsOf)(inputMint, amountRaw).catch(() => null) : null;
  const askBuildOnce = () => (deps.fetchBuild ?? fetchJupiterBuild)({ inputMint, outputMint, amountRaw, taker: null, fee: fee.fee }, selection);
  const askBuildWithRetry = () => askOnceMoreAfterRate(askBuildOnce) as Promise<JupiterBuildResult>;
  const askDFlowQuote = () =>
    dflowEndpoint
      ? (deps.fetchDFlowQuote ?? fetchDFlowSpotQuote)({ inputMint, outputMint, amountRaw, fee: fee.fee }, dflowEndpoint, {
          timeoutMs: DFLOW_PRIMARY_QUOTE_TIMEOUT_MS,
        })
      : Promise.resolve(null);

  const pickBestQuote = async (
    candidate: JupiterOrderQuote,
    order: JupiterOrderResult | null,
  ): Promise<Readonly<{ ok: true; order: JupiterOrderQuote; flow: FeeFlow; lane: "BUILD" | "ORDER" }>> => {
    if (
      order?.ok &&
      preferOrder(
        { outputRaw: candidate.outAmountRaw, feeBps: candidate.ryntraFee.basisPoints },
        { outputRaw: order.order.outAmountRaw, feeBps: order.order.ryntraFee.basisPoints, referral: order.order.ryntraFee.mechanism === "JUPITER_REFERRAL" && order.order.ryntraFee.state === "QUOTED" },
      )
    ) {
      return { ok: true, order: withFlowFee(order.order, flow), flow, lane: "ORDER" };
    }
    return { ok: true, order: await withInputDollars(candidate, order?.ok ? order.order : null, dollars), flow, lane: "BUILD" };
  };

  if (skipJupiterFirst) {
    const askBeside = orderAskedBeside(rule, lanes) && !jupiterIsLow;
    const [dflowRes, beside] = await Promise.all([
      askDFlowQuote(),
      askBeside ? askOrder() : Promise.resolve(null),
    ]);
    if (dflowRes?.ok) return pickBestQuote(dflowRes.quote, beside);
    const build = await askBuildWithRetry();
    const order = beside ?? (orderStandsIn(build, lanes) ? await askOrder() : null);
    if (!build.ok) {
      if (order?.ok) return { ok: true, order: withFlowFee(order.order, flow), flow, lane: "ORDER" };
      return { ok: false, failure: laneFailure(order && !order.ok ? order : null, build), flow };
    }
    return pickBestQuote(build.answer.quote, order);
  }

  const [initialBuild, dflowRes, beside] = await Promise.all([
    dflowEndpoint ? askBuildOnce() : askBuildWithRetry(),
    askDFlowQuote(),
    orderAskedBeside(rule, lanes) ? askOrder() : Promise.resolve(null),
  ]);
  const build =
    dflowEndpoint && !initialBuild.ok && initialBuild.code === "RATE_LIMITED" && (!dflowRes || !dflowRes.ok)
      ? await retryBuildAfterRate(initialBuild, askBuildOnce, JUPITER_RETRY_WAIT_MAX_MS)
      : initialBuild;
  const winnerQuote: JupiterOrderQuote | null =
    dflowRes?.ok && (!build.ok || BigInt(dflowRes.quote.outAmountRaw) >= BigInt(build.answer.quote.outAmountRaw))
      ? dflowRes.quote
      : build.ok
        ? build.answer.quote
        : null;
  const order = beside ?? (!winnerQuote && orderStandsIn(build, lanes) ? await askOrder() : null);
  if (winnerQuote) return pickBestQuote(winnerQuote, order);
  if (order?.ok) return { ok: true, order: withFlowFee(order.order, flow), flow, lane: "ORDER" };
  const buildFailure = build.ok ? null : build;
  if (buildFailure) return { ok: false, failure: laneFailure(order && !order.ok ? order : null, buildFailure), flow };
  /* Unreachable when winnerQuote is null, kept type-safe. */
  return { ok: false, failure: dflowRes && !dflowRes.ok ? dflowRes : { ok: false, code: "NO_ROUTE", reason: "No swap route found.", errorCode: null, status: 400, access: "production", router: null }, flow };
}

/**
 * Whether a 409 gate refusal came from DFlow's provider bytes, simulation, fee proof, or intent — as opposed to
 * wallet lock, asset pause, or plan rules — so prepare can cleanly retry once on Jupiter.
 */
export function isDFlowProviderGateRefusal(
  refusal: Readonly<{ status: number; code: string }>,
  order: Readonly<{ provider?: string }> | null,
): boolean {
  if (order?.provider !== "dflow" || refusal.status !== 409) return false;
  return /^(?:TRANSACTION_|SIMULATION_FAILED$|SIMULATION_EFFECT_|INTENT_REFUSED$)/.test(refusal.code);
}
