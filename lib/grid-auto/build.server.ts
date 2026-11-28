/**
 * What the agent builds for a grid in a smart-account vault: the inner instructions of one place, one
 * collect, one close, each of DLMM Pro alone, and the execution through the grid's policy that wraps them.
 *
 * The SDK builds the call as it would for a wallet; whatever else it adds around it — an associated account opened, SOL
 * wrapped, wrapped SOL closed after — is dropped: the vault's accounts are opened by the person once, at enable, and a
 * policy holds no rule for anything but the program's three calls. A build that would need more (a tick array bitmap
 * extension the pool lacks) is refused here, before the signer sees it.
 *
 * The bytes are judged again by `./judge.ts` before the agent's key signs them, and by the chain after.
 */

import { DlmmProClient, calculateTransferFeeIncludedAmount, deriveLimitOrder, findNftAccount, tickIndexFromId } from "@meteora-ag/dlmm-pro-sdk";
import { unpackMint } from "@solana/spl-token";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";

import { carePolicyExecuteInstruction } from "../care/ssa-care.ts";
import type { GridAuto } from "./enable.ts";
import { DLMM_PRO_PROGRAM_ID, GRID_ORDER_TICKS, GRID_RULES, TOKEN_2022_PROGRAM, gridRuleOf, vaultAccountOf } from "./terms.ts";

export type GridTick = Readonly<{ id: number; amount: bigint }>;

/** The program's own calls of a build, nothing around them. */
export const programOnly = (instructions: readonly TransactionInstruction[]): TransactionInstruction[] => instructions.filter((instruction) => instruction.programId.equals(DLMM_PRO_PROGRAM_ID));

/** Ticks the pool's own bitmap of tick arrays reaches: beyond it the program wants an extension, which no policy rule makes. */
const BITMAP_SIZE = 512;
export function withinBitmap(tickId: number, tickSpacing: number): boolean {
  const index = tickIndexFromId(tickId, tickSpacing);
  return index >= -BITMAP_SIZE && index <= BITMAP_SIZE - 1;
}

export type GridPlaceBuild = Readonly<{ inner: readonly TransactionInstruction[]; order: PublicKey; nftAccount: PublicKey; maxAmount: bigint; side: "ask" | "bid"; ticks: readonly GridTick[] }>;

/** One order of the vault on one side of the price: the coin from the vault's own account, the rent from the vault. */
export async function placeInner(client: DlmmProClient, grid: GridAuto, input: Readonly<{ side: "ask" | "bid"; ticks: readonly GridTick[]; nftMint: PublicKey }>): Promise<GridPlaceBuild> {
  const { pool } = grid.terms;
  const ticks = [...input.ticks].sort((a, b) => a.id - b.id);
  if (ticks.length === 0 || ticks.length > GRID_ORDER_TICKS) throw new Error(`An order rests on 1 to ${GRID_ORDER_TICKS} prices.`);
  if (ticks.some((tick) => tick.amount <= 0n)) throw new Error("Every price of an order rests something.");
  const isAsk = input.side === "ask";
  const mint = isAsk ? pool.mintX : pool.mintY;
  const program = isAsk ? pool.programX : pool.programY;
  const state = await client.state.fetchPool(pool.address);
  if (!state.isBitmapExtensionInitialized && ticks.some((tick) => !withinBitmap(tick.id, state.tickSpacing))) throw new Error("A level lies beyond the pool's bitmap of tick arrays.");
  const sum = ticks.reduce((total, tick) => total + tick.amount, 0n);
  /* The order is credited the ticks' amounts exactly; a coin with a transfer fee costs the vault its fee on top. */
  let maxAmount = sum;
  if (program.equals(TOKEN_2022_PROGRAM)) {
    const info = await client.connection.getAccountInfo(mint, "confirmed");
    if (!info) throw new Error("The coin's mint could not be read.");
    const epoch = (await client.connection.getEpochInfo("confirmed")).epoch;
    maxAmount = BigInt(calculateTransferFeeIncludedAmount(unpackMint(mint, info, info.owner), BigInt(epoch), new BN(sum.toString())).amount.toString());
  }
  const built = await client.limitOrder.openLimitOrder({
    pool: pool.address,
    nftMint: input.nftMint,
    owner: grid.vault,
    payer: grid.vault,
    tokenMint: mint,
    tokenProgram: program,
    userToken: vaultAccountOf(grid.vault, mint, program),
    parameters: { isAskSide: isAsk, maxAmount: new BN(maxAmount.toString()), relativeTick: null, ticks: ticks.map((tick) => ({ id: tick.id, amount: new BN(tick.amount.toString()) })) },
    referral: grid.terms.referral?.owner ?? null,
  });
  const inner = programOnly(built.tx.instructions);
  if (inner.length !== 1) throw new Error("The SDK built more than one call of the program for one order.");
  return { inner, order: built.limitOrder, nftAccount: built.nftAccount, maxAmount, side: input.side, ticks };
}

/** Collects ticks of the vault's order: proceeds, what rests and the bonus into the vault's two accounts. */
export async function collectInner(client: DlmmProClient, grid: GridAuto, input: Readonly<{ nftMint: PublicKey; tickIds: readonly number[]; referralToken: PublicKey | null }>): Promise<readonly TransactionInstruction[]> {
  const { pool } = grid.terms;
  if (input.tickIds.length === 0) throw new Error("A collect names the prices it takes.");
  const built = await client.limitOrder.cancelLimitOrder({
    pool: pool.address,
    nftMint: input.nftMint,
    owner: grid.vault,
    signer: grid.vault,
    tokenXMint: pool.mintX,
    tokenYMint: pool.mintY,
    tokenXProgram: pool.programX,
    tokenYProgram: pool.programY,
    userTokenX: vaultAccountOf(grid.vault, pool.mintX, pool.programX),
    userTokenY: vaultAccountOf(grid.vault, pool.mintY, pool.programY),
    tickIds: [...new Set(input.tickIds)].sort((a, b) => a - b),
    referralToken: input.referralToken,
  });
  const inner = programOnly(built.tx.instructions);
  if (inner.length !== 1) throw new Error("The SDK built more than one call of the program for one collect.");
  return inner;
}

/** Closes the vault's emptied order: its rent and its ticks' back into the vault. */
export async function closeInner(client: DlmmProClient, grid: GridAuto, input: Readonly<{ nftMint: PublicKey; rentReceiver?: PublicKey }>): Promise<readonly TransactionInstruction[]> {
  const built = await client.limitOrder.closeLimitOrder({ pool: grid.terms.pool.address, nftMint: input.nftMint, owner: grid.vault, rentReceiver: input.rentReceiver ?? grid.vault });
  return programOnly(built.tx.instructions);
}

/** The agent acting on the grid's vault: every inner call under the rule it claims, through the policy that holds it. */
export function gridExecute(grid: GridAuto, inner: readonly TransactionInstruction[], fresh: readonly PublicKey[] = []): TransactionInstruction {
  const rules = inner.map((instruction) => gridRuleOf(instruction.programId, instruction.data));
  if (rules.some((rule) => rule === null)) throw new Error("A call outside the grid's rules.");
  const policies = new Set(rules.map((rule) => rule!.policy));
  if (policies.size !== 1) throw new Error("One execution runs under one policy.");
  const which = rules[0]!.policy;
  return carePolicyExecuteInstruction({
    policy: which === "place" ? grid.placePolicy : grid.tendPolicy,
    signer: grid.terms.agent,
    instructions: inner,
    constraintIndices: rules.map((rule) => rule!.index),
    accountIndex: grid.vaultIndex,
    freshSigners: fresh,
  });
}

export const orderOfNft = (nftMint: PublicKey): PublicKey => deriveLimitOrder(nftMint, DLMM_PRO_PROGRAM_ID);
export const nftAccountOf = (nftMint: PublicKey, owner: PublicKey): PublicKey => findNftAccount(nftMint, owner);
export const GRID_RULE_NAMES = GRID_RULES;
