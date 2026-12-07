'use client';

import { useCallback, useMemo, useRef } from 'react';
import type { ChartIntentDraft, Instrument, PriceBasis, TradingLayerState } from '@ryntra/core/adapters';
import { accountKind, orderRows, positionRows, reducesFrom } from '@/city/lib/exchange/account';
import { plainPrice } from '@/city/lib/exchange/format';
import { marketFacts, unitsOf } from '@/city/lib/exchange/markets';
import { BUSY, currentMarket, ticketView, useExchange } from '@/city/lib/exchange/store';
import { cancelBody, feeBpsOf, microOf, ticksOfText } from '@/city/lib/exchange/ticket';
import { useWallet } from '@/city/lib/trade/wallet';
import { lotUnits, symbolKey } from '@/lib/phoenix/market-data';
import { lotsFromUnits, tifOf } from '@/lib/phoenix/orders-model';
import { planScale, scaleTotalLotsForNotional } from '@/lib/phoenix/scale';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { chartTrading, decimalAt, ticketFieldOf, type ScaleLinePreview } from './chart-lines';
import { keyExits } from './delegate-key';
import { keyOpensFor, useDelegate } from './delegate-store';
import { exitKey } from './quick';

const v1Of = (wallet: string): boolean => {
  try {
    return walletSignsV1(wallet);
  } catch {
    return false;
  }
};

export type ChartTrading = Readonly<{
  trading: TradingLayerState | null;
  onIntent: (draft: ChartIntentDraft) => void;
  onDraftMove: (line: string, price: string) => void;
}>;

/**
 * The person's position, orders and the ticket's draft on the futures chart. A × on a resting line cancels it
 * exactly as the row's «Cancel» does — at once where this device's key signs, else through the ticket's Review; a drag
 * of the ticket's dashed line sets the ticket's limit price, take profit or stop loss.
 */
export function useChartTrading(instrument: Instrument | null, view: PriceBasis): ChartTrading {
  const connection = useWallet((st) => st.connection);
  const account = useExchange((st) => st.account);
  const marketsRead = useExchange((st) => st.markets);
  const markets = marketsRead.value?.markets;
  const symbol = useExchange((st) => st.symbol);
  const draft = useExchange((st) => st.draft);
  const owner = useExchange((st) => st.owner);
  const figures = useExchange((st) => st.figures);
  const maxFor = useExchange((st) => st.maxFor);
  const orderStates = useExchange((st) => st.orderStates);
  const flights = useExchange((st) => st.flights);
  const market = useExchange((st) => currentMarket(st));

  const positions = useMemo(() => positionRows(account.value, markets ?? []), [account.value, markets]);
  const orders = useMemo(() => orderRows(account.value), [account.value]);
  const keyOpens = useDelegate((st) => keyOpensFor(st, owner));
  const collateralStates = useExchange((st) => st.collateralStates);
  const lots = useMemo(() => ticketView({ symbol, markets: marketsRead, owner, draft, figures, maxFor, orderStates, collateralStates, keyOpens }).lots, [symbol, marketsRead, owner, draft, figures, maxFor, orderStates, collateralStates, keyOpens]);
  const lot = market ? lotUnits(market) : null;
  const draftSize = lots !== null && lot !== null && instrument ? decimalAt(Number(lots) * lot, instrument.lot) : null;
  const mark = market ? marketFacts(market, null).mark : null;
  const feeBps = market ? feeBpsOf(market, orderStates?.builderBps) : null;
  const cancelling = useMemo(() => new Set(orders.filter((row) => flights[exitKey.order(row.key)]).map((row) => row.key)), [orders, flights]);

  const bookRead = useExchange((st) => st.book.value);
  const scaleRungs = useMemo<readonly ScaleLinePreview[] | null>(() => {
    if (draft.type !== 'scale' || !market || !draft.side) return null;
    const units = unitsOf(market);
    if (!units) return null;
    const buys = (draft.side === 'long') !== draft.scaleReduceOnly;
    const round = buys ? 'floor' : 'ceil';
    const fromTicks = ticksOfText(draft.scaleFrom, units, round);
    const toTicks = ticksOfText(draft.scaleTo, units, round);
    if (fromTicks === null || toTicks === null) return null;
    const posRow = account.value?.positions?.find((entry) => entry.subaccount === 0 && symbolKey(entry.symbol) === symbolKey(market.symbol));
    const heldAbs =
      posRow && posRow.size !== null && Math.abs(posRow.size) > 0
        ? lotsFromUnits(Math.abs(posRow.size).toFixed(Math.max(0, units.baseLotsDecimals)), units.baseLotsDecimals)
        : null;
    const signedHeld = heldAbs !== null && posRow ? (posRow.side === 'long' ? heldAbs : -heldAbs) : 0n;
    const micro = draft.size.kind === 'usd' ? microOf(draft.size.text) : null;
    let totalLots: bigint | null;
    if (micro !== null) {
      totalLots = scaleTotalLotsForNotional(micro, fromTicks, toTicks, draft.scaleCount, draft.scaleShape, units);
    } else if (draft.scaleReduceOnly && draft.size.kind === 'share') {
      totalLots = heldAbs !== null && heldAbs > 0n && posRow?.side === draft.side ? (heldAbs * BigInt(Math.round(draft.size.percent))) / 100n : null;
    } else {
      totalLots = lots;
    }
    const book =
      bookRead && symbolKey(bookRead.symbol) === symbolKey(market.symbol)
        ? { bids: bookRead.bids.map((l) => ({ price: l.price, size: l.size })), asks: bookRead.asks.map((l) => ({ price: l.price, size: l.size })) }
        : null;
    const tif = tifOf('limit', draft.tif) as 'gtc' | 'post_only';
    const planned = planScale({
      side: draft.side,
      tif,
      shape: draft.scaleShape,
      reduceOnly: draft.scaleReduceOnly,
      fromTicks,
      toTicks,
      count: draft.scaleCount,
      totalLots,
      units,
      markUsd: market.markPrice,
      book,
      positionLots: signedHeld,
    });
    return planned.ok ? planned.rungs.map((r) => ({ priceUsd: r.priceUsd, sizeUnits: r.sizeUnits })) : null;
  }, [draft, market, lots, account.value, bookRead]);

  const scaleRungsRef = useRef<readonly ScaleLinePreview[] | null>(null);
  scaleRungsRef.current = scaleRungs;

  const showDraft = Boolean(connection) || draft.type === 'scale';
  const trading = useMemo(
    () =>
      instrument && symbol
        ? chartTrading({ instrument, view, symbol, positions, orders, draft: showDraft ? draft : null, draftSize, scaleRungs, mark, cancelling, feeBps })
        : null,
    [instrument, view, symbol, positions, orders, draft, showDraft, draftSize, scaleRungs, mark, cancelling, feeBps],
  );

  // The cancel reads the account, the wallet and the key as they are at the press, not as they were drawn.
  const onIntent = useCallback(
    (intent: ChartIntentDraft) => {
      if (intent.action !== 'cancel' && intent.action !== 'perp_cancel') return;
      const now = useExchange.getState();
      const wallet = useWallet.getState().connection;
      const target = typeof intent.params.target === 'string' ? intent.params.target : null;
      const row = target ? orderRows(now.account.value).find((one) => one.key === target) : null;
      if (!wallet || !row) return;
      const kind = accountKind(true, now.account, false);
      const keyed = useDelegate.getState();
      const quick = keyed.owner === wallet.address && keyed.key !== null && keyExits(keyed.status);
      // The same gate as the row's «Cancel»: a cancel by this device's key goes whatever the ticket is doing.
      if (!reducesFrom(kind) || (!quick && BUSY.has(now.phase))) return;
      const body = cancelBody(wallet.address, row, v1Of(wallet.wallet));
      if (body) void now.act(wallet, { kind: 'cancel', symbol: row.symbol, leg: row.leg }, body, exitKey.order(row.key));
    },
    [],
  );

  const onDraftMove = useCallback((line: string, price: string) => {
    const field = ticketFieldOf(line);
    if (field) {
      useExchange.getState().setDraft({ [field]: price });
      return;
    }
    const mid = /^ticket-scale-(\d+)$/.exec(line);
    if (mid) {
      const idx = Number(mid[1]);
      const cur = useExchange.getState().draft;
      const fromVal = Number(cur.scaleFrom.trim().replace(',', '.'));
      const toVal = Number(cur.scaleTo.trim().replace(',', '.'));
      const nextVal = Number(price.trim().replace(',', '.'));
      const rungs = scaleRungsRef.current;
      let oldVal: number | null = null;
      if (rungs && rungs.length >= 2 && idx > 0 && idx < rungs.length - 1) {
        oldVal = rungs[idx]!.priceUsd;
      } else {
        const count = Math.min(20, Math.max(2, Math.floor(cur.scaleCount || 2)));
        if (Number.isFinite(fromVal) && Number.isFinite(toVal) && idx > 0 && idx < count - 1) {
          oldVal = fromVal + ((toVal - fromVal) * idx) / (count - 1);
        }
      }
      if (oldVal !== null && Number.isFinite(fromVal) && Number.isFinite(toVal) && Number.isFinite(nextVal)) {
        const delta = nextVal - oldVal;
        if (fromVal + delta > 0 && toVal + delta > 0) {
          useExchange.getState().setDraft({
            scaleFrom: plainPrice(fromVal + delta),
            scaleTo: plainPrice(toVal + delta),
          });
        }
      }
    }
  }, []);

  return { trading, onIntent, onDraftMove };
}
