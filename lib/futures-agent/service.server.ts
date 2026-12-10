/**
 * The futures agent's flows on mainnet: what the routes call. A review builds her unsigned transactions and seals them;
 * a submit relays her signed bytes — those and no others — in order; the agents' read answers her screen. No key is held
 * or read here: the agent's own work is `./run.server.ts`.
 *
 * The switches: the agent's book runs where the mandate's gate is open on mainnet
 * (the registry's agent, its key in KMS); `RYNTRA_FUTURES_AGENT=closed` is the emergency stop for new agents and new
 * positions — a stop, a close and the money's way home stand whatever it says. Phoenix's own `RYNTRA_PHOENIX_ORDERS=closed`
 * holds new positions too. Her read of her agents and her stop ask no gate at all: they need no key of Ryntra's.
 */

import { PublicKey, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";

import { AGENT_NETWORK_MIN } from "../mandate/budget.ts";
import { unsignedTransaction } from "../mandate/human.ts";
import { mandateGate } from "../mandate/service.server.ts";
import { SSA_PROGRAM_ID, readProgramConfig, readSettings, ssaAddress } from "../mandate/ssa.ts";
import type { GuardStore } from "../guard/store.ts";
import { checkRegisterSigned, registerTransaction, registerWire, type RegisterIxs } from "../phoenix/onboard.ts";
import { admitOrders, planOrder, stopped } from "../phoenix/orders.ts";
import { ed25519Valid } from "../solana/limits/trigger-tx.ts";
import { FUTURES_VAULT_FIRST, FUTURES_VAULT_LAST, futuresAccountsOf } from "./accounts.ts";
import { traderNowOf, type TraderNow } from "./chain.ts";
import { AGENT_SLIPPAGE_BPS, legsFrom, lotsForNotional, notionalMicroOfLots, pnlMicro, sideFor, worstCloseTicks, type Side } from "./decide.ts";
import { planEnable, planHerWithdraw, planStop, type FuturesAgent, type SmartAccount } from "./enable.ts";
import type { ChainPort, MarketInfo, PhoenixPort } from "./ports.ts";
import { decisionOf, planModeOf, planModeRefusal, type Decision, type PlanMode } from "./plan-mode.ts";
import { agentOf, newRecord, openedOf, ownerPrefix, readRecord, recordKey, withAction, type FuturesRecord } from "./record.ts";
import { checkVaultRegister, registerSendBody } from "./register.ts";
import { issueSeal, messageDigest, readSeal, sealKeyConfigured, type Seal } from "./seal.ts";
import { FUTURES_DAYS_DEFAULT, FUTURES_MARGIN_MIN_MICRO, FUTURES_SIDES, OPEN_ROOM_BPS, percentOk, termEnd, termEndSeconds, termsRefusal, TWAP_DEFAULT_SLIPPAGE_BPS, type FuturesSide, type FuturesTerms, type TwapRule } from "./terms.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The emergency stop of new futures agents and their new positions. Unset or any other value — open. */
export const FUTURES_AGENT_ENV = "RYNTRA_FUTURES_AGENT";
export const BOOK = "agentMandates";

/** How long her review's bytes may wait for her signature: a blockhash's life, at most. */
export const REVIEW_TTL_MS = 60_000;

export type FuturesGate = Readonly<{ open: true; agent: PublicKey; newAgents: boolean; newPositions: boolean }> | Readonly<{ open: false }>;

/** The agent's key and what may start now: the mandate's gate on mainnet; the stops of new agents and new positions. */
export function futuresGate(env: Env): FuturesGate {
  const gate = mandateGate(env);
  if (!gate.open || gate.network !== "mainnet") return { open: false };
  const newAgents = !stopped(env[FUTURES_AGENT_ENV]);
  return { open: true, agent: gate.agent, newAgents, newPositions: newAgents && admitOrders(null, env).ok };
}

export type FlowDeps = Readonly<{
  env: Env;
  now: () => number;
  chain: ChainPort;
  phoenix: PhoenixPort;
  store: GuardStore;
  /** The trader account and the market now; the chain's own read unless a test hands one. */
  live?: (agent: FuturesAgent) => ReturnType<typeof liveOf>;
}>;
export type Failure = Readonly<{ ok: false; status: number; code: string; reason: string }>;
const fail = (status: number, code: string, reason: string): Failure => ({ ok: false, status, code, reason });

const addressOf = (value: unknown): PublicKey | null => {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return null;
  try {
    return new PublicKey(value);
  } catch {
    return null;
  }
};

const wireOf = (payer: PublicKey, instructions: readonly TransactionInstruction[], blockhash: string) => {
  const transaction = unsignedTransaction(payer, instructions, blockhash);
  return { wire: Buffer.from(transaction.serialize()).toString("base64"), digest: messageDigest(transaction.message.serialize()) };
};

/* ------------------------------------------------------------------ the book */

export async function recordsOf(store: GuardStore, owner: string): Promise<readonly FuturesRecord[]> {
  const rows = await store.collection<unknown>(BOOK).valuesWithPrefix(ownerPrefix("mainnet", owner));
  return rows.map(readRecord).filter((row): row is FuturesRecord => row !== null);
}

export async function readOne(store: GuardStore, owner: string, policy: string): Promise<FuturesRecord | null> {
  return readRecord(await store.collection<unknown>(BOOK).get(recordKey("mainnet", owner, policy)));
}

export const saveRecord = (store: GuardStore, record: FuturesRecord) => {
  const agent = agentOf(record);
  if (!agent) throw new Error("Not a futures agent's record.");
  return store.collection<FuturesRecord>(BOOK).set(recordKey("mainnet", record.owner, agent.policy.toBase58()), record);
};

/* ------------------------------------------------------------------ enable */

export type EnableInput = Readonly<{
  owner: string;
  symbol: string;
  /** USDC she puts in, micro-dollars as digits. */
  margin: string;
  leverage: number;
  stopPercent: number;
  takePercent: number | null;
  side: FuturesSide;
  days?: number;
  /** Optional explicit term length in seconds (e.g. 1h–12h TWAP schedules); overrides `days` when provided. */
  termSeconds?: number | null;
  /** Optional TWAP entry rule; absent or null opens in one entry. */
  twap?: TwapRule | null;
  /**
   * «Trade from the day's plan» from the first pass, as she set it on the form; absent or null — off. Kept with the
   * pending record and joined to the book with it on her signature: no byte she signs carries it, and the cron's first
   * pass already reads it.
   */
  plan?: PlanMode | null;
  smartAccount: string | null;
}>;

export type EnableReview = Readonly<{
  ok: true;
  record: FuturesRecord;
  /** Phoenix's registration of the vault's trader account, first — null when the account is already there. */
  register: string | null;
  transactions: readonly string[];
  ticket: string;
  /** SOL her signature gives the agent's key for its network fees, lamports. */
  agentLamports: string;
  /** The position the agent opens at today's mark, dollars — what her ticket shows. */
  positionUsd: number;
  stopUsd: number;
  expiresAt: number;
}>;

/** The first vault of the band no futures agent of hers holds and whose vault the chain shows empty. */
async function freeVaultIndex(deps: FlowDeps, settings: PublicKey | null, owner: string): Promise<number | null> {
  if (!settings) return FUTURES_VAULT_FIRST;
  const held = new Set((await recordsOf(deps.store, owner)).filter((record) => record.settings === settings.toBase58()).map((record) => record.vaultIndex));
  for (let index = FUTURES_VAULT_FIRST; index <= FUTURES_VAULT_LAST; index += 1) {
    if (held.has(index)) continue;
    const vault = ssaAddress.vault(settings, index);
    const trader = futuresAccountsOf(settings, new PublicKey(owner), 1n, index).trader;
    const read = await deps.chain.accounts([vault, trader]);
    if (!read) return null;
    if (read.every((account) => account === null || account.lamports === 0)) return index;
  }
  return null;
}

export async function reviewEnable(input: EnableInput, deps: FlowDeps): Promise<EnableReview | Failure> {
  const gate = futuresGate(deps.env);
  if (!gate.open) return fail(404, "FUTURES_AGENT_CLOSED", "Not found.");
  if (!gate.newAgents) return fail(503, "PAUSED", "New futures agents are paused for a moment. Every running one still closes and comes home.");
  if (!sealKeyConfigured(deps.env)) return fail(503, "UNAVAILABLE", "Not built here.");
  const human = addressOf(input.owner);
  if (!human) return fail(400, "VALIDATION_ERROR", "Not a wallet address.");
  const hasSeconds = typeof input.termSeconds === "number" && Number.isInteger(input.termSeconds) && input.termSeconds >= 60;
  const hasDays = typeof input.days === "number" && Number.isInteger(input.days) && input.days >= 1;
  if (!/^\d{1,20}$/.test(input.margin) || (!hasSeconds && !hasDays) || !FUTURES_SIDES.includes(input.side)) return fail(400, "VALIDATION_ERROR", "Not a futures budget.");
  if (!percentOk(input.stopPercent) || (input.takePercent !== null && !percentOk(input.takePercent))) return fail(400, "VALIDATION_ERROR", "A stop and a take are a move of the price above 0 and under 100 %.");
  const planRefused = input.plan ? planModeRefusal(input.plan) : null;
  if (planRefused) return fail(400, "VALIDATION_ERROR", planRefused);
  const market = await deps.phoenix.market(input.symbol.toUpperCase()).catch(() => null);
  if (!market) return fail(422, "NO_MARKET", "Phoenix has no such market.");
  if (!market.active) return fail(422, "MARKET_GATED", "Phoenix is not taking new positions on this market now.");
  const nowSeconds = (await deps.chain.seconds().catch(() => null)) ?? BigInt(Math.floor(deps.now() / 1000));
  const twap: TwapRule | null = input.twap
    ? {
        slices: input.twap.slices,
        intervalSeconds: input.twap.intervalSeconds,
        priceLimitUsd: input.twap.priceLimitUsd ?? null,
        slippageBps: input.twap.slippageBps ?? TWAP_DEFAULT_SLIPPAGE_BPS,
      }
    : null;
  const terms: FuturesTerms = {
    human,
    agent: gate.agent,
    symbol: market.symbol.toUpperCase(),
    marginMicro: BigInt(input.margin),
    leverage: input.leverage,
    stopPercent: input.stopPercent,
    takePercent: input.takePercent,
    side: input.side,
    expiresAt: hasSeconds ? termEndSeconds(nowSeconds, input.termSeconds!) : termEnd(nowSeconds, input.days!),
    ...(twap ? { twap } : {}),
  };
  const refusal = termsRefusal(terms, nowSeconds, market.maxLeverage);
  if (refusal) return fail(422, "REFUSED", `Not a futures budget: ${refusal}.`);
  if (twap) {
    const sliceNotionalMicro = (terms.marginMicro * BigInt(terms.leverage) * (10_000n - OPEN_ROOM_BPS)) / (10_000n * BigInt(twap.slices));
    const sliceLots = lotsForNotional(sliceNotionalMicro, market.markUsd, market.units);
    if (sliceLots <= 0n || notionalMicroOfLots(sliceLots, market.markUsd, market.units) < FUTURES_MARGIN_MIN_MICRO) {
      return fail(422, "REFUSED", "Not a futures budget: each slice is smaller than the market's minimum order size.");
    }
  }

  /* Her smart account: the one she names, when the program holds it and she alone signs it; otherwise a new one. */
  let account: SmartAccount;
  const known = addressOf(input.smartAccount);
  const [settingsInfo, configInfo] = (await deps.chain.accounts([known ?? ssaAddress.programConfig(), ssaAddress.programConfig()])) ?? [undefined, undefined];
  if (settingsInfo === undefined || configInfo === undefined) return fail(502, "UPSTREAM", "The network did not answer.");
  if (known && settingsInfo && settingsInfo.owner.equals(SSA_PROGRAM_ID)) {
    account = { kind: "present", settings: known, state: readSettings(settingsInfo.data) };
  } else {
    if (!configInfo) return fail(502, "UPSTREAM", "The smart account program is not readable.");
    account = { kind: "absent", config: readProgramConfig(configInfo.data) };
  }
  const settings = account.kind === "present" ? account.settings : null;
  const vaultIndex = await freeVaultIndex(deps, settings, human.toBase58());
  if (vaultIndex === null) return fail(409, "NO_VAULT", "Every futures vault of this account is in use. Stop one to start another.");
  const draft = futuresAccountsOf(settings ?? ssaAddress.settings(account.kind === "absent" ? account.config.smartAccountIndex + 1n : 0n), human, 1n, vaultIndex);

  const [traderInfo, conditionalInfo, usdcInfo] = (await deps.chain.accounts([draft.trader, draft.conditional, draft.humanUsdc])) ?? [undefined, undefined, undefined];
  if (traderInfo === undefined || conditionalInfo === undefined || usdcInfo === undefined) return fail(502, "UPSTREAM", "The network did not answer.");
  const usdc = usdcInfo && usdcInfo.data.length >= 72 ? Buffer.from(usdcInfo.data).readBigUInt64LE(64) : 0n;
  if (usdc < terms.marginMicro) return fail(409, "NO_USDC", "The wallet holds less USDC than this budget.");

  let deposit: readonly TransactionInstruction[];
  let createConditional: TransactionInstruction | null = null;
  try {
    deposit = await deps.phoenix.deposit(draft.vault.toBase58(), terms.marginMicro);
    if (!conditionalInfo) createConditional = await deps.phoenix.createConditional(draft.vault.toBase58(), human.toBase58());
  } catch {
    return fail(502, "UPSTREAM", "Phoenix did not build the deposit.");
  }
  const agentLamports = twap ? (BigInt(twap.slices + 6) * 35_000n > AGENT_NETWORK_MIN ? BigInt(twap.slices + 6) * 35_000n : AGENT_NETWORK_MIN) : AGENT_NETWORK_MIN;
  let plan;
  try {
    plan = planEnable({ terms, account, nowSeconds, maxLeverage: market.maxLeverage, deposit, createConditional, agentLamports, vaultIndex });
  } catch (error) {
    return fail(422, "REFUSED", error instanceof Error ? error.message : "Not built.");
  }

  const hash = await deps.chain.blockhash().catch(() => null);
  if (!hash) return fail(502, "UPSTREAM", "The network did not answer.");
  let register: Readonly<{ wire: string; digest: string; onboarder: string }> | null = null;
  if (!traderInfo) {
    const built = await deps.phoenix.buildRegister(human.toBase58(), plan.agent.vault.toBase58()).catch(() => null);
    const check = checkVaultRegister(built, human.toBase58(), plan.agent.vault.toBase58());
    if (!check.ok) return fail(502, "REFUSED", `Phoenix's registration was not as expected: ${check.reason}.`);
    const bytes = registerWire(registerTransaction(built as RegisterIxs, human.toBase58(), hash.blockhash));
    register = { ...bytes, onboarder: check.onboarder };
  }
  const wires = plan.transactions.map((instructions) => wireOf(human, instructions, hash.blockhash));
  /* Her plan mode rides with the pending record, never with the bytes: the submit joins exactly this record to the book. */
  const record = newRecord(plan.agent, deps.now(), input.plan ?? null);
  const key = recordKey("mainnet", record.owner, plan.agent.policy.toBase58());
  const ticket = issueSeal({ owner: record.owner, action: "enable", key, messages: wires.map((entry) => entry.digest), register: register ? { digest: register.digest, onboarder: register.onboarder } : null }, deps.env, deps.now(), REVIEW_TTL_MS);
  if (!ticket) return fail(503, "UNAVAILABLE", "Not built here.");
  /* Kept until her signature comes back: the submit joins exactly this record to the book. */
  await deps.store.collection<FuturesRecord>(BOOK).set(`fp:${key}`, record);
  const lots = Number(((terms.marginMicro * BigInt(terms.leverage)) / 1_000_000n).toString());
  return {
    ok: true,
    record,
    register: register?.wire ?? null,
    transactions: wires.map((entry) => entry.wire),
    ticket,
    agentLamports: agentLamports.toString(),
    positionUsd: lots,
    stopUsd: legsFrom(sideFor(terms, market), market.markUsd, terms).stopUsd,
    expiresAt: Number(terms.expiresAt),
  };
}

/** Her signed bytes against the seal: each message exactly the sealed one, paid and signed by her alone, her signature real. */
function signedMatches(seal: Seal, signed: readonly unknown[]): readonly VersionedTransaction[] | null {
  if (signed.length !== seal.messages.length) return null;
  const owner = new PublicKey(seal.owner);
  const out: VersionedTransaction[] = [];
  for (let i = 0; i < signed.length; i += 1) {
    const wire = signed[i];
    if (typeof wire !== "string" || wire.length > 4096) return null;
    let transaction: VersionedTransaction;
    try {
      transaction = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    } catch {
      return null;
    }
    const message = transaction.message.serialize();
    if (messageDigest(message) !== seal.messages[i]) return null;
    if (!transaction.message.staticAccountKeys[0]?.equals(owner) || transaction.message.header.numRequiredSignatures !== 1) return null;
    const signature = transaction.signatures[0];
    if (!signature || !ed25519Valid(message, signature, owner)) return null;
    out.push(transaction);
  }
  return out;
}

/** Her transactions in order, each confirmed before the next. */
async function relay(chain: ChainPort, transactions: readonly VersionedTransaction[]): Promise<Readonly<{ ok: true; signatures: readonly string[] }> | Failure> {
  const signatures: string[] = [];
  for (const transaction of transactions) {
    let signature: string;
    try {
      signature = await chain.send(transaction.serialize());
    } catch (error) {
      return fail(502, "NOT_SENT", error instanceof Error ? error.message.split("\n")[0]!.slice(0, 160) : "Not sent.");
    }
    signatures.push(signature);
    const landed = await chain.confirm(signature);
    if (landed === "failed") return fail(502, "FAILED", "A transaction failed on the chain.");
    if (landed === "unknown") return fail(504, "NOT_LANDED", "A transaction has not landed yet; it may still land.");
  }
  return { ok: true, signatures };
}

export type SubmitResult = Readonly<{ ok: true; record: FuturesRecord; signatures: readonly string[] }> | Failure;

export async function submitEnable(body: Readonly<{ ticket: unknown; register?: unknown; signed: unknown }>, deps: FlowDeps): Promise<SubmitResult> {
  const read = readSeal(body.ticket, deps.env, deps.now());
  if (!read.ok) return fail(read.code === "TICKET_EXPIRED" ? 409 : 400, read.code, "The budget is no longer valid. Review it again.");
  const seal = read.seal;
  if (seal.action !== "enable") return fail(400, "TICKET_INVALID", "Not this action.");
  const pending = readRecord(await deps.store.collection<unknown>(BOOK).get(`fp:${seal.key}`));
  const agent = pending ? agentOf(pending) : null;
  if (!pending || !agent || recordKey("mainnet", pending.owner, agent.policy.toBase58()) !== seal.key || pending.owner !== seal.owner) return fail(409, "TICKET_INVALID", "The budget is no longer valid. Review it again.");
  const transactions = signedMatches(seal, Array.isArray(body.signed) ? body.signed : []);
  if (!transactions) return fail(400, "SIGNED_MISMATCH", "The signed bytes are not the budget built.");
  const signatures: string[] = [];
  if (seal.register) {
    const signed = checkRegisterSigned({ owner: seal.owner, onboarder: seal.register.onboarder, digest: seal.register.digest }, body.register);
    if (!signed.ok) return fail(400, signed.code, "The signed registration is not the one built.");
    const sent = await deps.phoenix.sendRegister(registerSendBody(signed.wire, seal.owner, agent.vault.toBase58())).catch(() => ({ ok: false, status: 0 }));
    if (!sent.ok && sent.status >= 400 && sent.status < 500) return fail(502, "REFUSED", "Phoenix refused the registration.");
    const landed = await deps.chain.confirm(signed.signature);
    if (landed !== "landed") return fail(landed === "failed" ? 502 : 504, landed === "failed" ? "FAILED" : "NOT_LANDED", "Phoenix's registration has not landed; nothing else was sent.");
    signatures.push(signed.signature);
  }
  /* The book takes the agent before her money moves: a pass that finds no account yet only waits. */
  const record = withAction(pending, { at: deps.now(), kind: "enable", signature: "" });
  await saveRecord(deps.store, record);
  const relayed = await relay(deps.chain, transactions);
  if (!relayed.ok) {
    await saveRecord(deps.store, { ...record, note: relayed.reason });
    return relayed;
  }
  const done: FuturesRecord = { ...record, actions: record.actions.map((action) => (action.kind === "enable" && action.signature === "" ? { ...action, signature: relayed.signatures[relayed.signatures.length - 1]! } : action)), note: null };
  await saveRecord(deps.store, done);
  await deps.store.collection<unknown>(BOOK).delete(`fp:${seal.key}`).catch(() => undefined);
  return { ok: true, record: done, signatures: [...signatures, ...relayed.signatures] };
}

/* ------------------------------------------------------------------ the read: what her screen shows */

export type MarketPort = Pick<PhoenixPort, "market">;

/** The trader account of an agent as the chain holds it now, with its market; nulls where not read. */
export async function liveOf(agent: FuturesAgent, deps: Readonly<{ chain: ChainPort; phoenix: MarketPort }>): Promise<Readonly<{ trader: TraderNow | null; market: MarketInfo | null; vaultUsdcMicro: bigint | null; traderThere: boolean | null }>> {
  const market = await deps.phoenix.market(agent.terms.symbol).catch(() => null);
  const read = await deps.chain.accounts([agent.trader, agent.vaultUsdc]).catch(() => null);
  if (!read) return { trader: null, market, vaultUsdcMicro: null, traderThere: null };
  const [traderInfo, usdcInfo] = read;
  const trader = traderInfo && market ? traderNowOf(traderInfo.data, agent.vault.toBase58(), agent.terms.agent.toBase58(), market.assetId, market.units) : null;
  const vaultUsdcMicro = usdcInfo && usdcInfo.data.length >= 72 ? Buffer.from(usdcInfo.data).readBigUInt64LE(64) : 0n;
  return { trader, market, vaultUsdcMicro, traderThere: Boolean(traderInfo) };
}

export type AgentTwapCard = Readonly<{
  side: Side | null;
  slices: number;
  doneSlices: number;
  intervalSeconds: number;
  priceLimitUsd: number | null;
  slippageBps: number;
  lastSliceAt: number | null;
  nextSliceAt: number | null;
  pending: boolean;
}>;

export type AgentCard = Readonly<{
  key: string;
  policy: string;
  symbol: string;
  status: FuturesRecord["status"];
  marginMicro: string;
  leverage: number;
  stopPercent: number;
  takePercent: number | null;
  side: FuturesSide;
  expiresAt: number;
  createdAt: number;
  position: Readonly<{ side: Side; sizeUnits: number; entryUsd: number | null; markUsd: number | null; stopUsd: number | null; takeUsd: number | null }> | null;
  /** Her profit or loss against what she put in, micro-dollars as digits with a sign; null — not read. */
  pnlMicro: string | null;
  homeMicro: string;
  closed: FuturesRecord["closed"];
  note: string | null;
  smartAccount: string;
  /** Live TWAP schedule & progress when this agent runs a TWAP rule; absent or null otherwise. */
  twap?: AgentTwapCard | null;
  /** «Trade from the day's plan» and the price check's gap, as she set them. */
  plan: PlanMode;
  /** The agent's journal of entries, newest first: each «took» or «skipped», with its reason and numbers. */
  decisions: readonly Decision[];
}>;

export async function cardOf(record: FuturesRecord, deps: Readonly<{ chain: ChainPort; phoenix: MarketPort }>): Promise<AgentCard | null> {
  const agent = agentOf(record);
  if (!agent) return null;
  const live = record.status === "done" ? null : await liveOf(agent, deps).catch(() => null);
  const trader = live?.trader ?? null;
  const market = live?.market ?? null;
  const lots = trader?.positionLots ?? 0n;
  const opened = openedOf(record.opened);
  const side: Side | null = lots > 0n ? "long" : lots < 0n ? "short" : null;
  const units = market?.units ?? null;
  const position =
    side && units
      ? {
          side,
          sizeUnits: Number(lots < 0n ? -lots : lots) / 10 ** units.baseLotsDecimals,
          entryUsd: trader?.entryUsd ?? opened?.entryUsd ?? null,
          markUsd: market?.markUsd ?? null,
          stopUsd: opened?.stopUsd ?? null,
          takeUsd: opened?.takeUsd ?? null,
        }
      : null;
  const collateral = trader ? trader.collateralMicro + (live?.vaultUsdcMicro ?? 0n) + BigInt(record.homeMicro) : record.status === "done" ? BigInt(record.homeMicro) : null;
  const pnl = pnlMicro({ marginMicro: agent.terms.marginMicro, collateralMicro: collateral, positionLots: lots, entryUsd: position?.entryUsd ?? null, markUsd: market?.markUsd ?? null, units });
  const rule = agent.terms.twap ?? null;
  const progress = record.twap ?? null;
  const twap: AgentTwapCard | null = rule
    ? (() => {
        const doneSlices = progress?.doneSlices ?? 0;
        const pending = Boolean(progress?.pendingSignature);
        const lastSliceAt = progress?.lastSliceAt ?? null;
        const targetMicro = progress ? BigInt(progress.targetNotionalMicro) : (agent.terms.marginMicro * BigInt(agent.terms.leverage) * (10_000n - OPEN_ROOM_BPS)) / 10_000n;
        const absLots = lots < 0n ? -lots : lots;
        const heldEntry = position?.entryUsd ?? market?.markUsd ?? null;
        const heldCostMicro = absLots > 0n && heldEntry !== null && units ? notionalMicroOfLots(absLots, heldEntry, units) : 0n;
        const remainingMicro = targetMicro > heldCostMicro ? targetMicro - heldCostMicro : 0n;
        const remainingSlices = Math.max(1, rule.slices - doneSlices);
        const completeByTarget =
          doneSlices >= rule.slices ||
          (absLots > 0n && heldCostMicro >= (targetMicro * 98n) / 100n) ||
          (absLots > 0n && remainingMicro / BigInt(remainingSlices) < FUTURES_MARGIN_MIN_MICRO);
        const nextSliceAt =
          record.status === "working" && !pending && !completeByTarget
            ? lastSliceAt === null
              ? record.createdAt
              : lastSliceAt + rule.intervalSeconds * 1000
            : null;
        const resolvedSide: Side | null = side ?? progress?.side ?? (agent.terms.side === "auto" ? null : agent.terms.side);
        return {
          side: resolvedSide,
          slices: rule.slices,
          doneSlices,
          intervalSeconds: rule.intervalSeconds,
          priceLimitUsd: rule.priceLimitUsd,
          slippageBps: rule.slippageBps,
          lastSliceAt,
          nextSliceAt,
          pending,
        };
      })()
    : null;
  return {
    key: recordKey("mainnet", record.owner, agent.policy.toBase58()),
    policy: agent.policy.toBase58(),
    symbol: agent.terms.symbol,
    status: record.status,
    marginMicro: agent.terms.marginMicro.toString(),
    leverage: agent.terms.leverage,
    stopPercent: agent.terms.stopPercent,
    takePercent: agent.terms.takePercent,
    side: agent.terms.side,
    expiresAt: Number(agent.terms.expiresAt),
    createdAt: record.createdAt,
    position,
    pnlMicro: pnl === null ? null : pnl.toString(),
    homeMicro: record.homeMicro,
    closed: record.closed,
    note: record.note,
    smartAccount: record.settings,
    ...(twap ? { twap } : {}),
    plan: planModeOf(record.plan),
    decisions: (record.decisions ?? []).map(decisionOf).filter((row): row is Decision => row !== null).slice(-10).reverse(),
  };
}

export async function agentsOf(owner: string, deps: Readonly<{ store: GuardStore; chain: ChainPort; phoenix: MarketPort }>): Promise<Readonly<{ owner: string; agents: readonly AgentCard[] }>> {
  const records = await recordsOf(deps.store, owner);
  const newest = [...records].sort((a, b) => b.createdAt - a.createdAt).slice(0, 12);
  const cards = await Promise.all(newest.map((record) => cardOf(record, deps).catch(() => null)));
  return { owner, agents: cards.filter((card): card is AgentCard => card !== null) };
}

/* ------------------------------------------------------------------ her stop */

/** `closes` — a position stood and this stop closes it; `homeMicro` — USDC this stop itself sends her (digits). */
export type StopReview = Readonly<{ ok: true; transactions: readonly string[]; ticket: string; closes: boolean; homeMicro: string }>;

/**
 * Her stop's bytes — «Stop and all to wallet» — simulated on the chain as it stands before her wallet is asked:
 * - no position standing: as the vault, the delegate back, everything out of Phoenix and every USDC of the vault to her,
 *   the return policy removed — all of it in this one approval, no Ryntra after it;
 * - a position standing: as the vault, the delegate back, every TP/SL lifted and the position closed; the agent brings
 *   what the close frees home at once, and the same button, tapped again, brings it home by her own signature.
 * No gate is asked: her stop needs no key of Ryntra's, so neither the switches nor the agents' own gate ever holds it.
 */
export async function reviewStop(input: Readonly<{ owner: string; policy: string }>, deps: FlowDeps): Promise<StopReview | Failure> {
  if (!sealKeyConfigured(deps.env)) return fail(503, "UNAVAILABLE", "Not built here.");
  const record = await readOne(deps.store, input.owner, input.policy);
  const agent = record ? agentOf(record) : null;
  if (!record || !agent) return fail(404, "NOT_FOUND", "No such agent.");
  const live = await (deps.live ? deps.live(agent) : liveOf(agent, deps)).catch(() => null);
  if (!live || live.traderThere === null) return fail(502, "UPSTREAM", "Phoenix or the network did not answer.");
  /* The trader account is there but not read (its market unread): nothing is built blind. */
  if (live.traderThere && !live.trader) return fail(502, "UPSTREAM", "Phoenix or the network did not answer.");
  const trader = live.trader;
  const lots = trader?.positionLots ?? 0n;
  let transactions: readonly (readonly TransactionInstruction[])[];
  let homeMicro: bigint | null = null;
  try {
    if (lots !== 0n && trader && live.market) {
      const held: Side = lots > 0n ? "long" : "short";
      const worstTicks = worstCloseTicks(held, live.market);
      const plan = planOrder({
        assetId: live.market.assetId,
        order: null,
        resting: [],
        conditionals: [],
        request: { owner: agent.vault.toBase58(), symbol: agent.terms.symbol, kind: "reduce", sizeLots: lots < 0n ? -lots : lots, close: true, slippageBps: AGENT_SLIPPAGE_BPS },
        worstTicks,
        position: { lots, conditionalIndexes: trader.conditionalIndexes },
        conditionalAccount: true,
      });
      if (!plan.ok) return fail(422, plan.code, plan.reason);
      const close = await deps.phoenix.steps({ vault: agent.vault.toBase58(), signer: null, symbol: agent.terms.symbol, steps: plan.steps, routed: false });
      transactions = planStop(agent, close);
    } else if (lots !== 0n) {
      return fail(502, "UPSTREAM", "Phoenix or the network did not answer.");
    } else {
      const policyRead = await deps.chain.accounts([agent.policy]).catch(() => null);
      if (!policyRead) return fail(502, "UPSTREAM", "The network did not answer.");
      const removePolicy = policyRead[0] !== null && policyRead[0] !== undefined;
      const freeMicro = trader?.freeMicro ?? 0n;
      const vaultUsdcMicro = live.vaultUsdcMicro ?? 0n;
      if (!removePolicy && freeMicro === 0n && vaultUsdcMicro === 0n && (!trader || trader.delegate === "vault")) return fail(409, "HOME", "Everything is already in your wallet.");
      const withdraw = freeMicro > 0n ? await deps.phoenix.withdraw(agent.vault.toBase58(), freeMicro) : [];
      transactions = planHerWithdraw(agent, { freeMicro, vaultUsdcMicro, withdraw, removePolicy, handBack: trader !== null });
      homeMicro = freeMicro + vaultUsdcMicro;
    }
  } catch (error) {
    return fail(422, "REFUSED", error instanceof Error ? error.message : "Not built.");
  }
  const hash = await deps.chain.blockhash().catch(() => null);
  if (!hash) return fail(502, "UPSTREAM", "The network did not answer.");
  let wires;
  try {
    wires = transactions.map((instructions) => wireOf(agent.terms.human, instructions, hash.blockhash));
  } catch (error) {
    return fail(422, "REFUSED", error instanceof Error ? error.message : "Not built.");
  }
  for (const entry of wires) {
    const simulated = await deps.chain.simulate(entry.wire).catch(() => null);
    if (simulated && simulated.err) return fail(422, "WOULD_FAIL", "The stop would fail on the chain as it stands. Try again in a moment.");
  }
  const ticket = issueSeal(
    { owner: record.owner, action: "stop", key: recordKey("mainnet", record.owner, agent.policy.toBase58()), messages: wires.map((entry) => entry.digest), register: null, ...(homeMicro === null ? {} : { homeMicro: homeMicro.toString() }) },
    deps.env,
    deps.now(),
    REVIEW_TTL_MS,
  );
  if (!ticket) return fail(503, "UNAVAILABLE", "Not built here.");
  return { ok: true, transactions: wires.map((entry) => entry.wire), ticket, closes: homeMicro === null, homeMicro: (homeMicro ?? 0n).toString() };
}

export async function submitStop(body: Readonly<{ ticket: unknown; signed: unknown }>, deps: FlowDeps): Promise<SubmitResult> {
  const read = readSeal(body.ticket, deps.env, deps.now());
  if (!read.ok) return fail(read.code === "TICKET_EXPIRED" ? 409 : 400, read.code, "The stop is no longer valid. Tap it again.");
  if (read.seal.action !== "stop") return fail(400, "TICKET_INVALID", "Not this action.");
  const record = readRecord(await deps.store.collection<unknown>(BOOK).get(read.seal.key));
  if (!record || record.owner !== read.seal.owner) return fail(404, "NOT_FOUND", "No such agent.");
  const transactions = signedMatches(read.seal, Array.isArray(body.signed) ? body.signed : []);
  if (!transactions) return fail(400, "SIGNED_MISMATCH", "The signed bytes are not the stop built.");
  const relayed = await relay(deps.chain, transactions);
  if (!relayed.ok) return relayed;
  const closed = record.closed ?? (record.opened ? { at: deps.now(), reason: "stopping" as const } : null);
  /* Everything came home in her own signature: the agent is done. A closed position's money is still on its way. */
  const home = read.seal.homeMicro;
  const after: FuturesRecord =
    home !== undefined
      ? { ...record, status: "done", closed, homeMicro: (BigInt(record.homeMicro) + BigInt(home)).toString(), note: null }
      : { ...record, status: record.status === "done" ? "done" : "stopping", closed, note: null };
  const stoppedRecord = withAction(after, { at: deps.now(), kind: "stop", signature: relayed.signatures[relayed.signatures.length - 1]! });
  await saveRecord(deps.store, stoppedRecord);
  return { ok: true, record: stoppedRecord, signatures: relayed.signatures };
}

export { FUTURES_DAYS_DEFAULT };
