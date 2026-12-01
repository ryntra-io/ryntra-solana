'use client';

import { useEffect, useMemo } from 'react';
import type { ProBoat } from '@/city/lib/earn/pro';
import { useProPier } from '@/city/lib/earn/pro-store';
import type { PositionView } from '@/lib/liquidity/catalog/positions';
import { entriesOf } from '@/city/lib/earn/device';
import { rangeMark } from '@/city/lib/earn/pier';
import { useEarnData } from '@/city/lib/earn/store';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { engineEntriesOf, poolEntryFor, proEntryFor } from '@/terminal/earn/entries';
import { ledgersOf, useLedgerTurn, watchLedger } from '@/terminal/earn/ledger';
import { useEntryAsk } from '@/terminal/earn/useReads';
import { dayText, PoolResultFacts, ResultFacts } from '@/terminal/earn/ResultFacts';
import { lamportsUsd, proPositionRow, resultTone, sumText } from '@/terminal/earn/rows';
import { EARN } from '@/terminal/earn/words';
import { Info } from '@/terminal/ui';
import type { DeskPool } from './desk-pool';
import { mineEntryOfPro, mineEntryOfView, type MineEntry } from './mine';
import { POOL } from './words';
import e from '@/terminal/earn/earn.module.css';
import p from './pool.module.css';

const NO_BOATS: readonly ProBoat[] = [];
const NO_VIEWS: readonly PositionView[] = [];

/**
 * The person's own positions in this pool, read once for the page: a DLMM Pro position from the engine's
 * piers (`useProPier`), a DLMM or DAMM v2 position from the wallet's positions (`/api/liquidity/positions`). The card over
 * the ticket says them, and «Liquidity by price» draws their ranges. Nothing without a wallet or a position here.
 */
export function useMineHere(pool: DeskPool, solUsd: number | null): readonly MineEntry[] {
  const owner = useWallet((st) => st.connection?.address ?? null);
  const list = useProPier((st) => st.list);
  const boatsFor = useProPier((st) => st.boats);
  const positions = useEarnData((st) => st.positions);
  const turn = useLedgerTurn();
  const pro = pool.venue === 'pro';
  useEffect(() => watchLedger(), []);
  // What went into this pool's positions, read by the engine from the chain — on any device, for a position
  // opened anywhere; this device's own entry is the spare.
  const boats = pro && owner && boatsFor?.owner === owner && boatsFor.value.status === 'ready' ? boatsFor.value.value : NO_BOATS;
  const mineBoats = useMemo(() => boats.filter((boat) => boat.pool === pool.address), [boats, pool.address]);
  const views = !pro && owner && positions?.owner === owner && positions.value.status === 'ready' ? positions.value.value : NO_VIEWS;
  const mineViews = useMemo(() => views.filter((view) => view.pool === pool.address), [views, pool.address]);
  const engineTurn = useEntryAsk(owner, mineBoats, mineViews);
  const listReady = list.status === 'ready';
  useEffect(() => {
    if (!owner) return;
    if (pro && listReady) void useProPier.getState().loadBoats(owner);
    if (!pro) void useEarnData.getState().loadPositions(owner);
  }, [owner, pro, listReady]);
  return useMemo(() => {
    if (!owner) return [];
    if (pro) {
      if (list.status !== 'ready' || boatsFor?.owner !== owner || boatsFor.value.status !== 'ready') return [];
      const pier = list.value.piers.find((entry) => entry.address === pool.address);
      if (!pier) return [];
      const ledgers = ledgersOf(owner);
      const engine = engineEntriesOf(owner);
      return boatsFor.value.value
        .filter((boat) => boat.pool === pool.address && !boat.empty)
        .map((boat) => {
          const { ledger, status } = proEntryFor(boat.nftMint, engine, ledgers);
          return mineEntryOfPro(boat, proPositionRow(boat, pier, solUsd, ledger, status), ledger, (lamports) => lamportsUsd(lamports, solUsd), rangeMark);
        });
    }
    if (positions?.owner !== owner || positions.value.status !== 'ready') return [];
    const device = entriesOf(owner);
    const engine = engineEntriesOf(owner);
    return positions.value.value
      .filter((view) => view.pool === pool.address)
      .map((view) => {
        if (view.kind !== 'dlmm') return mineEntryOfView(view, rangeMark, device.get(view.address) ?? null, null);
        const { entry, status } = poolEntryFor(view.address, engine, device);
        return mineEntryOfView(view, rangeMark, entry, status);
      });
    // `turn` — an entry moved on this device; `engineTurn` — the engine read what went in: the result is read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, pro, list, boatsFor, positions, pool.address, solUsd, turn, engineTurn]);
}

/**
 * The person's own positions in this pool, over the pool's ticket: in range or not, what each is worth now and the fees
 * it holds to collect; a DLMM Pro position opened here — its result against holding (what went in, the fees, the price's
 * move, the costs) and its history behind «i», as this device saw it. Nothing at all without one: the ticket below is the
 * way in.
 */
export function MineHere({ entries, solUsd }: { entries: readonly MineEntry[]; solUsd: number | null }) {
  const q = useWords(POOL);
  const w = useWords(EARN);
  const lang = useLang();
  if (!entries.length) return null;
  return (
    <>
      {entries.map((entry) => (
        <section key={entry.key} className={p.mineHere} aria-label={q.mine} data-pool-mine="">
          <div className={p.mineHead}>
            <span>{entry.mark ? `${q.mine} · ${digits(entry.mark, lang)}` : q.mine}</span>
            <span className={p.mineTools}>
              {entry.inRange === null ? null : (
                <span className={p.mineState} data-out={entry.inRange ? undefined : ''}>
                  {entry.inRange ? w.inRange : w.outOfRange}
                </span>
              )}
              {entry.history ? (
                <Info label={q.history} word={q.history}>
                  <dl className={`${e.kv} ${p.mineHistory}`} data-pool-history="">
                    <dt>{q.histOpened}</dt>
                    <dd>{dayText(entry.history.openedAt, lang)}</dd>
                    <dt>{q.histIn}</dt>
                    <dd>{sumText(entry.history.inUsd, lang)}</dd>
                    <dt>{q.histCollected}</dt>
                    <dd>{sumText(entry.history.collectedUsd, lang)}</dd>
                    <dt>{q.histAdded}</dt>
                    <dd>{sumText(entry.history.addedUsd, lang)}</dd>
                  </dl>
                  <span className={p.mineWhy}>{q.histWhy}</span>
                </Info>
              ) : null}
            </span>
          </div>
          <dl className={e.kv}>
            <dt>{w.now}</dt>
            <dd>{sumText(entry.nowUsd, lang)}</dd>
            <dt>{q.unclaimed}</dt>
            <dd data-tone={resultTone(entry.unclaimedUsd)}>{sumText(entry.unclaimedUsd, lang, true)}</dd>
          </dl>
          {entry.result ? (
            <ResultFacts result={entry.result} solPriceUsd={solUsd} />
          ) : entry.poolResult || entry.unknown ? (
            <PoolResultFacts result={entry.poolResult ?? null} investedUsd={entry.investedUsd ?? null} sinceMs={entry.sinceMs ?? null} unknown={entry.unknown ?? null} />
          ) : null}
        </section>
      ))}
    </>
  );
}
