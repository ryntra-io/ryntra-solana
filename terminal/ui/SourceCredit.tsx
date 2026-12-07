'use client';

import { useWords } from '@/city/lib/i18n/dict';
import s from './credit.module.css';
import { cx } from './cx';
import { SOURCE_CREDIT } from './words';

/** CoinGecko's API page, with the referral marks its attribution guide names (optional, kept). */
export const COINGECKO_CREDIT_HREF = 'https://www.coingecko.com/en/api?utm_source=ryntra&utm_medium=referral';

/**
 * The quiet credit under numbers a source gave: «Data by CoinGecko API» — the provider's own wording, word
 * for word — a link to the source's page, in the caption's face and the dim ink: beside the data, never a headline.
 * One per block that shows the source's data, and only where the data on screen is the source's.
 *
 * `row` stands it on a line of its own at the block's end edge, its height fixed. Where the block learns only from its
 * read whether the data is the source's, the row is drawn at once and `shown` says when the credit stands in it: the
 * line is kept from the first paint, so nothing moves when the credit appears.
 */
export function SourceCredit({ source = 'coingecko', row = false, shown = true, className }: { source?: 'coingecko'; row?: boolean; shown?: boolean; className?: string }) {
  const w = useWords(SOURCE_CREDIT);
  if (source !== 'coingecko') return null;
  const link = shown ? (
    <a className={cx(s.credit, row ? undefined : className)} href={COINGECKO_CREDIT_HREF} target="_blank" rel="noopener noreferrer" aria-label={w.coingeckoLabel} data-source-credit={source}>
      {w.coingecko}
    </a>
  ) : null;
  return row ? <div className={cx(s.row, className)}>{link}</div> : link;
}
