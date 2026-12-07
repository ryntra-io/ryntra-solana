'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang, type Lang } from '@/city/lib/i18n/lang';
import { proveWallet } from '@/city/lib/trade/proof';
import { useWallet } from '@/city/lib/trade/wallet';
import { buildReplay, type ReplayBar } from '@/lib/futures-journal/replay';
import type { Trip } from '@/lib/futures-journal/trips';
import { postUrl, type ShareCard } from '@/terminal/portfolio/pnl/share';
import { Icon, Quiet, Switch } from '@/terminal/ui';
import { dollars, percentText, perpPrice } from '../../figures';
import { heldOf, shareKeyOf, stopKey } from '../journal-view';
import { shareTrip } from '../share';
import { JOURNAL } from '../words';
import type { ClipFrameCopy } from './draw';
import { recordTradeClip } from './record';
import { CLIP_WORDS } from './words';
import c from './clip.module.css';

type ClipState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'making' }>
  | Readonly<{ status: 'video'; blob: Blob; url: string; fileName: string; showUsd: boolean }>
  | Readonly<{ status: 'card'; card: ShareCard }>
  | Readonly<{ status: 'failed' }>;

function rText(value: number, lang: Lang): string {
  const rounded = Math.round(value * 100) / 100;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return digits(`${sign}${Math.abs(rounded).toFixed(2)}R`, lang);
}

export function ClipPanel({
  trip,
  wallet,
  own,
  bars,
  barMs,
  call = null,
  plannedStopUsd = null,
  plannedRiskUsd = null,
  autoStart = false,
}: {
  trip: Trip;
  wallet: string;
  own: boolean;
  bars: readonly ReplayBar[] | null;
  barMs: number;
  call?: number | null;
  plannedStopUsd?: number | null;
  plannedRiskUsd?: number | null;
  autoStart?: boolean;
}) {
  const cw = useWords(CLIP_WORDS);
  const jw = useWords(JOURNAL);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const [showUsd, setShowUsd] = useState(false);
  const [state, setState] = useState<ClipState>({ status: 'idle' });
  const [copied, setCopied] = useState(false);
  const urlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const autoRanRef = useRef<string | null>(null);

  const key = shareKeyOf(trip);
  const mayMake = own && key !== null && !trip.fundingPartial && connection?.address === wallet && trip.closedAt !== null;

  /* Abort any active encode and revoke any previous Blob URL on change or unmount. */
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setState({ status: 'idle' });
    setCopied(false);
  }, [trip.id]);

  const model = useMemo(
    () =>
      buildReplay(trip, bars ?? [], barMs, {
        stopPriceUsd: plannedStopUsd,
        plannedRiskUsd,
      }),
    [trip, bars, barMs, plannedStopUsd, plannedRiskUsd],
  );

  const frameCopy: ClipFrameCopy = useMemo(() => {
    const held = heldOf(trip, Date.now());
    const heldValue =
      held.unit === 'minutes'
        ? jw.minutes(digits(held.value, lang))
        : held.unit === 'hours'
          ? jw.hours(digits(held.value, lang))
          : jw.days(digits(held.value, lang));
    const datePart = dateText(trip.openedAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, lang);
    return {
      kickerPerps: cw.kickerPerps,
      sideLabel: trip.side === 'long' ? cw.long : cw.short,
      whenHeld: `${datePart} · ${heldValue}`,
      callBadge: call !== null ? digits(cw.fromCall(String(call)), lang) : null,
      entryLabel: cw.entry,
      exitLabel: cw.exit,
      stopLabel: cw.stop,
      bestMoveLabel: cw.bestMove,
      heldLabel: cw.held,
      heldValue,
      stopFallback: trip.stop === 'none' ? cw.noStop : jw[stopKey(trip.stop)],
      tags: { entry: cw.tagIn, exit: cw.tagOut, stop: cw.tagStop, target: cw.tagTarget },
      formatPrice: (price: number) => perpPrice(price, null, lang),
      formatPct: (pct: number) => percentText(pct, lang, 2, true),
      formatR: (r: number) => rText(r, lang),
      formatUsd: (usd: number) => dollars(usd, lang, true),
    };
  }, [trip, call, cw, jw, lang]);

  const makeClip = useCallback(
    async (wantUsd: boolean) => {
      if (!mayMake || !connection || !key) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setState({ status: 'making' });

      const recorded = await recordTradeClip({ model, showUsd: wantUsd, copy: frameCopy, signal: controller.signal });
      if (controller.signal.aborted || !mountedRef.current || recorded.kind === 'aborted') return;

      if (recorded.kind === 'video') {
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        const nextUrl = URL.createObjectURL(recorded.blob);
        urlRef.current = nextUrl;
        setState({ status: 'video', blob: recorded.blob, url: nextUrl, fileName: recorded.fileName, showUsd: wantUsd });
        return;
      }

      /* Browser lacks WebCodecs (or hardware encoder declined): fall back to the existing trade card. */
      const cardOutcome = await shareTrip(
        { owner: wallet, key, lang },
        {
          prove: async () => {
            const proof = await proveWallet(connection);
            return proof.ok ? { ok: true } : { ok: false, state: proof.state };
          },
          fetch: (url, init) => fetch(url, init),
        },
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      if (cardOutcome.ok) {
        setState({ status: 'card', card: cardOutcome.card });
      } else if (cardOutcome.code === 'DECLINED') {
        setState({ status: 'idle' });
      } else {
        setState({ status: 'failed' });
      }
    },
    [mayMake, connection, key, model, frameCopy, wallet, lang],
  );

  /* When opened from a row's «Clip» button (`autoStart`), start recording once the trade's bars have answered. */
  useEffect(() => {
    if (!autoStart || !mayMake || bars === null) return;
    if (autoRanRef.current === trip.id) return;
    autoRanRef.current = trip.id;
    void makeClip(showUsd);
  }, [autoStart, mayMake, bars, trip.id, makeClip, showUsd]);

  if (!mayMake) return null;

  const captionText = (): string => {
    const fig = showUsd
      ? dollars(trip.netUsd, lang, true)
      : model.finalR !== null
        ? rText(model.finalR, lang)
        : trip.returnPct !== null
          ? percentText(trip.returnPct, lang, 2, true)
          : '';
    return cw.shareCaption(trip.symbol, trip.side === 'long' ? jw.long : jw.short, fig);
  };

  const downloadVideo = (url: string, fileName: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
  };

  const canNativeShareFile = (blob: Blob, fileName: string): boolean => {
    if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function' || typeof File === 'undefined') return false;
    try {
      const file = new File([blob], fileName, { type: 'video/mp4' });
      return navigator.canShare({ files: [file] });
    } catch {
      return false;
    }
  };

  const nativeShareVideo = async (blob: Blob, fileName: string) => {
    try {
      const file = new File([blob], fileName, { type: 'video/mp4' });
      await navigator.share({ files: [file], text: captionText() });
    } catch {
      /* User dismissed the share sheet. */
    }
  };

  return (
    <div className={c.box} data-journal-clip="">
      <div className={c.bar}>
        <Quiet
          size="s"
          className={c.touchBtn}
          disabled={state.status === 'making'}
          aria-busy={state.status === 'making' || undefined}
          onClick={() => void makeClip(showUsd)}
          data-clip-make=""
        >
          <Icon name="share" size="s" />
          {state.status === 'making' ? cw.recording : cw.saveClip}
        </Quiet>

        <label className={c.toggle}>
          <Switch
            on={showUsd}
            label={cw.showUsd}
            disabled={state.status === 'making'}
            onChange={(next) => {
              setShowUsd(next);
              if (state.status === 'video') void makeClip(next);
            }}
          />
          <span>{cw.showUsd}</span>
        </label>
      </div>

      {state.status === 'video' ? (
        <div className={c.previewWrap} data-clip-ready="video">
          <video
            className={c.videoFrame}
            src={state.url}
            playsInline
            controls
            loop
            muted
            autoPlay
            aria-label={cw.previewLabel(trip.symbol)}
          />
          <div className={c.actions}>
            <Quiet size="s" className={c.touchBtn} onClick={() => downloadVideo(state.url, state.fileName)} data-clip-download="">
              {cw.download}
            </Quiet>
            {canNativeShareFile(state.blob, state.fileName) ? (
              <Quiet size="s" className={c.touchBtn} onClick={() => void nativeShareVideo(state.blob, state.fileName)}>
                {cw.shareFile}
              </Quiet>
            ) : null}
            <Quiet
              size="s"
              className={c.touchBtn}
              onClick={() => {
                downloadVideo(state.url, state.fileName);
                window.open(`https://x.com/intent/post?text=${encodeURIComponent(captionText())}`, '_blank', 'noopener,noreferrer');
              }}
            >
              {cw.postX}
            </Quiet>
            <Quiet
              size="s"
              className={c.touchBtn}
              onClick={() => {
                downloadVideo(state.url, state.fileName);
                window.open(`https://t.me/share/url?url=${encodeURIComponent('https://ryntra.io')}&text=${encodeURIComponent(captionText())}`, '_blank', 'noopener,noreferrer');
              }}
            >
              {cw.postTelegram}
            </Quiet>
          </div>
        </div>
      ) : state.status === 'card' ? (
        <div className={c.previewWrap} data-clip-ready="card">
          <p className={c.note}>{cw.fallbackNote}</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={c.cardImage} src={state.card.image} alt={state.card.alt} width={1200} height={630} />
          <div className={c.actions}>
            <Quiet size="s" className={c.touchBtn} onClick={() => window.open(postUrl(state.card), '_blank', 'noopener,noreferrer')}>
              {cw.postX}
            </Quiet>
            <Quiet
              size="s"
              className={c.touchBtn}
              onClick={() => {
                void navigator.clipboard
                  .writeText(state.card.page)
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false));
              }}
            >
              {copied ? cw.copied : cw.copyLink}
            </Quiet>
          </div>
        </div>
      ) : state.status === 'failed' ? (
        <p className={c.fail} role="status">
          {cw.failed}
        </p>
      ) : null}
    </div>
  );
}
