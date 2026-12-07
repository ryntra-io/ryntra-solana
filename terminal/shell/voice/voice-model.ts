/**
 * The microphone in the agent's line: the person speaks, the words stand in the line, the person sends them. Voice only
 * writes text — it never sends a sentence, never signs, never trades.
 *
 * Two paths, one look:
 * - `browser` — the browser's own recognition (`SpeechRecognition`), in the interface's language; nothing leaves for our
 *   server, the words grow in the line as they are said;
 * - `record` — where the browser has no recognition, or it refused: a recording (`MediaRecorder`) heard by
 *   `POST /api/v1/assistant/voice` for a connected wallet, at the credits shown while it records.
 * No path — no microphone: an empty button is never shown.
 *
 * This file is the states and the rules between them; the component (`Voice.tsx`) only feeds it events.
 */

export type VoicePath = 'browser' | 'record';

/** Why a try ended without words. */
export type VoiceMiss = 'denied' | 'missed' | 'nomic' | 'credits' | 'failed';

export type VoiceState =
  | Readonly<{ kind: 'idle' }>
  /** Pressed: the browser is asking for the microphone, or the wallet is proving itself for a recording. */
  | Readonly<{ kind: 'starting'; path: VoicePath }>
  /** The microphone is open. `heard` — the words so far (browser path); `since` — when it opened (record path's clock). */
  | Readonly<{ kind: 'listening'; path: VoicePath; heard: string; since: number }>
  /** A recording is being heard on the server. */
  | Readonly<{ kind: 'hearing' }>
  /** The words stand in the line; the person sends them themself. */
  | Readonly<{ kind: 'recognized'; text: string }>
  | Readonly<{ kind: 'denied' }>
  | Readonly<{ kind: 'missed'; why: Exclude<VoiceMiss, 'denied'> }>;

export type VoiceEvent =
  | Readonly<{ type: 'press'; path: VoicePath }>
  | Readonly<{ type: 'open'; at: number }>
  | Readonly<{ type: 'heard'; text: string }>
  /** The microphone closed and the recording goes to be heard (record path). */
  | Readonly<{ type: 'send' }>
  | Readonly<{ type: 'done'; text: string }>
  | Readonly<{ type: 'miss'; why: VoiceMiss }>
  /** Esc, a second press while starting, a closed wallet: back to the quiet microphone, no line left. */
  | Readonly<{ type: 'cancel' }>
  /** A shown line's time is over. */
  | Readonly<{ type: 'settle' }>;

export const IDLE: VoiceState = { kind: 'idle' };

/** The most a recording runs: the server hears two minutes at most. */
export const RECORD_MAX_S = 120;
/** How long «recognized» and a miss stay in the line before the microphone is quiet again. */
export const SHOWN_MS = { recognized: 2_400, missed: 4_000, denied: 6_000 } as const;
/** Words longer than the line takes are cut where the line cuts a typed sentence. */
export const HEARD_MAX = 500;

const clean = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, HEARD_MAX);

/** One step of the microphone. An event that does not belong to the state leaves it as it is. */
export function step(state: VoiceState, event: VoiceEvent): VoiceState {
  switch (event.type) {
    case 'press':
      // A press while listening is «stop» — the component sends `send` or ends recognition; here it starts a new try.
      return state.kind === 'idle' || state.kind === 'recognized' || state.kind === 'denied' || state.kind === 'missed' ? { kind: 'starting', path: event.path } : state;
    case 'open':
      return state.kind === 'starting' ? { kind: 'listening', path: state.path, heard: '', since: event.at } : state;
    case 'heard':
      return state.kind === 'listening' ? { ...state, heard: clean(event.text) } : state;
    case 'send':
      return state.kind === 'listening' && state.path === 'record' ? { kind: 'hearing' } : state;
    case 'done': {
      if (state.kind !== 'listening' && state.kind !== 'hearing' && state.kind !== 'starting') return state;
      const text = clean(event.text);
      return text ? { kind: 'recognized', text } : { kind: 'missed', why: 'missed' };
    }
    case 'miss':
      if (state.kind === 'idle' || state.kind === 'recognized') return state;
      return event.why === 'denied' ? { kind: 'denied' } : { kind: 'missed', why: event.why };
    case 'cancel':
      return IDLE;
    case 'settle':
      return state.kind === 'recognized' || state.kind === 'denied' || state.kind === 'missed' ? IDLE : state;
  }
}

/** The microphone is open or its words are on the way: a press stops it, Esc drops it. */
export const busy = (state: VoiceState): boolean => state.kind === 'starting' || state.kind === 'listening' || state.kind === 'hearing';

/** How long a shown state stays; null — it stays until the next event. */
export function shownFor(state: VoiceState): number | null {
  if (state.kind === 'recognized') return SHOWN_MS.recognized;
  if (state.kind === 'denied') return SHOWN_MS.denied;
  if (state.kind === 'missed') return SHOWN_MS.missed;
  return null;
}

export type VoiceCan = Readonly<{
  /** `SpeechRecognition` (or the WebKit-prefixed one) exists. */
  browser: boolean;
  /** `MediaRecorder` and `getUserMedia` exist. */
  recorder: boolean;
  /** A wallet is connected: the recording is heard for it, on its credits. */
  wallet: boolean;
  /** The browser's recognition refused this page (a browser that ships the object without the service). */
  refused?: boolean;
}>;

/** The path a press takes, or null — no microphone at all. */
export function pathOf(can: VoiceCan): VoicePath | null {
  if (can.browser && !can.refused) return 'browser';
  if (can.recorder && can.wallet) return 'record';
  return null;
}

/** The recognition's language: the interface's own. */
export function speechLang(lang: 'en' | 'uk'): 'uk-UA' | 'en-US' {
  return lang === 'uk' ? 'uk-UA' : 'en-US';
}

/**
 * What the browser's recognition error means for the person (`SpeechRecognitionErrorEvent.error`):
 * `fallback` — the browser cannot hear here, the recording may; `cancel` — the try was dropped on purpose.
 */
export function recognitionError(code: string): VoiceMiss | 'fallback' | 'cancel' {
  switch (code) {
    case 'not-allowed':
      return 'denied';
    case 'no-speech':
      return 'missed';
    case 'audio-capture':
      return 'nomic';
    case 'aborted':
      return 'cancel';
    case 'service-not-allowed':
    case 'network':
    case 'language-not-supported':
      return 'fallback';
    default:
      return 'failed';
  }
}

/** What a microphone refusal from `getUserMedia` means: the person or the browser said no, or there is no microphone. */
export function mediaError(name: string): VoiceMiss {
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  if (name === 'NotFoundError' || name === 'NotReadableError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'nomic';
  return 'failed';
}

/** What the server's refusal of a recording means for the person. */
export function serverMiss(code: string): VoiceMiss {
  if (code === 'VOICE_NOT_HEARD') return 'missed';
  if (code === 'CREDITS_DAY_CAP' || code === 'AGENT_BUDGET_EXHAUSTED') return 'credits';
  return 'failed';
}

/** The recording's whole seconds as the server counts them: at least one, never past the most heard. */
export function recordSeconds(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 1;
  return Math.min(RECORD_MAX_S, Math.max(1, Math.ceil(ms / 1000)));
}

/** The credits a recording of `seconds` costs: the price for each started 30 seconds (the server's own rule). */
export function recordCredits(perThirty: number, seconds: number): number {
  if (!Number.isFinite(perThirty) || perThirty < 0) return 0;
  return Math.ceil(Math.max(1, Math.ceil(seconds)) / 30) * Math.round(perThirty);
}

/** «0:07» — the recording's clock. */
export function clockText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** The recorder's type the server takes, best first; the browser's own choice where none of these is offered. */
export const RECORD_TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'] as const;

/** The type sent with a recording: the recorder's own, stripped to what the contract reads. */
export function recordMime(type: string): string | null {
  const plain = type.trim().toLowerCase().replace(/\s+/g, '');
  const match = /^audio\/(webm|ogg|mp4|x-m4a)(;codecs="?[a-z0-9.,+-]+"?)?$/.exec(plain);
  return match ? plain : null;
}

/** The line the microphone shows beside the field, by its words' keys; null — the quiet microphone alone. */
export type VoiceLine = 'starting' | 'listening' | 'recording' | 'hearing' | 'recognized' | 'denied' | 'missed' | 'nomic' | 'credits' | 'failed';

export function lineOf(state: VoiceState): VoiceLine | null {
  switch (state.kind) {
    case 'idle':
      return null;
    case 'starting':
      return 'starting';
    case 'listening':
      return state.path === 'record' ? 'recording' : 'listening';
    case 'hearing':
      return 'hearing';
    case 'recognized':
      return 'recognized';
    case 'denied':
      return 'denied';
    case 'missed':
      return state.why;
  }
}
