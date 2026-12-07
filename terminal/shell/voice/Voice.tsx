'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { proveWallet } from '@/city/lib/trade/proof';
import { useWallet } from '@/city/lib/trade/wallet';
import { Icon, Quiet } from '@/terminal/ui';
import { beginSentence } from '../ask';
import { hearRecording, readVoicePrice } from './record';
import { IDLE, RECORD_MAX_S, RECORD_TYPES, busy, clockText, lineOf, mediaError, pathOf, recognitionError, recordCredits, recordSeconds, shownFor, speechLang, step, type VoiceState } from './voice-model';
import { VOICE } from './words';
import v from './voice.module.css';

/** The browser's recognition, as much of it as the microphone uses (not every browser's types carry it). */
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type RecognitionMaker = new () => Recognition;

function recognitionMaker(): RecognitionMaker | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionMaker; webkitSpeechRecognition?: RecognitionMaker };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const recorderHere = (): boolean => typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

/**
 * The microphone in the agent's line. A press opens it; the words stand in the line as they come; a second press or a
 * pause ends it; Esc drops it. The person reads the words and sends them — the microphone never does.
 * `put` — where the words go; by default the header's line, which takes them with the keyboard.
 */
export function Voice({ put = beginSentence }: { put?: (text: string) => void }) {
  const w = useWords(VOICE);
  const lang = useLang();
  const wallet = useWallet((st) => Boolean(st.connection));
  const [here, setHere] = useState<{ browser: boolean; recorder: boolean } | null>(null);
  const [refused, setRefused] = useState(false);
  const [state, send] = useReducer(step, IDLE);
  const [now, setNow] = useState(0);
  const [perThirty, setPerThirty] = useState(0);
  /** The open microphone: `stop` ends it with its words, `drop` without. */
  const live = useRef<{ stop: () => void; drop: () => void } | null>(null);
  /** Each try's number: a try dropped or replaced stops talking to the state. */
  const tries = useRef(0);

  useEffect(() => setHere({ browser: Boolean(recognitionMaker()), recorder: recorderHere() }), []);

  const path = here ? pathOf({ ...here, wallet, refused }) : null;

  const drop = useCallback(() => {
    tries.current += 1;
    live.current?.drop();
    live.current = null;
    send({ type: 'cancel' });
  }, []);

  const record = useCallback(async () => {
    const mine = ++tries.current;
    const still = () => mine === tries.current;
    send({ type: 'press', path: 'record' });
    const connection = useWallet.getState().connection;
    if (!connection) return send({ type: 'cancel' });
    let price = await readVoicePrice((url, init) => fetch(url, init));
    if (!price.ok && price.proof) {
      // One signed message proves the wallet to Ryntra — no transaction; the recording is heard on its credits.
      const proved = await proveWallet(connection);
      if (!still()) return;
      if (!proved.ok) return send(proved.state === 'declined' ? { type: 'cancel' } : { type: 'miss', why: 'failed' });
      price = await readVoicePrice((url, init) => fetch(url, init));
    }
    if (!still()) return;
    if (!price.ok) return send({ type: 'miss', why: 'failed' });
    const rate = price.perThirty;
    setPerThirty(rate);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (still()) send({ type: 'miss', why: mediaError((error as { name?: string })?.name ?? '') });
      return;
    }
    if (!still()) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const type = RECORD_TYPES.find((each) => MediaRecorder.isTypeSupported?.(each));
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      return send({ type: 'miss', why: 'failed' });
    }
    const parts: Blob[] = [];
    let dropped = false;
    const started = Date.now();
    const limit = window.setTimeout(() => recorder.state !== 'inactive' && recorder.stop(), RECORD_MAX_S * 1000);
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) parts.push(event.data);
    };
    recorder.onstop = async () => {
      window.clearTimeout(limit);
      stream.getTracks().forEach((track) => track.stop());
      if (live.current?.stop === stop) live.current = null;
      if (dropped || !still()) return;
      send({ type: 'send' });
      const blob = new Blob(parts, { type: recorder.mimeType || type || parts[0]?.type || '' });
      const heard = await hearRecording((url, init) => fetch(url, init), {
        id: crypto.randomUUID(),
        bytes: new Uint8Array(await blob.arrayBuffer()),
        type: blob.type,
        seconds: recordSeconds(Date.now() - started),
        lang,
        perThirty: rate,
      });
      if (!still()) return;
      if (heard.ok) put(heard.text);
      send(heard.ok ? { type: 'done', text: heard.text } : { type: 'miss', why: heard.why });
    };
    const stop = () => recorder.state !== 'inactive' && recorder.stop();
    live.current = {
      stop,
      drop: () => {
        dropped = true;
        stop();
      },
    };
    recorder.start();
    setNow(started);
    send({ type: 'open', at: started });
  }, [lang, put]);

  const listen = useCallback(() => {
    const Maker = recognitionMaker();
    if (!Maker) return;
    const mine = ++tries.current;
    const still = () => mine === tries.current;
    send({ type: 'press', path: 'browser' });
    const recognition = new Maker();
    recognition.lang = speechLang(lang);
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    let said = '';
    let ended = false;
    recognition.onstart = () => {
      if (still()) send({ type: 'open', at: Date.now() });
    };
    recognition.onresult = (event) => {
      if (!still()) return;
      let all = '';
      for (let at = 0; at < event.results.length; at += 1) all += event.results[at]?.[0]?.transcript ?? '';
      said = all.trim();
      send({ type: 'heard', text: said });
      // The words grow in the line itself as they are said.
      if (said) put(said);
    };
    recognition.onerror = (event) => {
      if (!still() || ended) return;
      ended = true;
      const meant = recognitionError(event.error);
      if (meant === 'cancel') return;
      if (meant === 'fallback') {
        // A browser that ships recognition without its service: the recording hears instead, if it can.
        setRefused(true);
        if (recorderHere() && useWallet.getState().connection) {
          send({ type: 'cancel' });
          void record();
        } else send({ type: 'miss', why: 'failed' });
        return;
      }
      send({ type: 'miss', why: meant });
    };
    recognition.onend = () => {
      if (live.current?.stop === stop) live.current = null;
      if (!still() || ended) return;
      ended = true;
      send({ type: 'done', text: said });
    };
    const stop = () => recognition.stop();
    live.current = { stop, drop: () => recognition.abort() };
    try {
      recognition.start();
    } catch {
      live.current = null;
      send({ type: 'miss', why: 'failed' });
    }
  }, [lang, put, record]);

  const press = () => {
    if (state.kind === 'listening') return live.current?.stop();
    if (state.kind === 'starting') return drop();
    if (state.kind === 'hearing' || !path) return;
    if (path === 'browser') listen();
    else void record();
  };

  // A shown line goes by itself.
  useEffect(() => {
    const ms = shownFor(state);
    if (ms === null) return;
    const timer = window.setTimeout(() => send({ type: 'settle' }), ms);
    return () => window.clearTimeout(timer);
  }, [state]);

  // The recording's clock and its credits, while it runs.
  const recording = state.kind === 'listening' && state.path === 'record';
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [recording]);

  // Esc drops an open microphone, wherever the keyboard is.
  const open = busy(state) && state.kind !== 'hearing';
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') drop();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, drop]);

  // Leaving the page closes the microphone.
  useEffect(() => () => live.current?.drop(), []);

  if (!path && state.kind === 'idle') return null;

  const line = lineOf(state);
  const seconds = recording ? Math.max(0, (now - (state as Extract<VoiceState, { kind: 'listening' }>).since) / 1000) : 0;
  const said =
    line === null
      ? null
      : line === 'recording'
        ? w.recording(clockText(seconds), w.credits(recordCredits(perThirty, Math.max(1, seconds))))
        : line === 'credits'
          ? w.noCredits
          : w[line];
  const tone = state.kind === 'denied' || state.kind === 'missed' ? 'miss' : state.kind === 'recognized' ? 'done' : busy(state) ? 'on' : undefined;

  return (
    <span className={v.voice} data-voice={state.kind} data-said={said ? '' : undefined}>
      <span className={v.said} role="status" aria-live="polite" data-tone={tone}>
        {said ? <span>{said}</span> : null}
      </span>
      <Quiet
        size="s"
        className={v.mic}
        aria-label={open ? w.stop : w.speak}
        aria-pressed={open}
        title={open ? w.stop : w.speak}
        disabled={state.kind === 'hearing'}
        // The line keeps the keyboard: a press here does not close what the agent will do.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          press();
        }}
      >
        <Icon name={state.kind === 'recognized' ? 'check' : 'mic'} />
      </Quiet>
    </span>
  );
}
