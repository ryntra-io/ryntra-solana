import { NextRequest, NextResponse } from "next/server";

import { getGuardRuntime } from "@/lib/guard/runtime";
import { privateNoStoreHeaders } from "@/lib/http-control";
import { mandateConnection } from "@/lib/mandate/service.server";
import { scoutMoneyGate, scoutMoneyOf } from "@/lib/scout/money-door.server";
import { readWalletProofFrom } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const json = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: privateNoStoreHeaders() });

/**
 * Her Scout budgets with money: `GET ?address=` with her wallet's proof → each budget as her screen draws it, and her starts
 * that landed in part; `open` — whether a new budget is taken here. Read whatever the switch: reading her own, like
 * stopping it, never waits for it. A book that did not answer is said, never «none».
 */
export async function GET(req: NextRequest) {
  const address = new URL(req.url).searchParams.get("address") ?? "";
  if (!BASE58.test(address)) return json({ error: "bad request" }, 400);
  const proof = await readWalletProofFrom(req.headers, { allowLink: true });
  if (proof.status === "unavailable") return json({ error: "unavailable" }, 503);
  const found = proof.status === "ok" ? proof.proof : null;
  if (!found || found.chain !== "solana" || found.address !== address) return json({ error: "proof required", proof: false }, 401);
  const budgets = await scoutMoneyOf(getGuardRuntime().store, address, Date.now(), () => mandateConnection("mainnet")).catch(() => null);
  if (!budgets) return json({ error: "unavailable" }, 503);
  return json({ open: scoutMoneyGate(process.env).open, budgets });
}
