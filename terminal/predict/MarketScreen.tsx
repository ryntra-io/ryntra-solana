'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import type { PredictionMarket } from '@/lib/predictions/model';
import type { PoolView, ShelfPage, ShelfSide } from '@/lib/predictions/shelf/types';
import {
  Chip,
  DeskReset,
  Figure,
  Info,
  Kick,
  Page,
  PageHead,
  Panel,
  Quiet,
  QuietLink,
  SplitDesk,
  Tabs,
  Tile,
  Title,
  cx,
  deskStyles,
  setDeskFolded,
  type TicketSlot,
} from '@/terminal/ui';
import { shareUrl } from './actions';
import { BuyTicket } from './BuyTicket';
import { FloorFromMarket } from '@/terminal/futures/hedge/FloorFromMarket';
import { Collect, NameResult } from './Creator';
import { Liquidity } from './Liquidity';
import { MarketExplain } from './MarketExplain';
import { MINE_PATH, PREDICT_PATH, centsOf, dayOptions, feeText, heldText, labelOf, marketHref, phaseOf, shortAddress, sidePrice } from './model';
import { Bones, Nothing, Stale } from './parts';
import { useBuyTicket } from './store';
import { usePage, usePool } from './useShelf';
import { PREDICT } from './words';
import v from './predict.module.css';

type W = (typeof PREDICT)['en'];

const MARKET_DESK_SCREEN = 'predict-market';

/** A chance as the person reads it: «62%», «0.4%». */
const percent = (chance: number) => `${chance > 0 && chance < 0.01 ? (chance * 100).toFixed(1) : Math.round(chance * 100)}%`;

/**
 * «Share»: the market's own address with one line that names the question and the chance as the pool holds it now —
 * no word of what it will do. Handed to the device's own sheet where there is one, else copied; the button says so.
 */
function Share({ page, yes, w }: { page: ShelfPage; yes: number | null; w: W }) {
  const lang = useLang();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const share = async () => {
    const url = shareUrl(window.location.origin, marketHref(page.provider, page.event.id));
    const text = yes === null ? page.event.title : w.shareText(page.event.title, digits(percent(yes), lang));
    try {
      if (typeof navigator.share === 'function' && window.matchMedia('(max-width: 767px)').matches) return void (await navigator.share({ text, url }));
      await navigator.clipboard.writeText(`${text}\n${url}`);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), 2_000);
    } catch {
      /* The person closed the sheet, or the browser keeps the clipboard shut: nothing to say. */
    }
  };
  return (
    <Quiet size="s" onClick={() => void share()} data-predict-share="">
      {copied ? w.copied : w.share}
    </Quiet>
  );
}

/**
 * The question — the page's face: how the market stands, the question itself, the chance of «Yes» from the pool with
 * the split of the two sides, and «Yes» and «No» at their price to buy now (each sets the ticket's side). Past its end:
 * the chance as it last stood, or the side that won.
 */
function Question({ page, current, side, stale, mark, onPick, w }: { page: ShelfPage; current: PredictionMarket | null; side: ShelfSide; stale: boolean; mark: 'created' | 'yours' | null; onPick: (market: string, side: ShelfSide) => void; w: W }) {
  const lang = useLang();
  const phase = phaseOf(page.event);
  const pool = page.event.pool ?? null;
  const at = page.event.endDate ? Date.parse(page.event.endDate) : null;
  const day = at === null ? null : dateText(at, { ...dayOptions(at, Date.now()), hour: '2-digit', minute: '2-digit' }, lang);
  const when = phase === 'open' ? (day ? w.until(day) : null) : phase === 'awaiting' ? w.sClosed : day ? w.endedOn(day) : w.closed;
  const yes = current?.outcomes.find((o) => o.label === 'Yes')?.probability ?? null;
  const won = current?.outcomes.find((o) => o.winner === true)?.label ?? null;
  const price = (s: ShelfSide) => (current ? centsOf(sidePrice(page.prices[current.id], s, true), 'micro') : null);
  return (
    <Panel gap={16} edge>
      <div className={v.cardTop}>
        <span className={v.kick}>{when ?? w.none}</span>
        <span className={v.topMarks}>
          {mark === 'created' ? <Chip tone="ok">{w.createdChip}</Chip> : mark === 'yours' ? <Chip>{w.yourMarket}</Chip> : pool?.ryntra ? <Chip>{w.byRyntra}</Chip> : null}
          <Share page={page} yes={yes} w={w} />
        </span>
      </div>
      <h2 className={v.eventTitle}>{page.event.title}</h2>
      {page.event.subtitle ? <span className={v.sub}>{page.event.subtitle}</span> : null}
      <div className={v.eventLine}>
        <div className={v.cardFigure}>
          <Kick>{phase === 'resolved' ? w.result : phase === 'awaiting' ? w.chanceAtEnd : w.chanceOf}</Kick>
          <Figure size="xl" value={phase === 'resolved' ? (won === 'Yes' ? w.yes : won === 'No' ? w.no : w.none) : yes === null ? w.none : digits(percent(yes), lang)} />
        </div>
        {phase === 'open' && current ? (
          <div className={v.mSides} role="group" aria-label={w.sides}>
            {(['yes', 'no'] as const).map((s) => (
              <Quiet key={s} className={cx(v.pick, s === 'yes' ? v.pickYes : v.pickNo)} aria-pressed={side === s} onClick={() => onPick(current.id, s)}>
                <span>{s === 'yes' ? w.yes : w.no}</span>
                <span>{price(s) ? digits(w.cents(price(s)!), lang) : w.none}</span>
              </Quiet>
            ))}
          </div>
        ) : null}
      </div>
      <div className={v.split} aria-hidden="true">
        <span className={v.splitYes} style={{ flexGrow: yes ?? 0 }} />
        <span className={v.splitNo} style={{ flexGrow: yes === null ? 0 : 1 - yes }} />
      </div>
      {!page.trading && phase === 'open' ? <p className={v.line}>{w.notTrading(labelOf(page.provider))}</p> : null}
      <Stale show={stale} line={w.stale} />
    </Panel>
  );
}

/**
 * The pool's facts, each read from the chain: what its vault holds, the pool's fee and who takes it, when the market
 * opened and ends, and who names the result. Under them, behind «How it resolves»: the written rule and its source for
 * a market Ryntra made; for another's, that its creator decides. Rendered inside the collapsible `bottom` desk panel.
 */
function PoolFactsBody({ page, current, w }: { page: ShelfPage; current: PredictionMarket | null; w: W }) {
  const lang = useLang();
  const [rules, setRules] = useState(false);
  const pool = page.event.pool ?? null;
  const phase = phaseOf(page.event);
  const day = (iso: string | null) => (iso ? dateText(Date.parse(iso), dayOptions(Date.parse(iso), Date.now()), lang) : null);
  const held = heldText(pool);
  const [opened, ends] = [day(pool?.createdAt ?? page.event.startDate), day(page.event.endDate)];
  return (
    <>
      <div className={v.tiles}>
        {held ? <Tile label={w.inPool} value={digits(held, lang)} /> : null}
        {pool ? <Tile label={w.poolFee} value={digits(feeText(pool), lang)} /> : null}
        {opened ? <Tile label={w.opened} value={opened} /> : null}
        {ends ? <Tile label={phase === 'open' ? w.endsCap : w.endedCap} value={ends} /> : null}
      </div>
      {pool ? (
        <dl className={v.facts}>
          <div>
            <dt>{w.feeTo}</dt>
            <dd>{w.feeToValue}</dd>
          </div>
          <div>
            <dt>{w.resultBy}</dt>
            <dd>{pool.ryntra ? w.resultRyntra : w.resultCreator}</dd>
          </div>
        </dl>
      ) : null}
      <div className={v.rules}>
        <Quiet size="s" aria-expanded={rules} onClick={() => setRules((was) => !was)}>
          {w.rules}
        </Quiet>
        {rules ? (
          <p className={v.rulesText}>
            {[current?.rules.primary ?? w.noRules, current?.rules.primary ? current.rules.secondary : null, pool ? w.creatorIs(shortAddress(pool.creator)) : null].filter(Boolean).join('\n')}
          </p>
        ) : null}
      </div>
    </>
  );
}

/** Beside a market past its end, where its ticket stood: how it ended, and the way to what the wallet holds of it. */
function Ended({ current, fold, w }: { current: PredictionMarket | null; fold: ReactNode; w: W }) {
  const won = current?.outcomes.find((o) => o.winner === true)?.label ?? null;
  return (
    <Panel gap={14} label={w.result}>
      <div className={deskStyles.paneHeadInline}>
        <Title as="h2">{won === 'Yes' ? w.resolvedYes : won === 'No' ? w.resolvedNo : w.sClosed}</Title>
        {fold}
      </div>
      <p className={v.endedLine}>{won ? w.resolvedLine : w.awaitingLine}</p>
      <QuietLink href={MINE_PATH}>{w.tabMine}</QuietLink>
    </Panel>
  );
}

/**
 * A prediction market's page — a configurable desk (`ryntra.desk.predict-market.v1`): on the left the question with
 * its chance and both sides at their price, the agent's explanation, and the collapsible/resizable pool facts panel;
 * on the right, sticky and resizable/collapsible, the «Yes / No» ticket (and liquidity tab). On mobile and portrait
 * tablet panels stack vertically and stay collapsible without drag handles.
 */
export function MarketScreen({ provider, event }: { provider: string; event: string }) {
  const w = useWords(PREDICT);
  const read = usePage(provider, event);
  const page = read.value;
  // A card's pick arrives in the address: `?market=…&side=no`.
  const asked = useSearchParams();
  const [market, setMarket] = useState<string | null>(() => asked.get('market'));
  const [side, setSide] = useState<ShelfSide>(() => (asked.get('side') === 'no' ? 'no' : 'yes'));
  const current = page ? (page.event.markets.find((m) => m.id === market) ?? page.event.markets.find((m) => m.status === 'open') ?? page.event.markets[0] ?? null) : null;
  // Another market, another ticket: what was built for the last one is not this one's.
  useEffect(() => () => useBuyTicket.getState().again(), [provider, event]);
  // The wallet's own liquidity here and what it can do — read only for a connected wallet.
  const owner = useWallet((st) => st.connection?.address ?? null);
  const pool = usePool(current?.id ?? null, owner);
  const [panel, setPanel] = useState<'predict' | 'liquidity'>(() => (asked.get('panel') === 'liquidity' ? 'liquidity' : 'predict'));
  const sidePanel = useRef<HTMLDivElement>(null);
  const openLiquidity = () => {
    setPanel('liquidity');
    setDeskFolded(MARKET_DESK_SCREEN, 'ticket', false);
    if (window.matchMedia('(max-width: 1023px)').matches) {
      requestAnimationFrame(() => sidePanel.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    }
  };
  const refresh = () => {
    pool.again();
    read.again();
  };

  const back = (
    <QuietLink href={PREDICT_PATH} size="s">
      {w.back}
    </QuietLink>
  );
  const open = page ? phaseOf(page.event) === 'open' : false;
  const view: PoolView | null = pool.value && pool.value.market === current?.id ? pool.value : null;
  const tabs = (
    <Tabs
      fill
      label={w.sideTabs}
      value={panel}
      onChange={setPanel}
      items={[
        { id: 'predict', label: w.tabPredict },
        { id: 'liquidity', label: w.liquidity },
      ]}
    />
  );
  // Past the end one panel acts, by what the wallet can do first: name the result, collect, or take its liquidity out.
  const after =
    !page || !current || !owner || !view ? null : view.can.resolve ? (
      <NameResult key={current.id} market={current.id} owner={owner} onDone={refresh} />
    ) : view.can.collect && (view.position !== null || view.creator === owner) ? (
      <Collect key={current.id} market={current.id} owner={owner} onDone={refresh} />
    ) : view.can.withdraw || view.can.redeem || (view.can.residuals && view.position !== null) ? (
      <Panel tone="hi" gap={14} label={w.liquidity}>
        <Liquidity key={current.id} market={current.id} pay={page.pay} pool={view} canAdd={false} head={<Title as="h2">{w.liquidity}</Title>} onDone={refresh} />
      </Panel>
    ) : null;
  const ticket: TicketSlot | undefined =
    page && current
      ? ({ fold }) =>
          open ? (
            <div ref={sidePanel} className={v.sidePanel} data-predict-panel={panel}>
              <Panel tone="hi" gap={14} label={panel === 'predict' ? w.ticket : w.liquidity}>
                {panel === 'predict' ? (
                  <BuyTicket
                    key={current.id}
                    page={page}
                    market={current.id}
                    side={side}
                    onSide={setSide}
                    head={
                      <div className={deskStyles.paneHeadInline}>
                        {tabs}
                        {fold}
                      </div>
                    }
                  />
                ) : (
                  <Liquidity
                    key={current.id}
                    market={current.id}
                    pay={page.pay}
                    pool={view}
                    canAdd
                    head={
                      <div className={deskStyles.paneHeadInline}>
                        {tabs}
                        {fold}
                      </div>
                    }
                    onDone={refresh}
                  />
                )}
              </Panel>
            </div>
          ) : (
            <>
              <Ended current={current} fold={fold} w={w} />
              {after}
            </>
          )
      : undefined;
  const poolTools = page ? (
    <>
      {open && current ? (
        <Quiet size="s" onClick={openLiquidity}>
          {w.addLiquidity}
        </Quiet>
      ) : null}
      <Info label={w.poolInfo}>
        <span className={v.infoLines}>
          <span>{w.poolText1}</span>
          <span>{w.poolText2}</span>
        </span>
      </Info>
    </>
  ) : undefined;
  const mark = asked.get('new') === '1' && owner !== null && page?.event.pool?.creator === owner ? 'created' : owner !== null && page?.event.pool?.creator === owner ? 'yours' : null;

  return (
    <Page kind="desk" zone data-predict-market="" data-state={page ? 'live' : read.status} data-stale={read.stale ? '' : undefined}>
      <PageHead
        title={w.title}
        tabs={
          <>
            {back}
            {/* A price market's line as the floor of the coin's perp: one quiet way to its ticket with the floor on. */}
            <FloorFromMarket provider={provider} ours={page?.event.pool?.ryntra === true} market={current?.id ?? null} question={current?.question ?? null} title={page?.event.title ?? null} open={open} />
          </>
        }
        mark={<DeskReset screen={MARKET_DESK_SCREEN} />}
      />
      <SplitDesk
        screen={MARKET_DESK_SCREEN}
        ticket={ticket}
        ticketLabel={w.ticket}
        bottom={page ? <PoolFactsBody page={page} current={current} w={w} /> : undefined}
        bottomLabel={page ? w.pool : undefined}
        bottomTools={poolTools}
      >
        {page ? (
          <>
            <Question
              page={page}
              current={current}
              side={side}
              stale={read.stale}
              mark={mark}
              w={w}
              onPick={(id, s) => {
                setMarket(id);
                setSide(s);
                setDeskFolded(MARKET_DESK_SCREEN, 'ticket', false);
              }}
            />
            <MarketExplain page={page} market={current?.id ?? null} side={side} />
          </>
        ) : (
          <Panel pad="none" edge>
            {read.status === 'failed' ? (
              <Nothing down line={w.pageFailed}>
                <Quiet size="s" onClick={read.again}>
                  {w.again}
                </Quiet>
              </Nothing>
            ) : (
              <Bones n={6} label={w.reading} />
            )}
          </Panel>
        )}
      </SplitDesk>
    </Page>
  );
}
