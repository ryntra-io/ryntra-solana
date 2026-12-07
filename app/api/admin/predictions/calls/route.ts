import { NextRequest, NextResponse } from "next/server";

import { requireFreshMfa } from "@/lib/admin/auth";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { privateNoStoreHeaders } from "@/lib/http-control";
import { pmAmmConnection } from "@/lib/predictions/pm-amm/chain.server";
import { pariAddress } from "@/lib/predictions/signer/keys.server";
import { panelBuild, panelSend, panelStatus, type PanelRoles } from "@/lib/predictions/sentinel/panel.server";
import { STEP_KINDS, type StepKind } from "@/lib/predictions/sentinel/plan";
import { mutationOriginAllowed } from "@/lib/security";
import { getAdminSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The server's role addresses where set; otherwise the wallets the operator names. */
function rolesOf(given: Record<string, unknown>): PanelRoles {
  const named = (value: unknown) => (typeof value === "string" && ADDRESS.test(value) ? value : null);
  return { markets: pariAddress("markets") ?? named(given.markets), judge: pariAddress("judge") ?? named(given.judge) };
}

const deps = () => ({ store: getGuardRuntime().store, connection: pmAmmConnection() });
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: privateNoStoreHeaders() });

/**
 * The pari sentinel by hand: GET — the round's plan and the calls; POST `build` — one planned step's unsigned
 * bytes, simulated on mainnet; POST `send` — the bytes the role's wallet signed, held to the role's bounds, then sent.
 * The server holds no key and signs nothing.
 */
export async function GET(req: NextRequest) {
  const admin = await getAdminSession();
  if (!admin) return json({ error: "unauthorized" }, 401);
  try {
    const q = req.nextUrl.searchParams;
    return json(await panelStatus(rolesOf({ markets: q.get("markets"), judge: q.get("judge") }), deps()));
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}

export async function POST(req: NextRequest) {
  if (!mutationOriginAllowed(req.url, req.headers.get("origin"), req.headers.get("sec-fetch-site"))) return json({ error: "forbidden" }, 403);
  /* Bytes that move Ryntra's money: a fresh second factor, always. */
  const gate = await requireFreshMfa();
  if (!gate.ok) return json({ error: gate.reason }, gate.reason === "reverify" ? 403 : 401);
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "bad json" }, 400);
  }
  const kind = body.kind;
  const vault = body.vault === null || body.vault === undefined ? null : body.vault;
  if (typeof kind !== "string" || !(STEP_KINDS as readonly string[]).includes(kind) || (vault !== null && (typeof vault !== "string" || !ADDRESS.test(vault)))) return json({ error: "bad params" }, 400);
  const roles = rolesOf(body);
  try {
    if (body.step === "build") {
      const answer = await panelBuild({ kind: kind as StepKind, vault: vault as string | null }, roles, deps());
      return json(answer, answer.ok ? 200 : 409);
    }
    if (body.step === "send") {
      if (typeof body.signed !== "string" || body.signed.length > 4_000) return json({ error: "bad params" }, 400);
      const answer = await panelSend({ kind: kind as StepKind, vault: vault as string | null, signed: body.signed }, roles, deps());
      console.info("[pari] panel send", JSON.stringify({ kind, vault, operator: gate.admin.telegramId, ok: answer.ok, signature: "signature" in answer ? answer.signature : null }));
      return json(answer, answer.ok ? 200 : 409);
    }
    return json({ error: "bad params" }, 400);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
