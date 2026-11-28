'use client';

import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { Info } from '@/terminal/ui';
import { Note } from '../bits';
import { gapLine } from './facts';
import type { GapView } from './model';
import { RANGE } from './words';

/**
 * The one line before the signature when a pool's price lags the market's: «The pool’s price lags the market
 * by 4.6%», and behind its «i» why — a pool that holds liquidity is pulled to the market by the first arbitrage at the
 * expense of what stands in its way; a pool with nothing at its price cannot be pulled by any swap, and takes no deposit
 * until it meets the market — with the market's price beside it. Nothing when the price is the market's.
 */
export function GapNote({ gap, market }: { gap: GapView | null; market: string | null }) {
  const rw = useWords(RANGE);
  const lang = useLang();
  const line = gapLine(rw, lang, gap);
  if (!gap || !line) return null;
  return (
    <Note>
      <span data-earn-gap={gap.held ? 'held' : 'far'}>
        {line}{' '}
        <Info label={rw.gapTitle}>
          {gap.held ? rw.gapHeld : rw.gapWhy}
          {market ? (
            <>
              <br />
              {digits(rw.gapMarket(market), lang)}
            </>
          ) : null}
        </Info>
      </span>
    </Note>
  );
}
