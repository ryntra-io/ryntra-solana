/**
 * Deterministic, seek-safe replay model of one trade on Phoenix (`Trip`), built from the same market bars as `excursionOf`
 * and the trade's own fills.
 *
 * Given any normalized progress `u` in `[0, 1]`, `replayFrameAt(model, u)` computes the exact picture of that moment:
 * the candles already formed and the candle forming right now, the fills reached so far (with a brief pulse as each fill
 * is crossed), the standing size and average entry, and the running result in dollars, per cent and risk units (`R`).
 *
 * Both the interactive player on the trade card and the 720 × 1280 MP4 clip recorder draw from this single model, so
 * scrubbing, speed changes and video frames agree at every instant, and at `u = 1` a closed trade settles to the exact
 * `trip.netUsd` and `trip.returnPct` of the journal.
 *
 * Pure: no DOM, no network, no clock unless `now` is omitted.
 */

import { resultOnRisk, riskOf } from "./review.ts";
import type { Trip, TripFill } from "./trips.ts";

export type ReplayBar = Readonly<{ t: number; o: number; h: number; l: number; c: number }>;

export type ReplayOptions = Readonly<{
  /** Optional planned stop when Phoenix's order history has none on the trade. */
  stopPriceUsd?: number | null;
  /** Optional target price line when the entry carried a plan. */
  targetPriceUsd?: number | null;
  /** Optional planned dollar risk when Phoenix's order history has no stop price on the trade. */
  plannedRiskUsd?: number | null;
  /** Reference time for an open position (`Date.now()` when omitted). */
  now?: number;
}>;

export type ReplayKnot = Readonly<{
  u: number;
  at: number;
  priceUsd: number;
  mfeUsd: number;
  maeUsd: number;
  mfePct: number;
}>;

export type ReplayModel = Readonly<{
  trip: Trip;
  sortedFills: readonly TripFill[];
  bars: readonly ReplayBar[];
  barMs: number;
  startAt: number;
  endAt: number;
  openedAt: number;
  closedAt: number | null;
  /** Normalized progress `[0, 1]` where the trade opens and (when closed) where it closes. */
  openU: number;
  closeU: number;
  entryPriceUsd: number | null;
  exitPriceUsd: number | null;
  stopPriceUsd: number | null;
  targetPriceUsd: number | null;
  riskUsd: number | null;
  finalR: number | null;
  /** Vertical price domain including padding, always `highUsd > lowUsd > 0`. */
  lowUsd: number;
  highUsd: number;
  knots: readonly ReplayKnot[];
}>;

export type ReplayCandleState = "before" | "during" | "forming" | "after";

export type ReplayCandle = Readonly<{
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Horizontal center in `[0, 1]`. */
  x: number;
  /** Horizontal body width in `[0, 1]`. */
  w: number;
  state: ReplayCandleState;
}>;

export type ReplayFillMark = Readonly<{
  fill: TripFill;
  index: number;
  /** Horizontal position in `[0, 1]`. */
  x: number;
  priceUsd: number;
  reached: boolean;
  /** `0..1` highlight right after the playhead crosses this fill. */
  pulse: number;
}>;

export type ReplayPhase = "before" | "open" | "closed";

export type ReplayFrame = Readonly<{
  u: number;
  at: number;
  phase: ReplayPhase;
  priceUsd: number;
  /** Playhead horizontal coordinate in `[0, 1]`. */
  playheadX: number;
  /** Span of the trade `[openX, activeEndX]` in `[0, 1]`, null before entry. */
  span: Readonly<{ fromX: number; toX: number }> | null;
  candles: readonly ReplayCandle[];
  fills: readonly ReplayFillMark[];
  standingUnits: number;
  avgEntryUsd: number | null;
  runningUsd: number;
  runningPct: number | null;
  runningR: number | null;
  mfeUsd: number;
  maeUsd: number;
  mfePct: number;
}>;

const PRE_BARS_MAX = 10;
const POST_BARS_MAX = 4;
const TOTAL_BARS_MAX = 140;

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v);

/** Valid finite positive candle bars, sorted oldest first and deduplicated by open timestamp. */
function cleanBars(bars: readonly ReplayBar[]): ReplayBar[] {
  const valid = bars.filter(
    (b) => Number.isFinite(b.t) && Number.isFinite(b.o) && Number.isFinite(b.h) && Number.isFinite(b.l) && Number.isFinite(b.c) && b.h > 0 && b.l > 0 && b.o > 0 && b.c > 0,
  );
  valid.sort((a, b) => a.t - b.t);
  const out: ReplayBar[] = [];
  for (const bar of valid) {
    const high = Math.max(bar.o, bar.h, bar.l, bar.c);
    const low = Math.min(bar.o, bar.h, bar.l, bar.c);
    const fixed: ReplayBar = { t: bar.t, o: bar.o, h: high, l: low, c: bar.c };
    if (out.length && out[out.length - 1].t === fixed.t) out[out.length - 1] = fixed;
    else out.push(fixed);
  }
  return out;
}

/** Fallback bars built from the fills themselves when the candles endpoint returned no bars over the trade. */
function syntheticBarsFromFills(trip: Trip, endAt: number): Readonly<{ bars: ReplayBar[]; barMs: number }> {
  const fills = [...trip.fills].filter((f) => Number.isFinite(f.priceUsd) && f.priceUsd > 0).sort((a, b) => a.at - b.at);
  const span = Math.max(60_000, endAt - trip.openedAt);
  const steps = Math.max(12, Math.min(36, fills.length * 4));
  const barMs = Math.max(1_000, Math.round(span / steps));
  const firstPrice = fills[0]?.priceUsd ?? trip.entryPriceUsd ?? 1;
  const lastPrice = fills[fills.length - 1]?.priceUsd ?? trip.exitPriceUsd ?? firstPrice;

  const points: { at: number; price: number }[] = [
    { at: trip.openedAt - barMs * 3, price: firstPrice },
    ...fills.map((f) => ({ at: f.at, price: f.priceUsd })),
  ];
  if (trip.closedAt === null && endAt > points[points.length - 1].at) {
    points.push({ at: endAt, price: lastPrice });
  } else {
    points.push({ at: (trip.closedAt ?? endAt) + barMs * 2, price: lastPrice });
  }

  const priceAt = (t: number): number => {
    if (t <= points[0].at) return points[0].price;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      if (t <= b.at) {
        const dt = b.at - a.at;
        const k = dt > 0 ? (t - a.at) / dt : 1;
        return a.price + (b.price - a.price) * k;
      }
    }
    return points[points.length - 1].price;
  };

  const tStart = points[0].at;
  const tEnd = points[points.length - 1].at;
  const bars: ReplayBar[] = [];
  for (let t = tStart; t <= tEnd; t += barMs) {
    const o = priceAt(t);
    const c = priceAt(t + barMs);
    let h = Math.max(o, c);
    let l = Math.min(o, c);
    for (const fill of fills) {
      if (fill.at >= t && fill.at <= t + barMs) {
        h = Math.max(h, fill.priceUsd);
        l = Math.min(l, fill.priceUsd);
      }
    }
    bars.push({ t, o, h, l, c });
  }
  return { bars, barMs };
}

/** Downsamples a long bar array into `maxCount` merged OHLC bars so ultra-long trades stay crisp and fast. */
function compactBars(bars: readonly ReplayBar[], barMs: number, maxCount: number): Readonly<{ bars: ReplayBar[]; barMs: number }> {
  if (bars.length <= maxCount) return { bars: [...bars], barMs };
  const groupSize = Math.ceil(bars.length / maxCount);
  const merged: ReplayBar[] = [];
  for (let i = 0; i < bars.length; i += groupSize) {
    const chunk = bars.slice(i, i + groupSize);
    const o = chunk[0].o;
    const c = chunk[chunk.length - 1].c;
    let h = chunk[0].h;
    let l = chunk[0].l;
    for (const bar of chunk) {
      if (bar.h > h) h = bar.h;
      if (bar.l < l) l = bar.l;
    }
    merged.push({ t: chunk[0].t, o, h, l, c });
  }
  return { bars: merged, barMs: barMs * groupSize };
}

/** Selects context bars before entry, all bars across the trade, and a short tail after exit. */
function windowBars(raw: readonly ReplayBar[], rawBarMs: number, trip: Trip, endAt: number): Readonly<{ bars: ReplayBar[]; barMs: number }> {
  const cleaned = cleanBars(raw);
  const during = cleaned.filter((b) => b.t + rawBarMs > trip.openedAt && b.t <= endAt);
  if (during.length === 0) return syntheticBarsFromFills(trip, endAt);
  const before = cleaned.filter((b) => b.t + rawBarMs <= trip.openedAt).slice(-PRE_BARS_MAX);
  const after = trip.closedAt !== null ? cleaned.filter((b) => b.t > endAt).slice(0, POST_BARS_MAX) : [];
  return compactBars([...before, ...during, ...after], rawBarMs, TOTAL_BARS_MAX);
}

/** Builds a smooth, monotonic sequence of `(at, priceUsd)` waypoints across bars and exact fills, then assigns `u ∈ [0, 1]`. */
function buildKnots(
  bars: readonly ReplayBar[],
  barMs: number,
  trip: Trip,
  sortedFills: readonly TripFill[],
  endAt: number,
): Readonly<{ knots: ReplayKnot[]; openU: number; closeU: number }> {
  const fills = sortedFills;
  const rawPoints: { at: number; priceUsd: number; fixed?: boolean }[] = [];
  const pushPoint = (at: number, priceUsd: number, fixed = false) => {
    if (!Number.isFinite(at) || !Number.isFinite(priceUsd) || !(priceUsd > 0)) return;
    rawPoints.push({ at, priceUsd, fixed });
  };

  for (const bar of bars) {
    const t0 = bar.t;
    const t1 = bar.t + barMs;
    const insideFills = fills.filter((f) => f.at >= t0 && f.at < t1);
    pushPoint(t0, bar.o);

    if (insideFills.length > 0) {
      for (const fill of insideFills) {
        pushPoint(fill.at, fill.priceUsd, true);
      }
      /* Still visit the bar's extremes if they extend past the fills and the trade stood across the whole bar. */
      const wholeBarOpen = t0 >= trip.openedAt && t1 <= endAt;
      if (wholeBarOpen) {
        const up = bar.c >= bar.o;
        const firstExt = up ? bar.l : bar.h;
        const secondExt = up ? bar.h : bar.l;
        const lastFillAt = insideFills[insideFills.length - 1].at;
        const room = t1 - lastFillAt;
        if (room > 6) {
          pushPoint(lastFillAt + Math.round(room * 0.35), firstExt);
          pushPoint(lastFillAt + Math.round(room * 0.7), secondExt);
        }
      }
    } else {
      const up = bar.c >= bar.o;
      pushPoint(t0 + Math.round(barMs * 0.33), up ? bar.l : bar.h);
      pushPoint(t0 + Math.round(barMs * 0.68), up ? bar.h : bar.l);
    }
    /* Do not place a synthetic `t1 - 1` point on top of a fill sitting on `[t1 - 2, t1]`. */
    const nearBoundaryFill = fills.some((f) => Math.abs(f.at - t1) <= 2);
    if (!nearBoundaryFill) {
      pushPoint(t1 - 1, bar.c);
    }
  }

  /* Guarantee every fill (especially `openedAt` and `closedAt` on bar boundaries) has its exact timestamp preserved. */
  for (const fill of fills) {
    if (!rawPoints.some((p) => p.fixed && p.at === fill.at && Math.abs(p.priceUsd - fill.priceUsd) < 1e-9)) {
      pushPoint(fill.at, fill.priceUsd, true);
    }
  }
  if (trip.closedAt !== null) {
    const closePrice = trip.exitPriceUsd ?? fills[fills.length - 1]?.priceUsd ?? trip.entryPriceUsd ?? 1;
    if (!rawPoints.some((p) => p.at >= (trip.closedAt as number))) {
      pushPoint(trip.closedAt, closePrice, true);
    }
  }

  rawPoints.sort((a, b) => a.at - b.at || (a.fixed === b.fixed ? 0 : a.fixed ? -1 : 1));
  const deduped: { at: number; priceUsd: number; fixed?: boolean }[] = [];
  for (const pt of rawPoints) {
    const prev = deduped[deduped.length - 1];
    if (!prev) {
      deduped.push(pt);
      continue;
    }
    if (pt.at > prev.at) {
      deduped.push(pt);
    } else if (pt.fixed && !prev.fixed) {
      /* Replace synthetic bar waypoint at the same millisecond with the exact fill. */
      deduped[deduped.length - 1] = pt;
    } else if (pt.fixed && prev.fixed) {
      /* Multiple fills in the exact same millisecond: advance by 1ms only if needed while keeping >= fill.at. */
      deduped.push({ at: prev.at + 1, priceUsd: pt.priceUsd, fixed: true });
    }
  }

  if (deduped.length < 2) {
    const p0 = trip.entryPriceUsd ?? 1;
    const p1 = trip.exitPriceUsd ?? p0;
    return {
      knots: [
        { u: 0, at: trip.openedAt, priceUsd: p0, mfeUsd: 0, maeUsd: 0, mfePct: 0 },
        { u: 1, at: Math.max(trip.openedAt + 1, endAt), priceUsd: p1, mfeUsd: 0, maeUsd: 0, mfePct: 0 },
      ],
      openU: 0,
      closeU: 1,
    };
  }

  /* Map time into replay progress `u` in three human-paced segments:
     1) pre-entry context (`0 .. openU`, ~14% when pre-bars exist),
     2) active trade (`openU .. closeU`, ~76–86% of playback so even a quick scalp gets full screen time),
     3) post-exit tail (`closeU .. 1`, ~10% when post-bars exist). */
  const tMin = deduped[0].at;
  const tMax = deduped[deduped.length - 1].at;
  const openAt = Math.min(Math.max(trip.openedAt, tMin), tMax);
  const closeAt = Math.min(Math.max(endAt, openAt + 1), tMax);

  const hasPre = openAt > tMin + 2;
  const hasPost = trip.closedAt !== null && tMax > closeAt + 2;
  const openU = hasPre ? 0.14 : 0;
  const closeU = hasPost ? 0.9 : 1;

  const uOfAt = (at: number): number => {
    if (at <= openAt) {
      if (!hasPre || openAt <= tMin) return 0;
      return openU * ((at - tMin) / (openAt - tMin));
    }
    if (at <= closeAt) {
      const span = Math.max(1, closeAt - openAt);
      return openU + (closeU - openU) * ((at - openAt) / span);
    }
    if (!hasPost || tMax <= closeAt) return 1;
    return closeU + (1 - closeU) * ((at - closeAt) / (tMax - closeAt));
  };

  const knots: ReplayKnot[] = deduped.map((pt, idx) => ({
    u: idx === 0 ? 0 : idx === deduped.length - 1 ? 1 : clamp01(uOfAt(pt.at)),
    at: pt.at,
    priceUsd: pt.priceUsd,
    mfeUsd: 0,
    maeUsd: 0,
    mfePct: 0,
  }));

  for (let i = 1; i < knots.length - 1; i += 1) {
    if (knots[i].u < knots[i - 1].u) knots[i] = { ...knots[i], u: knots[i - 1].u };
  }

  return { knots, openU, closeU };
}

/** Builds a seekable `ReplayModel` for one trade. */
export function buildReplay(trip: Trip, rawBars: readonly ReplayBar[], rawBarMs: number, options: ReplayOptions = {}): ReplayModel {
  const now = options.now ?? Date.now();
  const endAt = trip.closedAt ?? Math.max(now, trip.openedAt + 60_000);
  const safeBarMs = Number.isFinite(rawBarMs) && rawBarMs > 0 ? rawBarMs : 60_000;
  const { bars, barMs } = windowBars(rawBars, safeBarMs, trip, endAt);

  const stopPriceUsd = trip.stopPriceUsd ?? (options.stopPriceUsd && options.stopPriceUsd > 0 ? options.stopPriceUsd : null);
  const targetPriceUsd = options.targetPriceUsd && options.targetPriceUsd > 0 ? options.targetPriceUsd : null;

  const stopRisk = riskOf({ side: trip.side, peakUnits: trip.peakUnits, entryPriceUsd: trip.entryPriceUsd, stopPriceUsd });
  const plannedRisk = options.plannedRiskUsd && Number.isFinite(options.plannedRiskUsd) && options.plannedRiskUsd > 0 ? options.plannedRiskUsd : null;
  const riskUsd = stopRisk ?? plannedRisk;
  const finalR =
    trip.closedAt !== null
      ? resultOnRisk({ side: trip.side, peakUnits: trip.peakUnits, entryPriceUsd: trip.entryPriceUsd, stopPriceUsd, netUsd: trip.netUsd }) ??
        (riskUsd !== null && riskUsd > 0 ? trip.netUsd / riskUsd : null)
      : null;

  let high = Number.NEGATIVE_INFINITY;
  let low = Number.POSITIVE_INFINITY;
  const see = (p: number | null | undefined) => {
    if (typeof p === "number" && Number.isFinite(p) && p > 0) {
      if (p > high) high = p;
      if (p < low) low = p;
    }
  };
  for (const bar of bars) {
    see(bar.h);
    see(bar.l);
  }
  for (const fill of trip.fills) see(fill.priceUsd);
  see(trip.entryPriceUsd);
  see(trip.exitPriceUsd);
  see(stopPriceUsd);
  see(targetPriceUsd);
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    high = 1.05;
    low = 0.95;
  }
  const pad = (high - low) * 0.1 || high * 0.012 || 0.01;
  const highUsd = high + pad;
  const lowUsd = Math.max(high * 1e-6, low - pad);

  const sortedFills = [...trip.fills].sort((a, b) => a.at - b.at);
  const startAt = Math.min(bars[0].t, trip.openedAt);
  const lastBarEnd = bars[bars.length - 1].t + barMs;
  const totalEndAt = Math.max(lastBarEnd, endAt);
  const { knots: baseKnots, openU, closeU } = buildKnots(bars, barMs, trip, sortedFills, endAt);

  const baseModel: ReplayModel = {
    trip,
    sortedFills,
    bars,
    barMs,
    startAt,
    endAt: totalEndAt,
    openedAt: trip.openedAt,
    closedAt: trip.closedAt,
    openU,
    closeU,
    entryPriceUsd: trip.entryPriceUsd,
    exitPriceUsd: trip.exitPriceUsd,
    stopPriceUsd,
    targetPriceUsd,
    riskUsd,
    finalR,
    lowUsd,
    highUsd,
    knots: baseKnots,
  };

  /* Precompute cumulative excursion (`mfeUsd`, `maeUsd`, `mfePct`) once across `knots` so `replayFrameAt` runs in O(log K). */
  let runMfeUsd = 0;
  let runMaeUsd = 0;
  let runMfePct = 0;
  const closeCap = trip.closedAt ?? totalEndAt;
  const knots: ReplayKnot[] = baseKnots.map((knot) => {
    if (knot.at >= trip.openedAt && knot.at <= closeCap) {
      const s = standingAt(baseModel, knot.at, knot.priceUsd, false);
      if (s.runningUsd > runMfeUsd) runMfeUsd = s.runningUsd;
      if (s.runningUsd < runMaeUsd) runMaeUsd = s.runningUsd;
      if (s.runningPct !== null && s.runningPct > runMfePct) runMfePct = s.runningPct;
    }
    return {
      ...knot,
      mfeUsd: runMfeUsd,
      maeUsd: runMaeUsd,
      mfePct: runMfePct,
    };
  });

  return { ...baseModel, knots };
}

function interpolateKnot(
  knots: readonly ReplayKnot[],
  u: number,
): Readonly<{ at: number; priceUsd: number; loIndex: number }> {
  if (u <= 0) return { at: knots[0].at, priceUsd: knots[0].priceUsd, loIndex: 0 };
  if (u >= 1) {
    const lastIdx = knots.length - 1;
    const last = knots[lastIdx];
    return { at: last.at, priceUsd: last.priceUsd, loIndex: lastIdx };
  }
  let lo = 0;
  let hi = knots.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (knots[mid].u <= u) lo = mid;
    else hi = mid;
  }
  const a = knots[lo];
  const b = knots[hi];
  const du = b.u - a.u;
  const k = du > 1e-9 ? clamp01((u - a.u) / du) : 0;
  return {
    at: a.at + (b.at - a.at) * k,
    priceUsd: a.priceUsd + (b.priceUsd - a.priceUsd) * k,
    loIndex: lo,
  };
}

/** Maps any timestamp `moment` onto the candle slot coordinate `[0, 1]`, staying aligned even when Phoenix skips empty bars. */
function barSlotX(bars: readonly ReplayBar[], barMs: number, stepX: number, moment: number): number {
  const n = bars.length;
  if (n === 0) return 0.5;
  if (moment < bars[0].t) {
    const fracBefore = Math.min(0.5, (bars[0].t - moment) / Math.max(1, barMs));
    return clamp01((0.5 - fracBefore) * stepX);
  }
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].t <= moment) lo = mid;
    else hi = mid - 1;
  }
  const barStart = bars[lo].t;
  const barEnd = barStart + barMs;
  if (moment <= barEnd || lo === n - 1) {
    return clamp01((lo + 0.5) * stepX);
  }
  /* Moment sits inside an empty candle gap between `barEnd` and `bars[lo + 1].t`: place on the seam between the two slots. */
  return clamp01((lo + 1) * stepX);
}

/** Evaluates the exact standing position and running net result at `(at, priceUsd)`. */
function standingAt(
  model: ReplayModel,
  at: number,
  priceUsd: number,
  forceSettled: boolean,
): Readonly<{ units: number; avgEntryUsd: number | null; runningUsd: number; runningPct: number | null }> {
  const { trip, sortedFills } = model;
  if (!forceSettled && at < trip.openedAt) {
    return { units: 0, avgEntryUsd: null, runningUsd: 0, runningPct: null };
  }
  if (trip.closedAt !== null && (forceSettled || at >= trip.closedAt)) {
    return {
      units: 0,
      avgEntryUsd: trip.entryPriceUsd,
      runningUsd: trip.netUsd,
      runningPct: trip.returnPct,
    };
  }

  const way = trip.side === "long" ? 1 : -1;
  let units = 0;
  let avgEntry = 0;
  let boughtValue = 0;
  let realizedGross = 0;
  let fees = 0;

  for (const fill of sortedFills) {
    if (fill.at > at) break;
    const size = Math.abs(fill.units);
    const into = way > 0 ? fill.units > 0 : fill.units < 0;
    if (into) {
      const nextUnits = units + size;
      avgEntry = nextUnits > 0 ? (avgEntry * units + fill.priceUsd * size) / nextUnits : 0;
      units = nextUnits;
      boughtValue += size * fill.priceUsd;
    } else {
      const out = Math.min(size, units);
      units = Math.max(0, units - out);
    }
    realizedGross += fill.realizedUsd;
    fees += fill.feeUsd;
  }

  const tradeSpan = Math.max(1, (trip.closedAt ?? model.endAt) - trip.openedAt);
  const fundingShare = clamp01((at - trip.openedAt) / tradeSpan);
  const fundingSoFar = trip.fundingUsd * fundingShare;
  const unrealized = units > 0 && avgEntry > 0 ? way * (priceUsd - avgEntry) * units : 0;
  const runningUsd = realizedGross - fees + fundingSoFar + unrealized;
  const baseNotional = boughtValue > 0 ? boughtValue : trip.entryNotionalUsd;
  const runningPct = baseNotional > 0 ? (runningUsd / baseNotional) * 100 : null;
  return {
    units,
    avgEntryUsd: avgEntry > 0 ? avgEntry : trip.entryPriceUsd,
    runningUsd,
    runningPct,
  };
}

/** Deterministic frame of the trade replay at progress `u` in `[0, 1]`. */
export function replayFrameAt(model: ReplayModel, rawU: number): ReplayFrame {
  const u = clamp01(Number.isFinite(rawU) ? rawU : 0);
  const { at: rawAt, priceUsd: rawPriceUsd, loIndex } = interpolateKnot(model.knots, u);
  const { trip, sortedFills, bars, barMs } = model;

  const settledClose = trip.closedAt !== null && (rawAt >= trip.closedAt || u >= model.closeU - 1e-9);
  const at = settledClose && rawAt < (trip.closedAt as number) ? (trip.closedAt as number) : rawAt;
  const priceUsd = settledClose && u >= 1 - 1e-9 && trip.exitPriceUsd !== null && ! (model.closeU < 1) ? trip.exitPriceUsd : rawPriceUsd;

  const phase: ReplayPhase = settledClose ? "closed" : at < trip.openedAt ? "before" : "open";
  const count = Math.max(1, bars.length);
  const stepX = 1 / count;
  const bodyW = Math.max(0.004, stepX * 0.68);
  const timeToX = (moment: number): number => barSlotX(bars, barMs, stepX, moment);

  const candles: ReplayCandle[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const t0 = bar.t;
    const t1 = bar.t + barMs;
    if (t0 > at) continue;
    const cx = (i + 0.5) * stepX;
    if (at < t1 && u < 1 && !(settledClose && t1 <= (trip.closedAt as number))) {
      /* Currently forming candle: open is `bar.o`, close is current `priceUsd`, wick spans visited knots in `[t0, at]`. */
      let h = Math.max(bar.o, priceUsd);
      let l = Math.min(bar.o, priceUsd);
      for (let k = 0; k <= loIndex; k += 1) {
        const knot = model.knots[k];
        if (knot.at >= t0 && knot.at <= at) {
          if (knot.priceUsd > h) h = knot.priceUsd;
          if (knot.priceUsd < l) l = knot.priceUsd;
        }
      }
      h = Math.min(bar.h, h);
      l = Math.max(bar.l, l);
      if (priceUsd > h) h = priceUsd;
      if (priceUsd < l) l = priceUsd;
      candles.push({ t: t0, o: bar.o, h, l, c: priceUsd, x: cx, w: bodyW, state: "forming" });
    } else {
      const beforeOpen = t1 <= trip.openedAt;
      const afterClose = trip.closedAt !== null && t0 >= trip.closedAt;
      const state: ReplayCandleState = beforeOpen ? "before" : afterClose ? "after" : "during";
      candles.push({ t: t0, o: bar.o, h: bar.h, l: bar.l, c: bar.c, x: cx, w: bodyW, state });
    }
  }

  const pulseWindowU = 0.06;
  const fills: ReplayFillMark[] = sortedFills.map((fill, index) => {
    const reached = settledClose || at >= fill.at;
    let fillU = model.openU;
    if (trip.closedAt !== null && trip.closedAt > trip.openedAt) {
      fillU = model.openU + (model.closeU - model.openU) * clamp01((fill.at - trip.openedAt) / (trip.closedAt - trip.openedAt));
    }
    const sinceFill = u - fillU;
    const pulse = reached && sinceFill >= 0 && sinceFill <= pulseWindowU ? 1 - sinceFill / pulseWindowU : 0;
    return {
      fill,
      index,
      x: timeToX(fill.at),
      priceUsd: fill.priceUsd,
      reached,
      pulse,
    };
  });

  const standing = standingAt(model, at, priceUsd, settledClose);
  const runningR =
    phase === "closed" && model.finalR !== null
      ? model.finalR
      : model.riskUsd !== null && model.riskUsd > 0
        ? standing.runningUsd / model.riskUsd
        : null;

  let mfeUsd = 0;
  let maeUsd = 0;
  let mfePct = 0;
  if (at >= trip.openedAt) {
    const prevKnot = model.knots[loIndex];
    mfeUsd = prevKnot.mfeUsd;
    maeUsd = prevKnot.maeUsd;
    mfePct = prevKnot.mfePct;
    if (standing.runningUsd > mfeUsd) mfeUsd = standing.runningUsd;
    if (standing.runningUsd < maeUsd) maeUsd = standing.runningUsd;
    if (standing.runningPct !== null && standing.runningPct > mfePct) mfePct = standing.runningPct;
  }

  const playheadX = candles.length > 0 ? candles[candles.length - 1].x : timeToX(at);
  const openX = timeToX(trip.openedAt);
  const endTradeAt = trip.closedAt !== null ? Math.min(at, trip.closedAt) : at;
  const span = at >= trip.openedAt ? { fromX: openX, toX: Math.max(openX, timeToX(endTradeAt)) } : null;

  return {
    u,
    at,
    phase,
    priceUsd,
    playheadX,
    span,
    candles,
    fills,
    standingUnits: standing.units,
    avgEntryUsd: standing.avgEntryUsd,
    runningUsd: standing.runningUsd,
    runningPct: standing.runningPct,
    runningR,
    mfeUsd,
    maeUsd,
    mfePct,
  };
}
