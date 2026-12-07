/**
 * `GET /api/predictions/explain?asset=SOL[&from=<ms>]` — the coin's numbers a price market's explanation stands on:
 * price, usual daily move, funding here and elsewhere, the price when the market opened, the day's news.
 * Public and read only: nothing is signed, no money moves. One answer for everyone at the edge for half a minute — the
 * figures behind it are themselves a minute's round.
 */

import { consumeSolanaReadRequest } from "../../agent-control/http.ts";
import { publicCacheHeaders } from "../../http-control.ts";
import { readAssetFacts, ASSET_READS, type AssetReads } from "./asset.server.ts";

const TICKER = /^[A-Za-z][A-Za-z0-9]{1,9}$/;
/** The earliest opening the route reads a price for: a market opened before this is too old to read bars back to. */
const OLDEST_MS = Date.UTC(2024, 0, 1);

function refused(status: number, code: string, reason: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error: { code, reason } }, { status, headers: { "Cache-Control": "private, no-store, max-age=0", ...headers } });
}

export async function explainAnswer(request: Request, reads: AssetReads = ASSET_READS, now: () => number = Date.now): Promise<Response> {
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return refused(429, "RATE_LIMITED", "Too many requests.");
  const params = new URL(request.url).searchParams;
  const asset = (params.get("asset") ?? "").trim();
  if (!TICKER.test(asset)) return refused(400, "VALIDATION_ERROR", "A coin is asked by its ticker.");
  const fromText = params.get("from");
  const from = fromText === null ? null : /^\d{12,14}$/.test(fromText) ? Number(fromText) : Number.NaN;
  if (from !== null && (!Number.isFinite(from) || from < OLDEST_MS)) return refused(400, "VALIDATION_ERROR", "An opening is a moment in milliseconds.");
  const facts = await readAssetFacts(asset.toUpperCase(), from, now(), reads);
  return Response.json(facts, { headers: publicCacheHeaders(30, 60) });
}
