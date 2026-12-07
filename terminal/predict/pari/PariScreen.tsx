'use client';

import { useState, useSyncExternalStore } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { Note } from '@/terminal/earn/bits';
import { shortAddress } from '@/terminal/predict/model';
import { coinHref } from '@/terminal/shell/shelves';
import { ActionBody, Info, Page, PageHead, Panel, Quiet, QuietLink } from '@/terminal/ui';
import { PARI_PATH, graduatedOf, oneSided, shareUrl, solText, stageOf, type PariView } from './model';
import { Bank, CardBones, Countdown, Facts, Nothing, Scale, StateChip, useMinuteText, useQuestion } from './parts';
import { PariExplain } from '../explain/PariExplain';
import { BetTicket } from './tickets';
import { useNow, usePari } from './usePari';
import { PARI } from './words';
import p from './pari.module.css';

type W = (typeof PARI)['en'];

/** The width under which the page's two columns stand one under the other (the kit's own line for a page's body). */
const STACKED = '(max-width: 1099px)';

function watchStacked(change: () => void): () => void {
  const query = window.matchMedia(STACKED);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}

function useStacked(): boolean {
  return useSyncExternalStore(
    watchStacked,
    () => window.matchMedia(STACKED).matches,
    () => false,
  );
}

/** «Share»: the phone's own sheet where there is one, else the link copied — said once, quietly. */
function Share({ view, question, w }: { view: PariView; question: string; w: W }) {
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const url = shareUrl(window.location.origin, view.vault);
    try {
      if (navigator.share) return void (await navigator.share({ url, text: w.shareText(question) }));
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      /* the sheet was closed: nothing to say */
    }
  };
  return (
    <Quiet size="s" onClick={() => void share()}>
      {copied ? w.copied : w.share}
    </Quiet>
  );
}

/** What stands behind «About this bet»: who judges, the moments, the coin, who starts the market and its rent. */
function About({ view, w }: { view: PariView; w: W }) {
  const lang = useLang();
  const when = useMinuteText();
  const rent = view.launchRent;
  const rentText = rent ? digits(rent.due === 'launch' ? w.rentWaits(solText(rent.lamports)) : w.rentBack(solText(rent.withJudge ?? rent.lamports)), lang) : null;
  return (
    <Facts
      rows={[
        [w.fJudge, view.judge === 'ryntra' ? w.jRyntra : view.judge === 'creator' ? w.jCreator : w.jOther],
        [w.fJudgeWallet, view.judge === 'other' ? shortAddress(view.resolver) : null],
        [w.fCreator, shortAddress(view.authority)],
        [w.fStakesClose, digits(when(view.commitEnd), lang)],
        [w.fMarketEnds, digits(when(view.marketEnd), lang)],
        [w.fDecides, view.decidesAt === null ? null : digits(when(view.decidesAt), lang)],
        [w.fGrace, digits(when(view.voidAt), lang)],
        [w.fCoin, view.collateral.symbol],
        [w.fLaunch, rent ? w.lRyntra : w.lSelf],
        [w.fRent, rentText],
      ]}
    />
  );
}

/** The bet's face: where it stands and its clock, the question, the deciding minute, both sides of the bank. */
function Face({ view, now, w }: { view: PariView; now: number; w: W }) {
  const lang = useLang();
  const question = useQuestion();
  const minute = useMinuteText();
  const q = question(view);
  const grad = graduatedOf(view);
  return (
    <Panel gap={20} label={q} edge>
      <div className={p.head}>
        <div className={p.headTop}>
          <StateChip view={view} />
          <Countdown view={view} now={now} />
        </div>
        <h2 className={p.question}>{q}</h2>
        {view.decidesAt !== null ? (
          <span className={p.decides}>
            {digits(grad ? w.gradDecides(minute(view.decidesAt)) : w.decides(minute(view.decidesAt)), lang)}
            <Info label={w.decidesInfo}>
              <p>{grad ? w.gradDecidesText : w.decidesText}</p>
            </Info>
          </span>
        ) : null}
      </div>
      <Scale view={view} size="l" />
      <div className={p.figures}>
        <Bank view={view} />
      </div>
      {stageOf(view) === 'collect' && oneSided(view) ? <Note tone="plain">{w.oneSidedNow}</Note> : null}
      <div className={p.aboutRow}>
        <Share view={view} question={q} w={w} />
        {grad ? (
          <QuietLink size="s" href={coinHref(grad.mint, 'live')}>
            {w.openToken(grad.asset)}
          </QuietLink>
        ) : null}
        {/* At the row's right end: the details open over the question, never over the rail. */}
        <Info label={w.about} word={w.about}>
          <About view={view} w={w} />
        </Info>
      </div>
    </Panel>
  );
}

/**
 * A bet's page at `/predictions/pari/<bet>` — a desk with a ticket: on the left the question, where it
 * stands and its clock, the two sides of the bank, and behind «i» who judges and when; on the right the one panel the
 * page acts in — a stake while stakes are taken, the market's ticket while it trades, «Collect» after the result,
 * «Get back» when it did not start or got no result. In one column the panel stands right under the question.
 */
export function PariScreen({ vault }: { vault: string }) {
  const w = useWords(PARI);
  const stacked = useStacked();
  const owner = useWallet((st) => st.connection?.address ?? null);
  const read = usePari(vault, owner);
  const now = useNow();
  const view = read.value && read.value !== 'gone' ? read.value : null;
  const nothing = read.value === 'gone' ? 'gone' : !view ? (read.status === 'failed' ? 'failed' : 'reading') : null;
  const ticket = view ? <BetTicket view={view} owner={owner} onDone={read.again} /> : undefined;
  const back = (
    <QuietLink href={PARI_PATH} size="s">
      {w.back}
    </QuietLink>
  );

  return (
    <Page kind="desk" zone data-pari="" data-state={nothing ?? view?.state ?? 'live'} data-stale={read.stale ? '' : undefined}>
      <PageHead title={w.title} tabs={back} />
      <ActionBody side={stacked ? undefined : ticket} sideLabel={w.stakeTitle}>
        {view ? (
          <>
            {read.stale ? (
              <p className={p.line} role="status">
                {w.stale}
              </p>
            ) : null}
            <Face view={view} now={now} w={w} />
            {stacked ? ticket : null}
            <PariExplain view={view} />
          </>
        ) : (
          <Panel edge>
            {nothing === 'gone' ? (
              <Nothing line={w.gone}>
                <QuietLink size="s" href={PARI_PATH}>
                  {w.back}
                </QuietLink>
              </Nothing>
            ) : nothing === 'failed' ? (
              <Nothing down line={w.oneFailed}>
                <Quiet size="s" onClick={read.again}>
                  {w.again}
                </Quiet>
              </Nothing>
            ) : (
              <CardBones n={1} label={w.reading} />
            )}
          </Panel>
        )}
      </ActionBody>
    </Page>
  );
}
