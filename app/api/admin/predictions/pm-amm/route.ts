import { NextRequest, NextResponse } from "next/server";

import { requireFreshMfa } from "@/lib/admin/auth";
import { privateNoStoreHeaders } from "@/lib/http-control";
import { RYNTRA_MARKETS } from "@/lib/predictions/pm-amm/catalog";
import { creatorStatus, creatorTicket, creatorTickets, MAX_CREATIONS_AT_ONCE, relaySigned, relaySignedMany, type CreatorRequest } from "@/lib/predictions/pm-amm/creator.server";
import { isLadderAsset, ladderEndOn, type LadderSpec } from "@/lib/predictions/pm-amm/ladder";
import { ladderOnChain, ladderPlan } from "@/lib/predictions/pm-amm/ladder.server";
import { failureBody, PREDICTION_FAILURE_STATUS } from "@/lib/predictions/failure";
import { mutationOriginAllowed } from "@/lib/security";
import { getAdminSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const INTEGER = /^[0-9]{1,20}$/;

/**
 * The markets Ryntra creates on pm-AMM, for the operator: where each record stands on chain, what its rule's price
 * source says the result of each ended one is (within one deadline, so the page always loads), and the ladder around
 * Phoenix's price — today's, or the one ending at 20:00 UTC of `?end=YYYY-MM-DD` (GET); and (POST) the unsigned bytes
 * that create, resolve or collect one — or several of one kind together, for one approval — built, checked and
 * simulated on mainnet; then the bytes the creator wallet signed, checked again and relayed. Results named together are
 * each proven against their rule's source again, at the build and at the send. The server holds no key and signs nothing.
 */
export async function GET(req: NextRequest) {
  const admin = await getAdminSession();
  if (!admin) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: privateNoStoreHeaders() });
  const day = req.nextUrl.searchParams.get("end");
  const endsAt = day ? ladderEndOn(day) : null;
  if (day && !endsAt) return NextResponse.json({ error: "bad params" }, { status: 400, headers: privateNoStoreHeaders() });
  try {
    /* The ladder's own markets from the chain join the records; a read that fails leaves the records alone. */
    const [ladder, plan] = await Promise.all([ladderOnChain().catch(() => []), ladderPlan(Date.now(), endsAt ?? undefined).catch(() => null)]);
    const status = await creatorStatus([...RYNTRA_MARKETS, ...ladder]);
    return NextResponse.json({ ...status, ladder: plan }, { headers: privateNoStoreHeaders() });
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: privateNoStoreHeaders() });
  }
}

const THRESHOLD = /^\$[0-9][0-9,]{0,15}(\.[0-9]{2,8})?$/;
const END = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:00:00Z$/;

function readLadder(value: unknown): LadderSpec | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) return null;
  const { asset, threshold, endsAt } = value as Record<string, unknown>;
  if (!isLadderAsset(asset) || typeof threshold !== "string" || !THRESHOLD.test(threshold) || typeof endsAt !== "string" || !END.test(endsAt)) return null;
  return { asset, threshold, endsAt };
}

function readRequest(body: Record<string, unknown>): CreatorRequest | null {
  const action = body.action;
  if (action === "create") {
    const { marketId, liquidity, openingBps } = body;
    if (typeof marketId !== "string" || !INTEGER.test(marketId) || typeof liquidity !== "string" || !INTEGER.test(liquidity)) return null;
    if (openingBps !== undefined && (typeof openingBps !== "number" || !Number.isInteger(openingBps))) return null;
    const ladder = readLadder(body.ladder);
    if (ladder === null) return null;
    return { action, marketId: BigInt(marketId), liquidity: BigInt(liquidity), ...(typeof openingBps === "number" ? { openingBps } : {}), ...(ladder ? { ladder } : {}) };
  }
  if (action === "resolve") {
    if (typeof body.market !== "string" || !ADDRESS.test(body.market) || (body.side !== "yes" && body.side !== "no")) return null;
    return { action, market: body.market, side: body.side };
  }
  if (action === "collect") {
    if (typeof body.market !== "string" || !ADDRESS.test(body.market)) return null;
    return { action, market: body.market };
  }
  return null;
}

export async function POST(req: NextRequest) {
  if (!mutationOriginAllowed(req.url, req.headers.get("origin"), req.headers.get("sec-fetch-site"))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403, headers: privateNoStoreHeaders() });
  }
  /* Bytes that move Ryntra's money: a fresh second factor, always. */
  const gate = await requireFreshMfa();
  if (!gate.ok) return NextResponse.json({ error: gate.reason }, { status: gate.reason === "reverify" ? 403 : 401, headers: privateNoStoreHeaders() });
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400, headers: privateNoStoreHeaders() });
  }
  const asRecord = (value: unknown) => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

  /* Several actions of one kind for one approval of the creator wallet: the day's ladder, the results, the liquidity. */
  if (Array.isArray(body.requests)) {
    if (body.requests.length === 0 || body.requests.length > MAX_CREATIONS_AT_ONCE) return NextResponse.json({ error: "bad params" }, { status: 400, headers: privateNoStoreHeaders() });
    const requests = body.requests.map((r) => readRequest(asRecord(r)));
    if (requests.some((r) => r === null)) return NextResponse.json({ error: "bad params" }, { status: 400, headers: privateNoStoreHeaders() });
    const many = requests as CreatorRequest[];
    if (body.step === "build") {
      const answer = await creatorTickets(many);
      if (!answer.ok) return NextResponse.json(failureBody(answer), { status: PREDICTION_FAILURE_STATUS[answer.code], headers: privateNoStoreHeaders() });
      return NextResponse.json(answer.value, { headers: privateNoStoreHeaders() });
    }
    if (body.step === "send") {
      const signed = body.signed;
      if (!Array.isArray(signed) || signed.length !== many.length || signed.some((s) => typeof s !== "string" || s.length > 4_000)) return NextResponse.json({ error: "bad params" }, { status: 400, headers: privateNoStoreHeaders() });
      const answer = await relaySignedMany(many, signed as string[], async (signature, index) => {
        console.info("[pm-amm] creator relay", JSON.stringify({ action: many[index]!.action, index, operator: gate.admin.telegramId, signature }));
      });
      if (!answer.ok) return NextResponse.json(failureBody(answer), { status: PREDICTION_FAILURE_STATUS[answer.code], headers: privateNoStoreHeaders() });
      return NextResponse.json({ answers: answer.value.map((a) => ("signature" in a ? a : failureBody(a))) }, { headers: privateNoStoreHeaders() });
    }
    return NextResponse.json({ error: "bad params" }, { status: 400, headers: privateNoStoreHeaders() });
  }

  const request = readRequest(asRecord(body.request));
  if (!request) return NextResponse.json({ error: "bad params" }, { status: 400, headers: privateNoStoreHeaders() });

  if (body.step === "build") {
    const answer = await creatorTicket(request);
    if (!answer.ok) return NextResponse.json(failureBody(answer), { status: PREDICTION_FAILURE_STATUS[answer.code], headers: privateNoStoreHeaders() });
    return NextResponse.json(answer.value, { headers: privateNoStoreHeaders() });
  }
  if (body.step === "send") {
    if (typeof body.signed !== "string" || body.signed.length > 4_000) return NextResponse.json({ error: "bad params" }, { status: 400, headers: privateNoStoreHeaders() });
    const answer = await relaySigned(request, body.signed, async (signature) => {
      /* The signature is known before the one send: an unclear answer is read by it, never sent again as new bytes. */
      console.info("[pm-amm] creator relay", JSON.stringify({ action: request.action, operator: gate.admin.telegramId, signature }));
    });
    if (!answer.ok) return NextResponse.json(failureBody(answer), { status: PREDICTION_FAILURE_STATUS[answer.code], headers: privateNoStoreHeaders() });
    return NextResponse.json(answer.value, { headers: privateNoStoreHeaders() });
  }
  return NextResponse.json({ error: "bad params" }, { status: 400, headers: privateNoStoreHeaders() });
}
