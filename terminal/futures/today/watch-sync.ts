import { create } from 'zustand';
import type { Lang } from '@/city/lib/i18n/langs';
import { proveWallet, type ProofOutcome } from '@/city/lib/trade/proof';
import { proofCanAct, revalidateWalletFact, walletFact } from '@/lib/account/wallet-proof-store.client';
import { currentDaySymbols, dayOf, hydrateDayList, replaceDayList } from './day-list';

/**
 * Client store for futures day-list watching (`/api/solana/futures/day-list`) and the scheduled daily brief
 * (`/api/v1/assistant/brief`). Gates reads and mutations against the active wallet's proven session (`walletFact` /
 * `proofCanAct`) so switching accounts in Phantom/Solflare never reads or mutates the prior wallet's server settings,
 * serializes pin/unpin syncs so rapid clicks never race out of order, and asks for one signed message (never a
 * transaction) only when the trader explicitly acts.
 */

export type RecentDayAlert = Readonly<{
  id: string;
  symbol: string;
  title: string;
  reason: string;
  href: string;
  createdAt: string;
  unread: boolean;
}>;

export type DayWatchState = Readonly<{
  owner: string | null;
  exists: boolean;
  day: string;
  symbols: readonly string[];
  enabled: boolean;
  channels: Readonly<{ telegram: boolean; push: boolean }>;
  locale: 'en' | 'uk';
  recent: readonly RecentDayAlert[];
}>;

export type BriefScheduleState = Readonly<{
  enabled: boolean;
  time: string;
  zone: string;
  locale: 'en' | 'uk';
  nextAt: string | null;
  quiet: boolean;
}>;

export type WatchError = 'declined' | 'failed' | null;

type Connection = Readonly<{ wallet: string; address: string }>;

const DAY_API = '/api/solana/futures/day-list';
const BRIEF_API = '/api/v1/assistant/brief';

export const BRIEF_TIME_OPTIONS: readonly string[] = [
  '06:00',
  '06:30',
  '07:00',
  '07:30',
  '08:00',
  '08:30',
  '09:00',
  '09:30',
  '10:00',
  '11:00',
  '12:00',
  '14:00',
  '16:00',
  '18:00',
  '20:00',
  '21:00',
];

export function browserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.length <= 64) return tz;
  } catch {
    /* Fallback to Kyiv. */
  }
  return 'Europe/Kyiv';
}

export function timeOptionsWith(current: string): readonly string[] {
  if (BRIEF_TIME_OPTIONS.includes(current)) return BRIEF_TIME_OPTIONS;
  return [...BRIEF_TIME_OPTIONS, current].sort();
}

function parseDayWatch(raw: unknown): DayWatchState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.day !== 'string' || !Array.isArray(obj.symbols) || typeof obj.enabled !== 'boolean') return null;
  const channels = obj.channels && typeof obj.channels === 'object' ? (obj.channels as Record<string, unknown>) : {};
  const recentRaw = Array.isArray(obj.recent) ? obj.recent : [];
  const recent: RecentDayAlert[] = recentRaw.flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const r = row as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.symbol !== 'string' || typeof r.title !== 'string' || typeof r.href !== 'string') return [];
    return [
      {
        id: r.id,
        symbol: r.symbol,
        title: r.title,
        reason: typeof r.reason === 'string' ? r.reason : '',
        href: r.href,
        createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
        unread: r.unread === true,
      },
    ];
  });
  return {
    owner: typeof obj.owner === 'string' ? obj.owner : null,
    exists: obj.exists !== false,
    day: obj.day,
    symbols: obj.symbols.filter((s): s is string => typeof s === 'string'),
    enabled: obj.enabled,
    channels: { telegram: channels.telegram !== false, push: channels.push !== false },
    locale: obj.locale === 'uk' ? 'uk' : 'en',
    recent,
  };
}

function parseBrief(raw: unknown): BriefScheduleState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const settings = obj.settings && typeof obj.settings === 'object' ? (obj.settings as Record<string, unknown>) : null;
  const next = obj.next && typeof obj.next === 'object' ? (obj.next as Record<string, unknown>) : null;
  if (!settings || typeof settings.enabled !== 'boolean' || typeof settings.time !== 'string' || typeof settings.zone !== 'string') return null;
  return {
    enabled: settings.enabled,
    time: settings.time,
    zone: settings.zone,
    locale: settings.locale === 'uk' ? 'uk' : 'en',
    nextAt: typeof next?.at === 'string' ? next.at : null,
    quiet: next?.quiet === true,
  };
}

type Store = {
  owner: string | null;
  status: 'idle' | 'reading' | 'proof' | 'ready' | 'failed';
  busy: boolean;
  error: WatchError;
  watch: DayWatchState | null;
  brief: BriefScheduleState | null;
  read: (owner: string, lang: Lang, force?: boolean, options?: Readonly<{ hydrate?: boolean }>) => Promise<void>;
  saveWatch: (
    connection: Connection,
    lang: Lang,
    input: Readonly<{ symbols: readonly string[]; enabled: boolean; channels?: Readonly<{ telegram: boolean; push: boolean }> }>,
  ) => Promise<boolean>;
  syncSymbolsIfEnabled: (owner: string, lang: Lang, readSymbols: () => readonly string[]) => Promise<void>;
  syncAfterToggle: (owner: string, lang: Lang, readSymbols?: () => readonly string[]) => Promise<void>;
  saveBrief: (
    connection: Connection,
    lang: Lang,
    input: Readonly<{ enabled: boolean; time: string; zone?: string }>,
  ) => Promise<boolean>;
  reset: () => void;
};

let readTicket = 0;
let saveTicket = 0;
let lastReadOwner: string | null = null;
let readInFlight: Promise<void> | null = null;

/** Single-flight queue for serialized symbol syncs so rapid pin/unpin clicks never race out of order. */
let syncRunning = false;
let syncQueued: Readonly<{ owner: string; lang: Lang; readSymbols: () => readonly string[] }> | null = null;

async function reqJson(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: unknown }> {
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...init,
      headers: {
        accept: 'application/json',
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
      },
    });
    const body = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

async function knownWalletFact() {
  const current = walletFact();
  if (current.status === 'known') return current;
  return revalidateWalletFact().catch(() => walletFact());
}

/** Ensures the browser holds an active mutation proof for `connection.address` before sending any PUT. */
async function ensureMutationProof(connection: Connection, fresh = false): Promise<ProofOutcome> {
  const fact = fresh ? await revalidateWalletFact({ fresh: true }).catch(() => walletFact()) : await knownWalletFact();
  if (proofCanAct(fact, connection.address)) return { ok: true };
  return proveWallet(connection);
}

export const useDayWatch = create<Store>((set, get) => ({
  owner: null,
  status: 'idle',
  busy: false,
  error: null,
  watch: null,
  brief: null,

  read: async (owner, lang, force = false, options) => {
    const st = get();
    if (st.owner === owner && !force) {
      if (st.status === 'ready') return;
      if (st.status === 'reading' && readInFlight) {
        await readInFlight;
        return;
      }
    }
    const switchedOwner = lastReadOwner !== null && lastReadOwner !== owner;
    if (switchedOwner) {
      /* Immediately clear the previous wallet's local day-list pins so they never leak into the new wallet (even before proof). */
      replaceDayList(dayOf(Date.now()), []);
    }
    const my = ++readTicket;
    set({
      owner,
      status: 'reading',
      error: null,
      ...(st.owner === owner ? {} : { watch: null, brief: null }),
    });
    const locale = lang === 'uk' ? 'uk' : 'en';
    const work = (async () => {
      const fact = await knownWalletFact();
      if (my !== readTicket) return;
      /* Never read another wallet's cookie-backed server settings after switching accounts inside an extension. */
      if (fact.status === 'known' && fact.provenAddress !== owner) {
        lastReadOwner = owner;
        set({ status: 'proof', watch: null, brief: null });
        return;
      }
      const [dayRes, briefRes] = await Promise.all([
        reqJson(`${DAY_API}?locale=${locale}`),
        reqJson(`${BRIEF_API}?locale=${locale}`),
      ]);
      if (my !== readTicket) return;
      if (dayRes.status === 401 || briefRes.status === 401) {
        lastReadOwner = owner;
        set({ status: 'proof', watch: null, brief: null });
        return;
      }
      const rawWatch = dayRes.ok ? parseDayWatch(dayRes.body) : null;
      /* Guard against a cookie belonging to a different wallet even if walletFact was stale. */
      if (rawWatch && rawWatch.owner && rawWatch.owner !== owner) {
        lastReadOwner = owner;
        set({ status: 'proof', watch: null, brief: null });
        return;
      }
      const watch = rawWatch;
      const brief = briefRes.ok ? parseBrief(briefRes.body) : null;
      if (!watch && !brief) {
        set({ status: 'failed' });
        return;
      }
      lastReadOwner = owner;
      if (options?.hydrate !== false && watch) {
        if (switchedOwner) {
          replaceDayList(watch.day, watch.symbols);
        } else if (watch.symbols.length > 0) {
          hydrateDayList(watch.day, watch.symbols);
        }
      }
      set({ status: 'ready', watch, brief });
    })();
    readInFlight = work;
    try {
      await work;
    } finally {
      if (readInFlight === work) readInFlight = null;
    }
  },

  saveWatch: async (connection, lang, input) => {
    if (get().busy) return false;
    const my = ++saveTicket;
    const locale = lang === 'uk' ? 'uk' : 'en';
    set({ owner: connection.address, busy: true, error: null });
    let shouldSyncAfter = false;
    try {
      /* Verify active mutation proof matches `connection.address` BEFORE sending PUT (prevents mutating prior wallet). */
      const initialProof = await ensureMutationProof(connection);
      if (my !== saveTicket) return false;
      if (!initialProof.ok) {
        set({ error: initialProof.state === 'declined' ? 'declined' : 'failed' });
        return false;
      }
      const sendPut = () => {
        const latestSymbols = currentDaySymbols();
        const symbols = latestSymbols.length > 0 || input.symbols.length === 0 ? latestSymbols : input.symbols;
        return reqJson(`${DAY_API}?locale=${locale}`, {
          method: 'PUT',
          body: JSON.stringify({
            day: dayOf(Date.now()),
            symbols: [...symbols],
            enabled: input.enabled,
            channels: input.channels ?? get().watch?.channels ?? { telegram: true, push: true },
            locale,
          }),
        });
      };
      let res = await sendPut();
      if (my !== saveTicket) return false;
      if (res.status === 401) {
        const retryProof = await ensureMutationProof(connection, true);
        if (my !== saveTicket) return false;
        if (!retryProof.ok) {
          set({ error: retryProof.state === 'declined' ? 'declined' : 'failed' });
          return false;
        }
        res = await sendPut();
        if (my !== saveTicket) return false;
      }
      const parsed = res.ok ? parseDayWatch(res.body) : null;
      if (!parsed || (parsed.owner && parsed.owner !== connection.address)) {
        set({ error: 'failed' });
        return false;
      }
      lastReadOwner = connection.address;
      set({ owner: connection.address, status: 'ready', watch: parsed, error: null });
      const latestNow = currentDaySymbols();
      if (parsed.enabled && (latestNow.length !== parsed.symbols.length || latestNow.some((s, i) => s !== parsed.symbols[i]))) {
        shouldSyncAfter = true;
      }
      if (!get().brief) void get().read(connection.address, lang, true, { hydrate: false });
      return true;
    } finally {
      if (my === saveTicket) set({ busy: false });
      if (shouldSyncAfter) void get().syncSymbolsIfEnabled(connection.address, lang, currentDaySymbols);
    }
  },

  syncSymbolsIfEnabled: async (owner, lang, readSymbols) => {
    syncQueued = { owner, lang, readSymbols };
    if (syncRunning) return;
    syncRunning = true;
    try {
      while (syncQueued) {
        const job = syncQueued;
        syncQueued = null;
        const st = get();
        if (st.owner !== job.owner || st.status !== 'ready' || !st.watch?.enabled || st.busy) continue;
        /* Never silently PUT unless the active mutation proof matches `job.owner`. */
        if (!proofCanAct(walletFact(), job.owner)) {
          set({ status: 'proof', error: 'failed' });
          continue;
        }
        const symbols = job.readSymbols();
        const prev = st.watch.symbols;
        if (prev.length === symbols.length && prev.every((s, i) => s === symbols[i])) continue;
        const myRead = readTicket;
        const locale = job.lang === 'uk' ? 'uk' : 'en';
        const res = await reqJson(`${DAY_API}?locale=${locale}`, {
          method: 'PUT',
          body: JSON.stringify({
            day: dayOf(Date.now()),
            symbols: [...symbols],
            enabled: st.watch.enabled,
            channels: st.watch.channels,
            locale,
          }),
        });
        if (myRead !== readTicket || get().owner !== job.owner) continue;
        if (res.status === 401) {
          set({ status: 'proof', error: 'failed' });
          continue;
        }
        const parsed = res.ok ? parseDayWatch(res.body) : null;
        if (parsed && (!parsed.owner || parsed.owner === job.owner)) {
          set({ watch: parsed, error: null });
        } else {
          set({ error: 'failed' });
        }
      }
    } finally {
      syncRunning = false;
    }
  },

  syncAfterToggle: async (owner, lang, readSymbols = currentDaySymbols) => {
    const st = get();
    if (st.owner !== owner || st.status === 'idle' || st.status === 'reading') {
      await get().read(owner, lang, false, { hydrate: false });
    }
    await get().syncSymbolsIfEnabled(owner, lang, readSymbols);
  },

  saveBrief: async (connection, lang, input) => {
    if (get().busy) return false;
    const my = ++saveTicket;
    const locale = lang === 'uk' ? 'uk' : 'en';
    set({ owner: connection.address, busy: true, error: null });
    try {
      /* Verify active mutation proof matches `connection.address` BEFORE sending PUT (prevents mutating prior wallet). */
      const initialProof = await ensureMutationProof(connection);
      if (my !== saveTicket) return false;
      if (!initialProof.ok) {
        set({ error: initialProof.state === 'declined' ? 'declined' : 'failed' });
        return false;
      }
      const payload = JSON.stringify({
        enabled: input.enabled,
        time: input.time,
        zone: input.zone ?? get().brief?.zone ?? browserTimeZone(),
        locale,
      });
      let res = await reqJson(`${BRIEF_API}?locale=${locale}`, { method: 'PUT', body: payload });
      if (my !== saveTicket) return false;
      if (res.status === 401) {
        const retryProof = await ensureMutationProof(connection, true);
        if (my !== saveTicket) return false;
        if (!retryProof.ok) {
          set({ error: retryProof.state === 'declined' ? 'declined' : 'failed' });
          return false;
        }
        res = await reqJson(`${BRIEF_API}?locale=${locale}`, { method: 'PUT', body: payload });
        if (my !== saveTicket) return false;
      }
      const parsed = res.ok ? parseBrief(res.body) : null;
      if (!parsed) {
        set({ error: 'failed' });
        return false;
      }
      lastReadOwner = connection.address;
      /*
       * When enabling the daily brief from `/futures/today`, first read the server's existing day-list record so we
       * NEVER wipe an already-active watch (`enabled: true`, symbols, channels) from another device or pre-proof state.
       * Only create an initial `enabled: false` futures opt-in record if none exists yet on the server.
       */
      let nextWatch = get().watch;
      if (input.enabled) {
        const existingRes = await reqJson(`${DAY_API}?locale=${locale}`);
        if (my !== saveTicket) return false;
        const existing = existingRes.ok ? parseDayWatch(existingRes.body) : null;
        if (existing && (!existing.owner || existing.owner === connection.address)) {
          if (existing.exists) {
            nextWatch = existing;
            if (existing.symbols.length > 0) hydrateDayList(existing.day, existing.symbols);
          } else {
            const createRes = await reqJson(`${DAY_API}?locale=${locale}`, {
              method: 'PUT',
              body: JSON.stringify({
                day: dayOf(Date.now()),
                symbols: [...currentDaySymbols()],
                enabled: false,
                channels: existing.channels,
                locale,
              }),
            });
            if (my === saveTicket && createRes.ok) {
              const created = parseDayWatch(createRes.body);
              if (created && (!created.owner || created.owner === connection.address)) nextWatch = created;
            }
          }
        }
      }
      if (my !== saveTicket) return false;
      set({ owner: connection.address, status: 'ready', brief: parsed, watch: nextWatch, error: null });
      if (!nextWatch) void get().read(connection.address, lang, true, { hydrate: false });
      return true;
    } finally {
      if (my === saveTicket) set({ busy: false });
    }
  },

  reset: () => {
    readTicket += 1;
    saveTicket += 1;
    syncQueued = null;
    readInFlight = null;
    set({ owner: null, status: 'idle', busy: false, error: null, watch: null, brief: null });
  },
}));
