import { publicCacheHeaders } from "@/lib/http-control";
import { shelfError, shelfJson } from "@/lib/predictions/shelf/http.server";
import { SHELF_PROVIDERS } from "@/lib/predictions/shelf/providers.server";
import type { ShelfSummary } from "@/lib/predictions/shelf/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The «Predictions» shelf's live markets: every provider's events, by category or by a search, each with the
 * provider it comes from, and whether each provider takes trades now. A provider that does not answer leaves its markets
 * out and names itself in `down`; only when none answers is it an error.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const category = url.searchParams.get("category");
  const q = url.searchParams.get("q");
  const answers = await Promise.all(SHELF_PROVIDERS.map(async (p) => ({ p, markets: await p.markets({ category, q, limit: 60 }), trading: await p.trading() })));
  const markets: ShelfSummary[] = [];
  const down: string[] = [];
  for (const { p, markets: answer } of answers) {
    if (answer.ok) for (const summary of answer.value) markets.push({ provider: p.id, label: p.label, summary });
    else down.push(p.id);
  }
  if (down.length === SHELF_PROVIDERS.length) return shelfError(answers[0]!.markets.ok ? { ok: false, code: "PROVIDER_UNAVAILABLE", message: "down" } : answers[0]!.markets);
  const providers = answers.map(({ p, trading }) => ({ id: p.id, label: p.label, trading: trading.ok ? trading.value : null }));
  return shelfJson({ providers, markets, down }, publicCacheHeaders(15, 30));
}
