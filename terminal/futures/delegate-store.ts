import { create } from 'zustand';
import { citySigner } from '@/city/lib/app-bridge/route';
import { setOrderDelegate } from '@/city/lib/exchange/flag';
import { MAX_SIGNABLE_WINDOW_MS, mayOpenWallet, signableWindowClosed } from '@/lib/solana/blockhash-life';

import { deviceKey, deviceKeysSupported, forgetDeviceKey, keyTrades, makeDeviceKey, signWire, type DeviceKey } from './delegate-key';

/**
 * Trades in one tap on the Futures screen: whether this device's key is the wallet's Phoenix delegate now,
 * and the two moves the wallet signs for it — «on» (the key named, topped up with SOL for its fees, the TP/SL account
 * opened if missing) and «off» (the wallet named again, then the key's SOL brought back to the wallet and the key
 * forgotten). While the chain names the key, the Exchange's orders go signed by it (`setOrderDelegate`) — never one that
 * brings margin from the wallet, and never past what the engine checked byte for byte.
 *
 * The chain decides, not this store: a status read says whether the key is the delegate; an order the engine refuses
 * because the chain names another key turns the switch off here and builds the order again for the wallet.
 */
export type DelegatePhase = 'idle' | 'building' | 'wallet' | 'sending' | 'sweeping' | 'failed';

type Status = Readonly<{
  open: boolean;
  account: boolean;
  active: boolean;
  elsewhere: boolean;
  /** The account's swap lock as the chain holds it; null — not read. */
  swapLocked: boolean | null;
  keyLamports: number | null;
  low: boolean;
  floatLamports: number;
  enableLamports: number;
}>;

type Wallet = Readonly<{ wallet: string; address: string }>;

type DelegateStore = {
  /** WebCrypto makes Ed25519 keys here; null — not asked yet. Without it the switch is not shown. */
  supported: boolean | null;
  owner: string | null;
  key: DeviceKey | null;
  status: Status | null;
  phase: DelegatePhase;
  /** What the last move was: the switch says «turning off» while it goes. */
  action: 'enable' | 'stop' | null;
  /** The engine's code when the last move did not go; the ticket says it in its own words. */
  code: string | null;
  /** Another wallet's state is forgotten; this one's key and status are read. */
  follow: (owner: string | null) => Promise<void>;
  /** The chain's word on the key; `quiet` — a read inside a move, which brings nothing back by itself. */
  read: (options?: Readonly<{ quiet?: boolean }>) => Promise<void>;
  enable: (connection: Wallet) => Promise<void>;
  stop: (connection: Wallet) => Promise<void>;
};

const BASE = '/api/solana/futures/delegate';
const BUILD_MS = 30_000;
const SEND_MS = 65_000;

const post = (path: string, body: unknown, ms: number) =>
  fetch(path, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ms),
  });

const codeOf = async (answer: Response): Promise<string> => {
  const body = (await answer.json().catch(() => null)) as { error?: { code?: unknown } } | null;
  return typeof body?.error?.code === 'string' ? body.error.code : `HTTP_${answer.status}`;
};

const declined = (reason: string) => /reject|declin|denied|cancel|closed before signing/i.test(reason);

type Signed = Readonly<{ ok: true; wire: string }> | Readonly<{ ok: false; declined: boolean; late?: boolean }>;
type Built = Readonly<{ nothing?: unknown; transaction?: unknown; ticket?: unknown; signableMs?: unknown }>;

/** The wallet's signature over the bytes, waited for only as long as they can still be sent. */
async function walletSigned(connection: Wallet, unsigned: string, windowMs: number): Promise<Signed> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Signed>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, declined: false, late: true }), windowMs);
  });
  const asked = citySigner
    .signTransaction({ wallet: connection.wallet, address: connection.address, unsignedWireBase64: unsigned, chain: 'solana:mainnet' })
    .then((answer): Signed => (answer.ok ? { ok: true, wire: answer.signedWireBase64 } : { ok: false, declined: declined(answer.reason) }))
    .catch((): Signed => ({ ok: false, declined: false }));
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}

const atLeastZero = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

function statusOf(body: unknown): Status | null {
  const raw = body as Partial<Record<keyof Status, unknown>> | null;
  if (!raw || typeof raw.open !== 'boolean' || typeof raw.active !== 'boolean') return null;
  return {
    open: raw.open,
    account: raw.account === true,
    active: raw.active,
    elsewhere: raw.elsewhere === true,
    swapLocked: typeof raw.swapLocked === 'boolean' ? raw.swapLocked : null,
    keyLamports: atLeastZero(raw.keyLamports),
    low: raw.low === true,
    floatLamports: atLeastZero(raw.floatLamports) ?? 0,
    enableLamports: atLeastZero(raw.enableLamports) ?? 0,
  };
}

/** A move's end: landed, nothing to do on the chain, or sent with no answer yet (the chain is then asked). */
type Moved = Readonly<{ ok: true; landed: 'yes' | 'nothing' | 'unknown' }> | Readonly<{ ok: false; code: string | null }>;

/**
 * One move from a build to the chain's answer: built (twice at most, when the bytes came too late to sign in time),
 * signed — by the wallet, or for the sweep by the device's key — sent once. «Nothing» — the chain already shows it.
 */
async function move(body: Readonly<{ action: 'enable' | 'stop' | 'sweep'; owner: string; key?: string }>, sign: (unsigned: string, windowMs: number) => Promise<Signed>, onWallet: () => void): Promise<Moved> {
  let built: Built | null = null;
  let receivedAtMs = 0;
  let signableMs = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const answer = await post(BASE, body, BUILD_MS);
    if (!answer.ok) return { ok: false, code: await codeOf(answer) };
    built = (await answer.json().catch(() => null)) as Built | null;
    receivedAtMs = Date.now();
    signableMs = Math.min(atLeastZero(built?.signableMs) ?? MAX_SIGNABLE_WINDOW_MS, MAX_SIGNABLE_WINDOW_MS);
    if (built?.nothing === true || mayOpenWallet({ receivedAtMs, signableMs })) break;
  }
  if (built?.nothing === true) return { ok: true, landed: 'nothing' };
  if (typeof built?.transaction !== 'string' || typeof built.ticket !== 'string') return { ok: false, code: 'BAD_ANSWER' };
  if (!mayOpenWallet({ receivedAtMs, signableMs })) return { ok: false, code: 'TICKET_EXPIRED' };
  onWallet();
  const signed = await sign(built.transaction, Math.max(0, receivedAtMs + signableMs - Date.now()));
  if (signed.ok && signableWindowClosed({ receivedAtMs, signableMs })) return { ok: false, code: 'TICKET_EXPIRED' };
  if (!signed.ok) return { ok: false, code: signed.declined ? null : signed.late ? 'TICKET_EXPIRED' : 'WALLET' };
  const sent = await post(`${BASE}/submit`, { ticket: built.ticket, signed: [signed.wire] }, SEND_MS);
  if (!sent.ok) return { ok: false, code: await codeOf(sent) };
  const state = ((await sent.json().catch(() => null)) as { state?: unknown } | null)?.state;
  return state === 'FAILED' ? { ok: false, code: 'FAILED' } : { ok: true, landed: state === 'LANDED' ? 'yes' : 'unknown' };
}

/** How long a move's word is waited for on the chain before the screen says it is not through yet. */
const SETTLE_MS = [1_500, 3_000, 5_000, 8_000] as const;
/** After an «on», a key that is not the delegate yet is left alone this long: its SOL is not swept back meanwhile. */
const ENABLE_GRACE_MS = 120_000;
/** The key's SOL is brought back by itself only when it holds more than the sweep's own fee and this much. */
const SWEEP_MIN_LAMPORTS = 10_000;

export const useDelegate = create<DelegateStore>((set, get) => {
  /** The Exchange's orders go signed by the key exactly while the chain names it on a locked account, for this wallet only. */
  const wire = () => {
    const { owner, key, status } = get();
    if (!owner || !key || !keyTrades(status)) return setOrderDelegate(null);
    setOrderDelegate({
      owner,
      signer: key.address,
      sign: async (unsigned) => {
        const signed = await signWire(unsigned, key);
        return signed ? { ok: true, signed } : { ok: false };
      },
      refused: (code) => {
        // The chain names another key, or the key's SOL is spent: the switch says so; the order goes to the wallet.
        if (get().owner !== owner) return;
        if (code === 'DELEGATE_NEEDS_SOL') set({ status: get().status ? { ...get().status!, low: true } : null });
        // The key is named but the account has no swap lock: «Renew» sets it.
        else if (code === 'DELEGATE_UNLOCKED') set({ status: get().status ? { ...get().status!, swapLocked: false } : null });
        else set({ status: get().status ? { ...get().status!, active: false } : null });
        wire();
        void get().read();
      },
    });
  };
  const mine = (owner: string) => get().owner === owner;
  /** When this wallet last turned «on» here: a key not named yet is not swept back meanwhile. */
  let enabledAt = 0;
  let sweeping = false;

  /** The chain read again until it shows what a move asked for, a few times; false — not through yet. */
  const settle = async (owner: string, done: (status: Status) => boolean): Promise<boolean> => {
    for (const ms of SETTLE_MS) {
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (!mine(owner)) return false;
      await get().read({ quiet: true });
      const status = get().status;
      if (status && done(status)) return true;
    }
    return false;
  };

  /**
   * The key's SOL back to this wallet, signed by the key itself — never a wallet window. A move like any other: the
   * switch waits while it goes, and «on» and «off» do not start meanwhile. Only for a key the chain does not name the
   * delegate (the server refuses the live one too). The key itself is kept — an empty kept key costs nothing and is the
   * one «on» names again; only «off» forgets it, after a fresh read shows it empty and not the delegate.
   */
  const sweep = async (owner: string, key: DeviceKey): Promise<boolean> => {
    if (sweeping) return false;
    sweeping = true;
    try {
      const swept = await move({ action: 'sweep', owner, key: key.address }, async (unsigned) => {
        const signed = await signWire(unsigned, key);
        return signed ? { ok: true, wire: signed } : { ok: false, declined: false };
      }, () => {});
      return swept.ok;
    } catch {
      return false;
    } finally {
      sweeping = false;
    }
  };

  /** A sweep started by a read, as a move: nothing else moves until it is through. */
  const sweepAlone = async (owner: string, key: DeviceKey): Promise<void> => {
    if (get().phase !== 'idle' || !mine(owner)) return;
    set({ phase: 'sweeping', action: null, code: null });
    await sweep(owner, key);
    if (mine(owner) && get().phase === 'sweeping') set({ phase: 'idle' });
    await get().read({ quiet: true });
  };

  return {
    supported: null,
    owner: null,
    key: null,
    status: null,
    phase: 'idle',
    action: null,
    code: null,
    follow: async (owner) => {
      if (get().owner === owner && (owner === null || get().status !== null)) return;
      set({ owner, key: null, status: null, phase: 'idle', action: null, code: null });
      setOrderDelegate(null);
      if (!owner) return;
      if (get().supported === null) set({ supported: await deviceKeysSupported() });
      if (!get().supported || !mine(owner)) return;
      const key = await deviceKey(owner);
      if (!mine(owner)) return;
      set({ key });
      await get().read();
    },
    read: async (options) => {
      const { owner, key } = get();
      if (!owner) return;
      try {
        const answer = await post(BASE, { action: 'status', owner, ...(key ? { key: key.address } : {}) }, BUILD_MS);
        const status = answer.ok ? statusOf(await answer.json().catch(() => null)) : null;
        if (!mine(owner) || get().key?.address !== key?.address) return;
        // A read that failed keeps what was known: the switch never flips on a network hiccup.
        if (status) set({ status });
        // A move that was not through yet and now shows on the chain: its line goes.
        const { phase, code, action } = get();
        if (status && phase === 'failed' && code === 'NOT_LANDED' && (action === 'enable' ? status.active : !status.active)) set({ phase: 'idle', code: null });
      } catch {
        /* Read again on the next mount or move. */
      }
      wire();
      // A key the chain does not name — «off» here or elsewhere, another app's delegate — with SOL left on it: brought
      // back to the wallet by the key itself. Never during a move, never right after an «on» that has not shown yet.
      const status = get().status;
      if (!options?.quiet && key && status?.account && !status.active && (status.keyLamports ?? 0) > SWEEP_MIN_LAMPORTS && get().phase === 'idle' && Date.now() - enabledAt > ENABLE_GRACE_MS) {
        void sweepAlone(owner, key);
      }
    },
    enable: async (connection) => {
      const owner = connection.address;
      if (!mine(owner) || (get().phase !== 'idle' && get().phase !== 'failed')) return;
      set({ phase: 'building', action: 'enable', code: null });
      try {
        // The key this wallet already keeps here (another tab may have made it), else a new one — never one over the other.
        const key = get().key ?? (await makeDeviceKey(owner));
        if (!mine(owner)) return;
        set({ key });
        enabledAt = Date.now();
        const done = await move({ action: 'enable', owner, key: key.address }, (unsigned, windowMs) => walletSigned(connection, unsigned, windowMs), () => set({ phase: 'wallet' }));
        if (!mine(owner)) return;
        if (!done.ok) {
          set({ phase: done.code === null ? 'idle' : 'failed', code: done.code });
        } else {
          set({ phase: 'sending' });
          // On only once the chain names the key on a locked account: until then the trades go through the wallet as before.
          const shown = done.landed === 'nothing' ? true : await settle(owner, (status) => status.active && status.swapLocked !== false);
          if (mine(owner)) set({ phase: shown ? 'idle' : 'failed', code: shown ? null : 'NOT_LANDED' });
        }
      } catch {
        if (mine(owner)) set({ phase: 'failed', code: 'NETWORK' });
      }
      await get().read({ quiet: true });
    },
    stop: async (connection) => {
      const owner = connection.address;
      if (!mine(owner) || (get().phase !== 'idle' && get().phase !== 'failed')) return;
      // From the first tap of «off» no order goes signed by the key.
      setOrderDelegate(null);
      set({ phase: 'building', action: 'stop', code: null });
      try {
        const done = await move({ action: 'stop', owner }, (unsigned, windowMs) => walletSigned(connection, unsigned, windowMs), () => set({ phase: 'wallet' }));
        if (!mine(owner)) return;
        if (!done.ok) {
          set({ phase: done.code === null ? 'idle' : 'failed', code: done.code });
          await get().read({ quiet: true });
          return;
        }
        set({ phase: 'sweeping' });
        // The key's SOL comes back only once the chain no longer names it: a «Stop» not through yet keeps the key.
        const off = done.landed === 'yes' || done.landed === 'nothing' ? true : await settle(owner, (status) => !status.active);
        if (!mine(owner)) return;
        if (!off) {
          set({ phase: 'failed', code: 'NOT_LANDED' });
          await get().read({ quiet: true });
          // A «Stop» that lands later: read once more in a while, which brings the key's SOL back by itself.
          setTimeout(() => {
            if (mine(owner)) void get().read();
          }, 20_000);
          return;
        }
        const key = get().key;
        if (key && (await sweep(owner, key)) && mine(owner)) {
          // Forgotten only when a fresh read shows the key empty and still not the delegate — never one «on» just named.
          await get().read({ quiet: true });
          const status = get().status;
          if (mine(owner) && get().key?.address === key.address && status && !status.active && (status.keyLamports ?? 0) <= SWEEP_MIN_LAMPORTS) {
            await forgetDeviceKey(owner);
            if (mine(owner)) set({ key: null });
          }
        }
        if (mine(owner)) set({ phase: 'idle', code: null });
      } catch {
        if (mine(owner)) set({ phase: 'failed', code: 'NETWORK' });
      }
      await get().read({ quiet: true });
    },
  };
});
