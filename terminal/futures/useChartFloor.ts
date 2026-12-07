'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { PriceBasis } from '@ryntra/core/adapters';
import { positionRows } from '@/city/lib/exchange/account';
import { marketFacts } from '@/city/lib/exchange/markets';
import { currentMarket, useExchange } from '@/city/lib/exchange/store';
import { useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { tickUsd } from '@/lib/phoenix/market-data';
import type { ShelfSummary } from '@/lib/predictions/shelf/types';
import { useMarkets, usePositions } from '@/terminal/predict/useShelf';
import { chartLevels, endsOf, floorLines, heldFloor, keepOdds, levelsKey, oddsLevels, readOdds, type FloorPlanLine, type HeldFloor, type Holdings, type LevelFormat, type SaidLevel } from './chart-floor';
import { CHART_FLOOR } from './chart-floor-words';
import { perpPrice } from './figures';
import { endText } from './hedge/FloorPanel';
import { useFloor } from './hedge/floor-store';
import { deviceStorage, readFloors, type FloorMark } from './journal/notes';

export type { HeldFloor } from './chart-floor';

/** The clock the lines end by: a market's end takes its line away within this long. */
const TICK_MS = 30_000;

/** Now, on a slow beat: enough for a line to go once its market ends. */
export function useNow(every = TICK_MS): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(timer);
  }, [every]);
  return now;
}

/** The floor marks this device keeps for the wallet on screen, read again when a floor lands; the same marks keep their identity. */
export function useFloorMarks(now: number): readonly FloorMark[] {
  const wallet = useWallet((st) => st.connection?.address ?? null);
  const landed = useFloor((st) => st.stage === 'done');
  const [marks, setMarks] = useState<readonly FloorMark[]>([]);
  useEffect(() => {
    const next = wallet ? readFloors(deviceStorage(), wallet) : [];
    setMarks((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, [wallet, landed, now]);
  return marks;
}

/** What the chart and the positions read of the prediction shelf: the markets, whether that read is fresh, the wallet's holdings. */
export type FloorShelf = Readonly<{
  /** The markets as last read; their ends stand even when a later read did not come. */
  rows: readonly ShelfSummary[] | null;
  /** The last markets read came: their chances are today's, and may be shown. */
  fresh: boolean;
  /** The wallet's holdings from a fresh read; null when they are not known — then no floor is shown as held. */
  holdings: Holdings;
}>;

/** The shelf's markets and the wallet's holdings, read once by a screen part and handed to the hooks below. */
export function useFloorShelf(): FloorShelf {
  const wallet = useWallet((st) => st.connection?.address ?? null);
  const markets = useMarkets('');
  const held = usePositions(wallet);
  const rows = markets.value?.markets ?? null;
  const fresh = markets.status === 'ready' && !markets.stale;
  const value = held.value;
  const known = wallet !== null && held.status === 'ready' && !held.stale && value !== null && !value.down.includes('pm-amm');
  const holdings = useMemo(() => (known && value ? value.positions : null), [known, value]);
  return useMemo(() => ({ rows, fresh, holdings }), [rows, fresh, holdings]);
}

/** The same levels while they draw the same: a poll that changes nothing on the chart hands it the very same array. */
function useSteady(next: readonly SaidLevel[]): readonly SaidLevel[] {
  const kept = useRef<Readonly<{ key: string; levels: readonly SaidLevel[] }> | null>(null);
  const key = levelsKey(next);
  if (!kept.current || kept.current.key !== key) kept.current = { key, levels: next };
  return kept.current.levels;
}

export type ChartFloor = Readonly<{
  /** The levels over the candles, with the words each says; empty — the chart as it was. */
  levels: readonly SaidLevel[];
  /** The coin has open markets whose odds the chart can show: the «Odds» switch stands. */
  odds: boolean;
  oddsOn: boolean;
  setOddsOn: (on: boolean) => void;
}>;

/**
 * The prediction markets over the futures chart: the floor's dashed line while «With a floor» is on, the solid line of an
 * open perp's floor the wallet holds — each until its market ends — and, while «Odds» is on and the markets' read is
 * fresh, the day's chances on Ryntra's markets' lines. Prices and ends are written as the ticket writes them.
 */
export function useChartFloor(symbol: string | null, basis: PriceBasis, shelf: FloorShelf): ChartFloor {
  const lang = useLang();
  const w = useWords(CHART_FLOOR);
  const now = useNow();
  const { rows, fresh, holdings } = shelf;
  const ends = useMemo(() => endsOf(rows), [rows]);
  const marks = useFloorMarks(now);
  const account = useExchange((st) => st.account.value);
  const list = useExchange((st) => st.markets.value?.markets);
  const positions = useMemo(() => positionRows(account, list ?? []), [account, list]);
  const on = useFloor((st) => st.on);
  // The plan the ticket counts; in the Review the ticket's form is gone, and the plan under the signature keeps the line.
  const plan = useFloor((st) => st.plan ?? st.armed?.plan ?? null);
  const planLine: FloorPlanLine | null = useMemo(
    () => (on && plan ? { symbol: plan.symbol, line: plan.pick.line, endMs: plan.pick.endMs, event: plan.pick.event, market: plan.pick.market } : null),
    [on, plan],
  );

  const market = useExchange((st) => currentMarket(st));
  const mark = market ? marketFacts(market, null).mark : null;
  const tick = market ? tickUsd(market) : null;
  // The day's odds on this coin: on until the person turns them off on this device (read after the first paint).
  const [oddsOn, setOn] = useState(true);
  useEffect(() => setOn(readOdds(deviceStorage())), []);
  const setOddsOn = useCallback((on: boolean) => {
    setOn(on);
    keepOdds(deviceStorage(), on);
  }, []);
  // Chances from a read that did not come are old chances: none are shown until a fresh read.
  const odds = useMemo(() => (symbol && fresh ? oddsLevels(rows, symbol, mark, now) : []), [rows, fresh, symbol, mark, now]);
  const format = useMemo<LevelFormat>(() => ({ price: (value) => perpPrice(value, tick, lang), at: (endMs) => endText(endMs, lang, now) }), [tick, lang, now]);

  const next = useMemo(() => {
    if (!symbol) return [];
    const floors = floorLines({ symbol, plan: planLine, positions, marks, holdings, ends, nowMs: now });
    return chartLevels(floors, oddsOn ? odds : [], basis, w, format, lang);
  }, [symbol, planLine, positions, marks, holdings, ends, now, basis, w, format, lang, odds, oddsOn]);
  const levels = useSteady(next);

  return { levels, odds: odds.length > 0, oddsOn, setOddsOn };
}

/** The chart's trading layer, and the level rows the core draws in it as its direct children. */
const LAYER = '.ryntra-trade';
const LEVEL_ROW = '.ryntra-trade__row--level';
const LEVEL_TAG = '.ryntra-trade__level';

/**
 * The core draws a level as a dotted line with its name; these levels wear their own: the floor dashed or solid, the
 * odds quieter, each with its own words and a way to its market. The rows are found by their price, in order — the
 * floors first — and dressed again whenever the core draws its rows anew. The dressing watches the trading layer's own
 * rows only; the pane is watched just to find the layer again when the chart builds a new one.
 */
export function useLevelDress(pane: RefObject<HTMLElement | null>, levels: readonly SaidLevel[]): void {
  useEffect(() => {
    const root = pane.current;
    if (!root) return;
    const dress = (layer: Element) => {
      const queue = new Map<string, SaidLevel[]>();
      for (const level of levels) {
        const key = String(Number(level.price));
        queue.set(key, [...(queue.get(key) ?? []), level]);
      }
      for (const row of layer.querySelectorAll<HTMLElement>(`:scope > ${LEVEL_ROW}`)) {
        const level = queue.get(String(Number(row.dataset.price)))?.shift() ?? null;
        const tag = row.querySelector<HTMLElement>(LEVEL_TAG);
        if (!level || !tag) {
          if (row.dataset.chartLevel !== undefined) {
            delete row.dataset.chartLevel;
            delete row.dataset.chartId;
            if (tag) {
              delete tag.dataset.say;
              tag.removeAttribute('role');
              tag.removeAttribute('tabindex');
              tag.removeAttribute('aria-label');
            }
          }
          continue;
        }
        if (row.dataset.chartId === level.id && tag.dataset.say === level.say) continue;
        row.dataset.chartLevel = level.tone;
        row.dataset.chartId = level.id;
        tag.dataset.say = level.say;
        tag.setAttribute('role', 'link');
        tag.tabIndex = 0;
        tag.setAttribute('aria-label', level.say);
      }
    };
    let layer: Element | null = null;
    const rows = new MutationObserver(() => layer && dress(layer));
    const find = () => {
      const found = root.querySelector(LAYER);
      if (found === layer) return;
      rows.disconnect();
      layer = found;
      if (!layer) return;
      rows.observe(layer, { childList: true });
      dress(layer);
    };
    find();
    const layers = new MutationObserver(find);
    layers.observe(root, { childList: true, subtree: true });
    return () => {
      layers.disconnect();
      rows.disconnect();
    };
  }, [pane, levels]);
}

/** The level a click or a key on the chart landed on, if it is one of these. */
export function levelAt(target: EventTarget | null, levels: readonly SaidLevel[]): SaidLevel | null {
  const row = target instanceof Element ? target.closest<HTMLElement>(`${LEVEL_ROW}[data-chart-id]`) : null;
  return row ? (levels.find((one) => one.id === row.dataset.chartId) ?? null) : null;
}

/**
 * The open positions' floors: for a market and a side, the floor this device keeps whose paying side the wallet holds
 * now. `live` while its market is open; after the end only the way to its market stays, while the side is held.
 */
export function useHeldFloors(shelf: FloorShelf): (symbol: string, side: 'long' | 'short') => HeldFloor | null {
  const now = useNow();
  const ends = useMemo(() => endsOf(shelf.rows), [shelf.rows]);
  const marks = useFloorMarks(now);
  const holdings = shelf.holdings;
  return useCallback((symbol: string, side: 'long' | 'short') => heldFloor(symbol, side, marks, holdings, ends, now), [marks, holdings, ends, now]);
}
