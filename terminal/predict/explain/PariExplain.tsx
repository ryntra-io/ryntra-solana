'use client';

import { useMemo } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { rawOfTyped } from '../model';
import { oneSided, payoutIf, splitOf, stageOf, type PariView } from '../pari/model';
import { Big, Block, DataBlock, ExplainPanel, Line, More, inDollars, leftOf, moneyOf, percentOf, useSeconds } from './Explain';
import { DEFAULT_AMOUNT, buyOf, pariQuestion, poolOf } from './model';
import { useAssetFacts, usePublicPool } from './useExplain';
import { EXPLAIN } from './words';
import x from './explain.module.css';

/**
 * The agent explains a bet between people, under the bet's face: what its odds mean — the share of the bank
 * each side holds is the chance the stakes give; what the coin's numbers say against it, by the bet's written rule and
 * its deciding minute; and what $10 on either side takes if it wins — the bank after the stake shared by that side's
 * stakes while stakes are taken, the market's own curve once it trades. Only while there is something to stake or buy.
 */
export function PariExplain({ view }: { view: PariView }) {
  const w = useWords(EXPLAIN);
  const lang = useLang();
  const now = useSeconds();
  const stage = stageOf(view);
  const shown = stage === 'collect' || stage === 'live';
  const question = useMemo(() => pariQuestion(view), [view]);
  const facts = useAssetFacts(shown ? (question?.asset ?? null) : null, null);
  const read = usePublicPool(shown && stage === 'live' ? view.market : null);
  if (!shown) return null;

  const d = (text: string) => digits(text, lang);
  const coin = view.collateral;
  const money = (raw: bigint) => moneyOf(raw, coin);
  const split = splitOf(view);
  const single = oneSided(view) || split.total === 0n;
  const pool = stage === 'live' ? poolOf(read.value && read.value.market === view.market ? read.value : null) : null;
  const chance = pool ? pool.yes : view.chanceBps !== null ? view.chanceBps / 10_000 : single ? null : split.yesShare;
  const endSeconds = view.rule?.at ?? view.marketEnd;
  const left = leftOf(endSeconds - now, w);

  const price = (
    <Block kind="price" head={w.priceHead} info={<More label={w.priceInfo} lines={[w.pariText1, w.priceText1, view.judge === 'ryntra' ? w.ruleRyntra : w.ruleCreator]} />}>
      {chance === null ? (
        <Line>{w.pariOneSide}</Line>
      ) : (
        <>
          <Big kick={w.pariKick} value={d(percentOf(chance))} />
          <Line strong>{d(pool ? w.chanceLine(percentOf(chance)) : w.pariLine(percentOf(chance)))}</Line>
        </>
      )}
      <Line>{d(w.bank(money(split.total)))}</Line>
      <Line>{left ? d(w.endsIn(left)) : w.ended}</Line>
    </Block>
  );

  // $10 on each side — 1 of a coin that is not a dollar — and what it takes if that side wins.
  const amount = rawOfTyped(inDollars(coin) ? DEFAULT_AMOUNT : '1', coin.decimals) ?? 0n;
  const take = (side: 'yes' | 'no'): bigint | null => {
    if (pool) return buyOf(pool, side, amount)?.wins ?? null;
    return stage === 'collect' ? payoutIf(view, side, amount) : null;
  };
  const sides = (['yes', 'no'] as const).map((side) => ({ side, word: side === 'yes' ? w.yes : w.no, gets: take(side) }));
  const pay = (
    <Block kind="pay" head={w.payHead} info={<More label={w.payInfo} lines={[pool ? w.payText1 : w.pariText2, w.payText2]} />}>
      {sides.map(({ side, word, gets }) =>
        gets === null ? null : (
          <div key={side} className={x.side} data-explain-side={side}>
            <Big kick={d(w.payKick(money(amount), word))} value={d(pool ? money(gets) : w.about(money(gets)))} />
            <Line>{d(w.ifWins(word, money(gets > amount ? gets - amount : 0n)))}</Line>
          </div>
        ),
      )}
      <Line>{sides.every((s) => s.gets === null) ? w.payNone : d(w.loseSide(money(amount)))}</Line>
    </Block>
  );

  return (
    <ExplainPanel>
      {price}
      <DataBlock question={question} read={question ? facts : null} marketChance={chance} endSeconds={endSeconds} now={now} />
      {pay}
    </ExplainPanel>
  );
}
