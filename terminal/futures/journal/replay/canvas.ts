/**
 * Pure Canvas 2D renderer for the interactive trade replay chart: candlesticks (dimmed outside the trade, bright
 * inside), trade window shading, entry / stop / exit / target level lines with collision-free right-edge price badges,
 * directional fill markers with pulse rings, and the live playhead.
 */

import type { ReplayFrame, ReplayModel } from '../../../../lib/futures-journal/replay.ts';

export type ReplayTheme = Readonly<{
  well: string;
  line: string;
  ice: string;
  soft: string;
  dim: string;
  lilac: string;
  amber: string;
  mint: string;
  flare: string;
  ground: string;
  displayFont: string;
  uiFont: string;
}>;

export const DEFAULT_REPLAY_THEME: ReplayTheme = {
  well: '#0a0814',
  line: 'rgba(238, 241, 255, 0.08)',
  ice: '#eef1ff',
  soft: '#b8b9c9',
  dim: '#9899a6',
  lilac: '#c9a2ff',
  amber: '#ffb23f',
  mint: '#14f195',
  flare: '#ff4b3a',
  ground: '#07060d',
  displayFont: "system-ui, -apple-system, 'Segoe UI', sans-serif",
  uiFont: "system-ui, -apple-system, 'Segoe UI', sans-serif",
};

export function readReplayTheme(el: HTMLElement | null): ReplayTheme {
  if (!el || typeof window === 'undefined') return DEFAULT_REPLAY_THEME;
  const style = getComputedStyle(el);
  const pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    well: pick('--well', DEFAULT_REPLAY_THEME.well),
    line: pick('--line', DEFAULT_REPLAY_THEME.line),
    ice: pick('--ice', DEFAULT_REPLAY_THEME.ice),
    soft: pick('--soft', DEFAULT_REPLAY_THEME.soft),
    dim: pick('--dim', DEFAULT_REPLAY_THEME.dim),
    lilac: pick('--lilac', DEFAULT_REPLAY_THEME.lilac),
    amber: pick('--amber', DEFAULT_REPLAY_THEME.amber),
    mint: pick('--mint', DEFAULT_REPLAY_THEME.mint),
    flare: pick('--flare', DEFAULT_REPLAY_THEME.flare),
    ground: pick('--ground', DEFAULT_REPLAY_THEME.ground),
    displayFont: pick('--display', DEFAULT_REPLAY_THEME.displayFont),
    uiFont: pick('--ui', DEFAULT_REPLAY_THEME.uiFont),
  };
}

export type LevelBadge = Readonly<{
  key: string;
  priceUsd: number;
  text: string;
  color: string;
  dashed: boolean;
}>;

/** Spreads badge Y coordinates apart by at least `minGap` so adjacent price tags never overlap. */
export function resolveBadgePositions(ys: readonly number[], minY: number, maxY: number, minGap: number): number[] {
  if (ys.length <= 1) return ys.map((y) => Math.min(maxY, Math.max(minY, y)));
  const indexed = ys.map((y, idx) => ({ idx, y: Math.min(maxY, Math.max(minY, y)) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < indexed.length; i += 1) {
    if (indexed[i].y - indexed[i - 1].y < minGap) {
      indexed[i].y = indexed[i - 1].y + minGap;
    }
  }
  if (indexed[indexed.length - 1].y > maxY) {
    indexed[indexed.length - 1].y = maxY;
    for (let i = indexed.length - 2; i >= 0; i -= 1) {
      if (indexed[i + 1].y - indexed[i].y < minGap) {
        indexed[i].y = Math.max(minY, indexed[i + 1].y - minGap);
      }
    }
  }
  const out = new Array<number>(ys.length);
  for (const item of indexed) out[item.idx] = item.y;
  return out;
}

export type DrawReplayArgs = Readonly<{
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  model: ReplayModel;
  frame: ReplayFrame;
  theme: ReplayTheme;
  formatPrice: (price: number) => string;
  tags: Readonly<{ entry: string; exit: string; stop: string; target: string }>;
}>;

export function drawReplayStage(args: DrawReplayArgs): void {
  const { ctx, width: W, height: H, model, frame, theme, formatPrice, tags } = args;
  if (W <= 0 || H <= 0) return;

  ctx.save();
  ctx.fillStyle = theme.well;
  ctx.fillRect(0, 0, W, H);

  /* Reserve right gutter for price tags when wide enough. */
  const gutterW = W >= 300 ? Math.min(108, Math.round(W * 0.24)) : 0;
  const plotLeft = 8;
  const plotRight = Math.max(plotLeft + 40, W - gutterW - 6);
  const plotW = plotRight - plotLeft;
  const padY = 12;
  const plotH = Math.max(24, H - padY * 2);

  const xOf = (ratio: number) => plotLeft + ratio * plotW;
  const yOf = (price: number) => padY + ((model.highUsd - price) / (model.highUsd - model.lowUsd || 1)) * plotH;

  /* Subtle horizontal reference grid. */
  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 1;
  for (const frac of [0.25, 0.5, 0.75]) {
    const gy = Math.round(padY + plotH * frac) + 0.5;
    ctx.beginPath();
    ctx.moveTo(plotLeft, gy);
    ctx.lineTo(plotRight, gy);
    ctx.stroke();
  }

  /* Shaded trade duration band. */
  if (frame.span) {
    const sx0 = xOf(frame.span.fromX);
    const sx1 = Math.max(sx0 + 2, xOf(frame.span.toX));
    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = theme.lilac;
    ctx.fillRect(sx0, 0, sx1 - sx0, H);
    ctx.restore();
  }

  /* Ghost outline of full candle range during active playback so the stage feels anchored from the first frame. */
  if (frame.u < 0.999 && model.bars.length > 1) {
    const total = model.bars.length;
    ctx.save();
    ctx.globalAlpha = 0.1;
    ctx.strokeStyle = theme.dim;
    ctx.lineWidth = 1;
    for (let i = 0; i < total; i += 1) {
      const bar = model.bars[i];
      const cx = xOf((i + 0.5) / total);
      ctx.beginPath();
      ctx.moveTo(cx, yOf(bar.h));
      ctx.lineTo(cx, yOf(bar.l));
      ctx.stroke();
    }
    ctx.restore();
  }

  /* Candlesticks up to playhead. */
  for (const candle of frame.candles) {
    const up = candle.c >= candle.o;
    const color = up ? theme.mint : theme.flare;
    const alpha = candle.state === 'before' || candle.state === 'after' ? 0.36 : 0.9;
    const cx = xOf(candle.x);
    const bw = Math.max(2, candle.w * plotW);
    const yOpen = yOf(candle.o);
    const yClose = yOf(candle.c);
    const top = Math.min(yOpen, yClose);
    const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, yOf(candle.h));
    ctx.lineTo(cx, yOf(candle.l));
    ctx.stroke();
    ctx.fillRect(cx - bw / 2, top, bw, bodyH);
    ctx.restore();
  }

  /* Level lines: Stop, Target, Entry, Exit. */
  const levels: LevelBadge[] = [];
  if (model.stopPriceUsd !== null) {
    levels.push({
      key: 'stop',
      priceUsd: model.stopPriceUsd,
      text: `${tags.stop} ${formatPrice(model.stopPriceUsd)}`,
      color: theme.flare,
      dashed: true,
    });
  }
  if (model.targetPriceUsd !== null) {
    levels.push({
      key: 'target',
      priceUsd: model.targetPriceUsd,
      text: `${tags.target} ${formatPrice(model.targetPriceUsd)}`,
      color: theme.mint,
      dashed: true,
    });
  }
  if (model.entryPriceUsd !== null && frame.phase !== 'before') {
    levels.push({
      key: 'entry',
      priceUsd: model.entryPriceUsd,
      text: `${tags.entry} ${formatPrice(model.entryPriceUsd)}`,
      color: theme.soft,
      dashed: false,
    });
  }
  if (model.exitPriceUsd !== null && frame.phase === 'closed') {
    const won = model.trip.netUsd >= 0;
    levels.push({
      key: 'exit',
      priceUsd: model.exitPriceUsd,
      text: `${tags.exit} ${formatPrice(model.exitPriceUsd)}`,
      color: won ? theme.mint : theme.lilac,
      dashed: false,
    });
  }

  for (const level of levels) {
    const ly = Math.round(yOf(level.priceUsd)) + 0.5;
    ctx.save();
    ctx.strokeStyle = level.color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = level.key === 'entry' ? 0.72 : 0.88;
    if (level.dashed) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(plotLeft, ly);
    ctx.lineTo(plotRight, ly);
    ctx.stroke();
    ctx.restore();
  }

  /* Directional fill markers + pulse halo. */
  for (const mark of frame.fills) {
    if (!mark.reached) continue;
    const fx = xOf(mark.x);
    const fy = yOf(mark.priceUsd);
    const buy = mark.fill.units > 0;
    const color = buy ? theme.mint : theme.flare;

    if (mark.pulse > 0) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = mark.pulse * 0.75;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(fx, fy, 6 + (1 - mark.pulse) * 11, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = theme.ground;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    if (buy) {
      ctx.moveTo(fx, fy - 2);
      ctx.lineTo(fx - 5.5, fy + 8);
      ctx.lineTo(fx + 5.5, fy + 8);
    } else {
      ctx.moveTo(fx, fy + 2);
      ctx.lineTo(fx - 5.5, fy - 8);
      ctx.lineTo(fx + 5.5, fy - 8);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /* Live playhead line & glowing price dot while replaying. */
  if (frame.u < 0.999) {
    const px = xOf(frame.playheadX);
    const py = yOf(frame.priceUsd);
    const dotColor = frame.phase === 'before' ? theme.ice : frame.runningUsd >= 0 ? theme.mint : theme.flare;

    ctx.save();
    ctx.strokeStyle = theme.lilac;
    ctx.globalAlpha = 0.4;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, H);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.fillStyle = dotColor;
    ctx.beginPath();
    ctx.arc(px, py, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /* Right-gutter price tags with vertical collision avoidance. */
  if (gutterW > 0 && levels.length > 0) {
    const rawYs = levels.map((lvl) => yOf(lvl.priceUsd));
    const badgeYs = resolveBadgePositions(rawYs, 11, H - 11, 18);
    ctx.save();
    ctx.font = `600 10px ${theme.displayFont}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let i = 0; i < levels.length; i += 1) {
      const lvl = levels[i];
      const by = badgeYs[i];
      ctx.fillStyle = lvl.color;
      ctx.fillText(lvl.text, plotRight + 6, by, gutterW - 8);
    }
    ctx.restore();
  }

  ctx.restore();
}
