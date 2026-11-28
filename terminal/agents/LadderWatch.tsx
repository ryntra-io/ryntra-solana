'use client';

import { useEffect } from 'react';
import { agentLadderShown, useAgentLadder, type AgentLadderRow } from '@/city/lib/launch/agent-ladder';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { CoinLogo, Info, Panel, Quiet } from '@/terminal/ui';
import { LADDER_WORDS } from './ladder-words';
import a from './agents.module.css';

/** The line a ladder says, in the language on screen. */
function lineOf(w: ReturnType<typeof useWords<typeof LADDER_WORDS.en>>, row: AgentLadderRow): string {
  if (row.status === 'standing') return w.standing(row.symbol);
  if (row.status === 'partial') return w.partial(row.symbol);
  if (row.status === 'stopped') return w.stopped(row.symbol);
  if (row.status === 'checking') return w.checking;
  return w.watching(row.symbol);
}

/** One ladder: the coin, its one line, the terms in small, «Stop». */
export function LadderRow({ row }: { row: AgentLadderRow }) {
  const w = useWords(LADDER_WORDS);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const stopping = useAgentLadder((st) => st.stopping);
  const busy = Boolean(stopping);
  return (
    <div className={a.ladderRow} data-agent-ladder={row.status}>
      <CoinLogo src={`/api/icon/${row.coin}`} symbol={row.symbol} size="m" />
      <span className={a.ladderWords}>
        <span className={a.ladderLine}>{lineOf(w, row)}</span>
        <span className={a.ladderTerms}>{w.terms(digits(String(row.x), lang), digits(String(row.lockMonths), lang))}</span>
      </span>
      <span className={a.ladderActions}>
        {row.status === 'partial' ? (
          <Quiet size="s" disabled={busy || !connection} onClick={() => connection && void useAgentLadder.getState().resume(connection, row.key)} data-agent-ladder-resume="">
            {stopping === row.key ? w.wallet : w.resume}
          </Quiet>
        ) : null}
        {row.status === 'checking' || row.status === 'stopping' || (row.status === 'stopped' && !row.left) ? null : (
          <Quiet size="s" disabled={busy || !connection} onClick={() => connection && void useAgentLadder.getState().stop(connection, row.key)} data-agent-ladder-stop="">
            {stopping === row.key ? w.wallet : w.stop}
          </Quiet>
        )}
      </span>
    </div>
  );
}

/**
 * «Your agent puts the ladder in when $KITE reaches its pool»: the ladders the person asked the agent to hold, one line
 * each, read from the engine for the connected wallet. Nothing here when there are none. The one signature, the stop
 * and the keys stand behind the «i».
 */
export function LadderWatch() {
  const w = useWords(LADDER_WORDS);
  const owner = useWallet((st) => st.connection?.address ?? null);
  const rows = useAgentLadder((st) => st.rows);
  useEffect(() => {
    /* A wallet gone takes its ladders with it: nothing of another wallet's stays on screen. */
    if (owner) void useAgentLadder.getState().load(owner);
    else useAgentLadder.setState({ rows: null });
  }, [owner]);
  const shown = (rows ?? []).filter(agentLadderShown);
  if (!shown.length) return null;
  return (
    <Panel pad="m" gap={10} label={w.title}>
      <div className={a.ladderHead}>
        <span className={a.ladderTitle}>{w.title}</span>
        <Info label={w.how}>
          <span className={a.facts}>
            <span>{w.howOnce}</span>
            <span>{w.howStop}</span>
          </span>
        </Info>
      </div>
      {shown.map((row) => (
        <LadderRow key={row.key} row={row} />
      ))}
    </Panel>
  );
}
