'use client';

import { create } from 'zustand';
import { citySigner } from '@/city/lib/app-bridge/route';
import {
  computeFundingEconomics,
  computePositionValuation,
  type FundingMode,
  type FundingOpportunitiesSnapshot,
  type FundingOpportunity,
  type FundingPositionRecord,
  type FundingPositionValuation,
  type FundingRules,
} from '@/lib/bots/funding/model';
import { verifyFundingEntryBytes, verifyFundingExitBytes } from '@/lib/bots/funding/verify-client';
import { useOpenAccount } from '@/terminal/futures/open-account';

/**
 * Client store for the Funding bot:
 * - Reads live Phoenix + Solana spot opportunities (`/api/bots/funding/opportunities`).
 * - Syncs proven-wallet live & shadow positions (`/api/bots/funding/positions`), and also
 *   supports zero-friction, zero-signature local Shadow («Тінь») positions so anyone can
 *   run the exact live 2× rule and exit checks without signing or spending money.
 * - Executes live entry and exit under ONE wallet approval (`citySigner.signTransactions`),
 *   running `verifyFundingEntryBytes` / `verifyFundingExitBytes` BEFORE opening the wallet.
 */

export type Who = Readonly<{ wallet: string; owner: string }>;

export type EnrichedRow = Readonly<{
  position: FundingPositionRecord;
  valuation: FundingPositionValuation | null;
}>;

export type FundingOutcome =
  | Readonly<{
      kind:
        | 'opened'
        | 'shadowStarted'
        | 'closed'
        | 'unwound'
        | 'unwindFailed'
        | 'ambiguous1'
        | 'ambiguous2'
        | 'partialSpot'
        | 'walletNo'
        | 'byteRefused'
        | 'insufficientUsdc'
        | 'needAccount'
        | 'accountSettling'
        | 'alreadyFlat';
    }>
  | Readonly<{ kind: 'failed'; code: string }>;

const LOCAL_SHADOW_KEY = 'ryntra.funding.shadow.v1';

function readLocalShadows(): FundingPositionRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_SHADOW_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as FundingPositionRecord[]) : [];
  } catch {
    return [];
  }
}

function writeLocalShadows(rows: readonly FundingPositionRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_SHADOW_KEY, JSON.stringify(rows.slice(0, 40)));
  } catch {
    /* Storage full or private browsing. */
  }
}

export type FundingStoreState = {
  snapshot: FundingOpportunitiesSnapshot | null;
  botOpen: boolean;
  loadingOpp: boolean;
  oppError: boolean;
  owner: string | null;
  serverRows: readonly EnrichedRow[] | null;
  localShadows: readonly FundingPositionRecord[];
  posRead: 'idle' | 'reading' | 'locked' | 'ready' | 'failed';
  busy: null | 'review' | 'sign' | 'relay' | 'shadow' | 'exit';
  exitingId: string | null;
  outcome: FundingOutcome | null;
  exitOutcome: FundingOutcome | null;
  hydrateLocal: () => void;
  loadOpportunities: (params: Readonly<{ notionalUsd: number; leverage: number; termDays: number }>) => Promise<void>;
  loadPositions: (owner: string | null) => Promise<void>;
  unlockPositions: (who: Who) => Promise<void>;
  startShadow: (args: Readonly<{ who: Who | null; opp: FundingOpportunity; notionalUsd: number; leverage: number; termDays: number; rules: FundingRules }>) => Promise<FundingOutcome>;
  stopShadow: (args: Readonly<{ who: Who | null; positionId: string; isLocal: boolean }>) => Promise<FundingOutcome>;
  enterLive: (args: Readonly<{ who: Who; symbol: string; notionalUsd: number; leverage: number; termDays: number; rules: FundingRules }>) => Promise<FundingOutcome>;
  exitLive: (args: Readonly<{ who: Who; positionId: string; action: 'exit' | 'unwind'; slippageBps?: number }>) => Promise<FundingOutcome>;
  clearOutcome: () => void;
};

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function postJson<T>(
  url: string,
  body: unknown,
  method: 'POST' | 'DELETE' = 'POST',
): Promise<Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; status: number; code: string }>> {
  try {
    const res = await fetch(url, { method, headers: JSON_HEADERS, body: JSON.stringify(body), cache: 'no-store' });
    const data = (await res.json().catch(() => null)) as (T & { error?: { code?: string } }) | null;
    if (!res.ok || !data) {
      return { ok: false, status: res.status, code: data?.error?.code ?? (res.status === 401 ? 'UNAUTHORIZED' : 'FAILED') };
    }
    return { ok: true, value: data };
  } catch {
    return { ok: false, status: 0, code: 'UNREACHABLE' };
  }
}

const prove = async (who: Who) => (await import('@/city/lib/trade/proof')).proveWallet({ wallet: who.wallet, address: who.owner });

let oppController: AbortController | null = null;
let posRound = 0;

export const useFundingBot = create<FundingStoreState>((set, get) => ({
  snapshot: null,
  botOpen: true,
  loadingOpp: false,
  oppError: false,
  owner: null,
  serverRows: null,
  localShadows: [],
  posRead: 'idle',
  busy: null,
  exitingId: null,
  outcome: null,
  exitOutcome: null,

  hydrateLocal() {
    set({ localShadows: readLocalShadows() });
  },

  async loadOpportunities(params) {
    oppController?.abort();
    const ctrl = new AbortController();
    oppController = ctrl;
    set({ loadingOpp: true, oppError: false });
    try {
      const q = new URLSearchParams({
        notionalUsd: String(params.notionalUsd),
        leverage: String(params.leverage),
        termDays: String(params.termDays),
      });
      const res = await fetch(`/api/bots/funding/opportunities?${q.toString()}`, { cache: 'no-store', signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      const data = (await res.json().catch(() => null)) as (FundingOpportunitiesSnapshot & { ok?: boolean; botOpen?: boolean }) | null;
      if (!res.ok || !data || data.ok !== true) {
        set({ loadingOpp: false, oppError: true });
        return;
      }
      // Update local shadows live against newly read mainnet prices (accrue funding & auto-close triggered ones).
      const oppMap = new Map(data.opportunities.map((o) => [o.symbol.toUpperCase(), o]));
      const nowMs = Date.now();
      let changed = false;
      const updatedLocal = get().localShadows.map((pos) => {
        if (pos.status === 'closed') return pos;
        const opp = oppMap.get(pos.symbol.toUpperCase());
        if (!opp) return pos;
        const val = computePositionValuation(pos, { perpMarkUsd: opp.perpMarkUsd, spotPriceUsd: opp.spotPriceUsd, fundingAnnualPct: opp.fundingAnnualPct }, nowMs, opp.maintenanceRatio);
        if (val.triggeredReasons.length > 0) {
          changed = true;
          return {
            ...pos,
            status: 'closed' as const,
            closedAt: nowMs,
            closeReason: val.triggeredReasons[0]!,
            accruedFundingUsd: val.accruedFundingUsd,
            lastAccruedAt: nowMs,
            triggeredReasons: val.triggeredReasons,
            closedPnlUsd: val.netPnlUsd,
            closedPerpUsd: opp.perpMarkUsd,
            closedSpotUsd: opp.spotPriceUsd,
            lastCheckedAt: nowMs,
          };
        }
        if (nowMs - pos.lastAccruedAt >= 30_000) {
          changed = true;
          return { ...pos, accruedFundingUsd: val.accruedFundingUsd, lastAccruedAt: nowMs, lastCheckedAt: nowMs };
        }
        return pos;
      });
      if (changed) writeLocalShadows(updatedLocal);
      set({
        snapshot: data,
        botOpen: data.botOpen !== false,
        loadingOpp: false,
        oppError: false,
        ...(changed ? { localShadows: updatedLocal } : {}),
      });
    } catch {
      if (!ctrl.signal.aborted) set({ loadingOpp: false, oppError: true });
    }
  },

  async loadPositions(owner) {
    const my = ++posRound;
    if (!owner) {
      set({ owner: null, serverRows: null, posRead: 'idle', outcome: null, exitOutcome: null });
      return;
    }
    if (get().owner !== owner) {
      set({ owner, serverRows: null, posRead: 'reading', outcome: null, exitOutcome: null });
    } else if (get().posRead === 'idle' || get().posRead === 'failed') {
      set({ posRead: 'reading' });
    }
    try {
      const res = await fetch('/api/bots/funding/positions', { cache: 'no-store' });
      if (my !== posRound || get().owner !== owner) return;
      if (res.status === 401 || res.status === 403) {
        set({ serverRows: null, posRead: 'locked' });
        return;
      }
      const data = (await res.json().catch(() => null)) as { ok?: boolean; owner?: string; positions?: EnrichedRow[] } | null;
      if (my !== posRound || get().owner !== owner) return;
      if (!res.ok || !data?.ok || !Array.isArray(data.positions)) {
        set({ posRead: 'failed' });
        return;
      }
      // Browser cookie may still belong to a previously connected wallet — never show another wallet's rows.
      if (data.owner !== owner) {
        set({ serverRows: null, posRead: 'locked' });
        return;
      }
      set({ serverRows: data.positions, posRead: 'ready' });
    } catch {
      if (my === posRound && get().owner === owner) set({ posRead: 'failed' });
    }
  },

  async unlockPositions(who) {
    const proof = await prove(who).catch(() => ({ ok: false as const }));
    if (proof.ok && get().owner === who.owner) await get().loadPositions(who.owner);
  },

  async startShadow({ who, opp, notionalUsd, leverage, termDays, rules }) {
    if (get().busy) return { kind: 'failed', code: '' };
    const startOwner = who?.owner ?? null;
    set({ busy: 'shadow', outcome: null });
    const done = (outcome: FundingOutcome) => {
      const sameOwner = get().owner === startOwner;
      set(sameOwner ? { busy: null, outcome } : { busy: null });
      return outcome;
    };

    // Always evaluate fresh economics for the exact submitted amount/leverage/term (never stale debounced opp.economics!).
    const clampedLev = Math.min(leverage, opp.maxLeverage);
    const econ = computeFundingEconomics({
      notionalUsd,
      leverage: clampedLev,
      termDays,
      fundingAnnualPct: opp.fundingAnnualPct,
      perpMarkUsd: opp.perpMarkUsd,
      spotPriceUsd: opp.spotPriceUsd,
      spotPerPerpUnit: opp.spotPerPerpUnit,
      perpTakerRate: opp.takerRate,
      builderBps: opp.builderBps,
      perpImpactBps: opp.perpImpactBps,
      spotFeeBps: opp.spotFeeBps,
      spotImpactBps: opp.spotImpactBps,
      maintenanceRatio: opp.maintenanceRatio,
    });
    if (!opp.tradableNow) {
      return done({ kind: 'failed', code: opp.unavailableReason ?? 'MARKET_CLOSED' });
    }
    if (!econ.worthTaking) {
      return done({ kind: 'failed', code: 'NOTHING_WORTH_TAKING' });
    }

    // Shadow mode NEVER opens a wallet signature popup: only sync to server if session is already proven (`posRead === 'ready'`).
    if (who && get().owner === who.owner && get().posRead === 'ready') {
      const res = await postJson<{ ok: true; position: FundingPositionRecord }>('/api/bots/funding/positions', {
        owner: who.owner,
        symbol: opp.symbol,
        notionalUsd,
        leverage: clampedLev,
        termDays,
        rules,
      });
      if (res.ok) {
        if (get().owner === who.owner) void get().loadPositions(who.owner);
        return done({ kind: 'shadowStarted' });
      }
      if (res.status !== 401 && res.status !== 403) {
        return done({ kind: 'failed', code: res.code });
      }
    }

    // Zero-signature browser shadow fallback (same live prices, same 2× gate, same exit rules).
    const nowMs = Date.now();
    const perpUnits = notionalUsd / opp.perpMarkUsd;
    const spotUnits = notionalUsd / opp.spotPriceUsd;
    const uiMult = opp.spotUiMultiplier > 0 ? opp.spotUiMultiplier : 1;
    const localRecord: FundingPositionRecord = {
      id: `local-${nowMs}-${Math.random().toString(36).slice(2, 8)}`,
      owner: 'local',
      mode: 'shadow',
      status: 'active',
      symbol: opp.symbol,
      name: opp.name,
      assetClass: opp.assetClass,
      spotMint: opp.spotMint,
      spotSymbol: opp.spotSymbol,
      spotDecimals: opp.spotDecimals,
      spotUiMultiplier: uiMult,
      spotIssuer: opp.spotIssuer,
      spotPerPerpUnit: opp.spotPerPerpUnit,
      spotRoute: opp.spotRoute,
      notionalUsd,
      leverage: clampedLev,
      requiredMarginUsd: econ.requiredMarginUsd,
      sizeLots: String(Math.max(1, Math.floor(perpUnits * 10 ** Math.max(0, opp.baseLotsDecimals)))),
      sizeUnits: perpUnits,
      spotAmountRaw: String(Math.max(1, Math.floor((spotUnits / uiMult) * 10 ** opp.spotDecimals))),
      spotUnits,
      entryPerpUsd: opp.perpMarkUsd,
      entrySpotUsd: opp.spotPriceUsd,
      entryBasisBps: econ.basisBps,
      entryFundingAnnualPct: opp.fundingAnnualPct ?? 0,
      entryCostUsd: econ.roundTripCostUsd / 2,
      estExitCostUsd: econ.roundTripCostUsd / 2,
      rules,
      openedAt: nowMs,
      expiresAt: nowMs + termDays * 86_400_000,
      closedAt: null,
      closeReason: null,
      entryPerpSig: null,
      entrySpotSig: null,
      unwindSig: null,
      exitPerpSig: null,
      exitSpotSig: null,
      accruedFundingUsd: 0,
      lastAccruedAt: nowMs,
      triggeredReasons: [],
      lastCheckedAt: nowMs,
      lastAlertAt: null,
      lastAlertKey: null,
      closedPnlUsd: null,
      closedPerpUsd: null,
      closedSpotUsd: null,
    };
    const next = [localRecord, ...get().localShadows];
    writeLocalShadows(next);
    set({ localShadows: next });
    return done({ kind: 'shadowStarted' });
  },

  async stopShadow({ who, positionId, isLocal }) {
    if (get().busy) return { kind: 'failed', code: '' };
    const startOwner = who?.owner ?? null;
    set({ busy: 'exit', exitingId: positionId, exitOutcome: null });
    const done = (exitOutcome: FundingOutcome) => {
      const sameOwner = isLocal ? true : get().owner === startOwner;
      set(sameOwner ? { busy: null, exitingId: null, exitOutcome } : { busy: null, exitingId: null });
      return exitOutcome;
    };

    if (isLocal) {
      const nowMs = Date.now();
      const snap = get().snapshot;
      const oppMap = new Map((snap?.opportunities ?? []).map((o) => [o.symbol.toUpperCase(), o]));
      const next = get().localShadows.map((pos) => {
        if (pos.id !== positionId || pos.status === 'closed') return pos;
        const opp = oppMap.get(pos.symbol.toUpperCase());
        const live = {
          perpMarkUsd: opp?.perpMarkUsd ?? pos.entryPerpUsd,
          spotPriceUsd: opp?.spotPriceUsd ?? pos.entrySpotUsd,
          fundingAnnualPct: opp?.fundingAnnualPct ?? pos.entryFundingAnnualPct,
        };
        const val = computePositionValuation(pos, live, nowMs, opp?.maintenanceRatio ?? null);
        return {
          ...pos,
          status: 'closed' as const,
          closedAt: nowMs,
          closeReason: 'MANUAL' as const,
          accruedFundingUsd: val.accruedFundingUsd,
          lastAccruedAt: nowMs,
          closedPnlUsd: val.netPnlUsd,
          closedPerpUsd: live.perpMarkUsd,
          closedSpotUsd: live.spotPriceUsd,
          lastCheckedAt: nowMs,
        };
      });
      writeLocalShadows(next);
      set({ localShadows: next });
      return done({ kind: 'closed' });
    }

    if (!who) return done({ kind: 'walletNo' });
    const proof = await prove(who).catch(() => ({ ok: false as const, state: 'failed' as const }));
    if (!proof.ok) return done('state' in proof && proof.state === 'declined' ? { kind: 'walletNo' } : { kind: 'failed', code: 'UNAUTHORIZED' });
    if (get().owner !== who.owner) return done({ kind: 'walletNo' });
    const res = await postJson<{ ok: true }>('/api/bots/funding/positions', { owner: who.owner, positionId }, 'DELETE');
    if (!res.ok) return done({ kind: 'failed', code: res.code });
    if (get().owner === who.owner) void get().loadPositions(who.owner);
    return done({ kind: 'closed' });
  },

  async enterLive({ who, symbol, notionalUsd, leverage, termDays, rules }) {
    if (get().busy) return { kind: 'failed', code: '' };
    set({ busy: 'review', outcome: null });
    const done = (outcome: FundingOutcome) => {
      const sameOwner = get().owner === who.owner;
      set(sameOwner ? { busy: null, outcome } : { busy: null });
      return outcome;
    };

    const proof = await prove(who).catch(() => ({ ok: false as const, state: 'failed' as const }));
    if (!proof.ok) return done('state' in proof && proof.state === 'declined' ? { kind: 'walletNo' } : { kind: 'failed', code: 'UNAUTHORIZED' });
    if (get().owner !== who.owner) return done({ kind: 'walletNo' });

    type ReviewResp = {
      ok: true;
      orderbook: string;
      spline: string;
      builder: string | null;
      sizeLots: string;
      allowDeposit: boolean;
      depositMicro: string;
      allowMakerCoSigner: boolean;
      registerWire: string | null;
      perpShortWire: string;
      spotBuyWire: string;
      perpUnwindWire: string;
      ticket: string;
    };

    let review = await postJson<ReviewResp>('/api/bots/funding/review', {
      action: 'entry',
      owner: who.owner,
      symbol,
      notionalUsd,
      leverage,
      termDays,
      rules,
    });
    if (get().owner !== who.owner) return done({ kind: 'walletNo' });

    // Seamless one-time Phoenix account onboarding if wallet has never traded on Phoenix.
    if (!review.ok && review.code === 'PHOENIX_ACCOUNT_NEEDED') {
      set({ busy: 'sign', outcome: { kind: 'needAccount' } });
      let accountReady = false;
      let settlingReached = false;
      await useOpenAccount.getState().start(
        { wallet: who.wallet, address: who.owner },
        {
          reread: async () => {
            settlingReached = true;
            const res = await fetch(`/api/solana/futures/account?wallet=${encodeURIComponent(who.owner)}`, { cache: 'no-store' });
            const body = (await res.json().catch(() => null)) as { state?: string } | null;
            if (res.ok && body?.state && body.state !== 'none' && body.state !== 'uninitialized') {
              accountReady = true;
            }
          },
          there: () => accountReady,
        },
      );
      const oa = useOpenAccount.getState();
      if (oa.openedFor !== who.owner) {
        if (oa.phase === 'settling' || settlingReached || oa.code === 'NOT_LANDED') {
          return done({ kind: 'accountSettling' });
        }
        if (oa.phase === 'idle' && !oa.code) return done({ kind: 'walletNo' });
        return done({ kind: 'failed', code: 'ACCOUNT_OPEN_FAILED' });
      }
      useOpenAccount.getState().settled();
      if (get().owner !== who.owner) return done({ kind: 'walletNo' });
      set({ busy: 'review', outcome: null });
      review = await postJson<ReviewResp>('/api/bots/funding/review', {
        action: 'entry',
        owner: who.owner,
        symbol,
        notionalUsd,
        leverage,
        termDays,
        rules,
      });
      if (get().owner !== who.owner) return done({ kind: 'walletNo' });
    }

    if (!review.ok) {
      if (review.code === 'INSUFFICIENT_USDC') return done({ kind: 'insufficientUsdc' });
      return done({ kind: 'failed', code: review.code });
    }

    const r = review.value;
    if (r.registerWire !== null) return done({ kind: 'byteRefused' });

    // Client-side byte verification BEFORE wallet prompt ever opens!
    const bytesOk = verifyFundingEntryBytes({
      owner: who.owner,
      sizeLots: r.sizeLots,
      orderbook: r.orderbook,
      spline: r.spline,
      builder: r.builder,
      allowDeposit: r.allowDeposit,
      ...(r.allowDeposit ? { depositMicro: r.depositMicro } : {}),
      allowMakerCoSigner: r.allowMakerCoSigner,
      registerWire: null,
      perpShortWire: r.perpShortWire,
      spotBuyWire: r.spotBuyWire,
      perpUnwindWire: r.perpUnwindWire,
    });
    if (!bytesOk.ok) return done({ kind: 'byteRefused' });
    if (get().owner !== who.owner) return done({ kind: 'walletNo' });

    set({ busy: 'sign' });
    const wires = [r.perpShortWire, r.spotBuyWire, r.perpUnwindWire];
    const signed = await citySigner.signTransactions({
      wallet: who.wallet,
      address: who.owner,
      unsignedWireBase64: wires,
      chain: 'solana:mainnet',
    });
    if (!signed.ok || signed.signedWireBase64.length !== wires.length) {
      return done({ kind: 'walletNo' });
    }

    set({ busy: 'relay' });
    const submitted = await postJson<{
      ok: true;
      status: 'OPENED' | 'UNWOUND' | 'UNWIND_FAILED' | 'AMBIGUOUS_LEG_1' | 'AMBIGUOUS_LEG_2';
    }>('/api/bots/funding/submit', {
      action: 'entry',
      owner: who.owner,
      ticket: r.ticket,
      registerSigned: null,
      perpShortSigned: signed.signedWireBase64[0]!,
      spotBuySigned: signed.signedWireBase64[1]!,
      perpUnwindSigned: signed.signedWireBase64[2]!,
    });

    if (get().owner === who.owner) void get().loadPositions(who.owner);
    if (!submitted.ok) return done({ kind: 'failed', code: submitted.code });
    switch (submitted.value.status) {
      case 'OPENED':
        return done({ kind: 'opened' });
      case 'UNWOUND':
        return done({ kind: 'unwound' });
      case 'UNWIND_FAILED':
        return done({ kind: 'unwindFailed' });
      case 'AMBIGUOUS_LEG_1':
        return done({ kind: 'ambiguous1' });
      case 'AMBIGUOUS_LEG_2':
        return done({ kind: 'ambiguous2' });
    }
  },

  async exitLive({ who, positionId, action, slippageBps }) {
    if (get().busy) return { kind: 'failed', code: '' };
    set({ busy: 'exit', exitingId: positionId, exitOutcome: null });
    const done = (exitOutcome: FundingOutcome) => {
      const sameOwner = get().owner === who.owner;
      set(sameOwner ? { busy: null, exitingId: null, exitOutcome } : { busy: null, exitingId: null });
      return exitOutcome;
    };

    const proof = await prove(who).catch(() => ({ ok: false as const, state: 'failed' as const }));
    if (!proof.ok) return done('state' in proof && proof.state === 'declined' ? { kind: 'walletNo' } : { kind: 'failed', code: 'UNAUTHORIZED' });
    if (get().owner !== who.owner) return done({ kind: 'walletNo' });

    const review = await postJson<{
      ok: true;
      orderbook: string;
      spline: string;
      builder: string | null;
      sizeLots: string;
      maxSolWrapLamports?: string;
      allowMakerCoSigner: boolean;
      perpCloseWire: string | null;
      spotSellWire: string | null;
      ticket: string;
    }>('/api/bots/funding/review', {
      action,
      owner: who.owner,
      positionId,
      ...(slippageBps !== undefined ? { slippageBps } : {}),
    });
    if (!review.ok) {
      if (get().owner === who.owner) void get().loadPositions(who.owner);
      if (review.code === 'ALREADY_FLAT') return done({ kind: 'alreadyFlat' });
      return done({ kind: 'failed', code: review.code });
    }

    const r = review.value;
    const bytesOk = verifyFundingExitBytes({
      owner: who.owner,
      sizeLots: r.sizeLots,
      orderbook: r.orderbook,
      spline: r.spline,
      builder: r.builder,
      allowMakerCoSigner: r.allowMakerCoSigner,
      maxSolWrapLamports: r.maxSolWrapLamports ?? '0',
      perpCloseWire: r.perpCloseWire,
      spotSellWire: r.spotSellWire,
    });
    if (!bytesOk.ok) return done({ kind: 'byteRefused' });
    if (get().owner !== who.owner) return done({ kind: 'walletNo' });

    const wires: string[] = [];
    if (r.perpCloseWire) wires.push(r.perpCloseWire);
    if (r.spotSellWire) wires.push(r.spotSellWire);

    const signed = await citySigner.signTransactions({
      wallet: who.wallet,
      address: who.owner,
      unsignedWireBase64: wires,
      chain: 'solana:mainnet',
    });
    if (!signed.ok || signed.signedWireBase64.length !== wires.length) {
      return done({ kind: 'walletNo' });
    }

    let idx = 0;
    const perpCloseSigned = r.perpCloseWire ? signed.signedWireBase64[idx++]! : null;
    const spotSellSigned = r.spotSellWire ? signed.signedWireBase64[idx++]! : null;

    const submitted = await postJson<{ ok: true; status: 'CLOSED' | 'PARTIAL_SPOT_REMAINING' | 'FAILED' }>('/api/bots/funding/submit', {
      action,
      owner: who.owner,
      ticket: r.ticket,
      perpCloseSigned,
      spotSellSigned,
    });
    if (get().owner === who.owner) void get().loadPositions(who.owner);
    if (!submitted.ok) return done({ kind: 'failed', code: submitted.code });
    if (submitted.value.status === 'FAILED') return done({ kind: 'failed', code: 'PERP_CLOSE_FAILED' });
    return done(submitted.value.status === 'PARTIAL_SPOT_REMAINING' ? { kind: 'partialSpot' } : { kind: 'closed' });
  },

  clearOutcome: () => set({ outcome: null, exitOutcome: null }),
}));

export function modeFromQuery(raw: string | null): FundingMode {
  return raw?.trim().toLowerCase() === 'shadow' ? 'shadow' : 'live';
}
