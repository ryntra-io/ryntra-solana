/**
 * Budgets that live on one vault. Every budget of a person's smart account — regular buys, a bot, the
 * autopilot, a copy — stands on the account's vault 0: one account of the budget's token (the vault's own account of SOL
 * or USDC) and the same accounts of coins for all of them. Her stop of one budget must not close or empty an account
 * another budget of the same account still lives on: that budget's next trade would fall on chain.
 *
 * What lives on the vault is read from the chain (`vaultNeighbours`): every policy of her account that still stands,
 * but those this very stop removes and those that act on another vault (a care, an autopay, the income vault). An account
 * such a policy names — its address in the policy's bytes, or, for a coin's account, the coin's mint in a limit — stays
 * as it is (`names`).
 *
 * The budget's own account, when another budget lives on it, stays open, and only part of it comes home
 * (`sharedAccountAtStop`):
 * - Only a policy with a day's limit of the budget's token can lower that account (the program lets no policy lower a
 *   vault account of a mint it names no limit for): a sale beside a budget names the account — Jupiter lands its SOL
 *   there first — but spends none of it. Each other budget that can spend keeps what its book counts on: what she moved
 *   in for it less what its done trades spent — so its own books (`./mission.ts` `reconcile`) never find less than they
 *   expect, which would pause it for good.
 * - The stopping budget may still trade until her stop lands — a buy the agent is already making, a trade on its way: one
 *   trade's size and every trade of its on its way stay behind as well (`margin`), and come home with the last stop.
 * - Another budget no book accounts for (a copy keeps no such book; a budget the book never joined): only the stopping
 *   budget's own rest by its own book comes home, never more than the known budgets leave. Its book not known either —
 *   nothing comes home now; its rules still go.
 * - A book that does not read leaves the money where it is: her stop still takes the rules off (`./service.server.ts`).
 * The last budget's stop — nothing else lives on the account — takes it all home and closes it, as ever; it reads no book.
 */

import { PublicKey, type Connection } from "@solana/web3.js";

import { policyVaultIndex } from "../autopay/policy.ts";
import type { GuardStore } from "../guard/store.ts";
import { TRADES_KEPT, fundOf, readEntry } from "./book.server.ts";
import { tradeState } from "./mission.ts";
import { readPolicyHead, ssaAddress, SSA_PROGRAM_ID, type SettingsState } from "./ssa.ts";

/** How many policy accounts one read asks for. */
const READ_AT_ONCE = 100;
/** How many such reads go at once. */
const READS_IN_FLIGHT = 4;
/** More policies than any person's account could have written: the settings did not read as they are. */
const SEEDS_BELIEVED = 100_000n;

/** One policy of her account that stands on chain: its address and its bytes. */
export type Neighbour = Readonly<{ address: PublicKey; data: Uint8Array }>;

/** The other policies standing on her vault 0. */
export type Neighbours = Readonly<{ policies: readonly Neighbour[] }>;

export const NO_NEIGHBOURS: Neighbours = Object.freeze({ policies: [] });

const carries = (data: Uint8Array, key: PublicKey, from = 0): boolean => Buffer.from(data).indexOf(key.toBuffer(), from) >= 0;

/** Whether another budget on the vault names any of these keys: an account's address, or a coin's mint. */
export const names = (neighbours: Neighbours, ...keys: readonly PublicKey[]): boolean => neighbours.policies.some((policy) => keys.some((key) => carries(policy.data, key)));

/**
 * The policies of her account that still stand on vault 0, but `removing` — those her stop takes away in the same
 * signature. Every seed the settings' own counter has given is read, however many: a policy whose bytes name another
 * vault is not the budget's neighbour. A read that fails throws: the caller builds no stop on a guess.
 */
export async function vaultNeighbours(
  connection: Pick<Connection, "getMultipleAccountsInfo">,
  settings: PublicKey,
  state: SettingsState,
  removing: readonly PublicKey[],
): Promise<Neighbours> {
  const counter = state.policySeed ?? 0n;
  if (counter > SEEDS_BELIEVED) throw new Error("the settings' policy counter is not believable");
  const gone = new Set(removing.map((key) => key.toBase58()));
  const addresses: PublicKey[] = [];
  for (let seed = counter; seed >= 1n; seed -= 1n) {
    const address = ssaAddress.policy(settings, seed);
    if (!gone.has(address.toBase58())) addresses.push(address);
  }
  const parts: PublicKey[][] = [];
  for (let at = 0; at < addresses.length; at += READ_AT_ONCE) parts.push(addresses.slice(at, at + READ_AT_ONCE));
  const policies: Neighbour[] = [];
  for (let at = 0; at < parts.length; at += READS_IN_FLIGHT) {
    const batch = parts.slice(at, at + READS_IN_FLIGHT);
    const reads = await Promise.all(batch.map((part) => connection.getMultipleAccountsInfo(part, "confirmed")));
    batch.forEach((part, index) =>
      part.forEach((address, n) => {
        const info = reads[index]![n];
        if (!info || !info.owner.equals(SSA_PROGRAM_ID)) return;
        const data = Uint8Array.from(info.data);
        try {
          if (!readPolicyHead(data).settings.equals(settings)) return;
        } catch {
          return;
        }
        /* A policy of another vault — a care, an autopay, the income vault — lives on no account of this one. */
        const vault = policyVaultIndex(data);
        if (vault !== null && vault !== 0) return;
        policies.push({ address, data });
      }),
    );
  }
  return { policies };
}

/**
 * A program-interaction policy's day's limits, read from its bytes: the program keeps the state as the person's approval
 * wrote it up to the limits (`./ssa.ts` `settingsSyncInstruction`) — the kind, the vault's index, every instruction's
 * constraints, no hooks, then the limits. `count` — how many; `first` — the first one's mint; `at` — where the limits
 * begin. Null — the bytes are not such a policy, or not read whole.
 */
export function policyLimits(data: Uint8Array): Readonly<{ count: number; first: PublicKey | null; at: number }> | null {
  const bytes = Buffer.from(data);
  let at = 8 + 32 + 8 + 1 + 8 + 8;
  const need = (n: number) => at + n <= bytes.length;
  const skip = (n: number) => {
    if (!need(n)) throw new Error("short");
    at += n;
  };
  const u32 = () => {
    skip(4);
    return bytes.readUInt32LE(at - 4);
  };
  const u8 = () => {
    skip(1);
    return bytes[at - 1]!;
  };
  const dataRule = () => {
    skip(8); // offset
    const kind = u8();
    if (kind === 5) skip(u32());
    else if (kind <= 4) skip([1, 2, 4, 8, 16][kind]!);
    else throw new Error("value");
    skip(1); // operator
  };
  try {
    const signers = u32();
    if (signers > 64) return null;
    skip(signers * 33 + 2 + 4);
    if (u8() !== 3) return null; // ProgramInteraction
    skip(1); // the vault's index
    for (let constraints = u32(); constraints > 0; constraints -= 1) {
      skip(32); // program
      for (let accounts = u32(); accounts > 0; accounts -= 1) {
        skip(1); // index
        const rule = u8();
        if (rule === 0) skip(u32() * 32);
        else if (rule === 1) for (let rules = u32(); rules > 0; rules -= 1) dataRule();
        else return null;
        if (u8() === 1) skip(32); // owner
      }
      for (let rules = u32(); rules > 0; rules -= 1) dataRule();
    }
    if (u8() !== 0 || u8() !== 0) return null; // hooks: none on any policy of Ryntra's
    const count = u32();
    if (count === 0) return { count, first: null, at };
    if (!need(32)) return null;
    return { count, first: new PublicKey(bytes.subarray(at, at + 32)), at };
  } catch {
    return null;
  }
}

/** The mint of a policy's first day's limit; null — it has none; undefined — the bytes are not such a policy. */
export function firstLimitMint(data: Uint8Array): PublicKey | null | undefined {
  const limits = policyLimits(data);
  return limits === null ? undefined : limits.first;
}

/**
 * Whether a neighbour may lower the account of `mint`. No: a policy whose limits are of other coins only — a sale's.
 * Yes: its first limit is of `mint`; it has several and `mint` is in their bytes; it has none (the program then tracks no
 * account of it); its bytes do not read.
 */
export function spends(neighbour: Neighbour, mint: PublicKey): boolean {
  const limits = policyLimits(neighbour.data);
  if (!limits || limits.count === 0 || !limits.first) return true;
  if (limits.first.equals(mint)) return true;
  return limits.count > 1 && carries(neighbour.data, mint, limits.at);
}

/**
 * A budget as the agent's book counts it, base units of the budget's token: what she moved in for it (null — the entry
 * does not say), what its done trades spent, what trades of its on their way may still spend, its trade's size. `whole` —
 * the book still holds every trade (a book cut to its newest ones counts less spent than there was).
 */
export type BudgetBook = Readonly<{ fund: bigint | null; spent: bigint; pending: bigint; perTrade: bigint; whole: boolean }>;

/**
 * The book of one budget of hers on this account: null — no book knows that policy as such a budget (a copy, a budget the
 * book never joined, a sale beside a budget); throws — the book did not read.
 */
export type BooksOf = (input: Readonly<{ owner: PublicKey; settings: PublicKey; account: PublicKey; policy: PublicKey }>) => Promise<BudgetBook | null>;

/** `BooksOf` from the agent's book: every budget of the person's the agent works (regular buys, bots, the autopilot). */
export const agentBooks =
  (deps: Readonly<{ store: GuardStore; network: "devnet" | "mainnet" }>): BooksOf =>
  async ({ owner, settings, account, policy }) => {
    const entry = await readEntry(deps.store, policy.toBase58(), deps.network);
    if (!entry || entry.record.owner !== owner.toBase58() || entry.record.settings !== settings.toBase58() || entry.record.budget !== account.toBase58()) return null;
    const spent = entry.trades.reduce((sum, trade) => sum + (tradeState(trade) === "ok" ? BigInt(trade.spentRaw) : 0n), 0n);
    const pending = entry.trades.reduce((sum, trade) => sum + (trade.unsettledRaw === undefined ? 0n : BigInt(trade.unsettledRaw)), 0n);
    /* An entry that names neither what she moved in nor the budget it was signed with does not know what it counts on — its trade's size it still knows. */
    const fund = entry.fundRaw === undefined && !entry.preset ? null : fundOf(entry);
    return { fund, spent, pending, perTrade: BigInt(entry.record.perTrade), whole: entry.trades.length < TRADES_KEPT };
  };

/**
 * The stopping budget's part: what stays behind for what it may still spend before her stop lands (`margin`), and its own
 * rest by its own book (`rest`; null — not known). Its policies already gone: nothing of it can spend, margin 0, and its
 * rest is not counted again — it came home with the stop that removed them.
 */
export type SelfShare = Readonly<{ margin: bigint; rest: bigint | null }>;

/** The stopping budget's part from its book: `live` — its policies still stand. */
export const selfShareOf = (book: BudgetBook | null, live: boolean): SelfShare =>
  !live ? { margin: 0n, rest: null } : book ? { margin: book.perTrade + book.pending, rest: book.whole && book.fund !== null ? book.fund - book.spent : null } : { margin: 0n, rest: null };

const atLeastZero = (value: bigint): bigint => (value > 0n ? value : 0n);

/**
 * The shared account at her stop: whether another budget lives on it (`shared` — it stays open), what of it comes home
 * (`home`), what stays (`kept`) and how much of that is the stopping budget's own (`own`: its rest by its book less what
 * came home; null — not known). Alone on it — all of it, closed, and no book is read. `self` — the stopping budget's part,
 * asked only for a shared account. A book that does not read — nothing comes home now, all stays (`unread`).
 */
export type SharedAtStop = Readonly<{ shared: boolean; home: bigint; kept: bigint; own: bigint | null; unread?: true }>;

export async function sharedAccountAtStop(
  input: Readonly<{ neighbours: Neighbours; owner: PublicKey; settings: PublicKey; account: PublicKey; mint: PublicKey; balance: bigint; self: () => Promise<SelfShare | null> }>,
  books: BooksOf | undefined,
): Promise<SharedAtStop> {
  const { neighbours, account, balance } = input;
  if (!names(neighbours, account)) return { shared: false, home: balance, kept: 0n, own: 0n };
  try {
    return await sharedPart(input, books);
  } catch {
    return { shared: true, home: 0n, kept: balance, own: null, unread: true };
  }
}

async function sharedPart(input: Parameters<typeof sharedAccountAtStop>[0], books: BooksOf | undefined): Promise<SharedAtStop> {
  const { neighbours, account, mint, balance } = input;
  const self = books ? await input.self() : null;
  /* Its own share is never more than stays: a book that counts more than the account holds is not believed past it. */
  const ownOf = (home: bigint): bigint | null => {
    if (!self || self.rest === null) return null;
    const own = atLeastZero(self.rest - home);
    return own < balance - home ? own : balance - home;
  };
  const answer = (home: bigint): SharedAtStop => ({ shared: true, home, kept: balance - home, own: ownOf(home) });
  if (!books || !self) return answer(0n);
  let known = 0n;
  let unknown = false;
  for (const policy of neighbours.policies) {
    if (!carries(policy.data, account) || !spends(policy, mint)) continue;
    const book = await books({ owner: input.owner, settings: input.settings, account, policy: policy.address });
    if (book && book.fund !== null) known += atLeastZero(book.fund - book.spent);
    else unknown = true;
  }
  const free = atLeastZero(balance - known - self.margin);
  if (!unknown) return answer(free);
  if (self.rest === null) return answer(0n);
  const own = atLeastZero(self.rest - self.margin);
  return answer(own < free ? own : free);
}
