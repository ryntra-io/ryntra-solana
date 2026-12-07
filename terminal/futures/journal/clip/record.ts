/**
 * Records a 720 × 1280 H.264 MP4 trade replay clip right in the browser using `ClipRecorder` from
 * `city/lib/moments/recorder.ts` (import-only — `city/lib/moments/**` is untouched).
 *
 * When WebCodecs H.264 encoding is unsupported in the current browser (or fails on the device), returns
 * `{ kind: 'unsupported' }` so the caller falls back seamlessly to the existing trade card (`/api/growth/cards`).
 */

import { cityFonts, markImage } from '../../../../city/lib/moments/draw.ts';
import { CLIP, ClipRecorder, clipCodec } from '../../../../city/lib/moments/recorder.ts';
import type { ReplayModel } from '../../../../lib/futures-journal/replay.ts';
import { CLIP_TOTAL_SECONDS, drawTradeClipFrame, type ClipFrameCopy } from './draw.ts';

export type RecordedClip =
  | Readonly<{
      kind: 'video';
      blob: Blob;
      fileName: string;
    }>
  | Readonly<{
      kind: 'aborted';
    }>
  | Readonly<{
      kind: 'unsupported';
    }>;

export function clipFileNameOf(symbol: string, side: 'long' | 'short', openedAt: number): string {
  const cleanSym = symbol.replace(/[^A-Za-z0-9_-]/g, '').toLowerCase() || 'perp';
  const day = new Date(openedAt).toISOString().slice(0, 10);
  return `ryntra-${cleanSym}-${side}-${day}.mp4`;
}

export async function recordTradeClip(args: Readonly<{
  model: ReplayModel;
  showUsd: boolean;
  copy: ClipFrameCopy;
  signal?: AbortSignal;
}>): Promise<RecordedClip> {
  if (args.signal?.aborted) return { kind: 'aborted' };
  const codec = await clipCodec();
  if (args.signal?.aborted) return { kind: 'aborted' };
  if (!codec) return { kind: 'unsupported' };

  const [fonts, logo] = await Promise.all([cityFonts(), markImage()]);
  if (args.signal?.aborted) return { kind: 'aborted' };

  let recorder: ClipRecorder | null = null;
  const onAbort = () => {
    recorder?.close();
  };
  args.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const draw = (ctx: CanvasRenderingContext2D, _source: HTMLCanvasElement | null, t: number) => {
      drawTradeClipFrame({
        ctx,
        model: args.model,
        fonts,
        logo,
        showUsd: args.showUsd,
        copy: args.copy,
        t,
      });
    };
    recorder = new ClipRecorder(codec, draw);
    await recorder.append(CLIP_TOTAL_SECONDS, draw);
    if (args.signal?.aborted) return { kind: 'aborted' };
    const blob = await recorder.finish();
    if (args.signal?.aborted) return { kind: 'aborted' };
    if (!blob || blob.size < 256) return { kind: 'unsupported' };
    return {
      kind: 'video',
      blob,
      fileName: clipFileNameOf(args.model.trip.symbol, args.model.trip.side, args.model.trip.openedAt),
    };
  } catch {
    if (args.signal?.aborted) return { kind: 'aborted' };
    return { kind: 'unsupported' };
  } finally {
    args.signal?.removeEventListener('abort', onAbort);
    recorder?.close();
  }
}

export { CLIP };
