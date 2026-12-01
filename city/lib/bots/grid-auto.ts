import { create } from 'zustand';
import { citySigner } from '../app-bridge/route.ts';

/**
 * «By itself» on the Grid: the person draws the grid once in «Orders», signs once, and walks away — the agent
 * places it from her smart account, collects what fills and places it again on the other side. The engine is
 * `lib/grid-auto/**`; this file is the window's half: the switch, the one approval, the grids the wallet runs, «Stop»
 * and «Revoke». Safety stays under the hood in one line; the rest is behind the «i».
 */

export type GridAutoMode = 'devnet' | 'mainnet' | 'closed';

/** Open on mainnet unless the switch says otherwise — `devnet` names devnet, any other word closes. */
export function gridAutoMode(value: string | undefined): GridAutoMode {
  const v = value?.trim().toLowerCase();
  if (!v || v === 'mainnet') return 'mainnet';
  return v === 'devnet' ? 'devnet' : 'closed';
}

/** The stops the ticket offers, percent under the band's lower price; 0 — none. */
export const GRID_STOPS = [0, 5, 10, 20] as const;

/** The stop's bounds, percent under the band — the engine's own (`lib/grid-auto/service.server.ts` `GRID_STOP_PCT`). */
export const GRID_STOP_BOUNDS = Object.freeze({ min: 0.5, max: 90 });

/**
 * Her stop as she types it: nothing, or 0 — none; a percent within the bounds (a comma or a point, one decimal) — that;
 * anything else — null, and the ticket says the bounds. The chips beside the field only fill it: the figure is hers.
 */
export function gridStopTyped(text: string): number | null {
  const typed = text.trim().replace(/%$/u, '').trim().replace(',', '.');
  if (!typed || /^0+(\.0+)?$/u.test(typed)) return 0;
  if (!/^\d{1,2}(\.\d)?$/u.test(typed)) return null;
  const pct = Number(typed);
  return pct >= GRID_STOP_BOUNDS.min && pct <= GRID_STOP_BOUNDS.max ? pct : null;
}

export const GRID_AUTO_MODE: GridAutoMode = gridAutoMode(process.env.NEXT_PUBLIC_RYNTRA_GRID_AUTO);

/** Whether «By itself» is drawn for a grid on this network: the public switch names that very network. */
export const gridAutoFor = (network: string | null | undefined, mode: GridAutoMode = GRID_AUTO_MODE): boolean => mode !== 'closed' && mode === network;

/** `checking` — the person's transactions went out and the chain has not shown them yet: the next read settles it. */
export type GridAutoStatus = 'signing' | 'partial' | 'working' | 'stopping' | 'checking' | 'expired' | 'stopped';

export type GridAutoRow = Readonly<{
  key: string;
  pool: string;
  coin: string;
  settings: string;
  vaultIndex: number;
  status: GridAutoStatus;
  /** Whether the chain still carries a rule of the grid; null — not read. */
  policies: boolean | null;
  /** Whether anything of the grid is still on the chain to take back; null — not read. */
  left: boolean | null;
  orders: number;
  vault: Readonly<{ coinRaw: string; quoteRaw: string; lamports: string }>;
  /** Unix seconds when the agent's rules end; null — they do not. No cap on any sum. */
  expiresAt: number | null;
  shape: Readonly<{ lower: number; upper: number; levels: number }>;
  amount: number;
  /** Her stop — percent under the band and its price; null — none. `halted` — it has ended the grid's round. */
  stop?: Readonly<{ pct: number; price: number }> | null;
  halted?: boolean;
}>;

/** A grid no longer at work whose money or rules the chain still carries: it stays on screen with «Take it back». */
export const gridAutoLeft = (row: Pick<GridAutoRow, 'status' | 'left'>): boolean => row.status !== 'working' && row.left === true;

/** The grids a window shows: at work, being stopped or checked, half-started, past their end, and any with something left. */
export const gridAutoShown = (row: GridAutoRow): boolean => row.status === 'working' || row.status === 'partial' || row.status === 'stopping' || row.status === 'checking' || row.status === 'expired' || gridAutoLeft(row);

/** The approval's SOL to the lamport, as the review counted it: all of it, what comes back, and its parts. */
export type GridAutoCost = Readonly<{ totalLamports: string; backLamports: string; parts: Readonly<Record<'vaultRent' | 'agentFees' | 'policies' | 'accounts' | 'smartAccount', string>> }>;

export type GridAutoPhase = 'idle' | 'building' | 'wallet' | 'sending' | 'done';
/** `partial` — the approval landed in part: the money is in the person's vault, the agent has no rules yet; `checking` — sent, the chain not read yet. */
export type GridAutoNotice = 'cancelled' | 'failed' | 'partial' | 'checking' | null;

/** How soon a window reads the grids again after the chain did not show what was sent. */
const CHECK_AGAIN_MS = 8_000;

type Connection = Readonly<{ wallet: unknown; address: string }>;

export type GridAutoStart = Readonly<{ pool: string; lower: number; upper: number; levels: number; amount: number; /** Her stop, percent under the band's lower price; absent — none. */ stopPct?: number }>;

/* This browser has run a grid by itself: its grids are read even where the switch is closed now — the way back stays. */
const SEEN = 'ryntra.grid-auto.seen.v1';
export function gridAutoSeen(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(SEEN) === '1';
  } catch {
    return false;
  }
}
function markSeen(): void {
  try {
    window.localStorage.setItem(SEEN, '1');
  } catch {
    /* A browser that keeps nothing reads its grids only while the switch is open. */
  }
}

type Store = {
  on: boolean;
  phase: GridAutoPhase;
  notice: GridAutoNotice;
  /** The last review's SOL, shown while the wallet asks. */
  cost: GridAutoCost | null;
  grids: readonly GridAutoRow[] | null;
  /** The grid whose stop, revoke or resume is being signed. */
  stopping: string | null;
  setOn: (on: boolean) => void;
  reset: () => void;
  start: (connection: Connection, input: GridAutoStart) => Promise<void>;
  resume: (connection: Connection, key: string) => Promise<void>;
  load: (owner: string) => Promise<void>;
  /** `deps.sign` — the wallet's signer for this stop (one approval with private deposits beside it); absent — the city's own. */
  stop: (connection: Connection, key: string, keep: boolean, deps?: Readonly<{ sign?: SignAll }>) => Promise<GridStopEnd>;
};

/** The wallet's «sign these together», as the city's signer takes it. */
export type SignAll = (input: Readonly<{ wallet: string; address: string; unsignedWireBase64: string[]; chain: string }>) => Promise<Readonly<{ ok: true; signedWireBase64: readonly string[] }> | Readonly<{ ok: false; reason: string }>>;

/**
 * How a stop ended: `done` — every transaction relayed and landed, or nothing was left to sign; `sent` — it
 * went out and the chain answered for only part of it; `checking` — it went out and the chain has not shown it yet;
 * `none` — nothing went out (the proof, the build or the wallet said no).
 */
export type GridStopEnd = 'done' | 'sent' | 'checking' | 'none';

const chain = () => (GRID_AUTO_MODE === 'devnet' ? 'solana:devnet' : 'solana:mainnet');

type Answer<T> = (T & { ok: true }) | Readonly<{ ok: false; code: string | null }>;

async function post<T>(body: Record<string, unknown>): Promise<Answer<T>> {
  try {
    const response = await fetch('/api/bots/grid-auto', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
    const json = (await response.json().catch(() => null)) as (T & { ok?: boolean; error?: { code?: unknown } }) | null;
    if (response.ok && json?.ok) return json as T & { ok: true };
    return { ok: false, code: typeof json?.error?.code === 'string' ? json.error.code : null };
  } catch {
    return { ok: false, code: null };
  }
}

/** Every change is the proven wallet's own (`lib/care/door.server.ts`): one signed message, none where the browser holds the proof. */
async function proven(connection: Connection): Promise<'ok' | 'cancelled' | 'failed'> {
  const { proveWallet } = await import('../trade/proof.ts');
  const proof = await proveWallet({ wallet: connection.wallet as string, address: connection.address });
  return proof.ok ? 'ok' : proof.state === 'declined' ? 'cancelled' : 'failed';
}

async function signAll(connection: Connection, unsigned: readonly string[], sign?: SignAll): Promise<readonly string[] | 'cancelled'> {
  const input = { wallet: connection.wallet as never, address: connection.address, unsignedWireBase64: [...unsigned], chain: chain() };
  const signed = sign ? await sign(input).catch(() => ({ ok: false as const, reason: 'signer' })) : await citySigner.signTransactions(input as never);
  return signed.ok ? (signed as { signedWireBase64: readonly string[] }).signedWireBase64 : 'cancelled';
}

export const useGridAuto = create<Store>((set, get) => {
  /** One approval: the review built, the wallet signs, the server relays — a landing in part told as it is. */
  const approve = async (connection: Connection, review: Record<string, unknown>) => {
    set({ phase: 'building', notice: null, cost: null });
    const proof = await proven(connection);
    if (proof !== 'ok') return set({ phase: 'idle', notice: proof });
    const built = await post<{ key: string; transactions: string[]; costs: GridAutoCost; stop?: { pct: number } | null }>({ action: 'review', owner: connection.address, ...review });
    if (!built.ok) return set({ phase: 'idle', notice: 'failed' });
    /* The grid is signed for only with the stop her ticket shows — another, or none where it shows one, asks the wallet nothing. */
    if (typeof review.stopPct === 'number' && built.stop?.pct !== review.stopPct) return set({ phase: 'idle', notice: 'failed' });
    set({ phase: 'wallet', cost: built.costs });
    markSeen();
    if (built.transactions.length) {
      const signed = await signAll(connection, built.transactions);
      if (signed === 'cancelled') return set({ phase: 'idle', notice: 'cancelled' });
      set({ phase: 'sending' });
      const sent = await post<{ signatures: string[] }>({ action: 'submit', owner: connection.address, key: built.key, signed });
      if (!sent.ok) {
        set({ phase: 'idle', notice: sent.code === 'GRID_PARTIAL' ? 'partial' : sent.code === 'GRID_CHECKING' ? 'checking' : 'failed' });
        if (sent.code === 'GRID_CHECKING') setTimeout(() => void get().load(connection.address), CHECK_AGAIN_MS);
        return void get().load(connection.address);
      }
    }
    set({ phase: 'done' });
    void get().load(connection.address);
  };
  return {
    on: false,
    phase: 'idle',
    notice: null,
    cost: null,
    grids: null,
    stopping: null,
    setOn: (on) => set({ on, notice: null, phase: get().phase === 'done' ? 'idle' : get().phase }),
    reset: () => set({ phase: 'idle', notice: null }),
    async start(connection, input) {
      if (get().phase !== 'idle' && get().phase !== 'done') return;
      await approve(connection, { ...input });
    },
    async resume(connection, key) {
      if (get().stopping || (get().phase !== 'idle' && get().phase !== 'done')) return;
      set({ stopping: key });
      try {
        await approve(connection, { resume: key });
      } finally {
        set({ stopping: null });
      }
    },
    async load(owner) {
      const status = await post<{ grids: GridAutoRow[] }>({ action: 'status', owner });
      if (!status.ok) return;
      if (status.grids.length) markSeen();
      set({ grids: status.grids });
    },
    async stop(connection, key, keep, deps = {}) {
      if (get().stopping) return 'none';
      set({ stopping: key, notice: null });
      try {
        const proof = await proven(connection);
        if (proof !== 'ok') {
          set({ notice: proof });
          return 'none';
        }
        const built = await post<{ transactions: string[] }>({ action: 'stop', owner: connection.address, key, keep });
        if (!built.ok) {
          set({ notice: 'failed' });
          return 'none';
        }
        /* Nothing left to sign: the grid is stopped and nothing comes back. */
        if (!built.transactions.length) return 'none';
        const signed = await signAll(connection, built.transactions, deps.sign);
        if (signed === 'cancelled') {
          /* Said no in the wallet: the grid works on as it did. */
          await post({ action: 'relay', owner: connection.address, key, signed: [], cancelled: true });
          set({ notice: 'cancelled' });
          return 'none';
        }
        const sent = await post({ action: 'relay', owner: connection.address, key, signed });
        if (sent.ok) return 'done';
        set({ notice: sent.code === 'GRID_CHECKING' ? 'checking' : 'failed' });
        if (sent.code === 'GRID_CHECKING') {
          setTimeout(() => void get().load(connection.address), CHECK_AGAIN_MS);
          return 'checking';
        }
        /* The relay refuses bytes it did not build before sending any (GRID_SIGNED); anything else may have landed in part. */
        return sent.code === 'GRID_SIGNED' ? 'none' : 'sent';
      } finally {
        set({ stopping: null });
        void get().load(connection.address);
      }
    },
  };
});

/* The dev hook the screens are taken through; never in a production build. */
if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') Object.assign(window, { __gridAuto: useGridAuto });
