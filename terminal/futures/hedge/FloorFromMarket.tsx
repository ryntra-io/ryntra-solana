'use client';

import { useMemo } from 'react';
import { useWords } from '@/city/lib/i18n/dict';
import { priceQuestionOf } from '@/lib/predictions/explain/question';
import { shelfOn } from '@/terminal/shell/shelves';
import { useAssetFacts } from '@/terminal/predict/explain/useExplain';
import { QuietLink } from '@/terminal/ui';
import { floorFromMarketFits, floorHref, floorSideOf } from './floor-link';
import { SAY_FLOOR } from './link-words';

/**
 * «Perp with this floor» on a pm-AMM price market's page: the coin's perp ticket with this market as its floor — a long
 * when the line stands under the price, a short when over it. Only for an open market of Ryntra's own (`ours`), the only
 * kind the ticket takes as a floor, decided by the price at its end («above» or «below», never a line touched on the
 * way), on a coin Phoenix lists, with the Futures shelf on.
 */
export function FloorFromMarket({ provider, ours, market, question, title, open }: { provider: string; ours: boolean; market: string | null; question: string | null; title: string | null; open: boolean }) {
  const w = useWords(SAY_FLOOR);
  const asked = useMemo(() => priceQuestionOf(question) ?? priceQuestionOf(title), [question, title]);
  const fits = floorFromMarketFits({ provider, ours, open, market, question: asked }) && shelfOn('futures');
  const facts = useAssetFacts(fits && asked ? asked.asset : null, null);
  const perp = facts.value?.market ?? null;
  const side = fits && asked && 'usd' in asked.threshold ? floorSideOf(asked.threshold.usd, facts.value?.price ?? null) : null;
  if (!fits || !perp || !side || !market) return null;
  return (
    <span data-floor-from-market={side}>
      <QuietLink href={floorHref(perp, side, market)} size="s">
        {w.fromMarket}
      </QuietLink>
    </span>
  );
}
