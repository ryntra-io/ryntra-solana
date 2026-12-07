'use client';

import { useEffect, useMemo, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { logoChain, logoOf } from '@/terminal/market/depth-view';
import { coinHref } from '@/terminal/shell/shelves';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { Cell, Chip, CoinCell, Info, ListRow, Page, PageHead, Panel, Quiet, Search, Segment, Table, TableHead, TableRow, Tabs, changeText, changeTone, cx, priceText, usdText } from '@/terminal/ui';
import { MARKET_AGAIN_MS, marketAt, marketLine, type MarketFigure } from './market';
import { DEFAULT_VIEW, ROWS_FIRST, ROWS_MORE, ROWS_PHONE, STATE_FILTERS, issuerTabs, nothingOf, shelfRows, sortBy, type IssuerTab, type ShelfStock, type SortKey, type StateFilter } from './model';
import { useStocks } from './useStocks';
import { STOCKS_SHELF } from './words';
import v from './shelf.module.css';

type W = (typeof STOCKS_SHELF)['en'];

/** The desk's columns: the company, its issuer, the price, the day's move, the day's volume, the depth, the exchange. */
const COLUMNS = 'minmax(220px, 2fr) minmax(112px, 1fr) minmax(96px, 1fr) minmax(84px, 0.8fr) minmax(104px, 1fr) minmax(104px, 1fr) minmax(132px, 1fr)';
/** As the table narrows: the depth goes first, then the issuer and the volume — the company, its price, move and exchange stay. */
const FOLD = [
  'minmax(200px, 2fr) minmax(104px, 1fr) minmax(92px, 1fr) minmax(80px, 0.8fr) minmax(100px, 1fr) minmax(124px, 1fr)',
  'minmax(180px, 2fr) minmax(92px, 1fr) minmax(80px, 0.8fr) minmax(120px, 1fr)',
] as const;

const STATE_WORD: Readonly<Record<StateFilter, keyof W>> = { all: 'stateAll', open: 'open', closed: 'closed', preipo: 'preipo' };
const STATE_SHORT: Readonly<Record<StateFilter, keyof W>> = { all: 'stateAll', open: 'openShort', closed: 'closedShort', preipo: 'preipo' };

const text = (w: W, key: keyof W): string => w[key] as string;

/**
 * A company's logo the way the Market draws a coin's: the token's own picture from its metadata through Ryntra's proxy (the
 * page loads no picture from another site), then the engine's logo route — the letter only when none of them loads.
 */
function logoProps(stock: ShelfStock): Readonly<{ icon: string | null; also: string[] }> {
  const chain = logoChain(stock.mint, stock.icon, logoOf({ id: stock.mint, icon: stock.icon }));
  return { icon: chain.src, also: chain.also };
}

/** The exchange of a row in one short mark: open lights mint; closed, before the IPO and paused stand quiet; not known — «—». */
function ExchangeMark({ stock, w }: { stock: ShelfStock; w: W }) {
  if (stock.halted) return <Chip>{w.paused}</Chip>;
  if (stock.exchange === 'preipo') return <Chip>{w.preipo}</Chip>;
  if (stock.exchange === 'open') {
    return (
      <Chip tone="ok" dot>
        {w.rowOpen}
      </Chip>
    );
  }
  if (stock.exchange === 'closed') {
    return (
      <Chip dot>
        {w.rowClosed}
      </Chip>
    );
  }
  return <span className={v.dim}>{w.rowUnknown}</span>;
}

/** A sortable column's head: its name is a button; the column the rows stand by is marked, and which way. */
function SortHead({ id, label, sort, onSort, fold, w }: { id: SortKey; label: string; sort: Readonly<{ key: SortKey; down: boolean }>; onSort: (key: SortKey) => void; fold?: 1 | 2; w: W }) {
  const on = sort.key === id;
  return (
    <Cell head end sorted={on} fold={fold} className={cx(on && !sort.down && v.up)}>
      <button type="button" className={v.sortButton} aria-label={w.sortBy(label)} aria-pressed={on} onClick={() => onSort(id)}>
        {label}
      </button>
    </Cell>
  );
}

function DeskRows({ rows, sort, onSort, w }: { rows: readonly ShelfStock[]; sort: Readonly<{ key: SortKey; down: boolean }>; onSort: (key: SortKey) => void; w: W }) {
  const lang = useLang();
  return (
    <Table columns={COLUMNS} fold={FOLD} minWidth={880} label={w.title}>
      <TableHead>
        <Cell head>{w.company}</Cell>
        <Cell head fold={2}>
          {w.issuer}
        </Cell>
        <SortHead id="price" label={w.price} sort={sort} onSort={onSort} w={w} />
        <SortHead id="change" label={w.change} sort={sort} onSort={onSort} w={w} />
        <SortHead id="volume" label={w.volume} sort={sort} onSort={onSort} fold={2} w={w} />
        <SortHead id="liquidity" label={w.liquidity} sort={sort} onSort={onSort} fold={1} w={w} />
        <Cell head end>
          {w.exchange}
        </Cell>
      </TableHead>
      {rows.map((stock) => (
        <TableRow key={stock.mint}>
          <CoinCell {...logoProps(stock)} symbol={stock.symbol} name={stock.name} href={coinHref(stock.mint, 'live')} />
          <Cell tone="dim" fold={2}>
            {text(w, stock.issuer)}
          </Cell>
          <Cell end>{stock.price === null ? w.rowUnknown : priceText(stock.price, lang)}</Cell>
          <Cell end tone={stock.change24h === null ? 'dim' : changeTone(stock.change24h)}>
            {stock.change24h === null ? w.rowUnknown : changeText(stock.change24h, lang)}
          </Cell>
          <Cell end fold={2}>
            {stock.volume === null ? w.rowUnknown : usdText(stock.volume, lang)}
          </Cell>
          <Cell end tone="dim" fold={1}>
            {stock.liquidity === null ? w.rowUnknown : usdText(stock.liquidity, lang)}
          </Cell>
          <Cell end>
            <ExchangeMark stock={stock} w={w} />
          </Cell>
        </TableRow>
      ))}
    </Table>
  );
}

/** A phone's rows: the company and its exchange's state under it, the price and the day's move on the right. */
function PhoneRows({ rows, w }: { rows: readonly ShelfStock[]; w: W }) {
  const lang = useLang();
  const state = (stock: ShelfStock): string =>
    stock.halted ? w.paused : stock.exchange === 'preipo' ? w.preipo : stock.exchange === 'open' ? w.open : stock.exchange === 'closed' ? w.closed : text(w, stock.issuer);
  return (
    <div className={v.phoneRows} role="list" aria-label={w.title}>
      {rows.map((stock) => (
        <div key={stock.mint} role="listitem" className={v.phoneRow} data-exchange={stock.halted ? 'paused' : stock.exchange}>
          <ListRow
            {...logoProps(stock)}
            symbol={stock.symbol}
            name={`${stock.name} · ${state(stock)}`}
            value={stock.price === null ? w.rowUnknown : priceText(stock.price, lang)}
            change={stock.change24h === null ? undefined : changeText(stock.change24h, lang)}
            tone={stock.change24h === null ? undefined : changeTone(stock.change24h)}
            href={coinHref(stock.mint, 'live')}
            label={w.openOne(stock.symbol)}
          />
        </div>
      ))}
    </div>
  );
}

function Bones({ n, label }: { n: number; label: string }) {
  return (
    <div className={v.bones} role="status" aria-label={label} aria-busy="true">
      {Array.from({ length: n }, (_, at) => (
        <span key={at} className={v.boneRow} aria-hidden="true">
          <span className={v.boneDisc} />
          <span className={v.bone} />
          <span className={v.grow} />
          <span className={cx(v.bone, v.boneShort)} />
        </span>
      ))}
    </div>
  );
}

/**
 * «Stocks»: every tokenized stock the engine lists on Solana, from every issuer it knows — xStocks, Backpack,
 * Ondo, PreStocks — on one desk. The issuers stand as the head's tabs; under them the exchange — all, open now, closed
 * now, before the IPO — and a search by company or ticker. The table sorts by price, the day's move, volume or depth; a
 * row opens the stock's own page, where it is bought and sold. A phone has the same tabs and filters, and its rows.
 */
export function StocksScreen() {
  const w = useWords(STOCKS_SHELF);
  const lang = useLang();
  const narrow = useNarrow();
  const read = useStocks();
  const [issuer, setIssuer] = useState<IssuerTab>(DEFAULT_VIEW.issuer);
  const [state, setState] = useState<StateFilter>(DEFAULT_VIEW.state);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(DEFAULT_VIEW.sort);
  const first = narrow ? ROWS_PHONE : ROWS_FIRST;
  const [limit, setLimit] = useState(first);
  useEffect(() => setLimit(first), [issuer, state, query, sort, first]);

  const stocks = useMemo(() => read.stocks ?? [], [read.stocks]);
  const rows = useMemo(() => shelfRows(stocks, { issuer, state, query, sort }), [stocks, issuer, state, query, sort]);
  const tabs = useMemo(() => issuerTabs(stocks, state, issuer), [stocks, state, issuer]);
  const nothing = nothingOf(read.status, read.stocks, rows);
  const shown = rows.slice(0, limit);
  const filtered = issuer !== 'all' || state !== 'all' || query.trim().length > 0;
  // The market's hours, read from the browser's own clock once the page stands, and again each minute.
  const [market, setMarket] = useState<MarketFigure | null>(null);
  useEffect(() => {
    const read = () => setMarket(marketAt(Date.now()));
    read();
    const timer = window.setInterval(read, MARKET_AGAIN_MS);
    return () => window.clearInterval(timer);
  }, []);

  const head = (
    <Tabs
      bare
      label={w.issuers}
      value={issuer}
      onChange={setIssuer}
      items={tabs.map(({ id, count }) => ({ id, label: text(w, id), ...(read.stocks && !narrow ? { count: digits(String(count), lang) } : {}) }))}
    />
  );

  return (
    <Page kind="desk" grid data-stocks-shelf="" data-state={nothing ?? 'live'} data-issuer={issuer} data-filter={state}>
      <PageHead title={w.title} tabs={head} />
      <Panel pad="none" edge className={v.panel}>
        <div className={v.bar}>
          <Segment className={v.states} label={w.state} value={state} onChange={setState} items={STATE_FILTERS.map((id) => ({ id, label: text(w, narrow ? STATE_SHORT[id] : STATE_WORD[id]) }))} />
          <Info label={w.about}>
            <span className={v.about}>
              <span>{w.aboutText}</span>
              <span>{w.aboutHours}</span>
              <span>{w.preipoText}</span>
              <span>{w.aboutTerms}</span>
            </span>
          </Info>
          {market ? (
            <span className={v.market} data-stocks-market={market.open ? 'open' : 'closed'}>
              {marketLine(w, market, lang)}
            </span>
          ) : null}
          <span className={v.grow} />
          <div className={v.search}>
            <Search value={query} onChange={setQuery} placeholder={w.search} />
          </div>
        </div>
        {nothing === 'reading' ? (
          <Bones n={narrow ? 8 : 10} label={w.reading} />
        ) : nothing ? (
          <div className={v.none} role="status" data-down={nothing === 'failed' ? '' : undefined}>
            <span>{nothing === 'failed' ? w.failed : nothing === 'none' ? w.none : w.noMatch}</span>
            {nothing === 'failed' ? (
              <Quiet size="s" onClick={read.again}>
                {w.again}
              </Quiet>
            ) : nothing === 'noMatch' && filtered ? (
              <Quiet
                size="s"
                onClick={() => {
                  setIssuer('all');
                  setState('all');
                  setQuery('');
                }}
              >
                {w.reset}
              </Quiet>
            ) : null}
          </div>
        ) : narrow ? (
          <PhoneRows rows={shown} w={w} />
        ) : (
          <DeskRows rows={shown} sort={sort} onSort={(key) => setSort((was) => sortBy(was, key))} w={w} />
        )}
        {rows.length > limit ? (
          <div className={v.moreRow}>
            <Quiet size="s" onClick={() => setLimit((was) => was + ROWS_MORE)}>
              {w.more}
            </Quiet>
          </div>
        ) : null}
      </Panel>
    </Page>
  );
}
