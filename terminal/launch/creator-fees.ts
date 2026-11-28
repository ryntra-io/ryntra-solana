import { create } from 'zustand';
import type { LaunchClaimReviewResponse } from '@/lib/api/v1/contract';
import { claimReady, type ClaimReady } from '@/city/lib/launch/berth';
import { runClaim, type ClaimPhase } from '@/city/lib/launch/berth-flow';
import { berthEngine } from '@/city/lib/launch/berth-store';
import { launchWallet, useLaunch } from '@/city/lib/launch/district';
import type { Network } from '@/city/lib/launch/engine';
import type { Signer } from '@/city/lib/launch/flow';
import { cityLaunchOpen } from '@/city/lib/launch/gate';
import { WSOL } from '@/lib/privacy/earn/plan';
import type { SignMany } from '@/lib/privacy/income/along';
import { gridSolIn } from '@/lib/privacy/income/grid-back';
import { runBeside } from '@/terminal/earn/private/beside';
import { poolEndOfClaim } from '@/terminal/earn/private/step-end';
import { privateModeOpen } from '@/terminal/ui';

/**
 * «Take» of a creator's fees on her coin's row in «Launch → My coins»: the engine's own claim
 * (`/api/v1/launch/{mint}/claim/{review,build,submit}`, run by `city/lib/launch/berth-flow.ts` `runClaim` — nothing of
 * it changed here), what it takes now as the engine's Review says it. Where income goes private, the fees go into her
 * private balance in the same wallet approval (`terminal/earn/private/beside.ts`): the deposit is of what the Review
 * counted — fees only grow until the claim lands — SOL less the claim's own network fees, and it goes out only once that
 * much arrived. Builds, signs and keeps nothing itself.
 */

type Connection = Readonly<{ wallet: string; address: string }>;

/** The cabinet's row is not read here: the Review alone decides, and without one there is no button. */
const NO_ROW = { claimable: false, earnings: null } as const;

/** What «Take» may take now on a coin, by the engine's Review; null — not read, or nothing to take. */
export function takeOf(review: LaunchClaimReviewResponse | null | undefined): Extract<ClaimReady, { can: true }> | null {
  if (!review) return null;
  const ready = claimReady(NO_ROW, review);
  return ready.can ? ready : null;
}

/** The wallet's «sign these together» from the launch wallet's signer, and back. */
const manyOf = (signer: Signer): SignMany => async (input) => {
  const answer = await signer.sign(input.unsignedWireBase64, input.chain as Network);
  return answer.ok ? { ok: true, signedWireBase64: answer.signed } : answer;
};
const signerOf = (base: Signer, sign: SignMany): Signer => ({
  ...base,
  sign: async (wires, chain) => {
    const answer = await sign({ wallet: base.wallet, address: base.address, unsignedWireBase64: [...wires], chain });
    return answer.ok ? { ok: true, signed: answer.signedWireBase64 } : answer;
  },
});

/** What the flow keys a coin's claim by, on screen. */
export const claimKey = (token: string) => `claim:${token}`;

type State = Readonly<{
  /** The wallet the Reviews were read for: another wallet starts clean. */
  wallet: string | null;
  reviews: Readonly<Record<string, LaunchClaimReviewResponse | null>>;
  phases: Readonly<Record<string, ClaimPhase | null>>;
  /** The coin whose claim runs: one at a time. */
  busy: string | null;
  read: (wallet: string, tokens: readonly string[]) => Promise<void>;
  take: (connection: Connection, token: string, privateMode: boolean) => Promise<void>;
}>;

export const useCreatorFees = create<State>((set, get) => {
  const readOne = async (wallet: string, token: string) => {
    const engine = await berthEngine().catch(() => null);
    const answer = engine ? await engine.review(token, wallet).catch(() => null) : null;
    if (get().wallet !== wallet) return;
    set({ reviews: { ...get().reviews, [token]: answer?.ok ? answer.data : null } });
  };
  return {
    wallet: null,
    reviews: {},
    phases: {},
    busy: null,

    read: async (wallet, tokens) => {
      if (get().wallet !== wallet) set({ wallet, reviews: {}, phases: {} });
      if (get().busy) return;
      await Promise.all(tokens.slice(0, 12).map((token) => readOne(wallet, token)));
    },

    take: async (connection, token, privateMode) => {
      const review = get().reviews[token];
      const ready = takeOf(review);
      if (!review || !ready || get().busy || get().wallet !== connection.address) return;
      set({ busy: token, phases: { ...get().phases, [token]: { step: 'build' } } });
      const onPhase = (phase: ClaimPhase) => set({ phases: { ...get().phases, [token]: phase } });
      try {
        const [engine, wallet] = await Promise.all([berthEngine(), launchWallet()]);
        const base = wallet.signer(connection);
        const network = useLaunch.getState().network;
        if (!network) return onPhase({ step: 'failed', failure: { code: 'UNAVAILABLE', stage: 'before', message: '' } });
        const open = useLaunch.getState().stub || cityLaunchOpen(network);
        const claimWith = (signer: Signer) => runClaim({ engine, signer, token, pairMint: review.pair.mint, network, open, onPhase });
        const sol = review.pair.mint === WSOL;
        const expected = BigInt(ready.expectedRaw);
        const ran = privateModeOpen()
          ? await runBeside({
              connection,
              network: network === 'solana:devnet' ? 'devnet' : 'mainnet',
              privateMode,
              key: claimKey(token),
              mints: sol ? [] : [review.pair.mint],
              sign: manyOf(base),
              parts: async () => [sol ? { mint: 'SOL', amount: gridSolIn({ sol: expected, tokens: {} }) } : { mint: review.pair.mint, amount: expected }],
              step: async (sign) => poolEndOfClaim(await claimWith(signerOf(base, sign))),
            })
          : 'plain';
        if (ran === 'plain') await claimWith(base);
      } catch {
        onPhase({ step: 'failed', failure: { code: 'UNAVAILABLE', stage: 'before', message: '' } });
      } finally {
        set({ busy: null });
        // The counters moved: what is left to take is read again.
        await readOne(connection.address, token);
      }
    },
  };
});

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') Object.assign(window, { __creatorFees: useCreatorFees });
