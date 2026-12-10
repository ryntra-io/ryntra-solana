'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { fieldText, fieldValue } from '@/city/lib/i18n/figures';
import { useLang } from '@/city/lib/i18n/lang';
import { startWallets, useWallet } from '@/city/lib/trade/wallet';
import {
  computeFundingEconomics,
  computePositionValuation,
  FUNDING_DEFAULTS,
  validateFundingTerms,
  type FundingExitTrigger,
  type FundingMode,
  type FundingOpportunity,
  type FundingRules,
  type TermsRefusal,
} from '@/lib/bots/funding/model';
import { connectOrPick } from '@/terminal/coin/parts';
import { WalletPick } from '@/terminal/coin/WalletPick';
import { dollars } from '@/terminal/futures/figures';
import { marketLogo } from '@/terminal/futures/market';
import { fundingElsewhere } from '@/terminal/futures/today/market-context';
import { useMarketContext } from '@/terminal/futures/today/useMarketContext';
import { useAskHere } from '@/terminal/shell/useAskHere';
import {
  Action,
  ActionBody,
  AmountField,
  Cell,
  Chip,
  CoinLogo,
  Info,
  Kick,
  Panel,
  PanelFoot,
  Quiet,
  Search,
  Shares,
  SourceCredit,
  Table,
  TableHead,
  TableRow,
  Tabs,
  Tile,
  Title,
  priceText,
  usdText,
} from '@/terminal/ui';
import { BotHead, HowInfo, MinePanel, Note } from '../parts';
import { modeFromQuery, useFundingBot, type EnrichedRow, type FundingOutcome } from './store';
import { FUNDING_BOT, type FundingWords } from './words';
import f from './funding.module.css';

type RadarFilter = 'all' | 'crypto' | 'equity' | 'worth';

const NOTIONAL_PRESETS = [50, 100, 250, 500] as const;
const LEVERAGE_PRESETS = [1, 2, 3, 5] as const;
const TERM_PRESETS = [3, 7, 14, 30] as const;

const RADAR_COLS = 'minmax(160px, 1.5fr) minmax(88px, 0.8fr) minmax(96px, 0.9fr) minmax(76px, 0.7fr) minmax(100px, 0.9fr) minmax(96px, auto)';
const RADAR_FOLD = [
  'minmax(150px, 1.4fr) minmax(84px, 0.8fr) minmax(92px, 0.9fr) minmax(72px, 0.7fr) minmax(92px, auto)',
  'minmax(140px, 1.2fr) minmax(80px, 0.8fr) minmax(88px, 0.9fr) minmax(92px, auto)',
] as const;

function parseNumber(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '').replace('−', '-').replace(',', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

function fmtSignedPct(value: number, lang: 'en' | 'uk', places = 1): string {
  const half = 0.5 * 10 ** -places;
  if (Math.abs(value) < half) return digits(`${(0).toFixed(places)}%`, lang);
  const sign = value > 0 ? '+' : '−';
  const body = Math.abs(value).toFixed(places);
  return digits(`${sign}${body}%`, lang);
}

function fmtBasisPct(bps: number, lang: 'en' | 'uk'): string {
  const pct = bps / 100;
  if (Math.abs(pct) < 0.005) return digits('0.00%', lang);
  const sign = pct > 0 ? '+' : '−';
  return digits(`${sign}${Math.abs(pct).toFixed(2)}%`, lang);
}

function fmtPctClean(pct: number, lang: 'en' | 'uk'): string {
  const rounded = Number(pct.toFixed(2));
  return digits(`${rounded}%`, lang);
}

/**
 * Formats 2× cost coverage ratio consistently: floors to 2 decimal places whenever `!worthTaking`
 * so a blocked ratio in `[1.95, 2.00)` NEVER rounds up to `2.0` / `2.00` and contradicts the gate.
 */
function fmtCoverage(ratio: number, worthTaking: boolean, lang: 'en' | 'uk'): string {
  const safe = Number.isFinite(ratio) ? Math.max(0, ratio) : 0;
  const shown = worthTaking ? safe : Math.floor(safe * 100) / 100;
  return digits(shown.toFixed(2), lang);
}

function signedToneClass(value: number): string {
  if (Math.abs(value) < 0.005) return f.numFlat;
  return value > 0 ? f.numUp : f.numDown;
}

function routeLabel(route: FundingOpportunity['spotRoute'], w: FundingWords): string {
  if (route === 'dflow-equities') return w.routeDflowEquities;
  if (route === 'dflow') return w.routeDflow;
  return w.routeJupiter;
}

function triggerCopy(reason: FundingExitTrigger | 'MANUAL' | 'UNWOUND', w: FundingWords): string {
  switch (reason) {
    case 'FUNDING_FLIPPED':
      return w.trigFunding;
    case 'BASIS_DIVERGED':
      return w.trigBasis;
    case 'MARGIN_LOW':
      return w.trigMargin;
    case 'TERM_EXPIRED':
      return w.trigTerm;
    case 'MANUAL':
      return w.trigManual;
    case 'UNWOUND':
      return w.trigUnwound;
  }
}

function unavailableChipText(reason: string | null, w: FundingWords): string {
  if (reason === 'FUNDING_UNKNOWN') return w.rateUnavailableChip;
  if (reason === 'MARKET_PAUSED') return w.marketPausedChip;
  return w.marketClosed;
}

function unavailableTitleText(reason: string | null, w: FundingWords): string {
  if (reason === 'FUNDING_UNKNOWN') return w.fundingUnknownTitle;
  if (reason === 'MARKET_PAUSED') return w.pausedTitle;
  return w.closedTitle;
}

function unavailableActionText(reason: string | null, w: FundingWords): string {
  if (reason === 'FUNDING_UNKNOWN') return w.actionRateUnavailable;
  if (reason === 'MARKET_PAUSED') return w.actionMarketPaused;
  return w.actionClosed;
}

function errorCodeCopy(code: string, w: FundingWords): string {
  if (!code) return '';
  if (code === 'UNREACHABLE') return w.errUnreachable;
  if (code === 'UNAUTHORIZED' || code === 'WALLET_MISMATCH') return w.errUnauthorized;
  if (code === 'NOTHING_WORTH_TAKING') return w.errNothingWorth;
  if (code === 'FUNDING_BOT_CLOSED' || code === 'ORDERS_CLOSED') return w.errBotClosed;
  if (code === 'DEPOSITS_CLOSED') return w.errDepositsClosed;
  if (code === 'SWAP_PAUSED') return w.errSwapPaused;
  if (code === 'PERP_CLOSE_FAILED') return w.errPerpCloseFailed;
  if (code === 'PHOENIX_UNAVAILABLE' || code.startsWith('PERP_')) return w.errPhoenixUnavailable;
  if (code === 'RPC_UNAVAILABLE') return w.errRpcUnavailable;
  if (code === 'TICKET_EXPIRED') return w.errTicketExpired;
  if (code === 'ALREADY_SUBMITTED') return w.errAlreadySubmitted;
  if (code === 'LEG1_FAILED') return w.errLeg1Failed;
  if (code === 'SPOT_NO_ROUTE' || code.startsWith('SPOT_')) return w.errSpotNoRoute;
  if (code === 'FUNDING_UNKNOWN') return w.errFundingUnknown;
  if (code === 'AMOUNT_LOW') return w.errAmountLow;
  if (code === 'ALREADY_CLOSED') return w.errAlreadyClosed;
  if (code === 'EXIT_SPOT_PENDING') return w.errExitSpotPending;
  if (code === 'LEG1_PENDING') return w.errLeg1Pending;
  if (code === 'LEG2_PENDING') return w.errLeg2Pending;
  if (code === 'MARKET_CLOSED' || code === 'MARKET_PAUSED' || code === 'MARKET_UNAVAILABLE') return w.errMarketClosed;
  if (code === 'ACCOUNT_OPEN_FAILED') return w.errAccountOpenFailed;
  return w.errGeneric;
}

function outcomeCopy(outcome: FundingOutcome | null, w: FundingWords): Readonly<{ text: string; warn: boolean }> | null {
  if (!outcome) return null;
  switch (outcome.kind) {
    case 'opened':
      return { text: w.noteOpened, warn: false };
    case 'shadowStarted':
      return { text: w.noteShadowStarted, warn: false };
    case 'closed':
      return { text: w.noteClosed, warn: false };
    case 'unwound':
      return { text: w.noteUnwound, warn: true };
    case 'unwindFailed':
      return { text: w.noteUnwindFailed, warn: true };
    case 'ambiguous1':
      return { text: w.noteAmbiguous1, warn: true };
    case 'ambiguous2':
      return { text: w.noteAmbiguous2, warn: true };
    case 'partialSpot':
      return { text: w.notePartialSpot, warn: true };
    case 'walletNo':
      return { text: w.noteWalletNo, warn: false };
    case 'byteRefused':
      return { text: w.noteByteRefused, warn: true };
    case 'insufficientUsdc':
      return { text: w.noteInsufficientUsdc, warn: true };
    case 'needAccount':
      return { text: w.noteNeedAccount, warn: false };
    case 'accountSettling':
      return { text: w.noteAccountSettling, warn: true };
    case 'alreadyFlat':
      return { text: w.noteAlreadyFlat, warn: false };
    case 'failed': {
      const text = errorCodeCopy(outcome.code, w);
      return text ? { text, warn: true } : null;
    }
  }
}

function refusalCopy(refusal: TermsRefusal | 'BOT_PAUSED' | null, maxLeverage: number, w: FundingWords, lang: 'en' | 'uk'): string | null {
  if (!refusal) return null;
  switch (refusal) {
    case 'BOT_PAUSED':
      return w.refusalBotPaused;
    case 'AMOUNT_LOW':
      return w.refusalAmount;
    case 'LEVERAGE_BAD':
      return w.refusalLeverage(digits(String(maxLeverage), lang));
    case 'TERM_BAD':
      return w.refusalTerm;
    case 'BASIS_BAD':
      return w.refusalBasis;
    case 'MARGIN_FLOOR_BAD':
      return w.refusalMargin;
    case 'FUNDING_FLOOR_BAD':
      return w.refusalFundingFloor;
    case 'SLIPPAGE_BAD':
      return w.refusalSlippage;
    case 'BAD_SYMBOL':
      return w.pickMarket;
  }
}

function formatRemaining(ms: number | null, w: FundingWords, lang: 'en' | 'uk'): string {
  if (ms === null) return '—';
  if (ms <= 0) return w.ended;
  const totalMins = Math.floor(ms / 60_000);
  if (totalMins < 60) return w.minsLeft(digits(String(Math.max(1, totalMins)), lang));
  const totalHours = Math.floor(totalMins / 60);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return w.hoursLeft(digits(String(days), lang), digits(String(hours), lang));
}

/** Five minutes: the context is read again at most this often for one market. */
const CONTEXT_ROUND_MS = 5 * 60_000;

/**
 * The same market's funding on the other exchanges, by CoinGecko: one quiet line under the pair with its credit. Its
 * height is held while it reads; nothing came — the line stays empty, never an error.
 */
function Elsewhere({ symbol }: { symbol: string }) {
  const w = useWords(FUNDING_BOT);
  const lang = useLang();
  const round = useMemo(() => Math.floor(Date.now() / CONTEXT_ROUND_MS), []);
  const symbols = useMemo(() => [symbol], [symbol]);
  const around = useMarketContext(round, symbols);
  const context = around.of(symbol);
  const funding = context ? fundingElsewhere(context) : null;
  return (
    <div className={f.elsewhere} data-funding-elsewhere={funding ? 'shown' : around.status}>
      <span>{funding ? digits(w.elsewhere(`${funding.approximate ? '≈' : ''}${fmtSignedPct(funding.median, lang)}`, String(funding.venues)), lang) : ''}</span>
      <SourceCredit shown={funding !== null} />
    </div>
  );
}

export function FundingBot() {
  return (
    <Suspense fallback={null}>
      <FundingBotInner />
    </Suspense>
  );
}

/**
 * Two-leg Solana Funding Bot studio:
 * - Left: one cut-corner action panel for mode (Live / Shadow), market summary, strict 2×
 *   cost coverage check («Nothing worth taking right now» when unmet, explicit closed state
 *   when market is closed), user-chosen amount, full leverage up to market max, term,
 *   collapsible exit rules, and one amber action pinned cleanly in PanelFoot.
 * - Right: searchable live Phoenix + spot funding radar (all matched Crypto + Stocks pairs
 *   via DFlow / DFlow Equities / Jupiter) and Live & Shadow positions with 1-click Exit / Unwind.
 */
function FundingBotInner() {
  const w = useWords(FUNDING_BOT);
  const lang = useLang();
  const searchParams = useSearchParams();
  const connection = useWallet((st) => st.connection);
  const connecting = useWallet((st) => st.connecting);
  const owner = connection?.address ?? null;

  const snapshot = useFundingBot((st) => st.snapshot);
  const botOpen = useFundingBot((st) => st.botOpen);
  const loadingOpp = useFundingBot((st) => st.loadingOpp);
  const oppError = useFundingBot((st) => st.oppError);
  const serverRows = useFundingBot((st) => (owner && st.owner === owner ? st.serverRows : null));
  const localShadows = useFundingBot((st) => st.localShadows);
  const posRead = useFundingBot((st) => (!owner ? 'idle' : st.owner === owner ? st.posRead : 'reading'));
  const busy = useFundingBot((st) => st.busy);
  const exitingId = useFundingBot((st) => st.exitingId);
  const outcome = useFundingBot((st) => (st.owner === owner ? st.outcome : null));
  const exitOutcome = useFundingBot((st) => (st.owner === owner ? st.exitOutcome : null));

  const [picking, setPicking] = useState(false);
  const [mode, setMode] = useState<FundingMode>('live');
  const [filter, setFilter] = useState<RadarFilter>('all');
  const [search, setSearch] = useState('');
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [nowMs, setNowMs] = useState<number | null>(null);

  const [notionalText, setNotionalText] = useState(String(FUNDING_DEFAULTS.notionalUsd));
  const [leverageText, setLeverageText] = useState(String(FUNDING_DEFAULTS.leverage));
  const [termDaysText, setTermDaysText] = useState(String(FUNDING_DEFAULTS.termDays));
  const [fundingFloorText, setFundingFloorText] = useState(String(FUNDING_DEFAULTS.fundingFloorAnnualPct));
  const [maxBasisPctText, setMaxBasisPctText] = useState(String(FUNDING_DEFAULTS.maxBasisBps / 100));
  const [marginFloorText, setMarginFloorText] = useState(String(FUNDING_DEFAULTS.minMarginBufferPct));
  const [slippagePctText, setSlippagePctText] = useState(String(FUNDING_DEFAULTS.slippageBps / 100));

  const positionsRef = useRef<HTMLDivElement>(null);
  const scrolledExitRef = useRef<string | null>(null);
  const exitParam = searchParams.get('exit');

  useEffect(() => startWallets(), []);
  useEffect(() => {
    useFundingBot.getState().hydrateLocal();
    setNowMs(Date.now());
    const tick = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => {
      window.clearInterval(tick);
      useFundingBot.getState().clearOutcome();
    };
  }, []);

  // Automatically close wallet picker once a wallet connects.
  useEffect(() => {
    if (connection) setPicking(false);
  }, [connection]);

  // React live to URL query params (?symbol=, ?amount=, ?mode=, ?exit=).
  useEffect(() => {
    const qSym = searchParams.get('symbol');
    const qAmt = searchParams.get('amount');
    const qMode = searchParams.get('mode');
    if (qSym && /^[A-Za-z0-9]{1,20}$/.test(qSym)) setSelectedSymbol(qSym.toUpperCase());
    if (qAmt && /^\d+(?:\.\d+)?$/.test(qAmt) && Number(qAmt) >= 1) setNotionalText(qAmt);
    if (qMode) setMode(modeFromQuery(qMode));
  }, [searchParams]);

  useAskHere((ask) => {
    if (ask.intent?.kind === 'stop' && ask.intent.who === 'funding') {
      positionsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (ask.intent?.kind !== 'funding') return;
    if (ask.intent.symbol && /^[A-Za-z0-9]{1,20}$/.test(ask.intent.symbol)) {
      setSelectedSymbol(ask.intent.symbol.toUpperCase());
    }
    if (ask.intent.usd && /^\d+(?:\.\d+)?$/.test(ask.intent.usd) && Number(ask.intent.usd) >= 1) {
      setNotionalText(ask.intent.usd);
    }
    setMode(ask.intent.shadow ? 'shadow' : 'live');
  });

  useEffect(() => {
    void useFundingBot.getState().loadPositions(owner);
  }, [owner]);

  const parsedNotional = parseNumber(notionalText);
  const effectiveNotional = parsedNotional !== null && parsedNotional >= 1 ? parsedNotional : FUNDING_DEFAULTS.notionalUsd;
  const parsedLeverage = parseNumber(leverageText);
  const effectiveLeverage = parsedLeverage !== null && parsedLeverage >= 1 ? parsedLeverage : FUNDING_DEFAULTS.leverage;
  const parsedTerm = parseNumber(termDaysText);
  const effectiveTerm = parsedTerm !== null && Number.isInteger(parsedTerm) && parsedTerm >= 1 ? parsedTerm : FUNDING_DEFAULTS.termDays;

  // Fetch live opportunities on mount & debounced when notional/leverage/term change.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void useFundingBot.getState().loadOpportunities({
        notionalUsd: effectiveNotional,
        leverage: effectiveLeverage,
        termDays: effectiveTerm,
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [effectiveNotional, effectiveLeverage, effectiveTerm]);

  // Periodic live refresh every 45 seconds.
  useEffect(() => {
    const interval = window.setInterval(() => {
      void useFundingBot.getState().loadOpportunities({
        notionalUsd: effectiveNotional,
        leverage: effectiveLeverage,
        termDays: effectiveTerm,
      });
    }, 45_000);
    return () => window.clearInterval(interval);
  }, [effectiveNotional, effectiveLeverage, effectiveTerm]);

  const opportunities = useMemo(() => snapshot?.opportunities ?? [], [snapshot]);
  const oppMap = useMemo(() => new Map(opportunities.map((o) => [o.symbol.toUpperCase(), o])), [opportunities]);

  const selected = useMemo<FundingOpportunity | null>(() => {
    if (!opportunities.length) return null;
    if (selectedSymbol) {
      const target = selectedSymbol.toUpperCase();
      const hit = opportunities.find((o) => o.symbol.toUpperCase() === target || o.spotSymbol.toUpperCase() === target);
      if (hit) return hit;
    }
    return opportunities[0] ?? null;
  }, [opportunities, selectedSymbol]);

  const maxLev = selected?.maxLeverage ?? 20;
  const previewLeverage = Math.min(effectiveLeverage, maxLev);

  // Instant client-side economics recomputation while typing so UI responds with zero lag.
  const liveEconomics = useMemo(() => {
    if (!selected) return null;
    return computeFundingEconomics({
      notionalUsd: effectiveNotional,
      leverage: previewLeverage,
      termDays: effectiveTerm,
      fundingAnnualPct: selected.fundingAnnualPct,
      perpMarkUsd: selected.perpMarkUsd,
      spotPriceUsd: selected.spotPriceUsd,
      spotPerPerpUnit: selected.spotPerPerpUnit,
      perpTakerRate: selected.takerRate,
      builderBps: selected.builderBps,
      perpImpactBps: selected.perpImpactBps,
      spotFeeBps: selected.spotFeeBps,
      spotImpactBps: selected.spotImpactBps,
      maintenanceRatio: selected.maintenanceRatio,
    });
  }, [selected, effectiveNotional, previewLeverage, effectiveTerm]);

  const parsedFundingFloor = parseNumber(fundingFloorText);
  const parsedMaxBasisPct = parseNumber(maxBasisPctText);
  const parsedMarginFloor = parseNumber(marginFloorText);
  const parsedSlippagePct = parseNumber(slippagePctText);

  const rules: FundingRules | null = useMemo(() => {
    if (
      parsedFundingFloor === null ||
      parsedMaxBasisPct === null ||
      parsedMarginFloor === null ||
      parsedSlippagePct === null
    ) {
      return null;
    }
    const maxBasisBps = Math.round(parsedMaxBasisPct * 100);
    const slippageBps = Math.round(parsedSlippagePct * 100);
    return {
      fundingFloorAnnualPct: parsedFundingFloor,
      maxBasisBps,
      minMarginBufferPct: parsedMarginFloor,
      slippageBps,
    };
  }, [parsedFundingFloor, parsedMaxBasisPct, parsedMarginFloor, parsedSlippagePct]);

  const activeRefusal: TermsRefusal | 'BOT_PAUSED' | null = useMemo(() => {
    if (mode === 'live' && !botOpen) return 'BOT_PAUSED';
    if (!selected) return null;
    if (parsedNotional === null) return 'AMOUNT_LOW';
    if (parsedLeverage === null) return 'LEVERAGE_BAD';
    if (parsedTerm === null) return 'TERM_BAD';
    if (parsedFundingFloor === null) return 'FUNDING_FLOOR_BAD';
    if (parsedMaxBasisPct === null) return 'BASIS_BAD';
    if (parsedMarginFloor === null) return 'MARGIN_FLOOR_BAD';
    if (parsedSlippagePct === null) return 'SLIPPAGE_BAD';
    if (!rules) return 'FUNDING_FLOOR_BAD';
    return validateFundingTerms(
      {
        symbol: selected.symbol,
        notionalUsd: parsedNotional,
        leverage: parsedLeverage,
        termDays: parsedTerm,
        rules,
      },
      selected.maxLeverage,
    );
  }, [
    mode,
    botOpen,
    selected,
    parsedNotional,
    parsedLeverage,
    parsedTerm,
    parsedFundingFloor,
    parsedMaxBasisPct,
    parsedMarginFloor,
    parsedSlippagePct,
    rules,
  ]);

  const termsValid = activeRefusal === null && selected !== null && rules !== null;
  const marketOpen = Boolean(selected?.tradableNow);
  const worthTaking = Boolean(marketOpen && liveEconomics?.worthTaking);

  const filteredOpps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return opportunities.filter((o) => {
      if (filter === 'crypto' && o.assetClass !== 'crypto') return false;
      if (filter === 'equity' && o.assetClass !== 'equity') return false;
      if (filter === 'worth' && !(o.tradableNow && o.economics.worthTaking)) return false;
      if (q && !o.symbol.toLowerCase().includes(q) && !o.spotSymbol.toLowerCase().includes(q) && !o.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [opportunities, filter, search]);

  // Merge server rows (for proven wallet) + local browser shadows (with live valuation).
  const combinedPositions = useMemo<readonly Readonly<{ row: EnrichedRow; isLocal: boolean }>[]>(() => {
    const valuationTs = nowMs !== null ? Math.max(snapshot?.observedAt ?? 0, nowMs) : (snapshot?.observedAt ?? 0);
    const items: Array<{ row: EnrichedRow; isLocal: boolean }> = [];
    for (const row of serverRows ?? []) {
      items.push({ row, isLocal: false });
    }
    for (const pos of localShadows) {
      const opp = oppMap.get(pos.symbol.toUpperCase());
      const valuation =
        pos.status !== 'closed' && opp && valuationTs > 0
          ? computePositionValuation(pos, { perpMarkUsd: opp.perpMarkUsd, spotPriceUsd: opp.spotPriceUsd, fundingAnnualPct: opp.fundingAnnualPct }, valuationTs, opp.maintenanceRatio)
          : null;
      items.push({ row: { position: pos, valuation }, isLocal: true });
    }
    return items.sort((a, b) => {
      const aOpen = a.row.position.status !== 'closed' ? 1 : 0;
      const bOpen = b.row.position.status !== 'closed' ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      return b.row.position.openedAt - a.row.position.openedAt;
    });
  }, [serverRows, localShadows, oppMap, snapshot?.observedAt, nowMs]);

  // Smooth-scroll to target position when arriving via alert deep-link `?exit=<positionId>`.
  useEffect(() => {
    if (!exitParam || scrolledExitRef.current === exitParam) return;
    const card = positionsRef.current?.querySelector<HTMLElement>(`[data-pos-id="${CSS.escape(exitParam)}"]`);
    if (card) {
      scrolledExitRef.current = exitParam;
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (posRead === 'locked' && positionsRef.current) {
      positionsRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [exitParam, combinedPositions, posRead]);

  const activeCount = combinedPositions.filter((item) => item.row.position.status !== 'closed').length;
  const note = outcomeCopy(outcome, w);
  const exitNote = outcomeCopy(exitOutcome, w);
  const refusalMessage = refusalCopy(activeRefusal, maxLev, w, lang);
  const entryBusy = busy === 'review' || busy === 'sign' || busy === 'relay' || busy === 'shadow';

  const handleAction = () => {
    if (!selected || !rules || !termsValid || !worthTaking || busy) return;
    if (mode === 'shadow') {
      void useFundingBot.getState().startShadow({
        who: connection ? { wallet: connection.wallet, owner: connection.address } : null,
        opp: selected,
        notionalUsd: parsedNotional!,
        leverage: parsedLeverage!,
        termDays: parsedTerm!,
        rules,
      });
      return;
    }
    if (!connection) {
      connectOrPick(() => setPicking(true));
      return;
    }
    void useFundingBot.getState().enterLive({
      who: { wallet: connection.wallet, owner: connection.address },
      symbol: selected.symbol,
      notionalUsd: parsedNotional!,
      leverage: parsedLeverage!,
      termDays: parsedTerm!,
      rules,
    });
  };

  const actionLabel =
    busy === 'review'
      ? w.actionBusyReview
      : busy === 'sign'
        ? w.actionBusySign
        : busy === 'relay'
          ? w.actionBusyRelay
          : mode === 'live' && !botOpen
            ? w.actionPaused
            : selected && !marketOpen
              ? unavailableActionText(selected.unavailableReason, w)
              : !worthTaking
                ? w.actionBlocked
                : mode === 'shadow'
                  ? w.actionShadow
                  : !connection
                    ? w.actionConnect
                    : w.actionLive;

  const actionDisabled =
    busy !== null ||
    Boolean(connecting) ||
    !selected ||
    !termsValid ||
    !worthTaking ||
    (mode === 'live' && !botOpen);

  const rulesSummaryText = useMemo(() => {
    const fl = parseNumber(fundingFloorText);
    const bs = parseNumber(maxBasisPctText);
    const mg = parseNumber(marginFloorText);
    const sl = parseNumber(slippagePctText);
    const parts = [
      fl !== null ? `≤ ${digits(fl < 0 ? `−${Math.abs(fl)}%` : `${fl}%`, lang)}` : '—',
      bs !== null ? fmtPctClean(bs, lang) : '—',
      mg !== null ? fmtPctClean(mg, lang) : '—',
      sl !== null ? fmtPctClean(sl, lang) : '—',
    ];
    return parts.join(' · ');
  }, [fundingFloorText, maxBasisPctText, marginFloorText, slippagePctText, lang]);

  const gateState: 'worth' | 'skip' | 'closed' = !selected?.tradableNow ? 'closed' : worthTaking ? 'worth' : 'skip';

  const leftTicket = (
    <div data-funding-ticket="">
      <Panel tone="hi" pad="l" gap={12} edge>
        <BotHead
          id="funding"
          kick={w.kick}
          info={<HowInfo lines={[w.howLeg1, w.howUnwind, w.howGate, w.howEquities, w.howShadow, w.howKeys]} />}
        />

        {picking && !connection ? (
          <WalletPick onBack={() => setPicking(false)} />
        ) : (
          <>
            <Tabs<FundingMode>
              fill
              label={w.modeLabel}
              value={mode}
              onChange={(next) => {
                useFundingBot.getState().clearOutcome();
                setMode(next);
              }}
              items={[
                { id: 'live', label: w.modeLive },
                { id: 'shadow', label: w.modeShadow },
              ]}
            />
            {mode === 'shadow' ? <p className={f.shadowHint}>{w.modeShadowHint}</p> : null}

            {selected ? (
              <div className={f.pairBar} data-funding-selected={selected.symbol}>
                <div className={f.pairLead}>
                  <CoinLogo src={selected.spotIcon ?? marketLogo(selected.symbol)} symbol={selected.symbol} size="m" />
                  <div className={f.pairNames}>
                    <span className={f.pairTitle}>
                      {selected.symbol} · {selected.spotSymbol}
                    </span>
                    <span className={f.pairSub}>
                      {priceText(selected.perpMarkUsd, lang)} · {routeLabel(selected.spotRoute, w)}
                      {selected.spotIssuer ? ` · ${selected.spotIssuer}` : ''}
                    </span>
                  </div>
                </div>
                <div className={f.pairMeta}>
                  {selected.fundingAnnualPct !== null ? (
                    <Chip tone={selected.fundingAnnualPct > 0 ? 'ok' : 'warn'}>
                      {w.fundingChip(fmtSignedPct(selected.fundingAnnualPct, lang))}
                    </Chip>
                  ) : null}
                  <Chip>{fmtBasisPct(selected.basisBps, lang)}</Chip>
                </div>
              </div>
            ) : (
              <p className={f.emptyLine}>{loadingOpp ? w.loadingRadar : w.pickMarket}</p>
            )}
            {selected ? <Elsewhere symbol={selected.symbol} /> : null}

            {selected && liveEconomics ? (
              <div className={f.gateBox} data-state={gateState} data-funding-gate={gateState}>
                <div className={f.gateHead}>
                  <span className={f.gateTitle}>
                    {!selected.tradableNow ? unavailableTitleText(selected.unavailableReason, w) : worthTaking ? w.worthTitle : w.nothingTitle}
                  </span>
                  {!selected.tradableNow ? (
                    <Chip tone="warn">{unavailableChipText(selected.unavailableReason, w)}</Chip>
                  ) : (
                    <Chip tone={worthTaking ? 'ok' : 'warn'}>
                      {w.covUnit(fmtCoverage(liveEconomics.coverageRatio, worthTaking, lang))}
                    </Chip>
                  )}
                </div>
                <p className={f.gateLine}>
                  {!selected.tradableNow
                    ? selected.unavailableReason === 'MARKET_PAUSED'
                      ? w.pausedLine
                      : selected.unavailableReason === 'FUNDING_UNKNOWN'
                        ? w.fundingUnknownLine
                        : w.closedLine
                    : selected.fundingAnnualPct === null || selected.fundingAnnualPct <= 0
                      ? w.nothingNegative
                      : worthTaking
                        ? w.worthLine(
                            dollars(liveEconomics.expectedFundingUsd, lang, true),
                            dollars(liveEconomics.roundTripCostUsd, lang),
                            fmtCoverage(liveEconomics.coverageRatio, true, lang),
                          )
                        : w.nothingLine(
                            dollars(liveEconomics.expectedFundingUsd, lang, true),
                            dollars(liveEconomics.roundTripCostUsd, lang),
                            fmtCoverage(liveEconomics.coverageRatio, false, lang),
                          )}
                </p>
              </div>
            ) : null}

            {liveEconomics ? (
              <div className={f.tilesGrid}>
                <Tile
                  label={w.statFunding}
                  value={selected?.fundingAnnualPct === null ? '—' : dollars(liveEconomics.expectedFundingUsd, lang, true)}
                  tone={
                    selected?.fundingAnnualPct === null || Math.abs(liveEconomics.expectedFundingUsd) < 0.005
                      ? undefined
                      : liveEconomics.expectedFundingUsd > 0
                        ? 'up'
                        : 'down'
                  }
                />
                <Tile label={w.statCost} value={dollars(liveEconomics.roundTripCostUsd, lang)} />
                <Tile label={w.statCapital} value={dollars(liveEconomics.totalCapitalUsd, lang)} />
                <Tile
                  label={w.statMargin}
                  value={
                    liveEconomics.estMarginBufferPct !== null
                      ? digits(`${liveEconomics.estMarginBufferPct.toFixed(1)}%`, lang)
                      : '—'
                  }
                />
              </div>
            ) : null}

            <div className={f.fieldGroup}>
              <AmountField
                label={w.notionalLabel}
                value={fieldText(notionalText, lang)}
                onChange={(text) => setNotionalText(fieldValue(text, lang))}
                unit="USDC"
                size="s"
              />
              <Shares
                label={w.notionalLabel}
                value={
                  parsedNotional !== null && NOTIONAL_PRESETS.includes(parsedNotional as (typeof NOTIONAL_PRESETS)[number])
                    ? String(parsedNotional)
                    : null
                }
                options={NOTIONAL_PRESETS.map((n) => ({ id: String(n), label: usdText(n, lang) }))}
                onPick={(id) => setNotionalText(id)}
              />
            </div>

            <div className={f.fieldGroup}>
              <div className={f.fieldHead}>
                <Kick>
                  {w.leverageLabel} · {w.leverageMax(digits(String(maxLev), lang))}
                </Kick>
                {liveEconomics?.estLiquidationUsd ? (
                  <span className={f.posRuleLine}>
                    {w.statLiq}: {priceText(liveEconomics.estLiquidationUsd, lang)}
                  </span>
                ) : null}
              </div>
              <div className={f.fieldRow}>
                <Shares
                  label={w.leverageLabel}
                  value={
                    parsedLeverage !== null && LEVERAGE_PRESETS.includes(parsedLeverage as (typeof LEVERAGE_PRESETS)[number])
                      ? String(parsedLeverage)
                      : null
                  }
                  options={LEVERAGE_PRESETS.filter((lev) => lev <= maxLev).map((lev) => ({
                    id: String(lev),
                    label: w.levUnit(digits(String(lev), lang)),
                  }))}
                  onPick={(id) => setLeverageText(id)}
                />
                <AmountField
                  size="inline"
                  label={w.leverageCustom}
                  unit="×"
                  value={fieldText(leverageText, lang)}
                  onChange={(text) => setLeverageText(fieldValue(text, lang))}
                />
              </div>
            </div>

            <div className={f.fieldGroup}>
              <Kick>{w.termLabel}</Kick>
              <div className={f.fieldRow}>
                <Shares
                  label={w.termLabel}
                  value={
                    parsedTerm !== null && TERM_PRESETS.includes(parsedTerm as (typeof TERM_PRESETS)[number])
                      ? String(parsedTerm)
                      : null
                  }
                  options={TERM_PRESETS.map((d) => ({ id: String(d), label: w.daysUnit(digits(String(d), lang)) }))}
                  onPick={(id) => setTermDaysText(id)}
                />
                <AmountField
                  size="inline"
                  whole
                  label={w.customDays}
                  unit={w.customDays}
                  value={termDaysText}
                  onChange={(text) => setTermDaysText(text.replace(/[^\d]/g, ''))}
                />
              </div>
            </div>

            <div className={f.rulesBox}>
              <div className={f.rulesHead}>
                <div className={f.rulesHeadLeft}>
                  <Kick>{w.rulesTitle}</Kick>
                  <Info label={w.rulesTitle}>{w.rulesInfo}</Info>
                </div>
                <div className={f.rulesHeadRight}>
                  <span className={f.rulesSummary}>{rulesSummaryText}</span>
                  <Quiet
                    size="s"
                    aria-expanded={rulesOpen}
                    onClick={() => setRulesOpen((was) => !was)}
                    data-funding-rules-toggle=""
                  >
                    {rulesOpen ? w.rulesHide : w.rulesShow}
                  </Quiet>
                </div>
              </div>

              {rulesOpen ? (
                <div className={f.rulesGrid}>
                  <AmountField
                    size="s"
                    signed
                    label={w.ruleFundingFloor}
                    value={fieldText(fundingFloorText, lang)}
                    onChange={(text) => setFundingFloorText(fieldValue(text, lang))}
                  />
                  <AmountField
                    size="s"
                    label={w.ruleMaxBasis}
                    value={fieldText(maxBasisPctText, lang)}
                    onChange={(text) => setMaxBasisPctText(fieldValue(text, lang))}
                  />
                  <AmountField
                    size="s"
                    label={w.ruleMarginFloor}
                    value={fieldText(marginFloorText, lang)}
                    onChange={(text) => setMarginFloorText(fieldValue(text, lang))}
                  />
                  <AmountField
                    size="s"
                    label={w.ruleSlippage}
                    value={fieldText(slippagePctText, lang)}
                    onChange={(text) => setSlippagePctText(fieldValue(text, lang))}
                  />
                </div>
              ) : null}
            </div>

            {liveEconomics ? (
              <div className={f.costStrip}>
                <span>
                  {w.costLine(
                    dollars(liveEconomics.perpRoundTripUsd, lang),
                    dollars(liveEconomics.spotRoundTripUsd, lang),
                    dollars(liveEconomics.networkFeeUsd, lang),
                  )}
                </span>
                <Info label={w.costInfoLabel}>
                  <span className={f.infoList}>
                    <span>{w.howLeg1}</span>
                    <span>{w.howUnwind}</span>
                    <span>{w.howKeys}</span>
                  </span>
                </Info>
              </div>
            ) : null}

            <PanelFoot>
              {refusalMessage ? (
                <p className={f.refusalLine} role="status">
                  {refusalMessage}
                </p>
              ) : null}
              <Action
                full
                disabled={actionDisabled}
                busy={entryBusy}
                onClick={handleAction}
                data-funding-action=""
              >
                {actionLabel}
              </Action>
              <Note warn={note?.warn}>{note?.text}</Note>
            </PanelFoot>
          </>
        )}
      </Panel>
    </div>
  );

  const rightSide = (
    <div className={f.sideStack}>
      <div data-funding-radar="">
        <Panel gap={12} label={w.radarTitle}>
          <div className={f.radarHead}>
            <div className={f.radarTitleRow}>
              <Title as="h2">{w.radarTitle}</Title>
              {snapshot ? (
                <Chip tone={snapshot.worthTakingCount > 0 ? 'ok' : 'warn'}>
                  {digits(String(snapshot.worthTakingCount), lang)} / {digits(String(snapshot.opportunities.length), lang)}
                </Chip>
              ) : null}
            </div>
            <div className={f.radarControls}>
              <Search value={search} onChange={setSearch} placeholder={w.searchPlaceholder} />
              <Tabs<RadarFilter>
                bare
                label={w.radarTitle}
                value={filter}
                onChange={setFilter}
                items={[
                  { id: 'all', label: w.filterAll },
                  { id: 'crypto', label: w.filterCrypto },
                  { id: 'equity', label: w.filterStocks },
                  { id: 'worth', label: w.filterWorth },
                ]}
              />
              <Quiet
                size="s"
                disabled={loadingOpp}
                onClick={() =>
                  void useFundingBot.getState().loadOpportunities({
                    notionalUsd: effectiveNotional,
                    leverage: effectiveLeverage,
                    termDays: effectiveTerm,
                  })
                }
              >
                {w.refresh}
              </Quiet>
            </div>
          </div>

          {snapshot && snapshot.nothingWorthTaking ? (
            <div className={f.radarBanner} role="status" data-funding-nothing="">
              <span>
                {snapshot.bestSymbol
                  ? w.radarNothingBanner(snapshot.bestSymbol, fmtCoverage(snapshot.bestCoverageRatio, false, lang))
                  : w.radarNothingNone}
              </span>
            </div>
          ) : null}

          {loadingOpp && !opportunities.length ? (
            <div className={f.bone} aria-busy="true" />
          ) : oppError && !opportunities.length ? (
            <p className={f.emptyLine}>{w.failedRadar}</p>
          ) : filteredOpps.length === 0 ? (
            <p className={f.emptyLine}>{w.emptyRadar}</p>
          ) : (
            <>
              <div className={`${f.deskTable} ${f.radarScroll}`}>
                <Table columns={RADAR_COLS} fold={RADAR_FOLD} minWidth={560} label={w.radarTitle}>
                  <TableHead>
                    <Cell head>{w.colMarket}</Cell>
                    <Cell head end>
                      {w.colApr}
                    </Cell>
                    <Cell head end>
                      {w.colCoverage}
                    </Cell>
                    <Cell head end fold={1}>
                      {w.colBasis}
                    </Cell>
                    <Cell head fold={2}>
                      {w.colRoute}
                    </Cell>
                    <Cell head end>
                      {w.colPick}
                    </Cell>
                  </TableHead>
                  {filteredOpps.map((opp) => {
                    const chosen = selected?.symbol === opp.symbol;
                    const apr = opp.fundingAnnualPct;
                    return (
                      <TableRow key={opp.symbol} current={chosen}>
                        <Cell>
                          <button
                            type="button"
                            className={f.marketPick}
                            aria-pressed={chosen}
                            onClick={() => setSelectedSymbol(opp.symbol)}
                          >
                            <CoinLogo src={opp.spotIcon ?? marketLogo(opp.symbol)} symbol={opp.symbol} size="s" />
                            <span className={f.marketText}>
                              <span className={f.marketSym}>
                                {opp.symbol}
                                <Chip>{opp.assetClass === 'equity' ? w.classEquity : w.classCrypto}</Chip>
                              </span>
                              <span className={f.marketSub}>
                                {opp.spotSymbol} · {priceText(opp.perpMarkUsd, lang)}
                              </span>
                            </span>
                          </button>
                        </Cell>
                        <Cell end>
                          <span className={apr === null || Math.abs(apr) < 0.05 ? f.numFlat : apr > 0 ? f.numUp : f.numDown}>
                            {apr === null ? '—' : fmtSignedPct(apr, lang)}
                          </span>
                        </Cell>
                        <Cell end>
                          {!opp.tradableNow ? (
                            <Chip tone="warn">{unavailableChipText(opp.unavailableReason, w)}</Chip>
                          ) : (
                            <Chip tone={opp.economics.worthTaking ? 'ok' : undefined}>
                              {w.covUnit(fmtCoverage(opp.economics.coverageRatio, opp.economics.worthTaking, lang))}
                            </Chip>
                          )}
                        </Cell>
                        <Cell end fold={1}>
                          <span className={signedToneClass(opp.basisBps / 100)}>{fmtBasisPct(opp.basisBps, lang)}</span>
                        </Cell>
                        <Cell fold={2}>
                          <span className={f.marketSub}>{routeLabel(opp.spotRoute, w)}</span>
                        </Cell>
                        <Cell end>
                          <Quiet
                            size="s"
                            aria-pressed={chosen}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedSymbol(opp.symbol);
                            }}
                          >
                            {chosen ? w.selected : w.choose}
                          </Quiet>
                        </Cell>
                      </TableRow>
                    );
                  })}
                </Table>
              </div>

              <div className={`${f.mobileCards} ${f.radarScroll}`}>
                {filteredOpps.map((opp) => {
                  const chosen = selected?.symbol === opp.symbol;
                  const apr = opp.fundingAnnualPct;
                  return (
                    <button
                      type="button"
                      key={opp.symbol}
                      className={f.mobileCard}
                      data-chosen={chosen ? 'true' : undefined}
                      aria-pressed={chosen}
                      onClick={() => setSelectedSymbol(opp.symbol)}
                    >
                      <span className={f.mobileCardTop}>
                        <span className={f.marketCell}>
                          <CoinLogo src={opp.spotIcon ?? marketLogo(opp.symbol)} symbol={opp.symbol} size="s" />
                          <span className={f.marketText}>
                            <span className={f.marketSym}>
                              {opp.symbol} · {opp.spotSymbol}
                            </span>
                            <span className={f.marketSub}>{routeLabel(opp.spotRoute, w)}</span>
                          </span>
                        </span>
                        {!opp.tradableNow ? (
                          <Chip tone="warn">{unavailableChipText(opp.unavailableReason, w)}</Chip>
                        ) : (
                          <Chip tone={opp.economics.worthTaking ? 'ok' : undefined}>
                            {w.covUnit(fmtCoverage(opp.economics.coverageRatio, opp.economics.worthTaking, lang))}
                          </Chip>
                        )}
                      </span>
                      <span className={f.mobileCardNums}>
                        <span className={f.miniStat}>
                          <span className={f.miniLabel}>{w.colApr}</span>
                          <span className={apr === null || Math.abs(apr) < 0.05 ? f.numFlat : apr > 0 ? f.numUp : f.numDown}>
                            {apr === null ? '—' : fmtSignedPct(apr, lang)}
                          </span>
                        </span>
                        <span className={f.miniStat}>
                          <span className={f.miniLabel}>{w.colBasis}</span>
                          <span className={f.miniValue}>{fmtBasisPct(opp.basisBps, lang)}</span>
                        </span>
                        <span className={f.miniStat}>
                          <span className={f.miniLabel}>{w.statFunding}</span>
                          <span className={f.miniValue}>
                            {opp.fundingAnnualPct === null ? '—' : dollars(opp.economics.expectedFundingUsd, lang, true)}
                          </span>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </Panel>
      </div>

      <div ref={positionsRef}>
        <MinePanel
          working={activeCount}
          empty={
            combinedPositions.length > 0
              ? null
              : !connection
                ? w.mineConnectHint
                : posRead === 'reading' || posRead === 'locked'
                  ? null
                  : posRead === 'failed'
                    ? w.mineFailed
                    : w.mineEmpty
          }
          note={
            (connection && (posRead === 'locked' || posRead === 'failed')) || exitNote ? (
              <div className={f.mineNoteStack}>
                {connection && posRead === 'locked' ? (
                  <Quiet
                    size="s"
                    onClick={() =>
                      void useFundingBot.getState().unlockPositions({ wallet: connection.wallet, owner: connection.address })
                    }
                  >
                    {w.mineUnlock}
                  </Quiet>
                ) : connection && posRead === 'failed' ? (
                  <>
                    {combinedPositions.length > 0 ? <Note warn>{w.mineFailed}</Note> : null}
                    <Quiet size="s" onClick={() => void useFundingBot.getState().loadPositions(connection.address)}>
                      {w.mineRetry}
                    </Quiet>
                  </>
                ) : null}
                {exitNote ? <Note warn={exitNote.warn}>{exitNote.text}</Note> : null}
              </div>
            ) : null
          }
        >
          {combinedPositions.length > 0 ? (
            <div className={f.posList} data-funding-positions="">
              {combinedPositions.map(({ row, isLocal }) => (
                <PositionCard
                  key={row.position.id}
                  row={row}
                  icon={oppMap.get(row.position.symbol.toUpperCase())?.spotIcon ?? marketLogo(row.position.symbol)}
                  focused={exitParam === row.position.id}
                  nowMs={nowMs}
                  isLocal={isLocal}
                  busy={busy !== null}
                  closing={exitingId === row.position.id}
                  w={w}
                  lang={lang}
                  onExit={() => {
                    if (row.position.mode === 'shadow') {
                      void useFundingBot.getState().stopShadow({
                        who: connection ? { wallet: connection.wallet, owner: connection.address } : null,
                        positionId: row.position.id,
                        isLocal,
                      });
                      return;
                    }
                    if (!connection) return connectOrPick(() => setPicking(true));
                    void useFundingBot.getState().exitLive({
                      who: { wallet: connection.wallet, owner: connection.address },
                      positionId: row.position.id,
                      action: row.position.status === 'unwind_needed' ? 'unwind' : 'exit',
                    });
                  }}
                />
              ))}
            </div>
          ) : connection && posRead === 'reading' ? (
            <div className={f.posList}>
              <div className={f.bone} aria-busy="true" />
            </div>
          ) : null}
        </MinePanel>
      </div>
    </div>
  );

  return (
    <ActionBody studio side={rightSide} sideLabel={w.radarTitle}>
      {leftTicket}
    </ActionBody>
  );
}

function PositionCard({
  row,
  icon,
  focused,
  nowMs,
  isLocal,
  busy,
  closing,
  w,
  lang,
  onExit,
}: {
  row: EnrichedRow;
  icon: string | null;
  focused: boolean;
  nowMs: number | null;
  isLocal: boolean;
  busy: boolean;
  closing: boolean;
  w: FundingWords;
  lang: 'en' | 'uk';
  onExit: () => void;
}) {
  const { position: pos, valuation: val } = row;
  const closed = pos.status === 'closed';
  const urgent = pos.status === 'exit_due' || pos.status === 'unwind_needed';
  const accrued = val ? val.accruedFundingUsd : pos.accruedFundingUsd;
  const netPnl = closed ? pos.closedPnlUsd : (val?.netPnlUsd ?? null);
  const basis = val ? val.currentBasisBps : pos.entryBasisBps;
  const buffer = val?.marginBufferPct ?? null;
  const remainingMs = closed ? 0 : nowMs !== null ? Math.max(0, pos.expiresAt - nowMs) : (val?.msRemaining ?? null);

  const statusChip =
    pos.status === 'unwind_needed' ? (
      <Chip tone="warn" dot>
        {w.statusUnwind}
      </Chip>
    ) : pos.status === 'exit_due' ? (
      <Chip tone="warn" dot>
        {w.statusExitDue}
      </Chip>
    ) : pos.status === 'active' ? (
      <Chip tone="ok" dot>
        {w.statusActive}
      </Chip>
    ) : (
      <Chip>{w.statusClosed}</Chip>
    );

  return (
    <div
      className={f.posCard}
      data-pos-id={pos.id}
      data-status={pos.status}
      data-urgent={urgent ? 'true' : undefined}
      data-focused={focused ? 'true' : undefined}
      data-funding-pos={pos.status}
      data-local={isLocal ? 'true' : undefined}
    >
      <div className={f.posTop}>
        <div className={f.posTitleRow}>
          <CoinLogo src={icon} symbol={pos.symbol} size="s" />
          <span className={f.posSym}>
            {pos.symbol} / {pos.spotSymbol}
          </span>
          <Chip tone={pos.mode === 'live' ? 'ok' : undefined}>
            {pos.mode === 'live' ? w.badgeLive : w.badgeShadow}
          </Chip>
          {statusChip}
        </div>
        {!closed ? (
          <Quiet size="s" disabled={busy} aria-busy={closing || undefined} onClick={onExit}>
            {closing
              ? w.posClosing
              : pos.mode === 'shadow'
                ? w.posCloseShadow
                : pos.status === 'unwind_needed'
                  ? w.posUnwindLive
                  : w.posExitLive}
          </Quiet>
        ) : pos.closeReason ? (
          <Chip>{triggerCopy(pos.closeReason, w)}</Chip>
        ) : null}
      </div>

      <div className={f.posStats}>
        <div className={f.miniStat}>
          <span className={f.miniLabel}>{w.posNotional}</span>
          <span className={f.miniValue}>{dollars(pos.notionalUsd, lang)}</span>
        </div>
        <div className={f.miniStat}>
          <span className={f.miniLabel}>{w.posAccrued}</span>
          <span className={signedToneClass(accrued)}>{dollars(accrued, lang, true)}</span>
        </div>
        <div className={f.miniStat}>
          <span className={f.miniLabel}>{w.posNetPnl}</span>
          <span className={netPnl === null ? f.numFlat : signedToneClass(netPnl)}>
            {netPnl === null ? '—' : dollars(netPnl, lang, true)}
          </span>
        </div>
        <div className={f.miniStat}>
          <span className={f.miniLabel}>{w.posBasis}</span>
          <span className={f.miniValue}>{fmtBasisPct(basis, lang)}</span>
        </div>
        <div className={f.miniStat}>
          <span className={f.miniLabel}>{w.posBuffer}</span>
          <span className={f.miniValue}>{buffer !== null ? digits(`${buffer.toFixed(1)}%`, lang) : '—'}</span>
        </div>
        <div className={f.miniStat}>
          <span className={f.miniLabel}>{w.posLeft}</span>
          <span className={f.miniValue}>{closed ? w.ended : formatRemaining(remainingMs, w, lang)}</span>
        </div>
      </div>

      {pos.triggeredReasons.length > 0 ? (
        <div className={f.posTriggers}>
          {pos.triggeredReasons.map((reason) => (
            <Chip key={reason} tone="warn">
              {triggerCopy(reason, w)}
            </Chip>
          ))}
        </div>
      ) : null}

      <div className={f.posFoot}>
        <span className={f.posRuleLine}>
          {w.levUnit(digits(String(pos.leverage), lang))} · {routeLabel(pos.spotRoute, w)} · {fmtPctClean(pos.rules.maxBasisBps / 100, lang)} ·{' '}
          {digits(`${pos.rules.minMarginBufferPct}%`, lang)}
        </span>
      </div>
    </div>
  );
}
