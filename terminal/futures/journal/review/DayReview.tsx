'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { Lang } from '@/city/lib/i18n/langs';
import type { JournalHistory } from '@/lib/futures-journal/read';
import { callGroups, dayReview, figuresKey, listGroups, reviewDays, type Calls, type DayReview as Review, type Group, type Marks, type TripLine } from '@/lib/futures-journal/review';
import { callsOf, marksOf } from '@/lib/futures-journal/review-marks';
import { QUESTION_MAX, ruleTopicOf, ruleWords } from '@/lib/futures-journal/review-text';
import type { Trip, Trips } from '@/lib/futures-journal/trips';
import { ExplainBox, ExplainButton, Rows } from '@/terminal/coin/parts';
import { Action, Figure, Icon, Kick, Panel, Quiet, TextField, Tile } from '@/terminal/ui';
import { dollars } from '../../figures';
import { keepRule, nextDay, readEntriesOf, ruleKept } from '../../before/kept';
import { dayOf } from '../../today/day-list';
import { offsetAt } from '../journal-view';
import { deviceStorage } from '../notes';
import { JOURNAL } from '../words';
import { askCoach, useReview, type CoachAnswer, type ReviewWhy } from './useReview';
import { REVIEW } from './words';
import r from './review.module.css';

type RW = (typeof REVIEW)['en'];

/** Words are written for a day up to two weeks back: the server reads no further for them. */
const WORDS_DAYS = 14;
const DAY_MS = 86_400_000;

const tone = (value: number | null | undefined): 'up' | 'down' | undefined => (value === null || value === undefined || value === 0 ? undefined : value > 0 ? 'up' : 'down');
const dayOffset = (day: string): number => offsetAt(Date.parse(`${day}T12:00:00Z`));

function heldText(ms: number | null, rw: RW, lang: Lang): string {
  if (ms === null) return '—';
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return rw.minutes(digits(String(minutes), lang));
  return rw.hours(digits(String(Math.floor(minutes / 60)), lang), digits(String(minutes % 60), lang));
}

/** The result on risk to the hundredth: a day's average is often a fraction of one R. */
const rRounded = (value: number | null): number | null => (value === null ? null : Math.round(value * 100) / 100);

function rText(value: number | null, lang: Lang): string {
  const shown = rRounded(value);
  if (shown === null) return '—';
  return digits(`${shown > 0 ? '+' : shown < 0 ? '−' : ''}${Math.abs(shown).toFixed(2)}R`, lang);
}

/**
 * The day's review: three figures the code counted, three sentences written from them alone — what worked, what cost
 * money, one rule for tomorrow — and one action, the rule into tomorrow's plan. The rest behind «Details»; under it,
 * a question about the person's own trades, answered from the journal only.
 */
export function DayReview({ trips, history, wallet, own, period }: { trips: Trips; history: JournalHistory; wallet: string; own: boolean; period: readonly Trip[] }) {
  const rw = useWords(REVIEW);
  const jw = useWords(JOURNAL);
  const lang = useLang();
  const locale: 'en' | 'uk' = lang === 'uk' ? 'uk' : 'en';
  const days = useMemo(() => reviewDays(trips.closed, offsetAt), [trips.closed]);
  const [chosen, setChosen] = useState<string | null>(null);
  const day = chosen && days.includes(chosen) ? chosen : (days[0] ?? null);
  const at = day ? days.indexOf(day) : -1;

  const [entries, setEntries] = useState<ReturnType<typeof readEntriesOf>>([]);
  useEffect(() => setEntries(readEntriesOf(deviceStorage(), wallet)), [wallet, trips]);
  const marks: Marks = useMemo(() => marksOf(trips.closed, entries), [trips.closed, entries]);
  const calls: Calls = useMemo(() => callsOf(trips.closed, entries), [trips.closed, entries]);

  const offset = day ? dayOffset(day) : 0;
  const review = useMemo(
    () => (day ? dayReview({ trips: trips.closed, day, offset, orders: history.ordersFrom === null ? null : history.orders, marks, calls }) : null),
    [day, offset, trips.closed, history, marks, calls],
  );
  const periodGroups = useMemo(() => ({ ...listGroups(period, marks), ...callGroups(period, calls) }), [period, marks, calls]);
  const key = useMemo(() => (own && day ? { wallet, day, offset, locale } : null), [own, day, wallet, offset, locale]);
  const { state, write } = useReview(key);

  const [how, setHow] = useState(false);
  const [details, setDetails] = useState(false);
  const howId = useId();
  const detailsId = useId();

  if (!day || !review) return null;

  const words = state.words && state.words.day === day ? state.words : null;
  const fresh = words !== null && words.figures === figuresKey(review);
  const today = dayOf(Date.now());
  const writable = own && state.price !== null && Date.parse(`${day}T12:00:00Z`) >= Date.parse(`${today}T12:00:00Z`) - WORDS_DAYS * DAY_MS;
  const rule = fresh && words ? words.rule : ruleWords(ruleTopicOf(review), locale);
  const showRule = own && (fresh || !writable);
  const forDay = nextDay(day) >= today ? nextDay(day) : today;
  const about = (text: string) => (review.partial ? jw.about(text) : text);
  const dayName = dateText(Date.parse(`${day}T12:00:00Z`), { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }, lang);

  return (
    <Panel tone="hi" pad="l" gap={16} edge label={rw.title} className={r.review}>
      <div className={r.head}>
        <span className={r.kick}>
          <Kick>{rw.title}</Kick>
          <ExplainButton label={rw.how} open={how} controls={howId} onToggle={() => setHow((was) => !was)} />
        </span>
        <span className={r.grow} />
        <Quiet size="s" aria-label={rw.dayBack} disabled={at >= days.length - 1} onClick={() => setChosen(days[at + 1])}>
          <Icon name="back" size="s" />
        </Quiet>
        <span className={r.day}>{dayName}</span>
        <Quiet size="s" aria-label={rw.dayOn} disabled={at <= 0} onClick={() => setChosen(days[at - 1])}>
          <Icon name="arrow" size="s" />
        </Quiet>
      </div>
      {how ? (
        <ExplainBox id={howId}>
          <span className={r.how}>
            <span>{rw.how1}</span>
            <span>{rw.how2}</span>
            <span>{rw.how3}</span>
            <span>{rw.how4}</span>
          </span>
        </ExplainBox>
      ) : null}
      {/* Two columns on a desk — the result, the words and the action on the left; the figures, «Details» and the question
          on the right — so neither the words nor the action run the width of a wide window. One column below, the figures
          right after the result: the order of the tab key is the order on screen either way. */}
      <div className={r.body}>
        <div className={r.left}>
          <div className={r.main}>
            <Kick>{rw.result}</Kick>
            <Figure value={about(dollars(review.netUsd, lang, true))} size="l" tone={tone(review.netUsd)} />
          </div>
          {fresh && words ? (
            <div className={r.sentences}>
              <Sentence label={rw.worked} text={words.worked} />
              <Sentence label={rw.cost} text={words.cost} />
              <Sentence label={rw.rule} text={words.rule} />
            </div>
          ) : showRule ? (
            <div className={r.sentences}>
              <Sentence label={rw.rule} text={rule} />
            </div>
          ) : null}
          {own ? <Act words={fresh} stale={words !== null && !fresh} writable={writable} price={state.price} status={state.status} why={state.why} onWrite={() => void write(marks)} wallet={wallet} rule={rule} forDay={forDay} showRule={showRule} /> : null}
        </div>
        <div className={r.right}>
          <div className={r.tiles}>
            <Tile label={rw.inProfit} value={rw.ofTrades(digits(String(review.wins), lang), digits(String(review.trades), lang))} />
            <Tile label={rw.onRisk} value={rText(review.avgR, lang)} tone={tone(rRounded(review.avgR))} />
            {/* The trades from the agent's calls beside the person's own, on a day that has one from a call. */}
            {review.fromCalls ? (
              <>
                <Tile label={rw.fromCalls(digits(String(review.fromCalls.trades), lang))} value={dollars(review.fromCalls.netUsd, lang, true)} tone={tone(review.fromCalls.netUsd)} />
                <Tile label={rw.ownTrades(digits(String(review.own?.trades ?? 0), lang))} value={review.own ? dollars(review.own.netUsd, lang, true) : rw.none} tone={tone(review.own?.netUsd)} />
              </>
            ) : null}
          </div>
          <div className={r.foot}>
            <Quiet size="s" aria-expanded={details} aria-controls={details ? detailsId : undefined} onClick={() => setDetails((was) => !was)}>
              {rw.details}
              <Icon name="chevron" size="s" className={r.mark} />
            </Quiet>
          </div>
          {details ? (
            <div id={detailsId} className={r.details}>
              <Rows rows={detailRows(review, periodGroups, rw, lang)} />
            </div>
          ) : null}
          {own && state.ask !== null ? <Coach price={state.ask} marks={marks} locale={locale} /> : null}
        </div>
      </div>
    </Panel>
  );
}

function Sentence({ label, text }: { label: string; text: string }) {
  return (
    <p className={r.sentence}>
      <Kick>{label}</Kick>
      <span>{text}</span>
    </p>
  );
}

const WHY_WORDS: Readonly<Record<ReviewWhy, keyof RW>> = { busy: 'busy', noCredits: 'noCredits', notWritten: 'notWritten', failed: 'failed', walletNo: 'walletNo' };

/** The one action: the day's words at the price shown, then the rule into tomorrow's plan. */
function Act({ words, stale, writable, price, status, why, onWrite, wallet, rule, forDay, showRule }: { words: boolean; stale: boolean; writable: boolean; price: number | null; status: 'reading' | 'ready' | 'writing'; why: ReviewWhy | null; onWrite: () => void; wallet: string; rule: string; forDay: string; showRule: boolean }) {
  const rw = useWords(REVIEW);
  const lang = useLang();
  const [planned, setPlanned] = useState(false);
  useEffect(() => setPlanned(ruleKept(deviceStorage(), wallet, { forDay, text: rule })), [wallet, forDay, rule]);
  const said = why ? (rw[WHY_WORDS[why]] as string) : null;
  const credits = digits(String(price ?? 0), lang);
  if (!showRule && writable && price !== null) {
    return (
      <div className={r.act}>
        {stale ? <p className={r.note}>{rw.changed}</p> : null}
        <Action busy={status === 'writing'} disabled={status !== 'ready'} onClick={onWrite}>
          {stale ? rw.writeAgain(credits) : rw.write(credits)}
        </Action>
        {said ? (
          <p className={r.why} role="status">
            {said}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className={r.act}>
      {words ? null : said ? (
        <p className={r.why} role="status">
          {said}
        </p>
      ) : null}
      <Action disabled={planned} onClick={() => setPlanned(keepRule(deviceStorage(), wallet, { forDay, text: rule }))}>
        {planned ? rw.planned : rw.plan}
      </Action>
    </div>
  );
}

function groupText(group: Group | null, rw: RW, lang: Lang): string {
  return group ? rw.group(digits(String(group.trades), lang), dollars(group.netUsd, lang, true)) : rw.none;
}

function linesText(lines: readonly TripLine[], rw: RW, lang: Lang): string {
  if (!lines.length) return rw.none;
  return lines
    .slice(0, 3)
    .map((one) => rw.line(one.symbol, one.side === 'long' ? rw.long : rw.short, dollars(one.netUsd, lang, true)))
    .join(', ');
}

function detailRows(review: Review, period: Readonly<{ list: Group | null; off: Group | null; fromCalls: Group | null; own: Group | null }>, rw: RW, lang: Lang): (readonly [string, string])[] {
  const rows: (readonly [string, string])[] = [
    [rw.largestPlus, review.best ? linesText([review.best], rw, lang) : rw.none],
    [rw.largestMinus, review.worst ? linesText([review.worst], rw, lang) : rw.none],
    [rw.fees, dollars(-review.feesUsd, lang, true)],
    [rw.funding, dollars(review.fundingUsd, lang, true)],
    [rw.held, heldText(review.avgHeldMs, rw, lang)],
    [rw.noStop, linesText(review.noStop, rw, lang)],
    [rw.rightAfter, linesText(review.rightAfter, rw, lang)],
  ];
  if (review.list || review.off) rows.push([rw.listDay, groupText(review.list, rw, lang)], [rw.offDay, groupText(review.off, rw, lang)]);
  if (period.list || period.off) rows.push([rw.listPeriod, groupText(period.list, rw, lang)], [rw.offPeriod, groupText(period.off, rw, lang)]);
  if (period.fromCalls) rows.push([rw.callsPeriod, groupText(period.fromCalls, rw, lang)], [rw.ownPeriod, groupText(period.own, rw, lang)]);
  return rows;
}

/** A question about the person's own trades of the last month: one short answer from the journal, or «not in it». */
function Coach({ price, marks, locale }: { price: number; marks: Marks; locale: 'en' | 'uk' }) {
  const rw = useWords(REVIEW);
  const lang = useLang();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<CoachAnswer | null>(null);
  const ask = async () => {
    if (!question.trim() || busy) return;
    setBusy(true);
    setAnswer(null);
    const said = await askCoach({ question: question.trim(), offset: offsetAt(Date.now()), locale, acceptCredits: price, marks });
    setAnswer(said);
    setBusy(false);
  };
  const said = answer === null ? null : answer.kind === 'answer' ? answer.text : answer.kind === 'empty' ? rw.noTrades : answer.kind === 'none' ? rw.notInJournal : (rw[WHY_WORDS[answer.why]] as string);
  return (
    <div className={r.coach}>
      <Quiet size="s" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((was) => !was)}>
        {rw.coach}
        <Icon name="chevron" size="s" className={r.mark} />
      </Quiet>
      {open ? (
        <div id={id} className={r.coachBody}>
          <TextField label={rw.question} value={question} onChange={setQuestion} placeholder={rw.questionHint} max={QUESTION_MAX} />
          <div className={r.coachAsk}>
            <Quiet size="s" disabled={busy || !question.trim()} aria-busy={busy || undefined} onClick={() => void ask()}>
              {busy ? rw.asking : rw.ask(digits(String(price), lang))}
            </Quiet>
          </div>
          {said ? (
            <p className={r.answer} role="status" data-tone={answer?.kind === 'refused' ? 'fail' : answer?.kind === 'answer' ? undefined : 'quiet'}>
              {said}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
