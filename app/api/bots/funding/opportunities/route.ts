import { NextRequest } from "next/server";

import { consumeAgentControlRequest } from "@/lib/agent-control/http";
import { FUNDING_BOT_ENV, FUNDING_DEFAULTS, fundingBotOpen } from "@/lib/bots/funding/model";
import { scanFundingOpportunities } from "@/lib/bots/funding/opportunities.server";
import { privateNoStoreHeaders, rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function parseNum(value: string | null, fallback: number, min: number, max?: number): number {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value.trim())) return fallback;
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  if (max !== undefined && parsed > max) return max;
  return parsed;
}

export async function GET(request: NextRequest) {
  const rate = consumeAgentControlRequest(request.headers);
  const headers = { ...privateNoStoreHeaders(), ...rateLimitHeaders(rate) };
  if (!rate.allowed) {
    return Response.json({ ok: false, error: { code: "RATE_LIMITED", message: "Too many requests." } }, { status: 429, headers });
  }

  const sp = request.nextUrl.searchParams;
  const notionalUsd = parseNum(sp.get("notionalUsd"), FUNDING_DEFAULTS.notionalUsd, 1);
  const leverage = parseNum(sp.get("leverage"), FUNDING_DEFAULTS.leverage, 1, 100);
  const termDays = Math.max(1, Math.floor(parseNum(sp.get("termDays"), FUNDING_DEFAULTS.termDays, 1)));

  try {
    const snapshot = await scanFundingOpportunities({ notionalUsd, leverage, termDays });
    return Response.json(
      {
        ok: true,
        botOpen: fundingBotOpen(process.env[FUNDING_BOT_ENV]),
        ...snapshot,
      },
      { headers },
    );
  } catch {
    return Response.json(
      { ok: false, error: { code: "UPSTREAM_UNAVAILABLE", message: "Could not read funding markets right now." } },
      { status: 503, headers },
    );
  }
}
