import { clientIp, FixedWindowLimiter } from "@/lib/http-control";
import { SYMBOL, WALLET } from "@/lib/phoenix/market-data";
import { readOrderSignatures } from "@/lib/phoenix/orders.server";
import { MAX_SCALE_TXS } from "@/lib/phoenix/scale";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/**
 * Where an order's signature(s) stand on the chain — landed, failed or not seen yet — and, once landed, Phoenix's record
 * of what they filled. Supports a single signature or a comma-separated scale batch up to `MAX_SCALE_TXS`.
 */
const STATUS_LIMITER = new FixedWindowLimiter({ limit: 60, windowMs: 60_000, maxKeys: 5_000 });
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export async function GET(request: Request) {
  const rate = STATUS_LIMITER.consume(`phoenix-orders-status:${clientIp(request.headers)}`);
  const headers = { "cache-control": "private, no-store" };
  if (!rate.allowed) return Response.json({ error: { code: "RATE_LIMITED", message: "Too many requests." } }, { status: 429, headers });
  const params = new URL(request.url).searchParams;
  const owner = params.get("owner") ?? "";
  const signatures = (params.get("signatures") ?? "").split(",").filter(Boolean);
  const symbol = params.get("symbol");
  const unique = new Set(signatures);
  if (
    !WALLET.test(owner) ||
    signatures.length < 1 ||
    signatures.length > MAX_SCALE_TXS ||
    unique.size !== signatures.length ||
    !signatures.every((sig) => SIGNATURE.test(sig)) ||
    (symbol !== null && !SYMBOL.test(symbol))
  ) {
    return Response.json({ error: { code: "VALIDATION_ERROR", message: "One wallet and one to ten unique signatures." } }, { status: 400, headers });
  }
  const states = await readOrderSignatures(owner, signatures, symbol ?? undefined);
  if (!states) return Response.json({ error: { code: "UNAVAILABLE", message: "Solana did not answer." } }, { status: 503, headers });
  return Response.json({ results: signatures.map((signature, index) => ({ signature, ...states[index]! })) }, { headers });
}
