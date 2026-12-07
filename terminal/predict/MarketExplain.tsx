'use client';

import { useSearchParams } from 'next/navigation';
import { useMemo } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { ShelfPage, ShelfSide } from '@/lib/predictions/shelf/types';
import { useTypedAmount } from './explain/amount';
import { Big, Block, DataBlock, ExplainPanel, Line, Lines, More, centsText, inDollars, leftOf, moneyOf, percentOf, useSeconds } from './explain/Explain';
import { DEFAULT_AMOUNT, buyOf, coverAsked, coverShare, needsOpening, poolOf, priceQuestionOf } from './explain/model';
import { useAssetFacts, usePublicPool } from './explain/useExplain';
import { EXPLAIN } from './explain/words';
import { phaseOf, rawOfTyped } from './model';

/** The buy the pool's depth is told by: what a hundred of the pay coin would move the price to. */
const DEPTH = 100n;

/**
 * The agent explains a market, between the question and the pool's facts on the market's page: what the
 * price means — the chosen side's price as a chance, how far a hundred moves it, the time left; what the coin's numbers
 * say against it; and what the amount typed in the ticket ($10 until one is typed) gets if the side wins and loses if
 * it does not — with the share of a futures position's loss it covers, when the page was opened to cover one.
 *
 * Read from the market itself: its pool on chain (reserves, liquidity, price, end) as everyone reads it, and its rule's
 * keeper — never another venue. Only while the market trades: past its end there is nothing left to explain.
 */
export function MarketExplain({ page, market, side }: { page: ShelfPage; market: string | null; side: ShelfSide }) {
  const w = useWords(EXPLAIN);
  const lang = useLang();
  const now = useSeconds();
  const asked = useSearchParams();
  const typed = useTypedAmount((st) => st.typed);
  const current = page.event.markets.find((m) => m.id === market) ?? null;
  const open = phaseOf(page.event) === 'open' && current?.status === 'open';
  const read = usePublicPool(open ? market : null);
  const question = useMemo(() => priceQuestionOf(current?.question) ?? priceQuestionOf(page.event.title), [current?.question, page.event.title]);
  const openedAt = page.event.pool?.createdAt ? Date.parse(page.event.pool.createdAt) : null;
  const facts = useAssetFacts(open ? (question?.asset ?? null) : null, needsOpening(question) ? openedAt : null);
  if (!open || !current) return null;

  const view = read.value && read.value.market === current.id ? read.value : null;
  const pool = poolOf(view);
  const coin = page.pay;
  const yes = view?.yes ?? current.outcomes.find((o) => o.label === 'Yes')?.probability ?? null;
  const endMs = page.event.endDate ? Date.parse(page.event.endDate) : view ? Date.parse(view.endsAt) : null;
  const endSeconds = endMs !== null && Number.isFinite(endMs) ? Math.floor(endMs / 1000) : null;
  const [sideWord, otherWord] = side === 'yes' ? [w.yes, w.no] : [w.no, w.yes];
  const sideChance = yes === null ? null : side === 'yes' ? yes : 1 - yes;
  // Every figure in English first; each line in the language's digits once, whole.
  const d = (text: string) => digits(text, lang);
  const money = (raw: bigint) => moneyOf(raw, coin);
  const unit = 10n ** BigInt(coin.decimals);

  // What the price means: the side's price as a chance, the pool's depth, the time left.
  const depth = pool ? buyOf(pool, side, DEPTH * unit) : null;
  const left = endSeconds !== null ? leftOf(endSeconds - now, w) : null;
  const price = (
    <Block
      kind="price"
      head={w.priceHead}
      info={<More label={w.priceInfo} lines={[w.priceText1, w.priceText2, view?.value ? d(w.poolHolds(money(BigInt(view.value)))) : null, page.event.pool?.ryntra ? w.ruleRyntra : w.ruleCreator]} />}
    >
      {sideChance === null ? (
        read.status === 'reading' ? <Lines n={3} label={w.reading} /> : <Line>{w.payNone}</Line>
      ) : (
        <>
          <Big kick={w.priceKick(sideWord)} value={d(w.cents(centsText(sideChance)))} />
          <Line strong>{d(w.chanceLine(percentOf(sideChance)))}</Line>
          {depth ? <Line>{d(w.depth(money(DEPTH * unit), w.cents(centsText(depth.after))))}</Line> : null}
          <Line>{left ? d(w.endsIn(left)) : w.ended}</Line>
        </>
      )}
    </Block>
  );

  // What a named amount gets: the ticket's amount on the chosen side, counted on the pool's curve now.
  const amount = rawOfTyped(typed, coin.decimals) ?? rawOfTyped(DEFAULT_AMOUNT, coin.decimals) ?? 0n;
  const buy = pool && amount > 0n ? buyOf(pool, side, amount) : null;
  const loss = inDollars(coin) ? coverAsked(asked.get('cover')) : null;
  const covered = buy ? coverShare(Number(buy.wins - buy.paid) / Number(unit), loss) : null;
  const lossText = loss === null ? null : money(BigInt(Math.round(loss * Number(unit))));
  const pay = (
    <Block kind="pay" head={w.payHead} info={<More label={w.payInfo} lines={[w.payText1, w.payText2]} />}>
      {buy ? (
        <>
          <Big kick={d(w.payKick(money(buy.paid), sideWord))} value={d(money(buy.wins))} />
          <Line strong>{d(w.ifWins(sideWord, money(buy.wins - buy.paid)))}</Line>
          <Line>{d(w.lose(otherWord, money(buy.paid)))}</Line>
          <Line>{d(w.payFee(money(buy.fee)))}</Line>
          {covered !== null && lossText !== null ? <Line strong>{d(covered >= 1 ? w.coverAll(lossText) : w.cover(percentOf(covered), lossText))}</Line> : null}
        </>
      ) : read.status === 'reading' ? (
        <Lines n={4} label={w.reading} />
      ) : (
        <Line>{w.payNone}</Line>
      )}
    </Block>
  );

  return (
    <ExplainPanel>
      {price}
      <DataBlock question={question} read={question ? facts : null} marketChance={yes} endSeconds={endSeconds} now={now} />
      {pay}
    </ExplainPanel>
  );
}
