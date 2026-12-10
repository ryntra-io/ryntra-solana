import { z } from "zod";

import { AGENT_SYMBOL_ENV, agentResult, joinBook } from "@/lib/mandate/agent-service.server";
import { mandateFailure, mandateHeaders, openMandate, ownerProof, readMandateBody } from "@/lib/mandate/http.server";
import { exitFrom } from "@/lib/mandate/exit";
import { AGENT_EXIT_ENV, agentExitOn } from "@/lib/mandate/exit.server";
import { planFrom } from "@/lib/mandate/plans";
import { STRATEGIES } from "@/lib/mandate/strategy";
import { botMoneyOn } from "@/lib/bots/money/gates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * The agent's book, on devnet. `POST` — the mandate the person just signed joins the agent's book with her
 * strategy (checked on chain first: the policy, its one signer the agent, the person's account); `GET ?policy=&owner=`
 * — what the agent did for her: its state, its trades, what it spent and bought, and what that is worth now; with
 * `&since=<ms>` also what it did since then, and always its last day.
 * Public data only; this route holds no key and signs nothing.
 *
 * A budget with the agent's own sale, or a bot's, joins only from her own wallet — the proof of a change
 * (`ownerProof`: the phone's bearer, or the browser's proof the wallet signed, from this site); the first to join a
 * budget sets the rules the agent sells by, so no one else may. Every budget, regular buys among them — a plain
 * budget's coin is not pinned on chain, so the first to join would choose what her budget buys.
 */

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const Digits = z.string().regex(/^\d{1,20}$/);
/* A budget signed with the sale's policy carries it, and the coin the agent keeps; `exit` — her rules' text. */
const RecordSchema = z
  .object({
    owner: Base58,
    settings: Base58,
    vault: Base58,
    policy: Base58,
    budget: Base58,
    perTrade: Digits,
    perDay: Digits,
    expiresAt: Digits,
    salePolicy: Base58.optional(),
    held: Base58.optional(),
    heldProgram: Base58.optional(),
    heldDaily: Digits.optional(),
    /* Her income into her private balance by itself — the income policy and the owner hash it pins (checked on chain). */
    incomePolicy: Base58.optional(),
    incomeHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    /* The fee wallet her policy pins for Ryntra's fee (checked on chain); absent — a budget of before 2026-12-01. */
    feeWallet: Base58.optional(),
    /* The slippage her policy holds, basis points; absent — 1 %. */
    slippageBps: z.string().regex(/^\d{1,4}$/).optional(),
  })
  .strict();
const BodySchema = z.object({ record: RecordSchema, strategy: z.enum(STRATEGIES), plan: z.string().max(80).nullish(), said: z.string().max(140).nullish(), coin: Base58.nullish(), exit: z.string().max(40).nullish() }).strict();

export async function POST(request: Request) {
  const gate = openMandate(request, "agent");
  if (gate instanceof Response) return gate;
  const body = await readMandateBody(request, BodySchema, gate.rate);
  if (body instanceof Response) return body;
  /* The strategy's numbers, as the plan's text; none — the strategy's own defaults are not guessed, steady is. */
  const plan = body.plan ? planFrom(body.plan) : null;
  if ((body.plan && !plan) || (plan && plan.id !== body.strategy) || (!plan && body.strategy !== "steady")) return mandateFailure(422, "REFUSED", "Not a strategy the agent runs.", gate.rate);
  const exit = body.exit ? exitFrom(body.exit) : null;
  if (body.exit && !exit) return mandateFailure(422, "REFUSED", "Not rules the agent leaves a trade by.", gate.rate);
  /* The coin, the rules and the plan are hers to set — only her proven wallet joins any budget. */
  const refused = await ownerProof(request, body.record.owner, gate.rate);
  if (refused) return refused;
  /* A budget with the agent's own sale joins only while the deployment lets it sell. */
  /* The grid that sells and signals join only while the deployment opens their money (`RYNTRA_BOTS_*_MONEY`). */
  const joined = await joinBook({ record: body.record, strategy: body.strategy, plan, said: body.said ?? null, coin: body.coin ?? null, exit }, gate, {
    exitOn: agentExitOn(process.env[AGENT_EXIT_ENV]),
    botMoneyOn: (bot) => botMoneyOn(bot, process.env),
    provenOwner: body.record.owner,
  });
  if (!joined.ok) return mandateFailure(joined.code === "UNAVAILABLE" ? 503 : 422, joined.code, joined.reason, gate.rate);
  return Response.json({ network: gate.network, status: joined.entry.status, strategy: joined.entry.strategy, plan: joined.entry.plan ?? "steady" }, { headers: mandateHeaders(gate.rate) });
}

export async function GET(request: Request) {
  const gate = openMandate(request, "agent-read");
  if (gate instanceof Response) return gate;
  const url = new URL(request.url);
  const policy = Base58.safeParse(url.searchParams.get("policy"));
  const owner = Base58.safeParse(url.searchParams.get("owner"));
  if (!policy.success || !owner.success) return mandateFailure(400, "VALIDATION_ERROR", "Not addresses.", gate.rate);
  /* `since` — when this browser last saw the agent, ms; the answer then says what it did since. */
  const sinceText = url.searchParams.get("since");
  const since = sinceText && /^\d{12,14}$/u.test(sinceText) ? Number(sinceText) : null;
  const view = await agentResult({ policy: policy.data, owner: owner.data, since }, gate, { symbol: process.env[AGENT_SYMBOL_ENV] ?? null }).catch(() => undefined);
  if (view === undefined) return mandateFailure(503, "UNAVAILABLE", "The agent's book did not answer.", gate.rate);
  if (!view) return mandateFailure(404, "NOT_IN_BOOK", "The agent does not work for this mandate.", gate.rate);
  return Response.json({ network: gate.network, ...view }, { headers: mandateHeaders(gate.rate) });
}
