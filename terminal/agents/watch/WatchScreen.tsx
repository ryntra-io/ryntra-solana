'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { proveWallet } from '@/city/lib/trade/proof';
import { useWallet } from '@/city/lib/trade/wallet';
import { proofCanAct, revalidateWalletFact, subscribeWalletFact, unknownWalletFact, walletFact } from '@/lib/account/wallet-proof-store.client';
import type { AssistantTask, AssistantTasksResponse } from '@/lib/api/v1/contract';
import { terminalNoteHref } from '@/lib/assistant/changed/collect';
import type { DozorPublicConfig } from '@/lib/assistant/watch/dozor-store';
import type { InboxRecord } from '@/lib/monitoring/store';
import { turnPush, pushSupported } from '@/terminal/agents/drive/push';
import { startSaved, useSaved } from '@/terminal/market/saved';
import { openPanel } from '@/terminal/shell/frame';
import { useMarket } from '@/terminal/shell/useMarket';
import { NARROW } from '@/terminal/shell/useNarrow';
import { connectWallet } from '@/terminal/shell/Wallet';
import { SHELF_WORDS } from '@/terminal/shell/words';
import { Action, ActionBody, Chip, Icon, Info, Kick, Page, PageHead, Panel, Quiet, QuietLink, Segment, SwitchRow, TextField, Title } from '@/terminal/ui';
import { AgentTabs } from '../scout/AgentTabs';
import { ChangedStrip } from './ChangedStrip';
import { MarketCheckPanel } from './MarketCheckPanel';
import { WATCH_WORDS } from './words';
import wcss from './watch.module.css';

export type WatchMode = 'watch' | 'check';
export type TaskEveryId = '5m' | '10m' | '30m' | '1h' | '1d';
export type WatchPrefill = Readonly<{
  tab?: WatchMode;
  every?: TaskEveryId;
  time?: string | null;
  coin?: string | null;
  ask?: string | null;
}>;

type DozorGetPayload = Readonly<{
  owner: string;
  configured: boolean;
  config: DozorPublicConfig;
  preferences: Readonly<{ telegram: boolean; push: boolean; quietHours: Readonly<{ start: string; end: string; timezone: string }> | null }>;
  push: Readonly<{ configured: boolean; publicKey: string | null; browsers: number }>;
  telegramConnected: boolean;
}>;

type MonitoringPayload = Readonly<{
  recent?: readonly InboxRecord[];
  unread?: number;
}>;

const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function connect(): void {
  if (typeof window !== 'undefined' && window.matchMedia(NARROW).matches) openPanel('sheet');
  connectWallet();
}

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Kyiv';
  } catch {
    return 'Europe/Kyiv';
  }
}

function parseTiersInput(raw: string): number[] {
  const out: number[] = [];
  for (const part of raw.split(/[,;\s]+/)) {
    const cleaned = part.replace(',', '.').trim();
    if (!cleaned) continue;
    const n = Number(cleaned);
    if (Number.isFinite(n) && n >= 0.5 && n <= 50) out.push(Math.round(n * 10) / 10);
  }
  return out.length > 0 ? out.slice(0, 6) : [10, 5, 2];
}

function validClock(raw: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.trim());
}

/**
 * «Дозор» (Watch) screen under `/agent?ai=watch`:
 * - Mode «Дозор»: personal monitoring rules (Phoenix perps risk/no-stop, predictions/pari, saved coins, Telegram & Web Push + quiet hours),
 *   scheduled agent tasks (5m / 10m / 30m / 1h / daily at chosen time, no artificial task ceiling), live «Що змінилося» and personal inbox.
 * - Mode «Перевірити ринок»: full 3-block read-only check across Perps, Solana Coins (CoinGecko), and Predictions.
 *
 * Strictly one amber CTA per mode. Never triggers automatic wallet signature prompts.
 */
export function WatchScreen({ prefill }: { prefill?: WatchPrefill }) {
  const w = useWords(WATCH_WORDS);
  const shelves = useWords(SHELF_WORDS);
  const lang = useLang();
  const locale = lang === 'uk' ? 'uk' : 'en';
  const connection = useWallet((st) => st.connection);
  const fact = useSyncExternalStore(subscribeWalletFact, walletFact, unknownWalletFact);
  const owner = connection?.address ?? null;
  const provenByFact = owner !== null && proofCanAct(fact, owner);
  const savedMints = useSaved((st) => st.mints);
  const savedRead = useSaved((st) => st.read);
  const towers = useMarket().towers;

  const ownerRef = useRef<string | null>(owner);
  ownerRef.current = owner;
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const hydratedOwnerRef = useRef<string | null>(null);

  const [mode, setMode] = useState<WatchMode>(prefill?.tab === 'check' ? 'check' : 'watch');
  const [proven, setProven] = useState(provenByFact);
  const [proving, setProving] = useState(false);

  // Dozor settings form state (reset cleanly on wallet change/disconnect)
  const [enabled, setEnabled] = useState(true);
  const [perpsOn, setPerpsOn] = useState(true);
  const [liqTiersText, setLiqTiersText] = useState('10, 5, 2');
  const [fundingFlip, setFundingFlip] = useState(true);
  const [noStopText, setNoStopText] = useState('1');
  const [pariOn, setPariOn] = useState(true);
  const [pariLive, setPariLive] = useState(true);
  const [pariResolved, setPariResolved] = useState(true);
  const [pariClaim, setPariClaim] = useState(true);
  const [pariRefund, setPariRefund] = useState(true);
  const [pariVoided, setPariVoided] = useState(true);
  const [coinsOn, setCoinsOn] = useState(true);
  const [coinMoveText, setCoinMoveText] = useState('5');
  const [usualMultiplier, setUsualMultiplier] = useState(2);
  const [serverWatchedMints, setServerWatchedMints] = useState<readonly string[]>([]);
  const [coinNews, setCoinNews] = useState(true);
  const [chanTelegram, setChanTelegram] = useState(true);
  const [chanPush, setChanPush] = useState(true);
  const [telegramLinked, setTelegramLinked] = useState(false);
  const [pushState, setPushState] = useState<Readonly<{ configured: boolean; publicKey: string | null; browsers: number }>>({
    configured: false,
    publicKey: null,
    browsers: 0,
  });
  const [pushNote, setPushNote] = useState<string | null>(null);
  const [quietFrom, setQuietFrom] = useState('');
  const [quietTo, setQuietTo] = useState('');
  const [quietBad, setQuietBad] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<Readonly<{ text: string; tone: 'up' | 'down' }> | null>(null);

  // Scheduled tasks state
  const [tasksSurface, setTasksSurface] = useState<AssistantTasksResponse | null>(null);
  const [taskKind, setTaskKind] = useState<'question' | 'news' | 'move' | 'portfolio'>(
    prefill?.coin ? 'move' : 'question',
  );
  const [taskQuestion, setTaskQuestion] = useState(prefill?.ask ?? '');
  const [taskCoin, setTaskCoin] = useState(prefill?.coin ?? '');
  const [taskEvery, setTaskEvery] = useState<TaskEveryId>(prefill?.every ?? '1h');
  const [taskTime, setTaskTime] = useState(prefill?.time ?? '09:00');
  const [taskTimeBad, setTaskTimeBad] = useState(false);
  const [taskOnlyNew, setTaskOnlyNew] = useState(true);
  const [taskBusy, setTaskBusy] = useState(false);
  const [taskNote, setTaskNote] = useState<Readonly<{ text: string; tone: 'up' | 'down' }> | null>(null);

  // Side personal inbox
  const [inbox, setInbox] = useState<readonly InboxRecord[]>([]);

  /* Hydrate local saved coins immediately so saving Watch never wipes server watchedMints. */
  useEffect(() => startSaved(), []);

  /* Sync incoming navigation prefill whenever route query parameters change. */
  const prefillTab = prefill?.tab;
  const prefillEvery = prefill?.every;
  const prefillTime = prefill?.time;
  const prefillCoin = prefill?.coin;
  const prefillAsk = prefill?.ask;
  useEffect(() => {
    if (prefillTab) setMode(prefillTab);
    if (prefillEvery) setTaskEvery(prefillEvery);
    if (prefillTime) {
      setTaskTime(prefillTime);
      setTaskTimeBad(false);
    }
    if (prefillCoin) {
      setTaskCoin(prefillCoin);
      setTaskKind('move');
    } else if (prefillAsk) {
      setTaskQuestion(prefillAsk);
      setTaskKind('question');
    }
  }, [prefillTab, prefillEvery, prefillTime, prefillCoin, prefillAsk]);

  const resetAllPersonalState = useCallback(() => {
    hydratedOwnerRef.current = null;
    setEnabled(true);
    setPerpsOn(true);
    setLiqTiersText('10, 5, 2');
    setFundingFlip(true);
    setNoStopText('1');
    setPariOn(true);
    setPariLive(true);
    setPariResolved(true);
    setPariClaim(true);
    setPariRefund(true);
    setPariVoided(true);
    setCoinsOn(true);
    setCoinMoveText('5');
    setUsualMultiplier(2);
    setServerWatchedMints([]);
    setCoinNews(true);
    setChanTelegram(true);
    setChanPush(true);
    setTelegramLinked(false);
    setPushState({ configured: false, publicKey: null, browsers: 0 });
    setPushNote(null);
    setQuietFrom('');
    setQuietTo('');
    setQuietBad(false);
    setSaveNote(null);
    setTasksSurface(null);
    setTaskNote(null);
    setInbox([]);
  }, []);

  const loadAuthenticated = useCallback(
    async (activeOwner: string): Promise<AssistantTasksResponse | null> => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const mySeq = ++seqRef.current;

      const currentFact = walletFact().status === 'known' ? walletFact() : await revalidateWalletFact().catch(() => walletFact());
      if (seqRef.current !== mySeq || ownerRef.current !== activeOwner) return null;
      if (!proofCanAct(currentFact, activeOwner)) {
        setProven(false);
        return null;
      }
      setProven(true);

      const [dozorRes, tasksRes, monRes] = await Promise.all([
        fetch(`/api/dozor?${new URLSearchParams({ locale }).toString()}`, {
          headers: { accept: 'application/json' },
          cache: 'no-store',
          credentials: 'same-origin',
          signal: ctrl.signal,
        }).catch(() => null),
        fetch('/api/v1/assistant/tasks', {
          headers: { accept: 'application/json' },
          cache: 'no-store',
          credentials: 'same-origin',
          signal: ctrl.signal,
        }).catch(() => null),
        fetch('/api/monitoring', {
          headers: { accept: 'application/json', 'accept-language': locale },
          cache: 'no-store',
          credentials: 'same-origin',
          signal: ctrl.signal,
        }).catch(() => null),
      ]);

      if (seqRef.current !== mySeq || ownerRef.current !== activeOwner) return null;

      /* If any authenticated read returned 401, the session expired or switched wallets: re-prove cleanly. */
      if (dozorRes?.status === 401 || tasksRes?.status === 401 || monRes?.status === 401) {
        await revalidateWalletFact({ fresh: true }).catch(() => null);
        if (seqRef.current === mySeq && ownerRef.current === activeOwner) {
          setProven(false);
        }
        return null;
      }

      /* Verify cookie owner strictly via `/api/dozor` BEFORE reading or applying `/api/v1/assistant/tasks` or `/api/monitoring`. */
      if (!dozorRes?.ok) return null;
      const payload = (await dozorRes.json().catch(() => null)) as DozorGetPayload | null;
      if (seqRef.current !== mySeq || ownerRef.current !== activeOwner) return null;
      if (!payload || payload.owner !== activeOwner) {
        await revalidateWalletFact({ fresh: true }).catch(() => null);
        if (seqRef.current === mySeq && ownerRef.current === activeOwner) {
          setProven(false);
          resetAllPersonalState();
        }
        return null;
      }

      const cfg = payload.config;
      if (hydratedOwnerRef.current !== activeOwner) {
        setEnabled(cfg.enabled);
        setPerpsOn(cfg.perps.enabled);
        setLiqTiersText(cfg.perps.liqTiersPct.join(', '));
        setFundingFlip(cfg.perps.fundingFlip);
        setNoStopText(String(cfg.perps.noStopMinutes));
        setPariOn(cfg.predictions.enabled);
        setPariLive(cfg.predictions.live);
        setPariResolved(cfg.predictions.resolved);
        setPariClaim(cfg.predictions.claimable);
        setPariRefund(cfg.predictions.refund);
        setPariVoided(cfg.predictions.voided);
        setCoinsOn(cfg.coins.enabled);
        setCoinMoveText(String(cfg.coins.movePct));
        setUsualMultiplier(cfg.coins.usualMultiplier);
        setCoinNews(cfg.coins.news);
        setChanTelegram(cfg.channels.telegram);
        setChanPush(cfg.channels.push);
        setQuietFrom(payload.preferences.quietHours?.start ?? '');
        setQuietTo(payload.preferences.quietHours?.end ?? '');
        hydratedOwnerRef.current = activeOwner;
      }
      setServerWatchedMints(cfg.coins.watchedMints);
      setTelegramLinked(payload.telegramConnected);
      setPushState(payload.push);

      let freshTasks: AssistantTasksResponse | null = null;
      if (tasksRes?.ok) {
        const surface = (await tasksRes.json().catch(() => null)) as AssistantTasksResponse | null;
        if (seqRef.current !== mySeq || ownerRef.current !== activeOwner) return null;
        if (surface && Array.isArray(surface.tasks)) {
          freshTasks = surface;
          setTasksSurface(surface);
        }
      }

      if (monRes?.ok) {
        const monWallet = monRes.headers.get('x-ryntra-wallet');
        const mon = (await monRes.json().catch(() => null)) as MonitoringPayload | null;
        if (seqRef.current !== mySeq || ownerRef.current !== activeOwner) return null;
        if (mon && Array.isArray(mon.recent)) {
          /* Reject cross-wallet cookie leakage: require matching header wallet identity and every record matching activeOwner. */
          const ownerOk = monWallet === activeOwner;
          const foreign = !ownerOk || mon.recent.some((row) => row.owner !== activeOwner);
          setInbox(foreign ? [] : mon.recent.slice(0, 8));
        }
      }

      return freshTasks;
    },
    [locale, resetAllPersonalState],
  );

  /* Reset ALL form + personal state ONLY on wallet switch or disconnect (never on locale toggle or proof flip). */
  useEffect(() => {
    abortRef.current?.abort();
    seqRef.current += 1;
    resetAllPersonalState();
    if (!owner) setProven(false);
  }, [owner, resetAllPersonalState]);

  /* Load authenticated surfaces when connected and wallet proof fact updates. */
  useEffect(() => {
    if (!owner) return;
    void loadAuthenticated(owner);
    return () => {
      abortRef.current?.abort();
    };
  }, [owner, provenByFact, loadAuthenticated]);

  const handleProve = async (): Promise<{ ok: boolean; tasks: AssistantTasksResponse | null }> => {
    if (!connection) {
      connect();
      return { ok: false, tasks: null };
    }
    setProving(true);
    const out = await proveWallet(connection).catch(() => ({ ok: false as const }));
    setProving(false);
    if (!out.ok || ownerRef.current !== connection.address) return { ok: false, tasks: null };
    await revalidateWalletFact({ fresh: true }).catch(() => null);
    const freshTasks = await loadAuthenticated(connection.address);
    return { ok: true, tasks: freshTasks };
  };

  const mergedWatchedMints = useMemo(() => {
    const combined = savedRead ? [...serverWatchedMints, ...savedMints] : [...serverWatchedMints];
    return [...new Set(combined)].slice(0, 50);
  }, [serverWatchedMints, savedMints, savedRead]);

  const handleSaveDozor = async () => {
    if (!connection) {
      connect();
      return;
    }
    if (!proven) {
      await handleProve();
      return;
    }

    const qFrom = quietFrom.trim();
    const qTo = quietTo.trim();
    if ((qFrom.length > 0 || qTo.length > 0) && (!validClock(qFrom) || !validClock(qTo))) {
      setQuietBad(true);
      setSaveNote({ text: w.quietInvalid, tone: 'down' });
      return;
    }
    setQuietBad(false);
    setSaving(true);
    setSaveNote(null);

    const noStopParsed = Math.max(0, Math.min(1440, Math.round(Number(noStopText.replace(',', '.')) || 0)));
    const coinMoveParsed = Math.max(1, Math.min(100, Number(coinMoveText.replace(',', '.')) || 5));
    const quietHours =
      qFrom.length > 0 && qTo.length > 0
        ? { start: qFrom, end: qTo, timezone: browserTimeZone() }
        : null;

    const res = await fetch('/api/dozor', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        enabled,
        locale,
        perps: {
          enabled: perpsOn,
          liqTiersPct: parseTiersInput(liqTiersText),
          fundingFlip,
          noStopMinutes: noStopParsed,
        },
        predictions: {
          enabled: pariOn,
          live: pariLive,
          resolved: pariResolved,
          claimable: pariClaim,
          refund: pariRefund,
          voided: pariVoided,
        },
        coins: {
          enabled: coinsOn,
          movePct: coinMoveParsed,
          usualMultiplier,
          news: coinNews,
          watchedMints: mergedWatchedMints,
        },
        channels: {
          telegram: chanTelegram,
          push: chanPush,
        },
        quietHours,
      }),
    }).catch(() => null);

    setSaving(false);
    if (res?.status === 401) {
      await revalidateWalletFact({ fresh: true }).catch(() => null);
      setProven(false);
      setSaveNote({ text: w.proveHint, tone: 'down' });
      return;
    }
    if (!res || !res.ok) {
      setSaveNote({ text: w.savedErr, tone: 'down' });
      return;
    }
    setServerWatchedMints(mergedWatchedMints);
    setSaveNote({ text: w.savedOk, tone: 'up' });
  };

  /* Reuse the terminal's battle-tested Web Push flow (`POST /api/v1/assistant/push` + SW ready + VAPID key match). */
  const handleEnableBrowserPush = async () => {
    if (!connection) {
      connect();
      return;
    }
    if (!proven) {
      const proved = await handleProve();
      if (!proved.ok) return;
    }
    if (!pushSupported()) {
      setPushNote(w.channelPushUnsupported);
      return;
    }
    const outcome = await turnPush(true).catch(() => 'none' as const);
    if (outcome === 'on') {
      setPushNote(w.channelPushReady);
      await loadAuthenticated(connection.address);
    } else if (outcome === 'blocked') {
      setPushNote(w.channelPushDenied);
    } else {
      setPushNote(w.channelPushUnsupported);
    }
  };

  const selectedRhythm = useMemo(
    () => tasksSurface?.rhythms.find((r) => r.every === taskEvery) ?? null,
    [tasksSurface, taskEvery],
  );

  const handleAddTask = async () => {
    if (!connection) {
      connect();
      return;
    }
    let activeSurface = tasksSurface;
    if (!proven) {
      const proved = await handleProve();
      if (!proved.ok) return;
      activeSurface = proved.tasks;
    }
    if (!activeSurface) {
      /* Fetch tasks directly without competing with `abortRef` so a proof-flip `useEffect` can never abort the first submit. */
      const [dozorCheck, tasksCheck] = await Promise.all([
        fetch(`/api/dozor?${new URLSearchParams({ locale }).toString()}`, {
          headers: { accept: 'application/json' },
          cache: 'no-store',
          credentials: 'same-origin',
        }).catch(() => null),
        fetch('/api/v1/assistant/tasks', {
          headers: { accept: 'application/json' },
          cache: 'no-store',
          credentials: 'same-origin',
        }).catch(() => null),
      ]);
      if (ownerRef.current !== connection.address) return;
      const dozorBody = dozorCheck?.ok ? ((await dozorCheck.json().catch(() => null)) as DozorGetPayload | null) : null;
      if (dozorCheck?.status === 401 || (dozorBody && dozorBody.owner !== connection.address)) {
        await revalidateWalletFact({ fresh: true }).catch(() => null);
        if (ownerRef.current === connection.address) {
          setProven(false);
          resetAllPersonalState();
        }
        return;
      }
      if (!dozorBody) {
        setTaskNote({ text: w.taskFailed, tone: 'down' });
        return;
      }
      const freshSurface = tasksCheck?.ok ? ((await tasksCheck.json().catch(() => null)) as AssistantTasksResponse | null) : null;
      if (ownerRef.current !== connection.address) return;
      if (freshSurface && Array.isArray(freshSurface.tasks)) {
        activeSurface = freshSurface;
        setTasksSurface(freshSurface);
      }
    }
    setTaskNote(null);
    if (!activeSurface) {
      setTaskNote({ text: w.taskFailed, tone: 'down' });
      return;
    }

    if (taskEvery === '1d' && !validClock(taskTime)) {
      setTaskTimeBad(true);
      setTaskNote({ text: w.taskTimeInvalid, tone: 'down' });
      return;
    }
    setTaskTimeBad(false);

    const rhythm = activeSurface?.rhythms.find((r) => r.every === taskEvery) ?? null;
    if (rhythm && !rhythm.fits) {
      setTaskNote({ text: w.taskRunsCap, tone: 'down' });
      return;
    }

    let askPayload:
      | { kind: 'question'; text: string }
      | { kind: 'news'; mint: string; symbol: string }
      | { kind: 'move'; mint: string; symbol: string }
      | { kind: 'portfolio' };

    if (taskKind === 'portfolio') {
      askPayload = { kind: 'portfolio' };
    } else if (taskKind === 'question') {
      const clean = taskQuestion.trim();
      if (clean.length < 3) {
        setTaskNote({ text: w.taskQuestionShort, tone: 'down' });
        return;
      }
      askPayload = { kind: 'question', text: clean.slice(0, 300) };
    } else {
      const trimmed = taskCoin.trim();
      if (BASE58_MINT.test(trimmed)) {
        const byMint = towers.find((t) => t.id === trimmed);
        const sym = byMint ? byMint.symbol.replace(/^\$+/, '').slice(0, 16) : trimmed.slice(0, 6);
        askPayload = { kind: taskKind, mint: trimmed, symbol: sym };
      } else {
        const needle = trimmed.replace(/^\$+/, '').toUpperCase();
        const matches = towers.filter((t) => t.symbol.replace(/^\$+/, '').trim().toUpperCase() === needle);
        const hit = [...matches].sort((a, b) => Number(Boolean(b.verified)) - Number(Boolean(a.verified)) || (b.volume24h ?? 0) - (a.volume24h ?? 0))[0];
        if (!hit) {
          setTaskNote({ text: w.taskCoinMissing, tone: 'down' });
          return;
        }
        askPayload = { kind: taskKind, mint: hit.id, symbol: hit.symbol.replace(/^\$+/, '').slice(0, 16) };
      }
    }

    setTaskBusy(true);
    const price = activeSurface.pricePerRun;
    const res = await fetch('/api/v1/assistant/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        ask: askPayload,
        every: taskEvery,
        ...(taskEvery === '1d' ? { time: taskTime.trim() } : {}),
        zone: browserTimeZone(),
        locale,
        onlyWhenNew: taskOnlyNew,
        channels: { telegram: chanTelegram, push: chanPush },
        acceptCredits: price,
      }),
    }).catch(() => null);
    setTaskBusy(false);

    if (!res) {
      setTaskNote({ text: w.taskFailed, tone: 'down' });
      return;
    }
    const body = (await res.json().catch(() => null)) as (AssistantTasksResponse & { error?: { code?: string }; code?: string }) | null;
    if (!res.ok) {
      const errCode = body?.error?.code ?? body?.code ?? '';
      if (errCode === 'TASK_PRICE_NOT_SHOWN') {
        await loadAuthenticated(connection.address);
        setTaskNote({ text: w.taskPriceChanged, tone: 'down' });
        return;
      }
      if (errCode === 'TASK_RUNS_CAP') {
        setTaskNote({ text: w.taskRunsCap, tone: 'down' });
        return;
      }
      setTaskNote({ text: w.taskFailed, tone: 'down' });
      return;
    }
    if (body && Array.isArray(body.tasks)) setTasksSurface(body);
    setTaskQuestion('');
    setTaskNote({ text: w.taskAdded, tone: 'up' });
  };

  const handleToggleTask = async (task: AssistantTask) => {
    setTaskNote(null);
    const nextStatus = task.status === 'active' ? 'paused' : 'active';
    const price = tasksSurface?.pricePerRun ?? task.priceCredits;
    const res = await fetch(`/api/v1/assistant/tasks/${encodeURIComponent(task.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        ifVersion: task.version,
        status: nextStatus,
        ...(nextStatus === 'active' ? { acceptCredits: price } : {}),
      }),
    }).catch(() => null);
    if (!res) {
      setTaskNote({ text: w.taskUpdateFailed, tone: 'down' });
      return;
    }
    const body = (await res.json().catch(() => null)) as (AssistantTasksResponse & { error?: { code?: string }; code?: string }) | null;
    if (!res.ok) {
      const errCode = body?.error?.code ?? body?.code ?? '';
      if (errCode === 'TASK_PRICE_NOT_SHOWN' && owner) {
        await loadAuthenticated(owner);
        setTaskNote({ text: w.taskPriceChanged, tone: 'down' });
        return;
      }
      setTaskNote({ text: errCode === 'TASK_RUNS_CAP' ? w.taskRunsCap : w.taskUpdateFailed, tone: 'down' });
      return;
    }
    if (body && Array.isArray(body.tasks)) setTasksSurface(body);
  };

  const handleDeleteTask = async (task: AssistantTask) => {
    setTaskNote(null);
    const res = await fetch(`/api/v1/assistant/tasks/${encodeURIComponent(task.id)}`, {
      method: 'DELETE',
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    }).catch(() => null);
    if (!res || !res.ok) {
      setTaskNote({ text: w.taskUpdateFailed, tone: 'down' });
      return;
    }
    const surface = (await res.json().catch(() => null)) as AssistantTasksResponse | null;
    if (surface && Array.isArray(surface.tasks)) setTasksSurface(surface);
  };

  const markInboxNoteRead = (note: InboxRecord) => {
    if (!note.unread) return;
    setInbox((prev) => prev.map((row) => (row.id === note.id ? { ...row, unread: false } : row)));
    void fetch('/api/monitoring', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ read: note.id }),
    }).catch(() => undefined);
  };

  const rhythmLabels: Readonly<Record<TaskEveryId, string>> = {
    '5m': w.rhythm5m,
    '10m': w.rhythm10m,
    '30m': w.rhythm30m,
    '1h': w.rhythm1h,
    '1d': w.rhythm1d,
  };

  const primaryActionLabel = !connection ? w.connectAction : !proven ? w.proveAction : w.saveAction;

  return (
    <Page kind="cabinet" data-terminal="watch-screen">
      <PageHead title={shelves.agents} tabs={<AgentTabs value="watch" />} />

      <div className={wcss.modeRow}>
        <Segment
          label={w.modeLabel}
          value={mode}
          onChange={setMode}
          items={[
            { id: 'watch', label: w.modeWatch },
            { id: 'check', label: w.modeCheck },
          ]}
        />
        <QuietLink size="s" href="/futures/today">
          {w.dayListLink}
          <Icon name="arrow" size="s" />
        </QuietLink>
      </div>

      {mode === 'check' ? (
        <MarketCheckPanel />
      ) : (
        <ActionBody
          sideLabel={w.changedKick}
          side={
            <>
              <ChangedStrip compact />

              <Panel gap={12} label={w.inboxKick}>
                <Kick>{w.inboxKick}</Kick>
                {!connection ? (
                  <p className={wcss.mutedLine}>{w.connectHint}</p>
                ) : !proven ? (
                  <p className={wcss.mutedLine}>{w.proveHint}</p>
                ) : inbox.length === 0 ? (
                  <p className={wcss.mutedLine}>{w.inboxEmpty}</p>
                ) : (
                  <div className={wcss.rows}>
                    {inbox.map((note) => (
                      <Link
                        key={note.id}
                        href={terminalNoteHref(note)}
                        className={wcss.inboxRow}
                        onClick={() => markInboxNoteRead(note)}
                      >
                        <span className={wcss.inboxBar} data-unread={note.unread ? 'true' : undefined} aria-hidden="true" />
                        <span className={wcss.rowMain}>
                          <span className={wcss.rowTitle}>{note.title}</span>
                          <span className={wcss.rowDetail}>{note.reason}</span>
                        </span>
                        {note.unread ? <Chip tone="warn">{w.inboxUnread}</Chip> : null}
                      </Link>
                    ))}
                  </div>
                )}
              </Panel>
            </>
          }
        >
          {/* Main Panel 1: Dozor Rules & Channels (holds the single amber Action) */}
          <Panel tone="hi" pad="l" gap={16} label={w.watchHead}>
            <div className={wcss.panelHead}>
              <Title as="h2">{w.watchHead}</Title>
              <Info label={w.watchInfo}>{w.watchInfoText}</Info>
            </div>

            {!connection ? <p className={wcss.mutedLine}>{w.connectHint}</p> : !proven ? <p className={wcss.mutedLine}>{w.proveHint}</p> : null}

            <div className={wcss.sectionBlock}>
              <SwitchRow label={w.watchEnabled} on={enabled} onChange={setEnabled} />
            </div>

            {/* Perps Watch */}
            <div className={wcss.sectionBlock}>
              <Kick>{w.perpsKick}</Kick>
              <SwitchRow label={w.perpsToggle} on={perpsOn} onChange={setPerpsOn} disabled={!enabled} />
              {perpsOn && enabled ? (
                <>
                  <div className={wcss.gridTwo}>
                    <TextField
                      label={w.liqTiersLabel}
                      value={liqTiersText}
                      onChange={setLiqTiersText}
                      placeholder={w.liqTiersPlaceholder}
                      max={32}
                    />
                    <TextField
                      label={w.noStopLabel}
                      value={noStopText}
                      onChange={setNoStopText}
                      placeholder={w.noStopPlaceholder}
                      max={6}
                    />
                  </div>
                  <SwitchRow label={w.fundingFlipLabel} on={fundingFlip} onChange={setFundingFlip} />
                </>
              ) : null}
            </div>

            {/* Predictions / Pari Watch */}
            <div className={wcss.sectionBlock}>
              <Kick>{w.pariKick}</Kick>
              <SwitchRow label={w.pariToggle} on={pariOn} onChange={setPariOn} disabled={!enabled} />
              {pariOn && enabled ? (
                <div className={wcss.subSwitches}>
                  <SwitchRow label={w.pariLive} on={pariLive} onChange={setPariLive} />
                  <SwitchRow label={w.pariResolved} on={pariResolved} onChange={setPariResolved} />
                  <SwitchRow label={w.pariClaim} on={pariClaim} onChange={setPariClaim} />
                  <SwitchRow label={w.pariRefund} on={pariRefund} onChange={setPariRefund} />
                  <SwitchRow label={w.pariVoided} on={pariVoided} onChange={setPariVoided} />
                </div>
              ) : null}
            </div>

            {/* Held & Saved Coins Watch */}
            <div className={wcss.sectionBlock}>
              <Kick>{w.coinsKick}</Kick>
              <SwitchRow label={w.coinsToggle} on={coinsOn} onChange={setCoinsOn} disabled={!enabled} />
              {coinsOn && enabled ? (
                <div className={wcss.gridTwo}>
                  <TextField
                    label={w.coinMoveLabel}
                    value={coinMoveText}
                    onChange={setCoinMoveText}
                    placeholder={w.coinMovePlaceholder}
                    max={6}
                  />
                  <div className={wcss.rowMain}>
                    <SwitchRow label={w.coinNewsLabel} on={coinNews} onChange={setCoinNews} />
                    <p className={wcss.mutedLine}>{w.savedSynced(digits(String(mergedWatchedMints.length), lang))}</p>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Delivery Channels */}
            <div className={wcss.sectionBlock}>
              <Kick>{w.channelsKick}</Kick>
              <div className={wcss.channelRow}>
                <SwitchRow label={w.channelTelegram} on={chanTelegram} onChange={setChanTelegram} />
                <span className={wcss.mutedLine}>
                  {telegramLinked ? w.channelTelegramLinked : w.channelTelegramUnlinked}
                </span>
              </div>
              <div className={wcss.channelRow}>
                <SwitchRow label={w.channelPush} on={chanPush} onChange={setChanPush} />
                <div className={wcss.taskControls}>
                  <span className={wcss.mutedLine}>
                    {pushState.browsers > 0
                      ? w.channelPushCount(digits(String(pushState.browsers), lang))
                      : w.channelPushNone}
                  </span>
                  {pushState.configured ? (
                    <Quiet size="s" onClick={() => void handleEnableBrowserPush()}>
                      {w.channelPushEnable}
                    </Quiet>
                  ) : null}
                </div>
              </div>
              {pushNote ? <p className={wcss.mutedLine}>{pushNote}</p> : null}

              <Kick>{w.quietHoursLabel}</Kick>
              <div className={wcss.gridTwo}>
                <TextField
                  label={w.quietFrom}
                  value={quietFrom}
                  onChange={(v) => {
                    setQuietFrom(v);
                    setQuietBad(false);
                  }}
                  placeholder={w.quietTimePlaceholder}
                  max={5}
                  bad={quietBad}
                />
                <TextField
                  label={w.quietTo}
                  value={quietTo}
                  onChange={(v) => {
                    setQuietTo(v);
                    setQuietBad(false);
                  }}
                  placeholder={w.quietEndPlaceholder}
                  max={5}
                  bad={quietBad}
                />
              </div>
            </div>

            <div className={wcss.footRow}>
              {saveNote ? (
                <p className={wcss.statusNote} data-tone={saveNote.tone} role="status">
                  {saveNote.text}
                </p>
              ) : (
                <span />
              )}
              <Action full={false} busy={saving || proving} disabled={saving || proving} onClick={() => void handleSaveDozor()}>
                {primaryActionLabel}
              </Action>
            </div>
          </Panel>

          {/* Main Panel 2: Scheduled Agent Tasks (5m / 10m / 30m / 1h / daily at chosen time, no artificial task ceiling) */}
          <Panel gap={16} label={w.tasksTitle}>
            <div className={wcss.headStack}>
              <Kick>{w.tasksKick}</Kick>
              <Title as="h2">{w.tasksTitle}</Title>
            </div>

            {tasksSurface && tasksSurface.tasks.length > 0 ? (
              <div className={wcss.taskList}>
                {tasksSurface.tasks.map((task) => (
                  <div key={task.id} className={wcss.taskRow}>
                    <div className={wcss.rowMain}>
                      <span className={wcss.rowTitle}>{task.name}</span>
                      <div className={wcss.taskMeta}>
                        <Chip tone={task.status === 'active' ? 'ok' : 'plain'}>
                          {task.status === 'active' ? w.taskActive : w.taskPaused}
                        </Chip>
                        <span>{task.rhythm}</span>
                        <span>{w.taskRuns(digits(String(task.runs), lang))}</span>
                      </div>
                      {task.last?.headline ? <span className={wcss.rowDetail}>{task.last.headline}</span> : null}
                    </div>
                    <div className={wcss.taskControls}>
                      <Quiet size="s" onClick={() => void handleToggleTask(task)}>
                        {task.status === 'active' ? w.taskPause : w.taskResume}
                      </Quiet>
                      <Quiet size="s" onClick={() => void handleDeleteTask(task)}>
                        {w.taskDelete}
                      </Quiet>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className={wcss.mutedLine}>{w.tasksEmpty}</p>
            )}

            <div className={wcss.taskForm}>
              <Segment
                label={w.taskKindLabel}
                value={taskKind}
                onChange={setTaskKind}
                items={[
                  { id: 'question', label: w.taskKindQuestion },
                  { id: 'news', label: w.taskKindNews },
                  { id: 'move', label: w.taskKindMove },
                  { id: 'portfolio', label: w.taskKindPortfolio },
                ]}
              />

              {taskKind === 'question' ? (
                <TextField
                  label={w.taskQuestionLabel}
                  value={taskQuestion}
                  onChange={setTaskQuestion}
                  placeholder={w.taskQuestionPlaceholder}
                  max={300}
                />
              ) : taskKind === 'news' || taskKind === 'move' ? (
                <TextField
                  label={w.taskCoinLabel}
                  value={taskCoin}
                  onChange={setTaskCoin}
                  placeholder={w.taskCoinPlaceholder}
                  max={44}
                />
              ) : null}

              <Segment
                label={w.taskRhythmLabel}
                value={taskEvery}
                onChange={(next) => {
                  setTaskEvery(next);
                  setTaskNote(null);
                }}
                items={(['5m', '10m', '30m', '1h', '1d'] as const).map((id) => ({
                  id,
                  label: rhythmLabels[id],
                }))}
              />

              {taskEvery === '1d' ? (
                <TextField
                  label={w.taskTimeLabel}
                  value={taskTime}
                  onChange={(v) => {
                    setTaskTime(v);
                    setTaskTimeBad(false);
                  }}
                  placeholder={w.taskTimePlaceholder}
                  max={5}
                  bad={taskTimeBad}
                />
              ) : null}

              <SwitchRow label={w.taskOnlyNew} on={taskOnlyNew} onChange={setTaskOnlyNew} />

              <div className={wcss.footRow}>
                <span className={wcss.mutedLine}>
                  {selectedRhythm && !selectedRhythm.fits
                    ? w.taskRhythmNoFit
                    : tasksSurface !== null
                      ? tasksSurface.pricePerRun > 0 && selectedRhythm
                        ? w.taskPriceLine(
                            digits(String(tasksSurface.pricePerRun), lang),
                            digits(String(selectedRhythm.perDayCredits), lang),
                          )
                        : w.taskFreeLine
                      : ''}
                </span>
                <Quiet
                  size="s"
                  disabled={taskBusy || Boolean(selectedRhythm && !selectedRhythm.fits)}
                  onClick={() => void handleAddTask()}
                >
                  {w.taskAdd}
                </Quiet>
              </div>
              {taskNote ? (
                <p className={wcss.statusNote} data-tone={taskNote.tone} role="status">
                  {taskNote.text}
                </p>
              ) : null}
            </div>
          </Panel>
        </ActionBody>
      )}
    </Page>
  );
}
