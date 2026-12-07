import { failure } from "@/lib/predictions/failure";
import { signatureWord } from "@/lib/predictions/shelf/chain.server";
import { shelfError, shelfJson } from "@/lib/predictions/shelf/http.server";
import { providerOf } from "@/lib/predictions/shelf/providers.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Where a sent trade is: the chain's word on its signature, and — for a provider that fills an order after
 * the bytes land — how the fill is going.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const signature = url.searchParams.get("signature") ?? "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)) return shelfError(failure("VALIDATION_ERROR", "signature"));
  let chain: "landed" | "failed" | "unknown";
  try {
    chain = await signatureWord(signature);
  } catch {
    chain = "unknown";
  }
  const provider = providerOf(url.searchParams.get("provider") ?? "");
  const track = url.searchParams.get("track");
  let fill: "pending" | "filled" | "failed" | null = null;
  if (chain === "landed" && provider?.fill && track) {
    const answer = await provider.fill(track);
    fill = answer.ok ? answer.value : "pending";
  }
  return shelfJson({ chain, fill });
}
