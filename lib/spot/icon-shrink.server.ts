import sharp from "sharp";

/**
 * A coin's logo at the size it is drawn. The proxy (`app/api/icon/[mint]`) served the original picture, up
 * to a megabyte, for a circle 24–48 px wide: on a phone the Pulse's logos came
 * late and took the bandwidth the data needed. A raster picture larger than `SHRINK_FROM_BYTES` is made at most
 * `LOGO_PX` square (never larger than it was), as WebP; an SVG, a picture already small, or one that does not decode is
 * served as it came. Animated pictures keep their first frame — a logo is drawn still.
 */

/** The longest side a logo is served at: twice the largest circle a screen draws, for sharp screens. */
export const LOGO_PX = 128;
/** A picture this small or smaller is served as it came: shrinking it gains nothing worth the work. */
export const SHRINK_FROM_BYTES = 12 * 1024;
const RASTER = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);

export type Logo = Readonly<{ body: ArrayBuffer | Uint8Array; type: string }>;

export async function shrinkLogo(body: ArrayBuffer | Uint8Array, type: string): Promise<Logo> {
  if (!RASTER.has(type) || body.byteLength <= SHRINK_FROM_BYTES) return { body, type };
  try {
    /* A picture that unpacks past 16 megapixels, or takes longer than three seconds, is served as it came: a small file
       may unpack to hundreds of megabytes, and the instance is everyone's. */
    const out = await sharp(body instanceof Uint8Array ? body : new Uint8Array(body), { animated: false, limitInputPixels: 16_000_000 })
      .timeout({ seconds: 3 })
      .rotate()
      .resize(LOGO_PX, LOGO_PX, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82, effort: 3 })
      .toBuffer();
    return out.byteLength < body.byteLength ? { body: new Uint8Array(out), type: "image/webp" } : { body, type };
  } catch {
    /* A picture the library cannot read is served as it came: the browser may still draw it. */
    return { body, type };
  }
}
