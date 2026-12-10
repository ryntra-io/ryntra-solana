import type { TextKey } from '../../../city/lib/i18n/dict.ts';
import type { EARN } from '../../earn/words.ts';

/**
 * A refusal of the Harbor's door, of the engine or of the wallet, in the form's words: the form's own where the
 * door said new money is off here, Earn's for the rest. A code the form has no sentence for says that nothing was sent.
 * Pure.
 */

export type NoticeWord = Readonly<{ book: 'earn'; key: TextKey<typeof EARN> }> | Readonly<{ book: 'two'; key: 'closed' | 'units' }>;

const EARN_OF: Readonly<Record<string, TextKey<typeof EARN>>> = {
  FRESH: 'fresh',
  PIER_STOPPED: 'fPaused',
  PIER_PAIR: 'fPool',
  PIER_VENUE: 'fPool',
  POOL_NOT_FOUND: 'fPool',
  POOL_DISABLED: 'fPool',
  UNAVAILABLE: 'fNetwork',
  NETWORK: 'fNetwork',
  TIMEOUT: 'fNetwork',
  SIMULATION_FAILED: 'fRefused',
  PREVIEW_EXPIRED: 'fStale',
  TICKET_EXPIRED: 'fStale',
  TICKET_INVALID: 'fStale',
  WALLET_REFUSED: 'cancelled',
  NOT_SIGNED: 'cancelled',
  WALLET_MISMATCH: 'fWallet',
  RATE_LIMITED: 'fBusy',
  PIER_PRICE_STALE: 'fPriceStale',
  PIER_MARKET_UNREAD: 'marketUnread',
  PIER_MARKET_UNPRICED: 'marketUnpriced',
  COIN_UNREAD: 'marketUnread',
  COIN_STEP_HOLD: 'holdStep',
  COIN_HOOK: 'holdHook',
  COIN_PAUSED: 'holdPaused',
};

export function noticeWord(code: string): NoticeWord {
  if (code === 'PIER_CLOSED' || code === 'ACTIONS_CLOSED') return { book: 'two', key: 'closed' };
  if (code === 'COIN_UNITS') return { book: 'two', key: 'units' };
  return { book: 'earn', key: Object.hasOwn(EARN_OF, code) ? EARN_OF[code]! : 'notSent' };
}
