import { NextResponse } from "next/server";

import { requireFreshMfa } from "@/lib/admin/auth";
import { appendAdminAudit } from "@/lib/admin/store";
import { readAgentUsage, resolveAgentBudgetConfig } from "@/lib/agent/budget";
import { modelFor } from "@/lib/assistant/models";
import { toolNames } from "@/lib/agent/tools/registry";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { watchdogGate } from "@/lib/mandate/agent-service.server";
import {
  confirmWatchdogAlert,
  isWatchdogHeartbeatStale,
  listWatchdogAlerts,
  readWatchdogHeartbeat,
} from "@/lib/mandate/watchdog.server";
import { mutationOriginAllowed } from "@/lib/security";
import { getAdminSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE58_SIG = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

/**
 * The agent's usage and key-watchdog status for the admin: the ceilings in force, today's and the
 * month's model calls from the durable meter, the receipts of the last fortnight by day and by model,
 * whether the model is switched on, the tools the agent has, and the read-only watchdog heartbeat and
 * alerts awaiting operator confirmation. Admin session only; never a key, never a word of a conversation.
 */
export async function GET(request: Request) {
  const admin = await getAdminSession();
  if (!admin) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const nowMs = Date.now();
    const store = getGuardRuntime().store;
    const days = Math.min(90, Math.max(1, Number(new URL(request.url).searchParams.get("days") ?? 14) || 14));
    const config = resolveAgentBudgetConfig(process.env);
    const gate = watchdogGate(process.env);
    const [usage, heartbeat, alerts] = await Promise.all([
      readAgentUsage(store, config, nowMs, days, process.env),
      gate ? readWatchdogHeartbeat(store, gate.network) : Promise.resolve(null),
      gate ? listWatchdogAlerts(store, gate.network) : Promise.resolve([]),
    ]);
    return NextResponse.json(
      {
        generatedAt: new Date(nowMs).toISOString(),
        model: { enabled: config.modelEnabled, name: modelFor("answer", process.env).name, switch: "RYNTRA_AGENT_MODEL_ENABLED" },
        tools: { research: toolNames("research"), prepare: toolNames("prepare"), execute: false },
        usage,
        watchdog: gate
          ? {
              cluster: gate.network,
              agent: gate.agent.toBase58(),
              heartbeat,
              stale: isWatchdogHeartbeatStale(heartbeat, nowMs),
              pendingAlerts: alerts.filter((item) => item.status === "pending_operator"),
            }
          : null,
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ error: "unavailable", message: error instanceof Error ? error.message : String(error) }, { status: 503, headers: { "cache-control": "private, no-store" } });
  }
}

/** Operator confirmation for a pending watchdog incident before broadcasting owner Stop-and-withdraw alerts. */
export async function POST(request: Request) {
  const noStore = { headers: { "cache-control": "private, no-store" } } as const;
  if (!mutationOriginAllowed(request.url, request.headers.get("origin"), request.headers.get("sec-fetch-site"))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403, ...noStore });
  }
  const mfa = await requireFreshMfa();
  if (!mfa.ok) {
    return NextResponse.json({ error: mfa.reason }, { status: mfa.reason === "reverify" ? 403 : 401, ...noStore });
  }
  const gate = watchdogGate(process.env);
  if (!gate) return NextResponse.json({ error: "watchdog_closed" }, { status: 409, ...noStore });

  let body: { action?: unknown; signature?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400, ...noStore });
  }
  if (body.action !== "confirm-watchdog-alert" || typeof body.signature !== "string" || !BASE58_SIG.test(body.signature)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400, ...noStore });
  }

  const confirmedBy = mfa.admin.accountId ?? `tg:${mfa.admin.telegramId}`;
  const result = await confirmWatchdogAlert({
    gate,
    store: getGuardRuntime().store,
    signature: body.signature,
    confirmedBy,
  });
  await appendAdminAudit({
    actorTelegramId: mfa.admin.telegramId,
    action: "watchdog_confirm_alert",
    outcome: result.ok ? "ok" : "failed",
    payload: {
      cluster: gate.network,
      signature: body.signature,
      ...(result.ok
        ? { already_notified: result.alreadyNotified, owners_notified: result.ownersNotified.length, skipped_cooldown: result.skippedCooldown.length }
        : { code: result.code }),
    },
  }).catch(() => undefined);
  if (!result.ok) {
    return NextResponse.json(result, {
      status: result.code === "NOT_FOUND" ? 404 : 502,
      ...noStore,
    });
  }
  return NextResponse.json(result, noStore);
}
