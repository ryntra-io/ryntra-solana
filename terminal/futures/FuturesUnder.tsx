'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ACCOUNT_STALE_MS, cancelAllMarkets, orderRows, positionRows, reducesFrom, accountKind, type OrderRow, type PositionRow } from '@/city/lib/exchange/account';
import { plainPrice } from '@/city/lib/exchange/format';
import { refusalWords } from '@/city/lib/exchange/refusals';
import { BUSY, useExchange } from '@/city/lib/exchange/store';
import { cancelAllBody, cancelBody, closeBody, ISSUE_WORDS, protectBody, protectIssue } from '@/city/lib/exchange/ticket';
import { EX_NOTICES } from '@/city/lib/exchange/words';
import { digits, useWords, type TextKey } from '@/city/lib/i18n/dict';
import { fieldText, fieldValue } from '@/city/lib/i18n/figures';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import type { HistoryKind } from '@/lib/phoenix/history';
import { DEFAULT_LEG_PERCENT, LEG_PERCENT_CHOICES } from '@/lib/phoenix/orders-model';
import { symbolKey, tickUsd } from '@/lib/phoenix/market-data';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { AmountField, Cell, Quiet, Shares, Table, TableHead, TableRow, Tabs, cx } from '@/terminal/ui';
import { EX } from '@/city/components/exchange/words';
import { TxLink } from '@/terminal/coin/parts';
import { amountText, dollars, leverageText, lotPlaces, percentText, perpPrice } from './figures';
import { futuresHref } from './market';
import { FuturesBook } from './FuturesBook';
import { FloorHeld } from './FloorHeld';
import { useFloorShelf, useHeldFloors, type HeldFloor } from './useChartFloor';
import { keyExits, oneTapNote } from './delegate-key';
import { useDelegate } from './delegate-store';
import { positionGuard, tickText } from './guard-order';
import { heldOf } from './held';
import { useGuard } from './guard-store';
import { halfBody } from './position';
import { exitKey, exitScope, flightWord, quickLine } from './quick';
import { useUnits } from './useUnits';
import { FUT } from './words';
import { FuturesAgentUnder } from '@/terminal/agents/futures/FuturesAgentUnder';
import { FUT_AGENT } from '@/terminal/agents/futures/words';
import u from '@/terminal/coin/coin.module.css';
import s from '@/terminal/coin/ticket.module.css';
import f from './futures.module.css';

export type UnderTab = 'positions' | 'orders' | 'history' | 'book' | 'agent';

type W = (typeof EX)['en'];

const v1Of = (wallet: string): boolean => {
  try {
    return walletSignsV1(wallet);
  } catch {
    return false;
  }
};

export function usePositions(): readonly PositionRow[] {
  const account = useExchange((st) => st.account.value);
  const markets = useExchange((st) => st.markets.value?.markets);
  return useMemo(() => positionRows(account, markets ?? []), [account, markets]);
}

export function useOrders(): readonly OrderRow[] {
  const account = useExchange((st) => st.account.value);
  return useMemo(() => orderRows(account), [account]);
}


/**
 * The desk's bottom panel: the person's positions on Phoenix with their figures and actions (close, cut by half, TP/SL),
 * the resting orders with their cancel, and the history — fills, orders and funding. Everything is the Exchange's
 * logic as it worked in the city (`city/components/exchange/Book.tsx`), in the terminal's tables. The way out — a close,
 * a cut, a cancel, a position's Guard — goes at once from its own row where this device's key signs it (one tap): one
 * press, no Review screen, the row says where it is and the table what it came to. Where the wallet signs, the action
 * goes through the Review on the ticket and is signed there.
 */
export function FuturesUnder({ tab, onTab, compact = false, book = false, side }: { tab: UnderTab; onTab: (tab: UnderTab) => void; compact?: boolean; book?: boolean; side?: ReactNode }) {
  const fw = useWords(FUT);
  const aw = useWords(FUT_AGENT);
  const positions = usePositions();
  const orders = useOrders();
  return (
    <>
      {compact ? null : (
        <div className={u.underHead}>
          <Tabs
            bare
            label={fw.under}
            value={tab}
            onChange={onTab}
            items={[
              { id: 'positions', label: fw.positions, ...(positions.length ? { count: String(positions.length) } : {}) },
              { id: 'orders', label: fw.orders, ...(orders.length ? { count: String(orders.length) } : {}) },
              { id: 'history', label: fw.history },
              // A desk too narrow for the book's column keeps it here (the Spot's desk does the same with its column).
              ...(book ? [{ id: 'book' as const, label: fw.book }] : []),
              // Her futures agents at work (the agent trades this shelf's markets by itself) and the door to its budget.
              { id: 'agent', label: aw.under },
            ]}
          />
          <span className={f.underGrow} />
          {/* What the desk keeps beside its tabs: the day's list, one tap from each market. */}
          {side ? <div className={f.underSide}>{side}</div> : null}
        </div>
      )}
      <div className={u.underBody} data-desk-bottom-body="">
        {tab === 'positions' ? <Positions rows={positions} compact={compact} /> : tab === 'orders' ? <Orders rows={orders} compact={compact} /> : tab === 'book' && book ? <FuturesBook head={false} /> : tab === 'agent' ? <FuturesAgentUnder /> : <History />}
      </div>
    </>
  );
}

/** Whether an exit goes at once from its row: this wallet's key is here and the chain names it (`delegate-store.ts`). */
function useInstant(): boolean {
  const address = useWallet((st) => st.connection?.address ?? null);
  return useDelegate((st) => address !== null && st.owner === address && st.key !== null && keyExits(st.status));
}

/** How long the line of a one-tap exit stays once it will not change any more. */
const QUICK_SHOWN_MS = 12_000;

/**
 * What the last one-tap exit came to, in one line under its table — under, so no row moves from under the pointer: what
 * closed and at what price with its result, or in a person's words why nothing was sent. Gone by itself after a while.
 */
function QuickLine({ scope }: { scope: 'pos' | 'ord' }) {
  const quick = useExchange((st) => st.quick);
  const dismiss = useExchange((st) => st.dismissQuick);
  const w = useWords(EX);
  const fw = useWords(FUT);
  const notices = useWords(EX_NOTICES);
  const lang = useLang();
  const unitOf = useUnits();
  const line =
    quick && exitScope(quick.key) === scope
      ? quickLine(quick, {
          words: { ...fw, closedSize: w.closedSize, outFailed: w.outFailed, onlyFee: w.onlyFee, nothingFilled: w.nothingFilled, outCancelled: w.outCancelled, outSet: w.outSet, broken: notices.broken },
          refusal: refusalWords,
          size: (units, symbol) => `${amountText(Math.abs(units), lang, unitOf(symbol).places)} ${symbol}`,
          price: (usd, symbol) => perpPrice(usd, unitOf(symbol).tick, lang),
          money: (usd) => dollars(usd, lang, true),
        })
      : null;
  const settled = line?.settled ?? false;
  const token = quick?.token ?? null;
  useEffect(() => {
    if (!settled || token === null) return;
    const timer = setTimeout(() => {
      if (useExchange.getState().quick?.token === token) dismiss();
    }, QUICK_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [settled, token, dismiss]);
  if (!line) return null;
  return (
    <div className={cx(f.moneyRow, f.under)} role="status">
      <p className={s.note} data-tone={line.tone === 'ok' ? undefined : line.tone}>
        {line.text}
      </p>
      {line.signature ? <TxLink signature={line.signature} /> : null}
    </div>
  );
}

/**
 * One tap, said where a person leaves a position and not only in the open form: one quiet line with its one action —
 * «Renew» when the key closes here but new trades still ask the wallet, «Turn on here» when the chain names a key of
 * another app or browser, so every action here asks the wallet (`oneTapNote`).
 */
function OneTapLine() {
  const fw = useWords(FUT);
  const w = useWords(EX);
  const connection = useWallet((st) => st.connection);
  const supported = useDelegate((st) => st.supported);
  const status = useDelegate((st) => st.status);
  const phase = useDelegate((st) => st.phase);
  const owner = useDelegate((st) => st.owner);
  const busy = useExchange((st) => BUSY.has(st.phase));
  if (!connection || owner !== connection.address) return null;
  const note = oneTapNote(status, supported);
  if (!note) return null;
  const moving = phase === 'building' || phase === 'wallet' || phase === 'sending' || phase === 'sweeping';
  return (
    <div className={cx(f.moneyRow, f.under)} role="status">
      <p className={s.note} data-tone={phase === 'failed' ? 'warn' : undefined}>
        {phase === 'failed' ? fw.oneTapCant : note === 'renew' ? fw.oneTapExits : fw.oneTapAway}
      </p>
      <Quiet size="s" disabled={busy || moving} onClick={() => void useDelegate.getState().enable(connection)}>
        {moving ? (phase === 'wallet' ? w.confirmInWallet : w.preparing) : note === 'renew' ? fw.oneTapRelock : fw.oneTapHere}
      </Quiet>
    </div>
  );
}

function Line({ children }: { children: ReactNode }) {
  return (
    <p className={u.underLine} role="status">
      {children}
    </p>
  );
}

/** What stands instead of a table: no wallet, a read on its way or failed, or nothing to show. */
function useGate(empty: string): ReactNode | null {
  const fw = useWords(FUT);
  const connected = useWallet((st) => Boolean(st.connection));
  const account = useExchange((st) => st.account);
  if (!connected) return <Line>{fw.connectFirst}</Line>;
  if (!account.value && account.status === 'failed') return <Line>{fw.marketsSilent}</Line>;
  if (!account.value) return <Line>{<span className={s.shimmer} />}</Line>;
  return empty ? <Line>{empty}</Line> : null;
}

// The actions' column holds four buttons (Guard, TP/SL, −50%, Close): it never squeezes the result beside it.
const POSITION_COLUMNS = 'minmax(150px, 1.3fr) repeat(6, minmax(84px, 1fr)) minmax(280px, auto)';
// Each step's tracks match the cells left at it: step 1 lets Entry and TP/SL go (6 left), step 2 Mark too (5 left).
const POSITION_FOLD = ['minmax(120px, 1.2fr) repeat(4, minmax(72px, 1fr)) minmax(260px, auto)', 'minmax(110px, 1fr) repeat(3, minmax(72px, 1fr)) minmax(260px, auto)'];

function Positions({ rows, compact }: { rows: readonly PositionRow[]; compact: boolean }) {
  const fw = useWords(FUT);
  const gate = useGate(rows.length ? '' : fw.noPositions);
  const form = useExchange((st) => st.protectForm);
  // The shelf's markets and the wallet's holdings, read once here for every row's floor.
  const shelf = useFloorShelf();
  const floorOf = useHeldFloors(shelf);
  // The last position closed in one tap leaves no row to say it under: its line stands with the empty table's.
  if (gate)
    return (
      <>
        {gate}
        <QuickLine scope="pos" />
      </>
    );
  // A phone's width holds no table of eight columns: each position is a card, as the exchanges' phone apps draw them.
  if (compact) {
    return (
      <div className={f.cards}>
        {rows.map((row) => (
          <PositionCard key={row.key} row={row} floor={floorOf(row.symbol, row.side)} />
        ))}
        {form ? <ProtectForm /> : null}
        <QuickLine scope="pos" />
        <OneTapLine />
      </div>
    );
  }
  return (
    <>
      <Table columns={POSITION_COLUMNS} fold={POSITION_FOLD} minWidth={960} label={fw.positions}>
        <TableHead>
          <Cell head>{fw.market}</Cell>
          <Cell head end>
            {fw.size}
          </Cell>
          <Cell head end fold={1}>
            {fw.entry}
          </Cell>
          <Cell head end fold={2}>
            {fw.mark}
          </Cell>
          <Cell head end>
            {fw.liquidation}
          </Cell>
          <Cell head end>
            {fw.pnl}
          </Cell>
          <Cell head end fold={1}>
            {fw.tpsl}
          </Cell>
          <Cell head />
        </TableHead>
        {rows.map((row) => (
          <PositionLine key={row.key} row={row} floor={floorOf(row.symbol, row.side)} />
        ))}
      </Table>
      {form ? <ProtectForm /> : null}
      <QuickLine scope="pos" />
      <OneTapLine />
    </>
  );
}

/** A position's figures and actions as both its table line and its phone card show them. */
function usePosition(row: PositionRow) {
  const connection = useWallet((st) => st.connection);
  const phase = useExchange((st) => st.phase);
  const read = useExchange((st) => st.account);
  const form = useExchange((st) => st.protectForm);
  const openProtect = useExchange((st) => st.openProtect);
  const act = useExchange((st) => st.act);
  const market = useExchange((st) => st.markets.value?.markets.find((entry) => symbolKey(entry.symbol) === symbolKey(row.symbol)) ?? null);
  const kind = accountKind(Boolean(connection), read, false);
  const tick = market ? tickUsd(market) : null;
  // One exit a position at a time: while one is on its way the row takes no second press.
  const flightKey = exitKey.position(row.key);
  const flight = useExchange((st) => st.flights[flightKey] ?? null);
  // With this device's key the exit goes from the row itself, whatever the ticket is doing; with the wallet it is the
  // ticket's Review, so it waits for the ticket to be free.
  const instant = useInstant();
  // The way out stands whatever the engine's stop says: a cut, a close, TP/SL and a cancel are never held.
  const can = Boolean(connection) && row.manageable && reducesFrom(kind) && flight === null && (instant || !BUSY.has(phase));
  const editing = form !== null && symbolKey(form.symbol) === symbolKey(row.symbol);
  const v1 = connection ? v1Of(connection.wallet) : false;
  // A cut and a close go with the person's own tolerance, the one the ticket holds.
  const slippageBps = useExchange((st) => st.draft.slippageBps);
  const half = connection ? halfBody(connection.address, market, row, v1, slippageBps) : null;
  const value = row.size !== null && row.mark !== null ? Math.abs(row.size) * row.mark : null;
  const pnlPercent = row.pnlUsd !== null && value !== null && row.leverage ? (row.pnlUsd / (value / row.leverage)) * 100 : null;
  // The Guard for the position: placed where it has no stop, moved where the liquidation has come to its stop.
  const guardOn = useGuard((st) => st.on);
  // Only from a whole view of the position's triggers: Phoenix replaces its TP/SL as one pair, and the TP is sent back.
  const accountValue = read.value;
  const fresh = read.value !== null && read.at !== null && Date.now() - read.at < ACCOUNT_STALE_MS;
  const whole = fresh && (heldOf(accountValue, market ? [market] : [], row.symbol)?.whole ?? false);
  const guard = guardOn && row.manageable && row.liquidation === 'read' ? positionGuard(row.side, row.entry, row.mark, row.liquidationUsd, row.sl, tick, whole) : ({ kind: 'none' } as const);
  const guardBody = connection && market && (guard.kind === 'set' || guard.kind === 'move') ? protectBody(connection.address, market, row.side, row.tp !== null ? tickText(row.tp, tick) : '', tickText(guard.price, tick), v1) : null;
  return {
    tick,
    places: lotPlaces(market?.baseLotsDecimals),
    can,
    editing,
    half,
    value,
    pnlPercent,
    protect: () => openProtect(editing ? null : { symbol: row.symbol, side: row.side, tp: plainPrice(row.tp), sl: plainPrice(row.sl) }),
    flight,
    // One press: with the key it is sent at once, at the tolerance the ticket holds; with the wallet it opens the Review.
    cut: () => connection && half && void act(connection, { kind: 'close', symbol: row.symbol }, half, flightKey),
    close: () => connection && void act(connection, { kind: 'close', symbol: row.symbol }, closeBody(connection.address, row.symbol, slippageBps, v1), flightKey),
    guard: guard.kind,
    placeGuard: () => {
      if (!connection || !guardBody || guardBody.kind !== 'protect' || !guardBody.sl) return;
      useGuard.getState().noteGuard({ symbol: row.symbol, sl: guardBody.sl });
      void act(connection, { kind: 'protect', symbol: row.symbol }, guardBody, flightKey);
    },
    guardReady: guardBody !== null,
  };
}

/**
 * A position's actions: its TP/SL, a cut by half, the close. While an exit sent in one tap is on its way the row says
 * where it is in their place — «Closing…», «Sent…» — and takes no second press.
 */
function PositionActions({ row, p }: { row: PositionRow; p: ReturnType<typeof usePosition> }) {
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  if (!row.manageable) return <span className={f.dim}>{w.isolated}</span>;
  if (p.flight)
    return (
      <span className={f.dim} role="status">
        {flightWord(p.flight, fw)}
      </span>
    );
  return (
    <>
      {p.guard === 'set' || p.guard === 'move' ? (
        <Quiet size="s" className={f.guardAct} disabled={!p.can || !p.guardReady} onClick={p.placeGuard}>
          {p.guard === 'move' ? fw.guardMove : fw.guardSet}
        </Quiet>
      ) : null}
      <Quiet size="s" aria-pressed={p.editing} disabled={!p.can} onClick={p.protect}>
        {w.tpsl}
      </Quiet>
      <Quiet size="s" disabled={!p.can || !p.half} onClick={p.cut}>
        {digits50(lang)}
      </Quiet>
      <Quiet size="s" disabled={!p.can} onClick={p.close}>
        {w.close}
      </Quiet>
    </>
  );
}

/** The phone's card of a position: the market and side, the result, the size, entry and liquidation, TP/SL, the actions. */
function PositionCard({ row, floor }: { row: PositionRow; floor: HeldFloor | null }) {
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  const p = usePosition(row);
  return (
    <div className={f.posCard}>
      <div className={f.posTop}>
        <span className={f.posName}>
          <b>{w.perp(row.symbol)}</b>
          <span className={f.side} data-side={row.side}>
            {row.side === 'long' ? fw.long : fw.short} {leverageText(row.leverage, lang)}
          </span>
        </span>
        <span className={f.pnl} data-tone={row.pnlUsd === null ? undefined : row.pnlUsd >= 0 ? 'up' : 'down'}>
          {dollars(row.pnlUsd, lang, true)}
          {p.pnlPercent !== null ? <span> {percentText(p.pnlPercent, lang, 1, true)}</span> : null}
        </span>
      </div>
      <dl className={f.posFacts}>
        <div>
          <dt>{fw.size}</dt>
          <dd>{`${amountText(row.size !== null ? Math.abs(row.size) : null, lang, p.places)} · ${dollars(p.value, lang)}`}</dd>
        </div>
        <div>
          <dt>{fw.entry}</dt>
          <dd>{perpPrice(row.entry, p.tick, lang)}</dd>
        </div>
        <div>
          <dt>{fw.liquidation}</dt>
          <dd className={f.down}>{row.liquidation === 'unread' || row.liquidationUsd === null ? '—' : perpPrice(row.liquidationUsd, p.tick, lang)}</dd>
        </div>
        <div>
          <dt>{fw.tpsl}</dt>
          <dd>{row.tp !== null || row.sl !== null ? `${row.tp !== null ? perpPrice(row.tp, p.tick, lang) : '—'} / ${row.sl !== null ? perpPrice(row.sl, p.tick, lang) : '—'}` : '—'}</dd>
        </div>
      </dl>
      <FloorHeld floor={floor} tick={p.tick} card />
      <div className={f.posActs}>
        <PositionActions row={row} p={p} />
      </div>
    </div>
  );
}

function PositionLine({ row, floor }: { row: PositionRow; floor: HeldFloor | null }) {
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  const p = usePosition(row);
  const { tick, value, pnlPercent, places } = p;
  return (
    <TableRow>
      <Cell href={futuresHref(row.symbol)}>
        <span className={f.posName}>
          <b>{w.perp(row.symbol)}</b>
          <span className={f.side} data-side={row.side}>
            {row.side === 'long' ? fw.long : fw.short} {leverageText(row.leverage, lang)}
          </span>
        </span>
      </Cell>
      <Cell end>
        {amountText(row.size !== null ? Math.abs(row.size) : null, lang, places)} <span className={f.dim}>{dollars(value, lang)}</span>
      </Cell>
      <Cell end fold={1}>
        {perpPrice(row.entry, tick, lang)}
      </Cell>
      <Cell end fold={2}>
        {perpPrice(row.mark, tick, lang)}
      </Cell>
      <Cell end tone={row.liquidationUsd !== null ? 'down' : 'dim'}>
        {row.liquidation === 'unread' || row.liquidationUsd === null ? '—' : perpPrice(row.liquidationUsd, tick, lang)}
        {row.liquidationAwayPercent !== null ? <span className={f.dim}> {percentText(row.liquidationAwayPercent, lang, 1)}</span> : null}
      </Cell>
      <Cell end tone={row.pnlUsd === null ? undefined : row.pnlUsd >= 0 ? 'up' : 'down'}>
        {dollars(row.pnlUsd, lang, true)}
        {pnlPercent !== null ? <span className={f.dimTone}> {percentText(pnlPercent, lang, 1, true)}</span> : null}
      </Cell>
      <Cell end fold={1} tone="dim">
        {row.tp !== null || row.sl !== null ? `${row.tp !== null ? perpPrice(row.tp, tick, lang) : '—'} / ${row.sl !== null ? perpPrice(row.sl, tick, lang) : '—'}` : '—'}
      </Cell>
      <Cell end className={u.act}>
        <FloorHeld floor={floor} tick={tick} />
        <PositionActions row={row} p={p} />
      </Cell>
    </TableRow>
  );
}

/** «−50%»: the cut by half, in the language's digits. */
const digits50 = (lang: ReturnType<typeof useLang>): string => percentText(-50, lang, 0);

/** A position's TP and SL set anew: two prices and the engine's Review on the ticket. */
function ProtectForm() {
  const form = useExchange((st) => st.protectForm)!;
  const setProtect = useExchange((st) => st.setProtect);
  const openProtect = useExchange((st) => st.openProtect);
  const review = useExchange((st) => st.review);
  const phase = useExchange((st) => st.phase);
  const market = useExchange((st) => st.markets.value?.markets.find((entry) => symbolKey(entry.symbol) === symbolKey(form.symbol)) ?? null);
  const connection = useWallet((st) => st.connection);
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  // Each leg on a share of the position: the whole of it unless the person picks a part.
  const [shares, setShares] = useState<Readonly<{ tp: number; sl: number }>>({ tp: DEFAULT_LEG_PERCENT, sl: DEFAULT_LEG_PERCENT });
  const issue = market ? protectIssue(form.side, market, form.tp, form.sl) : 'UNITS';
  const body = connection && market && issue === null ? protectBody(connection.address, market, form.side, form.tp, form.sl, v1Of(connection.wallet), shares) : null;
  const shareRow = (label: string, leg: 'tp' | 'sl') => (
    <div className={cx(s.shares, f.legShare)}>
      <span className={f.guardWord} aria-hidden="true">
        {label}
      </span>
      <Shares label={label} options={LEG_PERCENT_CHOICES.map((percent) => ({ id: String(percent), label: `${digits(String(percent), lang)}%` }))} value={String(shares[leg])} onPick={(id) => setShares((was) => ({ ...was, [leg]: Number(id) }))} />
    </div>
  );
  return (
    <div className={f.protect}>
      <p className={f.kicker}>{w.tpslOf(w.perp(form.symbol))}</p>
      <div className={f.pair}>
        <AmountField size="s" label={w.takeProfit} value={fieldText(form.tp)} onChange={(text) => setProtect({ tp: fieldValue(text) })} unit="USD" placeholder={w.none} />
        <AmountField size="s" label={w.stopLoss} value={fieldText(form.sl)} onChange={(text) => setProtect({ sl: fieldValue(text) })} unit="USD" placeholder={w.none} />
      </div>
      {shareRow(fw.tpShare, 'tp')}
      {shareRow(fw.slShare, 'sl')}
      {issue ? (
        <p className={s.note} data-tone="warn">
          {ISSUE_WORDS[issue]}
        </p>
      ) : null}
      <div className={f.moneyRow}>
        <Quiet size="s" onClick={() => openProtect(null)} disabled={BUSY.has(phase)}>
          {w.back}
        </Quiet>
        <Quiet
          size="s"
          disabled={!body || BUSY.has(phase)}
          onClick={() => {
            if (!connection || !body) return;
            useGuard.getState().noteGuard(null);
            void review(connection, { kind: 'protect', symbol: form.symbol }, body);
          }}
        >
          {w.reviewTpsl}
        </Quiet>
      </div>
    </div>
  );
}

const ORDER_COLUMNS = 'minmax(150px, 1.3fr) repeat(3, minmax(90px, 1fr)) minmax(96px, auto)';

function Orders({ rows, compact }: { rows: readonly OrderRow[]; compact: boolean }) {
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  const gate = useGate(rows.length ? '' : fw.noOrders);
  const connection = useWallet((st) => st.connection);
  const account = useExchange((st) => st.account);
  const phase = useExchange((st) => st.phase);
  const review = useExchange((st) => st.review);
  const act = useExchange((st) => st.act);
  const flights = useExchange((st) => st.flights);
  const instant = useInstant();
  const unitOf = useUnits();
  // The last order cancelled in one tap leaves no row to say it under: its line stands with the empty table's.
  if (gate || !connection)
    return (
      <>
        {gate}
        <QuickLine scope="ord" />
      </>
    );
  const kind = accountKind(true, account, false);
  const can = reducesFrom(kind) && !BUSY.has(phase);
  // A cancel with this device's key goes from its own row, whatever the ticket is doing.
  const canCancel = reducesFrom(kind) && (instant || !BUSY.has(phase));
  const v1 = v1Of(connection.wallet);
  const tickOf = (symbol: string) => unitOf(symbol).tick;
  const cancel = (row: OrderRow) => {
    const body = cancelBody(connection.address, row, v1);
    if (body) void act(connection, { kind: 'cancel', symbol: row.symbol, leg: row.leg }, body, exitKey.order(row.key));
  };
  /* One press cancels; while it is on its way the row says so in the button's place and takes no second press. */
  const cancelAct = (row: OrderRow) => {
    const flight = flights[exitKey.order(row.key)];
    return flight ? (
      <span className={f.dim} role="status">
        {flightWord(flight, fw)}
      </span>
    ) : (
      <Quiet size="s" disabled={!canCancel} onClick={() => cancel(row)}>
        {w.cancel}
      </Quiet>
    );
  };
  const what = (row: OrderRow) => `${row.leg ? (row.leg === 'tp' ? w.takeProfitLower : w.stopLossLower) : phoenixWord(w, row.type)}${row.reduceOnly ? ` · ${w.reduceOnly}` : ''}`;
  const all = (
    <div className={cx(f.moneyRow, f.under)}>
      {cancelAllMarkets(account.value).map((symbol) => (
        <Quiet key={symbol} size="s" disabled={!can} onClick={() => void review(connection, { kind: 'cancelAll', symbol }, cancelAllBody(connection.address, symbol, v1))}>
          {w.cancelAll(symbol)}
        </Quiet>
      ))}
    </div>
  );
  if (compact) {
    return (
      <div className={f.cards}>
        {rows.map((row) => (
          <div key={row.key} className={f.posCard}>
            <div className={f.posTop}>
              <span className={f.posName}>
                <b>{w.perp(row.symbol)}</b>
                <span className={f.side} data-side={row.side === 'buy' ? 'long' : 'short'}>
                  {row.side === 'buy' ? w.buy : w.sell}
                </span>
              </span>
              <span className={f.pnl}>{perpPrice(row.price, tickOf(row.symbol), lang)}</span>
            </div>
            <dl className={f.posFacts}>
              <div>
                <dt>{fw.size}</dt>
                <dd>{amountText(row.size, lang, unitOf(row.symbol).places)}</dd>
              </div>
              <div>
                <dt>{fw.status}</dt>
                <dd>{what(row)}</dd>
              </div>
            </dl>
            {row.cancel ? <div className={f.posActs}>{cancelAct(row)}</div> : null}
          </div>
        ))}
        {all}
        <QuickLine scope="ord" />
        <OneTapLine />
      </div>
    );
  }
  return (
    <>
      <Table columns={ORDER_COLUMNS} minWidth={640} label={fw.orders}>
        <TableHead>
          <Cell head>{fw.market}</Cell>
          <Cell head end>
            {fw.price}
          </Cell>
          <Cell head end>
            {fw.size}
          </Cell>
          <Cell head end>
            {fw.status}
          </Cell>
          <Cell head />
        </TableHead>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <Cell href={futuresHref(row.symbol)}>
              <span className={f.posName}>
                <b>{w.perp(row.symbol)}</b>
                <span className={f.side} data-side={row.side === 'buy' ? 'long' : 'short'}>
                  {row.side === 'buy' ? w.buy : w.sell}
                </span>
              </span>
            </Cell>
            <Cell end>{perpPrice(row.price, tickOf(row.symbol), lang)}</Cell>
            <Cell end>{amountText(row.size, lang, unitOf(row.symbol).places)}</Cell>
            <Cell end tone="dim">
              {what(row)}
            </Cell>
            <Cell end className={u.act}>
              {row.cancel ? cancelAct(row) : null}
            </Cell>
          </TableRow>
        ))}
      </Table>
      {all}
      <QuickLine scope="ord" />
      <OneTapLine />
    </>
  );
}

const PHOENIX_WORDS: Readonly<Record<string, TextKey<typeof EX>>> = {
  limit: 'typeLimit',
  market: 'typeMarket',
  postOnly: 'typePostOnly',
  post_only: 'typePostOnly',
  active: 'statusActive',
  open: 'statusOpen',
  filled: 'statusFilled',
  cancelled: 'statusCancelled',
  canceled: 'statusCancelled',
  expired: 'statusExpired',
  liquidation: 'liquidation',
  adl: 'adl',
  buy: 'buy',
  sell: 'sell',
  long: 'long',
  short: 'short',
  maker: 'maker',
  taker: 'taker',
};
const phoenixWord = (w: W, word: string): string => (Object.hasOwn(PHOENIX_WORDS, word) ? w[PHOENIX_WORDS[word]!] : word);

const KINDS: readonly { id: HistoryKind; label: TextKey<typeof EX> }[] = [
  { id: 'trades', label: 'fills' },
  { id: 'orders', label: 'orders' },
  { id: 'funding', label: 'funding' },
];

const HISTORY_COLUMNS = 'minmax(130px, 1fr) minmax(130px, 1.2fr) repeat(3, minmax(90px, 1fr))';

/** The wallet's own history on Phoenix: its fills with the result of each, its orders and what became of them, the funding. */
function History() {
  const w = useWords(EX);
  const fw = useWords(FUT);
  const lang = useLang();
  const gate = useGate('');
  const kind = useExchange((st) => st.historyKind);
  const setKind = useExchange((st) => st.setHistoryKind);
  const history = useExchange((st) => st.history);
  const unitOf = useUnits();
  if (gate) return gate;
  const value = history.value;
  const when = (at: number | null) => (at ? new Date(at).toLocaleString(lang === 'uk' ? 'uk-UA' : 'en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
  return (
    <>
      <div className={f.historyKinds}>
        <Shares label={fw.history} options={KINDS.map((entry) => ({ id: entry.id, label: w[entry.label] }))} value={kind} onPick={(id) => setKind(id)} />
      </div>
      {history.status === 'failed' && !value ? (
        <Line>{fw.marketsSilent}</Line>
      ) : !value || value.kind !== kind ? (
        <Line>{<span className={s.shimmer} />}</Line>
      ) : value.kind === 'trades' ? (
        value.value.trades.length === 0 ? (
          <Line>{w.noFills}</Line>
        ) : (
          <Table columns={HISTORY_COLUMNS} minWidth={640} label={w.fills}>
            <TableHead>
              <Cell head>{fw.time}</Cell>
              <Cell head>{fw.market}</Cell>
              <Cell head end>
                {fw.price}
              </Cell>
              <Cell head end>
                {fw.fee}
              </Cell>
              <Cell head end>
                {fw.pnl}
              </Cell>
            </TableHead>
            {value.value.trades.map((trade) => (
              <TableRow key={trade.id}>
                <Cell tone="dim">{when(trade.at)}</Cell>
                <Cell>
                  <span className={f.posName}>
                    <b>{w.perp(trade.symbol)}</b>
                    <span className={f.side} data-side={trade.kind === 'liquidation' || trade.kind === 'adl' ? 'danger' : trade.side === 'buy' ? 'long' : 'short'}>
                      {phoenixWord(w, trade.kind === 'liquidation' || trade.kind === 'adl' ? trade.kind : trade.side)} {amountText(trade.sizeUnits, lang, unitOf(trade.symbol).places)}
                    </span>
                  </span>
                </Cell>
                <Cell end>{perpPrice(trade.priceUsd, unitOf(trade.symbol).tick, lang)}</Cell>
                <Cell end tone="dim">
                  {dollars(trade.feeUsd, lang)}
                </Cell>
                <Cell end tone={trade.realizedPnlUsd === null || trade.realizedPnlUsd === 0 ? undefined : trade.realizedPnlUsd > 0 ? 'up' : 'down'}>
                  {trade.realizedPnlUsd === null || trade.realizedPnlUsd === 0 ? '' : dollars(trade.realizedPnlUsd, lang, true)}
                </Cell>
              </TableRow>
            ))}
          </Table>
        )
      ) : value.kind === 'orders' ? (
        value.value.orders.length === 0 ? (
          <Line>{w.noOrdersYet}</Line>
        ) : (
          <Table columns={HISTORY_COLUMNS} minWidth={640} label={w.orders}>
            <TableHead>
              <Cell head>{fw.time}</Cell>
              <Cell head>{fw.market}</Cell>
              <Cell head end>
                {fw.price}
              </Cell>
              <Cell head end>
                {fw.size}
              </Cell>
              <Cell head end>
                {fw.status}
              </Cell>
            </TableHead>
            {value.value.orders.map((order) => (
              <TableRow key={order.id}>
                <Cell tone="dim">{when(order.endedAt ?? order.placedAt)}</Cell>
                <Cell>
                  <span className={f.posName}>
                    <b>{w.perp(order.symbol)}</b>
                    <span className={f.side} data-side={order.side === 'buy' ? 'long' : 'short'}>
                      {phoenixWord(w, order.side)}
                    </span>
                  </span>
                </Cell>
                <Cell end>{perpPrice(order.priceUsd, unitOf(order.symbol).tick, lang)}</Cell>
                <Cell end>{`${amountText(order.filledUnits, lang, unitOf(order.symbol).places)} / ${amountText(order.sizeUnits, lang, unitOf(order.symbol).places)}`}</Cell>
                <Cell end tone="dim">
                  {phoenixWord(w, order.status)}
                </Cell>
              </TableRow>
            ))}
          </Table>
        )
      ) : value.value.events.length === 0 ? (
        <Line>{w.noFunding}</Line>
      ) : (
        <Table columns="minmax(130px, 1fr) minmax(130px, 1.2fr) repeat(2, minmax(90px, 1fr))" minWidth={560} label={w.funding}>
          <TableHead>
            <Cell head>{fw.time}</Cell>
            <Cell head>{fw.market}</Cell>
            <Cell head end>
              {fw.amount}
            </Cell>
            <Cell head end>
              {fw.rate}
            </Cell>
          </TableHead>
          {value.value.events.map((event, index) => (
            <TableRow key={`${event.at}:${event.symbol}:${index}`}>
              <Cell tone="dim">{when(event.at)}</Cell>
              <Cell>
                <b>{w.perp(event.symbol)}</b>
              </Cell>
              <Cell end tone={event.amountUsd >= 0 ? 'up' : 'down'}>
                {dollars(event.amountUsd, lang, true)}
              </Cell>
              <Cell end tone="dim">
                {event.ratePercent !== null ? percentText(event.ratePercent, lang, 4) : '—'}
              </Cell>
            </TableRow>
          ))}
        </Table>
      )}
    </>
  );
}
