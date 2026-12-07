/**
 * An action's ticket and its signed bytes: a market created by any wallet, its result named and what it owes
 * collected, liquidity added and withdrawn, an LP position's residuals, a pair redeemed.
 *
 * The path is the one a trade walks (`ticket.server.ts`): the chain is read, the exact bytes are built here, checked
 * byte by byte (`check.ts`), run on mainnet without a signature against the wallet's real balances, and what the run
 * moved is judged against the action (`effects.ts`). Only then is there a ticket. The server never signs and never
 * holds anything: who may name a result or withdraw a position is the program's to decide, and the wallet's signature
 * over the exact bytes is the proof — never a claim in a request.
 *
 * The bytes a wallet hands back are read again with the same check against the ticket's sealed terms, the signature is
 * verified over exactly those bytes, and those bytes are the ones relayed.
 *
 * The emergency stop (`RYNTRA_PMAMM=closed`) holds a new market and added liquidity only. Withdrawing, residuals,
 * redeeming, naming a result and collecting are ways out and are never stopped.
 *
 * A ticket's `facts`, by action (raw units as decimal strings):
 * - create — `marketId`, `question`, `endsAt`, `openingBps`, `liquidity`, `memo`, `shares`, `excessYes`, `excessNo`,
 *   `poolValue`, `expectedLossPerDay`;
 * - add — `amount`, `shares`, `partBps`, `excessYes`, `excessNo`, `yes`, `endsAt`, `poolValue`, `expectedLossPerDay`,
 *   `firstDeposit`, `toleranceBps` (how far the pool's chance may move before the deposit is not sent),
 *   `programHoldsPrice` (false: the program itself takes no price and no minimum on a deposit);
 * - withdraw — `shareBps`, `shares`, `yesOut`, `noOut` (what the position mints), `pairs` (redeemed beside it),
 *   `redeemsHeld` (whether tokens the wallet held before are redeemed too), `toleranceBps`, `closes`;
 * - residuals — `yesOut`, `noOut`, `pairs`, `redeemsHeld`, `toleranceBps`;
 * - redeem — `pairs`, `held`;
 * - resolve — `side`, `question`, `endedAt`;
 * - collect — `residuals`, `winner`, `paid`, `cascade` (true when the collection first gives an outcome of a resolved
 *   group its result).
 */

import { randomBytes } from "node:crypto";

import { verifyAsync } from "@noble/ed25519";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";

import { failure, type PredictionFailure } from "../failure.ts";
import {
  checkAction,
  creationMemo,
  marketName,
  creationProblem,
  DEFAULT_TOLERANCE_BPS,
  intentOf,
  isNewRisk,
  priceMoved,
  PROGRAM_FACTS,
  smallestDeposit,
  termsOf,
  textRefusal,
  type ActionPay,
  type PriceGuard,
  type ActionRequest,
  type ActionTerms,
  type PmAmmActionTicket,
} from "./action.ts";
import { base58 } from "./base58.ts";
import { addBytes, budgetFor, collectBytes, createBytes, MAX_TX_BYTES, redeemBytes, residualsBytes, resolveBytes, unitsFromSimulation, withdrawBytes, type OwnAccounts } from "./build.ts";
import { accountsExist, lamportsOf, latestBlockhash, readGroup, readLpPosition, readMarket, readMint, readTokenBalances, simulate, type Simulation } from "./chain.server.ts";
import type { CreatorIntent, PoolIntent } from "./check.ts";
import { CREATION_RENT_LAMPORTS, MAX_UNITS, MIN_DEPOSIT_RAW, PM_AMM_RISK, PM_AMM_SWITCH_ENV, PRIORITY_FEE_CEILING_LAMPORTS, UNITS_FALLBACK, USDC_MINT } from "./constants.ts";
import { judgeAction, movesOf, type ActionEffects, type Moves } from "./effects.ts";
import { ata, cascadeFor, daoFeeAccount, marketAddress, marketKeys, marketKeysHold, pendingResiduals, winner, type GroupState, type LpPositionState, type MarketState } from "./market.ts";
import { depositPrice, estimateDeposit, leastOf } from "./math.ts";
import { walletCore } from "./signed.ts";
import { simulationRefusal, validWallet } from "./ticket.server.ts";

export type Result<T> = Readonly<{ ok: true; value: T }> | PredictionFailure;

/** Everything a ticket reads of the chain; the tests bring their own. */
export type ActionChain = Readonly<{
  /** Whether new risk may be taken now (the emergency stop). */
  open(): boolean;
  market(address: string): Promise<MarketState | null>;
  group(address: string): Promise<GroupState | null>;
  lp(market: string, owner: string): Promise<LpPositionState | null>;
  exist(addresses: readonly string[]): Promise<readonly boolean[]>;
  balances(addresses: readonly string[]): Promise<readonly (bigint | null)[]>;
  lamports(address: string): Promise<number>;
  mint(mint: string): Promise<Readonly<{ decimals: number; supply: bigint }> | null>;
  blockhash(): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: number }>>;
  simulate(bytes: Uint8Array, watch: readonly string[]): Promise<Simulation>;
  /** A new market's id: its address derives from it, so it is drawn at random. */
  marketId(): bigint;
}>;

export const liveChain: ActionChain = {
  open: () => process.env[PM_AMM_SWITCH_ENV]?.trim().toLowerCase() !== "closed",
  market: (address) => readMarket(address),
  group: (address) => readGroup(address),
  lp: (market, owner) => readLpPosition(market, owner),
  exist: (addresses) => accountsExist(addresses),
  balances: (addresses) => readTokenBalances(addresses),
  lamports: (address) => lamportsOf(address),
  mint: (mint) => readMint(mint),
  blockhash: () => latestBlockhash(),
  simulate: (bytes, watch) => simulate(bytes, watch),
  marketId: () => {
    const id = randomBytes(8).readBigUInt64LE() >> 1n;
    return id === 0n ? 1n : id;
  },
};

const closed = () => failure("UNAVAILABLE", "New pm-AMM markets and liquidity are switched off right now.");
const unavailable = () => failure("PROVIDER_UNAVAILABLE", "pm-AMM is unavailable right now.");
const now = () => Math.floor(Date.now() / 1000);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const toB64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const least = (a: bigint, b: bigint) => (a < b ? a : b);

/** The network's fee for one signature, lamports. */
const SIGNATURE_FEE_LAMPORTS = 5_000n;
/** Raw units a redemption beside a withdrawal leaves unredeemed, so a rounding of the accrual between the build and the chain cannot fail it. */
const PAIR_CUSHION_RAW = 2n;

const NOTHING_RELEASED = "Nothing has been released to this position yet.";

/** The program's refusal of an action, in the words the person reads. */
export function actionRefusal(logs: readonly string[], error: string | null): PredictionFailure {
  const text = logs.join("\n");
  const code = /Error Code: (\w+)/.exec(text)?.[1] ?? null;
  if (code === "NoResidualsToClaim") return failure("ORDER_REFUSED", NOTHING_RELEASED);
  if (code === "GroupNotResolved") return failure("ORDER_REFUSED", "The market has no result yet.");
  if (code === "MarketAlreadyResolved") return failure("QUOTE_EXPIRED", "The market has its result now; ask for a fresh ticket.");
  if (code === "Unauthorized") return failure("FORBIDDEN", "This wallet is not the one the market allows to do this.");
  if (code === "MarketNotExpired") return failure("ORDER_REFUSED", "The market has not ended yet.");
  if (code === "LegMustCascadeResolve") return failure("ORDER_REFUSED", "An outcome of a group resolves with its group.");
  if (code === "InvalidDuration") return failure("VALIDATION_ERROR", "The program takes a market of 5 minutes to 50 years.");
  if (code === "InvalidName") return failure("VALIDATION_ERROR", "The program takes a question of 1–64 bytes.");
  if (code === "InvalidPrice") return failure("VALIDATION_ERROR", "The program opens a market at 1–99 %.");
  if (code === "InvalidBudget") return failure("VALIDATION_ERROR", "The amount is below what the program takes.");
  if (code === "InsufficientLiquidity") return failure("ORDER_REFUSED", "The position holds less than this.");
  if (/already in use/i.test(text)) return failure("QUOTE_EXPIRED", "That market's address was taken; ask for a fresh ticket.");
  return simulationRefusal(logs, error);
}

/* ------------------------------------------------------------------ the proof of one set of bytes */

type Own = Readonly<{ collateral: string; yes: string; no: string }>;

function ownOf(owner: string, collateralMint: string, market: string): Own {
  const keys = marketKeys(market);
  return { collateral: ata(collateralMint, owner), yes: ata(keys.yesMint, owner), no: ata(keys.noMint, owner) };
}

type Scene = Readonly<{
  owner: string;
  own: Own;
  watch: readonly string[];
  before: Readonly<{ collateral: bigint | null; yes: bigint | null; no: bigint | null }>;
  lamportsBefore: number;
  blockhash: string;
  lastValidBlockHeight: number;
}>;

/** The wallet's own balances now and a blockhash: what every simulation of an action starts from. */
async function sceneOf(chain: ActionChain, owner: string, collateralMint: string, market: string): Promise<Scene> {
  const own = ownOf(owner, collateralMint, market);
  const [hash, balances] = await Promise.all([chain.blockhash(), chain.balances([own.collateral, own.yes, own.no])]);
  const lamportsBefore = await chain.lamports(owner);
  return {
    owner,
    own,
    watch: [own.collateral, own.yes, own.no, owner],
    before: { collateral: balances[0] ?? null, yes: balances[1] ?? null, no: balances[2] ?? null },
    lamportsBefore,
    blockhash: hash.blockhash,
    lastValidBlockHeight: hash.lastValidBlockHeight,
  };
}

const movesIn = (scene: Scene, run: Simulation): Moves => movesOf(scene.before, { collateral: run.balances[0] ?? null, yes: run.balances[1] ?? null, no: run.balances[2] ?? null });

type Proven = Readonly<{ bytes: Uint8Array; units: number; moves: Moves; lamports: bigint }>;

/**
 * One action proven: a first run at the network's full compute limit measures the units, the final bytes carry that
 * limit, pass the byte check, run again, and the moves of the wallet's own accounts are judged.
 */
async function prove(chain: ActionChain, scene: Scene, build: (units: number) => Uint8Array, intent: CreatorIntent | PoolIntent, effects: ActionEffects, fallback: number): Promise<Result<Proven>> {
  const draft = await chain.simulate(build(MAX_UNITS), scene.watch);
  if (!draft.ok) return actionRefusal(draft.logs, draft.error);
  const units = unitsFromSimulation(draft.unitsConsumed, fallback);
  const bytes = build(units);
  const checked = checkAction(bytes, intent);
  if (!checked.ok) return failure("ORDER_REFUSED", `The ticket failed its own check (${checked.reason}).`);
  const final = await chain.simulate(bytes, scene.watch);
  if (!final.ok) return actionRefusal(final.logs, final.error);
  const moves = movesIn(scene, final);
  const verdict = judgeAction(moves, effects);
  if (!verdict.ok) return failure("ORDER_REFUSED", `The simulation disagrees with the ticket: ${verdict.detail}.`);
  return { ok: true, value: { bytes, units, moves, lamports: BigInt(final.lamports[3] ?? scene.lamportsBefore) - BigInt(scene.lamportsBefore) } };
}

function ticketOf(intent: CreatorIntent | PoolIntent, scene: Scene, proven: Proven, pay: ActionPay, facts: PmAmmActionTicket["facts"], guard: PriceGuard | null = null): PmAmmActionTicket {
  const terms = termsOf(intent, guard);
  const budget = budgetFor(proven.units);
  const fee = SIGNATURE_FEE_LAMPORTS + (BigInt(budget.units) * BigInt(budget.microLamports) + 999_999n) / 1_000_000n;
  return {
    provider: "pm-amm",
    action: terms.kind,
    owner: terms.owner,
    market: terms.market,
    transaction: toB64(proven.bytes),
    blockhash: scene.blockhash,
    lastValidBlockHeight: scene.lastValidBlockHeight,
    units: proven.units,
    transactions: 1,
    pay,
    moves: { collateral: proven.moves.collateral.toString(), yes: proven.moves.yes.toString(), no: proven.moves.no.toString() },
    solLamports: proven.lamports.toString(),
    /* The run charges the network's fee to the signer; what else left the wallet opened the action's accounts. */
    rentLamports: (-proven.lamports - fee).toString(),
    networkFeeLamports: fee.toString(),
    facts,
    program: PROGRAM_FACTS,
    terms,
    risk: PM_AMM_RISK,
  };
}

async function payOf(chain: ActionChain, mint: string): Promise<ActionPay | null> {
  if (mint === USDC_MINT) return { mint, symbol: "USDC", decimals: 6 };
  const info = await chain.mint(mint);
  return info ? { mint, symbol: null, decimals: info.decimals } : null;
}

async function ownAccounts(chain: ActionChain, own: Own): Promise<OwnAccounts> {
  const [collateral, yes, no] = await chain.exist([own.collateral, own.yes, own.no]);
  return { collateral: Boolean(collateral), yes: Boolean(yes), no: Boolean(no) };
}

/** A market as the chain holds it, with its own mints and vault. */
async function marketOf(chain: ActionChain, address: string): Promise<Result<MarketState>> {
  const market = await chain.market(address);
  if (!market || !marketKeysHold(market)) return failure("NOT_FOUND", "No such market.");
  return { ok: true, value: market };
}

/** A market with no liquidity yet, as a deposit's estimate reads it. */
function unopened(endTs: number, openingBps: number): MarketState {
  return { resolved: false, lZero: 0n, totalLpShares: 0n, reserveYes: 0n, reserveNo: 0n, endTs, lastAccrualTs: 0, initialPriceBps: openingBps } as unknown as MarketState;
}

function depositFacts(state: MarketState, amount: bigint, nowSeconds: number) {
  const estimate = estimateDeposit(state, nowSeconds, amount);
  const left = state.endTs - nowSeconds;
  return {
    shares: estimate ? Math.floor(estimate.shares).toString() : null,
    partBps: estimate ? Math.round(estimate.part * 10_000) : null,
    excessYes: estimate ? estimate.excessYes.toString() : null,
    excessNo: estimate ? estimate.excessNo.toString() : null,
    yes: estimate ? estimate.yes : null,
    poolValue: estimate ? Math.floor(estimate.value).toString() : null,
    expectedLossPerDay: estimate && left > 0 ? Math.floor((estimate.value * Math.min(86_400, left)) / (2 * left)).toString() : null,
  };
}

/* ------------------------------------------------------------------ each action */

async function createTicket(chain: ActionChain, request: Extract<ActionRequest, { action: "create" }>, nowSeconds: number): Promise<Result<PmAmmActionTicket>> {
  const question = request.question.trim();
  const collateralMint = request.collateral ?? USDC_MINT;
  /* Any classic SPL coin the program takes: its decimals are read from the mint, and the tokens of the market take the same. */
  const pay = await payOf(chain, collateralMint);
  if (!pay) return failure("VALIDATION_ERROR", "The program takes a classic SPL coin as a market's collateral.");
  const problem = creationProblem(question, request.endTs, request.openingBps, request.liquidity, nowSeconds, pay);
  if (problem) return failure("VALIDATION_ERROR", problem.message);
  const unplain = textRefusal("The rule", request.rule ?? "") ?? textRefusal("The source", request.source ?? "");
  if (unplain) return failure("VALIDATION_ERROR", unplain);
  if (collateralMint !== USDC_MINT) {
    const [feeAccount] = await chain.exist([daoFeeAccount(collateralMint)]);
    if (!feeAccount) return failure("ORDER_REFUSED", "The protocol has no fee account for this coin yet, so a market in it could not trade.");
  }
  let marketId = 0n;
  for (let i = 0; i < 3 && marketId === 0n; i += 1) {
    const candidate = chain.marketId();
    const [taken] = await chain.exist([marketAddress(candidate)]);
    if (!taken) marketId = candidate;
  }
  if (marketId === 0n) return unavailable();
  /* The name holds the program's 64 bytes; a longer question is cut there, and rides whole in the memo. */
  const name = marketName(question);
  const memo = creationMemo(request.rule, request.source, question);
  const scene = await sceneOf(chain, request.owner, collateralMint, marketAddress(marketId));
  const intent: CreatorIntent = { kind: "create", creator: request.owner, marketId, endTs: request.endTs, name, initialPriceBps: request.openingBps, liquidity: request.liquidity, collateralMint, memo };
  const build = (text: string | null) => (units: number) =>
    createBytes({ creator: request.owner, marketId, endTs: request.endTs, name, initialPriceBps: request.openingBps, liquidity: request.liquidity, collateralMint, memo: text, blockhash: scene.blockhash, budget: budgetFor(units) });
  if (memo !== null) {
    /* The memo rides in the same transaction as the creation; what fits is what the network's size leaves beside the name. */
    const room = MAX_TX_BYTES - build(null)(MAX_UNITS).length - 36;
    const size = new TextEncoder().encode(memo).length;
    if (size > room) return failure("VALIDATION_ERROR", `The question, the rule and the source take ${size} bytes; ${Math.max(0, room)} fit in the creation.`);
  }
  /* A creation opens seven accounts: a wallet short of their rent is told so, with the figure, before anything runs. */
  const needs = CREATION_RENT_LAMPORTS + Number(SIGNATURE_FEE_LAMPORTS) + PRIORITY_FEE_CEILING_LAMPORTS;
  if (scene.lamportsBefore < needs) {
    const sol = (lamports: number) => (lamports / 1e9).toFixed(4);
    return failure("ORDER_REFUSED", `Not enough SOL: a market's rent and the network fee take about ${sol(needs)} SOL; this wallet has ${sol(scene.lamportsBefore)}.`);
  }
  const proven = await prove(chain, scene, build(memo), intent, { kind: "create", amount: request.liquidity }, UNITS_FALLBACK.create);
  if (!proven.ok) return proven;
  const deposit = depositFacts(unopened(request.endTs, request.openingBps), request.liquidity, nowSeconds);
  return {
    ok: true,
    value: ticketOf(intent, scene, proven.value, pay, {
      marketId: marketId.toString(),
      question,
      endsAt: iso(request.endTs),
      openingBps: request.openingBps,
      liquidity: request.liquidity.toString(),
      memo,
      shares: request.liquidity.toString(),
      excessYes: deposit.excessYes,
      excessNo: deposit.excessNo,
      poolValue: deposit.poolValue,
      expectedLossPerDay: deposit.expectedLossPerDay,
    }),
  };
}

async function resolveTicket(chain: ActionChain, request: Extract<ActionRequest, { action: "resolve" }>, nowSeconds: number): Promise<Result<PmAmmActionTicket>> {
  const read = await marketOf(chain, request.market);
  if (!read.ok) return read;
  const market = read.value;
  if (market.authority !== request.owner) return failure("FORBIDDEN", "Only the wallet that created the market names its result.");
  if (market.resolved) return failure("ORDER_REFUSED", "The market already has its result.");
  if (nowSeconds < market.endTs) return failure("ORDER_REFUSED", "The market has not ended yet.");
  if (market.group) return failure("ORDER_REFUSED", "An outcome of a group resolves with its group.");
  const pay = await payOf(chain, market.collateralMint);
  if (!pay) return unavailable();
  const scene = await sceneOf(chain, request.owner, market.collateralMint, market.address);
  const intent: CreatorIntent = { kind: "resolve", creator: request.owner, market, side: request.side };
  const proven = await prove(chain, scene, (units) => resolveBytes(request.owner, market, request.side, scene.blockhash, budgetFor(units)), intent, { kind: "resolve" }, UNITS_FALLBACK.resolve);
  if (!proven.ok) return proven;
  return { ok: true, value: ticketOf(intent, scene, proven.value, pay, { side: request.side, question: market.name, endedAt: iso(market.endTs) }) };
}

async function collectTicket(chain: ActionChain, request: Extract<ActionRequest, { action: "collect" }>, nowSeconds: number): Promise<Result<PmAmmActionTicket>> {
  const read = await marketOf(chain, request.market);
  if (!read.ok) return read;
  const market = read.value;
  /* An outcome of a resolved group has its result only once someone cascades it: the collection does, first, when no one has. */
  const cascade = !market.resolved && market.group ? cascadeFor(market, await chain.group(market.group), nowSeconds) : null;
  const won = winner(market) ?? cascade?.side ?? null;
  if (!won) return failure("ORDER_REFUSED", "The market has no result yet.");
  const pay = await payOf(chain, market.collateralMint);
  if (!pay) return unavailable();
  const lp = await chain.lp(market.address, request.owner);
  const pending = lp ? pendingResiduals(market, lp) : { yes: 0n, no: 0n };
  /* The cascade's final accrual releases the whole pool to its LPs, so a position with shares has residuals after it. */
  const owed = pending.yes > 0n || pending.no > 0n || Boolean(cascade && lp && lp.shares > 0n);
  const scene = await sceneOf(chain, request.owner, market.collateralMint, market.address);
  const held = (won === "yes" ? scene.before.yes : scene.before.no) ?? 0n;
  const holds = (scene.before.yes ?? 0n) > 0n || (scene.before.no ?? 0n) > 0n;
  if (!owed && !holds) return failure("ORDER_REFUSED", "Nothing left to collect on this market.");
  const exist = await ownAccounts(chain, scene.own);
  const attempt = async (residuals: boolean) => {
    const intent: PoolIntent = { kind: "collect", owner: request.owner, market, residuals, cascade: cascade?.leg ?? null };
    const build = (units: number) => collectBytes(request.owner, market, exist, scene.blockhash, budgetFor(units), residuals, cascade ? { group: cascade.group, leg: cascade.leg } : null);
    return { intent, residuals, proven: await prove(chain, scene, build, intent, { kind: "collect", held }, UNITS_FALLBACK.collect) };
  };
  let tried = await attempt(owed);
  /* The program refuses an empty claim of residuals: a position the accrual owes nothing collects its tokens alone. */
  if (!tried.proven.ok && owed && holds && tried.proven.message === NOTHING_RELEASED) tried = await attempt(false);
  if (!tried.proven.ok) return tried.proven;
  const facts = { residuals: tried.residuals, winner: won, paid: tried.proven.value.moves.collateral.toString(), cascade: cascade !== null };
  return { ok: true, value: ticketOf(tried.intent, scene, tried.proven.value, pay, facts) };
}

async function addTicket(chain: ActionChain, request: Extract<ActionRequest, { action: "add" }>, nowSeconds: number): Promise<Result<PmAmmActionTicket>> {
  const tolerance = request.slippageBps ?? DEFAULT_TOLERANCE_BPS;
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 10_000) return failure("VALIDATION_ERROR", "Slippage is 0–100 %.");
  const read = await marketOf(chain, request.market);
  if (!read.ok) return read;
  const market = read.value;
  if (market.resolved) return failure("ORDER_REFUSED", "The market has its result; it takes no more liquidity.");
  if (nowSeconds >= market.endTs) return failure("ORDER_REFUSED", "The market has ended; it takes no more liquidity.");
  const pay = await payOf(chain, market.collateralMint);
  if (!pay) return unavailable();
  if (request.amount < MIN_DEPOSIT_RAW) return failure("VALIDATION_ERROR", smallestDeposit(pay));
  /* The chance the deposit is priced at now: sealed with the ticket, and read again before the send (`priceMoved`). */
  const yes = depositPrice(market, nowSeconds);
  if (yes === null) return failure("ORDER_REFUSED", "The market takes no more liquidity.");
  const guard: PriceGuard = { yesPpm: Math.round(yes * 1_000_000), toleranceBps: tolerance };
  const lp = await chain.lp(market.address, request.owner);
  const scene = await sceneOf(chain, request.owner, market.collateralMint, market.address);
  const intent: PoolIntent = { kind: "add", owner: request.owner, market, amount: request.amount };
  const proven = await prove(chain, scene, (units) => addBytes(request.owner, market, request.amount, scene.blockhash, budgetFor(units)), intent, { kind: "add", amount: request.amount }, UNITS_FALLBACK.add);
  if (!proven.ok) return proven;
  return {
    ok: true,
    value: ticketOf(
      intent,
      scene,
      proven.value,
      pay,
      { amount: request.amount.toString(), ...depositFacts(market, request.amount, nowSeconds), endsAt: iso(market.endTs), firstDeposit: lp === null, toleranceBps: tolerance, programHoldsPrice: false },
      guard,
    ),
  };
}

/**
 * The pairs a withdrawal or the residuals redeem beside them: the pairs among what the run itself minted — and, only
 * when the person asked (`held`), those made with the «Yes» and «No» the wallet held before — less the person's own
 * margin, so a trade that lands first does not fail the withdrawal, and a rounding's worth.
 */
function pairsOf(scene: Scene, out: Moves, slippageBps: number, held: boolean): bigint {
  const both = held ? least((scene.before.yes ?? 0n) + out.yes, (scene.before.no ?? 0n) + out.no) : least(out.yes, out.no);
  if (both <= PAIR_CUSHION_RAW) return 0n;
  return least(leastOf(both, slippageBps), both - PAIR_CUSHION_RAW);
}

async function withdrawTicket(chain: ActionChain, request: Extract<ActionRequest, { action: "withdraw" | "residuals" }>): Promise<Result<PmAmmActionTicket>> {
  const read = await marketOf(chain, request.market);
  if (!read.ok) return read;
  const market = read.value;
  const withdraws = request.action === "withdraw";
  if (withdraws && market.resolved) return failure("ORDER_REFUSED", "The market has its result: collect what it owes this wallet.");
  const lp = await chain.lp(market.address, request.owner);
  if (!lp || (withdraws && lp.shares === 0n)) return failure("ORDER_REFUSED", "This wallet has no liquidity on this market.");
  let shares = 0n;
  if (request.action === "withdraw") {
    if (!Number.isInteger(request.shareBps) || request.shareBps < 1 || request.shareBps > 10_000) return failure("VALIDATION_ERROR", "The part to withdraw is 0.01–100 %.");
    shares = request.shareBps === 10_000 ? lp.shares : (lp.shares * BigInt(request.shareBps)) / 10_000n;
    if (shares <= 0n) return failure("VALIDATION_ERROR", "That part of the position is too small to withdraw.");
  }
  const slippage = request.slippageBps ?? DEFAULT_TOLERANCE_BPS;
  if (!Number.isInteger(slippage) || slippage < 0 || slippage > 10_000) return failure("VALIDATION_ERROR", "Slippage is 0–100 %.");
  const redeemsHeld = request.redeem && request.redeemHeld === true;
  const pay = await payOf(chain, market.collateralMint);
  if (!pay) return unavailable();
  const scene = await sceneOf(chain, request.owner, market.collateralMint, market.address);
  const exist = await ownAccounts(chain, scene.own);
  const build = (pairs: bigint) => (units: number) =>
    withdraws ? withdrawBytes(request.owner, market, shares, pairs, exist, scene.blockhash, budgetFor(units)) : residualsBytes(request.owner, market, pairs, exist, scene.blockhash, budgetFor(units));

  /* What the program mints for exactly these shares now: the pairs to redeem are read from the run, not from the curve. */
  const measured = await chain.simulate(build(0n)(MAX_UNITS), scene.watch);
  if (!measured.ok) return actionRefusal(measured.logs, measured.error);
  const out = movesIn(scene, measured);
  const pairs = request.redeem ? pairsOf(scene, out, slippage, redeemsHeld) : 0n;
  const intent: PoolIntent = withdraws ? { kind: "withdraw", owner: request.owner, market, shares, pairs } : { kind: "residuals", owner: request.owner, market, pairs };
  const effects = { kind: request.action, pairs, minted: { yes: out.yes, no: out.no }, tolerance: PAIR_CUSHION_RAW };
  const proven = await prove(chain, scene, build(pairs), intent, effects, withdraws ? UNITS_FALLBACK.withdraw : UNITS_FALLBACK.residuals);
  if (!proven.ok) return proven;
  const minted = { yesOut: out.yes.toString(), noOut: out.no.toString(), pairs: pairs.toString(), redeemsHeld, toleranceBps: slippage };
  return {
    ok: true,
    value: ticketOf(intent, scene, proven.value, pay, request.action === "withdraw" ? { shareBps: request.shareBps, shares: shares.toString(), ...minted, closes: shares === lp.shares } : minted),
  };
}

async function redeemTicket(chain: ActionChain, request: Extract<ActionRequest, { action: "redeem" }>): Promise<Result<PmAmmActionTicket>> {
  const read = await marketOf(chain, request.market);
  if (!read.ok) return read;
  const market = read.value;
  const pay = await payOf(chain, market.collateralMint);
  if (!pay) return unavailable();
  const scene = await sceneOf(chain, request.owner, market.collateralMint, market.address);
  const held = least(scene.before.yes ?? 0n, scene.before.no ?? 0n);
  if (held <= 0n) return failure("ORDER_REFUSED", "A pair is one «Yes» and one «No»; this wallet holds no pair on this market.");
  const amount = request.amount ?? held;
  if (amount <= 0n) return failure("VALIDATION_ERROR", "Enter an amount.");
  if (amount > held) return failure("ORDER_REFUSED", "This wallet holds fewer pairs than that.");
  const exist = await ownAccounts(chain, scene.own);
  const intent: PoolIntent = { kind: "redeem", owner: request.owner, market, amount };
  const proven = await prove(chain, scene, (units) => redeemBytes(request.owner, market, amount, exist, scene.blockhash, budgetFor(units)), intent, { kind: "redeem", amount }, UNITS_FALLBACK.redeem);
  if (!proven.ok) return proven;
  return { ok: true, value: ticketOf(intent, scene, proven.value, pay, { pairs: amount.toString(), held: held.toString() }) };
}

/** An action's ticket: exact bytes, checked and simulated on mainnet, with the figures the person reads. */
export async function actionTicket(request: ActionRequest, chain: ActionChain = liveChain, nowSeconds = now()): Promise<Result<PmAmmActionTicket>> {
  if (!validWallet(request.owner)) return failure("VALIDATION_ERROR", "A wallet address is required.");
  if (isNewRisk(request.action) && !chain.open()) return closed();
  try {
    switch (request.action) {
      case "create":
        return await createTicket(chain, request, nowSeconds);
      case "resolve":
        return await resolveTicket(chain, request, nowSeconds);
      case "collect":
        return await collectTicket(chain, request, nowSeconds);
      case "add":
        return await addTicket(chain, request, nowSeconds);
      case "withdraw":
      case "residuals":
        return await withdrawTicket(chain, request);
      case "redeem":
        return await redeemTicket(chain, request);
    }
  } catch (error) {
    if (error instanceof RangeError) return failure("VALIDATION_ERROR", "These terms do not fit one transaction.");
    return unavailable();
  }
}

/* ------------------------------------------------------------------ the signed bytes */

export type AcceptedAction = Readonly<{ wire: Uint8Array; signature: string }>;

/**
 * The bytes a wallet signed for a ticket, before anything sends them. The terms are the ticket's own, from its seal.
 * The market is read from the chain again; the wallet's own guards are set aside (`signed.ts`); what is left must pass
 * the same byte check the unsigned bytes passed; and the signature must be the wallet's over exactly the message it
 * signed. What comes back is that one transaction, to relay as it is.
 */
export async function acceptAction(terms: ActionTerms, signedBase64: string, chain: ActionChain = liveChain, nowSeconds = now()): Promise<Result<AcceptedAction>> {
  if (isNewRisk(terms.kind) && !chain.open()) return closed();
  let signed: VersionedTransaction;
  try {
    signed = VersionedTransaction.deserialize(Uint8Array.from(Buffer.from(signedBase64, "base64")));
  } catch {
    return failure("ORDER_REFUSED", "signed:UNREADABLE");
  }
  let market: MarketState | null = null;
  if (terms.kind !== "create") {
    try {
      market = await chain.market(terms.market);
    } catch {
      return failure("PROVIDER_UNAVAILABLE", "network");
    }
    if (!market || !marketKeysHold(market)) return failure("NOT_FOUND", "market");
    /* A deposit whose pool has moved past the person's tolerance since the ticket is not sent (`priceMoved`). */
    if (priceMoved(terms, market, nowSeconds)) return failure("QUOTE_EXPIRED", "The pool's price moved since this ticket; ask for a fresh one.");
    /* An outcome someone has cascaded meanwhile needs no cascade: these bytes would only fail. */
    if (terms.kind === "collect" && terms.leg !== null && market.resolved) return failure("QUOTE_EXPIRED", "The market has its result now; ask for a fresh ticket.");
  }
  const intent = intentOf(terms, market);
  if (!intent) return failure("ORDER_REFUSED", "signed:SEAL");
  const core = walletCore(signed.message);
  if (!core.ok) return failure("ORDER_REFUSED", "signed:WALLET");
  const checked = checkAction(core.core, intent);
  if (!checked.ok) return failure("ORDER_REFUSED", `signed:${checked.reason}`);
  const signature = signed.signatures[0];
  if (!signature || signature.every((b) => b === 0)) return failure("ORDER_REFUSED", "signed:SIGNATURE");
  const valid = await verifyAsync(signature, signed.message.serialize(), new PublicKey(terms.owner).toBytes()).catch(() => false);
  if (!valid) return failure("ORDER_REFUSED", "signed:SIGNATURE");
  return { ok: true, value: { wire: signed.serialize(), signature: base58(signature) } };
}
