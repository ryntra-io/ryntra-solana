/**
 * What the agent builds for a ladder in a smart-account vault: the program's own calls — the pool where it is not there
 * yet, the position, its deposit and its lock — each built by the DLMM Pro venue as it would be for a wallet, with the
 * vault in the wallet's place, and the execution through the ladder's policy that wraps them.
 *
 * Whatever the venue adds around the calls — a compute budget, an associated account opened — is dropped: the vault's
 * accounts are opened by the person once, at the approval, and the policy holds no rule for anything but the program's
 * four calls. A build that would need more — a range beyond the pool's bitmap of tick arrays, which wants an extension
 * the pool lacks, or a position wider than one opening — is refused here, before the signer sees it.
 *
 * The bytes are judged again by `./judge.ts` before the agent's key signs them, and by the chain after.
 */

import { WHITELISTED_QUOTE_MINTS } from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";

import { carePolicyExecuteInstruction } from "../care/ssa-care.ts";
import type { DlmmProVenue } from "../core/venues/meteora-dlmm-pro/venue.server.ts";
import type { ConvictionPlan } from "../core/launch/conviction.ts";
import { convictionVestingRequest } from "../core/launch/conviction.ts";
import type { ConvictionAuto } from "./enable.ts";
import { DLMM_PRO_PROGRAM_ID, convictionRuleOf } from "./terms.ts";

/** The program's own calls of a built transaction, nothing around them; a message that reads a lookup table is refused. */
export function programCallsOf(wireBase64: string): TransactionInstruction[] {
  const tx = VersionedTransaction.deserialize(Buffer.from(wireBase64, "base64"));
  if (tx.message.addressTableLookups.length > 0) throw new Error("The venue built a message that reads a lookup table.");
  return TransactionMessage.decompile(tx.message).instructions.filter((instruction) => instruction.programId.equals(DLMM_PRO_PROGRAM_ID));
}

/** The pool the ladder stands in, made by the vault at the main pool's price — its rent the vault's. */
export async function poolInner(venue: DlmmProVenue, ladder: ConvictionAuto, input: Readonly<{ price: string; marketPrice: string; initialTickId: number }>): Promise<readonly TransactionInstruction[]> {
  const { pool } = ladder.terms;
  const built =
    pool.kind === "static"
      ? await venue.pools.buildStaticPool({ wallet: ladder.vault.toBase58(), creator: ladder.terms.human.toBase58(), tokenX: pool.mintX.toBase58(), tokenY: pool.mintY.toBase58(), price: input.price, marketPrice: input.marketPrice, config: pool.config!.toBase58() })
      : await venue.pools.buildLaunchPool({ wallet: ladder.vault.toBase58(), creator: ladder.terms.human.toBase58(), tokenX: pool.mintX.toBase58(), tokenY: pool.mintY.toBase58(), tickSpacing: pool.tickSpacing, initialTickId: input.initialTickId, baseFee: { kind: "fixed", bps: 100 }, dynamicFee: false, collectFee: WHITELISTED_QUOTE_MINTS.some((mint) => mint.equals(pool.mintY)) ? "tokenY" : "output", opening: null });
  if (built.pool !== pool.address.toBase58()) throw new Error("The venue built another pool than the ladder's.");
  const inner = programCallsOf(built.wireBase64);
  if (inner.length !== 1 || convictionRuleOf(inner[0]!.programId, inner[0]!.data)?.rule !== "makePool") throw new Error("The venue built more than the pool's one call.");
  return inner;
}

export type LadderBuild = Readonly<{
  /** The position opened, owned by the vault, its rent from the vault. */
  open: readonly TransactionInstruction[];
  /** The coins in and the lock over them, which land together or not at all. */
  deposit: readonly TransactionInstruction[];
  position: PublicKey;
  nftMint: PublicKey;
}>;

/** The ladder of a plan: the position from the vault's coins, its ranges the plan's, the lock the person's. */
export async function ladderInner(venue: DlmmProVenue, ladder: ConvictionAuto, input: Readonly<{ plan: ConvictionPlan; nftMint: PublicKey; lockAt: number }>): Promise<LadderBuild> {
  const { plan } = input;
  const opened = await venue.positions.open({
    pool: ladder.terms.pool.address.toBase58(),
    wallet: ladder.vault.toBase58(),
    nftMint: input.nftMint.toBase58(),
    shape: { strategy: plan.strategy, minTickId: plan.minTickId, maxTickId: plan.maxTickId },
    amountXRaw: plan.amountRaw,
    amountYRaw: "0",
    slippageBps: 100,
    maxRanges: plan.maxRanges,
    vesting: convictionVestingRequest(plan.schedule, input.lockAt),
  });
  if (opened.steps.some((step) => step.role !== "OPEN" && step.role !== "DEPOSIT" && step.role !== "LOCK_VESTING")) throw new Error("The ladder is wider than one opening; choose fewer ranges.");
  const of = (role: string) => programCallsOf(opened.steps.find((step) => step.role === role)!.wireBase64);
  const open = of("OPEN");
  const deposit = [...of("DEPOSIT"), ...of("LOCK_VESTING")];
  const rules = [...open, ...deposit].map((instruction) => convictionRuleOf(instruction.programId, instruction.data)?.rule ?? null);
  if (rules.join(",") !== "openInVault,addCoinAbove,lockWhole") throw new Error("The ladder needs a call its policy does not hold (a bitmap extension of the pool).");
  return { open, deposit, position: new PublicKey(opened.position), nftMint: input.nftMint };
}

/**
 * The coins into the ladder's position the vault already holds, open and empty — an opening that landed when its deposit
 * did not — and the lock over them: the very calls of the whole build, taken without its opening. The venue builds the
 * deposit and the lock without reading the position (a lock built from the empty position's state would be refused: it
 * holds nothing yet); its slots are the ladder's — the policy pins their count — and take the weights by their index.
 */
export async function depositInner(venue: DlmmProVenue, ladder: ConvictionAuto, input: Readonly<{ nftMint: PublicKey; plan: ConvictionPlan; lockAt: number }>): Promise<readonly TransactionInstruction[]> {
  return (await ladderInner(venue, ladder, input)).deposit;
}

/** The agent acting on the ladder's vault: every inner call under the rule it claims, through the ladder's policy. */
export function ladderExecute(ladder: ConvictionAuto, inner: readonly TransactionInstruction[], fresh: readonly PublicKey[] = []): TransactionInstruction {
  const rules = inner.map((instruction) => convictionRuleOf(instruction.programId, instruction.data));
  if (rules.some((rule) => rule === null)) throw new Error("A call outside the ladder's rules.");
  return carePolicyExecuteInstruction({ policy: ladder.policy, signer: ladder.terms.agent, instructions: inner, constraintIndices: rules.map((rule) => rule!.index), accountIndex: ladder.vaultIndex, freshSigners: fresh });
}
