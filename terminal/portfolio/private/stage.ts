'use client';

import { useEffect, useState } from 'react';
import { digits } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { usePrivate, type PrivateFailure } from '@/lib/privacy/usePrivate';
import { ringRefusalKind } from './coins-view';
import type { PRIVATE } from './words';

/**
 * A private step's failure in the person's words, and the busy button's stage line — the private balance's own, kept
 * apart from its screen so a screen that only runs a private step brings no stylesheet of the
 * Portfolio's with it.
 */

type Words = (typeof PRIVATE)['en'];

export function failureText(failure: PrivateFailure, w: Words): string {
  if (failure.code === 'NOT_READ') return w.notReadAfter;
  if (failure.code === 'KEYS_REFUSED') return w.keysRefused;
  if (failure.code === 'TOO_SMALL') return w.tooSmall;
  if (failure.code === 'WALLET_REFUSED') return w.refused;
  if (failure.code === 'GATE_FLAGGED') return w.gateFlagged;
  if (failure.code === 'GATE_FLAGGED_TO') return w.gateFlaggedTo;
  if (failure.code === 'GATE_BACK_ONLY') return w.gateBackOnly;
  if (failure.code === 'GATE_PAUSED') return w.gatePaused;
  if (failure.code === 'GATE_UNCHECKED') return w.gateUnchecked;
  if (failure.code === 'GATE_STALE') return w.gateStale;
  if (failure.code === 'RELAY_BUDGET') return w.relayBudget;
  if (failure.code === 'RELAY_PACE') return w.relayPace;
  if (failure.code === 'COIN_NOT_ADMITTED') {
    const kind = ringRefusalKind(failure.detail.split(',').filter(Boolean));
    return kind === 'freezeOrPause' ? w.ringFreezeOrPause : kind === 'hook' ? w.ringHook : w.ringNotAdmitted;
  }
  if (failure.code === 'GATE_OVER_CAP') return w.gateOverCap(failure.detail);
  if (failure.code === 'KEYS_ELSEWHERE') return failure.detail === 'another wallet' || failure.detail === 'not these keys' || failure.detail === 'not a key copy' ? w.wrongCopy : w.elsewhere;
  return w.failed;
}

/** The proof may take up to 20 seconds; past that the line says so calmly. */
const PREPARE_USUAL_S = 20;

/**
 * Where a running step is, as the busy button says it: the key request and its repeat, preparing with the seconds,
 * the wallet's signature, sending with the seconds, reading. Null while nothing runs.
 */
export function useStageLabel(w: Words): string | null {
  const lang = useLang();
  const stage = usePrivate((st) => st.stage);
  const since = usePrivate((st) => st.since);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!stage || since === null) return;
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - since) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [stage, since]);
  if (!stage) return null;
  const sec = digits(String(seconds), lang);
  if (stage === 'keys') return w.stageKeys;
  if (stage === 'again') return w.stageAgain;
  if (stage === 'prepare') return seconds < PREPARE_USUAL_S ? w.stagePrepare(sec) : w.stageSlow(sec);
  if (stage === 'sign') return w.stageSign;
  if (stage === 'send') return w.stageSend(sec);
  return w.stageRead;
}
