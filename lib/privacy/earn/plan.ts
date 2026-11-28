/**
 * «Earn» from the private balance: which way each step goes, before anything is proved or signed. Pure
 * decisions; the run is `flow.ts`, the chain reads are `read.ts`. Nothing here moves money and nothing here is new money
 * logic: the steps are the private balance's own «Return» and «Hide» (`../flows.ts`) around the pool's own add, claim
 * and exit as the Earn engine builds them (`city/lib/earn/pier-store.ts`).
 *
 * **Add.** A pool of Earn takes SOL alone (the engine's Zap swaps the part the other coin needs). From the private
 * balance: out of the ring to the person's own wallet → the Zap from that wallet. Out goes the amount that goes into the
 * pool, plus only what the wallet lacks of the Zap's own costs (network fees, the position's deposit) — the open SOL the
 * person already holds pays those first. The withdrawal's own network fee is paid by the wallet, as for every private
 * step, so a wallet with less than that cannot start it (said before anything is signed).
 *
 * **Fees and leave.** The pool's claim or exit as the engine builds it → what arrived on the wallet, read from the chain
 * (the wallet's own balances before and after) → each coin the private balance takes goes back into it with a «Hide».
 * A coin it does not take (a stock token, wrapped SOL) stays on the wallet and the screen says so. SOL goes last and
 * leaves on the wallet the network fee of its own «Hide».
 */

/** Wrapped SOL — how a pool names SOL; the private balance names it by the system program. */
export const WSOL = 'So11111111111111111111111111111111111111112';

/**
 * What the wallet keeps for a private step's own network fee: a signature and a priority fee, with room — the same
 * margin the private «Invoices» keep. The ring's «Return» and «Hide» are paid by the person's wallet.
 */
export const EDGE_FEE_LAMPORTS = 100_000n;

/** SOL below this is not worth a «Hide» of its own: its network fee would take most of it. */
export const DUST_LAMPORTS = 2n * EDGE_FEE_LAMPORTS;

/**
 * The private balance's refusals that come before anything is sent: the wallet said no or changed the bytes, the keys,
 * the rules before money, an amount out of bounds. Any other failure of a step may have left it on its way — the chain
 * is read before the screen says «nothing moved».
 */
export function movedNothing(code: string | null): boolean {
  if (!code) return false;
  return code === 'WALLET_REFUSED' || code === 'WALLET_CHANGED_MESSAGE' || code === 'WALLET_SWITCHED' || code === 'TOO_SMALL' || code === 'TOO_MUCH' || code === 'NOT_REGISTERED' || code.startsWith('KEYS_') || code.startsWith('GATE_') || code.startsWith('LINK_');
}

export type EarnFlow = 'add' | 'claim' | 'exit';

/** The steps of a flow, in order: out of the private balance, the pool, back into it. */
export type EarnStep = 'open' | 'out' | 'pool' | 'back';

export const FLOW_STEPS: Readonly<Record<EarnFlow, readonly Exclude<EarnStep, 'open'>[]>> = Object.freeze({
  add: Object.freeze(['out', 'pool'] as const),
  claim: Object.freeze(['pool', 'back'] as const),
  exit: Object.freeze(['pool', 'back'] as const),
});

/**
 * Why an add from the private balance is refused before anything is signed:
 * - `ELSEWHERE` — the pool is on another network than the private balance;
 * - `AMOUNT` — no amount, or none above zero;
 * - `SHORT` — the private balance holds less SOL than goes out;
 * - `FEES` — the wallet cannot pay the withdrawal's own network fee.
 */
export type AddRefuse = 'ELSEWHERE' | 'AMOUNT' | 'SHORT' | 'FEES';

export type AddInput = Readonly<{
  /** What goes into the pool, lamports. */
  lamports: bigint | null;
  /** What the private balance holds in SOL now; null — not read yet. */
  privateSol: bigint | null;
  /** The person's open SOL on the wallet now; null — not read yet (then the wallet is taken to hold none). */
  walletSol: bigint | null;
  /** The Zap's own costs that stay on the wallet's side: network fees and the position's deposit (`pierCosts().total`). */
  reserve: bigint;
  poolChain: string;
  ringChain: string;
}>;

export type AddPlan =
  /** `out` — what leaves the private balance; `topUp` — the part of it that covers the Zap's costs the wallet lacks. */
  | Readonly<{ kind: 'go'; out: bigint; topUp: bigint }>
  | Readonly<{ kind: 'refuse'; code: AddRefuse; out?: bigint }>;

/** How an add from the private balance goes. */
export function addPlan(input: AddInput): AddPlan {
  if (input.poolChain !== input.ringChain) return { kind: 'refuse', code: 'ELSEWHERE' };
  const lamports = input.lamports;
  if (lamports === null || lamports <= 0n) return { kind: 'refuse', code: 'AMOUNT' };
  const wallet = input.walletSol ?? 0n;
  if (wallet < EDGE_FEE_LAMPORTS) return { kind: 'refuse', code: 'FEES' };
  // After the withdrawal the wallet holds what it had, less the withdrawal's fee, plus what came out.
  const free = wallet - EDGE_FEE_LAMPORTS;
  const topUp = input.reserve > free ? input.reserve - free : 0n;
  const out = lamports + topUp;
  if (input.privateSol !== null && input.privateSol < out) return { kind: 'refuse', code: 'SHORT', out };
  return { kind: 'go', out, topUp };
}

/** One coin on the person's own wallet, in its smallest units (SOL in lamports). */
export type Coin = Readonly<{ mint: string; amount: bigint }>;

/** What the wallet holds of the pool's coins: `sol` — plain lamports; `tokens` — by mint, wrapped SOL among them. */
export type Snapshot = Readonly<{ sol: bigint; tokens: Readonly<Record<string, bigint>> }>;

/** The rent of a token account: what closing one gives back in SOL. */
export const TOKEN_ACCOUNT_RENT = 2_039_280n;

/**
 * What arrived on the wallet between two snapshots: only what grew. A coin the first snapshot did not read counts from
 * zero. Wrapped SOL the wallet held before and a step unwrapped — a pool's build or a grid's stop closes her
 * own wrapped-SOL account to her — is hers from before, not arrived: when both snapshots read wrapped SOL and it fell,
 * the fall (and the account's rent, once it is gone) is taken off the SOL that grew.
 */
export function arrivedOf(before: Snapshot, after: Snapshot): Readonly<{ sol: bigint; tokens: readonly Coin[] }> {
  let grown = after.sol - before.sol;
  const wrappedBefore = before.tokens[WSOL];
  const wrappedAfter = after.tokens[WSOL];
  if (wrappedBefore !== undefined && wrappedAfter !== undefined && wrappedAfter < wrappedBefore) {
    grown -= wrappedBefore - wrappedAfter;
    if (wrappedAfter === 0n) grown -= TOKEN_ACCOUNT_RENT;
  }
  const sol = grown > 0n ? grown : 0n;
  const tokens = Object.keys(after.tokens)
    .map((mint) => ({ mint, amount: after.tokens[mint] - (before.tokens[mint] ?? 0n) }))
    .filter((coin) => coin.amount > 0n);
  return { sol, tokens };
}

/** Why a coin that arrived stays on the wallet: the private balance does not take it, or its «Hide» did not land. */
export type StayWhy = 'ring' | 'refused';

export type BackPlan = Readonly<{
  /** Tokens to hide, in order; SOL is the last step (`sol`), sized when it comes. */
  tokens: readonly Coin[];
  /** SOL that arrived, before its own «Hide» fee is kept. */
  sol: bigint;
  stays: readonly (Coin & Readonly<{ why: StayWhy }>)[];
}>;

/**
 * Which of what arrived goes back into the private balance. `admits` — whether the private balance takes a token (read
 * from the chain, `read.ts`). Wrapped SOL stays: the private balance holds SOL as SOL.
 */
export function backPlan(arrived: Readonly<{ sol: bigint; tokens: readonly Coin[] }>, admits: (mint: string) => boolean): BackPlan {
  const tokens: Coin[] = [];
  const stays: (Coin & { why: StayWhy })[] = [];
  for (const coin of arrived.tokens) {
    if (coin.mint !== WSOL && admits(coin.mint)) tokens.push(coin);
    else stays.push({ ...coin, why: 'ring' });
  }
  return { tokens, sol: arrived.sol, stays };
}

/**
 * The SOL that goes back last: what arrived, never more than the wallet holds less its own «Hide» fee — the token steps
 * before it may have paid a coin's vault rent from the same wallet. Zero when nothing is left to hide.
 */
export function solBack(arrived: bigint, walletNow: bigint): bigint {
  const room = walletNow > EDGE_FEE_LAMPORTS ? walletNow - EDGE_FEE_LAMPORTS : 0n;
  const amount = arrived < room ? arrived : room;
  return amount > 0n ? amount : 0n;
}

/**
 * The token accounts a snapshot reads: the pool's two coins (wrapped SOL among them, should the pool pay it wrapped).
 * Plain SOL is always read too — a leave gives the position's deposit back in SOL whatever the pool's coins.
 */
export function walletMints(x: string, y: string): readonly string[] {
  return [...new Set([x, y])];
}
