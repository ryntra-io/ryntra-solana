'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useExchange } from '@/city/lib/exchange/store';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { whyFor, type Reading } from '@/lib/futures-brief/reading';
import type { MarketContext } from '@/lib/futures-brief/context';
import type { Candidate, Figure, MarketMetrics } from '@/lib/futures-brief/types';
import { TodayMarkets } from '@/terminal/predict/explain/TodayMarkets';
import { botDoors, botOpen } from '@/terminal/bots/kinds';
import { shelfOn } from '@/terminal/shell/shelves';
import { useAskHere } from '@/terminal/shell/useAskHere';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { Action, AmountField, Chip, CoinLogo, Icon, Info, Kick, Page, PageHead, Panel, Quiet, QuietLink, SourceCredit, Tabs, Tile, Title, changeText, changeTone, cx, usdText } from '@/terminal/ui';
import { readBrief, useBrief } from '../brief/useBrief';
import { FuturesViews } from '../FuturesViews';
import { futuresHref, marketLogo } from '../market';
import { fillOf, leaveFill, planAgeMinutes, planFresh } from '../prefill';
import { dollars, leverageText, percentText } from '../figures';
import { TODAY_PATH } from '../views';
import { FUT } from '../words';
import { useWallet } from '@/city/lib/trade/wallet';
import { currentDaySymbols, useDayList } from './day-list';
import { DayStrip } from './DayStrip';
import { PlanChart } from './PlanChart';
import { WatchBar } from './WatchBar';
import { useDayWatch } from './watch-sync';
import { entryLine, methodLine, planLines, planPlaces, priceAt, reasonLine, riskLine, sizeText, sourceLine, sourcesOf, stopLine, targetLine, whyLine, zoneText, type TodayWords } from './sentences';
import { AGAIN_PARAM, RISK_KEY, RISK_START, riskKept, riskOf, secondsLeft, viewOfRead, type TodayView } from './state';
import { useReading } from './useReading';
import { useMarketContext } from './useMarketContext';
import { contextReadAt, fundingElsewhere } from './market-context';
import { contextShown } from '@/lib/futures-brief/context';
import { TODAY } from './words';
import t from './today.module.css';

/** The clock a screen counts by, stepped every `everyMs` while it is given; `tick` reads it now. */
function useNow(everyMs: number | null): readonly [number, () => void] {
  const [now, setNow] = useState(() => Date.now());
  const tick = useCallback(() => setNow(Date.now()), []);
  useEffect(() => {
    if (everyMs === null) return;
    tick();
    const timer = window.setInterval(tick, everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs, tick]);
  return [now, tick];
}

/**
 * «Today» on the Futures shelf: one press reads every Phoenix market, and the day's analysis comes back — up to five
 * markets worth a look, each with one line of why, its plan on its price, and the plan in three parts: why I enter,
 * where I am wrong, what I risk. «To the ticket» opens that market's ticket filled from the plan; the person checks
 * it and signs with their own wallet. Nothing qualifies — the screen says, as a full answer, that today it is better
 * not to trade. It teaches, it does not command: no buy or sell, no promise, no chance of success.
 *
 * A plan is for the market it was read from: past `PLAN_FRESH_MS` the screen says how old the reading is, and a plan
 * goes to the ticket only from a new one. The screen has one action at a time: «To the ticket» of a fresh plan, else
 * «Analyse» — waiting out the rest when Phoenix gave too little.
 *
 * The risk the person names is kept on this device and sizes every plan; the analysis itself needs no wallet.
 */
export function TodayScreen() {
  const w = useWords(TODAY);
  const fw = useWords(FUT);
  const lang = useLang();
  const locale = lang === 'uk' ? 'uk' : 'en';
  const narrow = useNarrow();
  const router = useRouter();
  const read = useBrief();
  const view = useMemo(() => viewOfRead(read), [read]);
  const busy = read.busy;
  const reading = useReading(view.kind === 'candidates' ? view.brief.computedAt : null, locale);
  const run = (riskUsd: number) => void readBrief(riskUsd);
  const [riskText, setRiskText] = useState(RISK_START);
  const risk = riskOf(riskText, locale);
  const riskNow = useRef(risk);
  riskNow.current = risk;

  // The risk named before, on this device.
  useEffect(() => {
    const kept = keptRisk();
    if (kept !== null) setRiskText(kept);
  }, []);
  const name = (text: string) => {
    setRiskText(text);
    const value = riskOf(text, locale);
    try {
      if (value !== null) window.localStorage.setItem(RISK_KEY, riskKept(value));
    } catch {
      /* Kept for this visit only. */
    }
  };
  const analyse = () => {
    const amount = riskNow.current ?? riskOf(RISK_START);
    if (amount !== null) run(amount);
  };
  const again = () => {
    const kept = keptRisk();
    const amount = (kept !== null ? riskOf(kept) : null) ?? riskNow.current ?? riskOf(RISK_START);
    if (amount !== null) run(amount);
  };
  // «Analyse the market» said to the agent's line opens here, running — with the risk named before on this device.
  useAskHere(again);
  // The desk's «Analyse again», pressed beside a plan that did not reach its ticket, opens here reading.
  const asked = useRef(false);
  const againNow = useRef(again);
  againNow.current = again;
  useEffect(() => {
    if (asked.current || !new URLSearchParams(window.location.search).has(AGAIN_PARAM)) return;
    asked.current = true;
    router.replace(TODAY_PATH, { scroll: false });
    againNow.current();
  }, [router]);

  const resting = view.kind === 'short' && view.retryAt !== null;
  const [now, tick] = useNow(resting ? 1_000 : view.kind === 'candidates' ? 15_000 : null);
  const left = view.kind === 'short' ? secondsLeft(view.retryAt, now) : 0;
  const fresh = view.kind === 'candidates' && planFresh(view.readAt, now);

  const candidates = useMemo(() => (view.kind === 'candidates' ? view.brief.candidates : []), [view]);
  const symbols = useMemo(() => candidates.map((candidate) => candidate.symbol), [candidates]);
  // The market around the plans, by CoinGecko: read after the brief and apart from it — a plan never waits for it.
  const around = useMarketContext(view.kind === 'candidates' ? view.brief.computedAt : null, symbols);
  const fundingSuggested = useMemo(() => shelfOn('agents') && botOpen('funding', botDoors()), []);
  const [chosen, setChosen] = useState<string | null>(null);
  const picked = candidates.find((candidate) => candidate.symbol === chosen) ?? candidates[0] ?? null;
  const acting = view.kind === 'candidates' && fresh && picked !== null && fillOf(picked.symbol, picked.plan, view.readAt) !== null;
  const whyOf = (candidate: Candidate): string => (view.kind === 'candidates' ? whyFor(reading, view.brief.computedAt, locale, candidate.symbol) : null) ?? whyLine(candidate, w, lang);

  return (
    <Page kind="desk" grid data-futures-today="" data-today-view={busy ? 'reading' : view.kind} data-today-fresh={view.kind === 'candidates' ? String(fresh) : undefined}>
      <PageHead title={fw.title} tabs={<FuturesViews bare />} mark={<DayStrip />} />
      <div className={t.body}>
        {narrow ? <DayStrip /> : null}
        <RunPanel view={view} busy={busy} risk={riskText} onRisk={name} canRun={risk !== null} onRun={analyse} amber={!acting} reading={reading} now={now} left={left} w={w} lang={lang} />
        <WatchBar />
        {busy && view.kind !== 'candidates' ? (
          <Bones />
        ) : view.kind === 'candidates' && picked ? (
          <div className={t.split} aria-busy={busy || undefined}>
            <Panel pad="none" className={t.list} label={w.candidates}>
              {candidates.map((candidate) => (
                <div key={candidate.symbol}>
                  <Row candidate={candidate} chosen={candidate.symbol === picked.symbol} onChoose={() => setChosen(candidate.symbol)} why={narrow ? whyOf(candidate) : null} w={w} lang={lang} />
                  {narrow && candidate.symbol === picked.symbol ? (
                    <Detail candidate={candidate} brief={view.brief} readAt={view.readAt} fresh={fresh} why={null} context={around.of(candidate.symbol)} onAgain={analyse} onStale={tick} busy={busy} w={w} lang={lang} inline />
                  ) : null}
                </div>
              ))}
            </Panel>
            {narrow ? null : <Detail candidate={picked} brief={view.brief} readAt={view.readAt} fresh={fresh} why={whyOf(picked)} context={around.of(picked.symbol)} onAgain={analyse} onStale={tick} busy={busy} w={w} lang={lang} />}
          </div>
        ) : view.kind === 'stand' ? (
          <Answer
            mark="stand"
            title={w.standTitle}
            lines={[w.standLine(digits(String(view.checked), lang)), ...(view.moved > 0 ? [w.standMoved(digits(String(view.moved), lang))] : [])]}
            action={
              fundingSuggested ? (
                <div className={t.standNext}>
                  <p className={t.standNextLine}>{w.standFundingLine}</p>
                  <QuietLink href="/bots/funding">{w.standFundingLink}</QuietLink>
                </div>
              ) : undefined
            }
          />
        ) : view.kind === 'short' ? (
          <Answer mark="short" title={w.shortTitle} lines={[w.shortLine]} />
        ) : view.kind === 'failed' ? (
          <Panel className={t.answer} label={w.failed}>
            <p className={t.failed} role="status">
              {w.failed}
            </p>
          </Panel>
        ) : null}
        <TodayMarkets />
      </div>
    </Page>
  );
}

/** The risk this device keeps; null without one. */
function keptRisk(): string | null {
  try {
    const kept = window.localStorage.getItem(RISK_KEY);
    return kept && riskOf(kept) !== null ? kept : null;
  } catch {
    return null;
  }
}

/**
 * The run: the risk per trade and the one press; once read — when, and the day in a line. Its button is the screen's
 * one action until a fresh plan can go to the ticket: «Analyse the market», «Analyse again», and after too little was
 * read the same button counts the rest down, disabled, and frees itself.
 */
function RunPanel({
  view,
  busy,
  risk,
  onRisk,
  canRun,
  onRun,
  amber,
  reading,
  now,
  left,
  w,
  lang,
}: {
  view: TodayView;
  busy: boolean;
  risk: string;
  onRisk: (text: string) => void;
  canRun: boolean;
  onRun: () => void;
  amber: boolean;
  reading: Reading | null;
  now: number;
  left: number;
  w: TodayWords;
  lang: 'en' | 'uk';
}) {
  const ran = view.kind !== 'before' && view.kind !== 'failed';
  const brief = view.kind === 'candidates' || view.kind === 'stand' || view.kind === 'short' ? view.brief : null;
  const day =
    view.kind === 'candidates'
      ? ((reading && reading.computedAt === view.brief.computedAt ? reading.day : null) ??
        w.dayLine(digits(String(view.brief.candidates.length), lang), digits(String(view.brief.markets.length), lang)))
      : null;
  const old = view.kind === 'candidates' && !planFresh(view.readAt, now);
  const clock = (at: number) => dateText(at, { hour: '2-digit', minute: '2-digit' }, lang);
  const label = busy ? w.reading : left > 0 ? w.againIn(digits(String(left), lang)) : ran ? w.again : w.analyse;
  const off = busy || !canRun || left > 0;
  return (
    <Panel tone={amber ? 'hi' : 'base'} className={t.run}>
      <div className={t.runHead}>
        <Title as="h1">{w.title}</Title>
        <p className={t.day} aria-live="polite">
          {day ?? (view.kind === 'short' ? w.readOf(digits(String(view.brief.markets.length), lang)) : view.kind === 'before' ? w.before : '')}
        </p>
        {brief ? (
          <span className={t.readAt} data-today-read={old ? 'old' : 'fresh'}>
            {view.kind === 'candidates' ? (
              old ? (
                <Chip tone="warn" dot>
                  {w.readAgo(digits(String(planAgeMinutes(view.readAt, now)), lang))}
                </Chip>
              ) : (
                <Chip dot>{w.readAt(clock(view.readAt))}</Chip>
              )
            ) : (
              <Chip dot>{w.readAt(clock(brief.computedAt))}</Chip>
            )}
          </span>
        ) : null}
      </div>
      <div className={t.runAct}>
        <div className={t.risk}>
          <AmountField label={w.riskLabel} value={risk} onChange={onRisk} unit="USD" size="s" readOnly={busy} />
          <span className={t.riskInfo}>
            <Info label={w.riskAbout}>{w.riskInfo}</Info>
          </span>
        </div>
        {amber ? (
          <Action size="m" full={false} className={t.go} busy={busy} disabled={off} onClick={onRun} data-today-run="">
            {label}
          </Action>
        ) : (
          <Quiet className={t.go} disabled={off} onClick={onRun} data-today-run="">
            {label}
          </Quiet>
        )}
      </div>
    </Panel>
  );
}

/** The shape of the answer while the market is read: the list and the plan's place, as tall as they will be. */
function Bones() {
  const w = useWords(TODAY);
  return (
    <div className={t.split} aria-busy="true" aria-label={w.reading}>
      <div className={cx(t.list, t.bones)}>
        {[0, 1, 2, 3].map((i) => (
          <span key={i} />
        ))}
      </div>
      <div className={cx(t.detailBones, t.bones)}>
        <span />
        <span />
      </div>
    </div>
  );
}

/**
 * A candidate in the list: the market, the idea's side and its price. On a phone the row also says why — in full once
 * chosen, since the plan opens right under it and says none of this again.
 */
function Row({ candidate, chosen, onChoose, why, w, lang }: { candidate: Candidate; chosen: boolean; onChoose: () => void; why: string | null; w: TodayWords; lang: 'en' | 'uk' }) {
  const places = planPlaces(candidate.plan);
  return (
    <button type="button" className={t.row} aria-pressed={chosen} onClick={onChoose} data-today-row={candidate.symbol}>
      <CoinLogo src={marketLogo(candidate.symbol)} symbol={candidate.symbol} size="m" />
      <span className={t.rowMain}>
        <span className={t.rowTop}>
          <b className={t.rowSym}>{candidate.symbol}</b>
          <span className={t.side} data-side={candidate.plan.side}>
            {candidate.plan.side === 'long' ? w.longIdea : w.shortIdea}
          </span>
          <span className={t.rowPrice}>{priceAt(candidate.plan.priceVsZone.price.value, places, lang)}</span>
        </span>
        {why ? (
          <span className={t.rowWhy} data-open={chosen ? '' : undefined}>
            {why}
          </span>
        ) : null}
      </span>
      <Icon name="chevron" size="s" />
    </button>
  );
}

type Tab = 'now' | 'strength' | 'idea' | 'risks';

/**
 * One candidate in full. On a desk: its name, its price and the card's actions in one row at the top — always in
 * sight — then why, its plan on its price, and the plan in three short parts. On a phone it opens under its row and
 * starts at the picture: the row above already names the market, its side, its price and why. Everything else stands
 * behind the card's one disclosure.
 */
function Detail({
  candidate,
  brief,
  readAt,
  fresh,
  why,
  context,
  onAgain,
  onStale,
  busy,
  w,
  lang,
  inline = false,
}: {
  candidate: Candidate;
  brief: Extract<TodayView, { kind: 'candidates' }>['brief'];
  readAt: number;
  fresh: boolean;
  /** The line of why; null where the row above already says it. */
  why: string | null;
  /** The market around the plan, by CoinGecko; null while it is read or when it did not come — the plan stands alone. */
  context: MarketContext | null;
  onAgain: () => void;
  onStale: () => void;
  busy: boolean;
  w: TodayWords;
  lang: 'en' | 'uk';
  inline?: boolean;
}) {
  const router = useRouter();
  const connected = useExchange((st) => Boolean(st.owner));
  const day = useDayList();
  const [full, setFull] = useState(false);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('now');
  const plan = candidate.plan;
  const places = planPlaces(plan);
  const lines = planLines(candidate, w, lang);
  const fill = fillOf(candidate.symbol, plan, readAt);
  const pinned = day.has(candidate.symbol);
  const metrics = brief.markets.find((market) => market.symbol === candidate.symbol) ?? null;
  const toTicket = () => {
    if (!fill) return;
    // The clock is read at the press: a plan that grew old since the screen last counted is not sent.
    if (!planFresh(readAt, Date.now())) {
      onStale();
      return;
    }
    leaveFill(fill);
    router.push(futuresHref(candidate.symbol));
  };
  const pin = () => {
    const res = day.toggle(candidate.symbol);
    setFull(res.full);
    if (!res.full) {
      const owner = useWallet.getState().connection?.address;
      if (owner) void useDayWatch.getState().syncAfterToggle(owner, lang, currentDaySymbols);
    }
  };
  const acts = (
    <div className={t.acts}>
      {!fill ? null : fresh ? (
        <Action size="m" full={inline} onClick={toTicket} data-today-ticket="">
          {w.toTicket}
        </Action>
      ) : (
        <Quiet full={inline} onClick={onAgain} disabled={busy} data-today-again="">
          {w.again}
        </Quiet>
      )}
      <Quiet aria-pressed={pinned} onClick={pin} data-today-pin="">
        <Icon name={pinned ? 'check' : 'star'} size="s" />
        {pinned ? w.onToday : w.forToday}
      </Quiet>
    </div>
  );
  const sign = (
    <p className={t.sign} role="status">
      {full ? w.dayFull : !fill ? '' : !fresh ? w.planOld : connected ? w.signHere : w.signConnect}
    </p>
  );
  return (
    <div className={t.detailWrap} data-today-detail={candidate.symbol}>
      <Panel tone={fill && fresh && !inline ? 'hi' : 'base'} pad={inline ? 'm' : 'l'} className={cx(t.detail, inline && t.inline)}>
        {inline ? null : (
          <div className={t.top}>
            <div className={t.detailHead}>
              <CoinLogo src={marketLogo(candidate.symbol)} symbol={candidate.symbol} size="l" />
              <span className={t.detailName}>
                <Title as="h2">{candidate.symbol}</Title>
                <span className={t.side} data-side={plan.side}>
                  {plan.side === 'long' ? w.longIdea : w.shortIdea}
                </span>
              </span>
              <span className={t.detailPrice}>{priceAt(plan.priceVsZone.price.value, places, lang)}</span>
            </div>
            {acts}
            <p className={t.why}>{why}</p>
            {sign}
            <Around context={context} w={w} lang={lang} />
          </div>
        )}
        <PlanChart candidate={candidate} />
        <div className={t.plan}>
          <Part title={w.planWhy} lines={lines.why} />
          <Part title={w.planWrong} lines={lines.wrong} />
          <Part title={w.planRisk} lines={lines.risk} />
        </div>
        {inline ? (
          <>
            <Around context={context} w={w} lang={lang} />
            {acts}
            {sign}
          </>
        ) : null}
        <button type="button" className={t.more} aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          <span>{w.more}</span>
          <Icon name="chevron" size="s" />
        </button>
        {open ? (
          <div className={t.moreBody}>
            <Tabs
              bare
              label={w.more}
              value={tab}
              onChange={setTab}
              items={[
                { id: 'now', label: w.tabNow },
                {
                  id: 'strength',
                  label: w.tabStrength,
                  count: digits(String(candidate.reasons.length), lang),
                },
                { id: 'idea', label: w.tabIdea },
                {
                  id: 'risks',
                  label: w.tabRisks,
                  count: digits(String(candidate.risks.length), lang),
                },
              ]}
            />
            {tab === 'now' ? <Now metrics={metrics} context={context} places={places} w={w} lang={lang} /> : null}
            {tab === 'strength' ? (
              <Lines lines={candidate.reasons.map((reason) => reasonLine(reason, places, w, lang))} figures={candidate.reasons.flatMap((reason) => Object.values(reason.figures))} w={w} lang={lang} terms={['level']} />
            ) : null}
            {tab === 'idea' ? <Idea candidate={candidate} w={w} lang={lang} /> : null}
            {tab === 'risks' ? (
              candidate.risks.length ? (
                <Lines
                  lines={candidate.risks.map((risk) => riskLine(risk, places, brief.computedAt, w, lang))}
                  figures={candidate.risks.flatMap((risk) => Object.values(risk.figures))}
                  w={w}
                  lang={lang}
                  terms={['liquidation', 'funding']}
                />
              ) : (
                <p className={t.quietLine}>{w.noRisks}</p>
              )
            ) : null}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}

type TermId = 'funding' | 'level' | 'stop' | 'leverage' | 'liquidation' | 'zone';

/** Whose a number is and when it was read. */
type Source = Pick<Figure, 'source' | 'at'>;

/** A term the person may not know: its word opens one sentence about it. */
function Term({ id, w }: { id: TermId; w: TodayWords }) {
  const word = {
    funding: w.termFunding,
    level: w.termLevel,
    stop: w.termStop,
    leverage: w.termLeverage,
    liquidation: w.termLiquidation,
    zone: w.termZone,
  }[id];
  const said = {
    funding: w.explainFunding,
    level: w.explainLevel,
    stop: w.explainStop,
    leverage: w.explainLeverage,
    liquidation: w.explainLiquidation,
    zone: w.explainZone,
  }[id];
  return (
    <Info label={w.termAbout(word)} word={word}>
      {said}
    </Info>
  );
}

/** One part of the plan: its question, its figure, and one line under it. */
function Part({ title, lines }: { title: string; lines: readonly [string, string] }) {
  return (
    <section className={t.part}>
      <span className={t.partHead}>
        <Kick>{title}</Kick>
      </span>
      <p className={t.partFigure}>{lines[0]}</p>
      <p className={t.partNote}>{lines[1]}</p>
    </section>
  );
}

/** Sentences with their sources behind one «i». */
function Lines({ lines, figures, w, lang, terms = [] }: { lines: readonly (string | null)[]; figures: readonly Source[]; w: TodayWords; lang: 'en' | 'uk'; terms?: readonly TermId[] }) {
  return (
    <div className={t.lines}>
      {lines
        .filter((line): line is string => Boolean(line))
        .map((line) => (
          <p key={line} className={t.partLine}>
            {line}
          </p>
        ))}
      <Sources figures={figures} w={w} lang={lang}>
        {terms.map((term) => (
          <Term key={term} id={term} w={w} />
        ))}
      </Sources>
    </div>
  );
}

/** Where a block's numbers come from and when they were read, behind one «i». */
function Sources({ figures, w, lang, children }: { figures: readonly Source[]; w: TodayWords; lang: 'en' | 'uk'; children?: ReactNode }) {
  const sources = sourcesOf(figures);
  return (
    <div className={t.sources}>
      {children}
      {sources.length ? (
        <Info label={w.sourcesAbout}>
          <span className={t.sourceRows}>
            {sources.map((source) => (
              <span key={source.source}>{sourceLine(source, w, lang)}</span>
            ))}
          </span>
        </Info>
      ) : null}
    </div>
  );
}

/** The market now: its price, its moves, its hour's volume, its funding and its open interest — the brief's own. */
function Now({ metrics, context, places, w, lang }: { metrics: MarketMetrics | null; context: MarketContext | null; places: number; w: TodayWords; lang: 'en' | 'uk' }) {
  if (!metrics) return <p className={t.quietLine}>—</p>;
  const move = (figure: Figure | null) => (figure ? changeText(figure.value * 100, lang) : '—');
  const tone = (figure: Figure | null) => (figure ? (changeTone(figure.value * 100) === 'up' ? 'up' : changeTone(figure.value * 100) === 'down' ? 'down' : undefined) : undefined);
  const figures = [metrics.price, metrics.move1h, metrics.move24h, metrics.volume1hUsd, metrics.fundingNowAnnualPercent ?? metrics.fundingAnnualPercent, metrics.openInterestUsd].filter(
    (one): one is Figure => one !== null,
  );
  const funding = metrics.fundingNowAnnualPercent ?? metrics.fundingAnnualPercent;
  return (
    <div className={t.lines}>
      <div className={t.tiles}>
        <Tile label={w.nowPrice} value={priceAt(metrics.price?.value, places, lang)} />
        <Tile label={w.nowHour} value={move(metrics.move1h)} tone={tone(metrics.move1h)} />
        <Tile label={w.nowDay} value={move(metrics.move24h)} tone={tone(metrics.move24h)} />
        <Tile label={w.nowVolume} value={metrics.volume1hUsd ? usdText(metrics.volume1hUsd.value, lang) : '—'} />
        <Tile label={w.nowFunding} value={funding ? percentText(funding.value, lang, 1, true) : '—'} />
        <Tile label={w.nowOpen} value={metrics.openInterestUsd ? usdText(metrics.openInterestUsd.value, lang) : '—'} />
      </div>
      <Sources figures={figures} w={w} lang={lang}>
        <Term id="funding" w={w} />
      </Sources>
      <Elsewhere context={context} w={w} lang={lang} />
    </div>
  );
}

/**
 * The card's line of the market around the plan, by CoinGecko: the coin among the day's biggest movers, the other
 * exchanges' funding, the day's news — each as CoinGecko gave it, and the credit beside them. Its height is kept from
 * the first paint, so nothing moves when it comes; when CoinGecko gave nothing, it stays empty and the plan stands alone.
 */
function Around({ context, w, lang }: { context: MarketContext | null; w: TodayWords; lang: 'en' | 'uk' }) {
  const shown = contextShown(context);
  const items: string[] = [];
  if (context && shown) {
    if (context.move) items.push((context.move.side === 'gainer' ? w.ctxGainer : w.ctxLoser)(digits(String(context.move.rank), lang), changeText(context.move.changePercent, lang)));
    const funding = fundingElsewhere(context);
    if (funding) items.push(w.ctxFunding(`${funding.approximate ? '≈ ' : ''}${percentText(funding.median, lang, 1, true)}`, digits(String(funding.venues), lang)));
    if (context.news && context.news.count > 0) items.push(w.ctxNews(digits(String(context.news.count), lang)));
  }
  return (
    <div className={t.around} data-today-around={shown ? 'shown' : 'none'}>
      {items.map((item) => (
        <span key={item} className={t.aroundItem}>
          {item}
        </span>
      ))}
      {shown ? <SourceCredit /> : null}
    </div>
  );
}

/**
 * Under the market now, the same asset elsewhere, by CoinGecko: each other exchange's funding a year and open interest,
 * the day's newest headlines and CoinGecko's insight on why it moves — with when each was read behind the «i», and the
 * credit. Nothing of it when CoinGecko gave nothing.
 */
function Elsewhere({ context, w, lang }: { context: MarketContext | null; w: TodayWords; lang: 'en' | 'uk' }) {
  if (!context || !contextShown(context)) return null;
  const at = contextReadAt(context);
  const figures: Source[] = at === null ? [] : [{ source: 'cross.coingecko', at }];
  const news = context.news;
  /* Who said it and when: the outlet and the clock, with the day when it was not today. */
  const byline = (source: string | null, at: number | null) => {
    const today = at !== null && new Date(at).toDateString() === new Date().toDateString();
    const when = at === null ? null : dateText(at, today ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, lang);
    return [source, when].filter(Boolean).join(' · ');
  };
  return (
    <div className={t.lines} data-today-elsewhere="">
      {context.venues.length ? (
        <>
          <Kick>{w.ctxElsewhere}</Kick>
          <p className={t.partLine}>{`${w.ctxFundingYear} · ${w.ctxOpen}`}</p>
          <div className={t.tiles}>
            {context.venues.map((row) => (
              <Tile
                key={row.venue}
                label={row.venue}
                value={`${row.fundingAnnualPercent === null ? '—' : `${row.approximate ? '≈ ' : ''}${percentText(row.fundingAnnualPercent, lang, 1, true)}`} · ${row.openInterestUsd === null ? '—' : usdText(row.openInterestUsd, lang)}`}
              />
            ))}
          </div>
        </>
      ) : null}
      {context.insight ? (
        <>
          <Kick>{w.ctxWhy}</Kick>
          <div className={t.story} data-today-insight="">
            <p className={t.partLine}>{context.insight.text}</p>
            {context.insight.detail ? <p className={t.byline}>{context.insight.detail}</p> : null}
            <p className={t.byline}>{byline('CoinGecko', context.insight.at)}</p>
          </div>
        </>
      ) : null}
      {news ? (
        <>
          <Kick>{w.ctxNewsHead}</Kick>
          {news.latest.length ? (
            news.latest.map((item) => (
              <div key={item.url} className={t.story} data-today-headline="">
                <a className={t.headline} href={item.url} target="_blank" rel="noopener noreferrer">
                  {item.title}
                </a>
                {item.source || item.at !== null ? <p className={t.byline}>{byline(item.source, item.at)}</p> : null}
              </div>
            ))
          ) : (
            <p className={t.partLine}>{w.ctxNoNews}</p>
          )}
        </>
      ) : null}
      <Sources figures={figures} w={w} lang={lang} />
      <SourceCredit row />
    </div>
  );
}

/**
 * The plan in full: the idea and how it enters, where it is wrong and where it takes its result, and every figure it is
 * counted with — the loss at the stop and the fees each a figure of its own; funding signed, a minus for what this side
 * pays.
 */
function Idea({ candidate, w, lang }: { candidate: Candidate; w: TodayWords; lang: 'en' | 'uk' }) {
  const plan = candidate.plan;
  const places = planPlaces(plan);
  const money = (value: number | null, sign = false) => (value === null ? '—' : dollars(value, lang, sign));
  const figures: Source[] = [
    plan.basis.price,
    plan.basis.atr1h,
    ...(plan.basis.funding ? [plan.basis.funding] : []),
    ...(plan.basis.maintenanceRatio ? [plan.basis.maintenanceRatio] : []),
    ...(plan.basis.builderBps ? [plan.basis.builderBps] : []),
    ...(candidate.bars ? [candidate.bars] : []),
  ];
  return (
    <div className={t.lines}>
      <p className={t.partLine}>{methodLine(plan, w)}</p>
      <p className={t.partLine}>{entryLine(plan, places, w, lang)}</p>
      <p className={t.partLine}>{stopLine(plan, places, w, lang)}</p>
      <p className={t.partLine}>{targetLine(plan, places, w, lang)}</p>
      <div className={t.tiles}>
        <Tile label={w.ideaZone} value={zoneText(plan, places, lang)} />
        <Tile label={w.ideaStop} value={priceAt(plan.stop, places, lang)} />
        <Tile label={w.ideaTarget} value={priceAt(plan.target, places, lang)} />
        <Tile label={w.ideaReward} value={digits(plan.rewardRisk.toFixed(1), lang)} />
        <Tile label={w.ideaRisk} value={`≈ ${money(plan.riskUsd)}`} />
        <Tile label={w.ideaFees} value={plan.feesUsd === null ? '—' : `≈ ${money(plan.feesUsd)}`} />
        <Tile label={w.ideaSize} value={sizeText(plan.sizeUnits, candidate.symbol, lang)} />
        <Tile label={w.ideaPosition} value={money(plan.notionalUsd)} />
        <Tile label={w.ideaLeverage} value={leverageText(plan.suggestedLeverage, lang)} />
        <Tile label={w.ideaMargin} value={money(plan.marginAtSuggestedLeverageUsd)} />
        <Tile label={w.ideaLiquidation} value={priceAt(plan.liquidationAtSuggestedLeverage, places, lang)} />
        <Tile label={w.ideaFunding} value={plan.fundingPerDayUsd === null ? '—' : money(-plan.fundingPerDayUsd, true)} />
      </div>
      <Sources figures={figures} w={w} lang={lang}>
        {(['zone', 'stop', 'leverage', 'liquidation'] as const).map((term) => (
          <Term key={term} id={term} w={w} />
        ))}
      </Sources>
    </div>
  );
}

/** A whole answer in words: «better not to trade today», or that too little was read — said in full, not as an error. */
function Answer({ mark, title, lines, action }: { mark: 'stand' | 'short'; title: string; lines: readonly string[]; action?: ReactNode }) {
  return (
    <Panel pad="l" className={t.answer} data-today-answer={mark}>
      <Title as="h2">{title}</Title>
      {lines.map((line) => (
        <p key={line} className={t.lead} role={mark === 'short' ? 'status' : undefined}>
          {line}
        </p>
      ))}
      {action}
    </Panel>
  );
}
