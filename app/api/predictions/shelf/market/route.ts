import { publicCacheHeaders } from "@/lib/http-control";
import { failure } from "@/lib/predictions/failure";
import { shelfError, shelfJson } from "@/lib/predictions/shelf/http.server";
import { providerOf } from "@/lib/predictions/shelf/providers.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One market's page on the shelf: the event, each market's prices, what it is paid in, whether it trades now. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const provider = providerOf(url.searchParams.get("provider") ?? "");
  const id = url.searchParams.get("id") ?? "";
  if (!provider || !id) return shelfError(failure("NOT_FOUND", "market"));
  const page = await provider.page(id);
  if (!page.ok) return shelfError(page);
  return shelfJson(page.value, publicCacheHeaders(10, 20));
}
