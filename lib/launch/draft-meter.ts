import { storeSupportsConcurrentInstances, type GuardStore } from "../guard/store.ts";

export const LAUNCH_DRAFT_CALLER_DAILY_CAP = 8;
export const LAUNCH_DRAFT_GLOBAL_DAILY_CAP = 150;
const COLLECTION = "launchLimits" as const;

type DailyCount = Readonly<{ version: number; count: number }>;

export type LaunchDraftMeterDecision = Readonly<{
  allowPaid: boolean;
  reason: "ok" | "store_unavailable" | "store_error" | "caller_cap" | "global_cap";
}>;

function dayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

async function consumeDailySlot(store: GuardStore, key: string, cap: number): Promise<boolean> {
  const col = store.versioned<DailyCount>(COLLECTION);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const existing = await col.get(key);
    const current = existing?.count ?? 0;
    if (current >= cap) return false;
    const next: DailyCount = { version: existing ? existing.version + 1 : 0, count: current + 1 };
    const saved = await col.compareAndSet(key, existing ? existing.version : null, next);
    if (saved) return true;
  }
  return false;
}

/**
 * Durable fail-closed daily budget for paid launch draft generation (LLM + image).
 * When the durable concurrent store is unavailable, errors out, or either cap is reached,
 * returns `allowPaid: false` so the route serves the free deterministic template instead of
 * spending unbounded model credits or failing with HTTP 429.
 */
export async function reserveLaunchDraftPaidSlot(args: Readonly<{
  writesAllowed: boolean;
  store: GuardStore;
  caller: string;
  now: number;
  callerCap?: number;
  globalCap?: number;
}>): Promise<LaunchDraftMeterDecision> {
  if (!args.writesAllowed || !storeSupportsConcurrentInstances(args.store)) {
    return { allowPaid: false, reason: "store_unavailable" };
  }
  const day = dayKey(args.now);
  const callerCap = args.callerCap ?? LAUNCH_DRAFT_CALLER_DAILY_CAP;
  const globalCap = args.globalCap ?? LAUNCH_DRAFT_GLOBAL_DAILY_CAP;
  try {
    const callerOk = await consumeDailySlot(args.store, `launch-draft:v1:c:${day}:${args.caller}`, callerCap);
    if (!callerOk) return { allowPaid: false, reason: "caller_cap" };
    const allOk = await consumeDailySlot(args.store, `launch-draft:v1:all:${day}`, globalCap);
    if (!allOk) return { allowPaid: false, reason: "global_cap" };
    return { allowPaid: true, reason: "ok" };
  } catch {
    return { allowPaid: false, reason: "store_error" };
  }
}
