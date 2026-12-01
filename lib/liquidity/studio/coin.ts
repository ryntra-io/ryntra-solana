/**
 * What a pool coin's own mint says to a build: the token program that keeps it, the fee it takes from every
 * transfer of it, and the size of a wallet's account of it.
 *
 * A coin of the classic Token program says nothing here: no fee, an account of 165 bytes. A coin of Token-2022 may take a
 * fee on every transfer (`TransferFeeConfig`): a rate in basis points of what is moved, never above its own ceiling, in
 * force for the epoch the chain is in. Token-2022 itself withholds it on the receiving account, so what arrives is what
 * was sent less the fee — on the way out of a pool to the wallet, and again on the way from the wallet into a pool. The
 * engine counts it exactly, by the mint's own figures, and says it before the signature; it never rounds it away.
 *
 * The wallet's account of a Token-2022 coin is larger than a classic one: the associated-token program opens it with
 * the owner fixed (`ImmutableOwner`) and with whatever the mint's own extensions ask of an account, and its deposit is
 * counted from that size, not from 165 bytes. Which extensions ask for one is the token program's own rule
 * (`get_required_init_account_extensions`): a fee on transfer, a program on transfer, a pause, a coin that does not
 * move — and no other; a mint's confidential-transfer setup, for one, asks nothing of a new account. The rule is held
 * to mainnet's own answer: the rehearsal reads the account a node opens for PUMP (175 bytes), ZCAT (182), NVDAx (179).
 *
 * Pure: the mint comes in as the SDK already unpacked it; no network, no clock.
 */

import { ACCOUNT_SIZE, ExtensionType, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAccountLen, getEpochFee, getExtensionTypes, getTransferFeeConfig, type Mint } from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";

export const TOKEN_PROGRAM = TOKEN_PROGRAM_ID.toBase58();
export const TOKEN_2022_PROGRAM = TOKEN_2022_PROGRAM_ID.toBase58();

/** Whether a program is one of the two that keep coins: the classic Token program or Token-2022. */
export const isTokenProgram = (program: string): boolean => program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM;

/**
 * A coin's own fee on a transfer: the rate in force now, basis points of what is moved, and the most one transfer pays,
 * base units; `next` — a rate its issuer has set to begin with the very next epoch, where it differs (bytes reviewed
 * now may land after the epoch turns), else null.
 */
export type CoinFee = Readonly<{ mint: string; bps: number; maximum: string; next: Readonly<{ bps: number; maximum: string }> | null }>;

const BPS = 10_000n;

/**
 * The fee a Token-2022 coin takes from a transfer in this epoch, with the one its issuer has set to begin with the very
 * next; null — the coin takes none in either (a classic coin, no fee set, rates of zero).
 */
export function coinFeeOf(mint: Mint, program: PublicKey | string, epoch: number | bigint): CoinFee | null {
  if ((typeof program === "string" ? program : program.toBase58()) !== TOKEN_2022_PROGRAM) return null;
  const config = getTransferFeeConfig(mint);
  if (!config) return null;
  const now = getEpochFee(config, BigInt(epoch));
  const coming = config.newerTransferFee.epoch === BigInt(epoch) + 1n ? config.newerTransferFee : null;
  const differs = coming !== null && (coming.transferFeeBasisPoints !== now.transferFeeBasisPoints || coming.maximumFee !== now.maximumFee);
  const next = differs ? { bps: coming.transferFeeBasisPoints, maximum: coming.maximumFee.toString() } : null;
  if (now.transferFeeBasisPoints <= 0 && !(next && next.bps > 0)) return null;
  return { mint: mint.address.toBase58(), bps: now.transferFeeBasisPoints, maximum: now.maximumFee.toString(), next };
}

/** The token program's own count of a fee: the rate rounded up, never above the ceiling. */
function counted(units: bigint, bps: number, maximum: string): bigint {
  if (bps <= 0 || units <= 0n) return 0n;
  const raw = (units * BigInt(bps) + BPS - 1n) / BPS;
  const ceiling = BigInt(maximum);
  return raw > ceiling ? ceiling : raw;
}

/** What the coin withholds from a transfer of `units` in the epoch the chain is in — Token-2022's own count, exactly. */
export function feeOn(units: bigint, fee: Pick<CoinFee, "bps" | "maximum"> | null): bigint {
  return fee ? counted(units, fee.bps, fee.maximum) : 0n;
}

/**
 * The most the coin withholds from a transfer of `units` whichever side of the epoch's turn it lands on: the fee in
 * force, or the one that begins with the next epoch — whichever takes more of this very amount (a rate and its ceiling
 * are compared by what they take, not by the rate alone).
 */
export function feeAtMost(units: bigint, fee: CoinFee | null): bigint {
  if (!fee) return 0n;
  const now = counted(units, fee.bps, fee.maximum);
  const next = fee.next ? counted(units, fee.next.bps, fee.next.maximum) : 0n;
  return next > now ? next : now;
}

/** What arrives of `units` sent, at least: the amount less the most the coin's own fee takes of it. */
export function afterFee(units: bigint, fee: CoinFee | null): bigint {
  const left = units - feeAtMost(units, fee);
  return left > 0n ? left : 0n;
}

/** What a mint's extension asks of every new account of its coin — Token-2022's own rule; an extension not named asks nothing. */
const ASKED_OF_AN_ACCOUNT: ReadonlyMap<number, ExtensionType> = new Map([
  [ExtensionType.TransferFeeConfig, ExtensionType.TransferFeeAmount],
  [ExtensionType.NonTransferable, ExtensionType.NonTransferableAccount],
  [ExtensionType.TransferHook, ExtensionType.TransferHookAccount],
  [ExtensionType.PausableConfig, ExtensionType.PausableAccount],
]);

/**
 * The size of a wallet's own (associated) account of the coin, bytes: 165 for a classic coin; for a Token-2022 coin the
 * account the associated-token program opens — the owner fixed, and each extension the mint's own asks of an account.
 */
export function ownAccountSpace(mint: Mint, program: PublicKey | string): number {
  if ((typeof program === "string" ? program : program.toBase58()) !== TOKEN_2022_PROGRAM) return ACCOUNT_SIZE;
  const asked = getExtensionTypes(mint.tlvData).flatMap((type) => {
    const of = ASKED_OF_AN_ACCOUNT.get(type);
    return of === undefined ? [] : [of];
  });
  return getAccountLen([...new Set([ExtensionType.ImmutableOwner, ...asked])]);
}
