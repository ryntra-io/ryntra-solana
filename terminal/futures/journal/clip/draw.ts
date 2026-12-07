/**
 * Pure 720 × 1280 vertical frame painter for a Phoenix trade replay clip.
 *
 * Every figure drawn on the frame comes from `ReplayModel` (`Trip` built from the wallet's own fills and funding on
 * Phoenix). When `showUsd` is false (the default), no dollar PnL, dollar notional or unit size is drawn anywhere on the
 * frame — only asset prices, percentage return, risk multiple (`R`) and time held.
 */

import { BRAND } from '../../../../city/lib/brand.ts';
import type { Fonts } from '../../../../city/lib/moments/draw.ts';
import { PALETTE } from '../../../../city/lib/palette.ts';
import { replayFrameAt, type ReplayModel } from '../../../../lib/futures-journal/replay.ts';
import { DEFAULT_REPLAY_THEME, drawReplayStage } from '../replay/canvas.ts';

export const CLIP_REPLAY_SECONDS = 8.0;
export const CLIP_HOLD_SECONDS = 1.8;
export const CLIP_TOTAL_SECONDS = CLIP_REPLAY_SECONDS + CLIP_HOLD_SECONDS;

export type ClipFrameCopy = Readonly<{
  kickerPerps: string;
  sideLabel: string;
  whenHeld: string;
  callBadge: string | null;
  entryLabel: string;
  exitLabel: string;
  stopLabel: string;
  bestMoveLabel: string;
  heldLabel: string;
  heldValue: string;
  stopFallback: string;
  tags: Readonly<{ entry: string; exit: string; stop: string; target: string }>;
  formatPrice: (price: number) => string;
  formatPct: (pct: number) => string;
  formatR: (r: number) => string;
  formatUsd: (usd: number) => string;
}>;

export type DrawTradeClipInput = Readonly<{
  ctx: CanvasRenderingContext2D;
  model: ReplayModel;
  fonts: Fonts;
  logo: HTMLImageElement | null;
  showUsd: boolean;
  copy: ClipFrameCopy;
  /** Elapsed clip time in seconds, `0 .. CLIP_TOTAL_SECONDS`. */
  t: number;
}>;

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v);

function setFont(ctx: CanvasRenderingContext2D, weight: number, size: number, family: string, spacing = 0): void {
  ctx.font = `${weight} ${Math.round(size)}px ${family}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${spacing}px`;
}

function fitFont(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, weight: number, startSize: number, minSize: number, family: string): number {
  let size = startSize;
  setFont(ctx, weight, size, family);
  while (ctx.measureText(text).width > maxWidth && size > minSize) {
    size -= 4;
    setFont(ctx, weight, size, family);
  }
  return size;
}

export function drawTradeClipFrame(input: DrawTradeClipInput): void {
  const { ctx, model, fonts, logo, showUsd, copy, t } = input;
  const W = ctx.canvas.width; // 720
  const H = ctx.canvas.height; // 1280
  const s = W / 720;

  const u = clamp01(t / CLIP_REPLAY_SECONDS);
  const frame = replayFrameAt(model, u);
  const { trip } = model;

  /* 1. Deep Ryntra dark-glass atmospheric canvas. */
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, PALETTE.inkDeep);
  bg.addColorStop(0.45, PALETTE.ink);
  bg.addColorStop(1, '#090713');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  /* Subtle top glow in the trade's direction. */
  const positiveNow = frame.phase === 'before' ? trip.netUsd >= 0 : frame.runningUsd >= 0;
  const accent = positiveNow ? PALETTE.mint : PALETTE.flare;
  const glow = ctx.createRadialGradient(W * 0.5, 220 * s, 10 * s, W * 0.5, 220 * s, 460 * s);
  glow.addColorStop(0, positiveNow ? 'rgba(20, 241, 149, 0.11)' : 'rgba(255, 75, 58, 0.11)');
  glow.addColorStop(1, 'rgba(6, 5, 12, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 620 * s);

  const padX = 40 * s;

  /* 2. Top Ryntra chrome: mark + RYNTRA left, PHOENIX · PERPS chip right. */
  const topY = 64 * s;
  if (logo) {
    ctx.drawImage(logo, padX, topY - 26 * s, 50 * s, 50 * s);
  }
  ctx.fillStyle = PALETTE.ice;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  setFont(ctx, 800, 26 * s, fonts.display, 1.8 * s);
  ctx.fillText(BRAND.name.toUpperCase(), padX + (logo ? 62 * s : 0), topY);

  setFont(ctx, 700, 15 * s, fonts.ui, 1.6 * s);
  const chipW = ctx.measureText(copy.kickerPerps).width + 44 * s;
  const chipX = W - padX - chipW;
  ctx.fillStyle = '#110e1e';
  ctx.fillRect(chipX, topY - 19 * s, chipW, 38 * s);
  ctx.strokeStyle = 'rgba(153, 69, 255, 0.34)';
  ctx.lineWidth = 1 * s;
  ctx.strokeRect(chipX + 0.5, topY - 19 * s + 0.5, chipW - 1, 38 * s - 1);
  ctx.fillStyle = PALETTE.amber;
  ctx.beginPath();
  ctx.arc(chipX + 16 * s, topY, 4.5 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PALETTE.ice;
  ctx.fillText(copy.kickerPerps, chipX + 28 * s, topY + 1 * s);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  /* 3. Trade header: Market symbol + LONG/SHORT + optional CALL badge + timestamp/held. */
  const headY = 148 * s;
  ctx.textBaseline = 'alphabetic';
  setFont(ctx, 800, 44 * s, fonts.display, 0.5 * s);
  ctx.fillStyle = PALETTE.ice;
  ctx.fillText(trip.symbol, padX, headY);
  const symW = ctx.measureText(trip.symbol).width;

  const sideColor = trip.side === 'long' ? PALETTE.mint : PALETTE.flare;
  setFont(ctx, 700, 18 * s, fonts.ui, 1.4 * s);
  const sideTextW = ctx.measureText(copy.sideLabel).width;
  const sideBoxX = padX + symW + 16 * s;
  const sideBoxW = sideTextW + 24 * s;
  ctx.fillStyle = trip.side === 'long' ? 'rgba(20, 241, 149, 0.14)' : 'rgba(255, 75, 58, 0.14)';
  ctx.fillRect(sideBoxX, headY - 28 * s, sideBoxW, 34 * s);
  ctx.strokeStyle = sideColor;
  ctx.lineWidth = 1 * s;
  ctx.strokeRect(sideBoxX + 0.5, headY - 28 * s + 0.5, sideBoxW - 1, 34 * s - 1);
  ctx.fillStyle = sideColor;
  ctx.fillText(copy.sideLabel, sideBoxX + 12 * s, headY - 5 * s);

  if (copy.callBadge) {
    const callX = sideBoxX + sideBoxW + 10 * s;
    const callW = ctx.measureText(copy.callBadge).width + 22 * s;
    if (callX + callW <= W - padX) {
      ctx.fillStyle = 'rgba(153, 69, 255, 0.18)';
      ctx.fillRect(callX, headY - 28 * s, callW, 34 * s);
      ctx.fillStyle = '#c9a2ff';
      ctx.fillText(copy.callBadge, callX + 11 * s, headY - 5 * s);
    }
  }
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  setFont(ctx, 500, 19 * s, fonts.ui);
  ctx.fillStyle = '#b8b9c9';
  ctx.fillText(copy.whenHeld, padX, headY + 32 * s);

  /* 4. Hero live figure: strictly % and R by default; $ only when `showUsd` is enabled by the person. */
  const pctVal = frame.runningPct ?? trip.returnPct ?? 0;
  const rVal = frame.runningR;
  const usdVal = frame.runningUsd;

  let primaryText: string;
  const secondaryParts: string[] = [];
  if (frame.phase === 'before') {
    primaryText = copy.formatPrice(frame.priceUsd);
    secondaryParts.push(copy.entryLabel);
  } else if (showUsd) {
    primaryText = copy.formatUsd(usdVal);
    if (frame.runningPct !== null || trip.returnPct !== null) secondaryParts.push(copy.formatPct(pctVal));
    if (rVal !== null) secondaryParts.push(copy.formatR(rVal));
  } else if (rVal !== null) {
    primaryText = copy.formatR(rVal);
    if (frame.runningPct !== null || trip.returnPct !== null) secondaryParts.push(copy.formatPct(pctVal));
  } else {
    primaryText = copy.formatPct(pctVal);
  }

  const figColor = frame.phase === 'before' ? PALETTE.ice : accent;
  const maxHeroW = W - padX * 2;
  fitFont(ctx, primaryText, maxHeroW, 800, 90 * s, 48 * s, fonts.display);
  ctx.fillStyle = figColor;
  ctx.fillText(primaryText, padX, 274 * s);

  if (secondaryParts.length > 0) {
    setFont(ctx, 700, 26 * s, fonts.display);
    ctx.fillStyle = '#eef1ff';
    ctx.fillText(secondaryParts.join('  ·  '), padX, 312 * s);
  }

  /* 5. Portrait candlestick replay stage (`640 × 492`). */
  const chartX = padX;
  const chartY = 338 * s;
  const chartW = W - padX * 2;
  const chartH = 492 * s;

  ctx.save();
  ctx.translate(chartX, chartY);
  ctx.beginPath();
  ctx.rect(0, 0, chartW, chartH);
  ctx.clip();
  drawReplayStage({
    ctx,
    width: chartW,
    height: chartH,
    model,
    frame,
    theme: {
      ...DEFAULT_REPLAY_THEME,
      displayFont: fonts.display,
      uiFont: fonts.ui,
    },
    formatPrice: copy.formatPrice,
    tags: copy.tags,
  });
  ctx.restore();

  /* Crisp square frame around the chart stage + progress bar along its bottom edge. */
  ctx.strokeStyle = 'rgba(153, 69, 255, 0.34)';
  ctx.lineWidth = 1.5 * s;
  ctx.strokeRect(chartX + 0.5, chartY + 0.5, chartW - 1, chartH - 1);

  ctx.fillStyle = 'rgba(238, 241, 255, 0.12)';
  ctx.fillRect(chartX, chartY + chartH - 4 * s, chartW, 4 * s);
  ctx.fillStyle = PALETTE.amber;
  ctx.fillRect(chartX, chartY + chartH - 4 * s, chartW * u, 4 * s);

  /* 6. 2 × 2 Fact tiles (zero dollar amounts when `showUsd` is false). */
  const gridY = 852 * s;
  const gap = 14 * s;
  const tileW = (chartW - gap) / 2;
  const tileH = 88 * s;

  const fourthLabel = frame.mfePct > 0 ? copy.bestMoveLabel : copy.heldLabel;
  const fourthValue = frame.mfePct > 0 ? copy.formatPct(frame.mfePct) : copy.heldValue;

  const tiles: readonly Readonly<{ label: string; value: string; color: string }>[] = [
    {
      label: copy.entryLabel,
      value: model.entryPriceUsd !== null ? copy.formatPrice(model.entryPriceUsd) : '—',
      color: PALETTE.ice,
    },
    {
      label: copy.exitLabel,
      value: model.exitPriceUsd !== null ? copy.formatPrice(model.exitPriceUsd) : '—',
      color: frame.phase === 'closed' ? accent : '#b8b9c9',
    },
    {
      label: copy.stopLabel,
      value: model.stopPriceUsd !== null ? copy.formatPrice(model.stopPriceUsd) : copy.stopFallback,
      color: model.stopPriceUsd !== null ? PALETTE.flare : '#b8b9c9',
    },
    {
      label: fourthLabel,
      value: fourthValue,
      color: frame.mfePct > 0 ? PALETTE.mint : PALETTE.ice,
    },
  ];

  tiles.forEach((tile, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const tx = chartX + col * (tileW + gap);
    const ty = gridY + row * (tileH + gap);

    ctx.fillStyle = '#110e1e';
    ctx.fillRect(tx, ty, tileW, tileH);
    ctx.strokeStyle = 'rgba(238, 241, 255, 0.09)';
    ctx.lineWidth = 1 * s;
    ctx.strokeRect(tx + 0.5, ty + 0.5, tileW - 1, tileH - 1);

    setFont(ctx, 700, 14 * s, fonts.ui, 1.4 * s);
    ctx.fillStyle = '#9899a6';
    ctx.fillText(tile.label, tx + 18 * s, ty + 30 * s);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

    setFont(ctx, 700, 26 * s, fonts.display);
    ctx.fillStyle = tile.color;
    ctx.fillText(tile.value, tx + 18 * s, ty + 68 * s, tileW - 36 * s);
  });

  /* 7. Bottom Ryntra signature bar (positioned cleanly above native player controls). */
  const footY = H - 144 * s;
  ctx.fillStyle = PALETTE.amber;
  ctx.fillRect(padX, footY - 34 * s, 44 * s, 4 * s);

  setFont(ctx, 800, 26 * s, fonts.display, 1.4 * s);
  ctx.fillStyle = PALETTE.ice;
  ctx.fillText(BRAND.domain.toUpperCase(), padX, footY);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}
