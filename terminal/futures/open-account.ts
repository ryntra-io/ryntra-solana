import { create } from 'zustand';
import { citySigner } from '@/city/lib/app-bridge/route';
import { MAX_SIGNABLE_WINDOW_MS, mayOpenWallet, signableWindowClosed } from '@/lib/solana/blockhash-life';

/**
 * The person's Phoenix account, opened by the ticket's first tap (`app/api/solana/futures/account/open`): the wallet
 * pays the account's rent once and signs, Phoenix adds its own signature and sends — no invite, no trip to Phoenix's
 * site, and the screen never says «account». Whether accounts open here is the server's answer; until it answers, and
 * where it does not, the old step stands — Phoenix's own site.
 *
 * Phoenix's record of a new account follows the chain by seconds, so after the registration lands the account is read
 * again on a schedule until it shows (`settling`); the server checks the chain itself, so a tap meanwhile never builds a
 * second registration.
 */
export type OpenPhase = 'idle' | 'building' | 'wallet' | 'opening' | 'settling' | 'failed';

type Wallet = Readonly<{ wallet: string; address: string }>;

type OpenAccount = {
  /** Accounts open from the ticket here. Null — not asked yet. */
  open: boolean | null;
  /** What the wallet pays once, and keeps beside it for its first deposit, in lamports; shown before the first tap. */
  costLamports: number | null;
  headroomLamports: number | null;
  phase: OpenPhase;
  /** The wallet the phase is for: another wallet's phase is never shown or waited on. */
  owner: string | null;
  /** The engine's code when the last opening did not go: the ticket says it in its own words. */
  code: string | null;
  /** The wallet whose account was just opened here: the ticket says once that the trade is the next tap. */
  openedFor: string | null;
  read: () => Promise<void>;
  /** The first tap: build, the wallet's signature, Phoenix's send, then `reread` until `there()` says the account shows. */
  start: (connection: Wallet, follow: Readonly<{ reread: () => Promise<void>; there: () => boolean }>) => Promise<void>;
  /** The trade's own tap: the line about the account just opened has done its work. */
  settled: () => void;
};

const BASE = '/api/solana/futures/account/open';
const BUILD_MS = 30_000;
const SEND_MS = 65_000;
/** The re-reads after the registration lands or may still land: Phoenix's record catches up within seconds. */
const FOLLOW_MS = [0, 3_000, 6_000, 12_000, 20_000] as const;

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

/** The person said no in the wallet (or closed it): nothing to say. Any other failure is the wallet's and is said. */
const declined = (reason: string) => /reject|declin|denied|cancel|closed before signing/i.test(reason);

type Signed = Readonly<{ ok: true; wire: string }> | Readonly<{ ok: false; declined: boolean; late?: boolean }>;
type BuildAnswer = Readonly<{ there?: unknown; transaction?: unknown; ticket?: unknown; signableMs?: unknown }>;

/** The wallet's signature over the bytes, waited for only as long as they can still be sent. */
async function signed(connection: Wallet, unsigned: string, windowMs: number): Promise<Signed> {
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const positive = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);
const atLeastZero = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

export const useOpenAccount = create<OpenAccount>((set, get) => ({
  open: null,
  costLamports: null,
  headroomLamports: null,
  phase: 'idle',
  owner: null,
  code: null,
  openedFor: null,
  read: async () => {
    if (get().open === true) return;
    try {
      const answer = await fetch(BASE, { cache: 'no-store', headers: { accept: 'application/json' } });
      const body = (await answer.json().catch(() => null)) as { open?: unknown; costLamports?: unknown; headroomLamports?: unknown } | null;
      const cost = positive(body?.costLamports);
      set({ open: answer.ok && body?.open === true && cost !== null, costLamports: cost, headroomLamports: positive(body?.headroomLamports) });
    } catch {
      // Asked again on the next mount: one failed read does not close the path for the session.
      set({ open: false });
    }
  },
  start: async (connection, follow) => {
    // Another wallet's flow gives way to this one's tap: its remaining steps stop on `mine()`.
    const { phase, owner: running } = get();
    const owner = connection.address;
    if (running === owner && (phase === 'building' || phase === 'wallet' || phase === 'opening' || phase === 'settling')) return;
    set({ phase: 'building', code: null, owner, openedFor: null });
    const mine = () => get().owner === owner;
    const fail = (code: string) => {
      if (mine()) set({ phase: 'failed', code });
    };
    /** The account is read again until it shows; it did — the next tap is the trade. */
    const settle = async (code: string | null) => {
      set({ phase: 'settling' });
      for (let at = 0; at < FOLLOW_MS.length; at += 1) {
        await sleep(FOLLOW_MS[at]! - (at === 0 ? 0 : FOLLOW_MS[at - 1]!));
        if (!mine()) return;
        await follow.reread().catch(() => {});
        if (follow.there()) {
          set({ phase: 'idle', code: null, openedFor: owner });
          return;
        }
      }
      if (code) fail(code);
      else set({ phase: 'idle', code: null });
    };
    try {
      // Bytes that reached the browser too late to be signed in time are built again, once, before the wallet opens.
      let body: BuildAnswer | null = null;
      let receivedAtMs = 0;
      let signableMs = 0;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const built = await post(BASE, { owner }, BUILD_MS);
        if (!mine()) return;
        if (!built.ok) return fail(await codeOf(built));
        body = (await built.json().catch(() => null)) as BuildAnswer | null;
        receivedAtMs = Date.now();
        // Zero is a window: bytes with no time left are built again, not signed for the full window.
        signableMs = Math.min(atLeastZero(body?.signableMs) ?? MAX_SIGNABLE_WINDOW_MS, MAX_SIGNABLE_WINDOW_MS);
        if (body?.there === true || mayOpenWallet({ receivedAtMs, signableMs })) break;
      }
      if (body?.there === true) return settle(null);
      if (typeof body?.transaction !== 'string' || typeof body.ticket !== 'string') return fail('BAD_ANSWER');
      if (!mayOpenWallet({ receivedAtMs, signableMs })) return fail('TICKET_EXPIRED');
      set({ phase: 'wallet' });
      const wallet = await signed(connection, body.transaction, Math.max(0, receivedAtMs + signableMs - Date.now()));
      if (!mine()) return;
      // Signed past the bytes' life: they cannot land — nothing is sent, the next tap builds fresh ones.
      if (wallet.ok && signableWindowClosed({ receivedAtMs, signableMs })) return fail('TICKET_EXPIRED');
      if (!wallet.ok) {
        // A no in the wallet moves nothing and says nothing; a wallet that could not sign is said.
        if (wallet.declined) set({ phase: 'idle', code: null });
        else fail(wallet.late ? 'TICKET_EXPIRED' : 'WALLET');
        return;
      }
      set({ phase: 'opening' });
      const sent = await post(`${BASE}/submit`, { ticket: body.ticket, signed: [wallet.wire] }, SEND_MS);
      if (!mine()) return;
      if (sent.ok) return settle(null);
      const code = await codeOf(sent);
      // Sent, not yet seen landing: it may still land — followed, not offered again.
      if (code === 'NOT_LANDED' || code === 'HTTP_504') return settle('NOT_LANDED');
      return fail(code);
    } catch {
      // A send cut off on its way may still have gone: followed, as one that has not landed yet.
      if (mine() && get().phase === 'opening') return settle('NOT_LANDED');
      fail('NETWORK');
    }
  },
  settled: () => set({ openedFor: null }),
}));
