/**
 * The futures agent at work: one pass over its book, every minute (vercel.json). For each agent: read the vault's trader
 * account and the market, decide the next move (`./decide.ts`), build it with Phoenix's SDK, hold the bytes to the bounds
 * (`./bounds.ts`), simulate them on the chain as it stands, sign with the agent's key, write the signature into the
 * key's journal — the one its watchdog reads (`../mandate/watchdog.server.ts`), so any signature of the key that is not
 * there is someone else's — and send. One move per agent per pass; the next pass sees what landed.
 *
 * The key — the agent's (`../mandate/agent-service.server.ts` `agentKeyFor`): on mainnet only in Google Cloud KMS. No key,
 * no durable store, or the mandate's gate closed — the pass sits still and says why. A stop, a close and the way home run
 * whatever the switches say; only a new position waits for them.
 */

import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import { AGENT_PRIORITY_FEE_CEILING_LAMPORTS } from "../mandate/agent.ts";
import type { AgentJournal } from "../mandate/signer.server.ts";
import { policyExecuteInstruction } from "../mandate/ssa.ts";
import type { GuardStore } from "../guard/store.ts";
import type { KeySigner } from "../launch/signer/signer.server.ts";
import { DEFAULT_LEG_PERCENT } from "../phoenix/orders-model.ts";
import { planOrder, routedThroughBuilder, type OrderRequest, type PlanStep } from "../phoenix/orders.ts";
import { ed25519Valid } from "../solana/limits/trigger-tx.ts";
import { buildV1Wire, kitInstruction, readV1, withV1Signature } from "../solana/v1-tx.ts";
import { futuresRefusal, type Bounds } from "./bounds.ts";
import { AGENT_SLIPPAGE_BPS, nextMove, type Facts, type Move } from "./decide.ts";
import { vaultCollateral, type FuturesAgent } from "./enable.ts";
import { RETURN, delegateInstruction, toHerInstruction } from "./policy.ts";
import type { ChainPort, MarketInfo, PhoenixPort } from "./ports.ts";
import { lookingAgainLater, planModeOf, planOpen, priceCheck, withDecision, type Decision, type DecisionFigure, type PlanRound, type ReferencePrice } from "./plan-mode.ts";
import { agentOf, clusterPrefix, openedJson, openedOf, readRecord, twapProgressOf, withAction, type ActionKind, type FuturesRecord } from "./record.ts";
import { BOOK, futuresGate, liveOf, saveRecord } from "./service.server.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What one of the agent's transactions pays for priority, lamports: well under the agent's ceiling. */
export const AGENT_PRIORITY_LAMPORTS = 20_000n;
const UNIT_ROOM = 1.25;
const MAX_UNITS = 1_400_000;
const LOADED_FALLBACK = 16 * 1024 * 1024;
const LOADED_MAX = 64 * 1024 * 1024;
/** A pass's whole budget: the cron's route has a minute, the leases a minute too. */
export const PASS_BUDGET_MS = 45_000;
export const LEASE_MS = 60_000;
/** A record whose trader account never appeared — her approval never landed — leaves the book after this. */
export const ABANDONED_MS = 15 * 60_000;

export type PassDeps = Readonly<{
  env: Env;
  now: () => number;
  chain: ChainPort;
  phoenix: PhoenixPort;
  store: GuardStore;
  key: KeySigner | null;
  journal: AgentJournal;
  /** The trader account and the market now; the chain's own read unless a test hands one. */
  live?: (agent: FuturesAgent) => ReturnType<typeof liveOf>;
  /** The day's analysis now — its plans — for an agent that trades from it; null when it could not be read. */
  plans?: () => Promise<PlanRound | null>;
  /**
   * CoinGecko's price of the agent's asset, for the price check before every entry. Without it, or when it answers
   * none, the agent does not enter.
   */
  reference?: (symbol: string) => Promise<ReferencePrice | null>;
}>;

export type PassLine = Readonly<{ policy: string; move: Move["kind"]; outcome: "sent" | "refused" | "failed" | "held" | "skipped"; note?: string }>;

const leaseKeys = (policy: string, at: number) => {
  const bucket = Math.floor(at / LEASE_MS);
  return [`fw:mainnet:${policy}:${bucket}`, `fw:mainnet:${policy}:${bucket - 1}`];
};

/** The plan's steps for a move on the market, the vault's account, the agent its delegate. */
export function stepsOf(move: Move, agent: FuturesAgent, market: MarketInfo, conditionalIndexes: readonly number[], positionLots: bigint = 0n): readonly PlanStep[] | string {
  const base = { owner: agent.vault.toBase58(), symbol: agent.terms.symbol, signer: agent.terms.agent.toBase58(), format: "v1" as const };
  const facts = { assetId: market.assetId, order: null, resting: [], conditionals: [] };
  const slippageBps = agent.terms.twap?.slippageBps ?? AGENT_SLIPPAGE_BPS;
  let request: OrderRequest;
  let worstTicks: bigint | null = null;
  let position = null as { lots: bigint; conditionalIndexes: readonly number[] } | null;
  if (move.kind === "open") {
    request = { ...base, kind: "open", side: move.side, type: "market", tif: "fok", sizeLots: move.lots, priceTicks: null, slippageBps, tpTicks: move.takeTicks, slTicks: move.stopTicks, tpPercent: DEFAULT_LEG_PERCENT, slPercent: DEFAULT_LEG_PERCENT, depositMicro: 0n };
    worstTicks = move.worstTicks;
  } else if (move.kind === "slice") {
    request = { ...base, kind: "open", side: move.side, type: "market", tif: "fok", sizeLots: move.lots, priceTicks: null, slippageBps, tpTicks: move.takeTicks, slTicks: move.stopTicks, tpPercent: DEFAULT_LEG_PERCENT, slPercent: DEFAULT_LEG_PERCENT, depositMicro: 0n };
    worstTicks = move.worstTicks;
    position = { lots: positionLots !== 0n ? positionLots : move.side === "long" ? 1n : -1n, conditionalIndexes };
  } else if (move.kind === "protect") {
    request = { ...base, kind: "protect", tpTicks: move.takeTicks, slTicks: move.stopTicks, tpPercent: DEFAULT_LEG_PERCENT, slPercent: DEFAULT_LEG_PERCENT };
    position = { lots: move.side === "long" ? 1n : -1n, conditionalIndexes: [] };
  } else if (move.kind === "close") {
    request = { ...base, kind: "reduce", sizeLots: move.lots, close: true, slippageBps: AGENT_SLIPPAGE_BPS };
    worstTicks = move.worstTicks;
    position = { lots: move.side === "long" ? move.lots : -move.lots, conditionalIndexes };
  } else {
    return "not an order";
  }
  const plan = planOrder({ ...facts, request, worstTicks, position, conditionalAccount: true });
  return plan.ok ? plan.steps : plan.reason;
}

/** The way home's instructions through the return policy, with the rule each one meets. */
export async function homeExecution(move: Move, agent: FuturesAgent, phoenix: PhoenixPort): Promise<Readonly<{ instruction: TransactionInstruction; bounds: Bounds }>> {
  const inner: TransactionInstruction[] = [];
  const indices: number[] = [];
  let homeMicro = 0n;
  let handBack = false;
  if (move.kind === "withdraw") {
    const [approve, withdraw, unwrap] = vaultCollateral("withdraw", agent.vault, move.freeMicro, await phoenix.withdraw(agent.vault.toBase58(), move.freeMicro));
    inner.push(approve!, withdraw!, unwrap!);
    indices.push(RETURN.approve, RETURN.withdraw, RETURN.unwrap);
    homeMicro = move.homeMicro;
  } else if (move.kind === "send") {
    homeMicro = move.homeMicro;
  } else if (move.kind === "handBack") {
    inner.push(delegateInstruction(agent, agent.vault));
    indices.push(RETURN.handBack);
    handBack = true;
  }
  if (homeMicro > 0n) {
    inner.push(toHerInstruction(agent, homeMicro));
    indices.push(RETURN.toHer);
  }
  return { instruction: policyExecuteInstruction({ policy: agent.policy, signer: agent.terms.agent, instructions: inner, constraintIndices: indices, accountIndex: agent.vaultIndex }), bounds: { kind: "return", homeMicro, handBack } };
}

/** Units and data from the simulation, with room; the fallback when the endpoint did not say. */
function limitsFrom(units: number | null, loaded: number | null) {
  return {
    computeUnitLimit: units && units > 0 ? Math.min(MAX_UNITS, Math.ceil(units * UNIT_ROOM)) : MAX_UNITS,
    loadedAccountsDataSizeLimit: loaded && loaded > 0 ? Math.min(LOADED_MAX, Math.ceil(loaded * UNIT_ROOM)) : LOADED_FALLBACK,
    priorityFeeLamports: AGENT_PRIORITY_LAMPORTS < AGENT_PRIORITY_FEE_CEILING_LAMPORTS ? AGENT_PRIORITY_LAMPORTS : AGENT_PRIORITY_FEE_CEILING_LAMPORTS,
  };
}

type Sent =
  | Readonly<{ ok: true; signature: string; confirmed: "landed" | "unknown" }>
  | Readonly<{ ok: false; outcome: "refused" | "failed"; note: string; broadcastAttempted?: boolean; signature?: string }>;

/**
 * Build, hold, simulate, sign, journal, persist pending state (when requested), and send — the one road of the agent's
 * key on futures. The bounds are asked of the very bytes the key signs; a simulation that fails is never paid for.
 */
export async function signAndSend(
  agent: FuturesAgent,
  instructions: readonly TransactionInstruction[],
  bounds: Bounds,
  action: ActionKind,
  deps: Pick<PassDeps, "chain" | "key" | "journal" | "now">,
  beforeSend?: (signature: string) => Promise<void>,
): Promise<Sent> {
  if (!deps.key) return { ok: false, outcome: "refused", note: "no key here" };
  const payer = agent.terms.agent.toBase58();
  const hash = await deps.chain.blockhash().catch(() => null);
  if (!hash) return { ok: false, outcome: "failed", note: "no blockhash" };
  const build = (limits: ReturnType<typeof limitsFrom>) => buildV1Wire({ owner: payer, instructions: instructions.map(kitInstruction), blockhash: hash.blockhash, lastValidBlockHeight: hash.lastValidBlockHeight, limits });
  const first = build(limitsFrom(null, null));
  const refusedFirst = futuresRefusal(readV1(Buffer.from(first, "base64")).view, agent, bounds);
  if (refusedFirst) return { ok: false, outcome: "refused", note: refusedFirst };
  const simulated = await deps.chain.simulate(first).catch(() => null);
  if (!simulated) return { ok: false, outcome: "failed", note: "the simulation did not answer" };
  if (simulated.err) return { ok: false, outcome: "failed", note: `the chain would refuse it: ${JSON.stringify(simulated.err).slice(0, 120)}` };
  const wire = build(limitsFrom(simulated.units, simulated.loaded));
  const read = readV1(Buffer.from(wire, "base64"));
  const refused = futuresRefusal(read.view, agent, bounds);
  const messageSha256 = (await import("node:crypto")).createHash("sha256").update(read.messageBytes).digest("hex");
  const row = (signature: string | null, outcome: "SIGNED" | "REFUSED", reason: string | null) => ({
    v: 1 as const,
    cluster: "mainnet",
    role: "agent" as const,
    mode: deps.key!.mode,
    signer: payer,
    keyRef: deps.key!.keyRef,
    policy: agent.policy.toBase58(),
    action: `futures:${action}`,
    messageSha256,
    signature,
    outcome,
    reason,
    at: new Date(deps.now()).toISOString(),
  });
  if (refused) {
    await deps.journal(row(null, "REFUSED", refused)).catch(() => undefined);
    return { ok: false, outcome: "refused", note: refused };
  }
  const signature = await deps.key.sign(read.messageBytes);
  if (!ed25519Valid(read.messageBytes, signature, agent.terms.agent)) return { ok: false, outcome: "refused", note: "the key's signature does not verify" };
  const signatureText = getBase58Decoder().decode(signature);
  /* No row, no signature: the journal is what tells the watchdog this signature is the agent's own. */
  try {
    await deps.journal(row(signatureText, "SIGNED", null));
  } catch {
    return { ok: false, outcome: "refused", note: "the journal did not keep the row" };
  }
  if (beforeSend) {
    try {
      await beforeSend(signatureText);
    } catch {
      return { ok: false, outcome: "refused", note: "could not persist pending state before broadcast" };
    }
  }
  try {
    const sent = await deps.chain.send(withV1Signature(Buffer.from(wire, "base64"), payer, signature));
    const landed = await deps.chain.confirm(sent);
    if (landed === "failed") return { ok: false, outcome: "failed", note: "it failed on the chain", signature: sent };
    return { ok: true, signature: sent, confirmed: landed };
  } catch (error) {
    return {
      ok: false,
      outcome: "failed",
      note: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 120) : "not sent",
      broadcastAttempted: true,
      signature: signatureText,
    };
  }
}

const PENDING_SLICE_EXPIRE_MS = 180_000;

/** The facts the agent decides from, read now. */
async function factsOf(record: FuturesRecord, agent: FuturesAgent, deps: PassDeps): Promise<Readonly<{ facts: Facts; market: MarketInfo | null; conditionalIndexes: readonly number[]; traderThere: boolean | null }>> {
  const live = await (deps.live ? deps.live(agent) : liveOf(agent, deps));
  const nowSeconds = (await deps.chain.seconds().catch(() => null)) ?? BigInt(Math.floor(deps.now() / 1000));
  const trader = live.trader;
  return {
    market: live.market,
    conditionalIndexes: trader?.conditionalIndexes ?? [],
    traderThere: live.traderThere,
    facts: {
      nowSeconds,
      nowMs: deps.now(),
      status: record.status,
      opened: openedOf(record.opened),
      twap: twapProgressOf(record.twap),
      positionLots: trader ? trader.positionLots : null,
      entryUsd: trader?.entryUsd ?? null,
      conditionals: trader?.conditionals ?? 0,
      freeMicro: trader ? trader.freeMicro : null,
      collateralMicro: trader ? trader.collateralMicro : null,
      vaultUsdcMicro: live.vaultUsdcMicro ?? 0n,
      delegate: trader ? trader.delegate : null,
      market: live.market ? { markUsd: live.market.markUsd, prevDayMarkUsd: live.market.prevDayMarkUsd, units: live.market.units, maxLeverage: live.market.maxLeverage } : null,
    },
  };
}

/** Reconciles an in-flight TWAP slice whose confirmation timed out before deciding the next move. */
async function reconcilePendingSlice(
  current: FuturesRecord,
  agent: FuturesAgent,
  preFacts: Facts,
  deps: PassDeps,
): Promise<Readonly<{ record: FuturesRecord; settled: boolean; freshSnapshot?: Awaited<ReturnType<typeof factsOf>> }>> {
  const twap = current.twap;
  if (!twap || !twap.pendingSignature) return { record: current, settled: false };
  const confirmed = await (deps.chain.status ? deps.chain.status(twap.pendingSignature) : deps.chain.confirm(twap.pendingSignature)).catch(() => "unknown" as const);
  const prevLots = current.opened ? BigInt(current.opened.lots) : 0n;
  const aged = twap.pendingAt != null && deps.now() - twap.pendingAt > PENDING_SLICE_EXPIRE_MS;

  if (confirmed === "landed") {
    /* Re-read live on-chain facts AFTER chain.status confirms landing so a fresh Slice 1 is never judged on stale pre-landing 0n lots. */
    const postSnap = await factsOf(current, agent, deps);
    const postFacts = postSnap.facts;
    if (postFacts.positionLots === null) {
      /* Post-landing RPC read failed: keep pendingSignature intact and retry next pass instead of guessing. */
      return { record: current, settled: false };
    }
    const absLots = postFacts.positionLots < 0n ? -postFacts.positionLots : postFacts.positionLots;
    const doneSlices = Math.min(twap.totalSlices, twap.pendingSliceIndex ?? twap.doneSlices + 1);
    const side = postFacts.positionLots !== 0n ? (postFacts.positionLots > 0n ? "long" : "short") : twap.side;
    let opened = current.opened;
    let status = current.status;
    let closed = current.closed;
    if (side && absLots > 0n) {
      const entryUsd = postFacts.entryUsd ?? current.opened?.entryUsd ?? postFacts.market?.markUsd ?? 0;
      const sign = side === "long" ? 1 : -1;
      const stopUsd = entryUsd > 0 ? entryUsd * (1 - (sign * agent.terms.stopPercent) / 100) : current.opened?.stopUsd ?? 0;
      const takeUsd = agent.terms.takePercent === null || !(entryUsd > 0) ? null : entryUsd * (1 + (sign * agent.terms.takePercent) / 100);
      opened = openedJson({ side, lots: absLots, entryUsd, stopUsd, takeUsd, at: current.opened?.at ?? deps.now() });
    } else if (absLots === 0n && status === "working") {
      /* Confirmed on-chain AND post-landing position is 0: stopped/closed by its leg — transition to returning, never re-enter. */
      opened = opened ?? openedJson({ side: side ?? "long", lots: 0n, entryUsd: postFacts.market?.markUsd ?? 0, stopUsd: 0, takeUsd: null, at: twap.pendingAt ?? deps.now() });
      closed = closed ?? { at: deps.now(), reason: "leg" };
      status = "returning";
    }
    const reconciled: FuturesRecord = {
      ...current,
      status,
      opened,
      closed,
      twap: { ...twap, side, doneSlices, lastSliceAt: twap.pendingAt ?? deps.now(), pendingSignature: null, pendingAt: null, pendingSliceIndex: null },
      note: null,
    };
    await saveRecord(deps.store, reconciled);
    return { record: reconciled, settled: true, freshSnapshot: postSnap };
  }

  const preAbsLots = preFacts.positionLots !== null ? (preFacts.positionLots < 0n ? -preFacts.positionLots : preFacts.positionLots) : null;
  const grewOnChain = preAbsLots !== null && preAbsLots > prevLots;
  if (aged && grewOnChain && preAbsLots !== null && preFacts.positionLots !== null) {
    const doneSlices = Math.min(twap.totalSlices, twap.pendingSliceIndex ?? twap.doneSlices + 1);
    const side = preFacts.positionLots > 0n ? "long" : "short";
    const entryUsd = preFacts.entryUsd ?? current.opened?.entryUsd ?? preFacts.market?.markUsd ?? 0;
    const sign = side === "long" ? 1 : -1;
    const stopUsd = entryUsd > 0 ? entryUsd * (1 - (sign * agent.terms.stopPercent) / 100) : current.opened?.stopUsd ?? 0;
    const takeUsd = agent.terms.takePercent === null || !(entryUsd > 0) ? null : entryUsd * (1 + (sign * agent.terms.takePercent) / 100);
    const reconciled: FuturesRecord = {
      ...current,
      opened: openedJson({ side, lots: preAbsLots, entryUsd, stopUsd, takeUsd, at: current.opened?.at ?? deps.now() }),
      twap: { ...twap, side, doneSlices, lastSliceAt: twap.pendingAt ?? deps.now(), pendingSignature: null, pendingAt: null, pendingSliceIndex: null },
      note: null,
    };
    await saveRecord(deps.store, reconciled);
    return { record: reconciled, settled: true };
  }

  /* Clear only when the chain explicitly reports failure, OR when expired AND a live account read confirmed no growth. */
  if (confirmed === "failed" || (aged && preFacts.positionLots !== null)) {
    const cleared: FuturesRecord = {
      ...current,
      twap: { ...twap, pendingSignature: null, pendingAt: null, pendingSliceIndex: null },
      note: null,
    };
    await saveRecord(deps.store, cleared);
    return { record: cleared, settled: true };
  }
  return { record: current, settled: false };
}

/** One agent, one move. */
export async function runOne(record: FuturesRecord, deps: PassDeps): Promise<PassLine> {
  const agent = agentOf(record);
  if (!agent) return { policy: "?", move: "wait", outcome: "skipped", note: "not a record" };
  const policy = agent.policy.toBase58();
  const gate = futuresGate(deps.env);
  let snapshot = await factsOf(record, agent, deps);
  /* Her approval never landed: nothing of hers is there, and the book lets the record go. */
  if (snapshot.traderThere === false && deps.now() - record.createdAt > ABANDONED_MS && snapshot.facts.vaultUsdcMicro === 0n) {
    await saveRecord(deps.store, { ...record, status: "done", note: "not started" });
    return { policy, move: "done", outcome: "held", note: "not started" };
  }
  const recon = await reconcilePendingSlice(record, agent, snapshot.facts, deps);
  let current = recon.record;
  if (recon.freshSnapshot) {
    snapshot = recon.freshSnapshot;
  } else if (recon.settled) {
    /* Re-read live on-chain facts after settling a pending slice so decisions never act on stale pre-settlement state. */
    snapshot = await factsOf(current, agent, deps);
  }
  const { facts, market, conditionalIndexes } = snapshot;
  /* The position closed by its own stop or take: the record says so, and the money starts home. */
  if (current.opened && !current.closed && facts.positionLots === 0n && current.status === "working") {
    current = { ...current, closed: { at: deps.now(), reason: "leg" }, status: "returning" };
    await saveRecord(deps.store, current);
  }
  let move = nextMove(agent.terms, { ...facts, status: current.status, opened: openedOf(current.opened), twap: twapProgressOf(current.twap) });
  const note = (text: string | null) => saveRecord(deps.store, { ...current, note: text });
  if (move.kind === "wait" || move.kind === "hold") {
    const nextNote = move.kind === "wait" ? move.reason : move.reason === "priceLimit" || move.reason === "pendingSlice" ? move.reason : null;
    if (current.note !== nextNote) await note(nextNote);
    return { policy, move: move.kind, outcome: "held", ...(nextNote ? { note: nextNote } : {}) };
  }
  if (move.kind === "done") {
    await saveRecord(deps.store, { ...current, status: "done", note: null });
    return { policy, move: "done", outcome: "held", note: move.reason };
  }
  /* Only a new position or TWAP entry slice waits for the switches; a close, TP/SL and the way home never do. */
  if ((move.kind === "open" || move.kind === "slice") && (!gate.open || !gate.newPositions)) {
    await note("paused");
    return { policy, move: move.kind, outcome: "held", note: "paused" };
  }

  /*
   * Before an entry, and only before one: the day's plan, when she trades from it, and the price check against
   * CoinGecko's. A skip is written with its reason and numbers, and the agent looks again a little later; a close, a stop
   * and the way home never pass through here. The check stops her own rule and TWAP only on a gap past hers: with no
   * fresh price at CoinGecko they enter as they did before it, and the journal says nothing was there to check against.
   */
  let took: Omit<Decision, "at" | "verdict"> | null = null;
  if (move.kind === "open" || move.kind === "slice") {
    const nowMs = deps.now();
    const mode = planModeOf(current.plan);
    const fromPlan = mode.on && move.kind === "open" && !agent.terms.twap;
    const symbol = agent.terms.symbol;
    if (lookingAgainLater(current.decisions, nowMs)) {
      if (current.note !== "lookingAgain") await note("lookingAgain");
      return { policy, move: move.kind, outcome: "held", note: "lookingAgain" };
    }
    const skip = async (code: Decision["code"], figures: Readonly<Record<string, DecisionFigure>>, round: number | null): Promise<PassLine> => {
      const decision: Decision = { at: nowMs, verdict: "skipped", code, symbol, round, mode: fromPlan ? "plan" : "own", figures };
      await saveRecord(deps.store, { ...current, note: code, decisions: withDecision(current.decisions, decision) });
      return { policy, move: move.kind, outcome: "held", note: code };
    };
    let figures: Readonly<Record<string, DecisionFigure>> = {};
    let round: number | null = null;
    if (fromPlan) {
      if (!facts.market) return { policy, move: move.kind, outcome: "held", note: "unread" };
      const plans = deps.plans ? await deps.plans().catch(() => null) : null;
      const opened = planOpen({ terms: agent.terms, mode, round: plans, market: facts.market, freeMicro: facts.freeMicro, nowMs });
      if (!opened.ok) return skip(opened.code, opened.figures, opened.round);
      move = opened.move;
      figures = opened.figures;
      round = opened.round;
    }
    const markUsd = facts.market?.markUsd ?? null;
    if (markUsd === null) return { policy, move: move.kind, outcome: "held", note: "unread" };
    const reference = deps.reference ? await deps.reference(symbol).catch(() => null) : null;
    const check = priceCheck({ entryUsd: markUsd, reference, gapPercent: mode.gapPercent, nowMs });
    if (!check.ok && (fromPlan || check.code === "PRICE_GAP")) return skip(check.code, { ...figures, ...check.figures }, round);
    took = check.ok
      ? { code: "TOOK", symbol, round, mode: fromPlan ? "plan" : "own", figures: { ...figures, ...check.figures } }
      : { code: "TOOK_UNCHECKED", symbol, round, mode: "own", figures: { ...figures, ...check.figures, unchecked: { value: 1, source: check.code, at: nowMs } } };
  }

  let instructions: readonly TransactionInstruction[];
  let bounds: Bounds;
  try {
    if (move.kind === "open" || move.kind === "slice" || move.kind === "protect" || move.kind === "close") {
      if (!market) return { policy, move: move.kind, outcome: "held", note: "unread" };
      const steps = stepsOf(move, agent, market, conditionalIndexes, facts.positionLots ?? 0n);
      if (typeof steps === "string") return { policy, move: move.kind, outcome: "refused", note: steps };
      const builder = deps.phoenix.builder();
      const routed = builder !== null && steps.some(routedThroughBuilder);
      const flightRoot = routed ? await deps.phoenix.flightRoot() : null;
      if (routed && !flightRoot) return { policy, move: move.kind, outcome: "held", note: "unread" };
      instructions = await deps.phoenix.steps({ vault: agent.vault.toBase58(), signer: agent.terms.agent.toBase58(), symbol: agent.terms.symbol, steps, routed: builder !== null });
      bounds = { kind: "order", steps, orderbook: market.orderbook, spline: market.spline, builder, flightRoot };
    } else {
      const home = await homeExecution(move, agent, deps.phoenix);
      instructions = [home.instruction];
      bounds = home.bounds;
    }
  } catch (error) {
    return { policy, move: move.kind, outcome: "failed", note: error instanceof Error ? error.message.slice(0, 120) : "not built" };
  }

  const action: ActionKind = move.kind === "withdraw" ? "withdraw" : move.kind;
  const actionNote = (move.kind === "open" || move.kind === "slice") && move.sliceIndex && move.totalSlices ? `${move.sliceIndex}/${move.totalSlices}` : undefined;
  const isTwapEntry = Boolean(current.twap && (move.kind === "open" || move.kind === "slice"));
  const savedRef: { current: FuturesRecord | null } = { current: null };
  const beforeSend = isTwapEntry
    ? async (signature: string) => {
        const twapMove = move as Extract<Move, { kind: "open" | "slice" }>;
        savedRef.current = withAction(
          {
            ...current,
            twap: {
              ...current.twap!,
              side: current.twap!.side ?? twapMove.side,
              pendingSignature: signature,
              pendingAt: deps.now(),
              pendingSliceIndex: twapMove.sliceIndex ?? current.twap!.doneSlices + 1,
            },
            note: "pendingSlice",
          },
          { at: deps.now(), kind: action, signature, ...(actionNote ? { note: actionNote } : {}) },
        );
        await saveRecord(deps.store, savedRef.current);
      }
    : undefined;

  const sent = await signAndSend(agent, instructions, bounds, action, deps, beforeSend);
  const pendingSaved = savedRef.current;
  if (!sent.ok) {
    if (pendingSaved && sent.broadcastAttempted) {
      /* Broadcast may still land after RPC timeout: preserve pendingSignature so next pass reconciles cleanly. */
      return { policy, move: move.kind, outcome: sent.outcome, note: sent.note };
    }
    if (pendingSaved && current.twap) {
      /* On-chain confirmation definitively returned failed: clear pendingSignature while keeping the action log. */
      await saveRecord(deps.store, {
        ...pendingSaved,
        twap: { ...current.twap, pendingSignature: null, pendingAt: null, pendingSliceIndex: null },
        note: sent.note.slice(0, 160),
      });
      return { policy, move: move.kind, outcome: sent.outcome, note: sent.note };
    }
    await note(sent.note.slice(0, 160));
    return { policy, move: move.kind, outcome: sent.outcome, note: sent.note };
  }
  let next: FuturesRecord = pendingSaved
    ? { ...pendingSaved, note: null }
    : withAction({ ...current, note: null }, { at: deps.now(), kind: action, signature: sent.signature, ...(actionNote ? { note: actionNote } : {}) });
  if (move.kind === "open" || move.kind === "slice") {
    if (current.twap) {
      if (sent.confirmed === "unknown") {
        next = {
          ...next,
          twap: {
            ...current.twap,
            side: current.twap.side ?? move.side,
            pendingSignature: sent.signature,
            pendingAt: pendingSaved?.twap?.pendingAt ?? deps.now(),
            pendingSliceIndex: move.sliceIndex ?? current.twap.doneSlices + 1,
          },
          note: "pendingSlice",
        };
      } else {
        const heldAbs = facts.positionLots !== null ? (facts.positionLots < 0n ? -facts.positionLots : facts.positionLots) : 0n;
        next = {
          ...next,
          opened: openedJson({
            side: move.side,
            lots: heldAbs + move.lots,
            entryUsd: move.entryUsd,
            stopUsd: move.stopUsd,
            takeUsd: move.takeUsd,
            at: current.opened?.at ?? deps.now(),
          }),
          twap: {
            ...current.twap,
            side: move.side,
            doneSlices: Math.min(current.twap.totalSlices, move.sliceIndex ?? current.twap.doneSlices + 1),
            lastSliceAt: deps.now(),
            pendingSignature: null,
            pendingAt: null,
            pendingSliceIndex: null,
          },
        };
      }
    } else if (move.kind === "open") {
      next = { ...next, opened: openedJson({ side: move.side, lots: move.lots, entryUsd: move.entryUsd, stopUsd: move.stopUsd, takeUsd: move.takeUsd, at: deps.now() }) };
    }
  }
  if (took) next = { ...next, decisions: withDecision(current.decisions, { ...took, at: deps.now(), verdict: "took" }) };
  if (move.kind === "close") next = { ...next, status: "returning", closed: next.closed ?? { at: deps.now(), reason: move.reason } };
  if (move.kind === "withdraw" || move.kind === "send") next = { ...next, status: next.status === "working" ? "returning" : next.status, homeMicro: (BigInt(next.homeMicro) + move.homeMicro).toString() };
  if (move.kind === "handBack") next = { ...next, status: "done" };
  await saveRecord(deps.store, next);
  return { policy, move: move.kind, outcome: "sent" };
}

/** One pass over every agent still at work: each under its lease, the whole within the pass's budget. */
export async function futuresMinute(deps: PassDeps): Promise<Readonly<{ ok: boolean; reason?: string; lines: readonly PassLine[] }>> {
  const gate = futuresGate(deps.env);
  if (!gate.open) return { ok: false, reason: "closed", lines: [] };
  if (!deps.key) return { ok: false, reason: "no key", lines: [] };
  const book = deps.store.collection<unknown>(BOOK);
  const rows = (await book.valuesWithPrefix(clusterPrefix("mainnet"))).map(readRecord).filter((row): row is FuturesRecord => row !== null && row.status !== "done");
  const started = deps.now();
  const lines: PassLine[] = [];
  for (const record of rows) {
    if (deps.now() - started > PASS_BUDGET_MS) break;
    const agent = agentOf(record);
    if (!agent) continue;
    const keys = leaseKeys(agent.policy.toBase58(), deps.now());
    const taken = await book.insertAllIfAbsent(keys.map((key) => ({ key, value: { claimedAt: deps.now() } }))).catch(() => false);
    if (!taken) continue;
    try {
      const fresh = readRecord(await book.get(`f:mainnet:${record.owner}:${agent.policy.toBase58()}`)) ?? record;
      lines.push(await runOne(fresh, deps));
    } catch (error) {
      lines.push({ policy: agent.policy.toBase58(), move: "wait", outcome: "failed", note: error instanceof Error ? error.message.slice(0, 120) : "failed" });
    } finally {
      for (const key of keys) await book.delete(key).catch(() => undefined);
    }
  }
  return { ok: true, lines };
}

export const agentPublicKey = (record: FuturesRecord): PublicKey | null => agentOf(record)?.terms.agent ?? null;
