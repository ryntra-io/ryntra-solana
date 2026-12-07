/**
 * The bounds of Ryntra's two pari keys — what each signs, read from the message's bytes (`./view.ts`) and judged
 * against facts the signer reads of the chain itself (`./signer.server.ts`), never against what a caller says.
 *
 * - **`markets`** — the service wallet that opens the agent's calls from the fund. It signs its own pari only: the
 *   opening (`initialize_bet_vault` with the judge as resolver, the call's memo, the fund's stakes on both sides), the
 *   launch of a pari whose authority it is, and its way back out — refund, settle and claim, void and claim — every
 *   payout into its own collateral account. Programs: pm-AMM, Compute Budget, Associated Token (its own account, at its
 *   own cost), Memo. No transfer of any coin anywhere: the fund's USDC goes only into a pari's bank, derived from the
 *   pari's address.
 * - **`judge`** — the key that names results. It signs `resolve_bet_vault` on a pari whose resolver it is — one of the
 *   agent's calls, or a person's pari whose creator put the launch's rent aside — beside the result's memo, and only the
 *   result that memo proves: the rule read from the pari's own creation on chain, its minute passed, the memo's bar that
 *   minute, both prices on the side named and no further apart than the rule allows. `settle_bet_vault` and
 *   `void_bet_vault` of such a pari — a call, or a person's pari with its rent put aside (the fee only); `launch_bet_vault` of such a pari; and the
 *   rent's way back — alone in its message: one System transfer to the wallet that put it aside, of no more than what is
 *   still due, beside the memo naming the pari, once, and never when the judge's own history on chain shows that memo
 *   already. Programs: pm-AMM, Compute Budget, Memo, System.
 *
 * Every pm-AMM instruction is rebuilt from the pari's own address and compared byte for byte — the program, every
 * account in order, the arguments — so a stake lands only in its pari's bank and a payout only in the signer's own
 * account. No account is written beyond what the rebuilt instructions write.
 *
 * Ceilings are the day's budget of **our** keys (`DAY_CEILINGS`): what the fund may stake, the SOL our keys may spend,
 * how many launches and transactions. They bound Ryntra's own wallets and nothing of a person's: no stake, no exit, no
 * claim of anyone else passes through these keys, and a rent's way back to the person who put it aside counts against
 * no ceiling at all — neither its transfer nor its fee.
 *
 * Pure: facts in, a reason or null out.
 */

import { type TransactionInstruction } from "@solana/web3.js";

import { isGraduatedRule, isPriceRule, judgeReads, readMemo, sideFor, type ReadMemo, type Rule } from "../rule/rule.ts";
import { ruleOnChain } from "../rule/hash.ts";
import type { GraduationChainFact } from "../judge/graduation.ts";
import { launchAccounts } from "../pm-amm/bet/build.ts";
import { LAUNCH_RENT_LAMPORTS, MAX_VOID_GRACE_SECONDS, MIN_VOID_GRACE_SECONDS, OPEN_RENT_LAMPORTS, POSITION_RENT_LAMPORTS } from "../pm-amm/bet/constants.ts";
import {
  betActionOf,
  betCommitIx,
  claimBetIx,
  initializeBetVaultIx,
  launchBetVaultIx,
  readBetCommit,
  readInitializeBetVault,
  readLaunchBetVault,
  readResolveBetVault,
  refundBetIx,
  resolveBetVaultIx,
  settleBetVaultIx,
  voidBetVaultIx,
  type PositionAccounts,
  type VaultMarketAccounts,
} from "../pm-amm/bet/ix.ts";
import { launchBlock } from "../pm-amm/bet/math.ts";
import { betPositionAddress, betVaultAddress, vaultCollateralAddress, vaultLpPositionAddress, type BetVaultState } from "../pm-amm/bet/vault.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, MAX_UNITS, MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID, PRIORITY_FEE_CEILING_LAMPORTS, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../pm-amm/constants.ts";
import { readComputeBudget } from "../pm-amm/ix.ts";
import { ata, marketKeys } from "../pm-amm/market.ts";
import { readRentMemo } from "../judge/memo.ts";
import type { PariMessageView, ViewIx } from "./view.ts";

export const PARI_ROLES = ["markets", "judge"] as const;
export type PariRole = (typeof PARI_ROLES)[number];

/** What a message costs the role's wallet, by the bounds' own count. */
export type DayCost = Readonly<{ usdc: bigint; lamports: bigint; launches: number; transactions: number }>;
export type Ceilings = DayCost;

export const NO_COST: DayCost = { usdc: 0n, lamports: 0n, launches: 0, transactions: 0 };

/**
 * The day's budget of each key (UTC day), the fund's and the judge's own — never a bound on a person:
 * - `markets`: 100 USDC of openings (five calls at the default 20), 0.3 SOL of rent and fees, four launches,
 *   sixty transactions;
 * - `judge`: no USDC at all; 5 SOL out — the launches' rent people put aside and its return, plus the network's fees —
 *   a hundred launches, five hundred transactions.
 */
export const DAY_CEILINGS: Readonly<Record<PariRole, Ceilings>> = {
  markets: { usdc: 100_000_000n, lamports: 300_000_000n, launches: 4, transactions: 60 },
  judge: { usdc: 0n, lamports: 5_000_000_000n, launches: 100, transactions: 500 },
};

/** What the signer read of one pari the message names. */
export type VaultFacts = Readonly<{
  /** Null — no such pari on chain (yet). */
  vault: BetVaultState | null;
  /** The launch's rent its creator put aside for the judge, from the creation's own transaction; null — none. */
  launchRent: Readonly<{ paidBy: string; lamports: bigint }> | null;
  /** Who launched its market and what that cost them; null — not launched, or not read yet. */
  launch: Readonly<{ by: string; spentLamports: bigint }> | null;
  /** The rent's return claimed for this pari — being signed (`signature` null) or signed: the transfer is made once. */
  rentBack: Readonly<{ signature: string | null }> | null;
  /** The rule the pari's creation wrote on chain (its memo's hash over the rule its name gives); null — none. */
  rule?: Rule | null;
  /** For a `graduated_by` rule, the finalized DBC curve state & migration proof read independently from Solana. */
  graduation?: GraduationChainFact | null;
  /**
   * Whether the judge's own history on chain already holds a landed transaction with this pari's rent memo; null — not
   * read. A rent's return is signed only on `false`.
   */
  rentOnChain?: boolean | null;
}>;

export type BoundsFacts = Readonly<{
  /** The role's own public address. */
  self: string;
  /** The judge's address: the resolver an opening of the markets key must name. Null — the markets key judges itself. */
  judge: string | null;
  /** The markets key's address: the judge names the result of its calls without a rent put aside. Null — none here. */
  markets?: string | null;
  /** Every pari the message names (`namedVaults`), as the chain holds it now. */
  vaults: ReadonlyMap<string, VaultFacts>;
  /** What the role has signed today, from its journal. */
  spent: DayCost;
  ceilings: Ceilings;
  /** Unix seconds. */
  now: number;
}>;

const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const keysOf = (ix: ViewIx) => ix.keys.map((key) => key.pubkey);

/** Whether an instruction is exactly the expected one: the program, every account in order, the data. */
function same(ix: ViewIx, want: TransactionInstruction): boolean {
  if (ix.programId !== want.programId.toBase58()) return false;
  const got = keysOf(ix);
  const expected = want.keys.map((key) => key.pubkey.toBase58());
  return got.length === expected.length && got.every((key, i) => key === expected[i]) && equalBytes(ix.data, Uint8Array.from(want.data));
}

const writesOf = (want: TransactionInstruction) => want.keys.filter((key) => key.isWritable).map((key) => key.pubkey.toBase58());

/** The pari a pm-AMM bet instruction acts on (its second account), and the vault a rent memo names. */
export function namedVaults(view: PariMessageView): string[] {
  const out = new Set<string>();
  for (const ix of view.instructions) {
    if (ix.programId === PM_AMM_PROGRAM_ID && betActionOf(ix.data) !== null && ix.keys[1]) out.add(ix.keys[1].pubkey);
    if (ix.programId === MEMO_PROGRAM_ID) {
      const vault = readRentMemo(memoText(ix.data) ?? "");
      if (vault) out.add(vault);
    }
  }
  return [...out];
}

function memoText(data: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return null;
  }
}

/** The fee payer, the only signature, and a compute budget within the network's limit and its fee ceiling. */
function headRefusal(view: PariMessageView, self: string): string | null {
  if (view.feePayer !== self) return `the fee payer is ${view.feePayer}, not this key`;
  if (view.signers.length !== 1 || view.signers[0] !== self) return "the message asks for a signature beside this key's";
  let limit: number | null = null;
  let price: bigint | null = null;
  for (const ix of view.instructions) {
    if (ix.programId !== COMPUTE_BUDGET_PROGRAM_ID) continue;
    const read = readComputeBudget(ix.data);
    if (!read || ix.keys.length > 0) return "a compute-budget instruction the bounds do not know";
    if (read.kind === "limit") {
      if (limit !== null) return "two unit limits";
      limit = read.units;
    } else {
      if (price !== null) return "two unit prices";
      price = read.microLamports;
    }
  }
  if (limit !== null && (limit <= 0 || limit > MAX_UNITS)) return "a unit limit above the network's";
  if (price !== null && (price * BigInt(limit ?? MAX_UNITS)) / 1_000_000n > BigInt(PRIORITY_FEE_CEILING_LAMPORTS)) return "a priority fee over its ceiling";
  return null;
}

/** The network's fee of the message: one signature and its priority, lamports. */
export function feeOf(view: PariMessageView): bigint {
  let limit: number | null = null;
  let price = 0n;
  for (const ix of view.instructions) {
    if (ix.programId !== COMPUTE_BUDGET_PROGRAM_ID) continue;
    const read = readComputeBudget(ix.data);
    if (read?.kind === "limit") limit = read.units;
    if (read?.kind === "price") price = read.microLamports;
  }
  return 5_000n + (price * BigInt(limit ?? 200_000) + 999_999n) / 1_000_000n;
}

function positionAccounts(signer: string, vault: string, mint: string): PositionAccounts {
  return { signer, betVault: vault, vaultCollateral: vaultCollateralAddress(vault, mint), userCollateral: ata(mint, signer), position: betPositionAddress(vault, signer) };
}

function vaultMarketAccounts(signer: string, vault: Pick<BetVaultState, "address" | "collateralMint">, market: string): VaultMarketAccounts {
  return {
    signer,
    betVault: vault.address,
    market,
    marketVault: marketKeys(market).vault,
    vaultCollateral: vaultCollateralAddress(vault.address, vault.collateralMint),
    vaultLpPosition: vaultLpPositionAddress(market, vault.address),
  };
}

type Judged = Readonly<{ refusal: string | null; cost: DayCost }>;
const no = (refusal: string): Judged => ({ refusal, cost: NO_COST });

function overCeiling(spent: DayCost, cost: DayCost, ceilings: Ceilings): string | null {
  if (spent.usdc + cost.usdc > ceilings.usdc) return "over the day's ceiling of the fund's USDC";
  if (spent.lamports + cost.lamports > ceilings.lamports) return "over the day's ceiling of this key's SOL";
  if (spent.launches + cost.launches > ceilings.launches) return "over the day's ceiling of launches";
  if (spent.transactions + cost.transactions > ceilings.transactions) return "over the day's ceiling of transactions";
  return null;
}

function writableRefusal(view: PariMessageView, allowed: ReadonlySet<string>): string | null {
  for (const key of view.writable) if (!allowed.has(key)) return `account ${key} is written beyond the action`;
  return null;
}

/* ------------------------------------------------------------------ markets */

/** Why a message is not the markets key's to sign, and what it costs; `refusal` null when it is. */
export function judgeMarkets(view: PariMessageView, facts: BoundsFacts): Judged {
  const self = facts.self;
  const head = headRefusal(view, self);
  if (head) return no(head);
  const resolver = facts.judge ?? self;
  const allowed = new Set<string>([self]);
  const opened = new Map<string, Readonly<{ mint: string; name: string; endsIn: number }>>();
  const memos: string[] = [];
  let usdc = 0n;
  let lamports = feeOf(view);
  let launches = 0;

  /** A pari of the markets key: opened in this message, or on chain with it as the authority. */
  const own = (address: string): Readonly<{ mint: string; vault: BetVaultState | null }> | null => {
    const fresh = opened.get(address);
    if (fresh) return { mint: fresh.mint, vault: null };
    const vault = facts.vaults.get(address)?.vault ?? null;
    return vault && vault.authority === self ? { mint: vault.collateralMint, vault } : null;
  };

  for (const [index, ix] of view.instructions.entries()) {
    const at = `instruction ${index}`;
    switch (ix.programId) {
      case COMPUTE_BUDGET_PROGRAM_ID:
        continue;
      case MEMO_PROGRAM_ID: {
        const text = memoText(ix.data);
        if (text === null) return no(`${at}: a memo that is not text`);
        memos.push(text);
        continue;
      }
      case ASSOCIATED_TOKEN_PROGRAM_ID: {
        const mint = ix.keys[3]?.pubkey ?? "";
        const want = [self, ata(mint, self), self, mint, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID];
        const keys = keysOf(ix);
        if (ix.data.length !== 1 || ix.data[0] !== 1 || keys.length !== want.length || keys.some((key, i) => key !== want[i])) return no(`${at}: an account opened beyond the key's own collateral account`);
        allowed.add(ata(mint, self));
        continue;
      }
      case PM_AMM_PROGRAM_ID: {
        const action = betActionOf(ix.data);
        if (action === null) return no(`${at}: a pm-AMM instruction that is not a pari's (its marker is not on the list)`);
        let want: TransactionInstruction;
        switch (action) {
          case "initializeBetVault": {
            const args = readInitializeBetVault(ix.data);
            if (!args || args.nameText === null) return no(`${at}: an opening the bounds cannot read`);
            const vault = betVaultAddress(args.vaultId);
            const mint = ix.keys[2]?.pubkey ?? "";
            if (facts.vaults.get(vault)?.vault) return no(`${at}: the pari exists already`);
            if (args.resolver !== resolver) return no(`${at}: the opening names ${args.resolver} as its judge, not Ryntra's judge`);
            if (args.allowlist.length > 0) return no(`${at}: a call is open to everyone`);
            if (args.voidGraceSeconds < MIN_VOID_GRACE_SECONDS || args.voidGraceSeconds > MAX_VOID_GRACE_SECONDS) return no(`${at}: the judge's grace is outside the program's own`);
            want = initializeBetVaultIx({ authority: self, betVault: vault, collateralMint: mint, vaultCollateral: vaultCollateralAddress(vault, mint) }, args);
            opened.set(vault, { mint, name: args.nameText, endsIn: args.commitSeconds + args.marketSeconds });
            lamports += BigInt(OPEN_RENT_LAMPORTS + POSITION_RENT_LAMPORTS);
            break;
          }
          case "betCommit": {
            const stake = readBetCommit(ix.data);
            const vault = ix.keys[1]?.pubkey ?? "";
            const mine = own(vault);
            if (!stake) return no(`${at}: a stake the bounds cannot read`);
            if (!mine) return no(`${at}: a stake on a pari that is not the markets key's`);
            want = betCommitIx(positionAccounts(self, vault, mine.mint), stake.side, stake.amount);
            usdc += stake.amount;
            break;
          }
          case "launchBetVault": {
            const marketId = readLaunchBetVault(ix.data);
            const vault = ix.keys[1]?.pubkey ?? "";
            const mine = own(vault);
            if (marketId === null || !mine?.vault) return no(`${at}: a launch of a pari that is not the markets key's`);
            want = launchBetVaultIx(launchAccounts(self, mine.vault, marketId), marketId);
            lamports += BigInt(LAUNCH_RENT_LAMPORTS);
            launches += 1;
            break;
          }
          case "settleBetVault":
          case "voidBetVault": {
            const vault = ix.keys[1]?.pubkey ?? "";
            const mine = own(vault);
            if (!mine?.vault?.market) return no(`${at}: a settlement of a pari that is not the markets key's`);
            const accounts = vaultMarketAccounts(self, mine.vault, mine.vault.market);
            want = action === "settleBetVault" ? settleBetVaultIx(accounts) : voidBetVaultIx(accounts);
            break;
          }
          case "claimBet":
          case "refundBet": {
            const vault = ix.keys[1]?.pubkey ?? "";
            const mine = own(vault);
            if (!mine?.vault) return no(`${at}: a payout from a pari that is not the markets key's`);
            const accounts = positionAccounts(self, vault, mine.mint);
            want = action === "claimBet" ? claimBetIx(accounts) : refundBetIx(accounts);
            break;
          }
          case "resolveBetVault":
            return no(`${at}: naming a result is the judge's, not the markets key's`);
        }
        if (!same(ix, want)) return no(`${at}: the instruction is not the one the pari's address derives`);
        for (const key of writesOf(want)) allowed.add(key);
        continue;
      }
      default:
        return no(`${at}: program ${ix.programId} is not on the markets key's list`);
    }
  }

  /* One opening a message, carrying exactly its call's memo — the rule's hash, its number and chance — and no other line. */
  if (opened.size > 1) return no("more than one opening in a message");
  if (opened.size === 0 && memos.length > 0) return no("a memo beside no opening");
  for (const [vault, open] of opened) {
    if (memos.length !== 1) return no("an opening carries exactly its call's memo");
    const read = readMemo(memos[0]!);
    if (read?.kind !== "call") return no("the opening's memo is not a call's");
    const endsAt = facts.now + open.endsIn;
    const { rule } = ruleOnChain(open.name, memos[0]!, endsAt);
    if (!rule || !isPriceRule(rule) || !judgeReads(rule, endsAt)) return no(`the call's memo does not name the rule of ${vault}'s name and minute`);
  }

  const cost: DayCost = { usdc, lamports, launches, transactions: 1 };
  const writes = writableRefusal(view, allowed);
  if (writes) return { refusal: writes, cost };
  return { refusal: overCeiling(facts.spent, cost, facts.ceilings), cost };
}

/* ------------------------------------------------------------------ judge */

/**
 * The least launch rent the judge sends back, lamports: a transfer to the judge below it is no launch rent — a creation
 * puts aside far more — and dust sent to keep a pari first in the sentinel's reads would cost the judge a fee each
 * time. The sentinel and the bounds read the same figure.
 */
export const RENT_RETURN_MIN = 100_000n;

/** Refusals that stand only until the chain can be read: the step is asked again next round, never held back. */
export const RENT_UNREAD = "the judge's history on chain could not be read for that pari's rent";
export const RENT_NOT_DUE = "that pari's rent is not due back now";
export const RENT_NONE = "a transfer with no rent put aside for that pari";
export const GRAD_UNREAD = "the curve's graduation state on chain could not be read";
export const TEMPORARY_REFUSALS: ReadonlySet<string> = new Set([RENT_UNREAD, RENT_NOT_DUE, RENT_NONE, GRAD_UNREAD]);

/**
 * What of a pari's launch rent is due back to its creator now, lamports; null — nothing is due (none was put aside, it
 * still waits for the launch, or the launch cannot be read yet). The pari started (by the judge: what its launch left;
 * by anyone else: all of it), or it can never start (all of it).
 */
export function rentDue(facts: VaultFacts, self: string, now: number): bigint | null {
  const rent = facts.launchRent;
  const vault = facts.vault;
  if (!rent || !vault) return null;
  if (vault.launched) {
    if (!facts.launch) return null;
    if (facts.launch.by !== self) return rent.lamports;
    return rent.lamports > facts.launch.spentLamports ? rent.lamports - facts.launch.spentLamports : 0n;
  }
  const block = launchBlock(vault, now);
  return block === null || block === "COMMITTING" ? null : rent.lamports;
}

/** Why a message is not the judge's to sign, and what it costs; `refusal` null when it is. */
export function judgeJudge(view: PariMessageView, facts: BoundsFacts): Judged {
  const self = facts.self;
  const head = headRefusal(view, self);
  if (head) return no(head);
  const allowed = new Set<string>([self]);
  const memos: string[] = [];
  const transfers: Readonly<{ to: string; lamports: bigint }>[] = [];
  const results: Readonly<{ vault: BetVaultState; side: "yes" | "no" }>[] = [];
  let pariIxs = 0;
  let lamports = feeOf(view);
  let launches = 0;

  const judged = (address: string): BetVaultState | null => {
    const vault = facts.vaults.get(address)?.vault ?? null;
    return vault && vault.resolver === self ? vault : null;
  };
  /** A person's pari whose creator put the launch's rent aside with the judge: the only kind of person's pari it serves. */
  const prepaid = (vault: BetVaultState) => {
    const rent = facts.vaults.get(vault.address)?.launchRent ?? null;
    return rent !== null && rent.paidBy === vault.authority && rent.lamports >= BigInt(LAUNCH_RENT_LAMPORTS);
  };
  const isCall = (vault: BetVaultState) => facts.markets !== undefined && facts.markets !== null && vault.authority === facts.markets;

  for (const [index, ix] of view.instructions.entries()) {
    const at = `instruction ${index}`;
    switch (ix.programId) {
      case COMPUTE_BUDGET_PROGRAM_ID:
        continue;
      case MEMO_PROGRAM_ID: {
        const text = memoText(ix.data);
        if (text === null) return no(`${at}: a memo that is not text`);
        memos.push(text);
        continue;
      }
      case SYSTEM_PROGRAM_ID: {
        /* A transfer (u32 2, then u64 lamports) out of the judge and nothing else. */
        if (ix.data.length !== 12 || new DataView(ix.data.buffer, ix.data.byteOffset, 12).getUint32(0, true) !== 2) return no(`${at}: a System instruction other than a transfer`);
        const [from, to] = keysOf(ix);
        if (from !== self || !to || ix.keys.length !== 2) return no(`${at}: a transfer that is not out of the judge`);
        transfers.push({ to, lamports: new DataView(ix.data.buffer, ix.data.byteOffset, 12).getBigUint64(4, true) });
        allowed.add(to);
        continue;
      }
      case PM_AMM_PROGRAM_ID: {
        const action = betActionOf(ix.data);
        if (action === null) return no(`${at}: a pm-AMM instruction that is not a pari's (its marker is not on the list)`);
        const address = ix.keys[1]?.pubkey ?? "";
        const vault = judged(address);
        pariIxs += 1;
        let want: TransactionInstruction;
        switch (action) {
          case "resolveBetVault": {
            const side = readResolveBetVault(ix.data);
            if (!vault?.market || side === null) return no(`${at}: a result on a pari this key does not judge`);
            if (!isCall(vault) && !prepaid(vault)) return no(`${at}: a result on a pari whose creator put no rent aside`);
            want = resolveBetVaultIx(self, vault.address, vault.market, side);
            results.push({ vault, side });
            break;
          }
          case "settleBetVault":
          case "voidBetVault": {
            /* Anyone may send either; the judge pays only the fee, and no coin moves to it. */
            if (!vault?.market) return no(`${at}: a settlement of a pari this key does not judge`);
            if (!isCall(vault) && !prepaid(vault)) return no(`${at}: a settlement of a pari whose creator put no rent aside`);
            const accounts = vaultMarketAccounts(self, vault, vault.market);
            want = action === "settleBetVault" ? settleBetVaultIx(accounts) : voidBetVaultIx(accounts);
            break;
          }
          case "launchBetVault": {
            const marketId = readLaunchBetVault(ix.data);
            if (!vault || marketId === null) return no(`${at}: a launch of a pari this key does not judge`);
            const rent = facts.vaults.get(address)?.launchRent ?? null;
            if (!rent || rent.paidBy !== vault.authority || rent.lamports < BigInt(LAUNCH_RENT_LAMPORTS)) return no(`${at}: a launch whose rent its creator did not put aside`);
            want = launchBetVaultIx(launchAccounts(self, vault, marketId), marketId);
            lamports += BigInt(LAUNCH_RENT_LAMPORTS);
            launches += 1;
            break;
          }
          default:
            return no(`${at}: ${action} is not the judge's to sign`);
        }
        if (!same(ix, want)) return no(`${at}: the instruction is not the one the pari's address derives`);
        for (const key of writesOf(want)) allowed.add(key);
        continue;
      }
      default:
        return no(`${at}: program ${ix.programId} is not on the judge's list`);
    }
  }

  if (memos.length > 1) return no("more than one memo");
  const memo = memos[0] ?? null;
  const read = memo === null ? null : readMemo(memo);
  const rentVault = memo === null ? null : readRentMemo(memo);
  const isResultMemo = read?.kind === "result" || read?.kind === "grad_result";
  if (memo !== null && !isResultMemo && rentVault === null) return no("the memo is neither a result's nor a rent's return");
  if (results.length > 0 && !isResultMemo) return no("a result carries the result's memo");
  if (isResultMemo && results.length === 0) return no("a result's memo beside no result");
  if (results.length > 1) return no("more than one result");
  if (isResultMemo) {
    const { vault, side } = results[0]!;
    const vf = facts.vaults.get(vault.address);
    const proof = resultRefusal(vf?.rule ?? null, vault, read, side, facts.now, vf?.graduation ?? null);
    if (proof) return no(proof);
  }

  if (transfers.length > 1) return no("more than one transfer");
  if (transfers.length === 1) {
    const transfer = transfers[0]!;
    if (rentVault === null) return no("a transfer that names no pari's rent");
    if (pariIxs > 0) return no("a rent's return goes alone in its message");
    const vaultFacts = facts.vaults.get(rentVault);
    if (!vaultFacts?.launchRent) return no(RENT_NONE);
    if (vaultFacts.launchRent.lamports < RENT_RETURN_MIN) return no("a transfer to the judge too small to be a launch rent is not returned");
    if (transfer.to !== vaultFacts.launchRent.paidBy) return no(`the rent goes back to ${transfer.to}, not to the wallet that put it aside`);
    if (vaultFacts.rentBack) return no("that pari's rent went back already");
    if (vaultFacts.rentOnChain === true) return no("that pari's rent went back already: the judge's history on chain holds its return");
    if (vaultFacts.rentOnChain !== false) return no(RENT_UNREAD);
    const due = rentDue(vaultFacts, self, facts.now);
    if (due === null) return no(RENT_NOT_DUE);
    if (transfer.lamports <= 0n || transfer.lamports > due) return no("more than is due back");
    /* A person's own money going back: outside every ceiling of the judge's day — the transfer and its fee alike. */
    const writes = writableRefusal(view, allowed);
    return { refusal: writes, cost: NO_COST };
  } else if (rentVault !== null) return no("a rent's memo beside no transfer");

  const cost: DayCost = { usdc: 0n, lamports, launches, transactions: 1 };
  const writes = writableRefusal(view, allowed);
  if (writes) return { refusal: writes, cost };
  return { refusal: overCeiling(facts.spent, cost, facts.ceilings), cost };
}

/**
 * Why a result's memo does not prove the result named, by the rule the pari's creation wrote on chain; null when it
 * does:
 * - price rule: the judge reads that rule for this market, its minute has passed, the memo's bar is that minute, both
 *   prices stand on the side named, and they are no further apart than the rule allows;
 * - graduation rule: the judge reads that rule for this market, its minute has passed, and the signer's own chain read
 *   (`graduation`) confirms the exact migration proof (`grad=1` with `at <= rule.at` and matching signature) or lack of
 *   migration by `rule.at` (`grad=0`, finalized `checkedAt >= rule.at` or migration strictly after `rule.at`).
 */
export function resultRefusal(
  rule: Rule | null,
  vault: Pick<BetVaultState, "marketEndTs">,
  memo: Extract<ReadMemo, { kind: "result" | "grad_result" }> | Readonly<{ price: string; check: string; bar: number }>,
  side: "yes" | "no",
  now: number,
  graduation: GraduationChainFact | null = null,
): string | null {
  if (!rule) return "a result on a pari whose creation names no rule on chain";
  if (!judgeReads(rule, vault.marketEndTs)) return "a result on a pari whose rule the judge does not read";
  if (now < rule.at + 60) return "a result before the rule's minute has closed";
  if (isGraduatedRule(rule)) {
    if (!("kind" in memo) || memo.kind !== "grad_result") return "the result's memo is not a graduation result";
    if (graduation === null || graduation.state === "migrated_no_tx") return GRAD_UNREAD;
    if (graduation.state === "invalid_curve") {
      return "the curve's graduation cannot be verified on chain";
    }
    if (side === "yes") {
      if (!memo.grad) return "the result names Yes while the memo says not graduated";
      if (memo.at > rule.at) return "the graduation transaction landed after the rule's deadline";
      if (graduation.state !== "graduated") return "the chain does not confirm the curve graduated";
      if (graduation.at !== memo.at || graduation.signature !== memo.tx) return "the memo's graduation proof disagrees with the chain";
      return null;
    }
    if (memo.grad) return "the result names No while the memo says graduated";
    if (memo.by !== rule.at) return "the result's memo names another deadline than the rule's minute";
    if (graduation.state === "not_graduated") {
      if (graduation.checkedAt < rule.at) return GRAD_UNREAD;
      if (memo.at !== null || memo.tx !== null) return "the memo cites a late graduation the chain does not show";
      return null;
    }
    if (graduation.at <= rule.at) return "the chain confirms the curve graduated before the deadline";
    if (memo.at !== null && (memo.at !== graduation.at || memo.tx !== graduation.signature)) {
      return "the memo's late graduation proof disagrees with the chain";
    }
    return null;
  }
  if ("kind" in memo && memo.kind !== "result") return "the result's memo is not a price result";
  if (memo.bar !== rule.at) return "the result's memo names another bar than the rule's minute";
  if (sideFor(rule, memo.price) !== side || sideFor(rule, memo.check) !== side) return "the result names a side its memo's prices do not";
  const price = Number(memo.price);
  const check = Number(memo.check);
  if (!(price > 0) || !(check > 0)) return "the result's memo carries no price";
  if ((Math.abs(price - check) / price) * 10_000 > rule.check.max_gap_bps) return "the result's two prices are further apart than the rule allows";
  return null;
}

/** The role's bounds. */
export const judgeFor = (role: PariRole) => (role === "markets" ? judgeMarkets : judgeJudge);
