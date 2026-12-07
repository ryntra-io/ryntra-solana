// Run from repo root: node --test terminal/futures/journal/replay-clip.test.mjs
//
// Replay badge layout and 720 × 1280 vertical clip frame painter: badges never overlap, clip filenames stay clean, and
// dollar PnL never appears on a clip frame unless `showUsd` is turned on by the person. Pure.
import assert from "node:assert/strict";
import test from "node:test";

import { buildReplay } from "../../../lib/futures-journal/replay.ts";
import { tripsFrom } from "../../../lib/futures-journal/trips.ts";
import { tradesFrom } from "../../../lib/phoenix/history.ts";
import { CLIP_TOTAL_SECONDS, drawTradeClipFrame } from "./clip/draw.ts";
import { clipFileNameOf } from "./clip/record.ts";
import { resolveBadgePositions } from "./replay/canvas.ts";

function mockCanvas2D(width, height) {
  const texts = [];
  const noop = () => {};
  const grad = () => ({ addColorStop: noop });
  const ctx = {
    canvas: { width, height },
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    letterSpacing: "0px",
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    translate: noop,
    setLineDash: noop,
    drawImage: noop,
    createLinearGradient: grad,
    createRadialGradient: grad,
    measureText: (str) => ({ width: String(str).length * 9 }),
    fillText: (str) => {
      texts.push(String(str));
    },
  };
  return { ctx, texts };
}

test("resolveBadgePositions separates crowded price labels while staying inside plot bounds", () => {
  const separated = resolveBadgePositions([100, 102, 103], 12, 200, 18);
  assert.equal(separated.length, 3);
  assert.ok(separated[1] - separated[0] >= 18 - 1e-9);
  assert.ok(separated[2] - separated[1] >= 18 - 1e-9);
  assert.ok(separated.every((y) => y >= 12 && y <= 200));
});

test("clipFileNameOf builds a safe lowercase MP4 filename", () => {
  const name = clipFileNameOf("SOL-PERP", "long", Date.UTC(2026, 11, 4, 15, 0, 0));
  assert.equal(name, "ryntra-sol-perp-long-2026-12-04.mp4");
});

test("drawTradeClipFrame hides dollar PnL by default and shows it only when showUsd is true", () => {
  const t0 = Date.UTC(2026, 11, 4, 10, 0, 0);
  const trades = tradesFrom(
    {
      data: [
        {
          marketSymbol: "SOL",
          subaccountIndex: 0,
          fillId: "f2",
          signature: "s2",
          timestamp: new Date(t0 + 600_000).toISOString(),
          instructionType: "PlaceMarketOrder",
          baseLotsBefore: "10",
          baseLotsAfter: "0",
          baseLotsDelta: "-10",
          price: "148",
          fees: "0.5",
          realizedPnl: "80",
          liquidity: "taker",
          tradeType: "market",
        },
        {
          marketSymbol: "SOL",
          subaccountIndex: 0,
          fillId: "f1",
          signature: "s1",
          timestamp: new Date(t0).toISOString(),
          instructionType: "PlaceMarketOrder",
          baseLotsBefore: "0",
          baseLotsAfter: "10",
          baseLotsDelta: "10",
          price: "140",
          fees: "0.5",
          realizedPnl: "0",
          liquidity: "taker",
          tradeType: "market",
        },
      ],
    },
    "W",
    null,
    0,
  ).trades;

  const trip = tripsFrom(trades).closed[0];
  const model = buildReplay(trip, [], 60_000, { stopPriceUsd: 136 });

  const copy = {
    kickerPerps: "PHOENIX · PERPS",
    sideLabel: "LONG",
    whenHeld: "4 Dec · 10 min",
    callBadge: "CALL #7",
    entryLabel: "ENTRY",
    exitLabel: "EXIT",
    stopLabel: "STOP",
    bestMoveLabel: "PEAK MOVE",
    heldLabel: "HELD",
    heldValue: "10 min",
    stopFallback: "NONE",
    tags: { entry: "IN", exit: "OUT", stop: "STOP", target: "TP" },
    formatPrice: (p) => p.toFixed(2),
    formatPct: (pct) => `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`,
    formatR: (r) => `${r >= 0 ? "+" : ""}${r.toFixed(2)}R`,
    formatUsd: (u) => `USD_MARKER_${u.toFixed(2)}`,
  };

  const hidden = mockCanvas2D(720, 1280);
  drawTradeClipFrame({
    ctx: hidden.ctx,
    model,
    fonts: { display: "sans-serif", ui: "sans-serif" },
    logo: null,
    showUsd: false,
    copy,
    t: CLIP_TOTAL_SECONDS,
  });
  assert.equal(hidden.texts.some((line) => line.includes("USD_MARKER_")), false, "no dollar amount drawn when showUsd is false");
  assert.equal(hidden.texts.some((line) => line.includes("+1.98R")), true, "R multiple drawn on final frame");

  const shown = mockCanvas2D(720, 1280);
  drawTradeClipFrame({
    ctx: shown.ctx,
    model,
    fonts: { display: "sans-serif", ui: "sans-serif" },
    logo: null,
    showUsd: true,
    copy,
    t: CLIP_TOTAL_SECONDS,
  });
  assert.equal(shown.texts.some((line) => line.includes("USD_MARKER_79.00")), true, "exact net dollar PnL drawn when showUsd is true");
});
