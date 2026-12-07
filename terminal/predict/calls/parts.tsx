'use client';

import { useId, useMemo, useState, type ReactNode } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { Chip, Info, Kick, Quiet, cx } from '@/terminal/ui';
import { agentChance, agentSide, bankChance, chartPrice, clockOf, dollarText, fundOf, leftText, peopleOf, percentText, stageOf, usdcText, verdictOf, type CallDetail, type CallView, type Side } from './model';
import { useBars } from './useCalls';
import { CALLS } from './words';
import c from './calls.module.css';

type W = (typeof CALLS)['en'];

const MINUTE: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const MINUTE_DAY: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' };

/** A moment in the screen's own zone: «22:00» today, «22:00, 8 Dec» on another day. */
export function useMoment(): (seconds: number, withDay?: boolean) => string {
  const lang = useLang();
  return (seconds, withDay) => {
    const day = withDay ?? new Date(seconds * 1000).toDateString() !== new Date().toDateString();
    return dateText(seconds * 1000, day ? MINUTE_DAY : MINUTE, lang);
  };
}

export const sideWord = (w: W, side: Side): string => (side === 'yes' ? w.yes : w.no);

/**
 * A call's question in the person's language: the words the calls read gave it, or — when they are missing — made from
 * its rule in this screen's own words and zone.
 */
export function useQuestion(): (call: Pick<CallView, 'title' | 'asset' | 'kind' | 'threshold' | 'at'>) => string {
  const w = useWords(CALLS);
  const lang = useLang();
  const moment = useMoment();
  return (call) => {
    const given = (lang === 'uk' ? call.title.uk : call.title.en).trim();
    if (given) return given;
    return digits(w.question(call.asset, call.kind === 'price_above' ? w.above : w.below, dollarText(call.threshold), moment(call.at)), lang);
  };
}

/** A call's state in one quiet chip: mint for a hit, flare-free — a miss is said plainly, not as a danger. */
export function StateChip({ call }: { call: CallView }) {
  const w = useWords(CALLS);
  const stage = stageOf(call);
  const verdict = verdictOf(call);
  const word =
    stage === 'opening'
      ? w.sOpening
      : stage === 'collect'
        ? w.sCollect
        : stage === 'starting'
          ? w.sStarting
          : stage === 'live'
            ? w.sLive
            : stage === 'deciding'
              ? w.sDeciding
              : stage === 'void'
                ? w.sVoid
                : verdict === 'hit'
                  ? w.sHit
                  : verdict === 'miss'
                    ? w.sMiss
                    : w.result(sideWord(w, call.outcome === 'no' ? 'no' : 'yes'));
  const tone = verdict === 'hit' ? 'ok' : stage === 'collect' || stage === 'live' || stage === 'opening' ? 'warn' : 'plain';
  return (
    <Chip tone={tone} dot={stage === 'collect' || stage === 'live'}>
      {word}
    </Chip>
  );
}

/** The one clock a call has now — stakes close, trading ends, the deciding minute — or nothing. */
export function Clock({ call, now }: { call: CallView; now: number }) {
  const w = useWords(CALLS);
  const lang = useLang();
  const to = clockOf(call, now);
  if (!to) return null;
  const left = leftText(to.at - now, { h: w.uH, m: w.uM, s: w.uS });
  if (!left) return null;
  const said = to.to === 'stakes' ? w.stakesClose(left) : to.to === 'market' ? w.marketEnds(left) : w.decidesIn(left);
  return (
    <span className={c.clock} role="timer">
      {digits(said, lang)}
    </span>
  );
}

/**
 * The two-sided scale of a call: «Yes» in mint from the left, «No» in flare from the right, split as the bank stands now
 * — or, before the first stake, as the agent's chance —, with the agent's own chance marked on it and the side it
 * looks to said beside.
 */
export function ChanceScale({ call, size = 'm' }: { call: CallView; size?: 'm' | 'l' }) {
  const w = useWords(CALLS);
  const lang = useLang();
  const bank = bankChance(call);
  const yes = bank ?? call.chanceBps / 10_000;
  const side = agentSide(call);
  const mark = Math.min(98, Math.max(2, call.chanceBps / 100));
  return (
    <div className={cx(c.scale, size === 'l' && c.scaleL)}>
      <div className={c.scaleWords}>
        <span className={c.agentSays}>
          <Kick>{w.agent}</Kick>
          <span className={side === 'yes' ? c.yes : c.no}>{sideWord(w, side)}</span>
          <span className={c.dim}>{digits(w.agentChance(percentText(agentChance(call))), lang)}</span>
        </span>
        {bank !== null ? <span className={c.dim}>{digits(w.bankNow(percentText(bank)), lang)}</span> : null}
      </div>
      <div className={c.scaleBar} role="img" aria-label={w.chanceScale}>
        <span className={c.scaleYes} style={{ flexGrow: yes }} />
        <span className={c.scaleNo} style={{ flexGrow: 1 - yes }} />
        <span className={c.scaleMark} style={{ left: `${mark}%` }} aria-hidden="true" />
      </div>
    </div>
  );
}

/** The bank's two halves apart: the people's stakes, and the agent's opening — never counted as people's. */
export function Stakes({ call }: { call: CallView }) {
  const w = useWords(CALLS);
  const lang = useLang();
  const people = peopleOf(call);
  const fund = fundOf(call);
  return (
    <div className={c.stakes}>
      <span className={c.stakeRow}>
        <Kick>{w.people}</Kick>
        <span className={c.stakeFigure}>{people.total > 0n ? digits(w.peopleLine(usdcText(people.yes), usdcText(people.no)), lang) : w.peopleNone}</span>
      </span>
      {fund > 0n ? (
        <span className={c.stakeRow}>
          <Kick>{w.openedBy}</Kick>
          <span className={cx(c.stakeFigure, c.dim)}>{digits(w.fundLine(usdcText(call.fund.yes), usdcText(call.fund.no)), lang)}</span>
          <Info label={w.openedInfo}>
            <p>{w.openedText}</p>
          </Info>
        </span>
      ) : null}
    </div>
  );
}

/**
 * A market's mark price, the last day in quarter-hours, as a line — the price a call's rule reads. With a level: the
 * level as a dashed line across, the side of «Yes» faintly in mint and of «No» in flare, and the deciding minute marked
 * once it is inside the day drawn; the level is always in the box, however far the price is from it. Without one: the
 * price alone, as the agent watches it.
 */
export function PriceChart({ asset, level, above = true, at = null, until = null }: { asset: string; level: string | null; above?: boolean; at?: number | null; until?: number | null }) {
  const w = useWords(CALLS);
  const lang = useLang();
  const read = useBars(asset, until);
  const gradient = useId();
  const bars = read.value && read.value !== 'gone' ? read.value.slice(-96) : null;
  const line = level === null ? null : Number(level);
  const drawn = useMemo(() => {
    if (!bars || bars.length < 2) return null;
    const closes = bars.map((b) => b.c);
    const lineIn = line !== null && Number.isFinite(line) ? [line] : [];
    let hi = Math.max(...lineIn, ...closes);
    let lo = Math.min(...lineIn, ...closes);
    const pad = (hi - lo) * 0.12 || hi * 0.002;
    hi += pad;
    lo -= pad;
    const y = (price: number) => (1 - (price - lo) / (hi - lo)) * 100;
    const t0 = bars[0]!.t;
    const tLast = bars[bars.length - 1]!.t;
    // The deciding minute widens the box when it is within a few hours ahead, so the person sees the road left.
    const t1 = at !== null && at * 1000 > tLast && at * 1000 <= tLast + 6 * 3_600_000 ? at * 1000 : tLast;
    const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * 100;
    const points = bars.map((b) => `${x(b.t).toFixed(2)},${y(b.c).toFixed(2)}`).join(' ');
    const last = bars[bars.length - 1]!;
    const atX = at !== null && at * 1000 >= t0 && at * 1000 <= t1 ? x(at * 1000) : null;
    return { points, levelY: lineIn.length ? y(lineIn[0]!) : null, lastY: y(last.c), lastX: x(last.t), last: last.c, atX };
  }, [bars, line, at]);
  return (
    <div className={c.chart} data-state={drawn ? 'live' : read.status}>
      {drawn ? (
        <>
          <svg className={c.chartSvg} viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={w.chartOf(asset)}>
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" className={c.fillTop} />
                <stop offset="1" className={c.fillFoot} />
              </linearGradient>
            </defs>
            {drawn.levelY !== null ? (
              <>
                <rect className={above ? c.zoneYes : c.zoneNo} x="0" y="0" width="100" height={drawn.levelY} />
                <rect className={above ? c.zoneNo : c.zoneYes} x="0" y={drawn.levelY} width="100" height={100 - drawn.levelY} />
              </>
            ) : null}
            <polygon className={c.area} points={`0,100 ${drawn.points} ${drawn.lastX.toFixed(2)},100`} fill={`url(#${gradient})`} />
            <polyline className={c.line} points={drawn.points} vectorEffect="non-scaling-stroke" />
            {drawn.levelY !== null ? <line className={c.levelLine} x1="0" x2="100" y1={drawn.levelY} y2={drawn.levelY} vectorEffect="non-scaling-stroke" /> : null}
            {drawn.atX !== null ? <line className={c.atLine} x1={drawn.atX} x2={drawn.atX} y1="0" y2="100" vectorEffect="non-scaling-stroke" /> : null}
          </svg>
          {drawn.levelY !== null && level !== null ? (
            <span className={c.levelTag} style={{ top: `${drawn.levelY}%` }}>
              {digits(w.level(dollarText(level)), lang)}
            </span>
          ) : null}
          {until === null ? (
            <span className={c.nowTag} style={{ top: `${drawn.lastY}%`, left: `${Math.min(drawn.lastX, 100)}%` }} data-edge={drawn.lastX > 70 ? '' : undefined}>
              {digits(w.now(chartPrice(drawn.last)), lang)}
            </span>
          ) : null}
        </>
      ) : read.status === 'failed' ? (
        <span className={c.chartDown} role="status">
          <span>{w.chartDown}</span>
          <Quiet size="s" onClick={read.again}>
            {w.again}
          </Quiet>
        </span>
      ) : (
        <span className={c.chartBones} aria-busy="true" role="status" aria-label={w.reading} />
      )}
    </div>
  );
}

/** A call's chart: its market, its level, its deciding minute; a decided call's day ends where its result was read. */
export function CallChart({ call }: { call: CallView }) {
  const done = stageOf(call) === 'result' || stageOf(call) === 'void';
  return <PriceChart asset={call.asset} level={call.threshold} above={call.kind === 'price_above'} at={call.at} until={done ? call.at : null} />;
}

/** A row of figures behind an «i»: names and values, a row without a value left out; a value may be a link. */
export function Facts({ rows }: { rows: readonly (readonly [string, string | null, string?])[] }) {
  const shown = rows.filter((row) => row[1] !== null && row[1] !== '');
  return (
    <dl className={c.facts}>
      {shown.map(([name, value, href]) => (
        <div key={name} className={c.fact}>
          <dt>{name}</dt>
          <dd>
            {href ? (
              <a href={href} target="_blank" rel="noreferrer">
                {value}
              </a>
            ) : (
              value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const shortHash = (text: string) => (text.length > 16 ? `${text.slice(0, 8)}…${text.slice(-6)}` : text);
const pct = (n: number | null, places = 1) => (n === null || !Number.isFinite(n) ? null : `${(n * 100).toFixed(places)}%`);

/**
 * What stands behind «About this call»: what decides and its second source, who judges, the moments, the figures the
 * agent counted from, the rule's fingerprint, and the opening and the result as they stand on chain.
 */
export function About({ call }: { call: CallDetail }) {
  const w = useWords(CALLS);
  const lang = useLang();
  const moment = useMoment();
  const n = (text: string | null) => (text === null ? null : digits(text, lang));
  const dir = call.kind === 'price_above' ? w.above : w.below;
  const inputs = call.inputs as Readonly<{ price?: number; volatilityDay?: number; move24h?: number | null; fundingAnnualPercent?: number | null }>;
  const gap = typeof call.rule?.check?.max_gap_bps === 'number' ? String(call.rule.check.max_gap_bps / 100) : null;
  return (
    <Facts
      rows={[
        [w.fRule, n(w.ruleText(call.asset, dir, dollarText(call.threshold), moment(call.at, true)))],
        [w.fCheck, gap ? n(w.checkText(gap)) : null],
        [w.fJudge, w.judgeText],
        [w.fStakesClose, n(moment(call.commitEndTs, true))],
        [w.fMarketEnds, n(moment(call.marketEndTs, true))],
        [w.fDecides, n(moment(call.at, true))],
        [w.fPrice, typeof inputs.price === 'number' ? n(`$${inputs.price}`) : null],
        [w.fSwing, n(pct(typeof inputs.volatilityDay === 'number' ? inputs.volatilityDay : null))],
        [w.fMove, n(pct(typeof inputs.move24h === 'number' ? inputs.move24h : null))],
        [w.fFunding, typeof inputs.fundingAnnualPercent === 'number' ? n(`${inputs.fundingAnnualPercent.toFixed(1)}%`) : null],
        [w.fWords, call.wordsBy === 'model' ? w.wordsModel : w.wordsTemplate],
        [w.fFingerprint, shortHash(call.ruleHash)],
        [w.fOpened, call.openSignature ? shortHash(call.openSignature) : null, call.openSignature ? explorerTxUrl('mainnet', call.openSignature) : undefined],
        [w.fResult, call.resultSignature ? shortHash(call.resultSignature) : null, call.resultSignature ? explorerTxUrl('mainnet', call.resultSignature) : undefined],
      ]}
    />
  );
}

/** «Share»: the phone's own sheet where there is one, else the link copied — said once, quietly. */
export function Share({ url, text }: { url: string; text: string }) {
  const w = useWords(CALLS);
  const [copied, setCopied] = useState(false);
  const share = async () => {
    try {
      if (navigator.share) return void (await navigator.share({ url, text }));
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      /* the sheet was closed: nothing to say */
    }
  };
  return (
    <Quiet size="s" onClick={() => void share()}>
      {copied ? w.copied : w.share}
    </Quiet>
  );
}

/** One line where content would stand — empty, or did not load (flare) — and its one way on beside it. */
export function Nothing({ line, down = false, children }: { line: string; down?: boolean; children?: ReactNode }) {
  return (
    <div className={c.nothing} role="status" data-down={down ? '' : undefined}>
      <span>{line}</span>
      {children}
    </div>
  );
}
