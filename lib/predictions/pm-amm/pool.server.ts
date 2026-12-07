/**
 * pm-AMM read for a screen, from the chain's accounts alone: a market's pool, a wallet's LP position on it, the
 * markets a wallet created and provides liquidity to, the program's numbers on mainnet, and its multi-outcome groups.
 *
 * Every figure here is read from an account — a market, its vault, its two mints, an LP position — or computed from
 * those with the program's own curve. What the accounts do not hold is not estimated: the program keeps no counter of
 * volume, of fees paid or of traders, so those need the transaction history and are named in `notOnChain`.
 */

import { PROGRAM_FACTS, questionInMemo, type ActionPay } from "./action.ts";
import { readAllLpPositions, readGroup, readGroups, readLpPosition, readMarket, readMarkets, readMint, readSupplies, readTokenBalances } from "./chain.server.ts";
import { PM_AMM_PROGRAM_ID, USDC_MINT } from "./constants.ts";
import { shownText } from "./ix.ts";
import { ata, lpHolding, marketKeys, marketKeysHold, marketPhase, resultOf, winner, type GroupState, type LpPositionState, type MarketPhase, type MarketState } from "./market.ts";
import { expectedLossPerDay, poolNow, poolValue, yesPrice } from "./math.ts";
import { creationNote, withWholeQuestions } from "./question.server.ts";

const now = () => Math.floor(Date.now() / 1000);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const whole = (value: number) => BigInt(Math.max(0, Math.floor(value))).toString();
const least = (a: bigint, b: bigint) => (a < b ? a : b);

/** Token balances and supplies are read a hundred accounts at a time. */
async function balancesOf(addresses: readonly string[]): Promise<(bigint | null)[]> {
  const out: (bigint | null)[] = [];
  for (let i = 0; i < addresses.length; i += 100) out.push(...(await readTokenBalances(addresses.slice(i, i + 100))));
  return out;
}

const decimalsKnown = new Map<string, number>([[USDC_MINT, 6]]);

async function payOf(mint: string): Promise<ActionPay> {
  let decimals = decimalsKnown.get(mint);
  if (decimals === undefined) {
    const info = await readMint(mint);
    if (!info) throw new Error("mint unreadable");
    decimals = info.decimals;
    decimalsKnown.set(mint, decimals);
  }
  return { mint, symbol: mint === USDC_MINT ? "USDC" : null, decimals };
}

/* ------------------------------------------------------------------ one market's pool */

/** A wallet's LP position on a market, in outcome tokens and at the market's price. Raw units as decimal strings. */
export type LpView = Readonly<{
  /** LP shares, whole (the program's own unit). */
  shares: string;
  /** The position's part of the pool, basis points with two decimals. */
  shareBps: number;
  /** Collateral the position has put in over its life (withdrawals do not lower it). */
  deposited: string;
  /** What the position stands for now: a full withdrawal mints this before the result; after it, this is what it mints and holds. */
  yes: string;
  no: string;
  /** Of that, already released by the accrual and mintable now as residuals. */
  pending: Readonly<{ yes: string; no: string }>;
  /** The pairs in it: collateral it turns into with no price impact. */
  pairs: string;
  /** Its worth at the market's price now, raw collateral; null when the market shows no price. */
  value: string | null;
  /** What it pays if «Yes» wins, and if «No» wins. */
  ifYes: string;
  ifNo: string;
}>;

export function lpView(market: MarketState, lp: LpPositionState, nowSeconds: number): LpView {
  const holding = lpHolding(market, lp);
  const yes = yesPrice(market, nowSeconds);
  return {
    shares: (lp.shares >> 48n).toString(),
    shareBps: holding.shareBps,
    deposited: lp.deposited.toString(),
    yes: holding.yes.toString(),
    no: holding.no.toString(),
    pending: { yes: holding.pending.yes.toString(), no: holding.pending.no.toString() },
    pairs: least(holding.yes, holding.no).toString(),
    value: yes === null ? null : whole(Number(holding.yes) * yes + Number(holding.no) * (1 - yes)),
    ifYes: holding.yes.toString(),
    ifNo: holding.no.toString(),
  };
}

export type PoolView = Readonly<{
  market: string;
  question: string;
  /** The wallet that created the market: it names the result and takes the creator's half of the fee. */
  creator: string;
  phase: MarketPhase;
  endsAt: string;
  secondsLeft: number;
  winner: "yes" | "no" | null;
  /** The group this market is an outcome of; null for a market of its own. */
  group: string | null;
  pay: ActionPay;
  /**
   * What the creator wrote in the creation's memo — their rule and source, in their own words; nobody checks them.
   * Null when the creation carries none; `noteRead` false when the market's first transaction could not be read.
   */
  creatorNote: string | null;
  noteRead: boolean;
  /** The price of «Yes», 0–1; null with no liquidity. */
  yes: number | null;
  /** The pool as the next trade finds it; null when nothing trades. */
  reserves: Readonly<{ yes: string; no: string }> | null;
  liquidity: string | null;
  /** What the reserves are worth at the pool's own price, raw collateral. */
  value: string | null;
  /** The paper's expected fall of that value over the next day, raw collateral. */
  expectedLossPerDay: string | null;
  /** Collateral in the market's vault now. */
  vault: string | null;
  /** Outcome tokens in people's wallets now; the larger of the two is the most the market can owe. */
  supply: Readonly<{ yes: string | null; no: string | null }>;
  /** LP shares in all, whole. */
  lpShares: string;
  /** Outcome tokens the accrual has released to LPs so far, and those deposits back that no LP has minted yet. */
  released: Readonly<{ yes: string; no: string }>;
  unminted: Readonly<{ yes: string; no: string }>;
  /** The asking wallet's LP position, when it has one. */
  position: LpView | null;
  /** The asking wallet's own outcome tokens, and the pairs among them. */
  holds: Readonly<{ yes: string; no: string; pairs: string }> | null;
  /** What the asking wallet can do now. */
  can: Readonly<{ add: boolean; withdraw: boolean; residuals: boolean; redeem: boolean; resolve: boolean; collect: boolean }>;
  program: typeof PROGRAM_FACTS;
}>;

export type Answer<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; code: "NOT_FOUND" | "PROVIDER_UNAVAILABLE" }>;

/** A creation's memo never changes: once read, it is kept (`question.server.ts`). */
const noteOf = (market: string) => creationNote(market);

/** One market's pool, and — for `owner` — that wallet's position, tokens and what it can do. */
export async function poolView(address: string, owner: string | null, nowSeconds = now()): Promise<Answer<PoolView>> {
  try {
    const market = await readMarket(address);
    if (!market || !marketKeysHold(market)) return { ok: false, code: "NOT_FOUND" };
    const keys = marketKeys(market.address);
    const [group, note, pay, [vault, heldYes, heldNo], [supplyYes, supplyNo], lp] = await Promise.all([
      !market.resolved && market.group && nowSeconds >= market.endTs ? readGroup(market.group) : Promise.resolve(null),
      noteOf(market.address),
      payOf(market.collateralMint),
      readTokenBalances([keys.vault, ...(owner ? [ata(keys.yesMint, owner), ata(keys.noMint, owner)] : [])]),
      readSupplies([keys.yesMint, keys.noMint]),
      owner ? readLpPosition(market.address, owner) : Promise.resolve(null),
    ]);
    const phase = marketPhase(market, nowSeconds);
    const pool = poolNow(market, nowSeconds);
    const left = Math.max(0, market.endTs - nowSeconds);
    const position = lp ? lpView(market, lp, nowSeconds) : null;
    const yes = owner ? (heldYes ?? 0n) : 0n;
    const no = owner ? (heldNo ?? 0n) : 0n;
    const pending = position ? BigInt(position.pending.yes) + BigInt(position.pending.no) : 0n;
    /* An outcome of a resolved group is paid by its group's result: collecting cascades it first. */
    const result = resultOf(market, group, nowSeconds);
    return {
      ok: true,
      value: {
        market: market.address,
        /* A name cut at the program's 64 bytes stands whole when the creation's memo carries it on. */
        question: shownText(questionInMemo(market.name, note.memo) ?? market.name),
        creator: market.authority,
        phase,
        endsAt: iso(market.endTs),
        secondsLeft: left,
        winner: result,
        group: market.group,
        pay,
        creatorNote: note.memo,
        noteRead: note.read,
        yes: yesPrice(market, nowSeconds),
        reserves: pool ? { yes: whole(pool.x), no: whole(pool.y) } : null,
        liquidity: pool ? whole(pool.l) : null,
        value: pool ? whole(poolValue(pool)) : null,
        expectedLossPerDay: pool ? whole(expectedLossPerDay(pool, left)) : null,
        vault: vault === null || vault === undefined ? null : vault.toString(),
        supply: { yes: supplyYes?.toString() ?? null, no: supplyNo?.toString() ?? null },
        lpShares: (market.totalLpShares >> 48n).toString(),
        released: { yes: market.releasedYes.toString(), no: market.releasedNo.toString() },
        unminted: { yes: market.unclaimedExcessYes.toString(), no: market.unclaimedExcessNo.toString() },
        position,
        holds: owner ? { yes: yes.toString(), no: no.toString(), pairs: least(yes, no).toString() } : null,
        can: {
          add: !market.resolved && nowSeconds < market.endTs,
          withdraw: Boolean(lp && lp.shares > 0n && !market.resolved),
          /* Before the result the claim accrues to now first, so a position with shares may have more than is stored. */
          residuals: Boolean(lp) && (pending > 0n || Boolean(lp && lp.shares > 0n && !market.resolved)),
          redeem: least(yes, no) > 0n,
          resolve: Boolean(owner) && owner === market.authority && phase === "closed" && !market.group,
          collect: result !== null && (pending > 0n || yes > 0n || no > 0n || Boolean(lp && lp.shares > 0n && !market.resolved)),
        },
        program: PROGRAM_FACTS,
      },
    };
  } catch {
    return { ok: false, code: "PROVIDER_UNAVAILABLE" };
  }
}

/* ------------------------------------------------------------------ a wallet's own markets and liquidity */

export type MineRow = Readonly<{
  market: string;
  question: string;
  phase: MarketPhase;
  endsAt: string;
  winner: "yes" | "no" | null;
  yes: number | null;
  /** Whether this wallet created the market. */
  created: boolean;
  /** Collateral in the market's vault now, raw. */
  vault: string | null;
  position: LpView | null;
  holds: Readonly<{ yes: string; no: string; pairs: string }>;
  can: Readonly<{ resolve: boolean; collect: boolean; withdraw: boolean; redeem: boolean }>;
}>;

/** A wallet's rows are kept for five seconds: a screen that asks again at once reads nothing of the chain. */
const MINE_TTL_MS = 5_000;
const mineCache = new Map<string, Readonly<{ at: number; rows: readonly MineRow[] }>>();

/**
 * The markets a wallet created and the ones it provides liquidity to, each with what the wallet can do there now. The
 * program's markets, LP positions and groups come from the scans every screen shares; only the wallet's own balances
 * are read for it.
 */
export async function mine(owner: string, nowSeconds = now()): Promise<Answer<readonly MineRow[]>> {
  const kept = mineCache.get(owner);
  if (kept && Date.now() - kept.at < MINE_TTL_MS) return { ok: true, value: kept.rows };
  try {
    const [markets, every] = await Promise.all([readMarkets(), readAllLpPositions()]);
    const byMarket = new Map(every.filter((p) => p.owner === owner).map((p) => [p.market, p]));
    const rows = await withWholeQuestions(markets.filter((m) => marketKeysHold(m) && (m.authority === owner || byMarket.has(m.address))));
    const accounts = rows.flatMap((m) => {
      const keys = marketKeys(m.address);
      return [keys.vault, ata(keys.yesMint, owner), ata(keys.noMint, owner)];
    });
    const balances = await balancesOf(accounts);
    const cascades = rows.some((m) => m.group && !m.resolved && m.endTs <= nowSeconds);
    const groupOf = new Map<string, GroupState>(cascades ? (await readGroups()).map((g) => [g.address, g]) : []);
    const value: MineRow[] = rows.map((m, i) => {
        const lp = byMarket.get(m.address) ?? null;
        const position = lp ? lpView(m, lp, nowSeconds) : null;
        const phase = marketPhase(m, nowSeconds);
        const vault = balances[3 * i];
        const yes = balances[3 * i + 1] ?? 0n;
        const no = balances[3 * i + 2] ?? 0n;
        const pending = position ? BigInt(position.pending.yes) + BigInt(position.pending.no) : 0n;
        const result = resultOf(m, m.group ? (groupOf.get(m.group) ?? null) : null, nowSeconds);
        return {
          market: m.address,
          question: shownText(m.name),
          phase,
          endsAt: iso(m.endTs),
          winner: result,
          yes: yesPrice(m, nowSeconds),
          created: m.authority === owner,
          vault: vault === null || vault === undefined ? null : vault.toString(),
          position,
          holds: { yes: yes.toString(), no: no.toString(), pairs: least(yes, no).toString() },
          can: {
            resolve: m.authority === owner && phase === "closed" && !m.group,
            collect: result !== null && (pending > 0n || yes > 0n || no > 0n || Boolean(lp && lp.shares > 0n && !m.resolved)),
            withdraw: Boolean(lp && lp.shares > 0n && !m.resolved),
            redeem: least(yes, no) > 0n,
          },
        };
      });
    if (mineCache.size >= 2_000) mineCache.clear();
    mineCache.set(owner, { at: Date.now(), rows: value });
    return { ok: true, value };
  } catch {
    return { ok: false, code: "PROVIDER_UNAVAILABLE" };
  }
}

/* ------------------------------------------------------------------ the program's numbers */

export type NumbersRow = Readonly<{
  market: string;
  question: string;
  phase: MarketPhase;
  endsAt: string;
  yes: number | null;
  collateral: string;
  vault: string | null;
  poolValue: string | null;
  supplyYes: string | null;
  supplyNo: string | null;
  /** LP positions on the market that still hold shares. */
  lps: number;
}>;

export type Numbers = Readonly<{
  at: string;
  program: string;
  markets: Readonly<{ total: number; open: number; awaiting: number; resolved: number; empty: number }>;
  /** Multi-outcome events. */
  groups: number;
  /** Wallets that created at least one market, and wallets that hold an LP position. */
  creators: number;
  providers: number;
  /**
   * By the coin markets are paid in, raw units: what the vaults hold; what the open pools are worth at their own
   * prices; and the most the markets can still owe their holders — the winning side's tokens where there is a result,
   * the larger side's where there is none.
   */
  collateral: readonly Readonly<{ pay: ActionPay; locked: string; poolValue: string; outstanding: string }>[];
  rows: readonly NumbersRow[];
  /** Figures the program's accounts do not hold; they need the transaction history and are not estimated. */
  notOnChain: readonly ["volume", "fees", "traders"];
}>;

const NUMBERS_TTL_MS = 60_000;
let numbersCache: { at: number; value: Numbers } | null = null;
let numbersFlight: Promise<Numbers> | null = null;

async function readNumbers(nowSeconds: number): Promise<Numbers> {
  const markets = (await readMarkets()).filter(marketKeysHold);
  const [positions, groups] = await Promise.all([readAllLpPositions(), readGroups()]);
  const keys = markets.map((m) => marketKeys(m.address));
  const vaults = await balancesOf(keys.map((k) => k.vault));
  const supplies = await readSupplies(keys.flatMap((k) => [k.yesMint, k.noMint]));
  const lpsOf = new Map<string, number>();
  for (const p of positions) if (p.shares > 0n) lpsOf.set(p.market, (lpsOf.get(p.market) ?? 0) + 1);
  const count = { total: markets.length, open: 0, awaiting: 0, resolved: 0, empty: 0 };
  const sums = new Map<string, { locked: bigint; poolValue: number; outstanding: bigint }>();
  const rows: NumbersRow[] = markets.map((m, i) => {
    const phase = marketPhase(m, nowSeconds);
    count[phase === "closed" ? "awaiting" : phase] += 1;
    const pool = poolNow(m, nowSeconds);
    const value = pool ? poolValue(pool) : null;
    const yes = supplies[2 * i] ?? null;
    const no = supplies[2 * i + 1] ?? null;
    const sum = sums.get(m.collateralMint) ?? { locked: 0n, poolValue: 0, outstanding: 0n };
    sum.locked += vaults[i] ?? 0n;
    sum.poolValue += value ?? 0;
    /* The most the market can still owe: the winning side once it has a result, the larger side before. */
    const won = winner(m);
    sum.outstanding += won === "yes" ? (yes ?? 0n) : won === "no" ? (no ?? 0n) : (yes ?? 0n) > (no ?? 0n) ? (yes ?? 0n) : (no ?? 0n);
    sums.set(m.collateralMint, sum);
    return {
      market: m.address,
      question: shownText(m.name),
      phase,
      endsAt: iso(m.endTs),
      yes: yesPrice(m, nowSeconds),
      collateral: m.collateralMint,
      vault: vaults[i]?.toString() ?? null,
      poolValue: value === null ? null : whole(value),
      supplyYes: yes?.toString() ?? null,
      supplyNo: no?.toString() ?? null,
      lps: lpsOf.get(m.address) ?? 0,
    };
  });
  const collateral = [];
  for (const [mint, sum] of sums) collateral.push({ pay: await payOf(mint), locked: sum.locked.toString(), poolValue: whole(sum.poolValue), outstanding: sum.outstanding.toString() });
  return {
    at: new Date(nowSeconds * 1000).toISOString(),
    program: PM_AMM_PROGRAM_ID,
    markets: count,
    groups: groups.length,
    creators: new Set(markets.map((m) => m.authority)).size,
    providers: new Set(positions.map((p) => p.owner)).size,
    collateral,
    rows,
    notOnChain: ["volume", "fees", "traders"],
  };
}

/** The program's numbers on mainnet, read from its accounts; held for a minute, one read at a time. */
export async function numbers(nowSeconds = now()): Promise<Answer<Numbers>> {
  if (numbersCache && Date.now() - numbersCache.at < NUMBERS_TTL_MS) return { ok: true, value: numbersCache.value };
  try {
    numbersFlight ??= readNumbers(nowSeconds).finally(() => {
      numbersFlight = null;
    });
    const value = await numbersFlight;
    numbersCache = { at: Date.now(), value };
    return { ok: true, value };
  } catch {
    return { ok: false, code: "PROVIDER_UNAVAILABLE" };
  }
}

/* ------------------------------------------------------------------ groups: one event, several outcomes */

export type GroupLeg = Readonly<{
  index: number;
  /** The outcome's own market: it trades like any market. Null while the outcome is not attached. */
  market: string | null;
  label: string | null;
  phase: MarketPhase | null;
  /** The price of this outcome, 0–1. */
  yes: number | null;
  /** Whether this outcome won; null before the result. */
  won: boolean | null;
}>;

export type GroupView = Readonly<{
  group: string;
  title: string;
  creator: string;
  endsAt: string;
  status: "open" | "closed" | "resolved" | "cancelled";
  legs: readonly GroupLeg[];
  /** The outcomes' prices added up; they are separate pools, so it only tends to 1. */
  priceSum: number | null;
}>;

export function groupView(group: GroupState, markets: ReadonlyMap<string, MarketState>, nowSeconds: number): GroupView {
  const legs: GroupLeg[] = group.legs.map((address, index) => {
    const market = address ? (markets.get(address) ?? null) : null;
    return {
      index,
      market: address,
      label: market ? shownText(market.name) : null,
      phase: market ? marketPhase(market, nowSeconds) : null,
      yes: market ? yesPrice(market, nowSeconds) : null,
      won: group.cancelled ? false : group.winningLeg === null ? null : group.winningLeg === index,
    };
  });
  const priced = legs.map((leg) => leg.yes).filter((p): p is number => p !== null);
  return {
    group: group.address,
    title: shownText(group.name),
    creator: group.authority,
    endsAt: iso(group.endTs),
    status: group.cancelled ? "cancelled" : group.resolved ? "resolved" : nowSeconds >= group.endTs ? "closed" : "open",
    legs,
    priceSum: priced.length === legs.length && legs.length > 0 ? priced.reduce((a, b) => a + b, 0) : null,
  };
}

/** Every group of the program as one event with its outcomes; the scan is held for fifteen seconds, as the markets' is. */
export async function groups(nowSeconds = now()): Promise<Answer<readonly GroupView[]>> {
  try {
    const [all, markets] = await Promise.all([readGroups(), readMarkets()]);
    const byAddress = new Map(markets.map((m) => [m.address, m]));
    return { ok: true, value: [...all].sort((a, b) => b.startTs - a.startTs).map((g) => groupView(g, byAddress, nowSeconds)) };
  } catch {
    return { ok: false, code: "PROVIDER_UNAVAILABLE" };
  }
}
