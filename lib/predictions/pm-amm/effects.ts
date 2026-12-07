/**
 * What a simulated pm-AMM transaction did to the person's own token accounts, and whether that is what they were
 * shown.
 *
 * The byte check (`check.ts`) proves who *can* be paid — the instruction names only the person's ATAs, the market's
 * vault, the protocol's fee account and the creator's. This proves what the exact bytes *do* on mainnet state: on a
 * buy the person's collateral falls by the amount in the bytes and no more, and their outcome tokens rise by at least
 * the least they were shown; on a sell the tokens fall by the amount and the collateral rises by at least the least;
 * on a claim the collateral rises by the winning balance. The two fee accounts' moves are read too and returned as the
 * fee's proof.
 */

import { feeSplit } from "./math.ts";

/** A classic SPL token account's balance from its bytes (amount at offset 64); null when there is no account. */
export function tokenAmount(data: Uint8Array | null | undefined): bigint | null {
  if (!data || data.length < 72) return null;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
}

export type Balances = Readonly<{
  collateral: bigint | null;
  yes: bigint | null;
  no: bigint | null;
  dao: bigint | null;
  /** Null when the creator is the person, or the account is not there. */
  creator: bigint | null;
}>;

export type SimulatedEffects = Readonly<{
  /** Collateral that left (negative) or reached (positive) the person, raw. */
  collateral: bigint;
  yes: bigint;
  no: bigint;
  /** The fee as the simulation paid it: to the protocol and to the creator, raw. */
  fee: Readonly<{ protocol: bigint; creator: bigint }>;
}>;

const delta = (before: bigint | null, after: bigint | null) => (after ?? 0n) - (before ?? 0n);

export function effectsOf(before: Balances, after: Balances): SimulatedEffects {
  return {
    collateral: delta(before.collateral, after.collateral),
    yes: delta(before.yes, after.yes),
    no: delta(before.no, after.no),
    fee: { protocol: delta(before.dao, after.dao), creator: delta(before.creator, after.creator) },
  };
}

export type EffectsIntent =
  /** `keeps` — the creator's half of the fee when the person is the market's creator (the program leaves it with them). */
  | Readonly<{ kind: "buy"; side: "yes" | "no"; amountIn: bigint; leastOut: bigint; keeps?: bigint }>
  | Readonly<{ kind: "sell"; side: "yes" | "no"; amountIn: bigint; leastOut: bigint }>
  | Readonly<{ kind: "claim"; winning: bigint }>;

export type EffectsVerdict = Readonly<{ ok: true; received: bigint; feeProven: boolean }> | Readonly<{ ok: false; detail: string }>;

/**
 * Judges the simulated moves against the action. `received` is what the person gets (tokens on a buy, collateral on
 * a sell or a claim). `feeProven` — the two fee accounts rose by exactly the program's split of a 2 % fee on the
 * collateral leg (a fee account another trade moved in the same instant is not proof, and is not a refusal either).
 */
export function judgeEffects(effects: SimulatedEffects, intent: EffectsIntent, feeExpected: bigint | null): EffectsVerdict {
  const split = feeExpected === null ? null : feeSplit(feeExpected);
  const feeProven = split !== null && effects.fee.protocol === split.protocol && effects.fee.creator === split.creator;
  if (intent.kind === "claim") {
    if (effects.collateral !== intent.winning) return { ok: false, detail: "the claim pays another amount" };
    return { ok: true, received: effects.collateral, feeProven: false };
  }
  const own = intent.side === "yes" ? effects.yes : effects.no;
  const other = intent.side === "yes" ? effects.no : effects.yes;
  if (other !== 0n) return { ok: false, detail: "the other outcome's balance moves" };
  if (intent.kind === "buy") {
    if (-effects.collateral !== intent.amountIn - (intent.keeps ?? 0n)) return { ok: false, detail: "collateral leaves other than the amount entered" };
    if (own < intent.leastOut) return { ok: false, detail: "fewer outcome tokens than shown" };
    return { ok: true, received: own, feeProven };
  }
  if (-own !== intent.amountIn) return { ok: false, detail: "outcome tokens leave other than the amount entered" };
  if (effects.collateral < intent.leastOut) return { ok: false, detail: "less collateral than shown" };
  return { ok: true, received: effects.collateral, feeProven };
}

/* ------------------------------------------------------------------ a market created, liquidity, a pair redeemed */

/** What a simulated action moved on the signer's own accounts, raw: positive — reached them, negative — left them. */
export type Moves = Readonly<{ collateral: bigint; yes: bigint; no: bigint }>;

export function movesOf(before: Readonly<{ collateral: bigint | null; yes: bigint | null; no: bigint | null }>, after: Readonly<{ collateral: bigint | null; yes: bigint | null; no: bigint | null }>): Moves {
  return { collateral: delta(before.collateral, after.collateral), yes: delta(before.yes, after.yes), no: delta(before.no, after.no) };
}

export type ActionEffects =
  /** A market created with its first deposit, or liquidity added: exactly the deposit leaves, nothing else moves. */
  | Readonly<{ kind: "create" | "add"; amount: bigint }>
  /**
   * Liquidity withdrawn or residuals minted, then `pairs` redeemed: the pairs come back as collateral, the rest as
   * tokens. `minted` — what a run of the same action without the redemption minted; `tolerance` — the raw units a
   * rounding of the accrual may differ by between two runs.
   */
  | Readonly<{ kind: "withdraw" | "residuals"; pairs: bigint; minted: Readonly<{ yes: bigint; no: bigint }>; tolerance: bigint }>
  | Readonly<{ kind: "redeem"; amount: bigint }>
  /** `held` — the winning tokens the signer held before; the claim pays at least them, one for one. */
  | Readonly<{ kind: "collect"; held: bigint }>
  | Readonly<{ kind: "resolve" }>;

export type ActionVerdict = Readonly<{ ok: true }> | Readonly<{ ok: false; detail: string }>;

/**
 * Judges the simulated moves of an action against what its ticket says. A way out is held to what it pays the signer
 * — never less than the ticket shows, and no collateral leaving; a way in to the exact amount entered.
 */
export function judgeAction(moves: Moves, intent: ActionEffects): ActionVerdict {
  const no = (detail: string): ActionVerdict => ({ ok: false, detail });
  switch (intent.kind) {
    case "create":
    case "add":
      if (-moves.collateral !== intent.amount) return no("collateral leaves other than the amount entered");
      if (moves.yes !== 0n || moves.no !== 0n) return no("outcome tokens move");
      return { ok: true };
    case "withdraw":
    case "residuals":
      if (moves.collateral !== intent.pairs) return no("the pairs redeemed pay another amount");
      /* Each side: what was minted, less the pairs burned — never fewer tokens than that. */
      if (moves.yes + intent.pairs < intent.minted.yes - intent.tolerance || moves.no + intent.pairs < intent.minted.no - intent.tolerance) return no("fewer outcome tokens than the position mints");
      if (intent.minted.yes <= 0n && intent.minted.no <= 0n) return no("nothing is paid out");
      return { ok: true };
    case "redeem":
      if (moves.collateral !== intent.amount) return no("the pairs redeemed pay another amount");
      if (-moves.yes !== intent.amount || -moves.no !== intent.amount) return no("outcome tokens leave other than the pairs");
      return { ok: true };
    case "collect":
      if (moves.collateral < intent.held) return no("the claim pays less than the winning tokens held");
      return { ok: true };
    case "resolve":
      if (moves.collateral !== 0n || moves.yes !== 0n || moves.no !== 0n) return no("a resolution moves balances");
      return { ok: true };
  }
}
