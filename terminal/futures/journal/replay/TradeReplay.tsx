'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang, type Lang } from '@/city/lib/i18n/lang';
import { buildReplay, replayFrameAt, type ReplayBar, type ReplayModel } from '@/lib/futures-journal/replay';
import type { Trip } from '@/lib/futures-journal/trips';
import { Icon, Panel, Quiet, Tabs, cx, scaleOf } from '@/terminal/ui';
import { amountText, dollars, percentText, perpPrice } from '../../figures';
import { drawReplayStage, readReplayTheme } from './canvas';
import { REPLAY } from './words';
import rp from './replay.module.css';

export type ReplayBarsState =
  | Readonly<{ status: 'reading' }>
  | Readonly<{ status: 'failed' }>
  | Readonly<{ status: 'ready'; bars: readonly ReplayBar[]; barMs: number }>;

type Speed = '1' | '2' | '4';
const BASE_DURATION_MS = 12_000;

function rText(value: number, lang: Lang): string {
  const rounded = Math.round(value * 100) / 100;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return digits(`${sign}${Math.abs(rounded).toFixed(2)}R`, lang);
}

function reducedMotionOn(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function TradeReplay({
  trip,
  bars,
  plannedStopUsd = null,
  plannedRiskUsd = null,
  autoPlay = false,
  allowExpand = true,
}: {
  trip: Trip;
  bars: ReplayBarsState;
  plannedStopUsd?: number | null;
  plannedRiskUsd?: number | null;
  autoPlay?: boolean;
  allowExpand?: boolean;
}) {
  const rw = useWords(REPLAY);
  const lang = useLang();
  const [speed, setSpeed] = useState<Speed>('1');
  const initialU = autoPlay && !reducedMotionOn() ? 0.08 : 1;
  const [u, setU] = useState<number>(() => initialU);
  const uRef = useRef<number>(initialU);
  const [playing, setPlaying] = useState<boolean>(() => autoPlay && !reducedMotionOn());
  const [expanded, setExpanded] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const startPlay = autoPlay && !reducedMotionOn();
    const nextU = startPlay ? 0.08 : 1;
    uRef.current = nextU;
    setU(nextU);
    setPlaying(startPlay);
  }, [trip.id, autoPlay]);

  const model: ReplayModel | null = useMemo(() => {
    if (bars.status !== 'ready') return null;
    return buildReplay(trip, bars.bars, bars.barMs, {
      stopPriceUsd: plannedStopUsd,
      plannedRiskUsd,
    });
  }, [bars, trip, plannedStopUsd, plannedRiskUsd]);

  /* Advance `u` smoothly via `requestAnimationFrame` while playing; stop cleanly at `u = 1`. */
  useEffect(() => {
    if (!playing || !model) return;
    if (reducedMotionOn()) {
      uRef.current = 1;
      setU(1);
      setPlaying(false);
      return;
    }
    let raf = 0;
    let last = performance.now();
    const mult = Number(speed);
    const step = (now: number) => {
      const dt = Math.min(100, Math.max(0, now - last));
      last = now;
      const next = uRef.current + (dt * mult) / BASE_DURATION_MS;
      if (next >= 1) {
        uRef.current = 1;
        setU(1);
        setPlaying(false);
        return;
      }
      uRef.current = next;
      setU(next);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, model, speed]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!expanded || !dialog) return;
    if (!dialog.open && typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
      } catch {}
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (dialog.open && typeof dialog.close === 'function') {
        try {
          dialog.close();
        } catch {}
      }
    };
  }, [expanded]);

  const togglePlay = useCallback(() => {
    if (reducedMotionOn()) {
      uRef.current = 1;
      setU(1);
      setPlaying(false);
      return;
    }
    if (uRef.current >= 0.999) {
      uRef.current = 0;
      setU(0);
      setPlaying(true);
      return;
    }
    setPlaying((was) => !was);
  }, []);

  const seekTo = useCallback((nextU: number) => {
    const clamped = Math.min(1, Math.max(0, nextU));
    uRef.current = clamped;
    setPlaying(false);
    setU(clamped);
  }, []);

  if (bars.status === 'reading') {
    return <div className={cx(rp.stage, rp.bone)} aria-busy="true" data-replay-state="reading" />;
  }
  if (bars.status === 'failed' || !model) {
    return (
      <div className={cx(rp.stage, rp.unread)} role="status" data-replay-state="failed">
        <span>{rw.unread}</span>
      </div>
    );
  }

  return (
    <>
      <ReplayView
        model={model}
        u={u}
        playing={playing}
        speed={speed}
        wide={false}
        onTogglePlay={togglePlay}
        onSeek={seekTo}
        onSpeed={setSpeed}
        onExpand={allowExpand ? () => setExpanded(true) : null}
        lang={lang}
      />
      {expanded ? (
        <dialog
          ref={dialogRef}
          className={rp.modalDialog}
          aria-label={`${trip.symbol} · ${rw.replay}`}
          onCancel={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setExpanded(false);
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpanded(false);
          }}
        >
          <Panel pad="l" gap={16} label={rw.replay}>
            <div className={rp.dialogHead}>
              <span className={rp.dialogTitle}>{`${trip.symbol} · ${rw.replay}`}</span>
              <span className={rp.grow} />
              <Quiet size="s" aria-label={rw.closeExpand} onClick={() => setExpanded(false)}>
                <Icon name="close" size="s" />
              </Quiet>
            </div>
            <ReplayView
              model={model}
              u={u}
              playing={playing}
              speed={speed}
              wide
              onTogglePlay={togglePlay}
              onSeek={seekTo}
              onSpeed={setSpeed}
              onExpand={null}
              lang={lang}
            />
          </Panel>
        </dialog>
      ) : null}
    </>
  );
}

function ReplayView({
  model,
  u,
  playing,
  speed,
  wide,
  onTogglePlay,
  onSeek,
  onSpeed,
  onExpand,
  lang,
}: {
  model: ReplayModel;
  u: number;
  playing: boolean;
  speed: Speed;
  wide: boolean;
  onTogglePlay: () => void;
  onSeek: (nextU: number) => void;
  onSpeed: (speed: Speed) => void;
  onExpand: (() => void) | null;
  lang: Lang;
}) {
  const rw = useWords(REPLAY);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const frame = useMemo(() => replayFrameAt(model, u), [model, u]);
  const formatPrice = useCallback((p: number) => perpPrice(p, null, lang), [lang]);
  const tags = useMemo(
    () => ({ entry: rw.tagIn, exit: rw.tagOut, stop: rw.tagStop, target: rw.tagTarget }),
    [rw],
  );

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const rect = stage.getBoundingClientRect();
    const scale = scaleOf(stage);
    const cssW = Math.max(120, Math.round(rect.width / scale));
    const cssH = Math.max(80, Math.round(rect.height / scale));
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const effDpr = Math.min(3, dpr * scale);
    const pxW = Math.round(cssW * effDpr);
    const pxH = Math.round(cssH * effDpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(effDpr, 0, 0, effDpr, 0, 0);
    drawReplayStage({
      ctx,
      width: cssW,
      height: cssH,
      model,
      frame,
      theme: readReplayTheme(stage),
      formatPrice,
      tags,
    });
  }, [model, frame, formatPrice, tags]);

  useEffect(() => {
    paint();
  }, [paint]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => paint());
    ro.observe(stage);
    return () => ro.disconnect();
  }, [paint]);

  const scrubPointer = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    /* Ratio cancels out shell CSS zoom (`--scale`) automatically. */
    onSeek((clientX - rect.left) / rect.width);
  };

  const { trip } = model;
  const phaseLabel =
    frame.phase === 'before'
      ? rw.phaseBefore
      : frame.phase === 'open'
        ? rw.phaseOpen(`${amountText(frame.standingUnits, lang, 4)} ${trip.symbol}`)
        : trip.liquidated
          ? rw.phaseLiquidated
          : trip.stop === 'fired'
            ? rw.phaseStopped
            : rw.phaseClosed;

  const phaseDown = frame.phase === 'closed' && (trip.liquidated || trip.stop === 'fired');
  const timeLabel = dateText(Math.round(frame.at), { hour: '2-digit', minute: '2-digit', second: '2-digit' }, lang);
  const toneClass = frame.phase === 'before' || frame.runningUsd === 0 ? undefined : frame.runningUsd > 0 ? rp.up : rp.down;

  const playWord = playing ? rw.pause : u >= 0.999 ? rw.restart : rw.play;
  const speedItems = useMemo(
    () => [
      { id: '1' as const, label: rw.s1 },
      { id: '2' as const, label: rw.s2 },
      { id: '4' as const, label: rw.s4 },
    ],
    [rw],
  );

  return (
    <div className={rp.wrap} data-replay="" data-replay-phase={frame.phase}>
      <div className={rp.hud}>
        <span className={rp.phaseRow}>
          <span className={rp.phaseBadge} data-tone={phaseDown ? 'down' : undefined}>
            {phaseLabel}
          </span>
          <span className={rp.time}>{timeLabel}</span>
        </span>
        <span className={cx(rp.liveFigs, toneClass)}>
          {frame.phase === 'before' ? (
            <span>{perpPrice(frame.priceUsd, null, lang)}</span>
          ) : (
            <>
              <span>{dollars(frame.runningUsd, lang, true)}</span>
              {frame.runningPct !== null ? <span>{percentText(frame.runningPct, lang, 2, true)}</span> : null}
              {frame.runningR !== null ? <span>{rText(frame.runningR, lang)}</span> : null}
            </>
          )}
        </span>
      </div>

      <div
        ref={stageRef}
        className={cx(rp.stage, wide && rp.stageWide)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          scrubPointer(e.clientX, e.currentTarget);
        }}
        onPointerMove={(e) => {
          if (e.buttons & 1) scrubPointer(e.clientX, e.currentTarget);
        }}
      >
        <canvas ref={canvasRef} className={rp.canvas} role="img" aria-label={rw.canvasLabel(trip.symbol)} />
      </div>

      <div className={rp.controls}>
        <Quiet size="s" className={rp.touchBtn} onClick={onTogglePlay} data-replay-play="">
          {playWord}
        </Quiet>

        <div
          role="slider"
          tabIndex={0}
          aria-label={rw.scrub}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(u * 100)}
          className={rp.scrubber}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            scrubPointer(e.clientX, e.currentTarget);
          }}
          onPointerMove={(e) => {
            if (e.buttons & 1) scrubPointer(e.clientX, e.currentTarget);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              onSeek(u - 0.05);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              onSeek(u + 0.05);
            } else if (e.key === 'Home') {
              e.preventDefault();
              onSeek(0);
            } else if (e.key === 'End') {
              e.preventDefault();
              onSeek(1);
            }
          }}
        >
          <span className={rp.track}>
            <span className={rp.fill} style={{ width: `${(u * 100).toFixed(1)}%` }} />
            <span className={rp.thumb} style={{ left: `${(u * 100).toFixed(1)}%` }} />
          </span>
        </div>

        <span className={rp.speeds}>
          <Tabs bare label={rw.speed} value={speed} onChange={onSpeed} items={speedItems} />
        </span>

        {onExpand ? (
          <span className={rp.expandWrap}>
            <Quiet size="s" aria-label={rw.expand} onClick={onExpand}>
              <Icon name="expand" size="s" />
            </Quiet>
          </span>
        ) : null}
      </div>
    </div>
  );
}
