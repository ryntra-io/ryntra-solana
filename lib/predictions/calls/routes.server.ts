/**
 * The calls' reads for the screens — the contract the screens read by:
 * - `GET /api/predictions/calls` — `{ calls: CallView[], observedAt }`, the newest first, at most `LIST_LIMIT`;
 * - `GET /api/predictions/calls/[n]` — `{ call: CallDetail, observedAt }`; 404 for a number with no call;
 * - `GET /api/predictions/calls/score` — `{ score: CallsScore, observedAt }`.
 * Public data, the same for everyone: each answer is made once in `ANSWER_MS` per server and shared by every request
 * that asks meanwhile, whatever its query string, and cached at the edge for fifteen seconds. The calls' rows are read
 * once in that time for all three; a number with no call is answered from them, so no number asked pushes the list or
 * the score out of the keep, and the keep of one call holds only calls that exist. Nothing here signs or sends.
 */

import type { Connection } from "@solana/web3.js";

import { publicCacheHeaders } from "../../http-control.ts";
import { getGuardRuntime } from "../../guard/runtime.ts";
import type { GuardStore } from "../../guard/store.ts";
import { failure } from "../failure.ts";
import { pmAmmConnection, readMarket } from "../pm-amm/chain.server.ts";
import { keep, readBetVault } from "../pm-amm/bet/chain.server.ts";
import { shelfError, shelfJson } from "../shelf/http.server.ts";
import { CALLS_CLUSTER, readCalls, type CallRecord } from "./record.server.ts";
import { callDetail, callsScore, callView, type CallChain } from "./view.ts";

export const LIST_LIMIT = 60;
/** How long one answer is shared by every request on a server, ms. */
export const ANSWER_MS = 15_000;

type Answer = Readonly<{ found: boolean; body: unknown }>;
/**
 * A keep of answers — `rows`, `list`, `score`, and in its own keep `n:<number>` of a call that exists — each made once
 * in `ANSWER_MS`, the same question in flight asked once.
 */
export type AnswerKeep = (key: string, read: () => Promise<Answer>) => Promise<Answer>;
export const answerKeep = (): AnswerKeep => keep<Answer>(ANSWER_MS, 8);
const oneKeep = (): AnswerKeep => keep<Answer>(ANSWER_MS, 500);
const shared = answerKeep();
const sharedOnes = oneKeep();

export type CallsDeps = Readonly<{ store: () => GuardStore; connection: () => Connection; now: () => number; answers: AnswerKeep; ones: AnswerKeep }>;
const live = (): CallsDeps => ({ store: () => getGuardRuntime().store, connection: pmAmmConnection, now: () => Math.floor(Date.now() / 1000), answers: shared, ones: sharedOnes });
/** Deps given by a caller (a test) keep their own answers unless they bring a keep. */
const depsOf = (given: Partial<CallsDeps>): CallsDeps => ({ ...live(), ...(Object.keys(given).length > 0 ? { answers: answerKeep(), ones: oneKeep() } : {}), ...given });

/** The calls' rows, read once in `ANSWER_MS` for every answer. */
async function rowsOf(deps: CallsDeps): Promise<readonly CallRecord[]> {
  const answer = await deps.answers("rows", async () => ({ found: true, body: await readCalls(deps.store(), CALLS_CLUSTER) }));
  return answer.body as readonly CallRecord[];
}

async function chainOf(call: CallRecord, connection: Connection): Promise<CallChain> {
  if (!call.opened) return null;
  const vault = await readBetVault(call.vault, connection);
  if (!vault) return null;
  const market = vault.market ? await readMarket(vault.market, connection) : null;
  return { vault, market: market ? { resolved: market.resolved, winningSide: market.winningSide, endTs: market.endTs } : null };
}

const headers = () => publicCacheHeaders(15, 30);
const down = () => shelfError(failure("PROVIDER_UNAVAILABLE", "calls"));

export async function callsListAnswer(given: Partial<CallsDeps> = {}): Promise<Response> {
  const deps = depsOf(given);
  try {
    const answer = await deps.answers("list", async () => {
      const calls = (await rowsOf(deps)).slice(0, LIST_LIMIT);
      const connection = deps.connection();
      const now = deps.now();
      const views = await Promise.all(calls.map(async (call) => callView(call, await chainOf(call, connection), now)));
      return { found: true, body: { calls: views, observedAt: now } };
    });
    return shelfJson(answer.body, headers());
  } catch {
    return down();
  }
}

export async function callOneAnswer(n: string, given: Partial<CallsDeps> = {}): Promise<Response> {
  if (!/^[1-9]\d{0,8}$/.test(n)) return shelfError(failure("VALIDATION_ERROR", "n"));
  const deps = depsOf(given);
  try {
    const call = (await rowsOf(deps)).find((row) => row.n === Number(n));
    if (!call) return shelfError(failure("NOT_FOUND", "call"));
    const answer = await deps.ones(`n:${call.n}`, async () => {
      const now = deps.now();
      return { found: true, body: { call: callDetail(call, await chainOf(call, deps.connection()), now), observedAt: now } };
    });
    if (!answer.found) return shelfError(failure("NOT_FOUND", "call"));
    return shelfJson(answer.body, headers());
  } catch {
    return down();
  }
}

export async function callsScoreAnswer(given: Partial<CallsDeps> = {}): Promise<Response> {
  const deps = depsOf(given);
  try {
    const answer = await deps.answers("score", async () => {
      const calls = await rowsOf(deps);
      const connection = deps.connection();
      const now = deps.now();
      const rows = await Promise.all(calls.map(async (call) => ({ call, chain: await chainOf(call, connection) })));
      return { found: true, body: { score: callsScore(rows, now), observedAt: now } };
    });
    return shelfJson(answer.body, headers());
  } catch {
    return down();
  }
}
