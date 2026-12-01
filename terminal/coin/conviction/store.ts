import { create } from 'zustand';
import { engineCall } from '../../../city/lib/launch/engine.ts';
import {
  CHOICE_DEFAULT,
  bodyOf,
  builtOf,
  choiceKey,
  doorOf,
  holderGate,
  laddersOf,
  launchReadOf,
  passing,
  quoteOf,
  refusalOf,
  sentOf,
  withLadders,
  BYTES_LIFE_MS,
  NOT_SENT,
  settleOf,
  type Built,
  type Choice,
  type Door,
  type LaunchRead,
  type Quote,
  type Refusal,
  type Role,
} from './conviction-view.ts';
import { useIntent } from './intent.ts';

/**
 * «Conviction Pool» for people, its state: the launch as the engine reads it (`GET /api/v1/launch/{mint}`
 * and its ladders, `GET …/conviction`), whether the engine serves the package here (its answer to a quote), and the
 * one-signature sheet — the terms, the engine's quote of exactly them, the build, the wallet's one approval of every
 * transaction, and the engine's send. Nothing is counted, built or sent here: the engine builds the bytes,
 * the person's own wallet signs them, the engine sends them once.
 */

export type Connection = Readonly<{ wallet: string; address: string }>;
type Answer = Readonly<{ ok: true; data: unknown } | { ok: false; code: string; message: string }>;

export type ConvictionEngine = Readonly<{
  /**
   * Whether the mint is a Ryntra launch, by the engine's list of every launch (`GET /api/v1/launch/markets`,
   * one copy at the edge). `false` only where the list is whole — every launch read and under its cap; null — the list
   * did not answer or is not whole, so the launch itself is read as before.
   */
  isLaunch?: (mint: string) => Promise<boolean | null>;
  read: (mint: string) => Promise<Answer>;
  ladders: (mint: string) => Promise<Answer>;
  quote: (mint: string, body: unknown) => Promise<Answer>;
  build: (mint: string, body: unknown) => Promise<Answer>;
  submit: (mint: string, body: unknown) => Promise<Answer>;
  holdings: (mint: string, wallet: string) => Promise<Answer>;
}>;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** How long the sheet waits for the engine's send to answer (its route stops at a minute). */
const SUBMIT_MS = 75_000;
/** The Launch form asks before any coin exists: the probe names a mint that is no launch. */
export const PROBE_MINT = 'So11111111111111111111111111111111111111112';
/**
 * A probe asks a quote the contract accepts: a shut deployment answers
 * `NOT_OPEN` first of all; an open one goes on to its own answer — no launch, no coins — and the door stands open.
 */
export const PROBE_BODY = { owner: PROBE_MINT, x: 1.25, lockMonths: 6 } as const;

/** An answer the engine writes `{ ok: false, code }` into a 200 is a refusal all the same. */
function plain(answer: Answer): Answer {
  if (!answer.ok) return answer;
  const body = answer.data as { ok?: unknown; code?: unknown; message?: unknown } | null;
  if (body && body.ok === false) return { ok: false, code: typeof body.code === 'string' ? body.code : 'UNKNOWN', message: typeof body.message === 'string' ? body.message : '' };
  return answer;
}

/** How long the list of launches answers every coin of the page before it is asked again. */
const LAUNCHES_KEEP_MS = 10_000;
/** The most launches the engine's list holds (`MARKETS_LISTED`, `lib/launch/markets.server.ts`): a list this long may leave one out. */
const LAUNCHES_LISTED_MOST = 500;
/** A coin the whole list did not hold is asked about once more after this, while its page stays: a launch made a moment ago reaches the list within it. */
export const LAUNCH_RECHECK_MS = 45_000;
type Launches = Readonly<{ tokens: ReadonlySet<string>; whole: boolean }>;
let launchesKept: Readonly<{ at: number; list: Launches }> | null = null;
let launchesAsked: Promise<Launches | null> | null = null;

/** Tests start from no list kept. */
export function forgetLaunches(): void {
  launchesKept = null;
  launchesAsked = null;
}

/** The tokens of every Ryntra launch the engine's list holds, and whether it holds them all — asked once for every coin opened within its keep. */
function launchTokens(call: ReturnType<typeof engineCall>): Promise<Launches | null> {
  if (launchesKept && Date.now() - launchesKept.at < LAUNCHES_KEEP_MS) return Promise.resolve(launchesKept.list);
  launchesAsked ??= call<{ markets?: unknown; complete?: unknown; next?: unknown }>('/api/v1/launch/markets', { cache: 'default' })
    .then((answer) => {
      if (!answer.ok || !Array.isArray(answer.data?.markets)) return null;
      const rows = answer.data.markets;
      const tokens = new Set(rows.flatMap((row) => (row && typeof row === 'object' && typeof (row as { token?: unknown }).token === 'string' ? [(row as { token: string }).token] : [])));
      // Whole: every launch read (`complete`) and no further page (`next === null`, or legacy response under the cap) — only then is a missing coin no launch.
      const exhausted = answer.data.next === null || (answer.data.next === undefined && rows.length < LAUNCHES_LISTED_MOST);
      const list: Launches = { tokens, whole: answer.data.complete === true && exhausted };
      launchesKept = { at: Date.now(), list };
      return list;
    })
    .catch(() => null)
    .finally(() => {
      launchesAsked = null;
    });
  return launchesAsked;
}

export function httpConvictionEngine(fetcher: typeof fetch = (input, init) => fetch(input, init)): ConvictionEngine {
  const call = engineCall(fetcher);
  const at = (mint: string) => `/api/v1/launch/${mint}/conviction`;
  const refuse = (): Promise<Answer> => Promise.resolve({ ok: false, code: 'VALIDATION_ERROR', message: '' });
  const post = (path: string, body: unknown, init: RequestInit = {}) => call<unknown>(path, { method: 'POST', body: JSON.stringify(body), ...init }).then(plain);
  return {
    isLaunch: async (mint) => {
      const list = await launchTokens(call);
      if (!list) return null;
      if (list.tokens.has(mint)) return true;
      return list.whole ? false : null;
    },
    read: (mint) => (BASE58.test(mint) ? call<unknown>(`/api/v1/launch/${mint}`).then(plain) : refuse()),
    ladders: (mint) => (BASE58.test(mint) ? call<unknown>(at(mint)).then(plain) : refuse()),
    quote: (mint, body) => (BASE58.test(mint) ? post(`${at(mint)}/quote`, body) : refuse()),
    build: (mint, body) => (BASE58.test(mint) ? post(`${at(mint)}/build`, body) : refuse()),
    // A send that hangs past the route's own minute is let go here and read as no answer — the sheet waits on the chain.
    submit: (mint, body) => (BASE58.test(mint) ? post(`${at(mint)}/submit`, body, { signal: AbortSignal.timeout(SUBMIT_MS) }) : refuse()),
    holdings: (mint, wallet) => (BASE58.test(mint) && BASE58.test(wallet) ? call<unknown>(`/api/v1/launch/${mint}/wallet/${wallet}`).then(plain) : refuse()),
  };
}

export type SignMany = (connection: Connection, chain: string, unsigned: readonly string[]) => Promise<Readonly<{ ok: true; signed: readonly string[] } | { ok: false }>>;

export type ConvictionEnv = Readonly<{ engine: ConvictionEngine; sign: SignMany }>;

let env: ConvictionEnv | null = null;
const browserEnv = (): ConvictionEnv => ({
  engine: httpConvictionEngine(),
  sign: async (connection, chain, unsigned) => {
    // The city's one door to a signature, loaded with the first one: a test or a read never reaches a wallet. A door
    // that throws — its code not loaded after a release, the app's bridge gone — signed nothing.
    try {
      const { citySigner } = await import('../../../city/lib/app-bridge/route.ts');
      const signed = await citySigner.signTransactions({ wallet: connection.wallet, address: connection.address, unsignedWireBase64: [...unsigned], chain } as never);
      return signed.ok ? { ok: true, signed: signed.signedWireBase64 } : { ok: false };
    } catch {
      return { ok: false };
    }
  },
});
const convictionEnv = (): ConvictionEnv => (env ??= browserEnv());

/** Tests and the stand put their own reach here. */
export function setConvictionEnv(next: Partial<ConvictionEnv>): void {
  env = { ...convictionEnv(), ...next };
}

/* ---------------------------------------------------------------- the launch and the door, per coin */

export type CoinRead = Readonly<{ status: 'reading' | 'ready' | 'none'; read: LaunchRead | null; door: Door }>;
const NOTHING: CoinRead = { status: 'reading', read: null, door: 'reading' };

type Reads = { coins: Readonly<Record<string, CoinRead>>; formDoor: Door };
export const useConvictionReads = create<Reads>(() => ({ coins: {}, formDoor: 'reading' }));

const asked = new Map<string, Promise<void>>();
/** The coins the list was asked about again: once each. */
const rechecked = new Set<string>();
let recheckTimer: (run: () => void, ms: number) => void = (run, ms) => {
  setTimeout(run, ms);
};
/** Tests run the recheck at once, or never. */
export function setRecheckTimer(next: (run: () => void, ms: number) => void): void {
  recheckTimer = next;
}
/** The newest read of each coin: an older one that finishes later writes nothing. */
const reads = new Map<string, number>();

/**
 * The coin's launch, its ladders and its door, read once for the page — again with `fresh`, after a ladder lands — and
 * again on the next mount where a blip (the network, the engine's hour) stood in the way. A blip never shuts the door
 * and never wipes what was read before: only the engine's own `NOT_OPEN` shuts it.
 */
export function readCoin(mint: string, fresh = false): Promise<void> {
  const was = asked.get(mint);
  if (was && !fresh) return was;
  const turn = (reads.get(mint) ?? 0) + 1;
  reads.set(mint, turn);
  const put = (part: Partial<CoinRead>) => {
    if (reads.get(mint) !== turn) return;
    useConvictionReads.setState((st) => ({ coins: { ...st.coins, [mint]: { ...(st.coins[mint] ?? NOTHING), ...part } } }));
  };
  if (!fresh) put({});
  const { engine } = convictionEnv();
  const job = (async () => {
    // A coin the list of launches does not hold is no launch — its own read is not asked (it answered «not
    // found» on every coin's page, a red line in the console). With no list, the launch is read as before.
    const listed = engine.isLaunch ? await engine.isLaunch(mint).catch(() => null) : null;
    if (listed === false) {
      asked.delete(mint);
      put({ status: 'none', read: null, door: 'closed' });
      // A launch made a moment ago may not be in the list yet: asked once more while the page stays.
      if (!rechecked.has(mint)) {
        rechecked.add(mint);
        recheckTimer(() => void readCoin(mint, true), LAUNCH_RECHECK_MS);
      }
      return;
    }
    const view = await engine.read(mint);
    const launch = view.ok ? launchReadOf(view.data) : null;
    // Only a Ryntra launch has ladders and a door to ask: any other coin's screen never asks the package at all.
    if (!launch) {
      asked.delete(mint);
      if (passing(view)) {
        if (!useConvictionReads.getState().coins[mint]?.read) put({ status: 'none' });
        return;
      }
      put({ status: 'none', read: null, door: 'closed' });
      return;
    }
    // The door is asked again where the last read found no launch: «closed» then said only that.
    const was = useConvictionReads.getState().coins[mint];
    const known = was?.status === 'ready' ? was.door : 'reading';
    const [ladders, probe] = await Promise.all([engine.ladders(mint), known === 'open' || known === 'closed' ? Promise.resolve(null) : engine.quote(mint, PROBE_BODY)]);
    const shut = probe && !passing(probe) ? { door: doorOf(probe) } : {};
    put({ status: 'ready', read: withLadders(launch, ladders.ok ? laddersOf(ladders.data) : null), ...shut });
    if ((probe && passing(probe)) || !ladders.ok) asked.delete(mint);
  })().catch(() => {
    asked.delete(mint);
    if (!useConvictionReads.getState().coins[mint]?.read) put({ status: 'none' });
  });
  asked.set(mint, job);
  return job;
}

export function useCoinRead(mint: string): CoinRead {
  return useConvictionReads((st) => st.coins[mint] ?? NOTHING);
}

let formAsked: Promise<void> | null = null;

/** Whether the Launch form shows the creator's switch: the engine's door, asked once for the page (again after a blip). */
export function readFormDoor(): Promise<void> {
  formAsked ??= convictionEnv()
    .engine.quote(PROBE_MINT, PROBE_BODY)
    .then((answer) => {
      if (passing(answer)) {
        formAsked = null;
        return;
      }
      useConvictionReads.setState({ formDoor: doorOf(answer) });
    })
    .catch(() => {
      formAsked = null;
    });
  return formAsked;
}

/* ---------------------------------------------------------------- a send not answered, kept until the chain settles it */

/**
 * A send the engine did not answer as landed or refused: kept per coin and wallet in this browser (`localStorage`) — a
 * reload, another coin's sheet, a closed sheet never let it go — until the coin's ladders show its NFT (it landed) or a
 * whole read shows the chain past its bytes' height without it (it never will). While it stands, nothing is built again
 * for that coin and wallet.
 */
export type Waiting = Readonly<{
  mint: string;
  owner: string;
  role: Role;
  nftMint: string | null;
  lastValidBlockHeight: number | null;
  /** The bytes' whole life, from when this device got them (its own clock), with a margin. */
  until: number;
  signatures: readonly string[];
  symbol: string;
  floorPriceUsd: number;
  endsAt: number | null;
}>;

export const WAITING_KEY = 'ryntra.terminal.conviction.sent.v1';
export { WAITING_KEEP_MS };
const waitingKey = (mint: string, owner: string) => `${mint}:${owner}`;
/** A kept send no read could settle in this long is let go — said as not known, never as «did not go through». */
const WAITING_KEEP_MS = 60 * 60_000;

/** Every tab of this browser keeps it (`localStorage`): a second tab opened on the coin builds nothing over it either. */
const shelf = (): Storage | undefined => (globalThis as { localStorage?: Storage }).localStorage;
const alive = (one: Waiting | undefined, now = Date.now()): boolean => Boolean(one && typeof one.until === 'number' && now < one.until + WAITING_KEEP_MS);

function allWaiting(): Record<string, Waiting> {
  try {
    const parsed = JSON.parse(shelf()?.getItem(WAITING_KEY) ?? '{}') as Record<string, Waiting>;
    const now = Date.now();
    return Object.fromEntries(Object.entries(parsed).filter(([, one]) => alive(one, now)));
  } catch {
    return {};
  }
}
function keepWaiting(all: Record<string, Waiting>): void {
  try {
    shelf()?.setItem(WAITING_KEY, JSON.stringify(all));
  } catch {
    // A tab that keeps nothing: the send lives in this page only.
  }
}
const memoryWaiting = new Map<string, Waiting>();

export function waitingFor(mint: string, owner: string): Waiting | null {
  const kept = allWaiting()[waitingKey(mint, owner)] ?? memoryWaiting.get(waitingKey(mint, owner));
  return kept && alive(kept) ? kept : null;
}
function holdWaiting(one: Waiting): void {
  memoryWaiting.set(waitingKey(one.mint, one.owner), one);
  keepWaiting({ ...allWaiting(), [waitingKey(one.mint, one.owner)]: one });
}
function dropWaiting(mint: string, owner: string): void {
  memoryWaiting.delete(waitingKey(mint, owner));
  const all = allWaiting();
  delete all[waitingKey(mint, owner)];
  keepWaiting(all);
}

/* ---------------------------------------------------------------- the sheet */

export type Phase = 'idle' | 'quoting' | 'quoted' | 'refused' | 'building' | 'signing' | 'sending' | 'pending' | 'done' | 'failed';
/** While one of these stands, the sheet's terms and its close wait: a signature may be out. */
export const HELD: ReadonlySet<Phase> = new Set(['building', 'signing', 'sending']);
/** Nothing is built from these: the ladder landed, or a send was not answered and the chain settles it first. */
const SETTLED: ReadonlySet<Phase> = new Set(['done', 'pending']);

export type Landed = Readonly<{ symbol: string; floorPriceUsd: number; until: number | null; signatures: readonly string[] }>;

type Sheet = {
  mint: string | null;
  open: boolean;
  choice: Choice;
  /** What the wallet holds of the coin, raw — a holder always names an amount of it. */
  tokenRaw: string | null;
  /** The wallet the balance was read for. */
  who: Connection | null;
  quote: Readonly<{ key: string; value: Quote }> | null;
  phase: Phase;
  refusal: Refusal | null;
  landed: Landed | null;
  /** The send not answered that this sheet waits on. */
  sent: Waiting | null;
  /** The terms were filled from the person's sentence to their agent, and not changed since. */
  filled: boolean;
  show: (mint: string, choice?: Partial<Choice>, filled?: boolean) => void;
  close: () => void;
  choose: (next: Partial<Choice>) => void;
  /** The sheet for this coin and wallet: a send kept as not answered is taken up, never built over. */
  resume: (mint: string, owner: string | null) => void;
  holdings: (mint: string, connection: Connection | null) => Promise<void>;
  ask: (connection: Connection, role: Role | null) => Promise<void>;
  press: (connection: Connection, network: string, role: Role | null) => Promise<void>;
  check: () => Promise<void>;
  again: () => void;
};

let ticket = 0;
/** The terms whose quote is being asked now. */
let asking: string | null = null;
/** One read of the ladders at a time settles a send. */
let checking: Promise<void> | null = null;

const landedOf = (one: Waiting): Landed => ({ symbol: one.symbol, floorPriceUsd: one.floorPriceUsd, until: one.endsAt, signatures: one.signatures });

export const useHold = create<Sheet>((set, get) => {
  /** A send settled as landed: the ladder stands, the creator's word from the Launch form is kept no longer. */
  const land = (one: Waiting) => {
    dropWaiting(one.mint, one.owner);
    if (one.role === 'creator') useIntent.getState().forget(one.mint);
    if (get().mint === one.mint && get().sent?.owner === one.owner) set({ phase: 'done', refusal: null, landed: landedOf(one), sent: null });
    // The coin's line and its holders' tally are read again: the ladder that landed stands in them.
    void readCoin(one.mint, true);
  };
  return {
    mint: null,
    open: false,
    choice: CHOICE_DEFAULT,
    tokenRaw: null,
    who: null,
    quote: null,
    phase: 'idle',
    refusal: null,
    landed: null,
    sent: null,
    filled: false,
    show: (mint, choice, filled = false) => {
      const st = get();
      const same = st.mint === mint;
      // A signature out, or a send not yet settled: the sheet opens on it as it is, never over it.
      if (same && (HELD.has(st.phase) || st.phase === 'pending')) return set({ open: true });
      // Another coin's signature out: its sheet keeps it — this one opens only once it is done.
      if (!same && HELD.has(st.phase)) return;
      ticket += 1;
      set({ mint, open: true, filled, choice: { ...(same ? st.choice : CHOICE_DEFAULT), ...choice }, quote: same ? st.quote : null, phase: 'idle', refusal: null, landed: null, sent: null, ...(same ? {} : { tokenRaw: null, who: null }) });
    },
    close: () => {
      if (HELD.has(get().phase)) return;
      ticket += 1;
      set({ open: false, phase: get().phase === 'done' ? 'idle' : get().phase, landed: null });
    },
    choose: (next) => {
      if (HELD.has(get().phase) || SETTLED.has(get().phase)) return;
      // The person's own change: the agent's mark goes, and a part of the wallet chosen lets a said count go.
      set((st) => ({ filled: false, choice: { ...st.choice, ...('share' in next ? { custom: null } : {}), ...next }, ...(st.phase === 'refused' || st.phase === 'failed' ? { phase: 'idle' as const, refusal: null } : {}) }));
    },
    resume: (mint, owner) => {
      const st = get();
      if (st.mint !== mint || HELD.has(st.phase)) return;
      const kept = owner ? waitingFor(mint, owner) : null;
      if (kept) {
        if (st.phase !== 'pending' || st.sent?.owner !== owner) set({ phase: 'pending', refusal: 'pending', sent: kept });
        return;
      }
      // A send kept for another wallet is not this wallet's: its sheet starts from the terms.
      if (st.phase === 'pending' && st.sent?.owner !== owner) set({ phase: 'idle', refusal: null, sent: null });
    },
    holdings: async (mint, connection) => {
      if (!connection) return set({ tokenRaw: null, who: null });
      set({ who: connection });
      const answer = await convictionEnv().engine.holdings(mint, connection.address);
      const st = get();
      if (st.mint !== mint || st.who?.address !== connection.address) return;
      const value = answer.ok ? (answer.data as { tokenRaw?: unknown } | null)?.tokenRaw : null;
      const tokenRaw = typeof value === 'string' && /^\d+$/.test(value) ? value : null;
      // A new balance, or a new wallet, lets an earlier refusal go: the quote is asked of what stands now.
      const fresh = st.phase === 'refused' || st.phase === 'failed' ? { phase: 'idle' as const, refusal: null } : {};
      if (tokenRaw === null) return set({ tokenRaw: null, ...(HELD.has(st.phase) || SETTLED.has(st.phase) ? {} : { phase: 'refused' as const, refusal: 'offline' as const }) });
      set({ tokenRaw, ...fresh });
    },
    ask: async (connection, role) => {
      const st = get();
      // A refusal stands until the terms change or the person asks again: it is never asked over and over by itself.
      if (!st.mint || HELD.has(st.phase) || SETTLED.has(st.phase) || st.phase === 'refused' || st.phase === 'failed') return;
      const gate = holderGate(role, st.choice.share, st.tokenRaw, st.choice.custom);
      if (gate === 'wait') return;
      if (gate === 'none') return set({ phase: 'refused', refusal: 'noCoins', quote: null });
      const key = choiceKey(connection.address, st.choice, role, st.tokenRaw);
      if (st.quote?.key === key && st.phase === 'quoted') return;
      if (st.phase === 'quoting' && asking === key) return;
      asking = key;
      const mine = (ticket += 1);
      set({ phase: 'quoting', refusal: null });
      const answer = await convictionEnv().engine.quote(st.mint, bodyOf(connection.address, st.choice, role, st.tokenRaw));
      if (mine !== ticket) return;
      const quote = answer.ok ? quoteOf(answer.data) : null;
      if (quote) return set({ phase: 'quoted', quote: { key, value: quote } });
      set({ phase: 'refused', refusal: answer.ok ? 'unknown' : refusalOf(answer.code), quote: null });
    },
    press: async (connection, network, role) => {
      const st = get();
      if (!st.mint || HELD.has(st.phase) || SETTLED.has(st.phase) || holderGate(role, st.choice.share, st.tokenRaw, st.choice.custom) !== 'ask') return;
      const mint = st.mint;
      // A send of this coin and wallet not yet settled — in this sheet, another coin's, before a reload: nothing is built.
      const kept = waitingFor(mint, connection.address);
      if (kept) return set({ phase: 'pending', refusal: 'pending', sent: kept });
      const mine = (ticket += 1);
      const { engine, sign } = convictionEnv();
      const body = bodyOf(connection.address, st.choice, role, st.tokenRaw);
      set({ phase: 'building', refusal: null });
      const answer = await engine.build(mint, body);
      // The bytes' life is counted from this device getting them, on its own clock.
      const gotAt = Date.now();
      const built: Built | null = answer.ok ? builtOf(answer.data) : null;
      if (mine !== ticket) return;
      if (!built) return set({ phase: 'refused', refusal: answer.ok ? 'unknown' : refusalOf(answer.code) });
      // Kept from the build on — before the wallet is asked, before the send leaves: another tab building the same coin
      // for the same wallet waits on it; an answer that never comes back — a dropped line, a reload — still holds it.
      const waiting: Waiting = {
        mint,
        owner: connection.address,
        role: built.quote.role,
        nftMint: built.nftMint,
        lastValidBlockHeight: built.lastValidBlockHeight,
        until: gotAt + BYTES_LIFE_MS,
        signatures: [],
        symbol: built.quote.coin.symbol,
        floorPriceUsd: built.quote.floorPriceUsd,
        endsAt: built.quote.schedule?.endsAt ?? null,
      };
      holdWaiting(waiting);
      set({ phase: 'signing', quote: { key: choiceKey(connection.address, st.choice, role, st.tokenRaw), value: built.quote } });
      const signed = await sign(connection, network, built.unsigned);
      // Nothing signed, nothing sent: the kept send goes with the refusal.
      if (!signed.ok) {
        dropWaiting(mint, connection.address);
        return mine === ticket ? set({ phase: 'refused', refusal: 'declined' }) : undefined;
      }
      if (mine !== ticket) return;
      set({ phase: 'sending', sent: waiting });
      const answered = await engine.submit(mint, { buildId: built.buildId, owner: connection.address, signedWireBase64: [...signed.signed] });
      const outcome = answered.ok ? sentOf(answered.data) : null;
      const now = { ...waiting, signatures: outcome?.signatures ?? [] };
      // The engine's own «nothing was sent»: the sheet may build again at once.
      if (!answered.ok && NOT_SENT.has(answered.code)) {
        dropWaiting(mint, connection.address);
        return mine === ticket ? set({ phase: 'failed', refusal: refusalOf(answered.code), sent: null }) : undefined;
      }
      if (outcome?.state === 'CONFIRMED') return land(now);
      if (outcome?.state === 'FAILED') {
        // The engine says one did not land and those after it were not sent: what landed before it stays.
        dropWaiting(mint, connection.address);
        return mine === ticket ? set({ phase: 'failed', refusal: now.signatures.length ? 'partly' : 'didNotGo', sent: null }) : undefined;
      }
      // PENDING, a send already taken (`LAUNCH_BUILD_USED`), or no answer of the engine's at all: it may have gone out.
      holdWaiting(now);
      if (mine === ticket) set({ phase: 'pending', refusal: 'pending', sent: now });
      return get().check();
    },
    check: async () => {
      if (checking) return checking;
      const st = get();
      if (st.phase !== 'pending' || !st.mint || !st.sent) return;
      const one = st.sent;
      checking = (async () => {
        const answer = await convictionEnv().engine.ladders(one.mint);
        const settled = settleOf(one, answer.ok ? laddersOf(answer.data) : null, Date.now());
        // Another sheet took over meanwhile: the kept send still settles, its own sheet says it.
        if (settled === 'landed') return land(one);
        const mine = () => get().phase === 'pending' && get().sent?.mint === one.mint && get().sent?.owner === one.owner;
        if (settled === 'dead') {
          dropWaiting(one.mint, one.owner);
          if (mine()) set({ phase: 'failed', refusal: one.signatures.length ? 'partly' : 'didNotGo', sent: null });
          return;
        }
        // Kept as long as a tab keeps it, and no read could settle it: let go, said as not known — look in the wallet.
        if (!alive(one)) {
          dropWaiting(one.mint, one.owner);
          if (mine()) set({ phase: 'failed', refusal: 'unclear', sent: null });
        }
      })().finally(() => {
        checking = null;
      });
      return checking;
    },
    again: () => {
      const st = get();
      if (HELD.has(st.phase) || SETTLED.has(st.phase)) return;
      set({ phase: 'idle', refusal: null });
      // The balance did not come: it is asked again with the quote.
      if (st.tokenRaw === null && st.who && st.mint) void get().holdings(st.mint, st.who);
    },
  };
});
