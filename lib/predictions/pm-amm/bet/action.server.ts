/**
 * A pari's ticket and its signed bytes — the path an action walks (`../action.server.ts`): the chain is read, the
 * exact bytes are built here, checked byte by byte (`check.ts`), run on mainnet without a signature, and what the run
 * did to the wallet, the pari's bank, the vault and the position is judged against the plan. Only then is there a
 * ticket. The server never signs and never holds anything: who may launch or name a result is the program's to decide,
 * and the wallet's signature over the exact bytes is the proof.
 *
 * The bytes a wallet hands back must be on the blockhash the ticket was built on, carry the wallet's signature over
 * exactly them (checked before anything is read of the chain), and pass the same check against the ticket's sealed
 * terms; those bytes are the ones relayed.
 *
 * Money only to the person: a stake leaves the wallet for its pari's bank and nowhere else; every payout reaches the
 * wallet's own collateral account and the run must show it arrived there, to the unit, as the program counts it; the
 * one transfer an opening may carry is the launch's rent to Ryntra's judge, and only when the creator chose that.
 *
 * The emergency stop (`RYNTRA_PMAMM=closed`) holds a new pari and a stake only. A launch, a result, a claim, a refund
 * and a void are ways out and are never stopped.
 */

import { randomBytes } from "node:crypto";

import { verifyAsync } from "@noble/ed25519";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";

import { failure, type PredictionFailure } from "../../failure.ts";
import { readDbcCurve, type ChainRead, type DbcCurveCheck } from "../../judge/graduation.server.ts";
import { ruleHash } from "../../rule/hash.ts";
import { canonicalJson, graduatedRule, isGraduatedRule, isPriceRule, pariMemo, priceRule, readRule, ruleName, type Rule } from "../../rule/rule.ts";
import { actionRefusal } from "../action.server.ts";
import { base58 } from "../base58.ts";
import { budgetFor, unitsFromSimulation } from "../build.ts";
import { accountsExist, lamportsOf, latestBlockhash, readMarket, readMint, readTokenBalances } from "../chain.server.ts";
import { MAX_UNITS, PM_AMM_SWITCH_ENV, PRIORITY_FEE_CEILING_LAMPORTS, USDC_MINT } from "../constants.ts";
import { tokenAmount } from "../effects.ts";
import { textProblem } from "../ix.ts";
import { ata, marketAddress, marketKeysHold, type MarketState } from "../market.ts";
import { walletCore } from "../signed.ts";
import { validWallet } from "../ticket.server.ts";
import { pariBytes, type PariPlan, type Prepay } from "./build.ts";
import { readBetPosition, readBetVault, simulateRaw, type RawSimulation } from "./chain.server.ts";
import { phoenixPriced } from "./priced.server.ts";
import { checkPari } from "./check.ts";
import {
  BET_UNITS_FALLBACK,
  DEFAULT_LP_BPS,
  DEFAULT_VOID_GRACE_SECONDS,
  LAUNCH_PREPAY_LAMPORTS,
  LAUNCH_RENT_LAMPORTS,
  MAX_ALLOWLIST,
  MAX_BET_MARKET_SECONDS,
  MAX_BET_NAME_BYTES,
  MAX_COMMIT_SECONDS,
  MAX_VOID_GRACE_SECONDS,
  MIN_BET_MARKET_SECONDS,
  MIN_COMMIT_RAW,
  MIN_COMMIT_SECONDS,
  MIN_VOID_GRACE_SECONDS,
  OPEN_RENT_LAMPORTS,
  PARI_JUDGE_ENV,
  PARI_RISK,
  POSITION_RENT_LAMPORTS,
} from "./constants.ts";
import type { BetSide } from "./ix.ts";
import { betPayout, launchBlock, launchSplit, payoutBasis, rawPriceBps, refundOf, refundOpen, voidAtOf, type LaunchBlock } from "./math.ts";
import type { PariRequest } from "./request.ts";
import { isPariNewRisk, planOf, termsOf, type PariKind, type PariTerms } from "./terms.ts";
import { betPositionAddress, betVaultAddress, decodeBetPosition, decodeBetVault, vaultCollateralAddress, type BetPositionState, type BetVaultState } from "./vault.ts";
import type { PariCollateral } from "./view.ts";

export type Result<T> = Readonly<{ ok: true; value: T }> | PredictionFailure;

/** Everything a pari ticket reads of the chain; the tests bring their own. */
export type BetChain = Readonly<{
  /** Whether new risk may be taken now (the emergency stop). */
  open(): boolean;
  /** Ryntra's judge by its public address; null when none is set up. */
  judge(): string | null;
  vault(address: string): Promise<BetVaultState | null>;
  position(vault: string, owner: string): Promise<BetPositionState | null>;
  market(address: string): Promise<MarketState | null>;
  exist(addresses: readonly string[]): Promise<readonly boolean[]>;
  balances(addresses: readonly string[]): Promise<readonly (bigint | null)[]>;
  lamports(address: string): Promise<number>;
  mint(mint: string): Promise<Readonly<{ decimals: number; supply: bigint }> | null>;
  blockhash(): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: number }>>;
  simulate(bytes: Uint8Array, watch: readonly string[]): Promise<RawSimulation>;
  /** A new vault's or market's id: their addresses derive from it, so it is drawn at random. */
  randomId(): bigint;
  /** Whether Phoenix quotes a mark price for the ticker Ryntra's judge reads; null — cannot tell now (never a refusal). */
  priceKnown?(asset: string): Promise<boolean | null>;
  /** Verifies a coin's Meteora DBC bonding curve on chain for a `graduated_by` pari. */
  dbcCurve?(mint: string, hint?: string | null, launchTx?: string | null): Promise<ChainRead<DbcCurveCheck>>;
}>;

type Env = Readonly<Record<string, string | undefined>>;

/** Ryntra's judge from the environment: a public address, or null. */
export function judgeAddress(env: Env = process.env): string | null {
  const value = env[PARI_JUDGE_ENV]?.trim() ?? "";
  return validWallet(value) ? value : null;
}

export const liveBetChain: BetChain = {
  open: () => process.env[PM_AMM_SWITCH_ENV]?.trim().toLowerCase() !== "closed",
  judge: () => judgeAddress(),
  vault: (address) => readBetVault(address),
  position: (vault, owner) => readBetPosition(vault, owner),
  market: (address) => readMarket(address),
  exist: (addresses) => accountsExist(addresses),
  balances: (addresses) => readTokenBalances(addresses),
  lamports: (address) => lamportsOf(address),
  mint: (mint) => readMint(mint),
  blockhash: () => latestBlockhash(),
  simulate: (bytes, watch) => simulateRaw(bytes, watch),
  priceKnown: (asset) => phoenixPriced(asset),
  dbcCurve: (mint, hint, launchTx) => readDbcCurve(mint, hint, undefined, launchTx),
  randomId: () => {
    const id = randomBytes(8).readBigUInt64LE() >> 1n;
    return id === 0n ? 1n : id;
  },
};

const closed = () => failure("UNAVAILABLE", "New pari and stakes are switched off right now.");
const unavailable = () => failure("PROVIDER_UNAVAILABLE", "pm-AMM is unavailable right now.");
const now = () => Math.floor(Date.now() / 1000);
const toB64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const sol = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(4);

/** The network's fee for one signature, lamports. */
const SIGNATURE_FEE_LAMPORTS = 5_000n;
/** How long a ticket's bytes may be signed after the server built them, seconds: well within their blockhash's life. */
export const PARI_SIGNABLE_SECONDS = 45;
/** The longest a send may take to land, seconds: a blockhash's whole life at slow blocks. */
export const LANDING_SECONDS = 75;
/**
 * How far before its round minute a price pari's market is set to end, seconds. The bar that closes at the minute the
 * name carries decides (`../../rule/rule.ts`); the market's end is fixed when the opening lands. Bytes signed at the
 * last second of their 45 s and landing at the end of their 75 s still end the market a minute early — the minute is
 * room for the chain's clock running ahead of ours. The run on mainnet holds it on the chain's own clock, and the send
 * refuses bytes that could no longer make it.
 */
export const END_BEFORE_MINUTE_SECONDS = 180;

/** The program's refusal of a pari action, in the words the person reads. */
export function pariRefusal(logs: readonly string[], error: string | null): PredictionFailure {
  const code = /Error Code: (\w+)/.exec(logs.join("\n"))?.[1] ?? null;
  switch (code) {
    case "VaultAlreadyLaunched":
      return failure("QUOTE_EXPIRED", "The pari has started; ask for a fresh ticket.");
    case "VaultNotLaunched":
      return failure("ORDER_REFUSED", "The pari has not started yet.");
    case "CommitPhaseClosed":
      return failure("ORDER_REFUSED", "Stakes are closed on this pari.");
    case "CommitPhaseNotEnded":
      return failure("ORDER_REFUSED", "Stakes are still open on this pari.");
    case "CommitTooSmall":
      return failure("VALIDATION_ERROR", "The stake is below the smallest the program takes.");
    case "VaultBelowMinTotal":
      return failure("ORDER_REFUSED", "The bank is below the pari's minimum: every stake comes back.");
    case "BetVaultInvalidOdds":
      return failure("ORDER_REFUSED", "A pari starts with stakes on both sides at odds within 1–99 %.");
    case "RefundNotAvailable":
      return failure("ORDER_REFUSED", "This pari can still start: its stakes come back only if it cannot.");
    case "NoCommitFunds":
      return failure("ORDER_REFUSED", "This wallet has nothing staked in this pari.");
    case "NotOnAllowlist":
      return failure("FORBIDDEN", "This pari takes stakes from invited wallets only.");
    case "BetVaultNotSettled":
      return failure("ORDER_REFUSED", "The pari has no result yet.");
    case "BetVaultAlreadySettled":
      return failure("QUOTE_EXPIRED", "The pari is settled now; ask for a fresh ticket.");
    case "VoidTooEarly":
      return failure("ORDER_REFUSED", "The judge still has time to name the result.");
    case "InvalidCommitDuration":
      return failure("VALIDATION_ERROR", "The program collects stakes for 1 minute to 7 days.");
    case "InvalidMarketDuration":
      return failure("VALIDATION_ERROR", "The program runs a pari's market for 5 minutes to 30 days.");
    case "InvalidVoidGrace":
      return failure("VALIDATION_ERROR", "The judge's grace is 5 minutes to 30 days.");
    case "AllowlistTooLong":
      return failure("VALIDATION_ERROR", "A pari invites up to eight wallets.");
    case "InvalidLpBps":
      return failure("VALIDATION_ERROR", "The pool's part of the bank is 0–100 %.");
    default:
      return actionRefusal(logs, error);
  }
}

/** Why a vault cannot start now, as the person reads it. */
function blockWords(block: LaunchBlock): string {
  switch (block) {
    case "COMMITTING":
      return "Stakes are still open on this pari.";
    case "LAUNCHED":
      return "The pari has started already.";
    case "REFUNDING":
    case "BELOW_MIN":
    case "ODDS":
    case "LATE":
      return "This pari can no longer start: every stake comes back.";
  }
}

/* ------------------------------------------------------------------ the coin */

const KNOWN: Readonly<Record<string, string>> = {
  [USDC_MINT]: "USDC",
  So11111111111111111111111111111111111111112: "SOL",
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: "JUP",
};

/** A pari's coin: any classic SPL mint, its decimals read from the mint; null when it is not one. */
export async function collateralInfo(chain: Pick<BetChain, "mint">, mint: string): Promise<PariCollateral | null> {
  if (mint === USDC_MINT) return { mint, symbol: "USDC", decimals: 6 };
  const info = await chain.mint(mint);
  return info ? { mint, symbol: KNOWN[mint] ?? `${mint.slice(0, 4)}…`, decimals: info.decimals } : null;
}

const amountWords = (rawAmount: bigint, coin: PariCollateral) => {
  const unit = 10n ** BigInt(coin.decimals);
  const whole = rawAmount / unit;
  const part = (rawAmount % unit).toString().padStart(coin.decimals, "0").replace(/0+$/, "");
  return `${whole}${part ? `.${part}` : ""} ${coin.symbol}`;
};

/* ------------------------------------------------------------------ the proof of one set of bytes */

type Scene = Readonly<{
  owner: string;
  vault: string;
  position: string;
  ownCollateral: string;
  bank: string;
  /** Ryntra's judge when the bytes pay it the launch's rent; null otherwise. */
  prepayTo: string | null;
  watch: readonly string[];
  before: Readonly<{ collateral: bigint | null; bank: bigint | null; lamports: number; judge: number }>;
  collateralExists: boolean;
  blockhash: string;
  lastValidBlockHeight: number;
}>;

async function sceneOf(chain: BetChain, owner: string, vault: string, collateralMint: string, prepayTo: string | null): Promise<Scene> {
  const ownCollateral = ata(collateralMint, owner);
  const bank = vaultCollateralAddress(vault, collateralMint);
  const [hash, balances, exist] = await Promise.all([chain.blockhash(), chain.balances([ownCollateral, bank]), chain.exist([ownCollateral])]);
  const lamports = await chain.lamports(owner);
  const judge = prepayTo ? await chain.lamports(prepayTo) : 0;
  const position = betPositionAddress(vault, owner);
  return {
    owner,
    vault,
    position,
    ownCollateral,
    bank,
    prepayTo,
    watch: [ownCollateral, owner, bank, vault, position, ...(prepayTo ? [prepayTo] : [])],
    before: { collateral: balances[0] ?? null, bank: balances[1] ?? null, lamports, judge },
    collateralExists: Boolean(exist[0]),
    blockhash: hash.blockhash,
    lastValidBlockHeight: hash.lastValidBlockHeight,
  };
}

/** What a run did, read from the accounts it returned. */
export type After = Readonly<{
  /** The wallet's collateral, raw and signed: negative left it, positive reached it. */
  collateral: bigint;
  /** The wallet's SOL, lamports and signed. */
  lamports: bigint;
  /** The bank after the run; null — no account. */
  bank: bigint | null;
  vault: BetVaultState | null;
  /** The wallet's position after the run; null — closed or never opened. */
  position: BetPositionState | null;
  /** What reached Ryntra's judge, lamports. */
  judge: bigint;
}>;

function afterOf(scene: Scene, run: RawSimulation): After {
  const data = (i: number) => run.data[i] ?? null;
  const vaultData = data(3);
  const positionData = data(4);
  return {
    collateral: (tokenAmount(data(0)) ?? 0n) - (scene.before.collateral ?? 0n),
    lamports: BigInt(run.lamports[1] ?? 0) - BigInt(scene.before.lamports),
    bank: tokenAmount(data(2)),
    vault: vaultData ? decodeBetVault(scene.vault, vaultData) : null,
    position: positionData ? decodeBetPosition(scene.position, positionData) : null,
    judge: scene.prepayTo ? BigInt(run.lamports[5] ?? 0) - BigInt(scene.before.judge) : 0n,
  };
}

type Proven = Readonly<{ bytes: Uint8Array; units: number; after: After }>;

/**
 * One plan proven: a first run at the network's full compute limit measures the units, the final bytes carry that
 * limit, pass the byte check, run again, and what the run did is judged (`judge` names what disagrees, or null).
 */
async function prove(chain: BetChain, scene: Scene, plan: PariPlan, fallback: number, judge: (after: After) => string | null): Promise<Result<Proven>> {
  const build = (units: number) => pariBytes(plan, scene.collateralExists, scene.blockhash, budgetFor(units));
  const draft = await chain.simulate(build(MAX_UNITS), scene.watch);
  if (!draft.ok) return pariRefusal(draft.logs, draft.error);
  const units = unitsFromSimulation(draft.unitsConsumed, fallback);
  const bytes = build(units);
  const checked = checkPari(bytes, plan);
  if (!checked.ok) return failure("ORDER_REFUSED", `The ticket failed its own check (${checked.reason}).`);
  const final = await chain.simulate(bytes, scene.watch);
  if (!final.ok) return pariRefusal(final.logs, final.error);
  const after = afterOf(scene, final);
  const problem = judge(after);
  if (problem) return failure("ORDER_REFUSED", `The simulation disagrees with the ticket: ${problem}.`);
  return { ok: true, value: { bytes, units, after } };
}

/* ------------------------------------------------------------------ the ticket */

export type PariTicket = Readonly<{
  provider: "pm-amm";
  kind: PariKind;
  owner: string;
  vault: string;
  /** The unsigned transaction, base64 — the exact bytes the wallet signs. */
  transaction: string;
  blockhash: string;
  lastValidBlockHeight: number;
  units: number;
  transactions: 1;
  collateral: PariCollateral;
  /** What changes, raw and signed, as the run on mainnet showed it. */
  changes: Readonly<{
    /** The wallet's coin: negative leaves it, positive reaches it. */
    collateral: string;
    /** The pari's bank after the transaction. */
    bank: string | null;
    /** SOL on the wallet: the network's fee, the rent of what opens less the rent of what closes, and any prepaid launch. */
    solLamports: string;
    rentLamports: string;
    networkFeeLamports: string;
    /** The launch's rent the wallet puts aside for Ryntra's judge; 0 — none. */
    prepaidLamports: string;
  }>;
  /** The action's own figures. */
  facts: Readonly<Record<string, string | number | boolean | null>>;
  terms: PariTerms;
  risk: typeof PARI_RISK;
  audited: false;
}>;

function ticketOf(plan: PariPlan, scene: Scene, proven: Proven, collateral: PariCollateral, facts: PariTicket["facts"], decidesAt: number | null = null): PariTicket {
  const budget = budgetFor(proven.units);
  const fee = SIGNATURE_FEE_LAMPORTS + (BigInt(budget.units) * BigInt(budget.microLamports) + 999_999n) / 1_000_000n;
  const prepaid = plan.kind === "open" && plan.prepay ? plan.prepay.lamports : 0n;
  return {
    provider: "pm-amm",
    kind: plan.kind,
    owner: plan.owner,
    vault: scene.vault,
    transaction: toB64(proven.bytes),
    blockhash: scene.blockhash,
    lastValidBlockHeight: scene.lastValidBlockHeight,
    units: proven.units,
    transactions: 1,
    collateral,
    changes: {
      collateral: proven.after.collateral.toString(),
      bank: proven.after.bank === null ? null : proven.after.bank.toString(),
      solLamports: proven.after.lamports.toString(),
      /* The run charges the network's fee to the signer; what else left the wallet opened accounts or was put aside. */
      rentLamports: (-proven.after.lamports - fee - prepaid).toString(),
      networkFeeLamports: fee.toString(),
      prepaidLamports: prepaid.toString(),
    },
    facts,
    terms: termsOf(plan, scene.blockhash, decidesAt),
    risk: PARI_RISK,
    audited: false,
  };
}

/** The SOL a transaction needs beyond rent: one signature and the priority fee's ceiling. */
const FEES_LAMPORTS = Number(SIGNATURE_FEE_LAMPORTS) + PRIORITY_FEE_CEILING_LAMPORTS;

function solShort(have: number, needs: number, what: string): PredictionFailure | null {
  return have < needs ? failure("ORDER_REFUSED", `Not enough SOL: ${what} take about ${sol(needs)} SOL; this wallet has ${sol(have)}.`) : null;
}

async function vaultOf(chain: BetChain, address: string): Promise<Result<BetVaultState>> {
  const vault = await chain.vault(address);
  return vault ? { ok: true, value: vault } : failure("NOT_FOUND", "No such pari.");
}

async function marketOf(chain: BetChain, vault: BetVaultState): Promise<MarketState | null> {
  if (!vault.market) return null;
  const market = await chain.market(vault.market);
  return market && marketKeysHold(market) ? market : null;
}

async function freeId(chain: BetChain, address: (id: bigint) => string): Promise<bigint | null> {
  for (let i = 0; i < 3; i += 1) {
    const candidate = chain.randomId();
    const [taken] = await chain.exist([address(candidate)]);
    if (!taken) return candidate;
  }
  return null;
}

const sideStake = (position: Pick<BetPositionState, "yesAmount" | "noAmount"> | null, side: BetSide) => (position ? (side === "yes" ? position.yesAmount : position.noAmount) : 0n);
const sideTotal = (vault: Pick<BetVaultState, "yesTotal" | "noTotal">, side: BetSide) => (side === "yes" ? vault.yesTotal : vault.noTotal);

/* ------------------------------------------------------------------ open */

/** The judge's grace by default: two hours on a market of a day or less, a day on a longer one. */
export const defaultGrace = (marketSeconds: number): number => (marketSeconds <= 86_400 ? 7_200 : 86_400);

async function openTicket(chain: BetChain, request: Extract<PariRequest, { kind: "open" }>, nowSeconds: number): Promise<Result<PariTicket>> {
  const coin = await collateralInfo(chain, request.collateral ?? USDC_MINT);
  if (!coin) return failure("VALIDATION_ERROR", "The program takes a classic SPL coin for a pari.");
  if (request.amount < MIN_COMMIT_RAW) return failure("VALIDATION_ERROR", `The smallest stake the program takes is ${amountWords(MIN_COMMIT_RAW, coin)}.`);
  const commitSeconds = request.commitEnd - nowSeconds;
  if (commitSeconds < MIN_COMMIT_SECONDS || commitSeconds > MAX_COMMIT_SECONDS) return failure("VALIDATION_ERROR", "Stakes are collected for 1 minute to 7 days.");
  const judge = chain.judge();

  let name: string;
  let rule: Rule | null = null;
  let marketSeconds: number;
  /** A price pari's deciding minute: its market ends before it however late the opening lands. */
  let decidesAt: number | null = null;
  if (request.template.type === "price") {
    const t = request.template;
    if (t.at % 60 !== 0) return failure("VALIDATION_ERROR", "A price is read at a round minute.");
    rule = readRule(priceRule({ asset: t.asset, kind: t.kind, threshold: t.threshold, at: t.at }));
    if (!rule) return failure("VALIDATION_ERROR", "The price rule is not one the judge reads: a ticker, a dollar price.");
    name = ruleName(rule);
    decidesAt = rule.at;
    marketSeconds = t.at - END_BEFORE_MINUTE_SECONDS - request.commitEnd;
  } else if (request.template.type === "graduated") {
    const t = request.template;
    if (t.at % 60 !== 0) return failure("VALIDATION_ERROR", "A graduation deadline must be a round minute.");
    const asset = t.asset.trim().toUpperCase();
    if (!chain.dbcCurve) return unavailable();
    const read = await chain.dbcCurve(t.mint, t.curve ?? null, t.launchTx ?? null);
    if (!read.ok) return unavailable();
    if (!read.value) return failure("VALIDATION_ERROR", "No active Meteora curve found for this coin.");
    if (read.value.migrated || read.value.finished) return failure("VALIDATION_ERROR", "This coin has already graduated from its curve.");
    rule = readRule(graduatedRule({ asset, mint: t.mint, curve: read.value.curve, at: t.at }));
    if (!rule) return failure("VALIDATION_ERROR", "The graduation rule is not one the judge reads: a ticker, a coin, a deadline.");
    name = ruleName(rule);
    decidesAt = rule.at;
    marketSeconds = t.at - END_BEFORE_MINUTE_SECONDS - request.commitEnd;
  } else {
    name = request.template.question.trim();
    marketSeconds = request.template.marketEnd - request.commitEnd;
    const bytes = new TextEncoder().encode(name).length;
    if (bytes === 0 || bytes > MAX_BET_NAME_BYTES) return failure("VALIDATION_ERROR", `The question takes ${bytes} bytes on chain; the program takes 1–64.`);
    if (textProblem(name)) return failure("VALIDATION_ERROR", "The question carries characters the chain should not keep.");
  }
  if (marketSeconds < MIN_BET_MARKET_SECONDS || marketSeconds > MAX_BET_MARKET_SECONDS) return failure("VALIDATION_ERROR", "The market runs 5 minutes to 30 days after stakes close.");

  const resolver = request.resolver ?? (rule ? judge : request.owner);
  if (!resolver) return failure("VALIDATION_ERROR", "Ryntra's judge is not set up yet: name yourself or another wallet as the judge.");
  const ryntraJudges = judge !== null && resolver === judge;
  /* Ryntra's judge reads written rules only: an event it would never decide, and the launch's rent would wait for nothing. */
  if (!rule && ryntraJudges) return failure("VALIDATION_ERROR", "Ryntra's judge reads written rules only: judge your own event yourself, or name another wallet.");
  const launchBy = request.launchBy ?? (ryntraJudges ? "ryntra" : "self");
  if (launchBy === "ryntra" && (!rule || !ryntraJudges)) return failure("VALIDATION_ERROR", "Ryntra launches only a pari Ryntra's judge decides.");
  const prepay: Prepay | null = launchBy === "ryntra" && judge !== null ? { to: judge, lamports: BigInt(LAUNCH_PREPAY_LAMPORTS) } : null;
  /* Whether Phoenix quotes the ticker: only for price rules, which Ryntra's judge reads from Phoenix. */
  const priced = rule && isPriceRule(rule) && chain.priceKnown ? await chain.priceKnown(rule.asset).catch(() => null) : null;
  if (rule && isPriceRule(rule) && ryntraJudges && priced === false) return failure("VALIDATION_ERROR", `Phoenix has no ${rule.asset} price for Ryntra's judge to read: pick a coin Phoenix lists, or judge it yourself.`);

  /* The program keeps a grace of 0 as its own default of seven days: the bytes carry that figure, so the ticket says what the chain keeps. */
  const asked = request.voidGraceSeconds ?? defaultGrace(marketSeconds);
  const grace = asked === 0 ? DEFAULT_VOID_GRACE_SECONDS : asked;
  if (grace < MIN_VOID_GRACE_SECONDS || grace > MAX_VOID_GRACE_SECONDS) return failure("VALIDATION_ERROR", "The judge's grace is 5 minutes to 30 days.");
  const minTotal = request.minTotal ?? MIN_COMMIT_RAW;
  if (minTotal <= 0n) return failure("VALIDATION_ERROR", "The pari's minimum is above zero.");
  /* The creator stakes in the same transaction: an invited list that leaves them out would refuse their own stake. */
  const allowlist = request.allowlist.length > 0 && !request.allowlist.includes(request.owner) ? [request.owner, ...request.allowlist] : [...request.allowlist];
  if (allowlist.length > MAX_ALLOWLIST) return failure("VALIDATION_ERROR", "A pari invites up to seven wallets beside its creator.");

  const vaultId = await freeId(chain, betVaultAddress);
  if (vaultId === null) return unavailable();
  const vault = betVaultAddress(vaultId);
  const memo = rule ? (isGraduatedRule(rule) ? pariMemo(ruleHash(rule), { mint: rule.mint, curve: rule.curve }) : pariMemo(ruleHash(rule))) : null;
  const plan: PariPlan = {
    kind: "open",
    owner: request.owner,
    collateralMint: coin.mint,
    args: { vaultId, name, commitSeconds, marketSeconds, minTotal, lpBps: request.lpBps ?? DEFAULT_LP_BPS, resolver, allowlist, voidGraceSeconds: grace },
    side: request.side,
    amount: request.amount,
    memo,
    prepay,
  };
  const scene = await sceneOf(chain, request.owner, vault, coin.mint, prepay?.to ?? null);
  if ((scene.before.collateral ?? 0n) < request.amount) return failure("ORDER_REFUSED", `Not enough ${coin.symbol}: the stake is ${amountWords(request.amount, coin)}.`);
  const short = solShort(scene.before.lamports, OPEN_RENT_LAMPORTS + POSITION_RENT_LAMPORTS + Number(prepay?.lamports ?? 0n) + FEES_LAMPORTS, prepay ? "the pari's rent and its launch" : "the pari's rent and the network fee");
  if (short) return short;

  const proven = await prove(chain, scene, plan, BET_UNITS_FALLBACK.open, (after) => {
    if (after.collateral !== -request.amount) return "the stake does not leave the wallet as entered";
    if ((after.bank ?? 0n) - (scene.before.bank ?? 0n) !== request.amount) return "the bank does not take the stake";
    const v = after.vault;
    if (!v || v.authority !== request.owner || v.resolver !== resolver || v.collateralMint !== coin.mint || v.name !== name || v.launched) return "the pari is not the one asked for";
    if (v.voidGraceSecs !== grace) return "the judge's grace is not the one asked for";
    if (decidesAt !== null && v.marketEndTs + PARI_SIGNABLE_SECONDS + LANDING_SECONDS > decidesAt) return "the market could end after its deciding minute";
    if (sideTotal(v, request.side) !== request.amount || v.yesTotal + v.noTotal !== request.amount || v.commitCount !== 1) return "the pari's bank is not the stake";
    if (sideStake(after.position, request.side) !== request.amount) return "the stake is not the wallet's";
    if (prepay && after.judge !== prepay.lamports) return "the launch's rent does not reach the judge as shown";
    return null;
  });
  if (!proven.ok) return proven;
  const v = proven.value.after.vault!;
  return {
    ok: true,
    value: ticketOf(plan, scene, proven.value, coin, {
      vaultId: vaultId.toString(),
      name,
      commitEnd: v.commitEndTs,
      marketEnd: v.marketEndTs,
      voidGraceSeconds: grace,
      decidesAt,
      resolver,
      launchBy,
      side: request.side,
      amount: request.amount.toString(),
      rule: rule ? canonicalJson(rule) : null,
      ruleHash: rule ? ruleHash(rule) : null,
      /* One line on the ticket: whether Phoenix quotes the ticker (null — it could not be asked now). */
      priced,
      memo,
    }, decidesAt),
  };
}

/* ------------------------------------------------------------------ commit */

async function commitTicket(chain: BetChain, request: Extract<PariRequest, { kind: "commit" }>, nowSeconds: number): Promise<Result<PariTicket>> {
  const read = await vaultOf(chain, request.vault);
  if (!read.ok) return read;
  const vault = read.value;
  if (vault.launched || vault.refunding || nowSeconds >= vault.commitEndTs) return failure("ORDER_REFUSED", "Stakes are closed on this pari.");
  if (vault.allowlist.length > 0 && !vault.allowlist.includes(request.owner)) return failure("FORBIDDEN", "This pari takes stakes from invited wallets only.");
  const coin = await collateralInfo(chain, vault.collateralMint);
  if (!coin) return unavailable();
  if (request.amount < MIN_COMMIT_RAW) return failure("VALIDATION_ERROR", `The smallest stake the program takes is ${amountWords(MIN_COMMIT_RAW, coin)}.`);
  const position = await chain.position(vault.address, request.owner);
  const scene = await sceneOf(chain, request.owner, vault.address, vault.collateralMint, null);
  if ((scene.before.collateral ?? 0n) < request.amount) return failure("ORDER_REFUSED", `Not enough ${coin.symbol}: the stake is ${amountWords(request.amount, coin)}.`);
  const short = solShort(scene.before.lamports, (position ? 0 : POSITION_RENT_LAMPORTS) + FEES_LAMPORTS, "the stake's rent and the network fee");
  if (short) return short;
  const plan: PariPlan = { kind: "commit", owner: request.owner, vault, side: request.side, amount: request.amount };
  /*
   * The wallet's own figures move by exactly the stake. The bank and the side are everyone's: others may stake between
   * this read and the run, and nothing leaves a bank while it collects, so they grow by the stake at least.
   */
  const proven = await prove(chain, scene, plan, BET_UNITS_FALLBACK.commit, (after) => {
    if (after.collateral !== -request.amount) return "the stake does not leave the wallet as entered";
    if ((after.bank ?? 0n) - (scene.before.bank ?? 0n) < request.amount) return "the bank does not take the stake";
    if (!after.vault || sideTotal(after.vault, request.side) - sideTotal(vault, request.side) < request.amount) return "the pari's side does not take the stake";
    if (sideStake(after.position, request.side) !== sideStake(position, request.side) + request.amount) return "the stake is not the wallet's";
    return null;
  });
  if (!proven.ok) return proven;
  const v = proven.value.after.vault!;
  return {
    ok: true,
    value: ticketOf(plan, scene, proven.value, coin, {
      side: request.side,
      amount: request.amount.toString(),
      chanceBps: v.yesTotal > 0n && v.noTotal > 0n ? rawPriceBps(v.yesTotal, v.noTotal) : null,
      yesTotal: v.yesTotal.toString(),
      noTotal: v.noTotal.toString(),
      firstStake: position === null,
    }),
  };
}

/* ------------------------------------------------------------------ launch */

async function launchTicket(chain: BetChain, request: Extract<PariRequest, { kind: "launch" }>, nowSeconds: number): Promise<Result<PariTicket>> {
  const read = await vaultOf(chain, request.vault);
  if (!read.ok) return read;
  const vault = read.value;
  if (request.owner !== vault.authority && request.owner !== vault.resolver) return failure("FORBIDDEN", "Only the pari's creator or its judge starts it.");
  const block = launchBlock(vault, nowSeconds);
  if (block) return failure("ORDER_REFUSED", blockWords(block));
  const coin = await collateralInfo(chain, vault.collateralMint);
  if (!coin) return unavailable();
  const marketId = await freeId(chain, marketAddress);
  if (marketId === null) return unavailable();
  const scene = await sceneOf(chain, request.owner, vault.address, vault.collateralMint, null);
  const short = solShort(scene.before.lamports, LAUNCH_RENT_LAMPORTS + FEES_LAMPORTS, "the market's rent and the network fee");
  if (short) return short;
  const split = launchSplit(vault.yesTotal, vault.noTotal, vault.lpBps);
  const plan: PariPlan = { kind: "launch", owner: request.owner, vault, marketId };
  const proven = await prove(chain, scene, plan, BET_UNITS_FALLBACK.launch, (after) => {
    if (after.collateral !== 0n) return "the launch moves the wallet's coin";
    const v = after.vault;
    if (!v || !v.launched || v.market !== marketAddress(marketId) || v.priceBps !== split.priceBps) return "the pari does not start as shown";
    /* By difference: a unit someone sends to the bank stays in it and is not the launch's to take. */
    if ((scene.before.bank ?? 0n) - (after.bank ?? 0n) !== split.liquidity) return "the launch does not take the liquidity from the bank as shown";
    return null;
  });
  if (!proven.ok) return proven;
  return {
    ok: true,
    value: ticketOf(plan, scene, proven.value, coin, {
      marketId: marketId.toString(),
      market: marketAddress(marketId),
      priceBps: split.priceBps,
      effectiveLpBps: split.effectiveLpBps,
      liquidity: split.liquidity.toString(),
      kept: split.kept.toString(),
    }),
  };
}

/* ------------------------------------------------------------------ resolve */

async function resolveTicket(chain: BetChain, request: Extract<PariRequest, { kind: "resolve" }>, nowSeconds: number): Promise<Result<PariTicket>> {
  const read = await vaultOf(chain, request.vault);
  if (!read.ok) return read;
  const vault = read.value;
  if (request.owner !== vault.resolver) return failure("FORBIDDEN", "Only the pari's judge names its result.");
  if (!vault.launched) return failure("ORDER_REFUSED", "The pari has not started yet.");
  if (vault.settled) return failure("ORDER_REFUSED", "The pari has its result.");
  const market = await marketOf(chain, vault);
  if (!market) return unavailable();
  if (market.resolved) return failure("ORDER_REFUSED", "The pari has its result.");
  if (nowSeconds < market.endTs) return failure("ORDER_REFUSED", "The pari's market has not ended yet.");
  const coin = await collateralInfo(chain, vault.collateralMint);
  if (!coin) return unavailable();
  const scene = await sceneOf(chain, request.owner, vault.address, vault.collateralMint, null);
  const plan: PariPlan = { kind: "resolve", owner: request.owner, vault, side: request.side };
  const won = request.side === "yes" ? 1 : 2;
  const proven = await prove(chain, scene, plan, BET_UNITS_FALLBACK.resolve + BET_UNITS_FALLBACK.claim, (after) => {
    if (after.collateral !== 0n) return "naming the result moves the wallet's coin";
    if (!after.vault || !after.vault.settled || after.vault.winningSide !== won || after.vault.voided) return "the pari does not settle on the side named";
    return null;
  });
  if (!proven.ok) return proven;
  return { ok: true, value: ticketOf(plan, scene, proven.value, coin, { side: request.side, payoutPool: proven.value.after.vault!.payoutPool.toString() }) };
}

/* ------------------------------------------------------------------ claim, refund, void */

/** A claim, a refund or a void: a wallet's way out of a pari. */
type PayoutRequest = Extract<PariRequest, { kind: "claim" | "refund" | "void" }>;

/**
 * Whether a claim's run paid the wallet what the program counts. What was claimed and paid before this claim is read
 * from the run itself — the vault after it less this claim — so others claiming between the read and the run change
 * nothing. `seen`: the figures read before, which can only have grown, and the paid figure only with the claimed one
 * (no one else claimed — nothing else was paid); with `first`, no one can have claimed before (the same transaction
 * settles or voids the vault).
 */
function payoutProblem(after: After, position: BetPositionState, seen: Pick<BetVaultState, "claimedStake" | "paidOut">, first: boolean): string | null {
  if (after.position !== null) return "the position does not close";
  const v = after.vault;
  if (!v || !v.settled) return "the pari is not settled";
  const { stake, basis } = payoutBasis(v, position);
  const preClaimed = v.claimedStake - stake;
  const prePaid = v.paidOut - after.collateral;
  if (preClaimed < seen.claimedStake || prePaid < seen.paidOut) return "the pari pays out more than reaches the wallet";
  if (preClaimed === seen.claimedStake && prePaid !== seen.paidOut) return "the pari pays out more than reaches the wallet";
  if (first && (preClaimed !== 0n || prePaid !== 0n)) return "the pari pays out more than reaches the wallet";
  if (after.collateral !== betPayout(v.payoutPool, stake, basis, preClaimed, prePaid)) return "the payout does not reach the wallet as the program counts it";
  return null;
}

const NOTHING_CLAIMED = { claimedStake: 0n, paidOut: 0n } as const;

async function positionOf(chain: BetChain, vault: BetVaultState, owner: string): Promise<Result<BetPositionState>> {
  const position = await chain.position(vault.address, owner);
  return position ? { ok: true, value: position } : failure("ORDER_REFUSED", "This wallet has no stake in this pari.");
}

async function claimTicket(chain: BetChain, request: PayoutRequest): Promise<Result<PariTicket>> {
  const read = await vaultOf(chain, request.vault);
  if (!read.ok) return read;
  const vault = read.value;
  const held = await positionOf(chain, vault, request.owner);
  if (!held.ok) return held;
  const position = held.value;
  let settle = false;
  if (!vault.settled) {
    const market = vault.launched ? await marketOf(chain, vault) : null;
    if (!market?.resolved) return failure("ORDER_REFUSED", "The pari has no result yet.");
    settle = true;
  }
  const coin = await collateralInfo(chain, vault.collateralMint);
  if (!coin) return unavailable();
  const scene = await sceneOf(chain, request.owner, vault.address, vault.collateralMint, null);
  const plan: PariPlan = { kind: "claim", owner: request.owner, vault, settle };
  const proven = await prove(chain, scene, plan, BET_UNITS_FALLBACK.claim, (after) => payoutProblem(after, position, settle ? NOTHING_CLAIMED : vault, settle));
  if (!proven.ok) return proven;
  const v = proven.value.after.vault!;
  return { ok: true, value: ticketOf(plan, scene, proven.value, coin, { paid: proven.value.after.collateral.toString(), settles: settle, voided: v.voided, winning: v.voided ? null : v.winningSide === 1 ? "yes" : "no" }) };
}

async function refundTicket(chain: BetChain, request: PayoutRequest, nowSeconds: number): Promise<Result<PariTicket>> {
  const read = await vaultOf(chain, request.vault);
  if (!read.ok) return read;
  const vault = read.value;
  const held = await positionOf(chain, vault, request.owner);
  if (!held.ok) return held;
  const position = held.value;
  if (!refundOpen(vault, nowSeconds)) {
    const block = launchBlock(vault, nowSeconds);
    return failure("ORDER_REFUSED", block === "COMMITTING" ? "Stakes are still open on this pari." : "This pari can still start: its stakes come back only if it cannot.");
  }
  const coin = await collateralInfo(chain, vault.collateralMint);
  if (!coin) return unavailable();
  const scene = await sceneOf(chain, request.owner, vault.address, vault.collateralMint, null);
  const plan: PariPlan = { kind: "refund", owner: request.owner, vault };
  const want = refundOf(position);
  const proven = await prove(chain, scene, plan, BET_UNITS_FALLBACK.refund, (after) => {
    if (after.position !== null) return "the position does not close";
    if (after.collateral !== want) return "the stake does not come back whole";
    return null;
  });
  if (!proven.ok) return proven;
  return { ok: true, value: ticketOf(plan, scene, proven.value, coin, { paid: want.toString() }) };
}

async function voidTicket(chain: BetChain, request: PayoutRequest, nowSeconds: number): Promise<Result<PariTicket>> {
  const read = await vaultOf(chain, request.vault);
  if (!read.ok) return read;
  const vault = read.value;
  const held = await positionOf(chain, vault, request.owner);
  if (!held.ok) return held;
  const position = held.value;
  if (vault.settled) return failure("ORDER_REFUSED", vault.voided ? "The pari is voided: claim your share." : "The pari has its result: claim it.");
  if (!vault.launched) return failure("ORDER_REFUSED", "The pari has not started: its stakes come back by refund.");
  const market = await marketOf(chain, vault);
  if (!market) return unavailable();
  if (market.resolved) return failure("ORDER_REFUSED", "The pari has its result: claim it.");
  if (nowSeconds < voidAtOf(vault)) return failure("ORDER_REFUSED", "The judge still has time to name the result.");
  const coin = await collateralInfo(chain, vault.collateralMint);
  if (!coin) return unavailable();
  const scene = await sceneOf(chain, request.owner, vault.address, vault.collateralMint, null);
  const plan: PariPlan = { kind: "void", owner: request.owner, vault };
  const proven = await prove(chain, scene, plan, BET_UNITS_FALLBACK.void + BET_UNITS_FALLBACK.claim, (after) => {
    if (!after.vault?.voided) return "the pari is not voided";
    return payoutProblem(after, position, NOTHING_CLAIMED, true);
  });
  if (!proven.ok) return proven;
  return { ok: true, value: ticketOf(plan, scene, proven.value, coin, { paid: proven.value.after.collateral.toString(), payoutPool: proven.value.after.vault!.payoutPool.toString() }) };
}

/** A pari's ticket: exact bytes, checked and simulated on mainnet, with the figures the person reads. */
export async function pariTicket(request: PariRequest, chain: BetChain = liveBetChain, nowSeconds = now()): Promise<Result<PariTicket>> {
  if (!validWallet(request.owner)) return failure("VALIDATION_ERROR", "A wallet address is required.");
  if (isPariNewRisk(request.kind) && !chain.open()) return closed();
  try {
    switch (request.kind) {
      case "open":
        return await openTicket(chain, request, nowSeconds);
      case "commit":
        return await commitTicket(chain, request, nowSeconds);
      case "launch":
        return await launchTicket(chain, request, nowSeconds);
      case "resolve":
        return await resolveTicket(chain, request, nowSeconds);
      case "claim":
        return await claimTicket(chain, request);
      case "refund":
        return await refundTicket(chain, request, nowSeconds);
      case "void":
        return await voidTicket(chain, request, nowSeconds);
    }
  } catch (error) {
    if (error instanceof RangeError) return failure("VALIDATION_ERROR", "These terms do not fit one transaction.");
    return unavailable();
  }
}

/* ------------------------------------------------------------------ the signed bytes */

export type AcceptedPari = Readonly<{ wire: Uint8Array; signature: string }>;

/**
 * The bytes a wallet signed for a pari ticket, before anything sends them. The terms are the ticket's own, from its
 * seal. Before the chain is read at all: the bytes must be on the ticket's blockhash and carry the wallet's signature
 * over exactly the message it signed, and an opening must still land in time for its deciding minute. Then the vault
 * is read again and the plan rebuilt from both; the wallet's own guards are set aside (`../signed.ts`); what is left
 * must pass the same byte check. What comes back is that one transaction, to relay as it is.
 */
export async function acceptPari(terms: PariTerms, signedBase64: string, chain: BetChain = liveBetChain, nowSeconds = now()): Promise<Result<AcceptedPari>> {
  if (isPariNewRisk(terms.kind) && !chain.open()) return closed();
  let signed: VersionedTransaction;
  try {
    signed = VersionedTransaction.deserialize(Uint8Array.from(Buffer.from(signedBase64, "base64")));
  } catch {
    return failure("ORDER_REFUSED", "signed:UNREADABLE");
  }
  /* One seal, one transaction: bytes on another blockhash are another transaction. */
  if (signed.message.recentBlockhash !== terms.blockhash) return failure("ORDER_REFUSED", "signed:BLOCKHASH");
  const signature = signed.signatures[0];
  if (!signature || signature.every((b) => b === 0)) return failure("ORDER_REFUSED", "signed:SIGNATURE");
  const valid = await verifyAsync(signature, signed.message.serialize(), new PublicKey(terms.owner).toBytes()).catch(() => false);
  if (!valid) return failure("ORDER_REFUSED", "signed:SIGNATURE");
  if (terms.kind === "open" && terms.decidesAt !== null && nowSeconds + LANDING_SECONDS + terms.commitSeconds + terms.marketSeconds > terms.decidesAt) {
    return failure("QUOTE_EXPIRED", "These bytes could now land too close to the deciding minute; ask for a fresh ticket.");
  }
  let vault: BetVaultState | null = null;
  try {
    if (terms.kind === "open") {
      const [taken] = await chain.exist([betVaultAddress(BigInt(terms.vaultId))]);
      if (taken) return failure("QUOTE_EXPIRED", "That pari's address was taken; ask for a fresh ticket.");
      /* The launch's rent goes only to the judge Ryntra names now. */
      if (terms.prepay && terms.prepay.to !== chain.judge()) return failure("ORDER_REFUSED", "signed:TERMS");
    } else {
      vault = await chain.vault(terms.vault);
      if (!vault) return failure("NOT_FOUND", "pari");
      const stale =
        (terms.kind === "commit" && (vault.launched || vault.refunding || nowSeconds >= vault.commitEndTs)) ||
        (terms.kind === "launch" && vault.launched) ||
        ((terms.kind === "resolve" || terms.kind === "void") && vault.settled) ||
        (terms.kind === "claim" && terms.settle && vault.settled);
      if (stale) return failure("QUOTE_EXPIRED", "The pari moved on since this ticket; ask for a fresh one.");
    }
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "network");
  }
  const plan = planOf(terms, vault);
  if (!plan) return failure("ORDER_REFUSED", "signed:SEAL");
  const core = walletCore(signed.message);
  if (!core.ok) return failure("ORDER_REFUSED", "signed:WALLET");
  const checked = checkPari(core.core, plan);
  if (!checked.ok) return failure("ORDER_REFUSED", `signed:${checked.reason}`);
  return { ok: true, value: { wire: signed.serialize(), signature: base58(signature) } };
}
