'use client';

import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { CARE_MODE, useCare } from '@/city/lib/earn/care';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { resultShown } from '@/terminal/agents/figures';
import type { MineRow } from '@/terminal/agents/rows';
import { useAgentsData } from '@/terminal/agents/useAgentsData';
import { AGENTS } from '@/terminal/agents/words';
import { KEEPER } from '@/terminal/earn/keeper/words';
import { Action, ActionBody, Cell, Chip, Figure, Kick, Panel, Quiet, QuietLink, Table, TableHead, TableRow, Title } from '@/terminal/ui';
import { useSolUsd, useStop } from './Budget';
import { useStockKeepers } from './keeper-read';
import { KEEPER_START, keptEmpty, keptRows, keptWorking, type KeptRow } from './keeper-rows';
import { BotBadge, HowInfo, MinePanel } from './parts';
import { BOTS } from './words';
import b from './bots.module.css';

/**
 * The row's end holds «Open the pool» and «Stop» — or «Stop» alone while it waits on the wallet: one measure for every
 * row (each row is a grid of its own), wide enough for the longest pair in Ukrainian.
 */
const STEPS = '236px';
const COLUMNS = `minmax(160px, 1.4fr) minmax(100px, 0.8fr) minmax(90px, 0.7fr) ${STEPS}`;
/** A narrower panel lets the day's figure go, then the state's chip: the line under the name still says the state. */
const FOLD = [`minmax(160px, 1.4fr) minmax(100px, 0.8fr) ${STEPS}`, `minmax(160px, 1fr) ${STEPS}`] as const;

/**
 * «Pool keeper» — the keeper's own page in «Bots». What it
 * does in one line, the one action — «Pick a pool», to the pools of the Earn shelf, where a position carries the keeper
 * and its one signature — and the pools it looks after for the connected wallet, each with its state, the way to its
 * page and the «Stop» it already carries. How it works and what it may touch stand behind the «i». Nothing here signs
 * but a row's own «Stop», the care's as it is (`terminal/agents/useAgentsData.ts` `stopAgent`).
 */
export function KeeperBot() {
  const w = useWords(BOTS);
  const data = useAgentsData();
  const solUsd = useSolUsd();
  const stock = useStockKeepers(data.owner);
  const careOpen = CARE_MODE !== 'closed';
  const careRead = useCare((st) => st.cares !== null);
  const careFailed = useCare((st) => st.caresFailed);
  const { stopping, stop, note } = useStop(() => undefined);
  const rows = useMemo(() => keptRows(data.rows, stock), [data.rows, stock]);
  const empty = keptEmpty({ owner: data.owner, rows: rows.length, careOpen, careRead, careFailed });
  const again = empty === 'unread' && data.owner ? () => void useCare.getState().load(data.owner as string) : null;
  const said = empty === 'connect' ? w.keeperConnect : empty === 'unread' ? w.keeperUnread : empty === 'none' ? w.keeperEmpty : null;
  return (
    <ActionBody className={b.keeperBody} side={<KeeperCard stock={stock !== null} />} sideLabel={w.keeper}>
      <MinePanel
        working={keptWorking(rows)}
        empty={said}
        note={
          again || note ? (
            <>
              {again ? (
                <Quiet size="s" onClick={again} data-bot-keeper-again="">
                  {w.keeperAgain}
                </Quiet>
              ) : null}
              {note}
            </>
          ) : null
        }
      >
        {empty === 'reading' ? (
          <div className={b.keeperBone} aria-busy="true" />
        ) : (
          <>
            <div className={b.deskOnly}>
              <Table columns={COLUMNS} fold={FOLD} minWidth={652} label={w.mine}>
                <TableHead>
                  <Cell head>{w.bot}</Cell>
                  <Cell head fold={2}>
                    {w.state}
                  </Cell>
                  <Cell head end fold={1}>
                    {w.keeperToday}
                  </Cell>
                  <Cell head />
                </TableHead>
                {rows.map((row) => (
                  <KeptOne key={row.key} row={row} solUsd={solUsd} stopping={stopping} onStop={stop} />
                ))}
              </Table>
            </div>
            <div className={b.cards}>
              {rows.map((row) => (
                <KeptOne key={row.key} row={row} solUsd={solUsd} stopping={stopping} onStop={stop} card />
              ))}
            </div>
          </>
        )}
      </MinePanel>
    </ActionBody>
  );
}

/** What the keeper does, in one line, and the screen's one action: to the pools, where a keeper is turned on. */
function KeeperCard({ stock }: { stock: boolean }) {
  const w = useWords(BOTS);
  const router = useRouter();
  // A stock pool's hours are said only where the keeper of a stock's pool works on this deployment.
  const lines = [w.keeperHowOn, w.keeperHowDoes, ...(stock ? [w.keeperHowStock] : []), w.keeperHowSafe, w.keeperHowStop];
  return (
    <Panel tone="hi" pad="l" gap={16} label={w.keeper}>
      <div className={b.head}>
        <BotBadge id="keeper" on />
        <div className={b.headWords}>
          <Kick>{w.keeperKick}</Kick>
          <Title as="h2" className={b.headTitle}>
            {w.keeper}
          </Title>
        </div>
        <HowInfo lines={lines} />
      </div>
      {/* Outside the head: a short desk hides a form's line of what the bot does, and here that line is the screen. */}
      <p className={b.job}>{w.keeperJob}</p>
      <Action onClick={() => router.push(KEEPER_START)} data-bot-keeper-pick="">
        {w.keeperPick}
      </Action>
    </Panel>
  );
}

/** One pool the keeper looks after: what it does there now, the day's fees, the way to the pool and its «Stop». */
function KeptOne({ row, solUsd, stopping, onStop, card = false }: { row: KeptRow; solUsd: number | null; stopping: string | null; onStop: (row: MineRow) => void; card?: boolean }) {
  const w = useWords(BOTS);
  const aw = useWords(AGENTS);
  const kw = useWords(KEEPER);
  const lang = useLang();
  const name = row.kind === 'stock' ? w.keeperStock : w.keeper;
  const line = row.line === 'earning' ? aw.earning : row.line === 'moving' ? aw.movingRange : row.line === 'left' ? aw.notWithdrawn : kw[row.line];
  const result = resultShown(row.dayRaw, solUsd, lang);
  const busy = stopping === row.key;
  const mine = row.stop;
  const chip = (
    <Chip tone={row.working ? 'ok' : 'warn'} dot={row.working}>
      {row.working ? w.stateWorking : w.stateStopped}
    </Chip>
  );
  const steps = (
    <>
      {/* While «Stop» waits on the wallet its row holds that one word: nothing beside it moves. */}
      {busy ? null : (
        <QuietLink size="s" href={row.href}>
          {w.keeperOpen}
        </QuietLink>
      )}
      {mine ? (
        <Quiet size="s" full={card} disabled={stopping !== null} aria-busy={busy || undefined} onClick={() => onStop(mine)} data-bot-keeper-stop="">
          {busy ? aw.stopping : row.working ? aw.stop : aw.withdraw}
        </Quiet>
      ) : null}
    </>
  );
  if (card) {
    return (
      <article className={b.card} aria-label={name} data-bot-kept={row.kind}>
        <div className={b.cardHead}>
          <BotBadge id="keeper" on={row.working} />
          <span className={b.coinWords}>
            <Title as="h3" className={b.name}>
              {name}
            </Title>
            <span className={b.cap}>{line}</span>
          </span>
          {chip}
        </div>
        {result ? (
          <span className={b.figureCol}>
            <Kick>{w.keeperToday}</Kick>
            <Figure size="s" value={result.text} tone={result.tone} />
          </span>
        ) : null}
        <div className={b.cardEnd}>{steps}</div>
      </article>
    );
  }
  return (
    <TableRow>
      <Cell className={b.who}>
        <BotBadge id="keeper" on={row.working} />
        <span className={b.whoWords}>
          <span className={b.name}>{name}</span>
          <span className={b.cap}>{line}</span>
        </span>
      </Cell>
      <Cell fold={2}>{chip}</Cell>
      <Cell end fold={1} tone={result?.tone}>
        {result?.text ?? '—'}
      </Cell>
      <Cell className={b.keeperSteps}>{steps}</Cell>
    </TableRow>
  );
}
