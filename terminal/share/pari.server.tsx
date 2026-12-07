import type { ImageResponse } from 'next/og';

import { pariOne } from '@/lib/predictions/pm-amm/bet/read.server';
import { coinText, dollarText, graduatedOf, percentText, priceOf, splitOf, stageOf, type PariView } from '@/terminal/predict/pari/model';
import { PARI_CARD } from '@/terminal/predict/pari/words';
import { ActionChip, Brand, INK, cardFonts, cardHeaders, cardPage, circle, sectionCard } from './card.server';

const W = PARI_CARD.en;

/** How long a bet's card is kept: its bank moves while stakes come in. */
export const PARI_OG_SECONDS = 120;

/** A bet's deciding minute as the card says it — the card is drawn on a server, so in UTC: «16:00, 8 Dec». */
const minuteText = (seconds: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(seconds * 1000);

/** The question a card draws: from its written rule (price or graduation), else its creator's own event name. */
export function cardQuestion(view: Pick<PariView, 'rule' | 'name'>): string {
  const price = priceOf(view);
  if (price) return W.priceQ(price.asset, price.above ? W.above : W.below, dollarText(price.threshold), minuteText(price.at));
  const grad = graduatedOf(view);
  if (grad) return W.gradQ(grad.asset, minuteText(grad.at));
  return view.name;
}

/** Where a bet stands, in the card's words. */
export function cardState(view: PariView): string {
  const stage = stageOf(view);
  if (stage === 'collect') return W.sCollect;
  if (stage === 'starting') return W.sStarting;
  if (stage === 'live') return W.sLive;
  if (stage === 'deciding') return W.sDeciding;
  if (stage === 'result') return view.winning === 'no' ? W.sResultNo : W.sResultYes;
  return view.state === 'voided' ? W.sVoided : W.sBack;
}

const questionSize = (text: string) => (text.length > 90 ? 40 : text.length > 56 ? 48 : 58);

/**
 * A bet's share card, 1200×630, in the terminal's language (`card.server.tsx`): where the bet stands, its
 * question, both sides of the bank — «Yes» in mint, «No» in flare — and the bank itself, as the engine reads them now;
 * the one amber action says what the link opens. A bet the engine does not know draws the section's card.
 */
export async function pariOpenGraph(view: PariView | null): Promise<ImageResponse> {
  if (!view) return sectionCard({ id: 'home' });
  const faces = await cardFonts();
  const split = splitOf(view);
  const c = view.collateral;
  const q = cardQuestion(view);
  const side = (word: string, amount: bigint, share: number, tone: string) => (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', fontSize: 26, fontWeight: 700, color: tone }}>{`${word}${split.even ? '' : ` ${percentText(share)}%`}`}</div>
      <div style={{ display: 'flex', marginTop: 6, fontSize: 22, fontWeight: 500, color: INK.soft }}>{`${coinText(amount, c.decimals)} ${c.symbol}`}</div>
    </div>
  );
  const body = (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', width: '100%', height: '100%', padding: '54px 64px' }}>
      <Brand tag={W.tag} />
      <div style={{ display: 'flex', alignItems: 'center', marginTop: 44 }}>
        <div style={{ display: 'flex', width: 12, height: 12, borderRadius: circle(12), background: stageOf(view) === 'collect' || stageOf(view) === 'live' ? INK.amber : INK.lilac }} />
        <div style={{ display: 'flex', marginLeft: 14, fontSize: 22, fontWeight: 500, letterSpacing: 1.6, textTransform: 'uppercase', color: INK.soft }}>{cardState(view)}</div>
      </div>
      <div style={{ display: 'flex', marginTop: 20, maxWidth: 1040, fontSize: questionSize(q), fontWeight: 700, lineHeight: 1.15, letterSpacing: -1, color: INK.ice }}>{q.slice(0, 140)}</div>
      <div style={{ display: 'flex', flexDirection: 'column', marginTop: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          {side(W.yes, split.yes, split.yesShare, INK.mint)}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>{side(W.no, split.no, split.noShare, INK.flare)}</div>
        </div>
        <div style={{ display: 'flex', width: '100%', height: 12, marginTop: 16 }}>
          {split.even || split.yesShare > 0 ? <div style={{ display: 'flex', flexGrow: split.even ? 1 : split.yesShare, background: split.even ? INK.glassEdge : INK.mint }} /> : null}
          {split.even || (split.yesShare > 0 && split.noShare > 0) ? <div style={{ display: 'flex', width: 3 }} /> : null}
          {split.even || split.noShare > 0 ? <div style={{ display: 'flex', flexGrow: split.even ? 1 : split.noShare, background: split.even ? INK.glassEdge : INK.flare }} /> : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 34 }}>
          <div style={{ display: 'flex', alignItems: 'baseline' }}>
            <div style={{ display: 'flex', fontSize: 18, fontWeight: 500, letterSpacing: 1.6, textTransform: 'uppercase', color: INK.dim }}>{W.bank}</div>
            <div style={{ display: 'flex', marginLeft: 16, fontSize: 40, fontWeight: 700, color: INK.ice }}>{`${coinText(split.total, c.decimals)} ${c.symbol}`}</div>
          </div>
          <ActionChip>{stageOf(view) === 'collect' ? W.take : W.see}</ActionChip>
        </div>
      </div>
    </div>
  );
  return cardPage(body, faces, cardHeaders(Boolean(faces), PARI_OG_SECONDS, PARI_OG_SECONDS));
}

/** A bet as the engine reads it now, for its card; null when it is not there or cannot be read. */
export async function readPariCard(vault: string): Promise<PariView | null> {
  const read = await pariOne(vault, null).catch(() => null);
  return read && read.ok ? read.value : null;
}
