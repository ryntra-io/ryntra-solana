import assert from "node:assert/strict";
import test from "node:test";

import { randomBytes } from "node:crypto";

import sharp from "sharp";

import { LOGO_PX, SHRINK_FROM_BYTES, shrinkLogo } from "./icon-shrink.server.ts";

/* A coin's logo at the size it is drawn: the proxy served originals up to a megabyte for a 24 px circle. */

/** A noisy picture, so its PNG is large — as the launchpads' logos are. */
async function bigPng(side) {
  const raw = randomBytes(side * side * 3);
  return sharp(raw, { raw: { width: side, height: side, channels: 3 } }).png().toBuffer();
}

test("a large raster logo comes back at most 128 px, as WebP, and smaller", async () => {
  const png = await bigPng(600);
  assert.ok(png.byteLength > 100_000);
  const logo = await shrinkLogo(png, "image/png");
  assert.equal(logo.type, "image/webp");
  assert.ok(logo.body.byteLength < png.byteLength / 4, `${logo.body.byteLength} of ${png.byteLength}`);
  const meta = await sharp(logo.body).metadata();
  assert.ok(meta.width <= LOGO_PX && meta.height <= LOGO_PX);
});

test("an SVG, a small picture, or bytes that do not decode are served as they came", async () => {
  const svg = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">${"<rect/>".repeat(4000)}</svg>`);
  assert.equal((await shrinkLogo(svg, "image/svg+xml")).body, svg);
  const small = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#ff681c" } }).png().toBuffer();
  assert.ok(small.byteLength <= SHRINK_FROM_BYTES);
  assert.equal((await shrinkLogo(small, "image/png")).body, small);
  const junk = new Uint8Array(SHRINK_FROM_BYTES + 10).fill(7);
  const kept = await shrinkLogo(junk, "image/png");
  assert.equal(kept.body, junk);
  assert.equal(kept.type, "image/png");
});

test("a logo smaller than the frame is never enlarged", async () => {
  const png = await bigPng(90);
  const logo = await shrinkLogo(png, "image/png");
  const meta = await sharp(logo.body).metadata();
  assert.ok(meta.width <= 90);
});
