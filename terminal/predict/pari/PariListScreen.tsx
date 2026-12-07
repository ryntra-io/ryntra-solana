'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { PREDICT_PATH } from '@/terminal/predict/model';
import { connectWallet } from '@/terminal/shell/Wallet';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { useMarket } from '@/terminal/shell/useMarket';
import { Action, Cell, CoinLogo, Kick, Page, PageHead, Panel, Quiet, QuietLink, Table, TableHead, TableRow, Tabs, Title, coinIcon, priceText } from '@/terminal/ui';
import { NEW_PARI_PATH, PARI_PATH, dollarText, isWayOut, mineOf, moveOf, pariHref, readyBets, readyHref, splitOf, stakeOf, type PariView } from './model';
import { Bank, CardBones, Countdown, Nothing, Scale, StateChip, useCoin, useMinuteText, useQuestion } from './parts';
import { useNow, usePariList } from './usePari';
import { PARI } from './words';
import p from './pari.module.css';

type W = (typeof PARI)['en'];
type Tab = 'all' | 'mine';

/** One bet as a card: where it stands and its clock, the question (it opens the bet), the two sides, the bank. */
function BetCard({ view, now, mine, w }: { view: PariView; now: number; mine: boolean; w: W }) {
  const question = useQuestion();
  const coin = useCoin();
  const q = question(view);
  return (
    <Panel as="article" gap={14} className={p.card} label={q}>
      <div className={p.cardTop}>
        <StateChip view={view} />
        <Countdown view={view} now={now} />
      </div>
      <Link className={p.cardTitle} href={pariHref(view.vault)}>
        {q}
      </Link>
      <div className={p.cardFoot}>
        <Scale view={view} />
      </div>
      <div className={p.cardTop}>
        <Bank view={view} />
        {mine ? <span className={p.mineMark}>{w.yourStake(coin(stakeOf(view), view.collateral))}</span> : null}
      </div>
    </Panel>
  );
}

/**
 * The first frame of an empty list: ready price bets on the coins' prices now — SOL, JUP, MET, a level a little off the
 * price, decided in a day or two —, each opening «New bet» filled in, with only the stake left to choose. Quiet cards:
 * the screen's one amber action stays «New bet». Without a price read, the plain line.
 */
function ReadyBets({ now, w }: { now: number; w: W }) {
  const towers = useMarket().towers;
  const lang = useLang();
  const minute = useMinuteText();
  const hour = Math.floor(now / 3_600);
  // Each ticker's coin as the market reads it: the deepest pool of that name, its price only where it was measured.
  const coins = useMemo(() => {
    const by = new Map<string, (typeof towers)[number]>();
    for (const tower of towers) {
      if (!(tower.price > 0) || tower.unread?.includes('price')) continue;
      const ticker = tower.symbol.toUpperCase();
      const was = by.get(ticker);
      if (!was || tower.liquidity > was.liquidity) by.set(ticker, tower);
    }
    return by;
  }, [towers]);
  const bets = useMemo(() => readyBets(new Map([...coins].map(([ticker, tower]) => [ticker, tower.price])), hour * 3_600), [coins, hour]);
  if (!bets.length) return <Nothing line={w.empty} />;
  return (
    <div className={p.ready}>
      <Title as="h2">{w.readyTitle}</Title>
      <div className={p.cards} role="list" aria-label={w.readyTitle}>
        {bets.map((bet) => {
          const tower = coins.get(bet.asset);
          const q = digits(w.priceQ(bet.asset, bet.kind === 'price_above' ? w.above : w.below, dollarText(bet.threshold), minute(bet.at)), lang);
          return (
            <div key={bet.asset} role="listitem">
              <Panel as="article" gap={14} className={p.card} label={q}>
                <div className={p.cardTop}>
                  <span className={p.readyCoin}>
                    <CoinLogo src={tower ? coinIcon(tower) : null} symbol={bet.asset} size="s" eager />
                    {bet.asset}
                  </span>
                  {tower ? (
                    <span className={p.readyNow}>
                      <Kick>{w.readyNow}</Kick>
                      <span className={p.readyPrice}>{priceText(tower.price, lang)}</span>
                    </span>
                  ) : null}
                </div>
                <Link className={p.cardTitle} href={readyHref(bet)}>
                  {q}
                </Link>
                <div className={p.cardFoot}>
                  <span className={p.readyGo}>{w.readyOpen}</span>
                </div>
              </Panel>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The way out of a row of «Mine»: a quiet link to the bet, saying what waits there. */
function RowMove({ view, w }: { view: PariView; w: W }) {
  const coin = useCoin();
  const move = moveOf(view);
  if (!isWayOut(move) && move !== 'resolve' && move !== 'launch') return null;
  const back = view.mine?.payout ?? stakeOf(view).toString();
  const word =
    move === 'claim'
      ? view.mine?.payout
        ? w.collect(coin(view.mine.payout, view.collateral))
        : w.collectPlain
      : move === 'close'
        ? w.close
        : move === 'refund' || move === 'void'
          ? w.refund(coin(back, view.collateral))
          : move === 'launch'
            ? w.launch
            : w.resolvePlain;
  return (
    <QuietLink size="s" href={pariHref(view.vault)}>
      {word}
    </QuietLink>
  );
}

const COLUMNS = 'minmax(240px, 3fr) minmax(104px, 0.8fr) minmax(104px, 0.8fr) minmax(140px, 1fr) minmax(140px, 1fr)';
const FOLD = ['minmax(220px, 3fr) minmax(104px, 0.8fr) minmax(140px, 1fr) minmax(140px, 1fr)'] as const;

/**
 * «My bets»: the bets this wallet staked in or acts on, its money out first — each row the question, the stake, the
 * bank, where it stands and, where something waits, the way to it. Shown in «Bets» and in «My predictions».
 */
export function MineRows({ rows, w }: { rows: readonly PariView[]; w: W }) {
  const narrow = useNarrow();
  const lang = useLang();
  const coin = useCoin();
  const question = useQuestion();
  if (narrow) {
    return (
      <div className={p.phoneRows} role="list" aria-label={w.myBets}>
        {rows.map((view) => (
          <div key={view.vault} role="listitem" className={p.phoneRow}>
            <span className={p.betCell}>
              <Link className={p.betLink} href={pariHref(view.vault)}>
                {question(view)}
              </Link>
              <span className={p.sub}>{digits(coin(stakeOf(view), view.collateral), lang)}</span>
            </span>
            <span className={p.phoneSide}>
              <StateChip view={view} />
              <RowMove view={view} w={w} />
            </span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <Table columns={COLUMNS} fold={FOLD} minWidth={720} label={w.myBets}>
      <TableHead>
        <Cell head>{w.colBet}</Cell>
        <Cell head end>
          {w.colStake}
        </Cell>
        <Cell head end fold={1}>
          {w.colBank}
        </Cell>
        <Cell head end>
          {w.colState}
        </Cell>
        <Cell head end>
          <span className={p.hidden}>{w.colMove}</span>
        </Cell>
      </TableHead>
      {rows.map((view) => (
        <TableRow key={view.vault}>
          <span role="cell" className={p.betCell}>
            <Link className={p.betLink} href={pariHref(view.vault)}>
              {question(view)}
            </Link>
          </span>
          <Cell end>{coin(stakeOf(view), view.collateral)}</Cell>
          <Cell end fold={1}>
            {coin(splitOf(view).total, view.collateral)}
          </Cell>
          <Cell end>
            <StateChip view={view} />
          </Cell>
          <Cell end>
            <RowMove view={view} w={w} />
          </Cell>
        </TableRow>
      ))}
    </Table>
  );
}

/**
 * «My bets» in «My predictions»: the wallet's bets above its holdings, only when it has any. Without a
 * wallet, nothing — that page says it once for both.
 */
export function MinePari({ owner }: { owner: string | null }) {
  const w = useWords(PARI);
  const read = usePariList(owner, true);
  const rows = useMemo(() => mineOf(read.value?.pari ?? []), [read.value]);
  const down = read.status === 'failed' && !read.value;
  if (!owner || (rows.length === 0 && !down)) return null;
  return (
    <Panel pad="none" edge label={w.myBets}>
      <div className={p.mineHead}>
        <Title as="h2">{w.myBets}</Title>
        <QuietLink size="s" href={PARI_PATH}>
          {w.back}
        </QuietLink>
      </div>
      {down ? (
        <Nothing down line={w.failed}>
          <Quiet size="s" onClick={read.again}>
            {w.again}
          </Quiet>
        </Nothing>
      ) : (
        <MineRows rows={rows} w={w} />
      )}
      {read.more ? (
        <div className={p.moreRow}>
          <Quiet size="s" onClick={read.more} disabled={read.moreBusy}>
            {w.more}
          </Quiet>
        </div>
      ) : null}
    </Panel>
  );
}

/** The door to «Bets» from the «Predictions» shelf: one quiet link in its head. */
export function PariDoor() {
  const w = useWords(PARI);
  return (
    <QuietLink size="s" href={PARI_PATH}>
      {w.door}
    </QuietLink>
  );
}

/**
 * «Bets» at `/predictions/pari`: bets between people as cards across the working width — where each
 * stands and its clock, the question, both sides of the bank —, and «Mine», the wallet's own as rows with their way
 * out. One amber action: «New bet». A list with nothing to show is one sentence with its way on beside it.
 */
export function PariListScreen() {
  const w = useWords(PARI);
  const router = useRouter();
  const narrow = useNarrow();
  const owner = useWallet((st) => st.connection?.address ?? null);
  const [tab, setTab] = useState<Tab>('all');
  const listed = usePariList(owner);
  // «Mine» is read by the wallet itself: every bet of its own, not those that happen to be on the first page.
  const own = usePariList(owner, true);
  const read = tab === 'all' ? listed : own;
  const now = useNow();
  const all = listed.value?.pari ?? [];
  const mine = useMemo(() => mineOf(own.value?.pari ?? []), [own.value]);
  const mineSet = useMemo(() => new Set(mine.filter((m) => stakeOf(m) > 0n).map((m) => m.vault)), [mine]);
  const rows = tab === 'all' ? all : mine;
  const nothing =
    tab === 'mine' && !owner
      ? 'wallet'
      : read.status === 'reading' && !read.value
        ? 'reading'
        : read.status === 'failed' && !read.value
          ? 'failed'
          : rows.length === 0
            ? tab === 'mine'
              ? 'mineEmpty'
              : 'empty'
            : null;

  const tabs = (
    <Tabs<Tab>
      bare
      label={w.tabs}
      value={tab}
      onChange={setTab}
      items={[
        { id: 'all', label: w.tabAll },
        { id: 'mine', label: w.tabMine, count: mine.length ? String(mine.length) : undefined },
      ]}
    />
  );
  const open = (
    <Action size="m" full={false} onClick={() => router.push(NEW_PARI_PATH)}>
      {w.newBet}
    </Action>
  );
  const mark = (
    <>
      <QuietLink size="s" href={PREDICT_PATH}>
        {w.toShelf}
      </QuietLink>
      {narrow ? null : open}
    </>
  );

  return (
    <Page kind="desk" grid data-pari-list="" data-state={nothing ?? 'live'} data-tab={tab} data-stale={read.stale ? '' : undefined}>
      <PageHead title={w.title} tabs={tabs} mark={mark} />
      {narrow ? <div className={p.tools}>{open}</div> : null}
      <div className={p.main}>
        {read.stale ? (
          <p className={p.line} role="status">
            {w.stale}
          </p>
        ) : null}
        {nothing === 'wallet' ? (
          <Nothing line={w.mineNoWallet}>
            <Quiet size="s" onClick={connectWallet}>
              {w.connect}
            </Quiet>
          </Nothing>
        ) : nothing === 'reading' ? (
          <CardBones n={tab === 'all' ? 6 : 3} label={w.reading} />
        ) : nothing === 'failed' ? (
          <Nothing down line={w.failed}>
            <Quiet size="s" onClick={read.again}>
              {w.again}
            </Quiet>
          </Nothing>
        ) : nothing === 'empty' ? (
          <ReadyBets now={now} w={w} />
        ) : nothing ? (
          <Nothing line={w[nothing]} />
        ) : tab === 'mine' ? (
          <Panel pad="none" edge label={w.myBets}>
            <MineRows rows={rows} w={w} />
          </Panel>
        ) : (
          <div className={p.cards} role="list" aria-label={w.title}>
            {rows.map((view) => (
              <div key={view.vault} role="listitem">
                <BetCard view={view} now={now} mine={mineSet.has(view.vault)} w={w} />
              </div>
            ))}
          </div>
        )}
        {read.more && !nothing ? (
          <div className={p.moreRow}>
            <Quiet size="s" onClick={read.more} disabled={read.moreBusy}>
              {w.more}
            </Quiet>
          </div>
        ) : null}
      </div>
    </Page>
  );
}
