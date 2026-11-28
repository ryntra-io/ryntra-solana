/**
 * One tap «Hide» of income: what the step needs for one coin of income (`model.ts` `PendingIncome`).
 *
 * SOL income from a sale lands as wrapped SOL in her own token account, and the ring keeps SOL natively: the same
 * transaction first closes that account into her wallet — its wrapped SOL and its rent come back as SOL — opens it again
 * at once, paid by her from that same rent, and then puts the income in. The account never goes missing, so the agent's
 * next sale finds it and its key pays no rent for her (`lib/mandate/jupiter.server.ts` opens it only when it is not
 * there). A coin a regular buy brought goes in as itself.
 *
 * The wallet's read for the test network: the portfolio reads the main network, so there the screen reads the wallet
 * through the private balance's own relay (`walletNowOf`).
 */

import { PublicKey } from '@solana/web3.js';

import type { Ctx } from '../flows.ts';
import { CLASSIC_TOKEN, WRAPPED_SOL, type PendingIncome, type WalletNow } from './model.ts';

/** The associated token account program. */
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

/** Kit's account roles, as the SDK's setup instructions take them. */
const READONLY = 0;
const WRITABLE = 1;
const WRITABLE_SIGNER = 3;
/** The token program's `CloseAccount`. */
const CLOSE_ACCOUNT = 9;
/** The associated token account program's `CreateIdempotent`. */
const CREATE_IDEMPOTENT = 1;
const SYSTEM_PROGRAM = '11111111111111111111111111111111';

/** Her associated account of a coin of the classic token program. */
export function associatedAccount(owner: string, mint: string): string {
  const [address] = PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), new PublicKey(CLASSIC_TOKEN).toBuffer(), new PublicKey(mint).toBuffer()], new PublicKey(ATA_PROGRAM));
  return address.toBase58();
}

/** Her wrapped SOL account closed into her own wallet, she the only signer: everything in it comes back as SOL. */
export function unwrapInstruction(owner: string): Readonly<{ programAddress: string; accounts: readonly Readonly<{ address: string; role: number }>[]; data: Uint8Array }> {
  return {
    programAddress: CLASSIC_TOKEN,
    accounts: [
      { address: associatedAccount(owner, WRAPPED_SOL), role: WRITABLE },
      { address: owner, role: WRITABLE },
      { address: owner, role: WRITABLE_SIGNER },
    ],
    data: new Uint8Array([CLOSE_ACCOUNT]),
  };
}

/** Her wrapped SOL account opened again, she paying its rent: empty, where the agent's sales land. */
export function reopenInstruction(owner: string): Readonly<{ programAddress: string; accounts: readonly Readonly<{ address: string; role: number }>[]; data: Uint8Array }> {
  return {
    programAddress: ATA_PROGRAM,
    accounts: [
      { address: owner, role: WRITABLE_SIGNER },
      { address: associatedAccount(owner, WRAPPED_SOL), role: WRITABLE },
      { address: owner, role: READONLY },
      { address: WRAPPED_SOL, role: READONLY },
      { address: SYSTEM_PROGRAM, role: READONLY },
      { address: CLASSIC_TOKEN, role: READONLY },
    ],
    data: new Uint8Array([CREATE_IDEMPOTENT]),
  };
}

/** The «Hide» one coin of income asks for: the amount, the coin (none — SOL) and what runs first in the same signature. */
export function incomeStep(pending: PendingIncome, owner: string): Readonly<{ amount: bigint; mint: string | undefined; setup: readonly unknown[] }> {
  if (pending.kind === 'sol') return { amount: pending.raw, mint: undefined, setup: pending.unwrap > 0n ? [unwrapInstruction(owner), reopenInstruction(owner)] : [] };
  return { amount: pending.raw, mint: pending.mint, setup: [] };
}

/** A token account's amount (bytes 64..72) and a mint's decimals (byte 44), little-endian — the token program's layout. */
function amountOf(data: Uint8Array): bigint {
  let out = 0n;
  for (let i = 71; i >= 64; i -= 1) out = (out << 8n) | BigInt(data[i] ?? 0);
  return out;
}

function bytesOf(value: unknown): Uint8Array | null {
  const data = (value as { data?: unknown } | null)?.data;
  if (!Array.isArray(data) || typeof data[0] !== 'string') return null;
  const binary = atob(data[0]);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * Her wallet now, read through the private balance's relay — the test network's way: SOL, her own wrapped SOL account
 * and her own account of each coin in `mints` (classic token program), with the coin's decimals. Only the calls the
 * relay passes (`getBalance`, `getMultipleAccounts`). Null when the relay did not answer.
 */
export async function walletNowOf(ctx: Ctx, owner: string, mints: readonly string[] = []): Promise<WalletNow | null> {
  try {
    const coinsAsked = [...new Set(mints.filter((m) => m !== WRAPPED_SOL))].slice(0, 3);
    const sol = BigInt(await ctx.client.getBalance(owner));
    const addresses = [associatedAccount(owner, WRAPPED_SOL), ...coinsAsked.map((m) => associatedAccount(owner, m)), ...coinsAsked];
    const { value } = (await ctx.client.solanaRpc.getMultipleAccounts(addresses, { encoding: 'base64', commitment: 'confirmed' }).send()) as { value: readonly unknown[] };
    const wrappedData = bytesOf(value[0]);
    const coins = new Map<string, { raw: bigint; program: string; decimals: number | null }>();
    coinsAsked.forEach((mint, k) => {
      const account = value[1 + k] as { owner?: unknown } | null;
      const data = bytesOf(account);
      if (!data || String(account?.owner) !== CLASSIC_TOKEN || data.length < 72) return;
      const mintData = bytesOf(value[1 + coinsAsked.length + k]);
      coins.set(mint, { raw: amountOf(data), program: CLASSIC_TOKEN, decimals: mintData && mintData.length > 44 ? mintData[44]! : null });
    });
    return { sol, wrapped: wrappedData && wrappedData.length >= 72 ? amountOf(wrappedData) : 0n, coins };
  } catch {
    return null;
  }
}
