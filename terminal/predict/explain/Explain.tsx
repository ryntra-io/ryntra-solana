'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { Lang } from '@/city/lib/i18n/langs';
import type { AssetFacts } from '@/lib/predictions/explain/facts';
import type { PriceQuestion } from '@/lib/predictions/explain/question';
import type { Reading } from '@/lib/predictions/explain/reading';
import { Figure, Info, Kick, Panel, Quiet, SourceCredit, Title, cx, priceText } from '@/terminal/ui';
import { leftText } from '../pari/model';
import type { Read } from '../useShelf';
import { dataOf } from './model';
import { EXPLAIN } from './words';
import v from '../predict.module.css';
import x from './explain.module.css';

/**
 * The agent's explanation of a market, the parts a market's page and a bet's page share: the panel with its
 * three blocks — what the price means, what the coin's numbers say, what a named amount wins or loses — and the second
 * block whole, since it reads the same for both. Each block: a label, a few short lines, and its «i» with the rest.
 */

export type W = (typeof EXPLAIN)['en'];

/** A chance as a person reads it: «42%», «<1%», «>99%». */
export const percentOf = (chance: number): string => `${chance > 0 && chance < 0.005 ? '<1' : chance < 1 && chance > 0.995 ? '>99' : Math.round(chance * 100)}%`;

/** A price of a side in cents, as the market's page writes it: «42», «<1». */
export const centsText = (chance: number): string => (chance > 0 && chance < 0.005 ? '<1' : chance < 1 && chance > 0.995 ? '>99' : String(Math.round(chance * 100)));

/** Time left in its two largest units: «1 d 4 h»; null once it has passed. */
export const leftOf = (seconds: number, w: W): string | null => leftText(seconds, { d: w.unitD, h: w.unitH, m: w.unitM, s: w.unitS });

/**
 * A sum of the pay coin from its raw units, as English writes it: «$23.40» for dollars, «1.25 SOL» for another coin.
 * A line is put in the language's digits once, whole (`digits`), never a figure inside it twice.
 */
export function moneyOf(raw: bigint, coin: Readonly<{ symbol: string | null; decimals: number }>): string {
  const value = Number(raw) / 10 ** coin.decimals;
  const dollars = inDollars(coin);
  const text = value.toLocaleString('en-US', { minimumFractionDigits: dollars ? 2 : 0, maximumFractionDigits: dollars ? 2 : 4 });
  return dollars ? `$${text}` : `${text} ${coin.symbol}`;
}

/** Whether a pay coin is counted in dollars. */
export const inDollars = (coin: Readonly<{ symbol: string | null }>): boolean => coin.symbol === null || coin.symbol === 'USDC' || coin.symbol === 'USDT';

/** The clock in seconds, moved on every quarter of a minute: the explanation's time left and its readings. */
export function useSeconds(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** The agent's panel: its name, and its blocks side by side on a desk, one under another in a narrow column. */
export function ExplainPanel({ children }: { children: ReactNode }) {
  const w = useWords(EXPLAIN);
  return (
    <Panel gap={16} edge label={w.title}>
      <Title as="h3">{w.title}</Title>
      <div className={x.blocks} data-predict-explain="">
        {children}
      </div>
    </Panel>
  );
}

/** One block: its label with its «i», and its lines. */
export function Block({ head, info, kind, children }: { head: string; info?: ReactNode; kind: 'price' | 'data' | 'pay'; children: ReactNode }) {
  return (
    <div className={x.block} data-explain-block={kind}>
      <div className={x.blockHead}>
        <Kick>{head}</Kick>
        {info}
      </div>
      {children}
    </div>
  );
}

/** A line of a block; `strong` — the one the block is about. */
export function Line({ strong = false, children }: { strong?: boolean; children: ReactNode }) {
  return <p className={cx(x.line, strong && x.strong)}>{children}</p>;
}

/** A block's figure with its label over it. */
export function Big({ kick, value }: { kick: string; value: string }) {
  return (
    <div className={x.big}>
      <span className={x.bigKick}>{kick}</span>
      <Figure size="m" value={value} />
    </div>
  );
}

/** The lines while a block's read is on its way: as many as the block holds, each the height of a line. */
export function Lines({ n, label }: { n: number; label: string }) {
  return (
    <div className={x.bones} role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: n }, (_, at) => (
        <span key={at} className={cx(v.bone, at % 2 === 1 && x.boneHalf)} aria-hidden="true" />
      ))}
    </div>
  );
}

/** The «i» of a block: its sentences one under another. */
export function More({ label, lines }: { label: string; lines: readonly (string | null | false)[] }) {
  return (
    <Info label={label}>
      <span className={v.infoLines}>
        {lines.filter((line): line is string => typeof line === 'string' && line.length > 0).map((line) => (
          <span key={line}>{line}</span>
        ))}
      </span>
    </Info>
  );
}

/** The agent's word on the market: whether the numbers give an edge, said once, under its own label. */
function Verdict({ line, w }: { line: string; w: W }) {
  return (
    <div className={x.verdict} role="note">
      <Kick>{w.agentKick}</Kick>
      <p className={x.say}>{line}</p>
    </div>
  );
}

/** The agent's word for a reading: no edge, an edge either way, or nothing to set beside the market. */
function verdictLine(reading: Reading | null, market: number | null, w: W, lang: Lang): string {
  if (!reading || reading.chance === null || market === null || reading.verdict === 'unknown') return w.edgeUnknown;
  const [data, said] = [digits(percentOf(reading.chance), lang), digits(percentOf(market), lang)];
  return reading.verdict === 'none' ? w.edgeNone(data, said) : reading.verdict === 'yes' ? w.edgeYes(data, said) : w.edgeNo(data, said);
}

/** A share of the price, signed: «5.0%». */
const shareText = (fraction: number) => `${(Math.abs(fraction) * 100).toFixed(1)}%`;

/** Funding a year, signed: «+12.3%». */
const fundingText = (percent: number) => `${percent >= 0 ? '+' : '−'}${Math.abs(percent).toFixed(1)}%`;

/**
 * «What the numbers say»: the coin's price now and how far the market's threshold stands from it, in the coin's usual
 * daily moves and the time left; funding here and elsewhere; the day's news; then the agent's word — the chance those
 * moves give «Yes» against the market's own, or that it sees no edge. A question not about a price gets that word
 * alone: the agent reads the market and its rule, and has no numbers to set beside them.
 */
export function DataBlock({ question, read, marketChance, endSeconds, now }: { question: PriceQuestion | null; read: Read<AssetFacts> | null; marketChance: number | null; endSeconds: number | null; now: number }) {
  const w = useWords(EXPLAIN);
  const lang = useLang();
  const info = <More label={w.dataInfo} lines={[w.dataText1, question?.touch === true && w.dataTouch, w.dataText2, w.dataText3]} />;
  if (!question || !read) {
    return (
      <Block kind="data" head={w.dataHead} info={info}>
        <Verdict line={w.notPrice} w={w} />
      </Block>
    );
  }
  const facts = read.value;
  if (!facts) {
    return (
      <Block kind="data" head={w.dataHead} info={info}>
        {read.status === 'failed' ? (
          <div className={x.down} role="status">
            <span>{w.dataDown}</span>
            <Quiet size="s" onClick={read.again}>
              {w.again}
            </Quiet>
          </div>
        ) : (
          <Lines n={4} label={w.reading} />
        )}
      </Block>
    );
  }
  const reading = dataOf(question, facts, marketChance, endSeconds, now)?.reading ?? null;
  // Every figure in English first; each line in the language's digits once, whole.
  const d = (text: string) => digits(text, lang);
  const usd = (value: number) => priceText(value, 'en');
  const gap =
    reading && reading.threshold !== null && reading.distance !== null
      ? reading.yesNow
        ? w.beyond(usd(reading.threshold))
        : (reading.way === 'down' ? w.gapDown : w.gapUp)(usd(reading.threshold), shareText(reading.distance))
      : null;
  const left = endSeconds !== null ? leftOf(endSeconds - now, w) : null;
  const moves = reading?.dayMoves != null ? [w.moves(reading.dayMoves.toFixed(1)), ...(left ? [w.left(left)] : [])].join(' · ') : null;
  const funding = facts.fundingAnnualPercent;
  const who = funding !== null && funding < 0 ? w.shortsPay : w.longsPay;
  const fundingLine = funding === null ? null : facts.fundingElsewhere ? w.fundingBoth(fundingText(funding), fundingText(facts.fundingElsewhere.annualPercent), who) : w.fundingHere(fundingText(funding), who);
  const latest = facts.news?.latest[0] ?? null;
  const credit = facts.fundingElsewhere !== null || facts.news !== null;
  return (
    <Block kind="data" head={w.dataHead} info={info}>
      {facts.price !== null ? <Line strong>{d(w.spot(question.asset, usd(facts.price)))}</Line> : null}
      {gap ? <Line>{d(gap)}</Line> : null}
      {moves ? <Line>{d(moves)}</Line> : null}
      {fundingLine ? <Line>{d(fundingLine)}</Line> : null}
      {facts.news ? <Line>{facts.news.count > 0 ? w.news(String(facts.news.count)) : w.noNews}</Line> : null}
      {latest ? (
        <a className={x.news} href={latest.url} target="_blank" rel="noopener noreferrer">
          {latest.title}
        </a>
      ) : null}
      <Verdict line={verdictLine(reading, marketChance, w, lang)} w={w} />
      {/* The credit comes with the lines it credits, read at once: no line kept for it where no source gave them. */}
      {credit ? <SourceCredit row /> : null}
    </Block>
  );
}
