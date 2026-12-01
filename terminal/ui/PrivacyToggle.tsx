'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';

import { useWords } from '@/city/lib/i18n/dict';
import { privateNetwork } from '@/lib/privacy/network';
import { useSeenNow } from '@/lib/privacy/seen-now';
import type { BalanceSeen } from '@/lib/privacy/seen-state';
import { Icon } from './icons';
import { Info } from './Info';
import { PRIVATE_ATTR, modeIn, settle, writeMode, MODE_KEY, OLD_KEYS, type ModeShown, type PrivateMode } from './private-mode';
import { cx } from './cx';
import { PRIVATE_KIT } from './words';
import s from './ui.module.css';
import p from './private.module.css';

/* The one mode lives in the browser's storage, read through one store so the switch, the shell and every screen agree.
   A storage that throws (a private window, blocked site data) keeps the choice for this page only. */
let held: PrivateMode | null = null;
let settled = false;
/** The private parts standing on the screen now — a stock's ticket, a pool's (`usePrivateHere`). */
let partsHere = 0;
const listeners = new Set<() => void>();

function tell(): void {
  for (const listener of listeners) listener();
}

/** Whether the private mode exists in this build: `NEXT_PUBLIC_RYNTRA_PRIVATE` opens it, nothing else does. */
export function privateModeOpen(): boolean {
  return privateNetwork() !== null;
}

function stored(): PrivateMode {
  if (held) return held;
  try {
    return modeIn(window.localStorage);
  } catch {
    return 'open';
  }
}

function markRoot(mode: PrivateMode): void {
  if (privateModeOpen() && mode === 'private') document.documentElement.setAttribute(PRIVATE_ATTR, '');
  else document.documentElement.removeAttribute(PRIVATE_ATTR);
}

function keep(mode: PrivateMode): void {
  try {
    window.localStorage.setItem(MODE_KEY, writeMode(mode));
    held = null;
  } catch {
    held = mode;
  }
  markRoot(mode);
  tell();
}

function subscribe(listener: () => void): () => void {
  if (!settled) {
    settled = true;
    try {
      settle(window.localStorage);
    } catch {
      // Nothing to carry over.
    }
  }
  listeners.add(listener);
  const other = (event: StorageEvent) => {
    if (event.key !== MODE_KEY && event.key !== OLD_KEYS.screens && event.key !== null) return;
    markRoot(stored());
    listener();
  };
  window.addEventListener('storage', other);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', other);
  };
}

/**
 * The one mode of the terminal and the way to change it — the same answer for the header's switch and every screen
 * under it. Private from the first page once the person ever turned it on. In a build without the private
 * mode it is always public.
 */
export function usePrivateMode(): readonly [PrivateMode, (mode: PrivateMode) => void] {
  const mode = useSyncExternalStore(subscribe, stored, () => 'open' as const);
  return [privateModeOpen() ? mode : 'open', keep] as const;
}

/** The shell's frame: the root element marked as the store holds it, from its first frame; unmarked when it leaves. */
export function usePrivateRoot(): void {
  useEffect(() => {
    markRoot(stored());
    return () => document.documentElement.removeAttribute(PRIVATE_ATTR);
  }, []);
}

/**
 * A private part on a screen without a private path of its own — a stock's ticket, a stock pool's — says so while it
 * stands, so the header shows no «Public here» over it.
 */
export function usePrivateHere(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    partsHere += 1;
    tell();
    return () => {
      partsHere -= 1;
      tell();
    };
  }, [active]);
}

const subscribeHere = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Whether a private part stands on the screen now. */
export function usePrivatePartHere(): boolean {
  return useSyncExternalStore(subscribeHere, () => partsHere > 0, () => false);
}

/** A phone's header: the switch is its shield alone (`private.module.css`), so its one line is told when it turns on. */
const NARROW = '(max-width: 767px)';
const TOLD_MS = 3_200;

/**
 * The header's switch «Private»: a shield and the word in one glass capsule, one tap turns the whole
 * terminal; beside it in the same capsule the «i» with one line of what private hides. Lit violet while private is on.
 * `live` — the header's own: lit from the root element's mark (`html[data-private]`), so it is lit from the first paint;
 * a stand leaves it out and shows `shown` as it is. On a screen without a private path (`privateHere` false) the capsule
 * keeps its light and a quiet «Public here» stands before it, its own line behind it: the screen works as it is.
 *
 * A phone's header has room for the shield alone (the home page's «Connect» beside it, 360 px): «Public here» is an eye
 * on the shield, and the line — what private hides, or that this screen works in public — shows under it for a moment
 * when private turns on, through a live region that stays mounted so a reader announces it.
 *
 * The line says what private hides for this person: a balance nobody sent to privately and that sent nothing
 * privately is counted from its way in and out, and the line says so; `balance` — held from outside (the kit's stand),
 * absent — the page's own (`seen-now.ts`).
 */
export function PrivateSwitch({
  shown,
  onTurn,
  live = false,
  privateHere = shown !== 'open-here',
  balance,
}: {
  shown: Exclude<ModeShown, 'hidden'>;
  onTurn: () => void;
  live?: boolean;
  privateHere?: boolean;
  balance?: BalanceSeen;
}) {
  const w = useWords(PRIVATE_KIT);
  const now = useSeenNow((st) => st.balance);
  const hides = (balance ?? now) === 'blurred' ? w.hidesMore : w.hides;
  const on = shown !== 'open';
  const here = shown === 'open-here';
  const [told, setTold] = useState<string | null>(null);
  useEffect(() => {
    if (!told) return;
    const timer = setTimeout(() => setTold(null), TOLD_MS);
    const away = () => setTold(null);
    window.addEventListener('pointerdown', away);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', away);
    };
  }, [told]);
  const turn = () => {
    setTold(!on && window.matchMedia(NARROW).matches ? (privateHere ? hides : w.openHereLine) : null);
    onTurn();
  };
  return (
    <div className={p.capsuleWrap} data-private-switch={shown}>
      {here ? (
        <span className={p.here} data-private-here="">
          <Info label={w.openHere} word={w.openHere} icon="eye">
            <span className={p.hides}>{w.openHereLine}</span>
          </Info>
        </span>
      ) : null}
      <div className={p.capsule} data-live={live ? '' : undefined} data-on={on ? '' : undefined}>
        {/* Its name is its word (on a phone the word is unseen, not gone); a phone's «Public here» is its eye. */}
        <button type="button" role="switch" aria-checked={on} className={p.shield} onClick={turn}>
          <Icon name="shield" size="m" className={p.shieldMark} />
          <span className={p.shieldWord}>{w.private}</span>
          {here ? (
            <span className={p.hereBadge} data-private-here-badge="">
              <Icon name="eye" size="s" />
              <span className={p.unseen}>{w.openHere}</span>
            </span>
          ) : null}
        </button>
        <span className={p.capsuleRule} aria-hidden="true" />
        <span className={p.capsuleInfo}>
          <Info label={w.hidesLabel}>
            <span className={p.hides}>{hides}</span>
          </Info>
        </span>
      </div>
      <span role="status" className={told ? cx(s.infoPop, p.told) : p.unseen} data-private-told={told ? '' : undefined}>
        {told ?? ''}
      </span>
    </div>
  );
}
