'use client';

import { PrivateSwitch, modeShown, privateModeOpen, privatePath, turned, usePrivateMode, usePrivatePartHere } from '@/terminal/ui';
import { useWhere } from './frame';

/**
 * The header's switch «Private»: one for the whole terminal, top right before the wallet, as Xverse keeps
 * its shield — on a desk and on a phone. Shown only while the private balance is open in this build. On a screen
 * without a private path (`privatePath`) and no private part standing on it, a quiet «Public here» stands before it:
 * the screen's form works as it is. The private pages behind links (`/private/pay`, `/claim`, `/check`) are private
 * whatever the mode: no switch over them.
 */
export function HeaderPrivate() {
  const [mode, set] = usePrivateMode();
  const { pathname } = useWhere();
  const part = usePrivatePartHere();
  const here = privatePath(pathname) || part;
  const shown = modeShown(privateModeOpen(), mode, here);
  if (shown === 'hidden' || pathname.startsWith('/private/')) return null;
  return <PrivateSwitch live shown={shown} privateHere={here} onTurn={() => set(turned(mode))} />;
}
