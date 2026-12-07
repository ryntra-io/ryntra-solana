/**
 * The pari a screen reads: the program's vaults a page at a time, or one, each as a `PariView`, with a wallet's own
 * position and what it can do when a wallet is named. Everything is read from the chain: the vault, its market, the
 * position, what the creation wrote down (its rule and the launch's prepaid rent) and who launched the market.
 *
 * The order is one an empty vault cannot buy: pari with stakes first; among them those still running before those
 * that are over; then the USDC bank, largest first (a bank in another coin is not weighed against it); then the latest
 * collection. A page is fifty; `next` is the place after the last one, for the page after it.
 */

import { failure, type PredictionFailure } from "../../failure.ts";
import { readMarket, readMarkets, readMint } from "../chain.server.ts";
import { USDC_MINT } from "../constants.ts";
import { marketKeysHold, type MarketState } from "../market.ts";
import { collateralInfo, judgeAddress } from "./action.server.ts";
import { readBetPosition, readBetVault, readBetVaults, readLaunch, readOrigin, readPositionsOf } from "./chain.server.ts";
import { pariState, type PariState } from "./state.ts";
import type { BetPositionState, BetVaultState } from "./vault.ts";
import { pariView, type PariCollateral, type PariLaunch, type PariOrigin, type PariView } from "./view.ts";

export type Result<T> = Readonly<{ ok: true; value: T }> | PredictionFailure;

export type PariReads = Readonly<{
  vaults(): Promise<readonly BetVaultState[]>;
  vault(address: string): Promise<BetVaultState | null>;
  /** Every market of the program, for the launched vaults of a list. */
  markets(): Promise<readonly MarketState[]>;
  market(address: string): Promise<MarketState | null>;
  position(vault: string, owner: string): Promise<BetPositionState | null>;
  positionsOf(owner: string): Promise<readonly BetPositionState[]>;
  origin(vault: BetVaultState): Promise<PariOrigin>;
  /** Who launched the vault's market and what it cost them; null before a launch or when it cannot be told. */
  launch?(vault: BetVaultState): Promise<PariLaunch | null>;
  mint(mint: string): Promise<Readonly<{ decimals: number; supply: bigint }> | null>;
  judge(): string | null;
  now(): number;
}>;

export const liveReads: PariReads = {
  vaults: () => readBetVaults(),
  vault: (address) => readBetVault(address),
  markets: () => readMarkets(),
  market: (address) => readMarket(address),
  position: (vault, owner) => readBetPosition(vault, owner),
  positionsOf: (owner) => readPositionsOf(owner),
  origin: (vault) => readOrigin(vault),
  launch: (vault) => readLaunch(vault),
  mint: (mint) => readMint(mint),
  judge: () => judgeAddress(),
  now: () => Math.floor(Date.now() / 1000),
};

/** How many pari a page of the list shows. */
export const PARI_PAGE = 50;
/** How many creations and launches a page reads at once. */
const READS_AT_ONCE = 4;

const down = () => failure("PROVIDER_UNAVAILABLE", "down");

function coins(reads: PariReads) {
  const known = new Map<string, Promise<PariCollateral | null>>();
  return (mint: string) => {
    let coin = known.get(mint);
    if (!coin) {
      coin = collateralInfo(reads, mint);
      known.set(mint, coin);
    }
    return coin;
  };
}

/** `fn` over `items`, at most `limit` at once, results in the items' order. */
export async function inTurn<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** A state's place in the order: what still runs before what is over. */
const STATE_RANK: Readonly<Record<PariState, number>> = { collecting: 0, ready: 0, live: 0, awaiting: 1, resolved: 1, settled: 2, voided: 2, stuck: 2 };

/** A vault's place in the list: compared field by field, smaller first. */
export type PariPlace = readonly [empty: 0 | 1, rank: number, usdcBank: bigint, commitEnd: number, address: string];

export function placeOf(vault: BetVaultState, state: PariState): PariPlace {
  const total = vault.yesTotal + vault.noTotal;
  return [total > 0n ? 0 : 1, STATE_RANK[state], vault.collateralMint === USDC_MINT ? total : 0n, vault.commitEndTs, vault.address];
}

/** Negative when `a` comes before `b`. */
export function comparePlaces(a: PariPlace, b: PariPlace): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] !== b[2]) return a[2] > b[2] ? -1 : 1;
  if (a[3] !== b[3]) return b[3] - a[3];
  return a[4] < b[4] ? -1 : a[4] > b[4] ? 1 : 0;
}

/** A place as the opaque cursor a page hands out. */
export const cursorOf = (place: PariPlace): string => Buffer.from(JSON.stringify([place[0], place[1], place[2].toString(), place[3], place[4]])).toString("base64url");

/** A cursor read back; null when it is not one this list wrote. */
export function readCursor(cursor: string): PariPlace | null {
  if (cursor.length > 200) return null;
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(v) || v.length !== 5) return null;
    const [empty, rank, bank, commitEnd, address] = v as unknown[];
    if ((empty !== 0 && empty !== 1) || typeof rank !== "number" || !Number.isInteger(rank) || typeof bank !== "string" || !/^\d{1,25}$/.test(bank)) return null;
    if (typeof commitEnd !== "number" || !Number.isSafeInteger(commitEnd) || typeof address !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return null;
    return [empty, rank, BigInt(bank), commitEnd, address];
  } catch {
    return null;
  }
}

export type PariPage = Readonly<{ pari: readonly PariView[]; next: string | null }>;

/**
 * A page of the list after `after` (a cursor from the page before; null — the first page); with `wallet`, each with
 * that wallet's position and what it can do. With `mine`, only the wallet's own: those it staked in, created or judges.
 */
export async function pariList(wallet: string | null, given: Partial<PariReads> = {}, after: PariPlace | null = null, mine = false): Promise<Result<PariPage>> {
  const reads = { ...liveReads, ...given };
  try {
    const [vaults, markets, positions] = await Promise.all([reads.vaults(), reads.markets(), wallet ? reads.positionsOf(wallet) : Promise.resolve([])]);
    const byMarket = new Map(markets.filter(marketKeysHold).map((m) => [m.address, m]));
    const byVault = new Map(positions.map((p) => [p.vault, p]));
    const coinOf = coins(reads);
    const judge = reads.judge();
    const now = reads.now();
    const placed = vaults
      .map((vault) => {
        const market = vault.market ? (byMarket.get(vault.market) ?? null) : null;
        return { vault, market, place: placeOf(vault, pariState(vault, market, now)) };
      })
      .filter((row) => !mine || (wallet !== null && (byVault.has(row.vault.address) || row.vault.authority === wallet || row.vault.resolver === wallet)))
      .filter((row) => after === null || comparePlaces(row.place, after) > 0)
      .sort((a, b) => comparePlaces(a.place, b.place));
    const page = placed.slice(0, PARI_PAGE);
    const views = await inTurn(page, READS_AT_ONCE, async ({ vault, market }) => {
      const collateral = await coinOf(vault.collateralMint);
      if (!collateral) return null;
      const origin = await reads.origin(vault);
      const launch = origin.launchRent && reads.launch ? await reads.launch(vault) : null;
      return pariView({ vault, market, collateral, origin, launch, judge, wallet: wallet ? { address: wallet, position: byVault.get(vault.address) ?? null } : null, now });
    });
    const last = page[page.length - 1];
    return { ok: true, value: { pari: views.filter((v): v is PariView => v !== null), next: placed.length > PARI_PAGE && last ? cursorOf(last.place) : null } };
  } catch {
    return down();
  }
}

/** One pari; with `wallet`, that wallet's position and what it can do. */
export async function pariOne(address: string, wallet: string | null, given: Partial<PariReads> = {}): Promise<Result<PariView>> {
  const reads = { ...liveReads, ...given };
  try {
    const vault = await reads.vault(address);
    if (!vault) return failure("NOT_FOUND", "pari");
    const [market, position, origin, collateral] = await Promise.all([
      vault.market ? reads.market(vault.market) : Promise.resolve(null),
      wallet ? reads.position(vault.address, wallet) : Promise.resolve(null),
      reads.origin(vault),
      collateralInfo(reads, vault.collateralMint),
    ]);
    if (!collateral) return down();
    const held = market && marketKeysHold(market) ? market : null;
    const launch = origin.launchRent && reads.launch ? await reads.launch(vault) : null;
    return { ok: true, value: pariView({ vault, market: held, collateral, origin, launch, judge: reads.judge(), wallet: wallet ? { address: wallet, position } : null, now: reads.now() }) };
  } catch {
    return down();
  }
}
