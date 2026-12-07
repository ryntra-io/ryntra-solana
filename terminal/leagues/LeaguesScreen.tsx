'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { Lang } from '@/city/lib/i18n/langs';
import { useWallet } from '@/city/lib/trade/wallet';
import type { DivisionId, DivisionSummary, FundSummary, LeagueBoardResponse, LeagueKind, LeagueMovement, MyStanding, RankedLeagueEntry } from '@/lib/leagues/model';
import { useTabInAddress } from '@/terminal/shell/address';
import { openPanel } from '@/terminal/shell/frame';
import { NARROW, useNarrow } from '@/terminal/shell/useNarrow';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, ActionBody, Cell, Chip, Figure, Info, Kick, Page, PageHead, Panel, Quiet, Search, Select, Table, TableHead, TableRow, Tabs, Tile, Title, cx } from '@/terminal/ui';
import { useLeaguesStore } from './store';
import {
  DIVISION_FILTERS,
  LEAGUE_TABS,
  actionHrefFor,
  filterEntries,
  formatCountdown,
  formatMultiplier,
  formatPct,
  formatScore,
  formatSeasonCompact,
  formatSeasonSpan,
  formatUsdcFigure,
  fundBalanceKnown,
  fundHasWeeklyPool,
  progressRatio,
  safeMicro,
  shortWallet,
  valueTone,
  walletHrefFor,
  type DivisionFilter,
  type LeaguesStatus,
} from './view';
import { LEAGUES } from './words';
import s from './leagues.module.css';

/* Column templates match progressive fold order: Stop (fold=1) -> Drawdown (fold=2) -> Return (fold=3). */
const TRADER_COLS = '36px minmax(144px, 1.35fr) 92px 84px 82px 78px 80px 132px';
const TRADER_FOLD: readonly string[] = [
  '36px minmax(144px, 1.35fr) 92px 84px 82px 78px 132px',
  '36px minmax(144px, 1.35fr) 92px 84px 82px 132px',
  '36px minmax(128px, 1.25fr) 88px 80px 124px',
];

/* Predictors fold order: Markets (fold=1) -> Accuracy (fold=2). */
const PREDICTOR_COLS = '36px minmax(150px, 1.45fr) 94px 88px 86px 76px 136px';
const PREDICTOR_FOLD: readonly string[] = [
  '36px minmax(150px, 1.45fr) 94px 88px 86px 136px',
  '36px minmax(128px, 1.25fr) 88px 84px 124px',
];

/**
 * Weekly Leagues (`/leagues`) — three skill-based weekly leagues (Traders, Predictors, Agents)
 * with divisions (Bronze -> Silver -> Gold -> Master), weekly fund pools, and wallet enrollment.
 */
export function LeaguesScreen() {
  const w = useWords(LEAGUES);
  const lang = useLang();
  const narrow = useNarrow();
  const router = useRouter();

  const [league, setLeague] = useState<LeagueKind>('traders');
  useTabInAddress(league, setLeague, LEAGUE_TABS, 'traders', 'league');

  const [seasonId, setSeasonId] = useState<string | null>(null);
  const [division, setDivision] = useState<DivisionFilter>('all');
  const [query, setQuery] = useState('');

  const connection = useWallet((st) => st.connection);
  const wallet = connection?.address ?? null;

  const status = useLeaguesStore((st) => st.status);
  const board = useLeaguesStore((st) => st.board);
  const joinStatus = useLeaguesStore((st) => st.joinStatus);
  const joinError = useLeaguesStore((st) => st.joinError);

  useEffect(() => {
    void useLeaguesStore.getState().read({ league, seasonId, wallet });
  }, [league, seasonId, wallet]);

  /* Reset division filter and search when changing league tab. */
  const handleLeagueChange = useCallback((next: LeagueKind) => {
    setLeague(next);
    setDivision('all');
    setQuery('');
  }, []);

  const handleConnect = useCallback(() => {
    if (window.matchMedia(NARROW).matches) openPanel('sheet');
    connectWallet();
  }, []);

  const handleJoin = useCallback(() => {
    if (!connection) return;
    void useLeaguesStore.getState().join(connection, league, seasonId);
  }, [connection, league, seasonId]);

  const handleRetry = useCallback(() => {
    void useLeaguesStore.getState().read({ league, seasonId, wallet, force: true });
  }, [league, seasonId, wallet]);

  const handleCurrentWeek = useCallback(() => {
    setSeasonId(null);
  }, []);

  const seasonOptions = useMemo(() => {
    const list = board?.availableSeasons ?? [];
    return list.map((one) => ({
      value: one.id,
      label: w.weekLabel(String(one.weekNumber), formatSeasonSpan(one, lang)),
    }));
  }, [board?.availableSeasons, lang, w]);

  const filtered = useMemo(() => {
    if (!board) return [];
    return filterEntries(board.entries, division, query);
  }, [board, division, query]);

  const leagueTabs = (
    <Tabs
      bare
      label={w.leagueTabs}
      value={league}
      onChange={handleLeagueChange}
      items={LEAGUE_TABS.map((id) => ({
        id,
        label: w[id],
      }))}
    />
  );

  const headMark = (
    <div className={s.headMark}>
      {board ? (
        <Chip tone={board.season.status === 'live' ? 'ok' : 'plain'} dot={board.season.status === 'live'}>
          {board.season.status === 'live' ? w.endsIn(formatCountdown(board.season.remainingMs, lang)) : w.closedBadge}
        </Chip>
      ) : null}
      {seasonOptions.length > 0 ? (
        <Select
          aria-label={w.seasonSelect}
          value={board?.season.id ?? seasonId ?? seasonOptions[0]!.value}
          options={seasonOptions}
          onChange={(val) => setSeasonId(val === seasonOptions[0]?.value ? null : val)}
        />
      ) : null}
    </div>
  );

  const rulesText = league === 'traders' ? w.rulesTraders : league === 'predictors' ? w.rulesPredictors : w.rulesAgents;
  const closed = board?.season.status === 'closed';
  const showPool = fundBalanceKnown(board?.fund);

  return (
    <Page kind="cabinet" data-leagues-screen="" data-league={league} data-state={status}>
      <PageHead title={w.title} tabs={leagueTabs} mark={headMark} />
      <ActionBody
        sideLabel={w.standingRegion}
        side={
          <>
            <StandingPanel
              league={league}
              board={board}
              status={status}
              wallet={wallet}
              joining={joinStatus === 'joining'}
              joinError={joinError}
              lang={lang}
              onConnect={handleConnect}
              onJoin={handleJoin}
              onRetry={handleRetry}
              onCurrentWeek={handleCurrentWeek}
              onAct={() => router.push(actionHrefFor(league))}
            />
            <PoolLadderPanel
              fund={board?.fund ?? null}
              divisions={board?.divisions ?? []}
              activeDivision={division}
              lang={lang}
              onSelectDivision={(div) => setDivision((prev) => (prev === div ? 'all' : div))}
            />
          </>
        }
      >
        {/* Top 4 KPI summary strip */}
        <Panel gap={12} label={w.seasonTile}>
          <div className={s.kpiGrid}>
            <Tile
              label={w.seasonTile}
              value={board ? formatSeasonCompact(board.season, lang) : '—'}
            />
            <Tile
              label={w.participantsTile}
              value={board ? w.ofTotal(digits(String(board.totals.qualified), lang), digits(String(board.totals.participants), lang)) : '—'}
            />
            <Tile
              label={w.poolTile}
              value={showPool && board ? formatUsdcFigure(board.fund.leaguePoolUsdc, lang) : '—'}
              unit={showPool ? 'USDC' : undefined}
            />
            <Tile label={w.ladderTile} value={w.ladderRule} />
          </div>
        </Panel>

        {/* Main Standings Table */}
        <Panel gap={16} label={w.standingsTitle}>
          <div className={s.top}>
            <Title as="h2">{w.standingsTitle}</Title>
            <div className={s.topEnd}>
              <Info label={w.rulesTitle}>{rulesText}</Info>
            </div>
          </div>

          <div className={s.toolbar}>
            <div className={s.divTabsWrap}>
              <Tabs
                bare
                label={w.divisionTabs}
                value={division}
                onChange={setDivision}
                items={DIVISION_FILTERS.map((id) => ({
                  id,
                  label: id === 'all' ? w.allDivisions : w[id],
                }))}
              />
            </div>
            <div className={s.searchWrap}>
              <Search value={query} onChange={setQuery} placeholder={w.searchPlaceholder} />
            </div>
          </div>

          {status === 'failed' ? (
            <div className={s.stateLine}>
              <p className={s.stateErr}>{w.loadFailed}</p>
              <Quiet size="s" onClick={handleRetry}>
                {w.tryAgain}
              </Quiet>
            </div>
          ) : null}

          {status === 'failed' && !board ? null : status === 'reading' && !board ? (
            <div className={s.bonesStack} aria-busy="true">
              <div className={s.boneRow} />
              <div className={s.boneRow} />
              <div className={s.boneRow} />
              <div className={s.boneRow} />
              <div className={s.boneRow} />
            </div>
          ) : filtered.length === 0 ? (
            <div className={s.stateLine}>
              <p className={s.stateMsg}>
                {board && board.entries.length > 0 ? w.emptyFilter : closed ? w.emptyClosed : w.emptyLeague}
              </p>
              {board && board.entries.length > 0 ? (
                <Quiet
                  size="s"
                  onClick={() => {
                    setDivision('all');
                    setQuery('');
                  }}
                >
                  {w.showAll}
                </Quiet>
              ) : null}
            </div>
          ) : narrow ? (
            <MobileStandings entries={filtered} league={league} divisionFilter={division} viewer={wallet} lang={lang} />
          ) : (
            <DesktopStandings
              entries={filtered}
              league={league}
              divisionFilter={division}
              viewer={wallet}
              closed={closed === true}
              lang={lang}
            />
          )}

          {board && filtered.some((e) => e.partial) ? <p className={s.partialFoot}>{w.partialNote}</p> : null}
        </Panel>
      </ActionBody>
    </Page>
  );
}

/* ---------------------------------------------------------------- desktop table */

function DesktopStandings({
  entries,
  league,
  divisionFilter,
  viewer,
  closed,
  lang,
}: {
  entries: readonly RankedLeagueEntry[];
  league: LeagueKind;
  divisionFilter: DivisionFilter;
  viewer: string | null;
  closed: boolean;
  lang: Lang;
}) {
  const w = useWords(LEAGUES);
  const payoutHead = closed ? w.colFinalPayout : w.colPayout;

  if (league === 'predictors') {
    return (
      <Table columns={PREDICTOR_COLS} fold={PREDICTOR_FOLD} minWidth={600} label={w.standingsTitle}>
        <TableHead>
          <Cell head>{w.colRank}</Cell>
          <Cell head>{w.colWallet}</Cell>
          <Cell head>{w.colDivision}</Cell>
          <Cell head end sorted>
            {w.colScore}
          </Cell>
          <Cell head end fold={2}>
            {w.colHits}
          </Cell>
          <Cell head end fold={1}>
            {w.colMarkets}
          </Cell>
          <Cell head end>
            {payoutHead}
          </Cell>
        </TableHead>
        {entries.map((entry) => {
          const mine = viewer !== null && entry.wallet === viewer;
          const accuracy = entry.marketsCount > 0 ? entry.hitsCount / entry.marketsCount : null;
          const displayRank = divisionFilter === 'all' ? entry.rank : entry.divisionRank;
          return (
            <TableRow key={entry.wallet} current={mine}>
              <Cell className={s.rankCell}>{digits(String(displayRank), lang)}</Cell>
              <Cell href={walletHrefFor(league, entry.wallet)} className={s.walletCell}>
                <span className={s.walletInner}>
                  <span>{shortWallet(entry.wallet)}</span>
                  {mine ? <Chip>{w.youBadge}</Chip> : null}
                  {!entry.qualified ? <Chip>{w.qualifyingBadge}</Chip> : null}
                </span>
              </Cell>
              <Cell>
                <DivisionChip division={entry.division} />
              </Cell>
              <Cell end tone={valueTone(entry.score)} className={s.scoreCell}>
                {formatScore(entry.score, lang)}
              </Cell>
              <Cell end fold={2} className={s.numCell}>
                {accuracy === null ? '—' : formatPct(accuracy, lang, false)}
              </Cell>
              <Cell end fold={1} tone="dim" className={s.numCell}>
                {digits(`${entry.hitsCount}/${entry.marketsCount}`, lang)}
              </Cell>
              <Cell end className={s.payoutCell}>
                <span>{safeMicro(entry.payoutMicro) > 0n ? `${formatUsdcFigure(entry.payoutUsdc, lang)} USDC` : '—'}</span>
                <MovementMark movement={entry.movement} />
              </Cell>
            </TableRow>
          );
        })}
      </Table>
    );
  }

  return (
    <Table columns={TRADER_COLS} fold={TRADER_FOLD} minWidth={660} label={w.standingsTitle}>
      <TableHead>
        <Cell head>{w.colRank}</Cell>
        <Cell head>{w.colWallet}</Cell>
        <Cell head>{w.colDivision}</Cell>
        <Cell head end sorted>
          {w.colScore}
        </Cell>
        <Cell head end fold={3}>
          {w.colReturn}
        </Cell>
        <Cell head end fold={2}>
          {w.colDrawdown}
        </Cell>
        <Cell head end fold={1}>
          {w.colDiscipline}
        </Cell>
        <Cell head end>
          {payoutHead}
        </Cell>
      </TableHead>
      {entries.map((entry) => {
        const mine = viewer !== null && entry.wallet === viewer;
        const displayRank = divisionFilter === 'all' ? entry.rank : entry.divisionRank;
        return (
          <TableRow key={entry.wallet} current={mine}>
            <Cell className={s.rankCell}>{digits(String(displayRank), lang)}</Cell>
            <Cell href={walletHrefFor(league, entry.wallet)} className={s.walletCell}>
              <span className={s.walletInner}>
                <span>{shortWallet(entry.wallet)}</span>
                {mine ? <Chip>{w.youBadge}</Chip> : null}
                {!entry.qualified ? <Chip>{w.qualifyingBadge}</Chip> : null}
              </span>
            </Cell>
            <Cell>
              <DivisionChip division={entry.division} />
            </Cell>
            <Cell end tone={valueTone(entry.score)} className={s.scoreCell}>
              {formatScore(entry.score, lang)}
            </Cell>
            <Cell end fold={3} tone={valueTone(entry.returnPct)} className={s.numCell}>
              {formatPct(entry.returnPct, lang)}
            </Cell>
            <Cell end fold={2} tone="dim" className={s.numCell}>
              {formatPct(entry.drawdownPct, lang, false)}
            </Cell>
            <Cell end fold={1} tone="dim" className={s.numCell}>
              {formatMultiplier(entry.disciplineMultiplier, lang)}
            </Cell>
            <Cell end className={s.payoutCell}>
              <span>{safeMicro(entry.payoutMicro) > 0n ? `${formatUsdcFigure(entry.payoutUsdc, lang)} USDC` : '—'}</span>
              <MovementMark movement={entry.movement} />
            </Cell>
          </TableRow>
        );
      })}
    </Table>
  );
}

/* ---------------------------------------------------------------- mobile rows */

function MobileStandings({
  entries,
  league,
  divisionFilter,
  viewer,
  lang,
}: {
  entries: readonly RankedLeagueEntry[];
  league: LeagueKind;
  divisionFilter: DivisionFilter;
  viewer: string | null;
  lang: Lang;
}) {
  const w = useWords(LEAGUES);
  return (
    <div className={s.mobileList}>
      {entries.map((entry) => {
        const mine = viewer !== null && entry.wallet === viewer;
        const displayRank = divisionFilter === 'all' ? entry.rank : entry.divisionRank;
        const meta =
          league === 'predictors'
            ? w.marketsShort(digits(String(entry.hitsCount), lang), digits(String(entry.marketsCount), lang))
            : w.tradesShort(digits(String(entry.tradesCount), lang), digits(String(entry.activeDays), lang));
        return (
          <Link key={entry.wallet} href={walletHrefFor(league, entry.wallet)} className={s.mobileRow} data-mine={mine ? '1' : undefined}>
            <div className={s.mobileLeft}>
              <div className={s.mobileTopLine}>
                <span className={s.rankCell}>{`#${digits(String(displayRank), lang)}`}</span>
                <span className={s.mobileLink}>{shortWallet(entry.wallet)}</span>
                <DivisionChip division={entry.division} />
                {mine ? <Chip>{w.youBadge}</Chip> : null}
                {!entry.qualified ? <Chip>{w.qualifyingBadge}</Chip> : null}
              </div>
              <span className={s.mobileMeta}>{meta}</span>
            </div>
            <div className={s.mobileRight}>
              <span className={cx(s.scoreCell, valueTone(entry.score) === 'up' && s.moveUp, valueTone(entry.score) === 'down' && s.moveDown)}>
                {formatScore(entry.score, lang)}
              </span>
              <span className={s.payoutCell}>
                <span>{safeMicro(entry.payoutMicro) > 0n ? `${formatUsdcFigure(entry.payoutUsdc, lang)} USDC` : '—'}</span>
                <MovementMark movement={entry.movement} />
              </span>
            </div>
          </Link>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- right side: Your standing */

function StandingPanel({
  league,
  board,
  status,
  wallet,
  joining,
  joinError,
  lang,
  onConnect,
  onJoin,
  onRetry,
  onCurrentWeek,
  onAct,
}: {
  league: LeagueKind;
  board: LeagueBoardResponse | null;
  status: LeaguesStatus;
  wallet: string | null;
  joining: boolean;
  joinError: 'failed' | 'declined' | null;
  lang: Lang;
  onConnect: () => void;
  onJoin: () => void;
  onRetry: () => void;
  onCurrentWeek: () => void;
  onAct: () => void;
}) {
  const w = useWords(LEAGUES);
  const me: MyStanding | null = board?.me && board.me.wallet === wallet ? board.me : null;
  const closed = board?.season.status === 'closed';
  const rulesText = league === 'traders' ? w.rulesTraders : league === 'predictors' ? w.rulesPredictors : w.rulesAgents;
  const thresholdLabel = league === 'traders' ? w.thresholdTraders : league === 'predictors' ? w.thresholdPredictors : w.thresholdAgents;
  const actLabel = league === 'traders' ? w.actTraders : league === 'predictors' ? w.actPredictors : w.actAgents;
  const waitingStanding = wallet !== null && me === null && (status === 'reading' || status === 'idle');
  const failedStanding = wallet !== null && me === null && status === 'failed';

  let heroValue = '—';
  let heroTone: 'up' | 'down' | undefined;
  let pitch = w.connectLine;
  let ctaLabel = w.connectAction;
  let ctaAction = onConnect;
  let ctaDisabled = joining;

  if (closed) {
    if (me?.joined && me.entry) {
      heroValue = formatScore(me.entry.score, lang);
      heroTone = valueTone(me.entry.score);
      pitch = w.closedHint;
    } else {
      heroValue = '—';
      pitch = wallet ? w.notJoinedClosed : w.closedHint;
    }
    ctaLabel = w.currentWeekAction;
    ctaAction = onCurrentWeek;
  } else if (!wallet) {
    heroValue = '—';
    pitch = w.connectLine;
    ctaLabel = w.connectAction;
    ctaAction = onConnect;
  } else if (waitingStanding) {
    heroValue = '—';
    pitch = w.loadingStanding;
    ctaLabel = w.loadingAction;
    ctaDisabled = true;
  } else if (failedStanding) {
    heroValue = '—';
    pitch = w.loadFailed;
    ctaLabel = w.tryAgain;
    ctaAction = onRetry;
  } else if (!me || !me.joined) {
    heroValue = w.bronze;
    pitch = w.joinLine;
    ctaLabel = joining ? w.joiningAction : w.joinAction;
    ctaAction = onJoin;
  } else {
    heroValue = me.entry ? formatScore(me.entry.score, lang) : digits('0.00', lang);
    heroTone = me.entry ? valueTone(me.entry.score) : undefined;
    pitch = me.qualified ? w.qualifiedReady : w.joinedDivision(w[me.division]);
    ctaLabel = actLabel;
    ctaAction = onAct;
  }

  const ratio = me?.joined ? progressRatio(me.progress) : 0;
  const progressText =
    me?.joined && me.progress.secondary !== null && me.progress.secondaryRequired !== null
      ? w.progressTrades(
          digits(String(me.progress.primary), lang),
          digits(String(me.progress.primaryRequired), lang),
          digits(String(me.progress.secondary), lang),
          digits(String(me.progress.secondaryRequired), lang),
        )
      : me?.joined
        ? w.progressMarkets(digits(String(me.progress.primary), lang), digits(String(me.progress.primaryRequired), lang))
        : null;

  const payoutTileLabel = closed ? w.tileFinalPayout : w.tilePayout;
  const payoutVal = me?.entry && safeMicro(me.entry.payoutMicro) > 0n ? formatUsdcFigure(me.entry.payoutUsdc, lang) : '—';
  const thirdTile: { label: string; value: string; unit?: string } =
    me?.joined && me.entry
      ? league === 'predictors'
        ? { label: w.tileAccuracy, value: digits(`${me.entry.hitsCount}/${me.entry.marketsCount}`, lang) }
        : { label: w.tileDiscipline, value: formatMultiplier(me.entry.disciplineMultiplier, lang) }
      : league === 'predictors'
        ? { label: w.tileThreshold, value: thresholdLabel, unit: w.unitMarkets }
        : { label: w.tileThreshold, value: thresholdLabel };

  return (
    <Panel tone="hi" pad="l" gap={20} label={w.yourStanding}>
      <div className={s.top}>
        <Kick>{w.yourStanding}</Kick>
        <div className={s.topEnd}>
          {me?.joined ? <DivisionChip division={me.division} /> : null}
          <Info label={w.howItWorks}>{rulesText}</Info>
        </div>
      </div>

      <div className={s.hero}>
        <Figure size="xl" value={heroValue} tone={heroTone} />
        <p className={s.pitch}>{pitch}</p>
      </div>

      {me?.joined && !closed && progressText ? (
        <div className={s.progressWrap}>
          <div className={s.progressEnds}>
            <span>{progressText}</span>
            <span>{digits(`${Math.round(ratio * 100)}%`, lang)}</span>
          </div>
          <div className={s.track} role="presentation">
            <span className={s.fill} style={{ transform: `scaleX(${ratio})` }} />
          </div>
        </div>
      ) : null}

      <div className={s.sideTiles}>
        <Tile label={w.tileRank} value={me?.rank ? `#${digits(String(me.rank), lang)}` : '—'} />
        <Tile label={thirdTile.label} value={thirdTile.value} unit={thirdTile.unit} />
        <Tile label={payoutTileLabel} value={payoutVal} unit={payoutVal !== '—' ? 'USDC' : undefined} />
      </div>

      <p className={s.errSlot} role="status" aria-live="polite">
        {joinError === 'declined' ? w.joinDeclined : joinError === 'failed' ? w.joinFailed : ''}
      </p>

      <Action busy={joining} disabled={ctaDisabled} onClick={ctaAction}>
        {ctaLabel}
      </Action>
    </Panel>
  );
}

/* ---------------------------------------------------------------- right side: Pool & Division Ladder */

function PoolLadderPanel({
  fund,
  divisions,
  activeDivision,
  lang,
  onSelectDivision,
}: {
  fund: FundSummary | null;
  divisions: readonly DivisionSummary[];
  activeDivision: DivisionFilter;
  lang: Lang;
  onSelectDivision: (division: DivisionId) => void;
}) {
  const w = useWords(LEAGUES);
  const capPct = fund ? digits(String(Math.round(fund.walletCapBps / 100)), lang) : digits('25', lang);
  const balanceKnown = fundBalanceKnown(fund);
  const hasPool = fundHasWeeklyPool(fund);
  const poolFigure = balanceKnown && fund ? formatUsdcFigure(fund.leaguePoolUsdc, lang) : '—';
  const poolNote =
    fund && fund.configured && fund.balanceMicro === null
      ? w.fundUnread
      : !hasPool
        ? w.fundUnfunded
        : w.fundWalletShare(capPct);

  return (
    <Panel gap={16} label={w.poolTitle}>
      <div className={s.top}>
        <Kick>{w.poolTitle}</Kick>
        <Info label={w.poolInfoLabel}>{w.poolInfoText}</Info>
      </div>

      <div className={s.hero}>
        <Figure size="l" value={poolFigure} unit={poolFigure !== '—' ? 'USDC' : undefined} />
        <p className={s.poolNote}>{poolNote}</p>
      </div>

      <div className={s.ladder}>
        {divisions.map((div) => {
          const selected = activeDivision === div.id;
          const pct = digits(String(Math.round(div.poolBps / 100)), lang);
          const poolAmt = balanceKnown ? `${formatUsdcFigure(div.poolUsdc, lang)} USDC` : '—';
          return (
            <button
              key={div.id}
              type="button"
              className={s.ladderRow}
              aria-pressed={selected}
              onClick={() => onSelectDivision(div.id)}
            >
              <span className={s.ladderLeft}>
                <span className={s.ladderName}>{w[div.id]}</span>
                <span className={s.ladderSub}>{w.divMembers(digits(String(div.participants), lang))}</span>
              </span>
              <span className={s.ladderRight}>
                <span className={s.ladderAmount}>{poolAmt}</span>
                <span className={s.ladderShare}>{w.divShare(pct)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------- small badges */

function DivisionChip({ division }: { division: DivisionId }) {
  const w = useWords(LEAGUES);
  return <Chip>{w[division]}</Chip>;
}

function MovementMark({ movement }: { movement: LeagueMovement }) {
  const w = useWords(LEAGUES);
  if (movement === 'up') {
    return (
      <span className={s.moveUp} title={w.moveUp} aria-label={w.moveUp}>
        ▲
      </span>
    );
  }
  if (movement === 'down') {
    return (
      <span className={s.moveDown} title={w.moveDown} aria-label={w.moveDown}>
        ▼
      </span>
    );
  }
  return (
    <span className={s.moveStay} title={w.moveStay} aria-label={w.moveStay}>
      —
    </span>
  );
}
