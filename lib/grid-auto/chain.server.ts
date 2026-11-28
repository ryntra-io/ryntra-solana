/**
 * A grid as the chain holds it, read in a few calls: what the screen's state, the stop and the resume stand
 * on — never the book's memory of it. The book can be behind (an order sent and not yet written, a stop relayed and
 * not yet read back) or lost; the chain is not.
 *
 * - the smart account's settings, and the grid's two policies — each counted only when its bytes carry this grid's own
 *   rules: the vault's index, the agent as its one signer, the grid's constraints and limits. A policy of a care, an
 *   autopay or the budget can sit at the very address a grid once named (the seeds are the smart account's one counter),
 *   and it is never taken for the grid's: not to work it, not to revoke it;
 * - the vault's SOL and its two token accounts — whether each stands, its balance, a transfer fee withheld on it;
 * - the vault's orders: the DLMM Pro order NFTs its Token-2022 accounts hold, each with the order it names still there,
 *   and the prices of each not yet collected;
 * - the person's own two token accounts — whether each stands (a collect of the stop pays into them).
 */

import { decodeLimitOrderDataFromData, deriveLimitOrder } from "@meteora-ag/dlmm-pro-sdk";
import { getTransferFeeAmount, getTransferFeeConfig, unpackAccount, unpackMint } from "@solana/spl-token";
import { PublicKey, type AccountInfo, type Connection } from "@solana/web3.js";

import { SSA_PROGRAM_ID, readPolicyHead, settingsSyncInstruction, type ProgramInteractionPolicy } from "../mandate/ssa.ts";
import type { GridAuto } from "./enable.ts";
import { ownAccount } from "./enable.ts";
import { DLMM_PRO_PROGRAM_ID, TOKEN_2022_PROGRAM, gridPolicies, vaultAccountOf } from "./terms.ts";

export type CoinOnChain = Readonly<{ exists: boolean; amount: bigint; withheld: bigint }>;
export type OrderOnChain = Readonly<{ nftMint: PublicKey; liveTicks: readonly number[] }>;

export type GridOnChain = Readonly<{
  settings: boolean;
  /** The grid's own policies, read from their bytes; an account at the address that is not the grid's is `foreign`. */
  place: boolean;
  tend: boolean;
  foreign: Readonly<{ place: boolean; tend: boolean }>;
  lamports: bigint;
  x: CoinOnChain;
  y: CoinOnChain;
  orders: readonly OrderOnChain[];
  /** The person's own accounts of the two coins. */
  own: Readonly<{ x: boolean; y: boolean }>;
  /** The coins of the pool whose mint takes a transfer fee. */
  feeCoins: Readonly<{ x: boolean; y: boolean }>;
}>;

type Reader = Pick<Connection, "getMultipleAccountsInfo" | "getTokenAccountsByOwner">;

/* The bytes of a `Policy` account before its state: discriminator, settings, seed, bump, two transaction indices. */
const POLICY_HEAD = 8 + 32 + 8 + 1 + 8 + 8;
/* A settings-sync instruction's bytes before a created policy's state (discriminator, signer count, the actions' length,
   the action's tag, the seed) and after it, for a policy with no limits and no signers (limits, signers, threshold,
   time lock, start, expiration, memo). */
const SYNC_BEFORE = 8 + 1 + 4 + 1 + 8;
const SYNC_AFTER = 4 + 4 + 2 + 4 + 1 + 1 + 1;

/**
 * A program-interaction policy's state as the program keeps it, up to its spending limits: the kind, the vault's index,
 * every instruction's constraints, no hooks. The bytes are the ones the person's approval wrote — taken from the very
 * instruction that creates it, so the two never drift apart.
 */
export function policyStateHead(policy: ProgramInteractionPolicy): Buffer {
  const data = settingsSyncInstruction({
    settings: PublicKey.default,
    rentPayer: PublicKey.default,
    signers: [],
    policyAccounts: [],
    actions: [{ kind: "policyCreate", create: { seed: 0n, policy: { ...policy, spendingLimits: [] }, signers: [], threshold: 0, start: null, expiresAt: null } }],
  }).data;
  return Buffer.from(data.subarray(SYNC_BEFORE, data.length - SYNC_AFTER));
}

/**
 * Whether a policy account on the chain is this grid's «place» or «tend»: the smart account's program owns it, it names
 * the grid's settings, its one signer is the grid's agent at threshold 1, and its state is the grid's own — the vault's
 * index, the constraints, as many spending limits as the grid's. Anything else at the address is not the grid's.
 */
export function gridPolicyCarries(info: Pick<AccountInfo<Buffer>, "owner" | "data"> | null, grid: GridAuto, which: "place" | "tend"): boolean {
  if (!info || !info.owner.equals(SSA_PROGRAM_ID)) return false;
  const data = Buffer.from(info.data);
  let head;
  try {
    head = readPolicyHead(data);
  } catch {
    return false;
  }
  if (!head.settings.equals(grid.settings) || head.threshold !== 1 || head.signers.length !== 1 || !head.signers[0]!.key.equals(grid.terms.agent)) return false;
  const policy = gridPolicies(grid.terms, grid.vault, grid.vaultIndex)[which];
  const expected = policyStateHead(policy);
  const at = POLICY_HEAD + 4 + head.signers.length * 33 + 2 + 4;
  if (data.length < at + expected.length + 4 || !data.subarray(at, at + expected.length).equals(expected)) return false;
  return data.readUInt32LE(at + expected.length) === policy.spendingLimits.length;
}

function coinOf(info: AccountInfo<Buffer> | null, address: PublicKey): CoinOnChain {
  if (!info || info.data.length < 72) return { exists: false, amount: 0n, withheld: 0n };
  try {
    const account = unpackAccount(address, info, info.owner);
    return { exists: true, amount: account.amount, withheld: getTransferFeeAmount(account)?.withheldAmount ?? 0n };
  } catch {
    return { exists: true, amount: Buffer.from(info.data).readBigUInt64LE(64), withheld: 0n };
  }
}

const takesFee = (mint: PublicKey, info: AccountInfo<Buffer> | null): boolean => {
  if (!info || !info.owner.equals(TOKEN_2022_PROGRAM)) return false;
  try {
    return getTransferFeeConfig(unpackMint(mint, info, info.owner)) !== null;
  } catch {
    return false;
  }
};

/** The grid as the chain holds it now. Throws where the chain did not answer — never a guess. */
export async function readGridOnChain(connection: Reader, grid: GridAuto): Promise<GridOnChain> {
  const p = grid.terms.pool;
  const human = grid.terms.human;
  const vaultX = vaultAccountOf(grid.vault, p.mintX, p.programX);
  const vaultY = vaultAccountOf(grid.vault, p.mintY, p.programY);
  const keys = [grid.settings, grid.placePolicy, grid.tendPolicy, grid.vault, vaultX, vaultY, ownAccount(human, p.mintX, p.programX), ownAccount(human, p.mintY, p.programY), p.mintX, p.mintY];
  const infos = await connection.getMultipleAccountsInfo(keys, "confirmed");
  if (!Array.isArray(infos) || infos.length !== keys.length) throw new Error("The chain did not answer.");
  const [settings, place, tend, vault, x, y, ownX, ownY, mintX, mintY] = infos;
  const held = await connection.getTokenAccountsByOwner(grid.vault, { programId: TOKEN_2022_PROGRAM }, "confirmed");
  const nfts: PublicKey[] = [];
  for (const { account } of held.value) {
    const data = Buffer.from(account.data);
    if (data.length < 72 || data.readBigUInt64LE(64) !== 1n) continue;
    nfts.push(new PublicKey(data.subarray(0, 32)));
  }
  const orderKeys = nfts.map((nft) => deriveLimitOrder(nft, DLMM_PRO_PROGRAM_ID));
  const orderInfos = orderKeys.length ? await connection.getMultipleAccountsInfo(orderKeys, "confirmed") : [];
  const orders: OrderOnChain[] = [];
  nfts.forEach((nftMint, index) => {
    const info = orderInfos[index];
    if (!info || !info.owner.equals(DLMM_PRO_PROGRAM_ID)) return;
    const liveTicks = decodeLimitOrderDataFromData(Buffer.from(info.data))
      .filter((entry) => !entry.amount.isZero())
      .map((entry) => entry.tickId)
      .sort((a, b) => a - b);
    orders.push({ nftMint, liveTicks });
  });
  return {
    settings: Boolean(settings),
    place: gridPolicyCarries(place ?? null, grid, "place"),
    tend: gridPolicyCarries(tend ?? null, grid, "tend"),
    foreign: { place: Boolean(place) && !gridPolicyCarries(place ?? null, grid, "place"), tend: Boolean(tend) && !gridPolicyCarries(tend ?? null, grid, "tend") },
    lamports: BigInt(vault?.lamports ?? 0),
    x: coinOf(x ?? null, vaultX),
    y: coinOf(y ?? null, vaultY),
    orders,
    own: { x: Boolean(ownX), y: Boolean(ownY) },
    feeCoins: { x: takesFee(p.mintX, mintX ?? null), y: takesFee(p.mintY, mintY ?? null) },
  };
}

/** Whether anything of the grid is still on the chain: a policy, the vault's SOL, a vault account, an order. */
export const gridLeft = (chain: GridOnChain): boolean => chain.place || chain.tend || chain.lamports > 0n || chain.x.exists || chain.y.exists || chain.orders.length > 0;

/**
 * Whether an approval landed at least in part: something of this grid's own stands — the vault's SOL or accounts, a
 * policy. A smart account alone is no sign: another grid of the person's may have made it.
 */
export const gridLanded = (chain: GridOnChain): boolean => chain.place || chain.tend || chain.lamports > 0n || chain.x.exists || chain.y.exists;

/** The book's state an approval's landing leaves: both policies — working; part of it — partial; nothing — still signing. */
export function entryStateOf(chain: GridOnChain): "working" | "partial" | "signing" {
  if (chain.place && chain.tend) return "working";
  return gridLanded(chain) ? "partial" : "signing";
}
