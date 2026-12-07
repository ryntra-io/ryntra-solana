'use client';

import { useId, useMemo, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang, type Lang } from '@/city/lib/i18n/lang';
import type { Calls, Marks } from '@/lib/futures-journal/review';
import {
  strengthOf,
  type HoldBucket,
  type LabelSliceKey,
  type NoteLabelsLike,
  type PlannedRisks,
  type SliceTarget,
  type StrengthSlice,
  type Weekday,
} from '@/lib/futures-journal/strength';
import type { Trip } from '@/lib/futures-journal/trips';
import { ExplainBox, ExplainButton } from '@/terminal/coin/parts';
import { Kick, Panel, Tabs, cx } from '@/terminal/ui';
import { dollars, percentText } from '../../figures';
import { barShare, offsetAt } from '../journal-view';
import { STRENGTH } from './words';
import s from './strength.module.css';

type SW = (typeof STRENGTH)['en'];
type TabId = 'side' | 'hold' | 'weekday' | 'label';

export type SliceFilterChoice = Readonly<{
  kind: 'slice';
  id: string;
  target: SliceTarget;
}>;

function holdWord(hold: HoldBucket, sw: SW): string {
  switch (hold) {
    case 'under5m':
      return sw.holdUnder5m;
    case '5mTo30m':
      return sw.hold5mTo30m;
    case '30mTo4h':
      return sw.hold30mTo4h;
    case 'over4h':
      return sw.holdOver4h;
  }
}

function weekdayWord(weekday: Weekday, sw: SW): string {
  const keys: readonly (keyof SW)[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  return sw[keys[weekday]] as string;
}

function labelWord(label: LabelSliceKey, sw: SW): string {
  switch (label) {
    case 'fromCall':
      return sw.fromCall;
    case 'list':
      return sw.fromList;
    case 'off':
      return sw.offList;
    case 'tag:plan':
      return sw.tagPlan;
    case 'tag:rules':
      return sw.tagRules;
    case 'tag:fomo':
      return sw.tagFomo;
    case 'tag:early':
      return sw.tagEarly;
    case 'tag:late':
      return sw.tagLate;
    case 'tag:size':
      return sw.tagSize;
  }
}

export function sliceTitleOf(target: SliceTarget, sw: SW): string {
  switch (target.kind) {
    case 'side':
      return target.side === 'long' ? sw.long : sw.short;
    case 'hold':
      return holdWord(target.hold, sw);
    case 'weekday':
      return weekdayWord(target.weekday, sw);
    case 'market':
      return target.symbol;
    case 'stop':
      return target.stop === 'fired' ? sw.stopFired : target.stop === 'set' ? sw.stopSet : target.stop === 'none' ? sw.stopNone : sw.stopUnknown;
    case 'label':
      return labelWord(target.label, sw);
    case 'marketSide':
      return `${target.symbol} · ${target.side === 'long' ? sw.long : sw.short}`;
    case 'marketSideHold':
      return `${target.symbol} · ${target.side === 'long' ? sw.long : sw.short} · ${holdWord(target.hold, sw)}`;
  }
}

function rText(value: number, lang: Lang): string {
  const rounded = Math.round(value * 100) / 100;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return digits(`${sign}${Math.abs(rounded).toFixed(2)}R`, lang);
}

function avgFigure(slice: StrengthSlice, sw: SW, lang: Lang): string {
  if (slice.avgR !== null) return sw.avgR(rText(slice.avgR, lang));
  return sw.perTrade(dollars(slice.expectancyUsd, lang, true));
}

export function StrengthPanel({
  trips,
  own,
  marks,
  calls,
  notes,
  risks,
  activeId,
  onSelectSlice,
}: {
  trips: readonly Trip[];
  own: boolean;
  marks: Marks;
  calls: Calls;
  notes: NoteLabelsLike;
  risks: PlannedRisks;
  activeId: string | null;
  onSelectSlice: (filter: SliceFilterChoice | null) => void;
}) {
  const sw = useWords(STRENGTH);
  const lang = useLang();
  const howId = useId();
  const [how, setHow] = useState(false);
  const [tab, setTab] = useState<TabId>('side');
  const effectiveTab: TabId = !own && tab === 'label' ? 'side' : tab;

  const report = useMemo(
    () => strengthOf(trips, { offset: offsetAt, marks, calls, notes, risks }),
    [trips, marks, calls, notes, risks],
  );

  const tabItems = useMemo(
    () => [
      { id: 'side' as const, label: sw.tabSide },
      { id: 'hold' as const, label: sw.tabHold },
      { id: 'weekday' as const, label: sw.tabWeekday },
      ...(own ? [{ id: 'label' as const, label: sw.tabLabel }] : []),
    ],
    [sw, own],
  );

  const currentPool = useMemo((): readonly StrengthSlice[] => {
    if (effectiveTab === 'side') {
      /* Side overall plus eligible Market × Side pairs right under them. */
      return [...report.sides, ...report.marketSides.filter((one) => one.eligible)];
    }
    if (effectiveTab === 'hold') return report.holds;
    if (effectiveTab === 'weekday') return report.weekdays;
    return report.labels;
  }, [effectiveTab, report]);

  const eligibleRows = useMemo(() => currentPool.filter((slice) => slice.eligible), [currentPool]);
  const hiddenBelowCount = useMemo(
    () => currentPool.filter((slice) => slice.trades > 0 && !slice.eligible).length,
    [currentPool],
  );
  const barValues = useMemo(() => eligibleRows.map((slice) => slice.netUsd), [eligibleRows]);

  const toggleSlice = (slice: StrengthSlice) => {
    if (activeId === slice.id) {
      onSelectSlice(null);
      return;
    }
    onSelectSlice({
      kind: 'slice',
      id: slice.id,
      target: slice.target,
    });
  };

  return (
    <Panel pad="l" gap={16} edge label={sw.title} className={s.panel}>
      <div className={s.head} data-journal-strength="">
        <span className={s.kickRow}>
          <Kick>{sw.title}</Kick>
          <ExplainButton label={sw.how} open={how} controls={howId} onToggle={() => setHow((was) => !was)} />
        </span>
        <span className={s.grow} />
        {report.enough ? <Tabs bare label={sw.title} value={effectiveTab} onChange={setTab} items={tabItems} /> : null}
      </div>

      {how ? (
        <ExplainBox id={howId}>
          <span className={s.how}>
            <span>{sw.how1}</span>
            <span>{sw.how2}</span>
            <span>{sw.how3}</span>
            <span>{sw.how4}</span>
          </span>
        </ExplainBox>
      ) : null}

      {!report.enough ? (
        <p className={s.empty} role="status">
          {sw.tooFew}
        </p>
      ) : (
        <>
          {report.best || report.worst ? (
            <div className={s.callouts}>
              {report.best ? (
                <CalloutCard
                  kicker={sw.strongest}
                  slice={report.best}
                  tone="up"
                  active={activeId === report.best.id}
                  onSelect={() => toggleSlice(report.best as StrengthSlice)}
                  sw={sw}
                  lang={lang}
                />
              ) : null}
              {report.worst ? (
                <CalloutCard
                  kicker={sw.leak}
                  slice={report.worst}
                  tone="down"
                  active={activeId === report.worst.id}
                  onSelect={() => toggleSlice(report.worst as StrengthSlice)}
                  sw={sw}
                  lang={lang}
                />
              ) : null}
            </div>
          ) : null}

          {eligibleRows.length === 0 ? (
            <p className={s.empty} role="status">
              {sw.noneEligible}
            </p>
          ) : (
            <div className={s.rows}>
              {eligibleRows.map((slice) => {
                const name = sliceTitleOf(slice.target, sw);
                const active = activeId === slice.id;
                const pct = slice.winRate === null ? '—' : percentText(slice.winRate * 100, lang, 0);
                return (
                  <button
                    key={slice.id}
                    type="button"
                    className={s.row}
                    aria-pressed={active}
                    onClick={() => toggleSlice(slice)}
                  >
                    <span className={s.name}>{name}</span>
                    <span className={s.bar} aria-hidden="true">
                      <i
                        data-tone={slice.netUsd >= 0 ? 'up' : 'down'}
                        style={{ width: `${Math.max(3, barShare(slice.netUsd, barValues) * 100)}%` }}
                      />
                    </span>
                    <span className={s.meta}>
                      {sw.winsShare(digits(String(slice.wins), lang), digits(String(slice.trades), lang), pct)}
                    </span>
                    <span className={s.avg}>{avgFigure(slice, sw, lang)}</span>
                    <span className={cx(s.net, slice.netUsd > 0 && s.up, slice.netUsd < 0 && s.down)}>
                      {dollars(slice.netUsd, lang, true)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {hiddenBelowCount > 0 ? <p className={s.footNote}>{sw.hiddenBelow(digits(String(hiddenBelowCount), lang))}</p> : null}
        </>
      )}
    </Panel>
  );
}

function CalloutCard({
  kicker,
  slice,
  tone,
  active,
  onSelect,
  sw,
  lang,
}: {
  kicker: string;
  slice: StrengthSlice;
  tone: 'up' | 'down';
  active: boolean;
  onSelect: () => void;
  sw: SW;
  lang: Lang;
}) {
  const name = sliceTitleOf(slice.target, sw);
  const primary = slice.avgR !== null ? rText(slice.avgR, lang) : dollars(slice.expectancyUsd, lang, true);
  const pct = slice.winRate === null ? '—' : percentText(slice.winRate * 100, lang, 0);
  return (
    <button
      type="button"
      className={s.callout}
      data-tone={tone}
      aria-pressed={active}
      onClick={onSelect}
    >
      <Kick>{kicker}</Kick>
      <span className={s.calloutTitle}>{name}</span>
      <span className={s.calloutStats}>
        <span className={cx(s.calloutMain, tone === 'up' ? s.up : s.down)}>{primary}</span>
        <span className={s.calloutSub}>{dollars(slice.netUsd, lang, true)}</span>
        <span>{sw.winsShare(digits(String(slice.wins), lang), digits(String(slice.trades), lang), pct)}</span>
      </span>
    </button>
  );
}
