import type { ImageResponse } from 'next/og';

import { callOneAnswer, callsListAnswer, callsScoreAnswer } from '@/lib/predictions/calls/routes.server';
import { ActionChip, Brand, INK, cardFonts, cardHeaders, cardPage, sectionCard } from '@/terminal/share/card.server';
import { agentChance, agentSide, bankChance, detailOf, dollarText, listOf, peopleOf, percentText, scoreOf, stageOf, todayOf, usdcText, verdictOf, type CallView, type CallsScore } from './model';
import { CALL_CARD } from './words';

const W = CALL_CARD.en;

/** How long a call's card is kept: its bank moves while stakes come in. */
export const CALL_OG_SECONDS = 120;

/** A call's deciding minute as the card says it — drawn on a server, so in UTC: «22:00, 8 Dec». */
const minuteText = (seconds: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(seconds * 1000);

/** The question a card draws: the call's own English words, or made from its rule. */
export function callCardQuestion(call: Pick<CallView, 'title' | 'asset' | 'kind' | 'threshold' | 'at'>): string {
  const given = call.title.en.trim();
  return given || W.question(call.asset, call.kind === 'price_above' ? W.above : W.below, dollarText(call.threshold), minuteText(call.at));
}

/** Where a call stands, in the card's words. */
export function callCardState(call: CallView): string {
  const stage = stageOf(call);
  if (stage === 'opening' || stage === 'collect') return W.taking;
  if (stage === 'starting' || stage === 'live') return W.trading;
  if (stage === 'deciding') return W.waiting;
  if (stage === 'void') return W.voided;
  const verdict = verdictOf(call);
  return verdict === 'hit' ? W.hit : verdict === 'miss' ? W.miss : W.waiting;
}

const questionSize = (text: string) => (text.length > 90 ? 40 : text.length > 56 ? 48 : 58);

/**
 * A call's share card, 1200×630, in the terminal's language (`terminal/share/card.server.tsx`): the call's number and
 * where it stands, the question, the side the agent looks to with its chance, the two-sided scale — «Yes» in mint, «No»
 * in flare — as the bank stands, the people's stakes (never the agent's opening), the agent's score, and the one amber
 * action. A call the engine does not know draws the section's card.
 */
export async function callOpenGraph(call: CallView | null, score: CallsScore | null): Promise<ImageResponse> {
  if (!call) return sectionCard({ id: 'home' });
  const faces = await cardFonts();
  const q = callCardQuestion(call);
  const side = agentSide(call);
  const bank = bankChance(call);
  const yes = bank ?? call.chanceBps / 10_000;
  const people = peopleOf(call);
  const stage = stageOf(call);
  const decided = call.decided?.price ?? null;
  const judged = score ? score.hits + score.misses : 0;
  const live = stage === 'collect' || stage === 'live' || stage === 'opening';
  const body = (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', width: '100%', height: '100%', padding: '54px 64px' }}>
      <Brand tag={W.tag} />
      <div style={{ display: 'flex', alignItems: 'center', marginTop: 44 }}>
        <div style={{ display: 'flex', fontSize: 22, fontWeight: 700, color: INK.ice }}>{W.callNo(String(call.n))}</div>
        <div style={{ display: 'flex', width: 12, height: 12, marginLeft: 20, background: live ? INK.amber : verdictOf(call) === 'hit' ? INK.mint : INK.lilac }} />
        <div style={{ display: 'flex', marginLeft: 14, fontSize: 22, fontWeight: 500, letterSpacing: 1.6, textTransform: 'uppercase', color: INK.soft }}>{callCardState(call)}</div>
        {decided ? <div style={{ display: 'flex', marginLeft: 20, fontSize: 22, fontWeight: 500, color: INK.dim }}>{W.closedAt(decided)}</div> : null}
      </div>
      <div style={{ display: 'flex', marginTop: 20, maxWidth: 1040, fontSize: questionSize(q), fontWeight: 700, lineHeight: 1.15, letterSpacing: -1, color: INK.ice }}>{q.slice(0, 140)}</div>
      <div style={{ display: 'flex', flexDirection: 'column', marginTop: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div style={{ display: 'flex', alignItems: 'baseline' }}>
            <div style={{ display: 'flex', fontSize: 18, fontWeight: 500, letterSpacing: 1.6, textTransform: 'uppercase', color: INK.dim }}>{W.agent}</div>
            <div style={{ display: 'flex', marginLeft: 16, fontSize: 34, fontWeight: 700, color: side === 'yes' ? INK.mint : INK.flare }}>{W.chance(side === 'yes' ? W.yes : W.no, percentText(agentChance(call)))}</div>
          </div>
          {people.total > 0n ? (
            <div style={{ display: 'flex', alignItems: 'baseline' }}>
              <div style={{ display: 'flex', fontSize: 18, fontWeight: 500, letterSpacing: 1.6, textTransform: 'uppercase', color: INK.dim }}>{W.people}</div>
              <div style={{ display: 'flex', marginLeft: 16, fontSize: 26, fontWeight: 700, color: INK.ice }}>{`${usdcText(people.total)} USDC`}</div>
            </div>
          ) : null}
        </div>
        <div style={{ position: 'relative', display: 'flex', width: '100%', height: 12, marginTop: 16 }}>
          <div style={{ display: 'flex', flexGrow: Math.max(yes, 0.01), background: INK.mint }} />
          <div style={{ display: 'flex', width: 3 }} />
          <div style={{ display: 'flex', flexGrow: Math.max(1 - yes, 0.01), background: INK.flare }} />
          <div style={{ position: 'absolute', top: -6, left: `${Math.min(98, Math.max(2, call.chanceBps / 100))}%`, display: 'flex', width: 3, height: 24, background: INK.ice }} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 34 }}>
          <div style={{ display: 'flex', fontSize: 26, fontWeight: 700, color: INK.soft }}>{judged > 0 && score ? W.score(String(score.hits), String(judged)) : ''}</div>
          <ActionChip>{stage === 'collect' ? W.take : W.see}</ActionChip>
        </div>
      </div>
    </div>
  );
  return cardPage(body, faces, cardHeaders(Boolean(faces), CALL_OG_SECONDS, CALL_OG_SECONDS));
}

async function bodyOf(answer: Promise<Response>): Promise<unknown> {
  const response = await answer.catch(() => null);
  if (!response || !response.ok) return null;
  return response.json().catch(() => null);
}

/** The agent's score as the calls' own read gives it; null when it cannot be read. */
export async function readCallsScore(): Promise<CallsScore | null> {
  return scoreOf(await bodyOf(callsScoreAnswer()));
}

/** One call by its number as the calls' own read gives it, for its card; null when it is not there or cannot be read. */
export async function readCallCard(n: string): Promise<CallView | null> {
  return detailOf(await bodyOf(callOneAnswer(n)));
}

/** Today's call, for the card of `/predictions/calls`; null on the day without one. */
export async function readTodayCard(now = Math.floor(Date.now() / 1000)): Promise<CallView | null> {
  const list = listOf(await bodyOf(callsListAnswer()));
  return list ? todayOf(list.calls, now) : null;
}
