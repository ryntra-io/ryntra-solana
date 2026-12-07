/**
 * The sentinel's round — a step of the minute cron: read the world, plan (`./plan.ts`), and take each step while the
 * round's time lasts. With a role's key here, the step is built, simulated on mainnet, signed under the role's bounds
 * (`../signer/signer.server.ts`) and sent; without it, the step waits in the panel, where the same bytes are built and
 * shown for a person with the right to sign (`prepareStep`).
 *
 * Nothing here stands in a person's way: a person's claim, refund and void are their own transactions; no lock,
 * ceiling or queue of the sentinel touches them. A round that cannot read the chain does nothing and says so.
 *
 * The round keeps to its deadline: the rent markers are read back first, then the world — a few paris at a time, the
 * ones whose creator put a launch rent aside and whose return has not landed first — and every read stops in time for
 * the steps. What a pari's creation wrote is kept once read, so a pari's history grown long later hides nothing; a pari
 * the judge does not serve (no rent put aside, not a call) is set aside for good as soon as its creation is read.
 */

import { createHash, randomBytes } from "node:crypto";

import { PublicKey, VersionedTransaction, type Connection } from "@solana/web3.js";

import { withBoundedCasRetry, type GuardStore } from "../../guard/store.ts";
import { judgeRule } from "../judge/read.server.ts";
import type { ResultVerdict, Verdict } from "../judge/read.ts";
import { budgetFor, seal, unitsFromSimulation } from "../pm-amm/build.ts";
import { latestBlockhash, readMarket } from "../pm-amm/chain.server.ts";
import { MAX_UNITS, MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID } from "../pm-amm/constants.ts";
import { readBetPosition, readBetVault, readBetVaults, readOrigin, simulateRaw } from "../pm-amm/bet/chain.server.ts";
import { readResolveBetVault } from "../pm-amm/bet/ix.ts";
import { readMemo } from "../rule/rule.ts";
import type { BetVaultState } from "../pm-amm/bet/vault.ts";
import { NO_ORIGIN, type PariOrigin } from "../pm-amm/bet/view.ts";
import type { Rule } from "../rule/rule.ts";
import { signatureWord, type ChainWord } from "../shelf/chain.server.ts";
import { callDay, pickCall } from "../calls/engine.ts";
import { readCallMarkets } from "../calls/markets.server.ts";
import { callRecord, CALLS_CLUSTER, readCalls, takeNumber, updateCall, utcDayOf, writeCall, type CallRecord } from "../calls/record.server.ts";
import { callWords } from "../calls/words.server.ts";
import { RENT_RETURN_MIN, rentDue, type PariRole } from "../signer/bounds.ts";
import { launchBy } from "../signer/chain.server.ts";
import { LAUNCH_RENT_LAMPORTS } from "../pm-amm/bet/constants.ts";
import { voidAtOf } from "../pm-amm/bet/math.ts";
import { PARI_SENTINEL, readRentMarkers, storeLedger } from "../signer/journal.server.ts";
import { PariRefused, type PariSigner } from "../signer/signer.server.ts";
import { pariMessageView } from "../signer/view.ts";
import { planRound, type Step, type World, type WorldVault } from "./plan.ts";
import { stepIxs } from "./steps.ts";

export type SentinelDeps = Readonly<{
  store: GuardStore;
  connection: Connection;
  /** The roles' public addresses; null — not set up here. */
  markets: string | null;
  judge: string | null;
  /** The roles' signers; a role without one leaves its steps to the panel. */
  signers: Partial<Record<PariRole, PariSigner>>;
  now?: () => number;
  /** The words of a new call; the model's by default, the template without a key. */
  words?: typeof callWords;
  /** The markets the engine reads; the futures brief's by default. */
  callMarkets?: typeof readCallMarkets;
  send?: (wire: Uint8Array) => Promise<string>;
  word?: (signature: string) => Promise<ChainWord>;
  /** The network's finalized block height; the connection's by default. */
  height?: () => Promise<number>;
}>;

export type StepOutcome = Readonly<{
  kind: Step["kind"];
  role: PariRole;
  vault: string | null;
  outcome: "landed" | "sent" | "failed" | "manual" | "wait" | "none" | "skipped" | "error";
  signature?: string;
  reason?: string;
}>;

const nowSeconds = (deps: SentinelDeps) => Math.floor((deps.now ?? Date.now)() / 1000);
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200);

/* ------------------------------------------------------------------ the sentinel's own rows */

/** A pari no step can ever come for again: never read again. */
type DoneRow = Readonly<{ vault: string; at: string }>;
/** The judge's final word of «no result» on a pari: its result is never asked again; the pari waits for its void. */
type VerdictRow = Readonly<{ vault: string; verdict: Verdict; at: string }>;

/**
 * What a pari's creation wrote, kept once read: its rule and the rent its creator put aside. Untold — not readable yet
 * (`tries` so far); read again from `againAt`, seconds.
 */
type OriginRow =
  | Readonly<{
      vault: string;
      told: true;
      rule: Rule | null;
      launchRent: Readonly<{ paidBy: string; lamports: string }> | null;
      at: string;
      /** The signatures of the pari's creation and launch, read while its history was short. */
      created?: string | null;
      launched?: string | null;
    }>
  | Readonly<{ vault: string; told: false; tries: number; againAt: number }>;
/** A step the role's bounds refused: not asked again before `until`, seconds. */
type HoldRow = Readonly<{ until: number; count: number; reason: string }>;

const doneKey = (vault: string) => `done:${CALLS_CLUSTER}:${vault}`;
const verdictKey = (vault: string) => `verdict:${CALLS_CLUSTER}:${vault}`;
const originKey = (vault: string) => `origin:${CALLS_CLUSTER}:${vault}`;
const holdKey = (step: Pick<Step, "kind" | "vault">, now: number) => `hold:${CALLS_CLUSTER}:${step.kind}:${step.vault ?? `day:${utcDayOf(now)}`}`;

/** How long an untold creation waits before it is read again, seconds: a minute, doubling, at most ten. */
const untoldWait = (tries: number) => Math.min(60 * 2 ** Math.max(0, tries - 1), 600);
/** How long a refused step waits before it is asked again, seconds: five minutes, doubling, at most two hours. */
export const holdWait = (count: number) => Math.min(300 * 2 ** Math.max(0, count - 1), 7_200);
/** A rent's return refused waits five minutes at most: it is a person's money. */
export const RENT_HOLD_SECONDS = 300;

/**
 * Until when a refused step is held back, seconds; null — not at all. A refusal that stands only until the chain can be
 * read holds nothing; a rent's return waits five minutes at most; a result is never held past the minute before its
 * pari's void, so a few refusals in a row never turn a result into a void.
 */
export function holdUntil(step: Pick<Step, "kind">, count: number, now: number, temporary: boolean, voidAt: number | null): number | null {
  if (temporary) return null;
  if (step.kind === "rent-back") return now + RENT_HOLD_SECONDS;
  const until = now + holdWait(count);
  if (step.kind === "resolve") {
    if (voidAt === null) return null;
    const last = voidAt - 120;
    return last > now ? Math.min(until, last) : null;
  }
  return until;
}

/** The kept signatures of a pari's creation and launch, for the signer (`KeptSignatures`). */
export const keptSignatures =
  (store: GuardStore) =>
  async (vault: string): Promise<Readonly<{ created?: string | null; launched?: string | null }> | null> => {
    const row = await store.collection<OriginRow>(PARI_SENTINEL).get(originKey(vault));
    return row?.told ? { created: row.created ?? null, launched: row.launched ?? null } : null;
  };

const originOf = (row: Extract<OriginRow, { told: true }>): PariOrigin => ({
  rule: row.rule,
  ruleHash: null,
  launchRent: row.launchRent ? { paidBy: row.launchRent.paidBy, lamports: BigInt(row.launchRent.lamports) } : null,
});

async function keepNoResult(store: GuardStore, vault: string, verdict: Verdict): Promise<void> {
  if (verdict.kind !== "none") return;
  await store.collection<VerdictRow>(PARI_SENTINEL).insertIfAbsent(verdictKey(vault), { vault, verdict, at: new Date().toISOString() });
}

/** How many paris are read at once. */
export const READ_WIDTH = 4;

/** Runs `run` over `items`, `width` at a time, taking a new one only while `open()`; how many were taken. */
async function inPool<T>(items: readonly T[], width: number, open: () => boolean, run: (item: T) => Promise<void>): Promise<number> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && open()) {
      const item = items[next]!;
      next += 1;
      await run(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return next;
}

/** The signature that made an address: its oldest; null — not told. */
async function madeBy(address: string, connection: Connection): Promise<string | null> {
  const rows = await connection.getSignaturesForAddress(new PublicKey(address), { limit: 1_000 }, "confirmed").catch(() => []);
  return rows.length > 0 && rows.length < 1_000 ? rows[rows.length - 1]!.signature : null;
}

/** A call numbered and waiting whose opening is on chain already (its row missed the landing): the row learns it now. */
async function openedOnChain(deps: SentinelDeps, call: CallRecord): Promise<void> {
  const signature = await madeBy(call.vault, deps.connection);
  if (signature) await updateCall(deps.store, { ...call, opened: { signature, at: new Date().toISOString() } });
}

/* ------------------------------------------------------------------ the world */

/**
 * What the chain holds of the paris of Ryntra's two keys, and the day's call. Paris no step can ever come for again
 * are set aside for good; the rest are read a few at a time and only until `untilMs` — what is not read this round is
 * read the next (`partial`) — in this order: a rent put aside whose return has not landed; the calls and the served
 * paris; a pari whose creation is not read yet; the rest.
 */
export async function readWorld(deps: SentinelDeps, untilMs = Number.POSITIVE_INFINITY): Promise<World & Readonly<{ calls: readonly CallRecord[]; partial: boolean }>> {
  const clock = deps.now ?? Date.now;
  const now = nowSeconds(deps);
  const calls = await readCalls(deps.store, CALLS_CLUSTER);
  const byVault = new Map(calls.map((call) => [call.vault, call]));
  const all = await readBetVaults(deps.connection);
  const rows = deps.store.collection<DoneRow & VerdictRow & OriginRow>(PARI_SENTINEL);
  const [markerRows, doneRows, verdictRows, originRows] = await Promise.all([
    readRentMarkers(deps.store, CALLS_CLUSTER),
    rows.valuesWithPrefix(`done:${CALLS_CLUSTER}:`),
    rows.valuesWithPrefix(`verdict:${CALLS_CLUSTER}:`),
    rows.valuesWithPrefix(`origin:${CALLS_CLUSTER}:`),
  ]);
  const markers = new Map(markerRows.map((marker) => [marker.vault, marker]));
  const done = new Set(doneRows.map((row) => row.vault));
  const kept = new Map((originRows as readonly OriginRow[]).map((row) => [row.vault, row]));
  const noResult = new Set(verdictRows.filter((row) => row.verdict?.kind === "none").map((row) => row.vault));
  for (const call of calls) if (call.verdict?.kind === "none") noResult.add(call.vault);

  const judgedBy = (v: BetVaultState) => deps.judge !== null && v.resolver === deps.judge;
  const isCallOf = (v: BetVaultState) => byVault.has(v.address) && deps.markets !== null && v.authority === deps.markets;
  /* A creation not readable yet waits its turn: it is not read every round. */
  const waiting = (v: BetVaultState) => {
    const row = kept.get(v.address);
    return row !== undefined && !row.told && now < row.againAt;
  };
  const ours = all.filter((v) => !done.has(v.address) && !waiting(v) && ((deps.markets !== null && v.authority === deps.markets) || judgedBy(v)));
  const rentOf = (row: OriginRow | undefined) => (row?.told && row.launchRent ? BigInt(row.launchRent.lamports) : 0n);
  const tier = (v: BetVaultState) => {
    const row = kept.get(v.address);
    if (judgedBy(v) && rentOf(row) >= RENT_RETURN_MIN && markers.get(v.address)?.landed !== true) return 0;
    if (isCallOf(v) || rentOf(row) >= BigInt(LAUNCH_RENT_LAMPORTS)) return 1;
    if (judgedBy(v) && !isCallOf(v) && v.resolver !== v.authority && !row?.told) return 2;
    return 3;
  };
  /* Within a tier, the collection that ended first goes first: a rent already due before one that is not yet. */
  const queue = [...ours].sort((a, b) => tier(a) - tier(b) || a.commitEndTs - b.commitEndTs);

  const setAside = (address: string) =>
    deps.store
      .collection<DoneRow>(PARI_SENTINEL)
      .insertIfAbsent(doneKey(address), { vault: address, at: new Date().toISOString() })
      .then(() => deps.store.collection<OriginRow>(PARI_SENTINEL).delete(originKey(address)))
      .catch(() => undefined);

  const vaults: WorldVault[] = [];
  const taken = await inPool(queue, READ_WIDTH, () => clock() < untilMs, async (vault) => {
    const call = byVault.get(vault.address) ?? null;
    const isCall = isCallOf(vault);
    const judged = judgedBy(vault);
    const closed = vault.settled || vault.refunding;

    /* The creation: kept once told; a creation the judge does not serve sets the pari aside at once. */
    let origin: PariOrigin | null = null;
    const row = kept.get(vault.address);
    if (!isCall && vault.resolver !== vault.authority) {
      if (row?.told) origin = originOf(row);
      else {
        const read = await readOrigin(vault, deps.connection).catch(() => NO_ORIGIN);
        if (read === NO_ORIGIN) {
          const tries = (row && !row.told ? row.tries : 0) + 1;
          await deps.store.collection<OriginRow>(PARI_SENTINEL).set(originKey(vault.address), { vault: vault.address, told: false, tries, againAt: now + untoldWait(tries) }).catch(() => undefined);
          return;
        }
        origin = read;
        /* The creation's signature, read while the pari's history is short: the signer reads it whole later, however long the history grows. */
        const created = read.launchRent ? await madeBy(vault.address, deps.connection) : null;
        const told: OriginRow = { vault: vault.address, told: true, rule: read.rule, launchRent: read.launchRent ? { paidBy: read.launchRent.paidBy, lamports: read.launchRent.lamports.toString() } : null, at: new Date().toISOString(), created };
        await deps.store.collection<OriginRow>(PARI_SENTINEL).set(originKey(vault.address), told).catch(() => undefined);
        kept.set(vault.address, told);
      }
    }
    const marker = markers.get(vault.address);
    const rent = origin?.launchRent?.lamports ?? 0n;
    const served = isCall || (deps.markets !== null && vault.authority === deps.markets) || rent >= BigInt(LAUNCH_RENT_LAMPORTS) || (rent >= RENT_RETURN_MIN && marker?.landed !== true);
    if (judged && !served) {
      await setAside(vault.address);
      return;
    }

    const market = vault.market && !closed ? await readMarket(vault.market, deps.connection).catch(() => null) : null;
    const keptRow = kept.get(vault.address);
    const keptLaunch = keptRow?.told ? keptRow.launched : null;
    const launch = vault.launched && origin?.launchRent ? await launchBy(vault, deps.connection, keptLaunch).catch(() => null) : null;
    if (launch && keptRow?.told && !keptRow.launched && vault.market) {
      /* The launch's signature, read while the market's history is short. */
      const launched = await madeBy(vault.market, deps.connection);
      if (launched) await deps.store.collection<OriginRow>(PARI_SENTINEL).set(originKey(vault.address), { ...keptRow, launched }).catch(() => undefined);
    }
    const position = isCall && deps.markets ? await readBetPosition(vault.address, deps.markets, deps.connection).then((p) => p !== null, () => undefined) : false;
    vaults.push({
      vault,
      market: market ? { resolved: market.resolved, endTs: market.endTs } : null,
      rule: isCall && call ? call.rule : (origin?.rule ?? null),
      n: isCall && call ? call.n : null,
      launchRent: origin?.launchRent ?? null,
      launch,
      fundPosition: position === true,
      rentBack: marker !== undefined,
      noResult: noResult.has(vault.address),
    });
    /* Set aside for good only what is certain: closed, the fund's position read and gone, and no rent that may still be owed. */
    const due = origin?.launchRent ? rentDue({ vault, launchRent: origin.launchRent, launch, rentBack: null }, deps.judge ?? "", now) : null;
    const rentSettled = !judged || (origin?.launchRent ? marker?.landed === true || due === 0n : isCall);
    if (closed && position === false && rentSettled) await setAside(vault.address);
  });

  const today = calls.find((call) => call.day === utcDayOf(now));
  let todayCall: World["todayCall"] = today ? (today.opened ? "opened" : "pending") : "none";
  if (today && !today.opened && all.some((v) => v.address === today.vault)) {
    todayCall = "opened";
    await openedOnChain(deps, today).catch(() => undefined);
  }
  return { now, markets: deps.markets, judge: deps.judge, vaults, todayCall, calls, partial: taken < queue.length };
}

/* ------------------------------------------------------------------ one step's bytes */

export type Prepared =
  | Readonly<{ ok: true; bytes: Uint8Array; payer: string; units: number; lastValidBlockHeight: number; call: CallRecord | null; verdict: Verdict | null }>
  | Readonly<{ ok: false; outcome: "wait" | "none" | "skipped" | "error"; reason: string }>;

/** Today's call: the one numbered and not yet open, or a new one from the engine; null — no call today. */
async function todaysCall(deps: SentinelDeps, judge: string, markets: string, now: number): Promise<CallRecord | null | string> {
  const calls = await readCalls(deps.store, CALLS_CLUSTER);
  const day = utcDayOf(now);
  const waiting = calls.find((call) => call.day === day);
  if (waiting?.opened) return "opened already";
  if (waiting) {
    /* An opening that landed while its row missed it is not made again: the chain is read first. */
    if (await readBetVault(waiting.vault, deps.connection)) {
      await openedOnChain(deps, waiting).catch(() => undefined);
      return "opened already";
    }
    return waiting;
  }
  if (!callDay(now)) return "too late in the day";
  const read = await (deps.callMarkets ?? readCallMarkets)();
  if (!read) return "the markets cannot be read now";
  const plan = pickCall(read, now);
  if (!plan) return "no level with an open chance today";
  const n = await takeNumber(deps.store, CALLS_CLUSTER, day);
  if (n === null) return "the day's number is taken";
  const words = await (deps.words ?? callWords)(plan, n, { store: deps.store });
  const record = callRecord({ n, cluster: CALLS_CLUSTER, now, plan, words, markets, judge });
  return (await writeCall(deps.store, record)) ? record : "the call's row exists";
}

/**
 * The step's unsigned bytes, signed by `payer` — built, measured and run on mainnet without a signature. A rent's
 * return is held to its effect: the recipient gets exactly the amount, or the bytes are not handed out. A judge's word
 * of «no result» is kept for good: the pari is never asked for a result again and waits for its void.
 */
export async function prepareStep(step: Step, payer: string, deps: SentinelDeps, judgeFor: string | null = deps.judge, untilMs?: number): Promise<Prepared> {
  const now = nowSeconds(deps);
  let vault: BetVaultState | null = null;
  let call: CallRecord | null = null;
  let verdict: Verdict | null = null;
  try {
    if (step.vault) {
      vault = await readBetVault(step.vault, deps.connection);
      if (!vault && step.kind !== "open-call") return { ok: false, outcome: "skipped", reason: "the pari is not on chain" };
    }
    if (step.kind === "open-call") {
      if (!judgeFor) return { ok: false, outcome: "skipped", reason: "no judge's address to open a call with" };
      const today = await todaysCall(deps, judgeFor, payer, now);
      if (typeof today === "string" || today === null) return { ok: false, outcome: "skipped", reason: today ?? "no call" };
      call = today;
    }
    if (step.kind === "resolve") {
      if (!step.rule || !step.vault) return { ok: false, outcome: "skipped", reason: "no rule" };
      verdict = await judgeRule(step.rule, now, { connection: deps.connection, ...(untilMs ? { untilMs } : {}) });
      if (step.n) await keepVerdict(deps.store, step.n, verdict);
      await keepNoResult(deps.store, step.vault, verdict);
      if (verdict.kind !== "result") return { ok: false, outcome: verdict.kind, reason: verdict.reason };
    }
    const marketId = step.kind === "launch-call" || step.kind === "launch-pari" ? randomBytes(8).readBigUInt64LE(0) : undefined;
    const ixs = stepIxs(step, { self: payer, vault, call: call ?? undefined, verdict: verdict?.kind === "result" ? verdict : undefined, marketId });
    const { blockhash, lastValidBlockHeight } = await latestBlockhash(deps.connection);
    const watch = step.kind === "rent-back" && step.to ? [step.to] : [];
    const first = seal(payer, blockhash, budgetFor(MAX_UNITS), ixs);
    const before = watch.length ? await deps.connection.getBalance(new PublicKey(watch[0]!), "confirmed") : 0;
    const run = await simulateRaw(first, watch, deps.connection);
    if (!run.ok) return { ok: false, outcome: "error", reason: `mainnet simulation refused: ${run.error ?? "?"} ${run.logs.slice(-2).join(" | ")}`.slice(0, 300) };
    if (step.kind === "rent-back" && BigInt((run.lamports[0] ?? 0) - before) !== BigInt(step.lamports ?? "0")) {
      return { ok: false, outcome: "error", reason: "the simulation does not give the wallet exactly its rent back" };
    }
    const units = unitsFromSimulation(run.unitsConsumed, 400_000);
    return { ok: true, bytes: seal(payer, blockhash, budgetFor(units), ixs), payer, units, lastValidBlockHeight, call, verdict };
  } catch (error) {
    return { ok: false, outcome: "error", reason: reasonOf(error) };
  }
}

async function keepVerdict(store: GuardStore, n: number, verdict: Verdict): Promise<void> {
  if (verdict.kind === "wait") return;
  const calls = await readCalls(store, CALLS_CLUSTER);
  const call = calls.find((row) => row.n === n);
  if (call && JSON.stringify(call.verdict) !== JSON.stringify(verdict)) await updateCall(store, { ...call, verdict });
}

/** The result a message names, read from its own bytes: the side of its `resolve_bet_vault` and its result memo. */
export function resultIn(message: Uint8Array): ResultVerdict | null {
  const view = pariMessageView(message);
  let side: "yes" | "no" | null = null;
  let memo: ReturnType<typeof readMemo> = null;
  for (const ix of view.instructions) {
    if (ix.programId === PM_AMM_PROGRAM_ID) side = readResolveBetVault(ix.data) ?? side;
    if (ix.programId === MEMO_PROGRAM_ID) memo = readMemo(new TextDecoder().decode(ix.data)) ?? memo;
  }
  if (!side || !memo) return null;
  if (memo.kind === "result") return { kind: "result", side, price: memo.price, check: memo.check, bar: memo.bar };
  if (memo.kind === "grad_result") {
    if (memo.grad && side === "yes") return { kind: "result", side: "yes", grad: true, at: memo.at, tx: memo.tx };
    if (!memo.grad && side === "no") return { kind: "result", side: "no", grad: false, by: memo.by, at: memo.at, tx: memo.tx };
  }
  return null;
}

/**
 * After a step landed: what the call's row keeps of it — the opening's signature, or the result as the landed bytes
 * name it (the side and the memo's prices on chain, not the verdict kept before the signature).
 */
export async function noteLanded(store: GuardStore, step: Step, call: CallRecord | null, message: Uint8Array, signature: string): Promise<void> {
  const at = new Date().toISOString();
  if (step.kind === "open-call" && call) await updateCall(store, { ...call, opened: { signature, at } });
  if (step.kind === "resolve" && step.n) {
    const row = (await readCalls(store, CALLS_CLUSTER)).find((r) => r.n === step.n);
    const landed = resultIn(message);
    if (row) await updateCall(store, { ...row, verdict: landed ?? row.verdict, result: { signature, at } });
  }
}

/* ------------------------------------------------------------------ one turn at a time */

type LockRow = Readonly<{ version: number; until: number; holder?: string }>;
const LOCK_KEY = `lock:${CALLS_CLUSTER}`;

/**
 * Whose turn it is to sign with a pari role — the round's or a person's at the panel: one at a time, so two
 * signatures at once never step over a day's ceiling together. A turn not given back ends by itself at `holdMs`.
 * The holder's token, or null when another holds the turn.
 */
export async function takeTurn(store: GuardStore, nowMs: number, holdMs: number): Promise<string | null> {
  const rows = store.versioned<LockRow>(PARI_SENTINEL);
  const holder = randomBytes(8).toString("hex");
  const taken = await withBoundedCasRetry(async () => {
    const held = await rows.get(LOCK_KEY);
    if (held && held.until > nowMs) return null;
    return (await rows.compareAndSet(LOCK_KEY, held?.version ?? null, { version: (held?.version ?? 0) + 1, until: nowMs + holdMs, holder })) ? true : false;
  });
  return taken === true ? holder : null;
}

/** The turn given back — only by its holder. */
export async function giveTurn(store: GuardStore, holder: string): Promise<void> {
  const rows = store.versioned<LockRow>(PARI_SENTINEL);
  const held = await rows.get(LOCK_KEY);
  if (held && held.holder === holder) await rows.compareAndSet(LOCK_KEY, held.version, { version: held.version + 1, until: 0 }).catch(() => false);
}

/* ------------------------------------------------------------------ the rent markers */

/** How long after it was claimed a rent's marker is first read back, seconds: its blockhash lives about a minute. */
export const RENT_LAPSE_SECONDS = 300;

/**
 * Each rent marker read back once its return is old enough. A return that landed makes its marker final: never read
 * again, never let go. A marker is let go only when its transaction can certainly never land — it failed on chain, or
 * the network is past the last height its blockhash allows and the transaction is still unseen. A read that does not
 * answer, or a marker without its height, lets go of nothing.
 */
export async function reconcileRents(deps: SentinelDeps, untilMs = Number.POSITIVE_INFINITY): Promise<void> {
  const clock = deps.now ?? Date.now;
  const now = nowSeconds(deps);
  const ledger = storeLedger(() => deps.store, () => undefined);
  const word = deps.word ?? ((signature: string) => signatureWord(signature, deps.connection));
  const height = deps.height ?? (() => deps.connection.getBlockHeight("finalized"));
  for (const marker of await readRentMarkers(deps.store, CALLS_CLUSTER)) {
    if (marker.landed) continue;
    if (clock() >= untilMs) return;
    if (now - Math.floor(Date.parse(marker.at) / 1000) < RENT_LAPSE_SECONDS) continue;
    try {
      if (marker.signature) {
        const said = await word(marker.signature);
        if (said === "landed") {
          await ledger.landRent(CALLS_CLUSTER, marker.vault, marker.messageSha256);
          continue;
        }
        if (said === "failed") {
          await ledger.releaseRent(CALLS_CLUSTER, marker.vault, marker.messageSha256);
          continue;
        }
      }
      if (typeof marker.lastValidBlockHeight !== "number") continue;
      if ((await height()) <= marker.lastValidBlockHeight) continue;
      if (marker.signature) {
        /* Read again past the height: a transaction that landed before its blockhash went is seen by now. */
        const again = await word(marker.signature);
        if (again === "landed") {
          await ledger.landRent(CALLS_CLUSTER, marker.vault, marker.messageSha256);
          continue;
        }
      }
      await ledger.releaseRent(CALLS_CLUSTER, marker.vault, marker.messageSha256);
    } catch {
      /* Unanswered: the marker stays. */
    }
  }
}

/* ------------------------------------------------------------------ the round */

/** What the round leaves itself, ms before its deadline: the markers' reads stop first, then the world's, then the steps. */
export const ROUND_MARGINS = { rents: 35_000, world: 22_000, steps: 8_000 } as const;

export async function sentinelRound(deps: SentinelDeps, deadlineMs: number): Promise<Readonly<{ ran: boolean; planned: readonly Step[]; steps: readonly StepOutcome[]; partial?: boolean; reason?: string }>> {
  const clock = deps.now ?? Date.now;
  if (!deps.markets && !deps.judge) return { ran: false, planned: [], steps: [], reason: "no pari role is set up here" };
  const turn = await takeTurn(deps.store, clock(), Math.max(10_000, deadlineMs - clock())).catch(() => null);
  if (!turn) return { ran: false, planned: [], steps: [], reason: "another round is running" };
  const steps: StepOutcome[] = [];
  try {
    await reconcileRents(deps, deadlineMs - ROUND_MARGINS.rents).catch(() => undefined);
    const world = await readWorld(deps, deadlineMs - ROUND_MARGINS.world);
    const planned = planRound(world);
    const holds = deps.store.collection<HoldRow>(PARI_SENTINEL);
    const stateOf = new Map(world.vaults.map((w) => [w.vault.address, w.vault]));
    for (const step of planned) {
      if (clock() > deadlineMs - ROUND_MARGINS.steps) break;
      const signer = deps.signers[step.role];
      const payer = step.role === "markets" ? deps.markets : deps.judge;
      if (!payer) continue;
      if (!signer) {
        steps.push({ kind: step.kind, role: step.role, vault: step.vault, outcome: "manual" });
        continue;
      }
      const held = await holds.get(holdKey(step, nowSeconds(deps))).catch(() => undefined);
      if (held && nowSeconds(deps) < held.until) {
        steps.push({ kind: step.kind, role: step.role, vault: step.vault, outcome: "skipped", reason: `refused before (${held.reason}); asked again later` });
        continue;
      }
      const prepared = await prepareStep(step, payer, deps, deps.judge, deadlineMs - 10_000);
      if (!prepared.ok) {
        steps.push({ kind: step.kind, role: step.role, vault: step.vault, outcome: prepared.outcome, reason: prepared.reason });
        continue;
      }
      const state = step.vault ? stateOf.get(step.vault) : undefined;
      steps.push(await signAndSend(step, prepared, signer, deps, deadlineMs, state ? voidAtOf(state) : null));
    }
    await scoreUnstarted(deps, world.calls, clock, deadlineMs);
    return { ran: true, planned, steps, ...(world.partial ? { partial: true } : {}) };
  } catch (error) {
    return { ran: false, planned: [], steps, reason: reasonOf(error) };
  } finally {
    await giveTurn(deps.store, turn).catch(() => undefined);
  }
}

async function signAndSend(step: Step, prepared: Extract<Prepared, { ok: true }>, signer: PariSigner, deps: SentinelDeps, deadlineMs: number, voidAt: number | null): Promise<StepOutcome> {
  const clock = deps.now ?? Date.now;
  const base = { kind: step.kind, role: step.role, vault: step.vault };
  const tx = VersionedTransaction.deserialize(prepared.bytes);
  const message = tx.message.serialize();
  const messageSha256 = createHash("sha256").update(message).digest("hex");
  const holds = deps.store.collection<HoldRow>(PARI_SENTINEL);
  let signature: string;
  try {
    /* The signer's own reads of the chain end in time for the send. */
    tx.addSignature(signer.publicKey, await signer.signMessage(message, { lastValidBlockHeight: prepared.lastValidBlockHeight, untilMs: deadlineMs - 6_000 }));
  } catch (error) {
    if (error instanceof PariRefused) {
      /* Refused by the bounds: not asked again every minute, each time with a new refused row — unless the refusal was a read that failed. */
      const now = nowSeconds(deps);
      const held = await holds.get(holdKey(step, now)).catch(() => undefined);
      const count = (held?.count ?? 0) + 1;
      const until = holdUntil(step, count, now, error.temporary, voidAt);
      if (until !== null) await holds.set(holdKey(step, now), { until, count, reason: error.reason.slice(0, 120) }).catch(() => undefined);
    }
    return { ...base, outcome: "error", reason: reasonOf(error) };
  }
  try {
    signature = await (deps.send ?? ((wire: Uint8Array) => deps.connection.sendRawTransaction(wire, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 2 })))(tx.serialize());
  } catch (error) {
    return { ...base, outcome: "error", reason: reasonOf(error) };
  }
  const word = deps.word ?? ((sig: string) => signatureWord(sig, deps.connection));
  for (let i = 0; i < 6 && clock() < deadlineMs - 2_000; i += 1) {
    const said = await word(signature).catch(() => "unknown" as const);
    if (said === "landed") {
      if (step.kind === "rent-back" && step.vault) await storeLedger(() => deps.store, () => undefined).landRent(CALLS_CLUSTER, step.vault, messageSha256).catch(() => undefined);
      await holds.delete(holdKey(step, nowSeconds(deps))).catch(() => undefined);
      await noteLanded(deps.store, step, prepared.call, message, signature).catch(() => undefined);
      return { ...base, outcome: "landed", signature };
    }
    if (said === "failed") return { ...base, outcome: "failed", signature };
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  return { ...base, outcome: "sent", signature };
}

/** The score counts every call: a call whose pari never started is judged by its rule all the same, read-only. */
async function scoreUnstarted(deps: SentinelDeps, calls: readonly CallRecord[], clock: () => number, deadlineMs: number): Promise<void> {
  const now = nowSeconds(deps);
  let asked = 0;
  for (const call of calls) {
    if (asked >= 2 || clock() > deadlineMs - 5_000) return;
    if (call.verdict && call.verdict.kind !== "wait") continue;
    if (now < call.rule.at + 60) continue;
    asked += 1;
    const verdict = await judgeRule(call.rule, now).catch(() => null);
    if (verdict && verdict.kind !== "wait") await updateCall(deps.store, { ...call, verdict }).catch(() => undefined);
  }
}
