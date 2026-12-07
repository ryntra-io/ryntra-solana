/**
 * pm-AMM on chain, one transaction at a time: what it did, which wallet did it, how much USDC it moved, and whether it
 * came through Ryntra — read from the transaction alone, never from Ryntra's own records.
 *
 * The input is a transaction as `getTransaction` gives it in `json` encoding (version 0 allowed): its account keys and
 * the addresses its lookup tables loaded, its instructions and the inner ones its programs called, its token balances
 * before and after. A failed transaction is no event.
 *
 * Through Ryntra means the transaction carries a memo only Ryntra writes:
 * - Ryntra's mark (`RYNTRA_MARK`) — a trade, liquidity added or withdrawn, a pair redeemed, a claim, a result named or
 *   a stake Ryntra built for a wallet;
 * - the rule of a creation in Ryntra's words (`Question: …`, `Rule: …`, `Source: …`, `creationMemo`);
 * - a pari opened with Ryntra's judge (`ryntra:pari:1|…`), the agent's call (`ryntra:call:1|…`), the judge's result
 *   (`ryntra:result:1|…`) or a launch's rent going back (`ryntra:rent:1|…`).
 * The memo counts only at the transaction's top level (never in an instruction another program called), only on an
 * action of the program Ryntra builds (never on `other`), and the mark only as the transaction's last instruction, where
 * the builders put it. A memo is still a claim of origin, not a proof: another tool could write the same words, and its
 * user's real action would then count as one through Ryntra. Reading by a memo cannot tell them apart.
 *
 * The amounts, raw USDC units (six decimals), only where the collateral is USDC:
 * - a trade's volume is its collateral leg before the fee: a buy's amount in, as its data says; a sell's collateral out
 *   of the market's vault, as the vault's balance says (the sells of one vault in one transaction: the vault's fall plus
 *   what the buys of the same vault put in after their fee). A swap from one side to the other has no USDC leg.
 * - the fee is what the program takes of that leg: its 2 % (`feeOf`), half to the protocol, half to the market's creator
 *   — or, when the trader is the market's creator (the swap names no creator account: Anchor's absent account, the
 *   program's own id), the protocol's half alone, since the creator's half stays with them;
 * - a stake is the amount its data commits; liquidity added is the deposit its data names;
 * - paid is what the wallet's own USDC accounts gained in a claim, a payout, a redemption or a withdrawal.
 */

import { fromBase58 } from "../pm-amm/base58.ts";
import { IX, MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID, RYNTRA_MARK, USDC_MINT } from "../pm-amm/constants.ts";
import { readDeposit, readSwap } from "../pm-amm/ix.ts";
import { feeOf, feeSplit } from "../pm-amm/math.ts";
import { BET_IX } from "../pm-amm/bet/constants.ts";
import { readBetCommit } from "../pm-amm/bet/ix.ts";
import { readRentMemo } from "../judge/memo.ts";
import { readMemo } from "../rule/rule.ts";

/* ------------------------------------------------------------------ the transaction as the RPC gives it */

type RawInstruction = Readonly<{ programIdIndex: number; accounts: readonly number[]; data: string }>;
type RawTokenBalance = Readonly<{ accountIndex: number; mint: string; owner?: string; uiTokenAmount: Readonly<{ amount: string }> }>;

export type RawTransaction = Readonly<{
  slot: number;
  blockTime: number | null;
  transaction: Readonly<{
    signatures: readonly string[];
    message: Readonly<{ accountKeys: readonly string[]; header: Readonly<{ numRequiredSignatures: number }>; instructions: readonly RawInstruction[] }>;
  }>;
  meta: Readonly<{
    err: unknown;
    loadedAddresses?: Readonly<{ writable?: readonly string[]; readonly?: readonly string[] }> | null;
    innerInstructions?: readonly Readonly<{ index: number; instructions: readonly RawInstruction[] }>[] | null;
    preTokenBalances?: readonly RawTokenBalance[] | null;
    postTokenBalances?: readonly RawTokenBalance[] | null;
  }> | null;
}>;

/* ------------------------------------------------------------------ the event */

export const NUMBERS_KINDS = [
  "create",
  "pari-open",
  "trade",
  "stake",
  "add",
  "withdraw",
  "claim",
  "residuals",
  "redeem",
  "resolve",
  "pari-launch",
  "pari-resolve",
  "pari-payout",
  "other",
] as const;
export type NumbersKind = (typeof NUMBERS_KINDS)[number];

/** The memo that says the transaction came through Ryntra; null — none did. */
export type NumbersVia = "mark" | "creation" | "pari" | "call" | "result" | "rent";

/** How an event is read; a change in that is a new version, and the rows of an older one are read again. */
export const NUMBERS_EVENT_VERSION = 1;

export type NumbersEvent = Readonly<{
  v: typeof NUMBERS_EVENT_VERSION;
  signature: string;
  slot: number;
  /** Unix seconds of the block; 0 when the node did not say. */
  at: number;
  /**
   * The wallet that acted: the signer the main instruction names (a claim's owner, a trader, a creator), or, when that
   * account signed nothing (a program called the instruction for it), the wallet that paid the network fee.
   */
  wallet: string;
  kind: NumbersKind;
  via: NumbersVia | null;
  /** The market or the pari the main instruction acts on (its second account); null when there is none. */
  market: string | null;
  trades: number;
  /** Raw USDC, decimal strings: the trades' collateral leg, their 2 % fee, the stakes, the liquidity added, the USDC paid to the wallet. */
  traded: string;
  fee: string;
  stakes: number;
  staked: string;
  added: string;
  paid: string;
}>;

/* ------------------------------------------------------------------ reading */

const same = (data: Uint8Array, discriminator: readonly number[]) => data.length >= 8 && discriminator.every((b, i) => data[i] === b);

/** Each program instruction's name, by its first eight bytes; `other` for one the reader does not count. */
const NAMES: readonly (readonly [string, readonly number[]])[] = [
  ...Object.entries(IX),
  ...Object.entries(BET_IX).map(([name, bytes]) => [`bet:${name}`, bytes] as const),
];
const nameOf = (data: Uint8Array): string => NAMES.find(([, bytes]) => same(data, bytes))?.[0] ?? "other";

/** The kind of a transaction, by the first of its program's instructions in this order. */
const KIND_OF: readonly (readonly [string, NumbersKind])[] = [
  ["initializeMarket", "create"],
  ["bet:initializeBetVault", "pari-open"],
  ["swap", "trade"],
  ["bet:betCommit", "stake"],
  ["depositLiquidity", "add"],
  ["withdrawLiquidity", "withdraw"],
  ["claimWinnings", "claim"],
  ["claimLpResiduals", "residuals"],
  ["redeemPair", "redeem"],
  ["resolveMarket", "resolve"],
  ["resolveGroupLeg", "resolve"],
  ["bet:launchBetVault", "pari-launch"],
  ["bet:resolveBetVault", "pari-resolve"],
  ["bet:claimBet", "pari-payout"],
  ["bet:settleBetVault", "pari-payout"],
  ["bet:refundBet", "pari-payout"],
  ["bet:voidBetVault", "pari-payout"],
];

/** Ryntra's words for a creation's rule (`creationMemo`, `ruleMemo`). */
const CREATION_WORDS = /^(Question|Rule|Source): \S/;

/** The memo of Ryntra's this transaction carries; the mark first. */
export function viaOf(memos: readonly string[], creates: boolean): NumbersVia | null {
  if (memos.includes(RYNTRA_MARK)) return "mark";
  for (const text of memos) {
    const read = readMemo(text);
    if (read) return read.kind === "grad_result" ? "result" : read.kind;
    if (readRentMemo(text) !== null) return "rent";
  }
  if (creates && memos.some((text) => CREATION_WORDS.test(text))) return "creation";
  return null;
}

const decoder = new TextDecoder("utf-8", { fatal: true });
const textOf = (data: Uint8Array): string | null => {
  try {
    return decoder.decode(data);
  } catch {
    return null;
  }
};

type Ix = Readonly<{ program: string; accounts: readonly string[]; data: Uint8Array }>;

/** What the program takes of a trade's fee: all of it, or the protocol's half when the market's creator trades. */
const taken = (fee: bigint, byCreator: boolean): bigint => (byCreator ? feeSplit(fee).protocol : fee);

/** The transaction's event; null when it failed, carries no instruction of the program, or cannot be read. */
export function eventOf(tx: RawTransaction): NumbersEvent | null {
  const meta = tx.meta;
  if (!meta || (meta.err !== null && meta.err !== undefined)) return null;
  const message = tx.transaction.message;
  const keys = [...message.accountKeys, ...(meta.loadedAddresses?.writable ?? []), ...(meta.loadedAddresses?.readonly ?? [])];
  const signature = tx.transaction.signatures[0];
  const payer = keys[0];
  if (!signature || !payer) return null;
  const signers = new Set(keys.slice(0, Math.max(1, message.header?.numRequiredSignatures ?? 1)));

  const raws = [...message.instructions, ...(meta.innerInstructions ?? []).flatMap((group) => group.instructions)];
  const ixs: Ix[] = [];
  for (const raw of raws) {
    const data = fromBase58(raw.data);
    const program = keys[raw.programIdIndex];
    if (!data || !program) return null;
    ixs.push({ program, accounts: raw.accounts.map((i) => keys[i] ?? ""), data });
  }
  const own = ixs.filter((ix) => ix.program === PM_AMM_PROGRAM_ID).map((ix) => ({ ...ix, name: nameOf(ix.data) }));
  if (own.length === 0) return null;
  /* Ryntra's memos: top-level ones naming no account; the mark only as the last of them all. */
  const tops = ixs.slice(0, message.instructions.length);
  const memoText = (ix: Ix | undefined) => (ix && ix.program === MEMO_PROGRAM_ID && ix.accounts.length === 0 ? textOf(ix.data) : null);
  const memos = tops.map(memoText).filter((t): t is string => t !== null && t !== RYNTRA_MARK);
  if (memoText(tops[tops.length - 1]) === RYNTRA_MARK) memos.unshift(RYNTRA_MARK);

  /* Token balances by account, USDC only: what an account held before and after. */
  const usdcBefore = new Map<string, bigint>();
  const usdcAfter = new Map<string, bigint>();
  const ownerOf = new Map<string, string>();
  for (const [list, into] of [[meta.preTokenBalances, usdcBefore], [meta.postTokenBalances, usdcAfter]] as const) {
    for (const b of list ?? []) {
      if (b.mint !== USDC_MINT) continue;
      const account = keys[b.accountIndex];
      if (!account) continue;
      into.set(account, BigInt(b.uiTokenAmount.amount));
      if (b.owner) ownerOf.set(account, b.owner);
    }
  }
  const isUsdc = (account: string | undefined) => account !== undefined && (usdcBefore.has(account) || usdcAfter.has(account));
  const deltaOf = (account: string) => (usdcAfter.get(account) ?? 0n) - (usdcBefore.get(account) ?? 0n);

  /* Trades: a buy by its data, the sells of a vault by the vault's balance. */
  let trades = 0;
  let traded = 0n;
  let fee = 0n;
  const vaults = new Map<string, { buysAfterFee: bigint; sells: number; creatorSells: number }>();
  for (const ix of own) {
    if (ix.name !== "swap") continue;
    const swap = readSwap(ix.data);
    if (!swap) continue;
    trades += 1;
    const vault = ix.accounts[5];
    if (!vault || !isUsdc(vault)) continue;
    const at = vaults.get(vault) ?? { buysAfterFee: 0n, sells: 0, creatorSells: 0 };
    const byCreator = ix.accounts[10] === PM_AMM_PROGRAM_ID;
    if (swap.direction === "UsdcToYes" || swap.direction === "UsdcToNo") {
      traded += swap.amountIn;
      fee += taken(feeOf(swap.amountIn), byCreator);
      /* The vault takes the leg less the whole fee, whoever trades. */
      at.buysAfterFee += swap.amountIn - feeOf(swap.amountIn);
    } else if (swap.direction === "YesToUsdc" || swap.direction === "NoToUsdc") {
      at.sells += 1;
      if (byCreator) at.creatorSells += 1;
    }
    vaults.set(vault, at);
  }
  for (const [vault, at] of vaults) {
    if (at.sells === 0) continue;
    const out = at.buysAfterFee - deltaOf(vault);
    if (out <= 0n) continue;
    traded += out;
    /* Sells of one vault by its creator and by someone else in one transaction cannot be told apart: the whole fee. */
    fee += taken(feeOf(out), at.creatorSells === at.sells);
  }

  /* Stakes and liquidity by their data, where the bank they go to holds USDC. */
  let stakes = 0;
  let staked = 0n;
  let added = 0n;
  for (const ix of own) {
    if (ix.name === "bet:betCommit") {
      const commit = readBetCommit(ix.data);
      if (!commit) continue;
      stakes += 1;
      if (isUsdc(ix.accounts[2])) staked += commit.amount;
    } else if (ix.name === "depositLiquidity") {
      const amount = readDeposit(ix.data);
      if (amount !== null && isUsdc(ix.accounts[3])) added += amount;
    }
  }

  const names = new Set(own.map((ix) => ix.name));
  const kind = KIND_OF.find(([name]) => names.has(name))?.[1] ?? "other";
  const main = own.find((ix) => KIND_OF.some(([name, k]) => name === ix.name && k === kind)) ?? own[0]!;
  const actor = main.accounts[0];
  const wallet = actor && signers.has(actor) ? actor : payer;

  /* What the wallet's own USDC accounts gained, for a way out: a claim, a payout, a redemption, a withdrawal. */
  let paid = 0n;
  if (kind === "claim" || kind === "residuals" || kind === "redeem" || kind === "withdraw" || kind === "pari-payout") {
    let gained = 0n;
    for (const account of new Set([...usdcBefore.keys(), ...usdcAfter.keys()])) if (ownerOf.get(account) === wallet) gained += deltaOf(account);
    if (gained > 0n) paid = gained;
  }

  return {
    v: NUMBERS_EVENT_VERSION,
    signature,
    slot: tx.slot,
    at: tx.blockTime ?? 0,
    wallet,
    kind,
    via: kind === "other" ? null : viaOf(memos, kind === "create"),
    market: main.accounts[1] ?? null,
    trades,
    traded: String(traded),
    fee: String(fee),
    stakes,
    staked: String(staked),
    added: String(added),
    paid: String(paid),
  };
}

/** A stored event read back: the same shape, or null for anything else. */
export function readEvent(value: unknown): NumbersEvent | null {
  if (!value || typeof value !== "object") return null;
  const e = value as Record<string, unknown>;
  const whole = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
  const raw = (x: unknown) => typeof x === "string" && /^\d{1,30}$/.test(x);
  const address = (x: unknown) => typeof x === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
  if (e.v !== NUMBERS_EVENT_VERSION || typeof e.signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(e.signature)) return null;
  if (!whole(e.slot) || !whole(e.at) || !address(e.wallet) || !(NUMBERS_KINDS as readonly unknown[]).includes(e.kind)) return null;
  if (e.via !== null && !["mark", "creation", "pari", "call", "result", "rent"].includes(e.via as string)) return null;
  if (e.market !== null && !address(e.market)) return null;
  if (!whole(e.trades) || !whole(e.stakes) || ![e.traded, e.fee, e.staked, e.added, e.paid].every(raw)) return null;
  return {
    v: NUMBERS_EVENT_VERSION,
    signature: e.signature,
    slot: e.slot as number,
    at: e.at as number,
    wallet: e.wallet as string,
    kind: e.kind as NumbersKind,
    via: e.via as NumbersVia | null,
    market: e.market as string | null,
    trades: e.trades as number,
    traded: e.traded as string,
    fee: e.fee as string,
    stakes: e.stakes as number,
    staked: e.staked as string,
    added: e.added as string,
    paid: e.paid as string,
  };
}
