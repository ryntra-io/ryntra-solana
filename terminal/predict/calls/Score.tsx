'use client';

import Link from 'next/link';
import { useState } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { explorerTxUrl } from '@/lib/solana/explorer';
import { Cell, Chip, Figure, Info, Kick, Panel, Quiet, QuietLink, Table, TableHead, TableRow, Tile, cx } from '@/terminal/ui';
import { SCORE_HREF, agentChance, agentSide, callHref, hitShare, percentText, signedUsdc, usdcText, verdictOf, type CallView, type CallsScore, type Verdict } from './model';
import { Facts, Nothing, sideWord, useQuestion } from './parts';
import { useScore, type Status } from './useCalls';
import { CALLS } from './words';
import c from './calls.module.css';

type W = (typeof CALLS)['en'];

const VERDICT_WORD: Readonly<Record<Verdict, keyof W>> = { hit: 'vHit', miss: 'vMiss', void: 'vVoid', pending: 'vPending', even: 'vEven' };

/** A call's verdict in one quiet chip: mint for a hit, plain for the rest — a miss is a fact, not a danger. */
function VerdictChip({ call, w }: { call: CallView; w: W }) {
  const verdict = verdictOf(call);
  return (
    <Chip tone={verdict === 'hit' ? 'ok' : verdict === 'pending' ? 'warn' : 'plain'} dot={verdict === 'pending'}>
      {w[VERDICT_WORD[verdict]] as string}
    </Chip>
  );
}

/** A call's records on chain behind its «i»: the opening, and the result once there is one. */
function OnChain({ call, w }: { call: CallView; w: W }) {
  const short = (sig: string) => `${sig.slice(0, 8)}…${sig.slice(-6)}`;
  if (!call.openSignature && !call.resultSignature) return null;
  return (
    <Info label={w.onChain}>
      <Facts
        rows={[
          [w.fOpened, call.openSignature ? short(call.openSignature) : null, call.openSignature ? explorerTxUrl('mainnet', call.openSignature) : undefined],
          [w.fResult, call.resultSignature ? short(call.resultSignature) : null, call.resultSignature ? explorerTxUrl('mainnet', call.resultSignature) : undefined],
        ]}
      />
    </Info>
  );
}

/** «Score 7/10» beside the last call — the way to the whole score. */
export function ScoreLine() {
  const w = useWords(CALLS);
  const lang = useLang();
  const read = useScore();
  const score = read.value && read.value !== 'gone' ? read.value : null;
  if (!score || score.hits + score.misses === 0) return null;
  return (
    <QuietLink size="s" href={SCORE_HREF}>
      {digits(`${w.tabScore} · ${w.hitsOf(String(score.hits), String(score.hits + score.misses))}`, lang)}
    </QuietLink>
  );
}

/** The score's head: how many the agent hit of the decided ones, and beside it the misses, the cancelled, the accuracy of its chances and the fund's own sum. */
function Totals({ score, w }: { score: CallsScore; w: W }) {
  const lang = useLang();
  const judged = score.hits + score.misses;
  const share = hitShare(score);
  const pnl = signedUsdc(score.fund.pnl);
  return (
    <Panel gap={18} label={w.scoreTitle} edge>
      <div className={c.scoreHead}>
        <div className={c.scoreMain}>
          <Kick>{w.kHits}</Kick>
          <Figure value={digits(w.hitsOf(String(score.hits), String(judged)), lang)} />
          {share !== null ? <span className={c.dim}>{digits(`${percentText(share)}%`, lang)}</span> : null}
        </div>
        <div className={c.tiles}>
          <Tile label={w.kMisses} value={digits(String(score.misses), lang)} />
          <Tile label={w.kVoided} value={digits(String(score.voided), lang)} />
          <div className={c.tileWithInfo}>
            <Tile label={w.kAccuracy} value={score.brier === null ? w.none : digits(score.brier.toFixed(2), lang)} />
            <Info label={w.accuracyInfo}>
              <p>{w.accuracyText}</p>
            </Info>
          </div>
          <div className={c.tileWithInfo}>
            <Tile label={w.kFund} value={digits(pnl, lang)} unit="USDC" tone={pnl.startsWith('+') ? 'up' : pnl.startsWith('−') ? 'down' : undefined} />
            <Info label={w.fundInfo}>
              <p>{digits(w.fundText(usdcText(score.fund.staked), usdcText(score.fund.back)), lang)}</p>
            </Info>
          </div>
        </div>
      </div>
    </Panel>
  );
}

const ROWS_FIRST = 20;
/** The score's columns: number, question, the agent's side and chance, the verdict, the day, the records' «i». */
const COLUMNS = '64px minmax(220px, 1fr) 148px 140px 104px 56px';
/** First the day goes, then the agent's chance; the number, the question, the verdict and the «i» stay. */
const FOLD = ['64px minmax(180px, 1fr) 148px 140px 56px', '56px minmax(160px, 1fr) 132px 56px'] as const;

/**
 * «Agent's score»: the head — hits of the decided calls, misses, cancelled, the accuracy of its chances and what the
 * fund made — and every call as a row: its number, the question, the side the agent looked to with its chance, the
 * verdict, when it was decided, and behind «i» its records on chain. A call whose pari never started still counts: its
 * rule is read all the same.
 */
export function ScoreView({ calls, status, again }: { calls: readonly CallView[] | null; status: Status; again: () => void }) {
  const w = useWords(CALLS);
  const lang = useLang();
  const question = useQuestion();
  const read = useScore();
  const score = read.value && read.value !== 'gone' ? read.value : null;
  const [limit, setLimit] = useState(ROWS_FIRST);
  const day = (seconds: number) => dateText(seconds * 1000, { day: 'numeric', month: 'short' }, lang);
  const rows = (calls ?? []).slice().sort((a, b) => b.n - a.n);
  const shown = rows.slice(0, limit);

  if (!calls || !score) {
    const failed = (!calls && status === 'failed') || (!score && read.status === 'failed');
    return (
      <Panel edge>
        {failed ? (
          <Nothing down line={w.failed}>
            <Quiet
              size="s"
              onClick={() => {
                again();
                read.again();
              }}
            >
              {w.again}
            </Quiet>
          </Nothing>
        ) : (
          <div className={c.bones} role="status" aria-busy="true" aria-label={w.reading}>
            <span className={c.boneShort} />
            <span className={c.boneLong} />
            <span className={c.boneLong} />
          </div>
        )}
      </Panel>
    );
  }
  if (rows.length === 0) {
    return (
      <Panel edge>
        <Nothing line={w.scoreEmpty} />
      </Panel>
    );
  }

  const chance = (call: CallView) => digits(`${sideWord(w, agentSide(call))} · ${percentText(agentChance(call))}%`, lang);
  return (
    <>
      <Totals score={score} w={w} />
      <Panel pad="none" label={w.scoreTitle} edge className={c.scoreTable}>
        <div className={c.scoreDesk}>
        <Table columns={COLUMNS} fold={FOLD} minWidth={640} label={w.scoreTitle}>
          <TableHead>
            <Cell head>{w.cNo}</Cell>
            <Cell head>{w.cQuestion}</Cell>
            <Cell head fold={2}>
              {w.cChance}
            </Cell>
            <Cell head>{w.cResult}</Cell>
            <Cell head fold={1}>
              {w.cWhen}
            </Cell>
            <Cell head end />
          </TableHead>
          {shown.map((call) => (
            <TableRow key={call.n}>
              <Cell href={callHref(call.n)}>{digits(String(call.n), lang)}</Cell>
              <Cell href={callHref(call.n)} className={c.qCell}>
                {question(call)}
              </Cell>
              <Cell fold={2} className={agentSide(call) === 'yes' ? c.yes : c.no}>
                {chance(call)}
              </Cell>
              <Cell>
                <VerdictChip call={call} w={w} />
              </Cell>
              <Cell fold={1} tone="dim">
                {digits(day(call.at), lang)}
              </Cell>
              <Cell end>
                <OnChain call={call} w={w} />
              </Cell>
            </TableRow>
          ))}
        </Table>
        </div>
        <ul className={c.scoreList} aria-label={w.scoreTitle}>
          {shown.map((call) => (
            <li key={call.n} className={c.scoreItem}>
              <span className={cx(c.scoreItemTop)}>
                <span className={c.callNo}>{digits(w.callNo(String(call.n)), lang)}</span>
                <VerdictChip call={call} w={w} />
                <span className={c.grow} />
                <OnChain call={call} w={w} />
              </span>
              <Link className={c.lastLink} href={callHref(call.n)}>
                {question(call)}
              </Link>
              <span className={c.dim}>{digits(`${w.agent}: ${chance(call)} · ${day(call.at)}`, lang)}</span>
            </li>
          ))}
        </ul>
      </Panel>
      {rows.length > shown.length ? (
        <div className={c.moreRow}>
          <Quiet size="s" onClick={() => setLimit((was) => was + ROWS_FIRST)}>
            {w.more}
          </Quiet>
        </div>
      ) : null}
    </>
  );
}
