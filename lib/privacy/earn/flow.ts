/**
 * «Earn» from the private balance, run: one press of the person, the wallet's signatures only. The pieces are
 * handed in (`Deps`): the private balance's own steps (`usePrivate` — its «Open», «Return» and «Hide», with the rules
 * before money, the stages and the re-read), the pool's own flow as the Earn engine runs it (its Review and its one
 * approval), and the chain's reads of the wallet (`read.ts`). This file only puts them in order and says where the coins
 * are after any break — it builds no transaction and holds no key.
 *
 * Every amount that goes back into the private balance is counted from the wallet's own balances read before the flow
 * began (`floor`): what grew since then, and never more — a «Hide» never takes the person's open money that was there
 * before, however often «Back to private balance» is pressed. A step of the private balance that failed in a way that may
 * still have landed is read on the chain before the screen says «nothing moved»; until the chain shows it, nothing is
 * taken out again.
 *
 * Add: open the private balance if it is locked → «Return» the amount (and the costs the wallet lacks) to the person's
 * own wallet → the pool's add from that wallet. A break after the «Return» leaves the SOL on the person's own wallet,
 * never anywhere else: a second press uses it first, and «Back to private balance» hides it again.
 *
 * Fees and leave: open the private balance if it is locked → the wallet read → the pool's claim or exit → the wallet read
 * again until what the pool paid shows → each coin the private balance takes goes back with a «Hide», SOL last. A coin it
 * does not take stays on the wallet, said on screen.
 */

import { DUST_LAMPORTS, EDGE_FEE_LAMPORTS, addPlan, arrivedOf, backPlan, movedNothing, solBack, type AddRefuse, type Coin, type EarnFlow, type EarnStep, type Snapshot, type StayWhy } from './plan.ts';

/** How the pool's own flow ended, as the engine's card says it. */
export type PoolEnd =
  /** Every transaction landed. */
  | Readonly<{ kind: 'done'; signatures: readonly string[] }>
  /** Some landed (a Zap's swap without its position): the engine's card offers its own way back. */
  | Readonly<{ kind: 'partial'; signatures: readonly string[] }>
  /** Sent, the chain has not said yet: never sent again, never hidden over — the engine's card reads it. */
  | Readonly<{ kind: 'unknown' }>
  /**
   * Nothing landed: refused in the wallet, refused by the engine, failed on chain, a Review built afresh to read — or
   * `MOVED`: the pool or position in front is not the one pressed, and nothing was signed.
   */
  | Readonly<{ kind: 'stopped'; code?: 'MOVED' }>;

export type Deps = Readonly<{
  pocket: Readonly<{
    /** Where the private balance stands: 'ready' — open in this tab; 'locked' — one signature opens it. */
    phase: () => string;
    open: () => Promise<void>;
    /** SOL in the private balance now; null — not read. */
    sol: () => bigint | null;
    /** «Return» to the person's own wallet: the landed signature, or null (the store says why). */
    giveBack: (lamports: bigint) => Promise<string | null>;
    /** «Hide» from the person's own wallet: SOL when `mint` is absent. */
    hide: (amount: bigint, mint?: string) => Promise<string | null>;
    /** The private balance's last refusal, for the screen's one line. */
    failure: () => string | null;
    /**
     * What the last «Hide» that landed actually moved, when it may be less than asked: a deposit signed
     * beforehand, in the same approval as the step, for what the step was to bring. Absent — what was asked.
     */
    moved?: () => bigint | null;
  }>;
  /** The pool's own flow: its Review if it has none, and the one approval — for the target pressed only. */
  pool: () => Promise<PoolEnd>;
  wallet: Readonly<{
    snapshot: (mints: readonly string[]) => Promise<Snapshot>;
    /** Whether the private balance takes this coin. */
    takes: (mint: string) => Promise<boolean>;
  }>;
  /** Between reads of a wallet the network has not caught up on. */
  sleep: (ms: number) => Promise<void>;
  on?: (step: EarnStep) => void;
}>;

/** One coin's «Hide» that landed; `signature` null — it was read on the chain after its answer was lost. */
export type Hidden = Coin & Readonly<{ signature: string | null }>;

type Stays = readonly (Coin & Readonly<{ why: StayWhy }>)[];

/**
 * What «Back to private balance» and a second press need: the wallet as it was before the flow, the coins to read, and —
 * for an add — the SOL this add took out of the private balance so far (`taken`), never taken out again while it is
 * still on the wallet.
 */
type Base = Readonly<{ flow: EarnFlow; floor: Snapshot; mints: readonly string[]; taken?: bigint }>;

export type EarnEnd =
  /**
   * Nothing moved; `code` — why, for one line: the add's refusals, `POCKET` (the private balance not open), `POOL` (the
   * pool's own card says why), `MOVED`, `READ` (the wallet could not be read; nothing was signed), `UNSURE` (a step's
   * answer was lost and the chain does not show it yet — nothing is taken out again until it does), or the private
   * balance's own code.
   */
  | Readonly<{ kind: 'nothing'; flow: EarnFlow; code: AddRefuse | 'POCKET' | 'POOL' | 'MOVED' | 'READ' | 'UNSURE' | string; floor?: Snapshot; mints?: readonly string[]; taken?: bigint }>
  /** The pool's card says the rest: it has not answered, or it landed in part. */
  | (Base & Readonly<{ kind: 'pool'; pool: 'unknown' | 'partial'; out: string | null }>)
  /** A break left coins on the person's own wallet (`onWallet`, empty when none shows yet): «Back to private balance». */
  | (Base & Readonly<{ kind: 'wallet'; out: string | null; pool: readonly string[]; hidden: readonly Hidden[]; onWallet: readonly Coin[]; stays: Stays; unread?: boolean }>)
  /** Done: into the pool from the private balance, or what the pool paid back in it. `stays` — coins it does not take. */
  | (Base & Readonly<{ kind: 'done'; out: string | null; pool: readonly string[]; hidden: readonly Hidden[]; stays: Stays }>);

/** SOL on the wallet, as `Coin`'s mint names it here — the private balance's SOL is its default coin. */
export const SOL = 'SOL';

/** How long the wallet is read again: the network may answer before its balances show the step (≈ 20 s). */
export const READ_AGAIN_MS: readonly number[] = Object.freeze([0, 1_500, 3_000, 5_000, 10_000]);

/** A read of the wallet, or null when the network did not answer. */
async function readWallet(deps: Deps, mints: readonly string[]): Promise<Snapshot | null> {
  try {
    return await deps.wallet.snapshot(mints);
  } catch {
    return null;
  }
}

/** Reads the wallet again until `shows` holds, for as long as `READ_AGAIN_MS` gives; the last read, or null. */
async function readUntil(deps: Deps, mints: readonly string[], shows: (now: Snapshot) => boolean): Promise<Readonly<{ now: Snapshot | null; shown: boolean }>> {
  let now: Snapshot | null = null;
  for (const ms of READ_AGAIN_MS) {
    if (ms) await deps.sleep(ms);
    now = (await readWallet(deps, mints)) ?? now;
    if (now && shows(now)) return { now, shown: true };
  }
  return { now, shown: false };
}

/** The private balance open in this tab, or why not. */
async function opened(deps: Deps): Promise<boolean> {
  if (deps.pocket.phase() === 'locked') {
    deps.on?.('open');
    await deps.pocket.open();
  }
  return deps.pocket.phase() === 'ready';
}

async function runPool(deps: Deps): Promise<PoolEnd> {
  try {
    return await deps.pool();
  } catch {
    return { kind: 'stopped' };
  }
}

export type AddAsk = Readonly<{
  lamports: bigint | null;
  walletSol: bigint | null;
  reserve: bigint;
  poolChain: string;
  ringChain: string;
  /**
   * An earlier try of this add that did not finish: the wallet as it was before it, and the SOL it took out of the
   * private balance. What of that the wallet still holds — read now — is used first, and only what is still missing
   * leaves the private balance: a second press never takes the amount out twice, whatever the first one ended in.
   */
  before?: Readonly<{ floor: Snapshot; taken: bigint }>;
}>;

/** Into a pool from the private balance. */
export async function addFromPrivate(deps: Deps, ask: AddAsk): Promise<EarnEnd> {
  const flow = 'add' as const;
  if (ask.poolChain !== ask.ringChain) return { kind: 'nothing', flow, code: 'ELSEWHERE' };
  if (!(await opened(deps))) return { kind: 'nothing', flow, code: 'POCKET' };
  const floor = ask.before?.floor ?? (await readWallet(deps, []));
  if (!floor) return { kind: 'nothing', flow, code: 'READ' };
  // What an earlier try took out and the wallet still holds, read now: never more than it took.
  let already = 0n;
  if (ask.before && ask.before.taken > 0n) {
    const now = await readWallet(deps, []);
    if (!now) return { kind: 'nothing', flow, code: 'READ', floor, mints: [], taken: ask.before.taken };
    const held = now.sol + EDGE_FEE_LAMPORTS - floor.sol;
    already = held <= 0n ? 0n : held < ask.before.taken ? held : ask.before.taken;
  }
  const base = { flow, floor, mints: [] as readonly string[] };

  // What a broken try left on the wallet is used first; only what is still missing leaves the private balance.
  const need = ask.lamports === null ? null : ask.lamports - already;
  let taken = 0n;
  let out: string | null = null;
  if (need === null || need > 0n) {
    // The SOL a broken try left goes into the pool too: it is not free for the costs.
    const free = ask.walletSol === null ? null : ask.walletSol > already ? ask.walletSol - already : 0n;
    const plan = addPlan({ ...ask, lamports: need, walletSol: free, privateSol: deps.pocket.sol() });
    if (plan.kind === 'refuse') return { kind: 'nothing', flow, code: plan.code };
    const walletThen = (await readWallet(deps, [])) ?? floor;
    deps.on?.('out');
    out = await deps.pocket.giveBack(plan.out);
    if (!out) {
      const code = deps.pocket.failure();
      if (movedNothing(code)) return { kind: 'nothing', flow, code: code ?? 'POCKET' };
      // The answer was lost on the way: the chain says whether the SOL came out before anything goes on.
      const seen = await readUntil(deps, [], (now) => now.sol + EDGE_FEE_LAMPORTS >= walletThen.sol + plan.out);
      // Not shown yet: counted as taken, so the next press reads the wallet before anything leaves again.
      if (!seen.shown) return { kind: 'nothing', flow, code: 'UNSURE', floor, mints: [], taken: already + plan.out };
    }
    taken = plan.out;
  }
  const all = { ...base, taken: taken + already };

  deps.on?.('pool');
  const end = await runPool(deps);
  if (end.kind === 'done') return { ...base, kind: 'done', out, pool: end.signatures, hidden: [], stays: [] };
  if (end.kind === 'unknown' || end.kind === 'partial') return { ...all, kind: 'pool', pool: end.kind, out };
  if (taken === 0n && already === 0n) return { kind: 'nothing', flow, code: end.code ?? 'POOL' };
  return { ...all, kind: 'wallet', out, pool: [], hidden: [], onWallet: [{ mint: SOL, amount: taken + already }], stays: [] };
}

export type BackAsk = Readonly<{
  flow: Exclude<EarnFlow, 'add'>;
  /** The token accounts to read: the pool's two coins (`walletMints`). */
  mints: readonly string[];
  poolChain: string;
  ringChain: string;
}>;

/** A pool's fees, or the whole position, back into the private balance. */
export async function backToPrivate(deps: Deps, ask: BackAsk): Promise<EarnEnd> {
  const { flow, mints } = ask;
  if (ask.poolChain !== ask.ringChain) return { kind: 'nothing', flow, code: 'ELSEWHERE' };
  if (!(await opened(deps))) return { kind: 'nothing', flow, code: 'POCKET' };
  const floor = await readWallet(deps, mints);
  if (!floor) return { kind: 'nothing', flow, code: 'READ' };

  deps.on?.('pool');
  const end = await runPool(deps);
  if (end.kind === 'stopped') return { kind: 'nothing', flow, code: end.code ?? 'POOL' };
  if (end.kind === 'unknown') return { kind: 'pool', flow, floor, mints, pool: 'unknown', out: null };

  deps.on?.('back');
  // The chain said the pool's transactions landed; the wallet's balances may show them a moment later — and one coin
  // later than another, so once something shows the wallet is read once more.
  const first = await readUntil(deps, mints, (now) => {
    const arrived = arrivedOf(floor, now);
    return arrived.sol > 0n || arrived.tokens.length > 0;
  });
  let now = first.now;
  if (first.shown) {
    await deps.sleep(1_500);
    now = (await readWallet(deps, mints)) ?? now;
  }
  const base = { flow, floor, mints };
  if (!now) return { ...base, kind: 'wallet', out: null, pool: end.signatures, hidden: [], onWallet: [], stays: [], unread: true };
  const kept = await hideArrived(deps, floor, now, mints);
  if (kept.onWallet.length || !first.shown) return { ...base, kind: 'wallet', out: null, pool: end.signatures, ...kept };
  return { ...base, kind: 'done', out: null, pool: end.signatures, hidden: kept.hidden, stays: kept.stays };
}

/**
 * What arrived on the wallet since `floor`, back into the private balance: each token it takes, then SOL — never more
 * than arrived, never the wallet's own fee room. A «Hide» whose answer was lost is read on the chain: gone from the
 * wallet is landed.
 */
async function hideArrived(deps: Deps, floor: Snapshot, now: Snapshot, mints: readonly string[], cap?: readonly Coin[]): Promise<Readonly<{ hidden: readonly Hidden[]; onWallet: readonly Coin[]; stays: Stays }>> {
  const grown = arrivedOf(floor, now);
  // With a cap — what the break left, as recorded — nothing that arrived later goes in unasked.
  const most = (mint: string, amount: bigint) => {
    if (!cap) return amount;
    const limit = cap.find((c) => c.mint === mint)?.amount ?? 0n;
    return amount < limit ? amount : limit;
  };
  const arrived = { sol: most(SOL, grown.sol), tokens: grown.tokens.map((c) => ({ mint: c.mint, amount: most(c.mint, c.amount) })).filter((c) => c.amount > 0n) };
  const takes = new Map<string, boolean>();
  for (const coin of arrived.tokens) {
    let taken = false;
    try {
      taken = await deps.wallet.takes(coin.mint);
    } catch {
      taken = false;
    }
    takes.set(coin.mint, taken);
  }
  const plan = backPlan(arrived, (mint) => takes.get(mint) === true);
  const hidden: Hidden[] = [];
  const onWallet: Coin[] = [];
  /** A «Hide» that landed: what it moved goes in the record; what it left of the coin stays on the wallet, said. */
  const landed = (coin: Coin, signature: string, worth: bigint) => {
    const said = deps.pocket.moved?.() ?? null;
    const moved = said !== null && said > 0n && said < coin.amount ? said : coin.amount;
    hidden.push({ ...coin, amount: moved, signature });
    if (moved < coin.amount && coin.amount - moved >= worth) onWallet.push({ mint: coin.mint, amount: coin.amount - moved });
  };
  for (const coin of plan.tokens) {
    const signature = await deps.pocket.hide(coin.amount, coin.mint);
    if (signature) landed(coin, signature, 1n);
    else if (!movedNothing(deps.pocket.failure()) && (await readUntil(deps, mints, (w) => (w.tokens[coin.mint] ?? 0n) + coin.amount <= (now.tokens[coin.mint] ?? 0n))).shown) hidden.push({ ...coin, signature: null });
    else onWallet.push(coin);
  }
  if (plan.sol > 0n) {
    // SOL last: the token steps may have paid a coin's place in the private balance from the same wallet.
    const walletNow = plan.tokens.length ? ((await readWallet(deps, []))?.sol ?? now.sol) : now.sol;
    const amount = solBack(plan.sol, walletNow);
    if (amount >= DUST_LAMPORTS) {
      const signature = await deps.pocket.hide(amount);
      if (signature) landed({ mint: SOL, amount }, signature, DUST_LAMPORTS + EDGE_FEE_LAMPORTS);
      else if (!movedNothing(deps.pocket.failure()) && (await readUntil(deps, [], (w) => w.sol + amount <= walletNow)).shown) hidden.push({ mint: SOL, amount, signature: null });
      else onWallet.push({ mint: SOL, amount });
    }
  }
  return { hidden, onWallet, stays: plan.stays };
}

/**
 * «Back to private balance»: what a break left on the person's own wallet — counted from the wallet as it was before the
 * flow, so the person's own open money that was there before never goes in, however often it is pressed.
 */
export async function hideAgain(deps: Deps, base: Readonly<{ floor: Snapshot; mints: readonly string[] }>, cap?: readonly Coin[]): Promise<Readonly<{ hidden: readonly Hidden[]; onWallet: readonly Coin[]; stays: Stays; unread: boolean }>> {
  if (!(await opened(deps))) return { hidden: [], onWallet: [], stays: [], unread: true };
  deps.on?.('back');
  const now = await readWallet(deps, base.mints);
  if (!now) return { hidden: [], onWallet: [], stays: [], unread: true };
  return { ...(await hideArrived(deps, base.floor, now, base.mints, cap)), unread: false };
}

/**
 * What «Back to private balance» may take in for an end: the coins its break left as recorded; for an add, the SOL it
 * took out of the private balance; none recorded yet — whatever came since the flow began. Null — the end offers none.
 */
export function againOf(end: EarnEnd | null): Readonly<{ floor: Snapshot; mints: readonly string[]; cap?: readonly Coin[] }> | null {
  if (!end || end.kind === 'done' || !end.floor) return null;
  if (end.kind === 'nothing' && end.code !== 'UNSURE') return null;
  const mints = end.mints ?? [];
  if (end.flow === 'add') return end.taken && end.taken > 0n ? { floor: end.floor, mints, cap: [{ mint: SOL, amount: end.taken }] } : null;
  if (end.kind === 'wallet' && end.onWallet.length) return { floor: end.floor, mints, cap: end.onWallet };
  return end.kind === 'wallet' || end.kind === 'pool' ? { floor: end.floor, mints } : null;
}
