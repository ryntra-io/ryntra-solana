'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { Lang } from '@/city/lib/i18n/langs';
import { useWallet } from '@/city/lib/trade/wallet';
import { tripsCsv } from '@/lib/futures-journal/csv';
import { covers } from '@/lib/futures-journal/read';
import type { Calls, Marks } from '@/lib/futures-journal/review';
import { callsOf, entryOf, marksOf, type EntryRecord } from '@/lib/futures-journal/review-marks';
import { byHour, byMarket, byStop, curveOf, dayKey, daysOf, monthOf, monthStep, summaryOf, tradesByDay, type CurvePoint, type Slice } from '@/lib/futures-journal/stats';
import { strengthOf, tradeR, type PlannedRisks } from '@/lib/futures-journal/strength';
import type { StopState, Trip } from '@/lib/futures-journal/trips';
import { ExplainBox, ExplainButton } from '@/terminal/coin/parts';
import { ActSheet } from '@/terminal/portfolio/Acts';
import { AddressField } from '@/terminal/portfolio/Lookup';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, ActionBody, Cell, Figure, Icon, Info, Kick, ListRow, Page, PageHead, Panel, Quiet, QuietLink, Table, TableHead, TableRow, Tabs, Tile, cx, usdText } from '@/terminal/ui';
import { readEntriesOf } from '../before/kept';
import { amountText, dollars, percentText, perpPrice } from '../figures';
import { FuturesViews } from '../FuturesViews';
import { barShare, inPeriod, journalHref, labelKey, offsetAt, periodStart, PERIODS, shortAddress, stopKey, zoneName, type Period } from './journal-view';
import { deviceStorage, floorOf, readFloors, readNotes, writeNote, type FloorMark, type TripNote, type TripNotes } from './notes';
import { DayReview } from './review/DayReview';
import { StrengthPanel, sliceTitleOf, type SliceFilterChoice } from './strength/StrengthPanel';
import { STRENGTH } from './strength/words';
import { TripCard } from './TripCard';
import { useJournal } from './useJournal';
import { JOURNAL } from './words';
import j from './journal.module.css';

type DayFilterChoice = Readonly<{ kind: 'day'; id: string; day: string }>;
type FilterChoice = SliceFilterChoice | DayFilterChoice;

/** Days of trades shown at first; the rest one tap away. */
const DAYS_SHOWN = 7;

/**
 * The futures journal (`/futures/journal`): every trade of a wallet on Phoenix, built by itself from the wallet's own
 * fills — no trade is typed in. Day review on top, five summary figures and the running result, strong side & leaks by
 * side / hold / weekday / label, the calendar of days, where the money goes (markets, hours, the stop), and the trades
 * by day; a trade opens its interactive replay with its fills, stop, entry reason, device note/labels, 720 × 1280 clip
 * and card for X. Any Phoenix address reads: Phoenix's reads are public, nothing is signed.
 */
export function JournalScreen({ owner, trip, clip = false }: { owner: string | null; trip: string | null; clip?: boolean }) {
  const w = useWords(JOURNAL);
  const sw = useWords(STRENGTH);
  const lang = useLang();
  const narrow = useNarrow();
  const router = useRouter();
  const wallet = useWallet((st) => st.connection?.address ?? null);
  const viewed = owner ?? wallet;
  const own = viewed !== null && viewed === wallet;
  const [period, setPeriod] = useState<Period>('30');
  const [filterChoice, setFilterChoice] = useState<FilterChoice | null>(null);
  const { state, reread, older } = useJournal(viewed, period === 'all' ? null : Number(period));
  const [notes, setNotes] = useState<Readonly<{ wallet: string; notes: TripNotes }> | null>(null);

  // Trades opened «with a floor», kept on this device beside the notes.
  const [floors, setFloors] = useState<readonly FloorMark[]>([]);

  useEffect(() => {
    if (own && viewed) {
      setNotes({ wallet: viewed, notes: readNotes(deviceStorage(), viewed) });
      setFloors(readFloors(deviceStorage(), viewed));
    } else {
      setNotes(null);
      setFloors([]);
    }
  }, [own, viewed]);

  useEffect(() => {
    setFilterChoice(null);
  }, [viewed, period]);

  const currentNotes: TripNotes = useMemo(
    () => (own && notes && notes.wallet === viewed ? notes.notes : {}),
    [own, notes, viewed],
  );

  const noteOf = useCallback(
    (id: string): TripNote => (own ? (currentNotes[id] ?? { note: '', labels: [] }) : { note: '', labels: [] }),
    [own, currentNotes],
  );

  const saveNote = useCallback(
    (id: string, next: TripNote) => {
      if (!own || !viewed) return;
      setNotes({ wallet: viewed, notes: writeNote(deviceStorage(), viewed, id, next) });
    },
    [own, viewed],
  );

  const show = (address: string) => router.push(journalHref(address));
  const tripHref = (id: string | null, withClip = false) => {
    const query = new URLSearchParams();
    if (owner) query.set('owner', owner);
    if (id) query.set('trip', id);
    if (id && withClip && own) query.set('clip', '1');
    const text = query.toString();
    return `/futures/journal${text ? `?${text}` : ''}`;
  };
  const closeTrip = () => router.replace(tripHref(null), { scroll: false });

  const readyTrips = state?.status === 'ready' ? state.trips : null;
  const all = useMemo(() => (readyTrips ? [...readyTrips.closed, ...readyTrips.open] : []), [readyTrips]);
  const selected = trip ? (all.find((one) => one.id === trip) ?? null) : null;

  /* Device records of entries sent from the ticket: strictly read only when inspecting the person's own wallet. */
  const [entries, setEntries] = useState<readonly EntryRecord[]>([]);
  useEffect(() => setEntries(own && viewed ? readEntriesOf(deviceStorage(), viewed) : []), [own, viewed, readyTrips]);

  const marks: Marks = useMemo(() => (own ? marksOf(all, entries) : {}), [own, all, entries]);
  const calls: Calls = useMemo(() => (own ? callsOf(all, entries) : {}), [own, all, entries]);
  const entriesByTrip = useMemo(() => {
    if (!own) return {};
    const map: Record<string, EntryRecord> = {};
    for (const one of all) {
      const rec = entryOf(one, entries);
      if (rec) map[one.id] = rec;
    }
    return map;
  }, [own, all, entries]);
  const plannedRisks: PlannedRisks = useMemo(() => {
    if (!own) return {};
    const map: Record<string, number> = {};
    for (const [id, rec] of Object.entries(entriesByTrip)) {
      if (rec.riskUsd !== null && rec.riskUsd > 0) map[id] = rec.riskUsd;
    }
    return map;
  }, [own, entriesByTrip]);

  const ready = state?.status === 'ready' ? state : null;
  const trips = ready?.trips ?? null;
  const now = Date.now();
  const shown = useMemo(() => (trips ? inPeriod(trips.closed, period, Date.now()) : []), [trips, period]);

  const liveStrength = useMemo(
    () => strengthOf(shown, { offset: offsetAt, marks, calls, notes: currentNotes, risks: plannedRisks }),
    [shown, marks, calls, currentNotes, plannedRisks],
  );

  const resolvedFilter = useMemo(() => {
    if (!filterChoice) return null;
    if (filterChoice.kind === 'slice') {
      if (!own && filterChoice.target.kind === 'label') return null;
      const match = liveStrength.all.find((s) => s.id === filterChoice.id);
      const ids = new Set(match?.tripIds ?? []);
      return {
        id: filterChoice.id,
        label: sliceTitleOf(filterChoice.target, sw),
        trips: shown.filter((one) => ids.has(one.id)),
      };
    }
    const pool = shown.length ? shown : (trips?.closed ?? []);
    const dayLabel = dateText(Date.parse(`${filterChoice.day}T12:00:00Z`), { day: 'numeric', month: 'long', timeZone: 'UTC' }, lang);
    return {
      id: filterChoice.id,
      label: dayLabel,
      trips: pool.filter((one) => one.closedAt !== null && dayKey(one.closedAt, offsetAt) === filterChoice.day),
    };
  }, [filterChoice, own, liveStrength, sw, shown, trips, lang]);

  const filteredTrips = resolvedFilter ? resolvedFilter.trips : shown;

  /* How far back the journal is whole, when that is short of the period on screen: said beside the period, never hidden. */
  const short = ready !== null && !covers(ready.history, periodStart(period, now));
  const since = short && ready && Number.isFinite(ready.history.from) ? ready.history.from : null;

  const exportCsv = () => {
    if (!viewed) return;
    const text = tripsCsv(
      shown,
      { opened: w.csvOpened, closed: w.csvClosed, market: w.csvMarket, side: w.csvSide, size: w.csvSize, entry: w.csvEntry, exit: w.csvExit, gross: w.csvGross, fees: w.csvFees, funding: w.csvFunding, net: w.csvNet, returnPct: w.csvReturn, stop: w.csvStop, note: w.csvNote, labels: w.csvLabels },
      { long: w.long, short: w.short, stop: { fired: w.stopFired, set: w.stopSet, none: w.stopNone, unknown: w.stopUnknown } },
      /* `noteOf` already returns empty `{ note: '', labels: [] }` whenever `!own`. */
      (one) => {
        const ownNote = noteOf(one.id);
        return { note: ownNote.note, labels: ownNote.labels.map((code) => w[labelKey(code)]) };
      },
    );
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([`\ufeff${text}`], { type: 'text/csv;charset=utf-8' }));
    link.download = `phoenix-journal-${shortAddress(viewed).replace('…', '-')}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  const wantAutoClip = own && clip;
  const card =
    selected && viewed ? (
      <TripCard
        key={`${selected.id}:${wantAutoClip ? 'clip' : 'view'}`}
        trip={selected}
        wallet={viewed}
        own={own}
        call={own ? (calls[selected.id] ?? null) : null}
        floor={own ? floorOf(selected, floors) : null}
        listMark={own ? (marks[selected.id] ?? null) : null}
        entryRecord={own ? (entriesByTrip[selected.id] ?? null) : null}
        autoPlayReplay={!wantAutoClip}
        autoStartClip={wantAutoClip}
        allowExpand={!narrow}
        note={noteOf(selected.id)}
        onNote={(next) => saveNote(selected.id, next)}
        onClose={closeTrip}
      />
    ) : null;

  /* Nothing closed is «empty» only once the whole history says so: while older trades remain, the period and the way to read on stay on screen. */
  const phase = !viewed ? 'wallet' : !state || state.status === 'reading' ? 'reading' : state.status === 'failed' ? 'failed' : trips && !trips.closed.length && !ready?.history.more ? 'empty' : 'live';

  return (
    <Page kind="cabinet" data-journal="" data-state={phase}>
      <PageHead title={w.title} tabs={<FuturesViews bare />} mark={viewed && !own ? <span className={j.looking}>{w.looking(shortAddress(viewed))}</span> : null} />
      <ActionBody side={phase === 'live' && !narrow && card ? card : undefined} sideLabel={w.card}>
        {phase === 'wallet' ? (
          <Panel pad="l" gap={20} edge label={w.journal}>
            <p className={j.lead}>{w.noWallet}</p>
            <div className={j.connect}>
              <Action full={false} onClick={connectWallet}>
                {w.connect}
              </Action>
            </div>
            <AddressField onShow={show} />
          </Panel>
        ) : phase === 'reading' ? (
          <Bones label={w.reading} />
        ) : phase === 'failed' && state?.status === 'failed' ? (
          <Panel pad="l" gap={16} edge label={w.journal}>
            <p className={j.line} role="status">
              <span className={j.fail}>{state.limited ? w.limited : w.unread}</span>
              <Quiet size="s" onClick={reread}>
                {w.again}
              </Quiet>
            </p>
          </Panel>
        ) : phase === 'empty' && trips ? (
          <Panel pad="l" gap={16} edge label={w.journal}>
            <p className={j.line} role="status">
              <span>{trips.open.length ? w.openOnly(digits(String(trips.open.length), lang)) : own ? w.empty : w.emptyOther}</span>
              {own ? (
                <QuietLink size="s" href="/futures">
                  {w.trade}
                </QuietLink>
              ) : null}
            </p>
          </Panel>
        ) : ready && trips ? (
          <>
            {viewed ? <DayReview trips={trips} history={ready.history} wallet={viewed} own={own} period={shown} /> : null}
            <Summary trips={shown} period={period} onPeriod={setPeriod} onExport={exportCsv} cut={trips.cut} more={ready.history.more} short={short} since={since} older={ready.older} onOlder={older} />
            <StrengthPanel
              trips={shown}
              own={own}
              marks={marks}
              calls={calls}
              notes={currentNotes}
              risks={plannedRisks}
              activeId={resolvedFilter?.id ?? null}
              onSelectSlice={setFilterChoice}
            />
            <div className={j.pair}>
              <Days
                trips={shown.length ? shown : trips.closed}
                activeDayId={resolvedFilter?.id ?? null}
                onSelectDay={setFilterChoice}
              />
              <Where trips={shown} />
            </div>
            <TradeList
              trips={filteredTrips}
              open={resolvedFilter ? [] : trips.open}
              own={own}
              hrefOf={tripHref}
              current={selected?.id ?? null}
              calls={calls}
              marks={marks}
              risks={plannedRisks}
              activeFilterLabel={resolvedFilter?.label ?? null}
              onClearFilter={() => setFilterChoice(null)}
            />
          </>
        ) : null}
      </ActionBody>
      {phase === 'live' && narrow && card ? (
        <ActSheet label={w.card} onClose={closeTrip}>
          {card}
        </ActSheet>
      ) : null}
    </Page>
  );
}

const tone = (value: number | null | undefined): 'up' | 'down' | undefined => (value === null || value === undefined || value === 0 ? undefined : value > 0 ? 'up' : 'down');

type SummaryProps = {
  trips: readonly Trip[];
  period: Period;
  onPeriod: (period: Period) => void;
  onExport: () => void;
  cut: number;
  more: boolean;
  short: boolean;
  since: number | null;
  older: 'idle' | 'reading' | 'failed';
  onOlder: () => void;
};

/**
 * The five figures, the period and the running result. Beside the period — how far back the journal is whole whenever
 * that is short of it, and the way to read on: a period never claims more than was read.
 */
function Summary({ trips, period, onPeriod, onExport, cut, more, short, since, older, onOlder }: SummaryProps) {
  const w = useWords(JOURNAL);
  const lang = useLang();
  const [how, setHow] = useState(false);
  const summary = summaryOf(trips);
  const label = (id: Period) => (id === '7' ? w.d7 : id === '30' ? w.d30 : id === '90' ? w.d90 : w.all);
  const costs = summary.feesUsd - summary.fundingUsd;
  const partial = trips.some((trip) => trip.fundingPartial);
  const mark = (text: string) => (partial ? w.about(text) : text);
  const zone = zoneName();
  const [reached, setReached] = useState<Readonly<{ since: number | null }> | null>(null);
  useEffect(() => {
    if (short) setReached({ since });
  }, [short, since]);
  const from = short ? since : (reached?.since ?? null);
  const sinceText = from !== null ? w.since(dateText(from, { day: 'numeric', month: 'short', year: 'numeric' }, lang)) : null;
  return (
    <Panel pad="l" gap={20} edge label={w.result} className={j.panel}>
      <div className={j.head}>
        <span className={j.kickRow}>
          <Kick>{w.trades(digits(String(summary.trades), lang))}</Kick>
          <ExplainButton label={w.how} open={how} controls="journal-how" onToggle={() => setHow((was) => !was)} />
        </span>
        <span className={j.grow} />
        {short || reached ? (
          <span className={j.reach} data-off={short ? undefined : ''} aria-hidden={short ? undefined : true}>
            {sinceText ? <span className={j.since}>{sinceText}</span> : null}
            <Quiet size="s" disabled={!short || older === 'reading'} aria-busy={(short && older === 'reading') || undefined} onClick={onOlder}>
              {older === 'reading' ? w.readingMore : older === 'failed' ? w.again : w.older}
            </Quiet>
          </span>
        ) : null}
        <Tabs bare label={w.periods} value={period} onChange={onPeriod} items={PERIODS.map((id) => ({ id, label: label(id) }))} />
        <Quiet size="s" aria-label={w.exportLabel} onClick={onExport} disabled={!trips.length}>
          <Icon name="book" size="s" />
          {w.export}
        </Quiet>
      </div>
      {how ? (
        <ExplainBox id="journal-how">
          <span className={j.how}>
            <span>{w.how1}</span>
            <span>{w.how2}</span>
            <span>{w.how3}</span>
            <span>{w.how4}</span>
            {zone ? <span>{w.howZone(zone)}</span> : null}
            {cut > 0 ? <span>{w.howCut(digits(String(cut), lang))}</span> : null}
            {more ? <span>{w.howMore}</span> : null}
            {partial ? <span>{w.howPartial}</span> : null}
          </span>
        </ExplainBox>
      ) : null}
      <div className={j.figures}>
        <div className={j.main}>
          <Kick>{w.result}</Kick>
          <Figure value={mark(dollars(summary.netUsd, lang, true))} size="xl" tone={tone(summary.netUsd)} />
        </div>
        <div className={j.tiles}>
          <Tile label={w.winRate} value={summary.winRate === null ? '—' : percentText(summary.winRate * 100, lang, 0)} />
          <Tile label={w.perTrade} value={mark(dollars(summary.expectancyUsd, lang, true))} tone={tone(summary.expectancyUsd)} />
          <Tile label={w.drawdown} value={mark(summary.maxDrawdownUsd > 0 ? dollars(-summary.maxDrawdownUsd, lang, true) : dollars(0, lang))} tone={summary.maxDrawdownUsd > 0 ? 'down' : undefined} />
          <Tile label={w.costs} value={mark(dollars(-costs, lang, true))} tone={tone(-costs)} />
        </div>
      </div>
      <Curve points={curveOf(trips)} label={w.curve} />
    </Panel>
  );
}

/** The running result, trade by trade: a line from zero, mint above it, flare below. */
function Curve({ points, label }: { points: readonly CurvePoint[]; label: string }) {
  if (points.length < 2) return <div className={j.curve} aria-hidden="true" />;
  const W = 600;
  const H = 120;
  const values = points.map((point) => point.valueUsd);
  const high = Math.max(0, ...values);
  const low = Math.min(0, ...values);
  const span = high - low || 1;
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => H - 4 - ((v - low) / span) * (H - 8);
  const line = points.map((point, i) => `${x(i).toFixed(1)},${y(point.valueUsd).toFixed(1)}`).join(' ');
  const last = values[values.length - 1];
  return (
    <svg className={j.curve} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <line className={j.zero} x1="0" x2={W} y1={y(0)} y2={y(0)} vectorEffect="non-scaling-stroke" />
      <polyline className={j.curveLine} data-tone={last >= 0 ? 'up' : 'down'} points={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** One month of days: each day's result in its colour; tapping a traded day filters the list to that day. */
function Days({
  trips,
  activeDayId,
  onSelectDay,
}: {
  trips: readonly Trip[];
  activeDayId: string | null;
  onSelectDay: (filter: DayFilterChoice | null) => void;
}) {
  const w = useWords(JOURNAL);
  const lang = useLang();
  const days = useMemo(() => daysOf(trips, offsetAt), [trips]);
  const latest = days.length ? days[days.length - 1].day.slice(0, 7) : new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(latest);
  useEffect(() => setMonth(latest), [latest]);
  const first = days.length ? days[0].day.slice(0, 7) : latest;
  const grid = monthOf(days, month);
  const most = Math.max(...grid.weeks.flat().map((cell) => Math.abs(cell.netUsd ?? 0)), 0);
  const level = (value: number) => (most > 0 ? Math.min(3, Math.max(1, Math.ceil((Math.abs(value) / most) * 3))) : 1);
  const name = dateText(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 15), { month: 'long', year: 'numeric', timeZone: 'UTC' }, lang);
  const dayName = (day: string) => dateText(Date.parse(`${day}T12:00:00Z`), { day: 'numeric', month: 'long', timeZone: 'UTC' }, lang);

  const toggleDay = (day: string) => {
    const id = `day:${day}`;
    if (activeDayId === id) {
      onSelectDay(null);
      return;
    }
    onSelectDay({ kind: 'day', id, day });
  };

  return (
    <Panel pad="l" gap={16} edge label={w.calendar} className={j.panel}>
      <div className={j.head}>
        <Kick>{w.calendar}</Kick>
        <span className={j.grow} />
        <Quiet size="s" aria-label={w.prevMonth} disabled={month <= first} onClick={() => setMonth(monthStep(month, -1))}>
          <Icon name="back" size="s" />
        </Quiet>
        <span className={j.month}>{name}</span>
        <Quiet size="s" aria-label={w.nextMonth} disabled={month >= latest} onClick={() => setMonth(monthStep(month, 1))}>
          <Icon name="arrow" size="s" />
        </Quiet>
      </div>
      <div className={j.week} aria-hidden="true">
        {w.weekdays.split(' ').map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>
      <div className={j.cal}>
        {grid.weeks.flat().map((cell) => {
          const title = cell.inMonth
            ? cell.netUsd === null
              ? w.dayNone(dayName(cell.day))
              : w.dayResult(dayName(cell.day), dollars(cell.netUsd, lang, true), digits(String(cell.trades), lang))
            : undefined;
          const vAttr = cell.netUsd === null ? undefined : cell.netUsd > 0 ? 'up' : cell.netUsd < 0 ? 'down' : 'flat';
          const lAttr = cell.netUsd === null ? undefined : level(cell.netUsd);
          if (cell.inMonth && cell.netUsd !== null && cell.trades > 0) {
            const pressed = activeDayId === `day:${cell.day}`;
            return (
              <button
                key={cell.day}
                type="button"
                className={j.day}
                data-v={vAttr}
                data-l={lAttr}
                aria-pressed={pressed}
                aria-label={title}
                title={title}
                onClick={() => toggleDay(cell.day)}
              >
                <span className={j.date}>{digits(String(cell.date), lang)}</span>
                <span className={j.dayNet}>{shortDollars(cell.netUsd, lang)}</span>
              </button>
            );
          }
          return (
            <span
              key={cell.day}
              className={j.day}
              data-out={cell.inMonth ? undefined : ''}
              data-v={vAttr}
              data-l={lAttr}
              title={title}
            >
              <span className={j.date}>{cell.inMonth ? digits(String(cell.date), lang) : ''}</span>
            </span>
          );
        })}
      </div>
      <span className={j.legend}>
        <Figure value={dollars(grid.netUsd, lang, true)} size="s" tone={tone(grid.netUsd)} />
        <span>{w.plusDays(digits(String(grid.plus), lang))}</span>
        <span>{w.minusDays(digits(String(grid.minus), lang))}</span>
      </span>
    </Panel>
  );
}

/** A day's result in a calendar cell: under a dollar its cents, above it the terminal's one short form of dollars, with its sign. */
function shortDollars(value: number, lang: Lang): string {
  const abs = Math.abs(value);
  return abs < 1 ? dollars(value, lang, true) : `${value > 0 ? '+' : '−'}${usdText(abs, lang)}`;
}

/** The hours named under the day's bars. */
const HOUR_MARKS = [0, 6, 12, 18, 23] as const;

/** Where the money goes: by market (the worst first), by the hour a trade opened, and whether a stop stood. */
function Where({ trips }: { trips: readonly Trip[] }) {
  const w = useWords(JOURNAL);
  const lang = useLang();
  const markets = byMarket(trips).slice(0, 6);
  const hours = byHour(trips, offsetAt);
  const hourText = (hour: number, minutes = false) => dateText(Date.UTC(2026, 0, 1, hour), { hour: '2-digit', ...(minutes ? { minute: '2-digit' as const } : {}), hourCycle: 'h23', timeZone: 'UTC' }, lang);
  const stops = byStop(trips);
  const stopRows: readonly Readonly<[StopState, string]>[] = [
    ['set', w.stopSet],
    ['fired', w.stopFired],
    ['none', w.stopNone],
    ['unknown', w.stopUnknown],
  ];
  const hourValues = hours.map((hour) => hour.netUsd);
  return (
    <Panel pad="l" gap={18} edge label={w.where} className={j.panel}>
      <Kick>{w.where}</Kick>
      <div className={j.slices}>
        <span className={j.sliceHead}>{w.byMarket}</span>
        {markets.map((slice) => (
          <SliceRow key={slice.key} name={slice.key} slice={slice} all={markets.map((one) => one.netUsd)} lang={lang} />
        ))}
      </div>
      <div className={j.slices}>
        <span className={j.sliceHead}>{w.byHour}</span>
        <div className={j.hours} role="list">
          {hours.map((hour) => (
            <span key={hour.key} role="listitem" className={j.hour} title={hour.trades ? w.hourOf(hourText(Number(hour.key), true), dollars(hour.netUsd, lang, true), digits(String(hour.trades), lang)) : undefined}>
              <i data-v={hour.trades === 0 ? undefined : hour.netUsd >= 0 ? 'up' : 'down'} style={{ height: `${Math.max(hour.trades ? 8 : 2, barShare(hour.netUsd, hourValues) * 100)}%` }} />
            </span>
          ))}
        </div>
        <div className={j.hourMarks} aria-hidden="true">
          {HOUR_MARKS.map((hour) => (
            <span key={hour}>{hourText(hour)}</span>
          ))}
        </div>
      </div>
      <div className={j.slices}>
        <span className={j.sliceHead}>
          {w.byStop}
          <Info label={w.stopAbout}>{w.stopInfo}</Info>
        </span>
        {stopRows
          .filter(([state]) => stops[state].trades > 0)
          .map(([state, name]) => (
            <SliceRow key={state} name={name} slice={stops[state]} all={stopRows.map(([one]) => stops[one].netUsd)} lang={lang} />
          ))}
      </div>
    </Panel>
  );
}

function SliceRow({ name, slice, all, lang }: { name: string; slice: Slice; all: readonly number[]; lang: Lang }) {
  const w = useWords(JOURNAL);
  return (
    <div className={j.slice}>
      <span className={j.sliceName}>{name}</span>
      <span className={j.sliceBar} aria-hidden="true">
        <i data-v={slice.netUsd >= 0 ? 'up' : 'down'} style={{ width: `${Math.max(2, barShare(slice.netUsd, all) * 100)}%` }} />
      </span>
      <span className={j.sliceCount}>{w.winsOf(digits(String(slice.wins), lang), digits(String(slice.trades), lang))}</span>
      <span className={cx(j.sliceNet, slice.netUsd > 0 && j.up, slice.netUsd < 0 && j.down)}>{dollars(slice.netUsd, lang, true)}</span>
    </div>
  );
}

const COLUMNS = 'minmax(68px, 0.52fr) minmax(132px, 1.3fr) minmax(60px, 0.55fr) minmax(128px, 1.15fr) minmax(82px, 0.78fr) minmax(126px, 1.05fr)';

/** The trades by the person's day, newest first: a day's result over its trades; open positions on top; quiet «Clip» on +1R+ wins. */
function TradeList({
  trips,
  open,
  own,
  hrefOf,
  current,
  calls,
  marks,
  risks,
  activeFilterLabel,
  onClearFilter,
}: {
  trips: readonly Trip[];
  open: readonly Trip[];
  own: boolean;
  hrefOf: (id: string, withClip?: boolean) => string;
  current: string | null;
  calls: Calls;
  marks: Marks;
  risks: PlannedRisks;
  activeFilterLabel: string | null;
  onClearFilter: () => void;
}) {
  const w = useWords(JOURNAL);
  const lang = useLang();
  const narrow = useNarrow();
  const [days, setDays] = useState(DAYS_SHOWN);
  const groups = useMemo(() => tradesByDay(trips, offsetAt), [trips]);
  const dayName = (day: string) => dateText(Date.parse(`${day}T12:00:00Z`), { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }, lang);
  const time = (at: number) => dateText(at, { hour: '2-digit', minute: '2-digit' }, lang);
  const stamp = (at: number) => dateText(at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, lang);
  const when = (trip: Trip) => (trip.closedAt === null ? stamp(trip.openedAt) : time(trip.closedAt));
  const net = (trip: Trip) => (trip.closedAt === null ? '—' : trip.fundingPartial ? w.about(dollars(trip.netUsd, lang, true)) : dollars(trip.netUsd, lang, true));

  /* On the person's own wallet, closed trades that cleared +1R offer a quiet one-tap «Clip» action right in the row. */
  const showRowClip = (trip: Trip): boolean => {
    if (!own || trip.closedAt === null || trip.fundingPartial || !(trip.netUsd > 0)) return false;
    const r = tradeR(trip, risks);
    return r !== null && r > 1;
  };

  const rows = (list: readonly Trip[]) =>
    narrow ? (
      <div className={j.phoneList}>
        {list.map((trip) => (
          <div key={trip.id} className={j.phoneRowWrap}>
            <div className={j.phoneRowGrow}>
              <ListRow
                icon={null}
                symbol={trip.symbol}
                name={`${trip.side === 'long' ? w.long : w.short} · ${when(trip)}${trip.liquidated ? ` · ${w.liquidated}` : ''}${calls[trip.id] !== undefined ? ` · ${digits(w.fromCall(String(calls[trip.id])), lang)}` : ''}${marks[trip.id] ? ` · ${marks[trip.id] === 'list' ? w.fromList : w.offList}` : ''}`}
                value={net(trip)}
                change={trip.returnPct === null || trip.closedAt === null ? undefined : percentText(trip.returnPct, lang, 2, true)}
                tone={trip.closedAt === null ? undefined : tone(trip.netUsd)}
                href={hrefOf(trip.id)}
              />
            </div>
            {showRowClip(trip) ? (
              <QuietLink size="s" className={j.phoneClipBtn} href={hrefOf(trip.id, true)}>
                {w.clipRow}
              </QuietLink>
            ) : null}
          </div>
        ))}
      </div>
    ) : (
      <Table columns={COLUMNS} minWidth={616} label={w.list}>
        <TableHead>
          <Cell head>{w.time}</Cell>
          <Cell head>{w.market}</Cell>
          <Cell head end>
            {w.size}
          </Cell>
          <Cell head end>
            {w.entryExit}
          </Cell>
          <Cell head end>
            {w.stop}
          </Cell>
          <Cell head end>
            {w.net}
          </Cell>
        </TableHead>
        {list.map((trip) => (
          <TableRow key={trip.id} current={trip.id === current}>
            <Cell href={hrefOf(trip.id)} tone="dim">
              {when(trip)}
            </Cell>
            <Cell>
              <span className={j.tripName}>
                <b>{trip.symbol}</b>
                <span className={j.side} data-side={trip.side}>
                  {trip.side === 'long' ? w.long : w.short}
                </span>
                {trip.liquidated ? <span className={j.liq}>{w.liquidated}</span> : null}
                {calls[trip.id] !== undefined ? <span className={j.fromCall}>{digits(w.fromCall(String(calls[trip.id])), lang)}</span> : null}
                {marks[trip.id] ? <span className={j.markTag}>{marks[trip.id] === 'list' ? w.fromList : w.offList}</span> : null}
              </span>
            </Cell>
            <Cell end>{amountText(trip.peakUnits, lang, 4)}</Cell>
            <Cell end tone="dim">
              {`${perpPrice(trip.entryPriceUsd, null, lang)} → ${perpPrice(trip.exitPriceUsd, null, lang)}`}
            </Cell>
            <Cell end tone="dim">
              {w[stopKey(trip.stop)]}
            </Cell>
            <Cell end tone={trip.closedAt === null ? undefined : tone(trip.netUsd)}>
              <span className={j.netCell}>
                <span>{net(trip)}</span>
                {showRowClip(trip) ? (
                  <QuietLink size="s" className={j.rowClip} href={hrefOf(trip.id, true)}>
                    {w.clipRow}
                  </QuietLink>
                ) : null}
              </span>
            </Cell>
          </TableRow>
        ))}
      </Table>
    );

  return (
    <Panel pad="l" gap={18} edge label={w.list} className={j.panel}>
      <div className={j.listHead}>
        <Kick>{w.list}</Kick>
        {activeFilterLabel ? (
          <>
            <span className={j.grow} />
            <span className={j.filterPill}>
              <span>{w.activeSlice(activeFilterLabel, digits(String(trips.length), lang))}</span>
              <Quiet size="s" onClick={onClearFilter}>
                {w.clearSlice}
              </Quiet>
            </span>
          </>
        ) : null}
      </div>
      {open.length ? (
        <div className={j.dayGroup}>
          <div className={j.dayHead}>
            <span>{w.openNow}</span>
          </div>
          {rows(open)}
        </div>
      ) : null}
      {groups.length === 0 && !open.length ? (
        <p className={j.line} role="status">
          {w.noSliceTrades}
        </p>
      ) : null}
      {groups.slice(0, days).map((group) => (
        <div key={group.day} className={j.dayGroup}>
          <div className={j.dayHead}>
            <span>{dayName(group.day)}</span>
            <span className={j.grow} />
            <span className={cx(j.dayHeadNet, group.netUsd > 0 && j.up, group.netUsd < 0 && j.down)}>{group.trips.some((trip) => trip.fundingPartial) ? w.about(dollars(group.netUsd, lang, true)) : dollars(group.netUsd, lang, true)}</span>
          </div>
          {rows(group.trips)}
        </div>
      ))}
      {groups.length > days ? (
        <Quiet size="s" className={j.moreDays} onClick={() => setDays((n) => n + DAYS_SHOWN * 2)}>
          {w.more(digits(String(Math.min(DAYS_SHOWN * 2, groups.length - days)), lang))}
        </Quiet>
      ) : null}
    </Panel>
  );
}

/** The frame while Phoenix is read: the figures' panel and the list's, their own height. */
function Bones({ label }: { label: string }) {
  return (
    <>
      <Panel pad="l" gap={20} edge label={label} className={j.panel}>
        <div aria-busy="true" className={j.bones}>
          <span className={cx(j.bone, j.boneKick)} />
          <span className={cx(j.bone, j.boneFig)} />
          <span className={cx(j.bone, j.boneCurve)} />
        </div>
      </Panel>
      <Panel pad="l" gap={12} edge className={j.panel}>
        <div aria-hidden="true" className={j.bones}>
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} className={cx(j.bone, j.boneRow)} />
          ))}
        </div>
      </Panel>
    </>
  );
}
