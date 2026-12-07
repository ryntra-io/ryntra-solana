/**
 * The shelf's routes for what a wallet does on pm-AMM besides trading, as functions of their request: an action's
 * ticket (`/api/predictions/shelf/action`), its one send (`/api/predictions/shelf/action/send`), and the reads a
 * screen shows them over — a market's pool with a wallet's position (`/pool`), a wallet's own markets and liquidity
 * (`/mine`), the program's numbers (`/numbers`) and its multi-outcome groups (`/groups`).
 *
 * The actions: `create` (any wallet creates a market and deposits its opening liquidity), `resolve` and `collect` (the
 * creator names the result; any wallet collects what a resolved market owes it), `add`, `withdraw` and `residuals`
 * (liquidity), `redeem` (a pair of «Yes» and «No» for collateral). Everything the routes reach is passed in, so the
 * tests run them without a network.
 *
 * Nothing here signs. The stops (`RYNTRA_PREDICTIONS=closed`, `RYNTRA_PMAMM=closed`) hold new risk only — a new market
 * and added liquidity. Withdrawing, residuals, redeeming, naming a result and collecting are a person's way out: no
 * stop holds them, and their only brake is one a person at a form cannot reach (`EXIT_TICKETS_A_MINUTE`).
 */

import { FixedWindowLimiter, clientIp, publicCacheHeaders } from "../../http-control.ts";
import { failure } from "../failure.ts";
import { ACTION_KINDS, isNewRisk, type ActionKind, type ActionRequest, type ActionTerms, type PmAmmActionTicket } from "../pm-amm/action.ts";
import { acceptAction, actionTicket, type AcceptedAction } from "../pm-amm/action.server.ts";
import { groups, mine, numbers, poolView } from "../pm-amm/pool.server.ts";
import { openAction, sealAction } from "../pm-amm/seal.server.ts";
import { sendOnce } from "./chain.server.ts";
import { bodyOf, shelfError, shelfJson, BUY_SIMULATIONS_A_MINUTE, type BuyLimiter } from "./http.server.ts";
import { shelfTradingOpen } from "./providers.server.ts";
import { sendRefusal } from "./routes.server.ts";
import type { Result } from "./types.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** How long an action's bytes may be signed after the server built them, ms: within the life of their blockhash. */
export const ACTION_SIGNABLE_MS = 45_000;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DIGITS = /^\d{1,20}$/;

const address = (value: unknown): string | null => (typeof value === "string" && ADDRESS.test(value) ? value : null);
const raw = (value: unknown): bigint | null => (typeof value === "string" && DIGITS.test(value) ? BigInt(value) : null);
const text = (value: unknown, limit: number): string | null | undefined => (value === undefined || value === null ? null : typeof value === "string" && value.length <= limit ? value : undefined);

/**
 * An action's request, read strictly from a body; null when any part is missing or malformed. Amounts are raw units as
 * strings of digits. A market's end is `endsAt` (ISO-8601) or `endTs` (unix seconds).
 */
export function actionRequestOf(value: unknown): ActionRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const action = ACTION_KINDS.find((kind) => kind === v.action);
  const owner = address(v.owner);
  if (!action || !owner) return null;
  if (action === "create") {
    const liquidity = raw(v.liquidityRaw);
    const endTs = typeof v.endTs === "number" ? v.endTs : typeof v.endsAt === "string" ? Math.floor(Date.parse(v.endsAt) / 1000) : Number.NaN;
    const rule = text(v.rule, 1_200);
    const source = text(v.source, 600);
    const collateral = v.collateral === undefined || v.collateral === null ? null : address(v.collateral);
    if (typeof v.question !== "string" || v.question.length === 0 || v.question.length > 200) return null;
    if (liquidity === null || !Number.isSafeInteger(endTs) || typeof v.openingBps !== "number" || !Number.isInteger(v.openingBps)) return null;
    if (rule === undefined || source === undefined || (v.collateral !== undefined && v.collateral !== null && !collateral)) return null;
    return { action, owner, question: v.question, endTs, openingBps: v.openingBps, liquidity, rule, source, collateral };
  }
  const market = address(v.market);
  if (!market) return null;
  const redeem = v.redeem === undefined ? true : typeof v.redeem === "boolean" ? v.redeem : null;
  /* Tokens the wallet held before a withdrawal are redeemed only when the person says so. */
  const redeemHeld = v.redeemHeld === undefined ? false : typeof v.redeemHeld === "boolean" ? v.redeemHeld : null;
  /* The person's own tolerance; left out, the ticket uses its default. A value that is not one is refused. */
  const slippage = v.slippageBps === undefined ? undefined : typeof v.slippageBps === "number" && Number.isInteger(v.slippageBps) && v.slippageBps >= 0 && v.slippageBps <= 10_000 ? v.slippageBps : null;
  const tolerance = slippage === undefined ? {} : { slippageBps: slippage as number };
  switch (action) {
    case "resolve":
      return v.side === "yes" || v.side === "no" ? { action, owner, market, side: v.side } : null;
    case "collect":
      return { action, owner, market };
    case "add": {
      const amount = raw(v.amountRaw);
      return amount === null || slippage === null ? null : { action, owner, market, amount, ...tolerance };
    }
    case "withdraw": {
      if (typeof v.shareBps !== "number" || !Number.isInteger(v.shareBps) || v.shareBps < 1 || v.shareBps > 10_000 || redeem === null || redeemHeld === null || slippage === null) return null;
      return { action, owner, market, shareBps: v.shareBps, redeem, redeemHeld, ...tolerance };
    }
    case "residuals":
      return redeem === null || redeemHeld === null || slippage === null ? null : { action, owner, market, redeem, redeemHeld, ...tolerance };
    case "redeem": {
      if (v.amountRaw === undefined || v.amountRaw === null) return { action, owner, market, amount: null };
      const amount = raw(v.amountRaw);
      return amount === null ? null : { action, owner, market, amount };
    }
  }
}

/**
 * How many tickets of a way out one address on the internet may ask for one wallet in a minute. A form that rebuilds
 * a ticket after each pause in typing of 450 ms asks for at most 133, so a person never reaches 240; a script that
 * hammers the simulation of someone's exit does. The count is kept by the asker's address and the wallet together:
 * no one else's asking can use up a person's own.
 */
export const EXIT_TICKETS_A_MINUTE = 240;

const newRisk: BuyLimiter = new FixedWindowLimiter({ limit: BUY_SIMULATIONS_A_MINUTE, windowMs: 60_000, maxKeys: 5_000 });
const exits: BuyLimiter = new FixedWindowLimiter({ limit: EXIT_TICKETS_A_MINUTE, windowMs: 60_000, maxKeys: 20_000 });

/**
 * Whether an action's simulation may run now. New risk — a creation and a deposit — is counted by the asker's address
 * on the internet, at the pace a buy is. A way out is counted apart, by that address and the wallet together, at a
 * pace no person reaches.
 */
export function actionAllowed(request: Request, kind: ActionKind, owner: string, limiter: BuyLimiter = isNewRisk(kind) ? newRisk : exits): boolean {
  const from = clientIp(request.headers);
  return limiter.consume(isNewRisk(kind) ? from : `${from}|${owner}`).allowed;
}

/** Whether an action may be built and sent now: new risk only while the shelf is open, a way out always. */
export function actionOpen(kind: ActionKind, env: Env = process.env): boolean {
  return !isNewRisk(kind) || shelfTradingOpen(env);
}

export type ActionRouteDeps = Readonly<{
  env: Env;
  allowed(request: Request, kind: ActionKind, owner: string): boolean;
  ticket(request: ActionRequest): Promise<Result<PmAmmActionTicket>>;
  accept(terms: ActionTerms, signed: string): Promise<Result<AcceptedAction>>;
  send(wire: Uint8Array): Promise<string>;
  now(): number;
}>;

const live = (): ActionRouteDeps => ({ env: process.env, allowed: actionAllowed, ticket: (request) => actionTicket(request), accept: (terms, signed) => acceptAction(terms, signed), send: sendOnce, now: Date.now });

type Refused = Readonly<{ ok: false; code: string; message: string }>;

/** pm-AMM's refusal in the shelf's vocabulary, with its own one line kept for the person. */
function passOn(refused: Refused): Response {
  const known = ["VALIDATION_ERROR", "FORBIDDEN", "NOT_FOUND", "RATE_LIMITED", "PROVIDER_UNAVAILABLE", "QUOTE_UNAVAILABLE", "QUOTE_EXPIRED", "ORDER_REFUSED", "UNAVAILABLE"] as const;
  const code = (known as readonly string[]).includes(refused.code) ? (refused.code as (typeof known)[number]) : "PROVIDER_UNAVAILABLE";
  return shelfError(failure(code, refused.message));
}

/**
 * An action's ticket: body `{ intent }`, answer `{ ticket, seal, at, signableMs }`. The bytes are built on the server,
 * checked and simulated on mainnet without a signature; the seal keeps the ticket's terms for the send.
 */
export async function actionTicketAnswer(request: Request, given: Partial<ActionRouteDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  const body = (await bodyOf(request)) as { intent?: unknown } | null;
  const intent = actionRequestOf(body?.intent);
  if (!intent) return shelfError(failure("VALIDATION_ERROR", "intent"));
  if (!actionOpen(intent.action, deps.env)) return shelfError(failure("UNAVAILABLE", "closed"));
  if (!deps.allowed(request, intent.action, intent.owner)) return shelfError(failure("RATE_LIMITED", "busy"));
  const ticket = await deps.ticket(intent);
  if (!ticket.ok) return passOn(ticket);
  const at = deps.now();
  const seal = sealAction(ticket.value.terms, at + ACTION_SIGNABLE_MS, deps.env);
  if (!seal) return shelfError(failure("UNAVAILABLE", "seal"));
  return shelfJson({ ticket: ticket.value, seal, at, signableMs: ACTION_SIGNABLE_MS });
}

/**
 * The wallet's signed action, sent once: body `{ seal, signed }`, answer `{ signature }` or — when the network gave no
 * clear answer — `{ signature, unclear: true }`, and then the chain is asked by the signature (`/status`), never sent
 * to again. The seal is opened first, so the terms are the server's own; the signed bytes are held to them by the same
 * byte check the unsigned bytes passed and by the wallet's signature over exactly those bytes; those bytes are sent.
 */
export async function actionSendAnswer(request: Request, given: Partial<ActionRouteDeps> = {}): Promise<Response> {
  const deps = { ...live(), ...given };
  const body = (await bodyOf(request)) as { seal?: unknown; signed?: unknown } | null;
  if (typeof body?.seal !== "string" || typeof body.signed !== "string" || body.signed.length > 4_000) return shelfError(failure("VALIDATION_ERROR", "body"));
  const opened = openAction(body.seal, deps.now(), deps.env);
  if (!opened.ok) return shelfError(opened.reason === "AGED" ? failure("QUOTE_EXPIRED", "aged") : failure("ORDER_REFUSED", "signed:SEAL"));
  // New risk sealed before a stop is new risk still: it is not sent. A way out always is.
  if (!actionOpen(opened.terms.kind, deps.env)) return shelfError(failure("UNAVAILABLE", "closed"));
  const accepted = await deps.accept(opened.terms, body.signed);
  if (!accepted.ok) return passOn(accepted);
  try {
    return shelfJson({ signature: await deps.send(accepted.value.wire) });
  } catch (error) {
    const refused = sendRefusal(error);
    if (refused) return shelfError(refused);
    return shelfJson({ signature: accepted.value.signature, unclear: true });
  }
}

/* ------------------------------------------------------------------ the reads */

type Reads = Readonly<{ pool: typeof poolView; mine: typeof mine; numbers: typeof numbers; groups: typeof groups }>;
const reads: Reads = { pool: poolView, mine, numbers, groups };

const down = (code: "NOT_FOUND" | "PROVIDER_UNAVAILABLE") => shelfError(failure(code, code === "NOT_FOUND" ? "market" : "down"));

/** A market's pool: `?market=<address>` and, for a wallet's position and what it can do, `&owner=<address>`. */
export async function poolAnswer(request: Request, given: Partial<Reads> = {}): Promise<Response> {
  const url = new URL(request.url);
  const market = address(url.searchParams.get("market"));
  const ownerParam = url.searchParams.get("owner");
  const owner = ownerParam === null ? null : address(ownerParam);
  if (!market || (ownerParam !== null && !owner)) return shelfError(failure("VALIDATION_ERROR", market ? "owner" : "market"));
  const answer = await { ...reads, ...given }.pool(market, owner);
  if (!answer.ok) return down(answer.code);
  // A wallet's own position is its own page's to read fresh; the pool alone is the same for everyone.
  return owner ? shelfJson(answer.value) : shelfJson(answer.value, publicCacheHeaders(10, 20));
}

/** The markets a wallet created and provides liquidity to: `?owner=<address>`. */
export async function mineAnswer(request: Request, given: Partial<Reads> = {}): Promise<Response> {
  const owner = address(new URL(request.url).searchParams.get("owner"));
  if (!owner) return shelfError(failure("VALIDATION_ERROR", "owner"));
  const answer = await { ...reads, ...given }.mine(owner);
  if (!answer.ok) return down(answer.code);
  return shelfJson({ markets: answer.value });
}

/** The program's numbers on mainnet, from its accounts. */
export async function numbersAnswer(given: Partial<Reads> = {}): Promise<Response> {
  const answer = await { ...reads, ...given }.numbers();
  if (!answer.ok) return down(answer.code);
  return shelfJson(answer.value, publicCacheHeaders(60, 120));
}

/** The program's multi-outcome groups, each as one event with its outcomes. */
export async function groupsAnswer(given: Partial<Reads> = {}): Promise<Response> {
  const answer = await { ...reads, ...given }.groups();
  if (!answer.ok) return down(answer.code);
  return shelfJson({ groups: answer.value }, publicCacheHeaders(15, 30));
}
