'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import type { ShelfSummary } from '@/lib/predictions/shelf/types';
import { Action, Chip, Figure, Kick, Page, PageHead, Panel, Quiet, QuietLink, Search, Tabs, cx } from '@/terminal/ui';
import { CREATE_PATH } from './actions';
import { Numbers } from './Numbers';
import { MINE_PATH, VIEWS, VIEW_WORD, dayOptions, heldText, inView, leadingCents, leadingOf, marketHref, matching, phaseOf, pickHref, shownCount, type View } from './model';
import { CardBones, Quietly, Stale } from './parts';
import { useMarkets, usePositions } from './useShelf';
import { CallStrip } from './calls/CallStrip';
import { LadderStrip } from './ladder/LadderStrip';
import { ladderKeys, withoutLadder } from './ladder/model';
import { useDayLadder } from './ladder/useDayLadder';
import { PariDoor } from './pari/PariListScreen';
import { PREDICT } from './words';
import v from './predict.module.css';

type W = (typeof PREDICT)['en'];

/** A day as the card says it: «20 Nov», with its year when it is not this one. */
const dayText = (iso: string, lang: 'en' | 'uk') => dateText(Date.parse(iso), dayOptions(Date.parse(iso), Date.now()), lang);

/** A chance as the person reads it: «62%», «0.4%». */
const percent = (chance: number) => `${chance > 0 && chance < 0.01 ? (chance * 100).toFixed(1) : Math.round(chance * 100)}%`;

/**
 * One market as a card, the question as its face: when it ends or how it stands, the question, the chance of «Yes» —
 * the pool's own price — with the split of the two sides, «Yes» and «No» at their price (each opens the market's page
 * with that side in its ticket), and what the pool holds. Past its end the card says so: waiting for its result, or the
 * side that won.
 */
export function MarketCard({ row, w }: { row: ShelfSummary; w: W }) {
  const lang = useLang();
  const { summary } = row;
  const phase = phaseOf(summary);
  const pool = summary.pool ?? null;
  const lead = leadingOf(summary);
  const cents = leadingCents(summary);
  const yes = summary.leading.find((o) => o.label === 'Yes')?.probability ?? null;
  const won = phase === 'resolved' ? (pool?.winner ?? (yes === 1 ? 'yes' : yes === 0 ? 'no' : null)) : null;
  const day = summary.endDate ? dayText(summary.endDate, lang) : null;
  const when = phase === 'open' ? (day ? w.until(day) : null) : phase === 'awaiting' ? w.sClosed : day ? w.endedOn(day) : w.closed;
  // What a pool holds matters while it trades or waits for its result; a paid-out market's leftover is no figure.
  const held = phase === 'resolved' ? null : heldText(pool);
  return (
    <Panel as="article" gap={14} className={v.card} label={summary.title}>
      <div className={v.cardTop}>
        <span className={v.kick}>{when ?? w.none}</span>
        {pool?.ryntra ? <Chip>{w.byRyntra}</Chip> : null}
      </div>
      <Link className={v.cardTitle} href={marketHref(row.provider, summary.id)}>
        {summary.title}
      </Link>
      <span className={v.grow} />
      <div className={v.cardFigure}>
        <Kick>{phase === 'resolved' ? w.result : phase === 'awaiting' ? w.chanceAtEnd : w.chanceOf}</Kick>
        <Figure value={phase === 'resolved' ? (won === 'yes' ? w.yes : won === 'no' ? w.no : w.none) : yes === null ? w.none : digits(percent(yes), lang)} />
      </div>
      <div className={v.split} aria-hidden="true">
        <span className={v.splitYes} style={{ flexGrow: yes ?? 0 }} />
        <span className={v.splitNo} style={{ flexGrow: yes === null ? 0 : 1 - yes }} />
      </div>
      {phase === 'open' && lead ? (
        <div className={v.picks}>
          <QuietLink className={cx(v.pick, v.pickYes)} href={pickHref(row.provider, summary.id, lead, 'yes')}>
            <span>{w.yes}</span>
            <span>{cents.yes ? digits(w.cents(cents.yes), lang) : w.none}</span>
          </QuietLink>
          <QuietLink className={cx(v.pick, v.pickNo)} href={pickHref(row.provider, summary.id, lead, 'no')}>
            <span>{w.no}</span>
            <span>{cents.no ? digits(w.cents(cents.no), lang) : w.none}</span>
          </QuietLink>
        </div>
      ) : null}
      {held ? (
        <div className={v.cardFoot}>
          <span>{w.inPool}</span>
          <span className={v.cardHeld}>{digits(held, lang)}</span>
        </div>
      ) : null}
    </Panel>
  );
}

/** «My predictions» at the page's head: the way to what the wallet holds, with how many when there are any. */
function MineLink({ w, short = false }: { w: W; short?: boolean }) {
  const owner = useWallet((st) => st.connection?.address ?? null);
  const count = usePositions(owner).value?.positions.length ?? 0;
  return (
    <QuietLink size="s" href={MINE_PATH} className={v.mine}>
      <span>{short ? w.mineShort : w.tabMine}</span>
      {count > 0 ? <span className={v.mineCount}>{String(count)}</span> : null}
    </QuietLink>
  );
}

/**
 * «Create a market» at the page's head, beside «My predictions»: the shelf's own action, so the page's one amber one.
 * Where the list has no market to trade the amber action stands by the line that says so (`quiet`), and the head keeps
 * a quiet door in the same place — never two amber actions on a screen.
 */
function CreateDoor({ w, quiet, short = false }: { w: W; quiet: boolean; short?: boolean }) {
  const router = useRouter();
  if (quiet) {
    return (
      <QuietLink size="s" href={CREATE_PATH} className={v.mine}>
        {short ? w.createShort : w.create}
      </QuietLink>
    );
  }
  return (
    <Action size="m" full={false} className={v.headAct} onClick={() => router.push(CREATE_PATH)}>
      {short ? w.createShort : w.create}
    </Action>
  );
}

/** How many columns the grid of cards stands in now — read from the grid itself, as the window's width set it. */
function useColumns() {
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  useEffect(() => {
    const box = grid.current;
    if (!box) return;
    const look = () => setColumns(Math.max(1, getComputedStyle(box).gridTemplateColumns.split(' ').filter(Boolean).length));
    look();
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(look);
    sized?.observe(box);
    return () => sized?.disconnect();
  });
  return [grid, columns] as const;
}

/**
 * «Predictions» — a list, so a desk: the markets of the
 * pm-AMM pools as cards across the whole working width, as many columns as the width holds. The head: the views of the
 * list — all, ending soon, new, ended —, a search, and «My predictions». «All» is what a person can trade now: the open
 * markets; a market past its end — waiting for its result or with it named — stands under «Ended». A card's
 * question opens the market's own page; its «Yes» and «No» open it with that side already in the ticket. No ticket
 * stands beside the list, and a list with nothing to show is one sentence with its way on beside it. Over the list: the
 * program's own numbers, read from its accounts. «Create a market» stands at the head; with no market to trade it is
 * the page's one amber action, right by the line that says so.
 */
export function PredictScreen() {
  const w = useWords(PREDICT);
  const router = useRouter();
  const [view, setView] = useState<View>('all');
  const [query, setQuery] = useState('');
  const [asked, setAsked] = useState('');
  // The search goes to the shelf once typing pauses; what is held narrows at once.
  useEffect(() => {
    const timer = setTimeout(() => setAsked(query), 400);
    return () => clearTimeout(timer);
  }, [query]);
  const read = useMarkets(asked);
  // «Show more» pressed in this view: a view opens on its first page again.
  const [more, setMore] = useState(0);
  useEffect(() => setMore(0), [view, asked]);
  const all = useMemo(() => matching(read.value?.markets ?? [], query), [read.value, query]);
  // The day's ladder heads «All»: one row per coin, its thresholds as a board; the list does not draw them again as cards.
  const ladder = useDayLadder(all, view === 'all');
  const rows = useMemo(() => withoutLadder(inView(all, view), ladderKeys(ladder)), [all, view, ladder]);
  const [grid, columns] = useColumns();
  const shown = rows.slice(0, shownCount(view, rows, more, columns, Date.now()));
  // Whether a market past its end stands under «Ended» while this view has nothing: the empty line then leads there.
  const hasEnded = all.some((row) => phaseOf(row.summary) !== 'open');
  const off = (read.value?.providers ?? []).filter((p) => p.trading === false);
  const down = (read.value?.down ?? []).map((id) => read.value?.providers.find((p) => p.id === id)?.label ?? id);
  // «All» with no market to trade is where a visitor meets the shelf's own action: the line that sells it, and the action;
  // markets past their end wait one tap away, under «Ended».
  const nothing =
    read.status === 'reading' && !read.value ? 'reading' : read.status === 'failed' && !read.value ? 'failed' : rows.length > 0 || ladder.length > 0 ? null : query.trim() ? 'noMatch' : (read.value?.markets.length ?? 0) === 0 ? 'empty' : view === 'ended' ? 'noEnded' : view === 'all' ? 'invite' : 'noOpen';
  // While the first read is on its way the head holds the quiet door: no amber action flashes in and out of it.
  const inviting = nothing !== null;
  const createAction = (
    <Action size="m" full={false} onClick={() => router.push(CREATE_PATH)}>
      {w.create}
    </Action>
  );

  const tabs = <Tabs bare label={w.views} value={view} onChange={setView} items={VIEWS.map((id) => ({ id, label: w[VIEW_WORD[id]] as string }))} />;
  const search = <Search value={query} onChange={setQuery} placeholder={w.search} />;
  const mark = (
    <>
      <PariDoor />
      {search}
      <MineLink w={w} />
      <CreateDoor w={w} quiet={inviting} />
    </>
  );

  return (
    <Page kind="desk" grid data-predict-shelf="" data-state={nothing ?? 'live'} data-stale={read.stale ? '' : undefined} data-view={view}>
      <PageHead title={w.title} tabs={tabs} mark={mark} />
      <div className={v.phoneTools}>
        <PariDoor />
        {search}
        <MineLink w={w} short />
        <CreateDoor w={w} quiet={inviting} short />
      </div>
      <div className={v.main}>
        <LadderStrip lines={ladder} />
        <CallStrip />
        <Numbers />
        {off.map((p) => (
          <p key={p.id} className={v.line}>
            {w.notTrading(p.label)}
          </p>
        ))}
        {down.map((label) => (
          <p key={label} className={v.line}>
            {w.partDown(label)}
          </p>
        ))}
        <Stale show={read.stale} line={w.stale} />
        {nothing === 'reading' ? (
          <CardBones n={8} label={w.reading} />
        ) : nothing ? (
          <Quietly down={nothing === 'failed'} line={w[nothing]}>
            {nothing === 'failed' ? (
              <Quiet size="s" onClick={read.again}>
                {w.again}
              </Quiet>
            ) : nothing === 'noMatch' || (nothing === 'noOpen' && view !== 'all') ? (
              <Quiet
                size="s"
                onClick={() => {
                  setView('all');
                  setQuery('');
                }}
              >
                {w.reset}
              </Quiet>
            ) : nothing === 'empty' || nothing === 'invite' ? (
              <>
                {createAction}
                {hasEnded ? (
                  <Quiet size="s" onClick={() => setView('ended')}>
                    {w.viewEnded}
                  </Quiet>
                ) : null}
              </>
            ) : null}
          </Quietly>
        ) : rows.length === 0 ? null : shown.length === 0 ? (
          // «Ended» with nothing in the last 30 days: one quiet line, and the older markets «Show more» away beside it.
          <Quietly line={w.noRecentEnded}>
            <Quiet size="s" onClick={() => setMore((was) => was + 1)}>
              {w.more}
            </Quiet>
          </Quietly>
        ) : (
          <div ref={grid} className={v.cards} role="list" aria-label={w.title} data-columns={columns}>
            {shown.map((row) => (
              <div key={`${row.provider}:${row.summary.id}`} role="listitem" className={v.cardSlot}>
                <MarketCard row={row} w={w} />
              </div>
            ))}
          </div>
        )}
        {shown.length > 0 && rows.length > shown.length ? (
          <div className={v.moreRow}>
            <Quiet size="s" onClick={() => setMore((was) => was + 1)}>
              {w.more}
            </Quiet>
          </div>
        ) : null}
      </div>
    </Page>
  );
}
