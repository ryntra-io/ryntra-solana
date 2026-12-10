/**
 * The Scout with money in the product: the door of its routes (`app/api/scout/money/**`) and what each verb does behind
 * it. The engine is `./money.server.ts`; here it meets a request — her review, her start, her stop, her freeze.
 *
 * The door, in this order, for every verb:
 * 1. **the switch** — for the verbs that put money to work only (her review, her start): open unless the deployment's
 *    emergency switch says `closed` (`./flag.ts` `scoutMoneyOpen`), with the agent's mandate open on mainnet
 *    (`../mandate/service.server.ts` `mandateGate`). **Her way out never asks it**: her stop, her signed stop and her freeze
 *    hang on her record and her wallet's proof alone;
 * 2. **the site** — a browser's request from another origin is refused; a request with a bearer is the phone's;
 * 3. **her wallet's proof for a change** (`../mandate/http.server.ts` `ownerProof`): 401 without one, 403 for another wallet;
 * 4. **a store that keeps the book** — one that does not survive a cold start, or writes nothing, answers 503.
 *
 * The verbs never sign: the server holds no key of hers, and the agent's key is the cron's (`./money-minute.server.ts`).
 */

import { PublicKey, type Connection } from "@solana/web3.js";
import { z } from "zod";

import { storeSurvivesColdStart, type GuardStore } from "../guard/store.ts";
import { clientIp, FixedWindowLimiter, privateNoStoreHeaders, rateLimitHeaders, type RateLimitDecision } from "../http-control.ts";
import { LAMPORTS_PER_SOL, type AgentBudget } from "../mandate/budget.ts";
import { ownerProof, type ProveOwner } from "../mandate/http.server.ts";
import { mandateGate, registryAgent, relayMandate, type MandateGate } from "../mandate/service.server.ts";
import { SSA_PROGRAM_ID, readSettings } from "../mandate/ssa.ts";
import { SLIPPAGE_MAX_BPS } from "../mandate/terms.ts";
import { mutationOriginAllowed } from "../security.ts";
import { SCOUT_MONEY_PUBLIC_ENV, scoutMoneyOpen } from "./flag.ts";
import { scoutMoneyView, type ScoutMoneyRow, type ScoutMoneyView } from "./money.ts";
import {
  SCOUT_REVIEW_KEPT_MS,
  SCOUT_STOP_MAX,
  changeScoutRow,
  dropScoutReview,
  listScoutReviews,
  listScoutRows,
  readScoutReview,
  readScoutRow,
  registerScout,
  reviewScoutEnable,
  reviewScoutStop,
  scoutStanding,
  setScoutFrozen,
} from "./money.server.ts";

type Env = Readonly<Record<string, string | undefined>>;

export type OpenScoutGate = Extract<MandateGate, { open: true; network: "mainnet" }>;

/** Whether the Scout with money takes a new budget on this deployment: open unless switched off, the agent's mandate on mainnet. */
export function scoutMoneyGate(env: Env): OpenScoutGate | Readonly<{ open: false }> {
  if (!scoutMoneyOpen(env[SCOUT_MONEY_PUBLIC_ENV])) return { open: false };
  const gate = mandateGate(env);
  return gate.open && gate.network === "mainnet" ? gate : { open: false };
}

/** Her way out — never behind the switch. */
export const SCOUT_EXIT_VERBS: ReadonlySet<string> = new Set(["stop", "stop-send", "freeze"]);

/** What her way out acts on, whatever the switch: her stop names no agent — it takes everything home as her account's own signer. */
export function scoutExitGate(): OpenScoutGate {
  return { open: true, network: "mainnet", pool: null, agent: registryAgent() ?? PublicKey.default };
}

const LIMITER = new FixedWindowLimiter({ limit: 30, windowMs: 60_000, maxKeys: 5_000 });
/** A stop's signed transactions are the largest body. */
const MAX_BODY = 48_000;
/** Her start's transactions at most: her account and budget with the buy's policy, the open sale's policy. */
export const SCOUT_START_ITEMS_MAX = 3;

const headersOf = (rate: RateLimitDecision): Record<string, string> => ({ ...privateNoStoreHeaders(), ...rateLimitHeaders(rate) });

export function scoutFailure(status: number, code: string, message: string, rate: RateLimitDecision, extra: Readonly<Record<string, unknown>> = {}): Response {
  return Response.json({ error: { code, message }, ...extra }, { status, headers: headersOf(rate) });
}

const answer = (body: Readonly<Record<string, unknown>>, rate: RateLimitDecision): Response => Response.json(body, { headers: headersOf(rate) });

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const Wire = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(1_700);
const ReviewName = z.string().regex(/^[0-9a-f]{32}$/);

export const SCOUT_REVIEW_SCHEMA = z
  .object({
    owner: Base58,
    /** Her day, her trade, SOL; her term, days: any — the mandate's technical bounds only (`../mandate/budget.ts`). */
    perDaySol: z.number().positive().finite().max(1e9),
    perTradeSol: z.number().positive().finite().max(1e9),
    days: z.number().int().min(1),
    /** The slippage of her trades, basis points — hers to pick; absent — 1 %. */
    slippageBps: z.number().int().min(1).max(SLIPPAGE_MAX_BPS).optional(),
  })
  .strict();

export const SCOUT_START_SCHEMA = z.object({ owner: Base58, review: ReviewName, items: z.array(Wire).min(1).max(SCOUT_START_ITEMS_MAX).optional() }).strict();
export const SCOUT_STOP_SCHEMA = z.object({ owner: Base58, policy: Base58, review: ReviewName.optional() }).strict();
export const SCOUT_STOP_SEND_SCHEMA = z.object({ owner: Base58, policy: Base58, items: z.array(Wire).min(1).max(SCOUT_STOP_MAX), review: ReviewName.optional() }).strict();
export const SCOUT_FREEZE_SCHEMA = z.object({ owner: Base58, policy: Base58, frozen: z.boolean() }).strict();

export type ScoutDoorDeps = Readonly<{
  env?: Env;
  prove?: ProveOwner;
  store?: () => Promise<Readonly<{ store: GuardStore; writable: boolean }>>;
}>;

export type OpenScoutDoor<T> = Readonly<{ gate: OpenScoutGate; body: T; rate: RateLimitDecision; store: GuardStore }>;

const guardStore = async (): Promise<Readonly<{ store: GuardStore; writable: boolean }>> => {
  const guard = (await import("../guard/runtime.ts")).getGuardRuntime();
  return { store: guard.store, writable: guard.writes.allowed && storeSurvivesColdStart(guard.store) };
};

/** The whole door: the switch, the rate, the site, the body, her wallet's proof, the store. A refusal answers here. */
export async function scoutMoneyDoor<S extends z.ZodType>(request: Request, verb: string, schema: S, deps: ScoutDoorDeps = {}): Promise<OpenScoutDoor<z.output<S>> | Response> {
  const rate = LIMITER.consume(`scout-money:${verb}:${clientIp(request.headers)}`);
  const gate = SCOUT_EXIT_VERBS.has(verb) ? scoutExitGate() : scoutMoneyGate(deps.env ?? process.env);
  if (!gate.open) return scoutFailure(403, "MONEY_CLOSED", "The Scout with money is closed.", rate);
  if (!rate.allowed) return scoutFailure(429, "RATE_LIMITED", "Too many requests.", rate);
  if (request.headers.get("authorization") === null && !mutationOriginAllowed(request.url, request.headers.get("origin"), request.headers.get("sec-fetch-site"))) {
    return scoutFailure(403, "FORBIDDEN_ORIGIN", "A change must be asked for from this site.", rate);
  }
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY) return scoutFailure(413, "TOO_LARGE", "The request is too large.", rate);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return scoutFailure(400, "VALIDATION_ERROR", "The body is not JSON.", rate);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return scoutFailure(400, "VALIDATION_ERROR", "The body does not match the request.", rate);
  const body = parsed.data as z.output<S> & Readonly<{ owner: string }>;
  const refused = await ownerProof(request, body.owner, rate, deps.prove);
  if (refused) return refused;
  const runtime = await (deps.store ?? guardStore)().catch(() => null);
  if (!runtime || !runtime.writable) return scoutFailure(503, "UNAVAILABLE", "The Scout's book cannot be kept here now.", rate);
  return { gate, body, rate, store: runtime.store };
}

/* ------------------------------------------------------------- what her screen reads */

/** Her budget as the screen draws it; `pending` — her start landed in part: only «Take back» is offered. */
export type ScoutMoneyCard = ScoutMoneyView & Readonly<{ pending: boolean; review: string | null }>;

const lamportsOf = (sol: number): bigint => BigInt(Math.round(sol * Number(LAMPORTS_PER_SOL)));
export const scoutBudgetOf = (body: Readonly<{ perDaySol: number; perTradeSol: number; days: number }>): AgentBudget => ({ perDay: lamportsOf(body.perDaySol), perTrade: lamportsOf(body.perTradeSol), days: body.days });

/** Whether her smart account of a record stands on chain as hers; null — not read. */
async function accountHers(row: ScoutMoneyRow, connection: Pick<Connection, "getMultipleAccountsInfo">): Promise<boolean | null> {
  const infos = await connection.getMultipleAccountsInfo([new PublicKey(row.mandate.settings)], "confirmed").catch(() => null);
  if (!infos) return null;
  const info = infos[0];
  if (!info || !info.owner.equals(SSA_PROGRAM_ID)) return false;
  try {
    return readSettings(info.data).signers.some((signer) => signer.key.toBase58() === row.owner);
  } catch {
    return false;
  }
}

/**
 * Her budgets with money, newest first; with `chain` — her starts that landed in part too (a smart account of hers stands,
 * no record in the book), and a review left unsigned past its time is forgotten. Throws when the book does not answer.
 */
export async function scoutMoneyOf(store: GuardStore, owner: string, nowMs: number, chain?: () => Pick<Connection, "getMultipleAccountsInfo">): Promise<readonly ScoutMoneyCard[]> {
  const rows = (await listScoutRows(store, "mainnet")).filter((row) => row.owner === owner).sort((a, b) => b.since - a.since);
  const book: ScoutMoneyCard[] = rows.map((row) => ({ ...scoutMoneyView(row), pending: false, review: null }));
  if (!chain) return book;
  const inBook = new Set(rows.map((row) => row.mandate.policy));
  const pending: ScoutMoneyCard[] = [];
  for (const kept of await listScoutReviews(store, "mainnet", owner)) {
    if (inBook.has(kept.row.mandate.policy)) {
      await dropScoutReview(store, "mainnet", owner, kept.review).catch(() => undefined);
      continue;
    }
    const hers = await accountHers(kept.row, chain());
    if (hers === false) {
      if (nowMs - kept.at > SCOUT_REVIEW_KEPT_MS) await dropScoutReview(store, "mainnet", owner, kept.review).catch(() => undefined);
      continue;
    }
    pending.push({ ...scoutMoneyView(kept.row), pending: true, review: kept.review });
  }
  return [...pending, ...book];
}

/* ------------------------------------------------------------- the verbs */

type ChainDeps = Readonly<{ connection: Connection; now?: () => number }>;
type Relay = typeof relayMandate;

/** Her review: her numbers as the mandate takes them, and her unsigned transactions. One budget of hers works at a time. */
export async function reviewScoutMoney(door: OpenScoutDoor<z.output<typeof SCOUT_REVIEW_SCHEMA>>, deps: ChainDeps): Promise<Response> {
  const { body, gate, rate, store } = door;
  const working = await listScoutRows(store, gate.network).then(
    (rows) => rows.some((row) => row.owner === body.owner && row.status === "working"),
    () => null,
  );
  if (working === null) return scoutFailure(503, "UNAVAILABLE", "The Scout's book did not answer.", rate);
  if (working) return scoutFailure(409, "ALREADY", "The Scout works with your money already.", rate);
  const review = await reviewScoutEnable({ owner: body.owner, budget: scoutBudgetOf(body), ...(body.slippageBps !== undefined ? { slippageBps: body.slippageBps } : {}) }, gate, deps.connection, { store, ...(deps.now ? { now: deps.now } : {}) }).catch(() => null);
  if (!review) return scoutFailure(503, "UNAVAILABLE", "The chain did not answer.", rate);
  if (!review.ok) return scoutFailure(review.code === "VALIDATION_ERROR" ? 400 : review.code === "UNAVAILABLE" ? 503 : 422, review.code, review.reason, rate);
  return answer(
    {
      network: gate.network,
      review: review.review,
      policy: review.row.mandate.policy,
      transactions: review.transactions,
      perDay: review.row.mandate.perDay,
      perTrade: review.row.mandate.perTrade,
      expiresAt: review.row.mandate.expiresAt,
      fundLamports: review.fundLamports,
      agentLamports: review.agentLamports,
    },
    rate,
  );
}

/**
 * Her start: her signed transactions relayed in order (each read first — she pays and alone signs, nothing but her smart
 * account, the token and system programs), then the record the server kept for her review into the book, once the chain
 * holds it. Asked again without transactions, it only writes the book: a start whose answer was lost is never signed twice.
 */
export async function startScoutMoney(door: OpenScoutDoor<z.output<typeof SCOUT_START_SCHEMA>>, deps: ChainDeps & Readonly<{ relay?: Relay }>): Promise<Response> {
  const { body, gate, rate, store } = door;
  const now = deps.now ?? Date.now;
  const ask = { cluster: gate.network, owner: body.owner, review: body.review } as const;
  const reviewed = await readScoutReview(store, ask).then(
    (found) => ({ found }),
    () => null,
  );
  if (!reviewed) return scoutFailure(503, "UNAVAILABLE", "The Scout's book did not answer.", rate);
  if (!reviewed.found) return scoutFailure(422, "REFUSED", "No such budget to start — review it again.", rate);
  if (body.items) {
    const relayed = await (deps.relay ?? relayMandate)({ owner: body.owner, items: body.items }, gate.network, deps.connection).catch(() => null);
    if (!relayed || !relayed.ok) {
      const signatures = relayed?.signatures ?? [];
      const partial = signatures.length > 0 && (await accountHers(reviewed.found.row, deps.connection)) !== false;
      if (!relayed) return scoutFailure(503, "UNAVAILABLE", "The chain did not answer.", rate, { signatures, partial });
      return scoutFailure(relayed.code === "FAILED" ? 422 : 400, relayed.code, relayed.reason, rate, { signatures, partial, policy: reviewed.found.row.mandate.policy });
    }
  }
  const registered = await registerScout(ask, gate.agent, { store, connection: deps.connection, now }).catch(() => null);
  if (!registered) return scoutFailure(503, "UNAVAILABLE", "The Scout's book did not answer.", rate);
  if (!registered.ok) return scoutFailure(registered.code === "BUSY" ? 503 : registered.code === "ALREADY" ? 409 : 422, registered.code, registered.reason, rate);
  return answer({ network: gate.network, scout: { ...scoutMoneyView(registered.row), pending: false, review: null } }, rate);
}

/** What her stop acts on: her record in the book, or — her start landed in part — the server's record of her review. */
type StopTarget = Readonly<{ kind: "book"; row: ScoutMoneyRow }> | Readonly<{ kind: "review"; row: ScoutMoneyRow; review: string }>;

async function stopTargetOf(store: GuardStore, body: Readonly<{ owner: string; policy: string; review?: string | undefined }>): Promise<StopTarget | null> {
  const row = await readScoutRow(store, "mainnet", body.policy);
  if (row && row.owner === body.owner) return { kind: "book", row };
  if (!body.review) return null;
  const reviewed = await readScoutReview(store, { cluster: "mainnet", owner: body.owner, review: body.review });
  return reviewed && reviewed.row.mandate.policy === body.policy ? { kind: "review", row: reviewed.row, review: body.review } : null;
}

/**
 * Her stop's transactions: her budget frozen first, then the first transaction takes both policies off and the budget home,
 * the next take the coins home, the last close the emptied accounts. A coin that cannot move now stays in her vault, named
 * with its reason. Only her own budget. Whatever the switch.
 */
export async function stopScoutMoney(door: OpenScoutDoor<z.output<typeof SCOUT_STOP_SCHEMA>>, deps: Readonly<{ connection: Parameters<typeof reviewScoutStop>[2]; now?: () => number }>): Promise<Response> {
  const { body, gate, rate, store } = door;
  const now = deps.now ?? Date.now;
  const target = await stopTargetOf(store, body).then(
    (found) => ({ found }),
    () => null,
  );
  if (!target) return scoutFailure(503, "UNAVAILABLE", "The Scout's book did not answer.", rate);
  if (!target.found) return scoutFailure(404, "NOT_FOUND", "No such budget of yours.", rate);
  const found = target.found;
  const review = await reviewScoutStop(found.row, gate.agent, deps.connection, found.kind === "book" ? { store, now } : { now }).catch(() => null);
  if (!review) return scoutFailure(503, "UNAVAILABLE", "The chain did not answer — tap stop again.", rate);
  if (!review.ok) {
    if (review.code === "NOTHING") {
      const stays = (review.skipped ?? []).length > 0;
      if (found.kind === "book") {
        const iso = new Date(now()).toISOString();
        await changeScoutRow(store, found.row, ({ rest: _rest, ...current }) => ({ ...current, status: "stopped", ...(stays ? { rest: true as const } : {}), updatedAt: iso })).catch(() => undefined);
      } else if (!stays) await dropScoutReview(store, "mainnet", body.owner, found.review).catch(() => undefined);
    }
    return scoutFailure(review.code === "UNAVAILABLE" ? 503 : review.code === "NOTHING" ? 409 : 422, review.code, review.reason, rate, { skipped: review.skipped ?? [] });
  }
  return answer({ network: gate.network, transactions: review.transactions, skipped: review.skipped, left: review.left, returnLamports: review.returnLamports }, rate);
}

/**
 * Her signed stop, relayed: the first transaction — the stop itself — first; when it does not land, nothing else is sent.
 * Then each of the rest on its own: a coin that fails to move fails alone. What stands is read after: her budget marked
 * stopped once its buy's policy is gone, «the rest» kept while anything stands. Whatever the switch.
 */
export async function sendScoutStop(door: OpenScoutDoor<z.output<typeof SCOUT_STOP_SEND_SCHEMA>>, deps: Readonly<{ connection: Connection; relay?: Relay; now?: () => number }>): Promise<Response> {
  const { body, gate, rate, store } = door;
  const now = deps.now ?? Date.now;
  const target = await stopTargetOf(store, body).then(
    (found) => ({ found }),
    () => null,
  );
  if (!target) return scoutFailure(503, "UNAVAILABLE", "The Scout's book did not answer.", rate);
  if (!target.found) return scoutFailure(404, "NOT_FOUND", "No such budget of yours.", rate);
  const found = target.found;
  const before = await scoutStanding(found.row, gate.agent, deps.connection);
  /* A read that failed is taken as a stop still to land: its first transaction must, before any other is sent. */
  const stopFirst = before === null || before.policies > 0 || before.account;
  const relay = deps.relay ?? relayMandate;
  const signatures: string[] = [];
  let failed = 0;
  for (const [index, item] of body.items.entries()) {
    const sent = await relay({ owner: body.owner, items: [item] }, gate.network, deps.connection).catch(() => null);
    if (sent?.ok) {
      signatures.push(...sent.signatures);
      continue;
    }
    if (index === 0 && stopFirst) return scoutFailure(sent ? 422 : 503, sent?.code ?? "UNAVAILABLE", sent?.reason ?? "The chain did not answer.", rate, { signatures: sent?.signatures ?? [] });
    failed += 1;
  }
  const after = await scoutStanding(found.row, gate.agent, deps.connection);
  const stopped = after !== null && !after.buy;
  const rest = after === null || after.rest;
  if (found.kind === "book") {
    const iso = new Date(now()).toISOString();
    await changeScoutRow(store, found.row, ({ rest: was, ...current }) => {
      const status = stopped ? ("stopped" as const) : current.status;
      if (status === current.status && (was === true) === rest) return null;
      return { ...current, status, ...(rest ? { rest: true as const } : {}), updatedAt: iso };
    }).catch(() => undefined);
  } else if (after && !after.rest) await dropScoutReview(store, "mainnet", body.owner, found.review).catch(() => undefined);
  return answer({ network: gate.network, signatures, failed, stopped, rest }, rate);
}

/** Her freeze over the Scout's new orders: on — it starts nothing; off — it works again. Only her own budget. */
export async function freezeScoutMoney(door: OpenScoutDoor<z.output<typeof SCOUT_FREEZE_SCHEMA>>, deps: Readonly<{ now?: () => number }> = {}): Promise<Response> {
  const { body, gate, rate, store } = door;
  const turned = await setScoutFrozen(store, { cluster: gate.network, owner: body.owner, policy: body.policy, frozen: body.frozen }, deps.now).catch(() => null);
  if (!turned) return scoutFailure(503, "UNAVAILABLE", "The switch cannot be kept here now. Try again in a moment.", rate);
  if (!turned.ok) return scoutFailure(404, "NOT_FOUND", "No such budget of yours.", rate);
  return answer({ network: gate.network, frozen: turned.frozen }, rate);
}
