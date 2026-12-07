/**
 * The check of a pm-AMM transaction before any wallet sees it.
 *
 * It reads the serialized bytes — not the builder's intent — and refuses, with a reason, anything that is not exactly
 * the action the wallet asked for — a trade or a claim, a market created, its result named, liquidity, a pair redeemed:
 *
 * - a version-0 message with no lookup tables, so every account is in plain sight; the signer pays the network fee
 *   and is the only signature the message needs;
 * - programs: pm-AMM, the associated-token program (idempotent opening of the signer's own accounts only), compute
 *   budget (one limit within 1.4 M units, one price within its ceiling) and the memo — exactly one, of no accounts:
 *   Ryntra's mark (`RYNTRA_MARK`), or on a creation that carries its rule, that rule as recorded;
 * - exactly the pm-AMM instructions of the action, each with the accounts the market's own address derives: the
 *   person's outcome tokens and collateral are their own ATAs, the protocol's half of the fee goes to the protocol's
 *   ATA, the creator's half to the ATA of the market's authority — no one else is named, so no one else is paid;
 * - on a buy: collateral in no more than the person entered, outcome tokens out no fewer than the least they were
 *   shown; on a sell: tokens in no more than entered, collateral out no less than shown.
 *
 * Nothing here signs or sends. The effects — who actually received what — are proven separately by simulation
 * (`effects.ts`).
 */

import { VersionedTransaction, type MessageV0 } from "@solana/web3.js";

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  MAX_UNITS,
  MEMO_PROGRAM_ID,
  MIN_DEPOSIT_RAW,
  METAPLEX_PROGRAM_ID,
  PM_AMM_PROGRAM_ID,
  PRIORITY_FEE_CEILING_LAMPORTS,
  RYNTRA_MARK,
  SYSTEM_PROGRAM_ID,
  SYSVAR_RENT_ID,
  TOKEN_PROGRAM_ID,
} from "./constants.ts";
import { isClaimLpResiduals, isClaimWinnings, readComputeBudget, readDeposit, readInitialize, readRedeem, readResolve, readResolveGroupLeg, readSwap, readWithdraw, type SwapDirectionName } from "./ix.ts";
import { ata, daoFeeAccount, lpPositionAddress, marketAddress, marketKeys, metadataAddress, type MarketState } from "./market.ts";

export type PersonIntent =
  | Readonly<{ kind: "buy"; owner: string; market: MarketState; side: "yes" | "no"; amountIn: bigint; leastOut: bigint }>
  | Readonly<{ kind: "sell"; owner: string; market: MarketState; side: "yes" | "no"; amountIn: bigint; leastOut: bigint }>
  /**
   * `cascade` — for an outcome of a resolved group that has no result of its own yet: the outcome's index, whose
   * cascade (`resolve_group_leg`) the claim sends first. A number — that instruction is required, with that index;
   * null — it must be absent; left out — it may be there, held to the market's own group and address (the program
   * itself refuses another index).
   */
  | Readonly<{ kind: "claim"; owner: string; market: MarketState; cascade?: number | null }>;

export type CreatorIntent =
  /** `memo` — the rule and the source the creation carries on chain; null — it must carry none. */
  | Readonly<{ kind: "create"; creator: string; marketId: bigint; endTs: number; name: string; initialPriceBps: number; liquidity: bigint; collateralMint: string; memo: string | null }>
  | Readonly<{ kind: "resolve"; creator: string; market: MarketState; side: "yes" | "no" }>
  /** `residuals` — whether the creator's LP residuals are minted first (only when some are pending). */
  | Readonly<{ kind: "collect"; creator: string; market: MarketState; residuals: boolean }>;

export type CheckRefusal = Readonly<{ ok: false; reason: CheckReason; detail: string }>;
export type CheckResult = Readonly<{ ok: true }> | CheckRefusal;

export const CHECK_REASONS = ["VERSION", "LOOKUP_TABLE", "PAYER", "SIGNERS", "PROGRAM", "BUDGET", "TOKEN_ACCOUNT", "SHAPE", "ACCOUNTS", "DIRECTION", "AMOUNT", "MINIMUM", "AUTHORITY", "TERMS"] as const;
export type CheckReason = (typeof CHECK_REASONS)[number];

const refuse = (reason: CheckReason, detail: string): CheckRefusal => ({ ok: false, reason, detail });

type Ix = Readonly<{ program: string; accounts: readonly string[]; data: Uint8Array }>;

function readMessage(bytes: Uint8Array): Readonly<{ message: MessageV0; keys: readonly string[]; ixs: readonly Ix[] }> | CheckRefusal {
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(bytes);
  } catch {
    return refuse("SHAPE", "the bytes are not a transaction");
  }
  if (tx.message.version !== 0) return refuse("VERSION", "a version-0 message is expected");
  const message = tx.message as MessageV0;
  if (message.addressTableLookups.length > 0) return refuse("LOOKUP_TABLE", "every account must be in the message itself");
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  const ixs = message.compiledInstructions.map((ix) => ({
    program: keys[ix.programIdIndex] ?? "",
    accounts: ix.accountKeyIndexes.map((i) => keys[i] ?? ""),
    data: ix.data,
  }));
  return { message, keys, ixs };
}

function signerAndBudget(message: MessageV0, keys: readonly string[], ixs: readonly Ix[], signer: string): CheckRefusal | null {
  if (keys[0] !== signer) return refuse("PAYER", "the signer must pay the network fee");
  if (message.header.numRequiredSignatures !== 1) return refuse("SIGNERS", "the signer must be the only signature");
  let limit: number | null = null;
  let price: bigint | null = null;
  for (const ix of ixs) {
    if (ix.program !== COMPUTE_BUDGET_PROGRAM_ID) continue;
    if (ix.accounts.length > 0) return refuse("BUDGET", "a compute-budget instruction names no accounts");
    const read = readComputeBudget(ix.data);
    if (!read) return refuse("BUDGET", "unknown compute-budget instruction");
    if (read.kind === "limit") {
      if (limit !== null) return refuse("BUDGET", "two unit limits");
      limit = read.units;
    } else {
      if (price !== null) return refuse("BUDGET", "two unit prices");
      price = read.microLamports;
    }
  }
  if (limit !== null && (limit <= 0 || limit > MAX_UNITS)) return refuse("BUDGET", "unit limit out of range");
  if (price !== null) {
    const units = BigInt(limit ?? MAX_UNITS);
    if ((price * units) / 1_000_000n > BigInt(PRIORITY_FEE_CEILING_LAMPORTS)) return refuse("BUDGET", "priority fee over its ceiling");
  }
  return null;
}

/** An idempotent opening of `signer`'s own token account for one of `mints`, paid by the signer. */
function tokenAccountOpening(ix: Ix, signer: string, mints: readonly string[]): CheckRefusal | null {
  if (ix.data.length !== 1 || ix.data[0] !== 1) return refuse("TOKEN_ACCOUNT", "only an idempotent opening is allowed");
  const [payer, account, owner, mint, system, token] = ix.accounts;
  if (ix.accounts.length !== 6 || system !== SYSTEM_PROGRAM_ID || token !== TOKEN_PROGRAM_ID) return refuse("TOKEN_ACCOUNT", "unexpected accounts");
  if (payer !== signer || owner !== signer) return refuse("TOKEN_ACCOUNT", "a token account may be opened only for the signer, at the signer's cost");
  if (!mint || !mints.includes(mint) || account !== ata(mint, signer)) return refuse("TOKEN_ACCOUNT", "unexpected token account");
  return null;
}

const equal = (got: readonly string[], want: readonly string[]) => got.length === want.length && got.every((k, i) => k === want[i]);

/**
 * Splits the instructions into the action's own (pm-AMM, memo) and the ones around it, refusing any other program.
 * `mints` — the coins the action itself needs an account of: the signer's own account may be opened for each, once.
 */
function partition(ixs: readonly Ix[], signer: string, mints: readonly string[]): Readonly<{ own: readonly Ix[]; memos: readonly Ix[] }> | CheckRefusal {
  const own: Ix[] = [];
  const memos: Ix[] = [];
  const opened = new Set<string>();
  for (const ix of ixs) {
    if (ix.program === PM_AMM_PROGRAM_ID) own.push(ix);
    else if (ix.program === COMPUTE_BUDGET_PROGRAM_ID) continue;
    else if (ix.program === ASSOCIATED_TOKEN_PROGRAM_ID) {
      const bad = tokenAccountOpening(ix, signer, mints);
      if (bad) return bad;
      if (opened.has(ix.accounts[1])) return refuse("TOKEN_ACCOUNT", "a token account is opened twice");
      opened.add(ix.accounts[1]);
    } else if (ix.program === MEMO_PROGRAM_ID && ix.accounts.length === 0) memos.push(ix);
    else return refuse("PROGRAM", `program ${ix.program} is not allowed`);
  }
  return { own, memos };
}

/** The memo's bytes as text; null when they are not well-formed UTF-8 — such bytes equal no intent. */
function memoText(data: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return null;
  }
}

/**
 * The memo a transaction carries: exactly one, with exactly `want`'s text — Ryntra's mark, or a creation's rule. A
 * memo moves nothing; it is held to the letter so the bytes the wallet signs are the bytes Ryntra built.
 */
function memoRefusal(memos: readonly Ix[], want: string): CheckRefusal | null {
  if (memos.length !== 1) return refuse("TERMS", memos.length === 0 ? "Ryntra's mark is missing" : "one memo is expected");
  if (memoText(memos[0]!.data) !== want) return refuse("TERMS", want === RYNTRA_MARK ? "the memo is not Ryntra's mark" : "the rule's memo differs from the market's record");
  return null;
}

/**
 * A cascade read: `resolve_group_leg` for exactly this market under the group the market itself names. `leg` — the
 * index the ticket shows, when it shows one.
 */
function cascaded(ix: Ix, market: MarketState, leg: number | null): CheckRefusal | null {
  const index = readResolveGroupLeg(ix.data);
  if (index === null) return refuse("SHAPE", "a cascade is expected first");
  if (!market.group) return refuse("ACCOUNTS", "the market is not an outcome of a group");
  if (!equal(ix.accounts, [market.group, market.address])) return refuse("ACCOUNTS", "the cascade names another group or market");
  if (leg !== null && index !== leg) return refuse("TERMS", "the cascade names another outcome");
  return null;
}

/* ------------------------------------------------------------------ the person */

function directionOf(kind: "buy" | "sell", side: "yes" | "no"): SwapDirectionName {
  if (kind === "buy") return side === "yes" ? "UsdcToYes" : "UsdcToNo";
  return side === "yes" ? "YesToUsdc" : "NoToUsdc";
}

/** The accounts a person's swap must name, in the program's order. */
export function expectedSwapAccounts(owner: string, market: MarketState): readonly string[] {
  const keys = marketKeys(market.address);
  return [
    owner,
    market.address,
    market.collateralMint,
    keys.yesMint,
    keys.noMint,
    keys.vault,
    ata(market.collateralMint, owner),
    ata(keys.yesMint, owner),
    ata(keys.noMint, owner),
    daoFeeAccount(market.collateralMint),
    owner === market.authority ? PM_AMM_PROGRAM_ID : ata(market.collateralMint, market.authority, true),
    TOKEN_PROGRAM_ID,
  ];
}

export function expectedClaimAccounts(owner: string, market: MarketState): readonly string[] {
  const keys = marketKeys(market.address);
  return [owner, market.address, market.collateralMint, keys.yesMint, keys.noMint, keys.vault, ata(keys.yesMint, owner), ata(keys.noMint, owner), ata(market.collateralMint, owner), TOKEN_PROGRAM_ID];
}

export function checkPersonTransaction(bytes: Uint8Array, intent: PersonIntent): CheckResult {
  const read = readMessage(bytes);
  if ("ok" in read) return read;
  const { message, keys, ixs } = read;
  const bad = signerAndBudget(message, keys, ixs, intent.owner);
  if (bad) return bad;
  const marketKeysOf = marketKeys(intent.market.address);
  if (marketKeysOf.yesMint !== intent.market.yesMint || marketKeysOf.noMint !== intent.market.noMint || marketKeysOf.vault !== intent.market.vault) {
    return refuse("ACCOUNTS", "the market's mints or vault are not its own");
  }
  const parts = partition(ixs, intent.owner, [intent.market.collateralMint, marketKeysOf.yesMint, marketKeysOf.noMint]);
  if ("ok" in parts) return parts;
  const marked = memoRefusal(parts.memos, RYNTRA_MARK);
  if (marked) return marked;
  if (intent.kind === "claim") {
    const withCascade = parts.own.length === 2;
    if (parts.own.length !== 1 && !withCascade) return refuse("SHAPE", "a claim is expected");
    if (withCascade ? intent.cascade === null : typeof intent.cascade === "number") return refuse("SHAPE", withCascade ? "a cascade the ticket does not show" : "the cascade is missing");
    if (withCascade) {
      const bad = cascaded(parts.own[0], intent.market, intent.cascade ?? null);
      if (bad) return bad;
    }
    const ix = parts.own[parts.own.length - 1];
    if (!isClaimWinnings(ix.data)) return refuse("SHAPE", "a claim is expected");
    if (!equal(ix.accounts, expectedClaimAccounts(intent.owner, intent.market))) return refuse("ACCOUNTS", "the claim names other accounts");
    return { ok: true };
  }
  if (parts.own.length !== 1) return refuse("SHAPE", "exactly one pm-AMM instruction is expected");
  const [ix] = parts.own;
  const swap = readSwap(ix.data);
  if (!swap) return refuse("SHAPE", "a swap is expected");
  if (swap.direction !== directionOf(intent.kind, intent.side)) return refuse("DIRECTION", "the swap goes the other way");
  if (!equal(ix.accounts, expectedSwapAccounts(intent.owner, intent.market))) return refuse("ACCOUNTS", "the swap names other accounts");
  if (swap.amountIn <= 0n || swap.amountIn > intent.amountIn) return refuse("AMOUNT", "more goes in than was entered");
  if (swap.minOutput < intent.leastOut || swap.minOutput === 0n) return refuse("MINIMUM", "the least received is below what was shown");
  return { ok: true };
}

/* ------------------------------------------------------------------ the creator (its own wallet's signature) */

export function checkCreatorTransaction(bytes: Uint8Array, intent: CreatorIntent): CheckResult {
  const read = readMessage(bytes);
  if ("ok" in read) return read;
  const { message, keys, ixs } = read;
  const bad = signerAndBudget(message, keys, ixs, intent.creator);
  if (bad) return bad;

  if (intent.kind === "create") {
    const address = marketAddress(intent.marketId);
    const mk = marketKeys(address);
    const parts = partition(ixs, intent.creator, []);
    if ("ok" in parts) return parts;
    if (parts.own.length !== 2) return refuse("SHAPE", "a creation and one deposit are expected");
    const [init, deposit] = parts.own;
    const terms = readInitialize(init.data);
    if (!terms) return refuse("SHAPE", "a creation is expected first");
    if (terms.marketId !== intent.marketId || terms.endTs !== intent.endTs || terms.name !== intent.name || terms.initialPriceBps !== intent.initialPriceBps) {
      return refuse("TERMS", "the creation's terms differ from the market's record");
    }
    const initAccounts = [intent.creator, address, intent.collateralMint, mk.yesMint, mk.noMint, mk.vault, metadataAddress(mk.yesMint), metadataAddress(mk.noMint), METAPLEX_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, SYSVAR_RENT_ID];
    if (!equal(init.accounts, initAccounts)) return refuse("ACCOUNTS", "the creation names other accounts");
    if (readDeposit(deposit.data) !== intent.liquidity || intent.liquidity < MIN_DEPOSIT_RAW) return refuse("AMOUNT", "the deposit differs from the market's record");
    const depositAccounts = [intent.creator, address, intent.collateralMint, mk.vault, ata(intent.collateralMint, intent.creator), lpPositionAddress(address, intent.creator), SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID];
    if (!equal(deposit.accounts, depositAccounts)) return refuse("ACCOUNTS", "the deposit names other accounts");
    /* A creation with its rule carries that rule as its memo; one with none carries Ryntra's mark. */
    return memoRefusal(parts.memos, intent.memo ?? RYNTRA_MARK) ?? { ok: true };
  }

  if (intent.market.authority !== intent.creator) return refuse("AUTHORITY", "only the market's creator resolves or collects it");
  const mk = marketKeys(intent.market.address);
  const parts = partition(ixs, intent.creator, intent.kind === "resolve" ? [] : [intent.market.collateralMint, mk.yesMint, mk.noMint]);
  if ("ok" in parts) return parts;
  const marked = memoRefusal(parts.memos, RYNTRA_MARK);
  if (marked) return marked;

  if (intent.kind === "resolve") {
    if (parts.own.length !== 1) return refuse("SHAPE", "exactly one resolution is expected");
    const [ix] = parts.own;
    const side = readResolve(ix.data);
    if (side !== intent.side) return refuse("DIRECTION", "the resolution names the other side");
    if (!equal(ix.accounts, [intent.creator, intent.market.address])) return refuse("ACCOUNTS", "the resolution names other accounts");
    return { ok: true };
  }

  if (parts.own.length !== (intent.residuals ? 2 : 1)) return refuse("SHAPE", intent.residuals ? "the residuals and the claim are expected" : "the claim alone is expected");
  const claim = parts.own[parts.own.length - 1];
  if (intent.residuals) {
    const residuals = parts.own[0];
    if (!isClaimLpResiduals(residuals.data)) return refuse("SHAPE", "the residuals come first");
    const residualAccounts = [intent.creator, intent.market.address, mk.yesMint, mk.noMint, lpPositionAddress(intent.market.address, intent.creator), ata(mk.yesMint, intent.creator), ata(mk.noMint, intent.creator), TOKEN_PROGRAM_ID];
    if (!equal(residuals.accounts, residualAccounts)) return refuse("ACCOUNTS", "the residuals name other accounts");
  }
  if (!isClaimWinnings(claim.data) || !equal(claim.accounts, expectedClaimAccounts(intent.creator, intent.market))) return refuse("ACCOUNTS", "the claim names other accounts");
  return { ok: true };
}

/* ------------------------------------------------------------------ liquidity, a pair redeemed, and what is collected */

/**
 * What a wallet asks of a market's pool: liquidity added or withdrawn, the position's residuals, a pair of «Yes» and
 * «No» redeemed for collateral, and — after the result — everything the wallet is owed collected. `pairs` is what a
 * withdrawal or the residuals redeem in the same transaction (0 — nothing).
 */
export type PoolIntent =
  | Readonly<{ kind: "add"; owner: string; market: MarketState; amount: bigint }>
  | Readonly<{ kind: "withdraw"; owner: string; market: MarketState; shares: bigint; pairs: bigint }>
  | Readonly<{ kind: "residuals"; owner: string; market: MarketState; pairs: bigint }>
  | Readonly<{ kind: "redeem"; owner: string; market: MarketState; amount: bigint }>
  /** `cascade` — the outcome's index when the collection first gives an outcome of a resolved group its result; null otherwise. */
  | Readonly<{ kind: "collect"; owner: string; market: MarketState; residuals: boolean; cascade: number | null }>;

export function expectedRedeemAccounts(owner: string, market: MarketState): readonly string[] {
  const keys = marketKeys(market.address);
  return [owner, market.address, market.collateralMint, keys.yesMint, keys.noMint, keys.vault, ata(keys.yesMint, owner), ata(keys.noMint, owner), ata(market.collateralMint, owner), TOKEN_PROGRAM_ID];
}

/**
 * The same reading of the bytes as a trade's, for the pool's actions. Every account is the market's own or the
 * signer's own: collateral leaves only the signer's account for the market's vault, and comes only from that vault to
 * the signer's account; outcome tokens are minted only to the signer's accounts; the LP position is the signer's. The
 * amounts are the intent's to the unit: the deposit, the shares burned, the pairs redeemed.
 */
export function checkPoolTransaction(bytes: Uint8Array, intent: PoolIntent): CheckResult {
  const read = readMessage(bytes);
  if ("ok" in read) return read;
  const { message, keys, ixs } = read;
  const bad = signerAndBudget(message, keys, ixs, intent.owner);
  if (bad) return bad;
  const { owner, market } = intent;
  const mk = marketKeys(market.address);
  if (mk.yesMint !== market.yesMint || mk.noMint !== market.noMint || mk.vault !== market.vault) return refuse("ACCOUNTS", "the market's mints or vault are not its own");
  /* The accounts an action may open are the ones it pays into: none for a deposit, the collateral's for a redemption. */
  const redeems = intent.kind === "redeem" || ((intent.kind === "withdraw" || intent.kind === "residuals") && intent.pairs > 0n);
  const needs = intent.kind === "add" ? [] : intent.kind === "redeem" ? [market.collateralMint] : intent.kind === "collect" || redeems ? [market.collateralMint, mk.yesMint, mk.noMint] : [mk.yesMint, mk.noMint];
  const parts = partition(ixs, owner, needs);
  if ("ok" in parts) return parts;
  const marked = memoRefusal(parts.memos, RYNTRA_MARK);
  if (marked) return marked;
  const lp = lpPositionAddress(market.address, owner);
  const userYes = ata(mk.yesMint, owner);
  const userNo = ata(mk.noMint, owner);

  /* A redemption that rides after a withdrawal or the residuals, or stands alone. */
  const redeemed = (ix: Ix | undefined, pairs: bigint): CheckRefusal | null => {
    if (!ix) return refuse("SHAPE", "a redemption is expected");
    const amount = readRedeem(ix.data);
    if (amount === null) return refuse("SHAPE", "a redemption is expected");
    if (amount !== pairs || pairs <= 0n) return refuse("AMOUNT", "the pairs redeemed differ from the ticket");
    if (!equal(ix.accounts, expectedRedeemAccounts(owner, market))) return refuse("ACCOUNTS", "the redemption names other accounts");
    return null;
  };

  if (intent.kind === "add") {
    if (parts.own.length !== 1) return refuse("SHAPE", "exactly one deposit is expected");
    const amount = readDeposit(parts.own[0].data);
    if (amount === null) return refuse("SHAPE", "a deposit is expected");
    if (amount !== intent.amount || intent.amount < MIN_DEPOSIT_RAW) return refuse("AMOUNT", "the deposit differs from the amount entered");
    if (!equal(parts.own[0].accounts, [owner, market.address, market.collateralMint, mk.vault, ata(market.collateralMint, owner), lp, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID])) {
      return refuse("ACCOUNTS", "the deposit names other accounts");
    }
    return { ok: true };
  }

  if (intent.kind === "redeem") {
    if (parts.own.length !== 1) return refuse("SHAPE", "exactly one redemption is expected");
    return redeemed(parts.own[0], intent.amount) ?? { ok: true };
  }

  if (intent.kind === "collect") {
    const first = intent.cascade === null ? 0 : 1;
    if (parts.own.length !== first + (intent.residuals ? 2 : 1)) return refuse("SHAPE", intent.residuals ? "the residuals and the claim are expected" : "the claim alone is expected");
    if (intent.cascade !== null) {
      const bad = cascaded(parts.own[0], market, intent.cascade);
      if (bad) return bad;
    }
    if (intent.residuals) {
      const residuals = parts.own[first];
      if (!isClaimLpResiduals(residuals.data)) return refuse("SHAPE", "the residuals come first");
      if (!equal(residuals.accounts, [owner, market.address, mk.yesMint, mk.noMint, lp, userYes, userNo, TOKEN_PROGRAM_ID])) return refuse("ACCOUNTS", "the residuals name other accounts");
    }
    const claim = parts.own[parts.own.length - 1];
    if (!isClaimWinnings(claim.data)) return refuse("SHAPE", "a claim is expected");
    if (!equal(claim.accounts, expectedClaimAccounts(owner, market))) return refuse("ACCOUNTS", "the claim names other accounts");
    return { ok: true };
  }

  if (intent.pairs < 0n) return refuse("AMOUNT", "the pairs redeemed differ from the ticket");
  if (parts.own.length !== (intent.pairs > 0n ? 2 : 1)) return refuse("SHAPE", intent.pairs > 0n ? "the action and one redemption are expected" : "the action alone is expected");
  const [first, second] = parts.own;
  if (intent.kind === "withdraw") {
    const shares = readWithdraw(first.data);
    if (shares === null) return refuse("SHAPE", "a withdrawal is expected first");
    if (shares !== intent.shares || intent.shares <= 0n) return refuse("AMOUNT", "the shares burned differ from the ticket");
    if (!equal(first.accounts, [owner, market.address, market.collateralMint, mk.yesMint, mk.noMint, lp, userYes, userNo, TOKEN_PROGRAM_ID])) return refuse("ACCOUNTS", "the withdrawal names other accounts");
  } else {
    if (!isClaimLpResiduals(first.data)) return refuse("SHAPE", "the residuals are expected first");
    if (!equal(first.accounts, [owner, market.address, mk.yesMint, mk.noMint, lp, userYes, userNo, TOKEN_PROGRAM_ID])) return refuse("ACCOUNTS", "the residuals name other accounts");
  }
  if (intent.pairs > 0n) return redeemed(second, intent.pairs) ?? { ok: true };
  return { ok: true };
}
