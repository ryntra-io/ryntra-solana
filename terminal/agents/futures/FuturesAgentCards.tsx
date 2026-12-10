'use client';

import { useEffect } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { Chip, Figure, Quiet, priceText, usdText } from '@/terminal/ui';
import { cardState, microUsd, pnlPercent, pnlUsd, stoppable, type AgentCardJson } from './model';
import { PlanMode } from './PlanMode';
import { useFuturesAgent } from './store';
import { FUT_AGENT } from './words';
import f from './futures-agent.module.css';

const READ_MS = 15_000;

/** Her futures agents, read for her wallet and read again while the screen stands. */
export function useFuturesAgents(): Readonly<{ agents: readonly AgentCardJson[] | null; read: ReturnType<typeof useFuturesAgent.getState>['read'] }> {
  const owner = useWallet((st) => st.connection?.address ?? null);
  const agents = useFuturesAgent((st) => st.agents);
  const read = useFuturesAgent((st) => st.read);
  useEffect(() => {
    void useFuturesAgent.getState().load(owner);
    if (!owner) return;
    const timer = setInterval(() => void useFuturesAgent.getState().load(owner), READ_MS);
    return () => clearInterval(timer);
  }, [owner]);
  return { agents, read };
}

/** Dollars with their cents: a result of a few dollars is never rounded away. */
const money = (value: number, lang: 'en' | 'uk') => (Math.abs(value) >= 10_000 ? usdText(value, lang) : digits(`$${value.toFixed(2)}`, lang));
const signed = (value: number, lang: 'en' | 'uk') => `${value >= 0 ? '+' : '−'}${money(Math.abs(value), lang)}`;

/** One agent at work: its position, her result, and her stop. */
export function FuturesAgentCard({ card }: { card: AgentCardJson }) {
  const w = useWords(FUT_AGENT);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const busy = useFuturesAgent((st) => st.busy);
  const stopping = useFuturesAgent((st) => st.stopping === card.policy);
  const state = cardState(card);
  const pnl = pnlUsd(card);
  const percent = pnlPercent(card);
  const position = card.position;
  const unit = (text: string) => digits(text, lang);
  const chip = { working: w.working, waiting: w.waiting, stopping: w.stopping, returning: w.returning, done: w.done }[state];
  const resolvedSide: 'long' | 'short' | null = position?.side ?? card.twap?.side ?? (card.side === 'auto' ? null : card.side);
  const long = resolvedSide !== 'short';
  const twap = card.twap ?? null;
  const twapPct = twap && twap.slices > 0 ? Math.min(100, Math.round((twap.doneSlices / twap.slices) * 100)) : 0;
  const locale = lang === 'uk' ? 'uk-UA' : 'en-US';
  const nowMs = Date.now();
  const formatNextSlice = (nextMs: number) => {
    if (nextMs <= nowMs) return w.twapNextSoon;
    const d = new Date(nextMs);
    if (nextMs - nowMs > 24 * 3_600_000) {
      return w.twapNextAt(d.toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
    }
    return w.twapNextAt(d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }));
  };
  const formatEnd = (expiresAtSec: number) => {
    const ms = expiresAtSec * 1000;
    const d = new Date(ms);
    if (ms - nowMs < 48 * 3_600_000) {
      return d.toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  };
  const twapStatus = twap
    ? card.status === 'working' && card.note === 'priceLimit' && twap.priceLimitUsd !== null
      ? (long ? w.twapPausedLimit : w.twapPausedLimitShort)(priceText(twap.priceLimitUsd, lang))
      : twap.pending
        ? w.twapConfirming
        : twap.doneSlices >= twap.slices || (card.status === 'working' && twap.nextSliceAt === null)
          ? w.twapDoneEntries
          : twap.nextSliceAt !== null
            ? formatNextSlice(twap.nextSliceAt)
            : null
    : null;
  const headTitle = resolvedSide === null ? w.twapAutoTitle(`${card.symbol}-PERP`) : w.sideOf(long, `${card.symbol}-PERP`);
  return (
    <article className={f.card} data-futures-agent={state}>
      <div className={f.cardHead}>
        <span>
          {headTitle} · {w.leverageValue(String(card.leverage))}
        </span>
        <Chip tone={state === 'working' || state === 'waiting' ? (card.note === 'priceLimit' ? 'warn' : 'ok') : state === 'done' ? 'plain' : 'warn'} dot>
          {chip}
        </Chip>
      </div>
      {twap ? (
        <div className={f.twapMeta} data-twap-progress="">
          <div className={f.twapHead}>
            <b>{unit(w.twapProgress(String(twap.doneSlices), String(twap.slices)))}</b>
            {twapStatus ? <span>{twapStatus}</span> : null}
          </div>
          <div className={f.twapBar} role="progressbar" aria-label={w.modeTwap} aria-valuemin={0} aria-valuemax={twap.slices} aria-valuenow={twap.doneSlices}>
            <span className={f.twapFill} style={{ width: `${twapPct}%` }} />
          </div>
        </div>
      ) : null}
      <div className={f.row}>
        <Figure size="m" value={pnl === null ? '—' : signed(pnl, lang)} tone={pnl === null || pnl === 0 ? undefined : pnl > 0 ? 'up' : 'down'} />
        <span className={f.quiet}>{percent === null ? '' : unit(`${percent >= 0 ? '+' : '−'}${Math.abs(percent).toFixed(1)}%`)}</span>
      </div>
      {position ? (
        <dl className={f.facts2}>
          <div>
            <dt>{w.size}</dt>
            <dd>{unit(`${Number(position.sizeUnits.toFixed(4))} ${card.symbol}`)}</dd>
          </div>
          <div>
            <dt>{w.entry}</dt>
            <dd>{position.entryUsd ? priceText(position.entryUsd, lang) : '—'}</dd>
          </div>
          <div>
            <dt>{w.price}</dt>
            <dd>{position.markUsd ? priceText(position.markUsd, lang) : '—'}</dd>
          </div>
          <div>
            <dt>{w.stopPrice}</dt>
            <dd>{position.stopUsd ? priceText(position.stopUsd, lang) : unit(w.stopShare(String(card.stopPercent)))}</dd>
          </div>
        </dl>
      ) : null}
      <PlanMode card={card} />
      <div className={f.cardFoot}>
        <span className={f.quiet}>
          {state === 'done'
            ? w.home(money(microUsd(card.homeMicro), lang))
            : state === 'returning' || state === 'stopping'
              ? w.homeward
              : w.ends(formatEnd(card.expiresAt))}
        </span>
        {stoppable(card) && connection ? (
          <Quiet size="s" disabled={busy !== null} onClick={() => void useFuturesAgent.getState().stop({ wallet: connection.wallet, owner: connection.address }, card.policy)}>
            {stopping ? w.stopping : state === 'returning' ? w.allHome : w.stopAll}
          </Quiet>
        ) : null}
      </div>
    </article>
  );
}

/** Her agents as a list: each state of the read has its own one line; never an empty box. */
export function FuturesAgentCards({ limit }: { limit?: number }) {
  const w = useWords(FUT_AGENT);
  const connection = useWallet((st) => st.connection);
  const { agents, read } = useFuturesAgents();
  if (!connection) return <p className={f.line}>{w.empty}</p>;
  if (read === 'locked')
    return (
      <div className={f.row}>
        <p className={f.line}>{w.empty}</p>
        <Quiet size="s" onClick={() => void useFuturesAgent.getState().unlock({ wallet: connection.wallet, owner: connection.address })}>
          {w.show}
        </Quiet>
      </div>
    );
  if (read === 'failed')
    return (
      <div className={f.row}>
        <p className={f.issue}>{w.unreachable}</p>
        <Quiet size="s" onClick={() => void useFuturesAgent.getState().load(connection.address)}>
          {w.retry}
        </Quiet>
      </div>
    );
  if (agents === null)
    return (
      <div className={f.bones} aria-hidden="true">
        <span />
      </div>
    );
  if (agents.length === 0) return <p className={f.line}>{w.empty}</p>;
  return (
    <div className={f.cards}>
      {agents.slice(0, limit ?? agents.length).map((card) => (
        <FuturesAgentCard key={card.key} card={card} />
      ))}
    </div>
  );
}
