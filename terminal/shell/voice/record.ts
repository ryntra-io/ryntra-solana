import { recordCredits, recordMime, serverMiss, type VoiceMiss } from './voice-model.ts';

/**
 * The record path's two calls to our server: the price of voice for this wallet, then the recording heard. Both ride on
 * the wallet's proof (the site's cookie); neither asks the agent anything, signs or sends — the answer is only words for
 * the line.
 */

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const CREDITS = '/api/v1/assistant/credits';
const VOICE = '/api/v1/assistant/voice';
const HEADERS = { 'content-type': 'application/json', 'X-Ryntra-API': '1' } as const;

export type PriceRead = Readonly<{ ok: true; perThirty: number }> | Readonly<{ ok: false; proof: boolean }>;

/** The credits for each started 30 seconds heard on the server; `proof` — the wallet has not proved itself here yet. */
export async function readVoicePrice(fetcher: Fetch): Promise<PriceRead> {
  try {
    const response = await fetcher(CREDITS, { headers: { 'X-Ryntra-API': '1' }, credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401) return { ok: false, proof: true };
    if (!response.ok) return { ok: false, proof: false };
    const body = (await response.json()) as { credits?: { prices?: { voice?: unknown } } } | null;
    const voice = body?.credits?.prices?.voice;
    return typeof voice === 'number' && Number.isInteger(voice) && voice >= 0 ? { ok: true, perThirty: voice } : { ok: false, proof: false };
  } catch {
    return { ok: false, proof: false };
  }
}

/** Bytes as base64, in slices a call stack holds. */
export function base64Of(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

export type Recording = Readonly<{ id: string; bytes: Uint8Array; type: string; seconds: number; lang: 'en' | 'uk'; perThirty: number }>;

/** The body the server takes, or null when the recording is not one it reads. */
export function voiceBody(recording: Recording) {
  const mime = recordMime(recording.type);
  if (!mime || recording.bytes.length < 12) return null;
  return {
    id: recording.id,
    audio: base64Of(recording.bytes),
    mime,
    seconds: recording.seconds,
    locale: recording.lang,
    acceptCredits: recordCredits(recording.perThirty, recording.seconds),
  };
}

export type HeardRead = Readonly<{ ok: true; text: string }> | Readonly<{ ok: false; why: VoiceMiss }>;

/** The recording heard on the server: its words for the line, or why there are none. */
export async function hearRecording(fetcher: Fetch, recording: Recording): Promise<HeardRead> {
  const body = voiceBody(recording);
  if (!body) return { ok: false, why: 'failed' };
  try {
    const response = await fetcher(VOICE, { method: 'POST', headers: HEADERS, credentials: 'same-origin', body: JSON.stringify(body) });
    const read = (await response.json().catch(() => null)) as { text?: unknown; error?: { code?: unknown }; code?: unknown } | null;
    if (response.ok && typeof read?.text === 'string') return { ok: true, text: read.text };
    const code = typeof read?.error?.code === 'string' ? read.error.code : typeof read?.code === 'string' ? read.code : '';
    return { ok: false, why: serverMiss(code) };
  } catch {
    return { ok: false, why: 'failed' };
  }
}
