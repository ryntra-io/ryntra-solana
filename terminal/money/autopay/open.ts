/**
 * The network «Autopay» runs on, open by default: `NEXT_PUBLIC_RYNTRA_AUTOPAY` is
 * only the emergency stop and the stand's rehearsal — `closed` takes the tab and the menu item away, `devnet` rehearses
 * on devnet, anything else, unset included, is mainnet. Its own file, so the menu reads it without the screen. The server
 * keeps its own switch (`RYNTRA_AUTOPAY`, `lib/autopay/service.server.ts`) on the same rule.
 */
export type AutopayNetwork = 'devnet' | 'mainnet';

export function autopayNetwork(flag: string | undefined = process.env.NEXT_PUBLIC_RYNTRA_AUTOPAY): AutopayNetwork | null {
  const value = flag?.trim().toLowerCase() ?? '';
  if (value === 'closed') return null;
  return value === 'devnet' ? 'devnet' : 'mainnet';
}

export const autopayOpen = (flag?: string): boolean => autopayNetwork(flag ?? process.env.NEXT_PUBLIC_RYNTRA_AUTOPAY) !== null;
