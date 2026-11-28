import { z } from "zod";
import { NextResponse } from "next/server";

import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { driveSettingsOf, incomeHiddenOf, keepIncomeHidden } from "@/lib/agent-drive/settings";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { apiFailure, apiJson } from "@/lib/api/v1/http";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { rateLimitHeaders } from "@/lib/http-control";
import { incomeOf } from "@/lib/privacy/income/arrivals.server";
import { openNetwork } from "@/lib/privacy/relay-key.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/**
 * `/api/v1/privacy/income`: what her bots, agents and launches brought her wallet on the private balance's
 * network, for «Portfolio» to offer one «Hide».
 *
 * - `GET` — the proven wallet's own arrivals (`lib/privacy/income/arrivals.server.ts`), her word on income going private
 *   (null — the terminal's switch decides) and, per coin, the newest arrival she already put away. Nobody else's: what
 *   a wallet's bots brought ties it to them, so it goes only to that wallet;
 * - `POST { mint, until }` — a «Hide» of that coin's income landed: its mark moves up to `until`.
 *
 * The proof is one signed message, never a transaction.  * Nothing here builds, signs or moves money; the deposit itself is the person's own signature in her browser. Closed
 * (404) where the private balance is shut.
 */

const NO_STORE = { "Cache-Control": "no-store" } as const;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;

export async function GET(request: Request) {
  const network = openNetwork();
  if (!network) return new NextResponse(null, { status: 404 });
  const rate = consumeSolanaReadRequest(request.headers);
  const limits = { ...rateLimitHeaders(rate), ...NO_STORE };
  if (!rate.allowed) return apiFailure("RATE_LIMITED", "Too many reads from this address; wait a minute.", { headers: limits });
  const proof = await requireWalletProof(request, "read");
  if (!proof.ok) return proof.response;
  const owner = proof.address;
  const store = getGuardRuntime().store;
  try {
    const [settings, items] = await Promise.all([driveSettingsOf(store, owner), incomeOf(store, owner, network)]);
    return apiJson({ network, owner, incomePrivate: settings.incomePrivate ?? null, hiddenUntil: incomeHiddenOf(settings), items }, 200, limits);
  } catch {
    return apiFailure("UNAVAILABLE", "The income could not be read right now; ask again in a minute.", { headers: limits });
  }
}

const MarkSchema = z
  .object({
    mint: z.string().regex(WALLET),
    until: z.number().int().positive(),
  })
  .strict();

export async function POST(request: Request) {
  const network = openNetwork();
  if (!network) return new NextResponse(null, { status: 404 });
  const rate = consumeSolanaReadRequest(request.headers);
  const limits = { ...rateLimitHeaders(rate), ...NO_STORE };
  if (!rate.allowed) return apiFailure("RATE_LIMITED", "Too many requests from this address; wait a minute.", { headers: limits });
  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;
  const body = MarkSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return apiFailure("VALIDATION_ERROR", "A mark names a coin and a time.", { headers: limits });
  const guard = getGuardRuntime();
  if (!guard.writes.allowed) return apiFailure("UNAVAILABLE", "The mark cannot be kept here now.", { headers: limits });
  try {
    const kept = await keepIncomeHidden(guard.store, proof.address, body.data.mint, body.data.until, Date.now());
    return apiJson({ hiddenUntil: incomeHiddenOf(kept) }, 200, limits);
  } catch {
    return apiFailure("UNAVAILABLE", "The mark cannot be kept here now. Try again in a moment.", { headers: limits });
  }
}
