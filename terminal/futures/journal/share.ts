import type { Lang } from '../../../city/lib/i18n/langs.ts';
import type { ShareCard, ShareDeps, ShareOutcome } from '../../portfolio/pnl/share.ts';

/**
 * «Share» on one trade of the futures journal: its card by Ryntra's own trade-card generator on the existing
 * `/api/growth/cards`, the same card a swap makes. The request names the trade by its closing fill (`PERP:<fill>`); the
 * generator reads the wallet's fills and funding on Phoenix again and draws every figure from them — the screen sends no
 * number. The card is the person's to show, so the wallet proves itself first: one signed message, no transaction.
 */
export async function shareTrip(args: Readonly<{ owner: string; key: string; lang: Lang }>, deps: ShareDeps): Promise<ShareOutcome> {
  const proof = await deps.prove();
  if (!proof.ok) return proof.state === 'declined' ? { ok: false, code: 'DECLINED' } : { ok: false, code: 'UNAVAILABLE' };
  let made: Awaited<ReturnType<ShareDeps['fetch']>>;
  try {
    made = await deps.fetch('/api/growth/cards', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ address: args.owner, trade: args.key, locale: args.lang, amounts: false }),
    });
  } catch {
    return { ok: false, code: 'UNAVAILABLE' };
  }
  let answer: unknown = null;
  try {
    answer = await made.json();
  } catch {
    answer = null;
  }
  const card = typeof answer === 'object' && answer !== null ? (answer as { card?: Record<string, unknown> }).card : undefined;
  if (made.status === 404) return { ok: false, code: 'NO_SALE' };
  if (!made.ok || !card || typeof card.url !== 'string' || typeof card.image !== 'string' || typeof card.text !== 'string') return { ok: false, code: 'UNAVAILABLE' };
  if (!/^https?:\/\//.test(card.url) || !/^https?:\/\//.test(card.image)) return { ok: false, code: 'UNAVAILABLE' };
  const symbol = args.key;
  const shown: ShareCard = { page: card.url, image: card.image, text: card.text, alt: typeof card.alt === 'string' ? card.alt : card.text, symbol };
  return { ok: true, card: shown };
}
