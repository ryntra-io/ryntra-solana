'use client';

import type { ReactNode } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { Desk as KitDesk, LEGACY_COIN_DESK_KEY } from '@/terminal/ui/desk';
import { TICKET } from './words';

/** Compatibility wrapper around the kit's reusable `Desk` bound to the Spot coin screen key. */
export function Desk({
  ticketLabel,
  ...props
}: {
  lead?: ReactNode;
  leadLabel?: string;
  chart: ReactNode;
  tape: ReactNode;
  extra?: ReactNode;
  extraLabel?: string;
  ticket: ReactNode;
  ticketLabel?: string;
  bottom: ReactNode;
  tapeLabel: string;
  bottomLabel: string;
  onWide?: (wide: boolean) => void;
  head?: 'one' | 'two';
}) {
  const tw = useWords(TICKET);
  return <KitDesk {...props} screen="coin" fallbackKey={LEGACY_COIN_DESK_KEY} ticketLabel={ticketLabel ?? tw.label} />;
}
