import { NextResponse } from "next/server";

import { shelfImageUrl } from "@/lib/predictions/shelf/images";
import { shrinkLogo } from "@/lib/spot/icon-shrink.server";

export const runtime = "nodejs";

/**
 * An event's picture for the «Predictions» shelf, from Ryntra's own address: the page asks here, never the provider's
 * site. Only an address on the shelf's list of picture hosts is fetched (`shelfImageUrl`) — over https, following no
 * redirect, a raster picture under 4 MB — and it is served at the size a logo is drawn, with nothing in it able to
 * run. A picture that cannot be served is «no picture» — 204, never an error — and the page keeps the event's letter.
 * The edge keeps every answer for a day; a busy source, a minute.
 */
const TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);
const MAX_BYTES = 4_000_000;
const DAY = "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800";
const BUSY = "public, s-maxage=60";
const none = (cache = DAY) => new NextResponse(null, { status: 204, headers: { "Cache-Control": cache } });

export async function GET(request: Request) {
  const url = shelfImageUrl(new URL(request.url).searchParams.get("u"));
  if (!url) return new NextResponse(null, { status: 400 });
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(6_000), cache: "no-store" });
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!res.ok || !TYPES.has(type) || Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) {
      await res.body?.cancel();
      return none(res.status === 429 || res.status >= 500 ? BUSY : DAY);
    }
    const body = await res.arrayBuffer();
    if (body.byteLength > MAX_BYTES) return none();
    const picture = await shrinkLogo(body, type);
    return new NextResponse(picture.body as BodyInit, {
      headers: { "Content-Type": picture.type, "Cache-Control": DAY, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" },
    });
  } catch {
    return none(BUSY);
  }
}
