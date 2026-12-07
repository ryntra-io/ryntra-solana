'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { NEW_PARI_PATH } from '@/terminal/predict/pari/model';
import { useJudge, useNow } from '@/terminal/predict/pari/usePari';
import { useAskHere } from '@/terminal/shell/useAskHere';
import {
  Action,
  DeskReset,
  Info,
  Kick,
  Page,
  PageHead,
  Panel,
  Quiet,
  QuietLink,
  SplitDesk,
  Tabs,
  Title,
  deskStyles,
  setDeskFolded,
  type TicketSlot,
} from '@/terminal/ui';
import { CALLS_PATH, callHref, lastDecided, nextLook, presetOf, sideOf, stageOf, todayOf, type CallDetail, type CallView, type Side, type Stance } from './model';
import { About, CallChart, ChanceScale, Clock, Nothing, PriceChart, Share, StateChip, Stakes, sideWord, useMoment, useQuestion } from './parts';
import { CallSide, type Fill } from './CallTicket';
import { perpOffered } from '@/terminal/futures/call-plan';
import { PerpPlan } from './PerpPlan';
import { readCallSay } from './say';
import { ScoreView, ScoreLine } from './Score';
import { useCall, useCallsList, usePariOf } from './useCalls';
import { CALLS } from './words';
import c from './calls.module.css';

type W = (typeof CALLS)['en'];
type Tab = 'call' | 'score';

const CALL_DESK_SCREEN = 'predict-call';

/** What the page was asked to fill — by its address or the agent's sentence: a side or a stance, and a stake. */
type Asked = Readonly<{ id: number; side: Side | null; stance: Stance | null; amount: string | null }>;

/**
 * A call's face: its number, where it stands and its clock; the question; the agent's one sentence why; the two-sided
 * scale with the agent's chance on it; the market's chart with the level; the people's stakes apart from the agent's
 * opening; and behind «i» the rule, the sources, the figures the chance was counted from and the records on chain.
 */
function Face({ call, now, w }: { call: CallDetail; now: number; w: W }) {
  const lang = useLang();
  const question = useQuestion();
  const q = question(call);
  const stage = stageOf(call);
  const why = (lang === 'uk' ? call.why.uk : call.why.en).trim();
  const decided = call.decided?.price ?? null;
  return (
    <Panel gap={20} label={q} edge>
      <div className={c.head}>
        <div className={c.headTop}>
          <span className={c.callNo}>{digits(w.callNo(String(call.n)), lang)}</span>
          <StateChip call={call} />
          <span className={c.grow} />
          <Clock call={call} now={now} />
        </div>
        <h2 className={c.question}>{q}</h2>
        {why ? (
          <p className={c.why}>
            <Kick>{w.why}</Kick>
            <span>{why}</span>
          </p>
        ) : null}
      </div>
      {stage === 'result' || stage === 'void' ? (
        <p className={c.resultLine} data-hit={call.hit === true ? '' : undefined}>
          {stage === 'void' ? w.voidLine : call.hit === true ? w.hitLine : call.hit === false ? w.missLine : w.result(sideWord(w, call.outcome === 'no' ? 'no' : 'yes'))}
          {decided ? <span className={c.dim}>{digits(w.closedAt(decided), lang)}</span> : null}
        </p>
      ) : null}
      <ChanceScale call={call} size="l" />
      <CallChart call={call} />
      <Stakes call={call} />
      {/* The call's second action, quiet: the same view as a perp with its plan, until the call's minute. */}
      {perpOffered(call, now) ? <PerpPlan call={call} /> : null}
      <div className={c.aboutRow}>
        <Share url={typeof window === 'undefined' ? '' : `${window.location.origin}${callHref(call.n)}`} text={w.shareText(q)} />
        <Info label={w.about} word={w.about}>
          <About call={call} />
        </Info>
      </div>
    </Panel>
  );
}

/**
 * The day without a call — the first thing people meet while the judge is not set up, so it is alive, not empty: the
 * agent's market as it moves now and when it looks again. The last decided call sits in the collapsible bottom panel.
 * With the calls' fund not set up — or not known yet, or its read failed — no call can be promised, so the face says
 * none of that: the agent's market alone, as the strip on the shelf does.
 */
function NoCallFace({ asset, now, w }: { asset: string; now: number; w: W }) {
  const lang = useLang();
  const moment = useMoment();
  const fund = useJudge();
  const look = nextLook(now);
  if (fund !== true) {
    return (
      <Panel gap={18} label={w.watching(asset)} edge>
        <span className={c.watching}>
          <Kick>{w.watching(asset)}</Kick>
        </span>
        <PriceChart asset={asset} level={null} />
      </Panel>
    );
  }
  return (
    <Panel gap={18} label={w.noCallTitle} edge>
      <div className={c.head}>
        <div className={c.headTop}>
          <Title as="h2">{w.noCallTitle}</Title>
          <span className={c.grow} />
          <span className={c.clock}>{digits(look.looking ? w.looking(moment(look.at)) : w.nextLook(moment(look.at)), lang)}</span>
        </div>
        <p className={c.lead}>{w.noCallLine}</p>
      </div>
      <span className={c.watching}>
        <Kick>{w.watching(asset)}</Kick>
      </span>
      <PriceChart asset={asset} level={null} />
    </Panel>
  );
}

/** Body of the collapsible «Last call» panel on a day without an active call. */
function LastCallBody({ last, w }: { last: CallView; w: W }) {
  const lang = useLang();
  const question = useQuestion();
  return (
    <>
      <Link className={c.lastLink} href={callHref(last.n)}>
        {question(last)}
      </Link>
      {last.decided?.price ? <span className={c.dim}>{digits(w.closedAt(last.decided.price), lang)}</span> : null}
    </>
  );
}

/** The one action of the day without a call: a person's own bet, on the same price and the same rule. */
function OwnBet({ fold, w }: { fold: ReactNode; w: W }) {
  const router = useRouter();
  return (
    <Panel tone="hi" gap={14} label={w.ownBet}>
      <div className={deskStyles.paneHeadInline}>
        <Title as="h2">{w.ownBet}</Title>
        {fold}
      </div>
      <p className={c.stakeLine}>{w.ownLine}</p>
      <Action onClick={() => router.push(NEW_PARI_PATH)}>{w.ownBet}</Action>
    </Panel>
  );
}

/**
 * «Calls» at `/predictions/calls` — today's call — and `/predictions/calls/<n>` — one call by its number: a configurable
 * desk (`ryntra.desk.predict-call.v1`) with a resizable/collapsible ticket. Two tabs: the call, and the agent's score.
 * The call's page draws every state — stakes taken, trading, result, cancelled — and the day without a call. The agent's
 * sentence «back the call with 20» lands here with the ticket filled; nothing signs without the person's press.
 */
export function CallsScreen({ n = null }: { n?: number | null }) {
  const w = useWords(CALLS);
  const lang = useLang();
  const now = useNow();
  const owner = useWallet((st) => st.connection?.address ?? null);
  const [tab, setTab] = useState<Tab>('call');
  const [asked, setAsked] = useState<Asked>({ id: 0, side: null, stance: null, amount: null });

  // The address's own pick — a strip's «Back» or a shared link — read once the page is in the browser.
  useEffect(() => {
    const preset = presetOf(window.location.search);
    if (new URLSearchParams(window.location.search).get('tab') === 'score') setTab('score');
    if (preset.side || preset.stance || preset.amount) setAsked({ id: 1, ...preset });
  }, []);
  // A sentence said to the agent's line: the side or the stance and the stake, filled — the person presses.
  useAskHere((ask) => {
    const said = readCallSay(ask.said);
    if (!said) return;
    setTab('call');
    setDeskFolded(CALL_DESK_SCREEN, 'ticket', false);
    setAsked((was) => ({ id: was.id + 1, side: said.side, stance: said.stance, amount: said.amount }));
  });

  const list = useCallsList();
  const calls = list.value && list.value !== 'gone' ? list.value.calls : null;
  const today = calls ? todayOf(calls, now) : null;
  const number = n ?? today?.n ?? null;
  const one = useCall(number);
  const call = one.value && one.value !== 'gone' ? one.value : null;
  const pari = usePariOf(call && call.state !== 'opening' ? call.vault : null, owner);
  const view = pari.value && pari.value !== 'gone' ? pari.value : null;
  const side = asked.side ?? (asked.stance && call ? sideOf(asked.stance, call) : null);
  const fill: Fill = { id: asked.id, side, amount: asked.amount };

  const nothing =
    n !== null
      ? one.value === 'gone'
        ? 'gone'
        : !call
          ? one.status === 'failed'
            ? 'oneFailed'
            : 'reading'
          : null
      : !calls
        ? list.status === 'failed'
          ? 'failed'
          : 'reading'
        : !today
          ? 'noCall'
          : !call
            ? one.status === 'failed'
              ? 'oneFailed'
              : 'reading'
            : null;

  const again = () => {
    list.again();
    one.again();
    pari.again();
  };
  const tabs = (
    <Tabs
      bare
      label={w.views}
      value={tab}
      onChange={setTab}
      items={[
        { id: 'call', label: n !== null ? digits(w.callNo(String(n)), lang) : w.tabCall },
        { id: 'score', label: w.tabScore },
      ]}
    />
  );
  const backToday =
    n !== null ? (
      <QuietLink size="s" href={CALLS_PATH}>
        {w.toToday}
      </QuietLink>
    ) : null;
  const headMark = (
    <>
      {backToday}
      {tab === 'call' ? <DeskReset screen={CALL_DESK_SCREEN} /> : null}
    </>
  );

  const last = nothing === 'noCall' ? lastDecided(calls ?? []) : null;
  const ticket: TicketSlot | undefined =
    tab !== 'call'
      ? undefined
      : call && nothing === null
        ? ({ fold }) => <CallSide call={call} view={view} owner={owner} fill={fill} headAction={fold} onDone={again} />
        : nothing === 'noCall'
          ? ({ fold }) => <OwnBet fold={fold} w={w} />
          : undefined;

  return (
    <Page kind="desk" grid data-calls="" data-state={tab === 'score' ? 'score' : (nothing ?? stageOf(call!))} data-stale={list.stale || one.stale ? '' : undefined}>
      <PageHead title={w.title} tabs={tabs} mark={headMark} />
      {tab === 'score' ? (
        <ScoreView calls={calls} status={list.status} again={list.again} />
      ) : (
        <SplitDesk
          screen={CALL_DESK_SCREEN}
          ticket={ticket}
          ticketLabel={nothing === 'noCall' ? w.ownBet : w.stakeTitle}
          bottom={last ? <LastCallBody last={last} w={w} /> : undefined}
          bottomLabel={last ? w.lastCall : undefined}
          bottomTools={
            last ? (
              <>
                <StateChip call={last} />
                <ScoreLine />
              </>
            ) : undefined
          }
        >
          {list.stale || one.stale ? (
            <p className={c.line} role="status">
              {w.stale}
            </p>
          ) : null}
          {call && nothing === null ? (
            <Face call={call} now={now} w={w} />
          ) : nothing === 'noCall' ? (
            <NoCallFace asset={last?.asset ?? 'SOL'} now={now} w={w} />
          ) : (
            <Panel edge>
              {nothing === 'gone' ? (
                <Nothing line={w.gone}>
                  <QuietLink size="s" href={CALLS_PATH}>
                    {w.toToday}
                  </QuietLink>
                </Nothing>
              ) : nothing === 'failed' || nothing === 'oneFailed' ? (
                <Nothing down line={w[nothing]}>
                  <Quiet size="s" onClick={again}>
                    {w.again}
                  </Quiet>
                </Nothing>
              ) : (
                <div className={c.bones} role="status" aria-busy="true" aria-label={w.reading}>
                  <span className={c.boneShort} />
                  <span className={c.boneLong} />
                  <span className={c.boneChart} />
                </div>
              )}
            </Panel>
          )}
        </SplitDesk>
      )}
    </Page>
  );
}
