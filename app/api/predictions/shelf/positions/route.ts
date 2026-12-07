import { failure } from "@/lib/predictions/failure";
import { shelfError, shelfJson } from "@/lib/predictions/shelf/http.server";
import { SHELF_PROVIDERS } from "@/lib/predictions/shelf/providers.server";
import type { ShelfPosition } from "@/lib/predictions/shelf/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * «My predictions»: a wallet's positions at every provider — public chain data, read for the address the
 * page names. A provider that does not answer names itself in `down`; its positions are not shown as none.
 */
export async function GET(request: Request) {
  const owner = new URL(request.url).searchParams.get("owner") ?? "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) return shelfError(failure("VALIDATION_ERROR", "owner"));
  const answers = await Promise.all(SHELF_PROVIDERS.map(async (p) => ({ p, answer: await p.positions(owner) })));
  const positions: ShelfPosition[] = [];
  const down: string[] = [];
  for (const { p, answer } of answers) {
    if (answer.ok) positions.push(...answer.value);
    else down.push(p.id);
  }
  if (down.length === SHELF_PROVIDERS.length) return shelfError(failure("PROVIDER_UNAVAILABLE", "down"));
  return shelfJson({ positions, down });
}
