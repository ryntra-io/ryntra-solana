'use client';

import Link from 'next/link';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useJudge, useNow } from '@/terminal/predict/pari/usePari';
import { Kick, Panel, QuietLink, cx } from '@/terminal/ui';
import { CALLS_PATH, agentSide, callHref, lastDecided, nextLook, other, pickHref, stageOf, todayOf } from './model';
import { ChanceScale, Clock, StateChip, sideWord, useMoment, useQuestion } from './parts';
import { perpOffered } from '@/terminal/futures/call-plan';
import { PerpPlan } from './PerpPlan';
import { ScoreLine } from './Score';
import { useCallsList } from './useCalls';
import { CALLS } from './words';
import c from './calls.module.css';

/**
 * «Call #42» over the «Predictions» shelf — one line under its head, mounted by the shelf in one line: the agent's
 * question for today, its clock, the two-sided scale with the agent's chance on it, and «Back» / «Against» — each opens
 * the call's page with that side in its ticket. Quiet picks only: the shelf keeps its own one amber action. On the day
 * without a call the strip stays alive while the calls' fund is set up: when the agent looks again, and the last call's
 * verdict. With no call today and the fund not set up (or not known yet) it draws nothing: no promise of a call that
 * cannot open. A failed read draws nothing — the shelf below is the page.
 */
export function CallStrip() {
  const w = useWords(CALLS);
  const lang = useLang();
  const now = useNow();
  const moment = useMoment();
  const question = useQuestion();
  const read = useCallsList();
  const fund = useJudge();
  const calls = read.value && read.value !== 'gone' ? read.value.calls : null;
  if (!calls) {
    return read.status === 'reading' && fund !== false ? <span className={c.stripBone} aria-busy="true" role="status" aria-label={w.reading} /> : null;
  }
  const call = todayOf(calls, now);
  if (!call) {
    if (fund !== true) return null;
    const look = nextLook(now);
    const last = lastDecided(calls);
    return (
      <Panel as="aside" className={cx(c.strip, c.stripQuiet)} label={w.tabCall}>
        <div className={c.stripMain}>
          <span className={c.stripTop}>
            <Kick>{w.tabCall}</Kick>
            <span className={c.clock}>{digits(look.looking ? w.looking(moment(look.at)) : w.nextLook(moment(look.at)), lang)}</span>
          </span>
          <Link className={c.stripQuestion} href={last ? callHref(last.n) : CALLS_PATH}>
            {last ? question(last) : w.firstSoon}
          </Link>
        </div>
        <div className={c.stripSide}>
          {last ? <StateChip call={last} /> : null}
          <ScoreLine />
          <QuietLink size="s" href={CALLS_PATH}>
            {w.open}
          </QuietLink>
        </div>
      </Panel>
    );
  }
  const stage = stageOf(call);
  const agent = agentSide(call);
  return (
    <Panel as="aside" className={c.strip} label={digits(w.callNo(String(call.n)), lang)}>
      <div className={c.stripMain}>
        <span className={c.stripTop}>
          <span className={c.callNo}>{digits(w.callNo(String(call.n)), lang)}</span>
          <StateChip call={call} />
          <Clock call={call} now={now} />
        </span>
        <Link className={c.stripQuestion} href={callHref(call.n)}>
          {question(call)}
        </Link>
      </div>
      <div className={c.stripScale}>
        <ChanceScale call={call} />
      </div>
      <div className={c.stripSide}>
        {perpOffered(call, now) ? <PerpPlan call={call} size="s" /> : null}
        {stage === 'collect' ? (
          <>
            <QuietLink size="s" className={agent === 'yes' ? c.pickYes : c.pickNo} href={pickHref('for', call.n)}>
              {w.standFor(sideWord(w, agent))}
            </QuietLink>
            <QuietLink size="s" className={other(agent) === 'yes' ? c.pickYes : c.pickNo} href={pickHref('against', call.n)}>
              {w.standAgainst(sideWord(w, other(agent)))}
            </QuietLink>
          </>
        ) : (
          <>
            <ScoreLine />
            <QuietLink size="s" href={callHref(call.n)}>
              {w.open}
            </QuietLink>
          </>
        )}
      </div>
    </Panel>
  );
}
