'use client';

import { privateModeOpen, usePrivateMode } from '@/terminal/ui';

export type InvoiceMode = 'open' | 'private';

/**
 * «Invoices» open or private — the terminal's one mode: the header's switch turns it, «Invoices» reads it as
 * every screen with a private path does. Only with the private balance open (`NEXT_PUBLIC_RYNTRA_PRIVATE`): without it
 * the mode is always open — «Invoices» as it was. «Invoices»' own choice from before the shared memory is
 * carried into the one mode by its store (`terminal/ui/private-mode.ts`, `settle`).
 */
export function useInvoiceMode(): Readonly<{ shown: boolean; mode: InvoiceMode; set: (mode: InvoiceMode) => void }> {
  const shown = privateModeOpen();
  const [mode, set] = usePrivateMode();
  return { shown, mode: shown ? mode : 'open', set };
}
