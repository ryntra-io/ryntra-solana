'use client';

import Link from 'next/link';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import type { MineRow, Numbers } from '@/lib/predictions/shelf/types';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { Cell, Panel, QuietLink, Table, TableHead, TableRow, Title } from '@/terminal/ui';
import { POOL_PROVIDER, coinMoney, mineSections, mineStep, pendingText, percentOfBps } from './actions';
import { dayOptions, marketHref } from './model';
import { useNumbers } from './useShelf';
import { PREDICT } from './words';
import v from './predict.module.css';

type W = (typeof PREDICT)['en'];
type Pay = Readonly<{ symbol: string | null; decimals: number }>;
type Kind = 'created' | 'liquidity';

const COLUMNS = 'minmax(240px, 3fr) minmax(96px, 0.8fr) minmax(96px, 0.8fr) minmax(112px, 0.9fr) minmax(140px, 1.1fr) minmax(148px, 1fr)';
const FOLD = ['minmax(220px, 3fr) minmax(96px, 0.8fr) minmax(96px, 0.8fr) minmax(140px, 1.1fr) minmax(148px, 1fr)', 'minmax(200px, 3fr) minmax(96px, 0.8fr) minmax(140px, 1.1fr) minmax(148px, 1fr)'] as const;

/** A chance as the person reads it: «62%», «0.4%». */
const percent = (chance: number) => `${chance > 0 && chance < 0.01 ? (chance * 100).toFixed(1) : Math.round(chance * 100)}%`;

/** The coin each market is paid in, from the program's numbers; a market they do not name yet has no figure in money. */
function paysOf(numbers: Numbers | null): (market: string) => Pay | null {
  const byMarket = new Map((numbers?.rows ?? []).map((row) => [row.market, row.collateral]));
  const byMint = new Map((numbers?.collateral ?? []).map((row) => [row.pay.mint, row.pay]));
  return (market) => byMint.get(byMarket.get(market) ?? '') ?? null;
}

const stateOf = (row: MineRow, w: W) => (row.winner ? w.mResolved(row.winner === 'yes' ? w.yes : w.no) : row.phase === 'open' ? w.sOpen : row.phase === 'closed' ? w.sClosed : w.closed);

/** Where a row leads and what it says there: the market's own page — its result to name, its payout, its liquidity. */
function Door({ row, kind, w }: { row: MineRow; kind: Kind; w: W }) {
  const step = mineStep(row);
  const href = `${marketHref(POOL_PROVIDER, row.market)}${kind === 'liquidity' && !step ? '?panel=liquidity' : ''}`;
  return (
    <QuietLink size="s" href={href} className={v.rowAct}>
      {step === 'resolve' ? w.nameResult : step === 'collect' ? w.collect : step === 'withdraw' ? w.lWithdraw : w.manage}
    </QuietLink>
  );
}

function Section({ title, rows, kind, payOf, w }: { title: string; rows: readonly MineRow[]; kind: Kind; payOf: (market: string) => Pay | null; w: W }) {
  const lang = useLang();
  const narrow = useNarrow();
  const say = (text: string | null) => (text === null ? w.none : digits(text, lang));
  const day = (iso: string) => dateText(Date.parse(iso), dayOptions(Date.parse(iso), Date.now()), lang);
  const money = (row: MineRow, raw: string | null) => {
    const pay = payOf(row.market);
    return pay ? coinMoney(raw, pay) : null;
  };
  // Created: the chance and what the pool holds. Liquidity: the wallet's share of the pool and what it is worth now.
  const first = (row: MineRow) => (kind === 'created' ? (row.yes === null ? null : percent(row.yes)) : row.position ? percentOfBps(row.position.shareBps) : null);
  const second = (row: MineRow) => (kind === 'created' ? money(row, row.vault) : money(row, row.position?.value ?? null));
  const waiting = (row: MineRow) => {
    const pay = payOf(row.market);
    return kind === 'liquidity' && row.position && pay ? pendingText(row.position, pay.decimals, w.yes, w.no) : null;
  };
  return (
    <Panel pad="none" edge className={v.panel} label={title}>
      <div className={v.sectionHead}>
        <Title as="h2">{title}</Title>
      </div>
      {narrow ? (
        <div className={v.phoneRows} role="list" aria-label={title}>
          {rows.map((row) => (
            <div key={row.market} role="listitem" className={v.phoneRow}>
              <span className={v.marketWords}>
                <Link className={v.phoneTitle} href={marketHref(POOL_PROVIDER, row.market)}>
                  {row.question}
                </Link>
                <span className={v.sub}>{[stateOf(row, w), first(row) === null ? null : say(first(row))].filter(Boolean).join(' · ')}</span>
              </span>
              <span className={v.phoneSide}>
                {second(row) === null ? null : <span>{say(second(row))}</span>}
                <Door row={row} kind={kind} w={w} />
              </span>
            </div>
          ))}
        </div>
      ) : (
        <Table columns={COLUMNS} fold={FOLD} minWidth={720} label={title}>
          <TableHead>
            <Cell head>{w.colMarket}</Cell>
            <Cell head end>
              {kind === 'created' ? w.chanceOf : w.lShare}
            </Cell>
            <Cell head end fold={2}>
              {kind === 'created' ? w.inPool : w.lValue}
            </Cell>
            <Cell head end fold={1}>
              {kind === 'created' ? w.endsCap : w.lResiduals}
            </Cell>
            <Cell head end>
              {w.colState}
            </Cell>
            <Cell head end>
              <span className={v.hidden}>{w.manage}</span>
            </Cell>
          </TableHead>
          {rows.map((row) => (
            <TableRow key={row.market}>
              <span role="cell" className={v.marketCell}>
                <span className={v.marketWords}>
                  <Link className={v.marketLink} href={marketHref(POOL_PROVIDER, row.market)}>
                    {row.question}
                  </Link>
                </span>
              </span>
              <Cell end>{say(first(row))}</Cell>
              <Cell end fold={2}>
                {say(second(row))}
              </Cell>
              <Cell end fold={1} tone={kind === 'liquidity' && !waiting(row) ? 'dim' : undefined}>
                {kind === 'created' ? day(row.endsAt) : say(waiting(row))}
              </Cell>
              <Cell end tone={mineStep(row) ? undefined : 'dim'}>
                {stateOf(row, w)}
              </Cell>
              <Cell end>
                <Door row={row} kind={kind} w={w} />
              </Cell>
            </TableRow>
          ))}
        </Table>
      )}
    </Panel>
  );
}

/**
 * The wallet's own markets under «My predictions»: «My markets» — the ones it created, with the chance, what the pool
 * holds and where each stands — and «My liquidity» — the pools it provides to, with its share and what that is worth
 * now. A row whose market waits for the creator's word, or owes the wallet something, says so and leads to the market's
 * page, where it is done. Each section stands only when it has a row. What a creator earned is not on chain — no
 * column of it is drawn.
 */
export function MineMarkets({ rows }: { rows: readonly MineRow[] }) {
  const w = useWords(PREDICT);
  const numbers = useNumbers();
  const { created, liquidity } = mineSections(rows);
  const payOf = paysOf(numbers.value);
  if (created.length === 0 && liquidity.length === 0) return null;
  return (
    <>
      {created.length ? <Section title={w.myMarkets} rows={created} kind="created" payOf={payOf} w={w} /> : null}
      {liquidity.length ? <Section title={w.myLiquidity} rows={liquidity} kind="liquidity" payOf={payOf} w={w} /> : null}
    </>
  );
}
