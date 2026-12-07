import { apiFailure, apiJson, apiMajorRefusal } from "@/lib/api/v1/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { DEFAULT_SINCE_MS } from "@/lib/assistant/changed/collect";
import { readChangedResponse } from "@/lib/assistant/changed/market-check.server";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { FixedWindowLimiter, privateNoStoreHeaders, publicCacheHeaders, rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_LOOKBACK_MS = 14 * 86_400_000;
const personalLimiter = new FixedWindowLimiter({ limit: 20, windowMs: 60_000, maxKeys: 5_000 });

function parseSinceMs(raw: string | null, nowMs: number): number {
  if (!raw) return nowMs - DEFAULT_SINCE_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return nowMs - DEFAULT_SINCE_MS;
  return Math.min(nowMs, Math.max(nowMs - MAX_LOOKBACK_MS, Math.floor(parsed)));
}

function parseSavedMints(raw: string | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const clean = part.trim();
    if (!BASE58.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * `GET /api/changed` — serves «Що змінилося» (<= 5 ranked rows + optional grounded headline)
 * and, when `mode=check`, the 3-block «Перевірити ринок» snapshot (Perps · Coins · Predictions).
 *
 * Public market half works with zero wallet and is cached 5 minutes shared across all users.
 * Personal half is merged ONLY when `personal=1`, rate-limited per proven wallet, and matches
 * the requested `wallet` parameter when supplied.
 */
export async function GET(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;

  const url = new URL(request.url);
  const nowMs = Date.now();
  const locale = url.searchParams.get("locale") === "en" ? "en" : "uk";
  const includeCheck = url.searchParams.get("mode") === "check";
  const wantsRefresh = url.searchParams.get("refresh") === "1";
  const wantsPersonal = url.searchParams.get("personal") === "1";
  const hasWalletParam = url.searchParams.has("wallet");
  const requestedWallet = url.searchParams.get("wallet")?.trim() ?? "";
  /* Public requests ignore `since` so CDN caches do not fragment per client timestamp. */
  const sinceMs = wantsPersonal ? parseSinceMs(url.searchParams.get("since"), nowMs) : nowMs - DEFAULT_SINCE_MS;
  const savedMints = wantsPersonal ? parseSavedMints(url.searchParams.get("saved")) : [];

  let owner: string | null = null;
  let extraHeaders: Record<string, string> = {};
  if (wantsPersonal) {
    const proof = await requireWalletProof(request, "read");
    if (proof.ok && (!hasWalletParam || (requestedWallet.length > 0 && requestedWallet === proof.address))) {
      const rate = personalLimiter.consume(proof.address);
      if (!rate.allowed) {
        return apiFailure("RATE_LIMITED", "Too many personal change reads; try again shortly.", {
          headers: { ...privateNoStoreHeaders(), ...rateLimitHeaders(rate) },
        });
      }
      extraHeaders = rateLimitHeaders(rate);
      owner = proof.address;
    }
  }

  const store = getGuardRuntime().store;
  const payload = await readChangedResponse({
    store,
    owner,
    locale,
    sinceMs,
    includeCheck,
    savedMints,
    refresh: wantsRefresh,
    nowMs,
  });

  const headers = wantsPersonal || wantsRefresh
    ? { ...privateNoStoreHeaders(), ...extraHeaders }
    : publicCacheHeaders(60, 240);

  return apiJson(payload, 200, headers);
}
