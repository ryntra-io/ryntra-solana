'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import type { ShelfPosition } from '@/lib/predictions/shelf/types';
import { Note, OneLine } from '@/terminal/earn/bits';
import { connectWallet } from '@/terminal/shell/Wallet';
import { useNarrow } from '@/terminal/shell/useNarrow';
import { Action, ActionBody, Cell, Page, PageHead, Panel, Quiet, QuietLink, Table, TableHead, TableRow, Title } from '@/terminal/ui';
import { mineSections } from './actions';
import { MineMarkets } from './MineMarkets';
import { PREDICT_PATH, STATE_WORD, contractsOf, exitIntent, exitOf, labelOf, marketHref, positionsInOrder, refusalLine, usdOfMicro } from './model';
import { Outcome } from './Outcome';
import { Bones, Nothing, Stale } from './parts';
import { LOCKED, useExitTicket } from './store';
import { useMine, usePositions } from './useShelf';
import { PREDICT } from './words';
import v from './predict.module.css';
import { MinePari } from './pari/PariListScreen';

type W = (typeof PREDICT)['en'];

const COLUMNS = 'minmax(240px, 3fr) minmax(64px, 0.5fr) minmax(96px, 0.8fr) minmax(96px, 0.8fr) minmax(96px, 0.8fr) minmax(120px, 1fr) minmax(104px, 0.8fr)';
const FOLD = [
  'minmax(220px, 3fr) minmax(64px, 0.5fr) minmax(96px, 0.8fr) minmax(96px, 0.8fr) minmax(120px, 1fr) minmax(104px, 0.8fr)',
  'minmax(200px, 3fr) minmax(64px, 0.5fr) minmax(96px, 0.8fr) minmax(120px, 1fr) minmax(104px, 0.8fr)',
] as const;

const sideWord = (w: W, p: ShelfPosition) => (p.side === 'yes' ? w.yes : w.no);
const keyOf = (p: ShelfPosition) => `${p.provider}:${p.id}`;

function ExitButton({ p, w, on }: { p: ShelfPosition; w: W; on: (p: ShelfPosition) => void }) {
  const exit = exitOf(p);
  if (!exit) return null;
  return (
    <Quiet size="s" onClick={() => on(p)}>
      {exit === 'sell' ? w.sell : w.collect}
    </Quiet>
  );
}

function DeskRows({ rows, w, on }: { rows: readonly ShelfPosition[]; w: W; on: (p: ShelfPosition) => void }) {
  const lang = useLang();
  return (
    <Table columns={COLUMNS} fold={FOLD} minWidth={760} label={w.tabMine}>
      <TableHead>
        <Cell head>{w.colMarket}</Cell>
        <Cell head>{w.colSide}</Cell>
        <Cell head end fold={2}>
          {w.colContracts}
        </Cell>
        <Cell head end>
          {w.colValue}
        </Cell>
        <Cell head end fold={1}>
          {w.colResult}
        </Cell>
        <Cell head end>
          {w.colState}
        </Cell>
        <Cell head end>
          <span className={v.hidden}>{w.sell}</span>
        </Cell>
      </TableHead>
      {rows.map((p) => {
        const value = p.state === 'open' ? p.valueMicroUsd : p.payoutMicroUsd;
        const pnl = p.pnlMicroUsd === null ? null : Number(p.pnlMicroUsd);
        return (
          <TableRow key={keyOf(p)}>
            <span role="cell" className={v.marketCell}>
              <span className={v.marketWords}>
                <Link className={v.marketLink} href={marketHref(p.provider, p.event)}>
                  {p.title}
                </Link>
                {p.question ? <span className={v.sub}>{p.question}</span> : null}
              </span>
            </span>
            <Cell>
              <span className={p.side === 'yes' ? v.yes : v.no}>{sideWord(w, p)}</span>
            </Cell>
            <Cell end fold={2}>
              {digits(contractsOf(p.contractsMicro), lang)}
            </Cell>
            <Cell end>{digits(usdOfMicro(value) ?? w.none, lang)}</Cell>
            <Cell end fold={1} tone={pnl === null ? 'dim' : pnl > 0 ? 'up' : pnl < 0 ? 'down' : undefined}>
              {pnl === null ? w.none : digits(usdOfMicro(pnl) ?? w.none, lang)}
            </Cell>
            <Cell end tone={p.state === 'claimable' ? 'up' : 'dim'}>
              {w[STATE_WORD[p.state]] as string}
            </Cell>
            <Cell end>
              <ExitButton p={p} w={w} on={on} />
            </Cell>
          </TableRow>
        );
      })}
    </Table>
  );
}

function PhoneRows({ rows, w, on }: { rows: readonly ShelfPosition[]; w: W; on: (p: ShelfPosition) => void }) {
  const lang = useLang();
  return (
    <div className={v.phoneRows} role="list" aria-label={w.tabMine}>
      {rows.map((p) => (
        <div key={keyOf(p)} role="listitem" className={v.phoneRow}>
          <span className={v.marketWords}>
            <Link className={v.phoneTitle} href={marketHref(p.provider, p.event)}>
              {p.title}
            </Link>
            <span className={v.sub}>{digits(`${sideWord(w, p)} · ${contractsOf(p.contractsMicro)} · ${w[STATE_WORD[p.state]] as string}`, lang)}</span>
          </span>
          <span className={v.phoneSide}>
            <span>{digits(usdOfMicro(p.state === 'open' ? p.valueMicroUsd : p.payoutMicroUsd) ?? w.none, lang)}</span>
            <ExitButton p={p} w={w} on={on} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Selling a whole holding, or collecting a winning one: the exact bytes built for it, one signature. */
function ExitTicket({ p, owner, onClose }: { p: ShelfPosition; owner: string; onClose: () => void }) {
  const w = useWords(PREDICT);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const phase = useExitTicket((st) => st.phase);
  const built = useExitTicket((st) => st.built);
  const refusal = useExitTicket((st) => st.refusal);
  const outcome = useExitTicket((st) => st.outcome);
  const key = `${keyOf(p)}:${owner}`;
  useEffect(() => {
    void useExitTicket.getState().prepare(exitIntent(owner, p), key);
  }, [owner, p, key]);

  const claim = p.state === 'claimable';
  const t = built?.ticket ?? null;
  const usd = (micro: string | number | null) => digits(usdOfMicro(micro) ?? w.none, lang);
  const least = t && t.contractsMicro && t.limitMicroUsd !== null ? (BigInt(t.contractsMicro) * BigInt(t.limitMicroUsd)) / 1_000_000n : null;
  const line = !t ? null : claim ? w.paysNow(usd(t.payoutMicroUsd ?? p.payoutMicroUsd)) : `${w.getAtLeast(usd(least === null ? null : least.toString()))}${t.feeMicroUsd ? ` · ${w.fee(usd(t.feeMicroUsd))}` : ''}`;
  const label = phase === 'building' ? w.building : phase === 'wallet' ? w.inWallet : phase === 'sending' ? w.sending : claim ? w.collectUsd(usd(p.payoutMicroUsd)) : w.sellAll(p.side === 'yes' ? w.yes : w.no);
  const busy = phase === 'building' || LOCKED.has(phase);
  const refused = refusal ? refusalLine(w, refusal, p.provider, null) : null;

  return (
    <Panel tone="hi" gap={14} label={w.exitTitle}>
      <Title as="h2">{w.exitTitle}</Title>
      <span className={v.exitName}>{p.title}</span>
      {outcome ? (
        <Outcome outcome={outcome} following={phase === 'following'} onCheck={() => void useExitTicket.getState().recheck()} onDone={() => { useExitTicket.getState().again(); onClose(); }} />
      ) : (
        <>
          {line && t ? (
            <OneLine label={w.details} line={line}>
              <p>{w.keysText}</p>
            </OneLine>
          ) : null}
          {t ? <Note tone="plain">{t.risk[lang]}</Note> : null}
          {refused ? <Note tone="error">{refused}</Note> : null}
          <Action onClick={() => (connection ? (built ? void useExitTicket.getState().confirm(connection) : void useExitTicket.getState().prepare(exitIntent(owner, p), key)) : connectWallet())} busy={busy} disabled={busy}>
            {refusal && !built ? w.refreshing : label}
          </Action>
          <Quiet full onClick={onClose} disabled={LOCKED.has(phase)}>
            {w.close}
          </Quiet>
        </>
      )}
    </Panel>
  );
}

/**
 * «My predictions», a page of the shelf at `/predictions/mine`: the wallet's holdings at every provider — the
 * side, the contracts, what they are worth now or pay, the result so far, and the state; a holding still trading is
 * sold, a winning one collected, each through its own ticket beside the list. Under them, when the wallet has any:
 * «My markets» — the ones it created — and «My liquidity». Without a wallet: one line and «Connect wallet».
 */
export function MineScreen() {
  const w = useWords(PREDICT);
  const narrow = useNarrow();
  const connection = useWallet((st) => st.connection);
  const owner = connection?.address ?? null;
  const read = usePositions(owner);
  const [chosen, setChosen] = useState<string | null>(null);
  const rows = useMemo(() => positionsInOrder(read.value?.positions ?? []), [read.value]);
  const picked = rows.find((p) => keyOf(p) === chosen) ?? null;
  const outcome = useExitTicket((st) => st.outcome);
  const again = read.again;
  useEffect(() => {
    if (outcome && outcome.kind !== 'unknown') again();
  }, [outcome, again]);

  // A wallet with markets of its own or liquidity, and no prediction bought: its sections stand, not an empty box.
  const own = useMine(owner);
  const ownRows = useMemo(() => own.value?.markets ?? [], [own.value]);
  const hasMarkets = useMemo(() => {
    const sections = mineSections(ownRows);
    return sections.created.length + sections.liquidity.length > 0;
  }, [ownRows]);
  const nothing = !owner ? 'wallet' : read.status === 'reading' && !read.value ? 'reading' : read.status === 'failed' && !read.value ? 'failed' : rows.length === 0 ? 'empty' : null;
  const side = picked && owner ? <ExitTicket key={keyOf(picked)} p={picked} owner={owner} onClose={() => setChosen(null)} /> : undefined;
  const back = (
    <QuietLink href={PREDICT_PATH} size="s">
      {w.back}
    </QuietLink>
  );

  return (
    <Page kind="cabinet" data-predict-mine="" data-state={nothing ?? 'live'} data-stale={read.stale ? '' : undefined}>
      <PageHead title={w.tabMine} tabs={back} />
      <ActionBody side={side} sideLabel={w.exitTitle}>
        <MinePari owner={owner} />
        {nothing === 'wallet' ? (
          <Panel pad="l" gap={16} edge className={v.connect}>
            <p className={v.connectLine}>{w.mineNoWallet}</p>
            <Action size="m" full={false} onClick={connectWallet}>
              {w.connect}
            </Action>
          </Panel>
        ) : nothing === 'empty' && hasMarkets ? null : (
          <Panel pad="none" edge className={v.panel}>
            {(read.value?.down ?? []).map((id) => (
              <p key={id} className={v.line}>
                {w.partDown(labelOf(id))}
              </p>
            ))}
            <Stale show={read.stale} line={w.stale} />
            {nothing === 'reading' ? (
              <Bones n={5} label={w.reading} />
            ) : nothing === 'failed' ? (
              <Nothing down line={w.mineFailed}>
                <Quiet size="s" onClick={read.again}>
                  {w.again}
                </Quiet>
              </Nothing>
            ) : nothing === 'empty' ? (
              <Nothing line={w.mineEmpty}>
                <QuietLink size="s" href={PREDICT_PATH}>
                  {w.findMarket}
                </QuietLink>
              </Nothing>
            ) : narrow ? (
              <PhoneRows rows={rows} w={w} on={(p) => setChosen(keyOf(p))} />
            ) : (
              <DeskRows rows={rows} w={w} on={(p) => setChosen(keyOf(p))} />
            )}
          </Panel>
        )}
        {owner && hasMarkets ? <MineMarkets rows={ownRows} /> : null}
      </ActionBody>
    </Page>
  );
}
