import { z } from "zod";

import { getGuardRuntime } from "@/lib/guard/runtime";
import { carryIncome } from "@/lib/mandate/book.server";
import { mandateFailure, mandateHeaders, openMandate, ownerProof, readMandateBody } from "@/lib/mandate/http.server";
import { incomeOpen, mandateConnection, reviewIncome } from "@/lib/mandate/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * A bot already at work, its income into her private balance by itself from now on: one approval.
 * `review` — her unsigned transactions: its rules removed and written again with the income vault as their payee, and
 * the income policy beside them (the budget stays in her vault), and the bot's new record. `carry` — once they landed,
 * the agent's book moves the bot to its new record (checked on chain first). Only where the deployment opens it
 * (`RYNTRA_AGENT_INCOME_PRIVATE=devnet`); elsewhere 404. This route never signs: it has no key.
 */

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const Digits = z.string().regex(/^\d{1,20}$/);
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
    incomePolicy: Base58,
    incomeHash: z.string().regex(/^[0-9a-f]{64}$/),
    /* The fee wallet the rules were signed with (checked on chain); absent — a budget of before 2026-12-01. */
    feeWallet: Base58.optional(),
    /* The slippage her policy holds, basis points; absent — 1 %. */
    slippageBps: z.string().regex(/^\d{1,4}$/).optional(),
  })
  .strict();
const BodySchema = z.discriminatedUnion("action", [z.object({ action: z.literal("review"), owner: Base58, policy: Base58 }).strict(), z.object({ action: z.literal("carry"), from: Base58, record: RecordSchema }).strict()]);

export async function POST(request: Request) {
  const gate = openMandate(request, "income");
  if (gate instanceof Response) return gate;
  if (!incomeOpen(gate.network)) return mandateFailure(404, "NOT_HERE", "Not found.", gate.rate);
  const body = await readMandateBody(request, BodySchema, gate.rate);
  if (body instanceof Response) return body;
  const store = getGuardRuntime().store;
  const connection = mandateConnection(gate.network);
  if (body.action === "review") {
    const review = await reviewIncome({ owner: body.owner, policy: body.policy }, gate, connection, { store });
    if (!review.ok) return mandateFailure(review.code === "VALIDATION_ERROR" ? 400 : review.code === "UNAVAILABLE" ? 503 : review.code === "NOT_FOUND" ? 404 : 422, review.code, review.reason, gate.rate);
    return Response.json({ network: gate.network, record: review.record, transactions: review.transactions }, { headers: mandateHeaders(gate.rate) });
  }
  const refused = await ownerProof(request, body.record.owner, gate.rate);
  if (refused) return refused;
  const carried = await carryIncome({ from: body.from, record: body.record }, gate, { store, connection, provenOwner: body.record.owner });
  if (!carried.ok) return mandateFailure(carried.code === "NOT_FOUND" ? 404 : carried.code === "UNAUTHORIZED" ? 401 : 422, carried.code, carried.reason, gate.rate);
  return Response.json({ network: gate.network, status: carried.entry.status }, { headers: mandateHeaders(gate.rate) });
}
