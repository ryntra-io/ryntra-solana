/**
 * What the person's own wallet holds of a pool's coins, and whether the private balance takes a coin, read
 * from the chain through the private balance's own relay. Only the calls the relay lets through (`../relay.ts`,
 * `RPC_METHODS`): a wallet's SOL by `getBalance`, a coin's token program and the wallet's own associated account by
 * `getAccountInfo`. Nothing is asked of any other route, nothing is kept.
 */

import type { Ctx } from '../flows.ts';
import { associatedAccount, mintFactsOf } from '../stocks/run.ts';
import { TOKEN_PROGRAM } from '../swap/run.ts';
import type { Snapshot } from './plan.ts';

type Parsed = Readonly<{ parsed?: Readonly<{ info?: Readonly<{ tokenAmount?: Readonly<{ amount?: string }>; decimals?: number }> }> }>;

/** Each coin's places as its mint said them, for the screen's lines; this page's memory only. */
const PLACES = new Map<string, number>();

/** A coin's places, once a snapshot read its mint; null before. */
export function placesOf(mint: string): number | null {
  return PLACES.get(mint) ?? null;
}

/** The wallet's own associated account in a coin, in its smallest units; 0 when it has none. */
export async function walletToken(ctx: Ctx, owner: string, mint: string): Promise<bigint> {
  const rpc = ctx.client.solanaRpc;
  const { value: mintAccount } = await rpc.getAccountInfo(mint, { encoding: 'jsonParsed', commitment: 'confirmed' }).send();
  const program = mintAccount ? String(mintAccount.owner) : TOKEN_PROGRAM;
  const places = (mintAccount?.data as Parsed | null | undefined)?.parsed?.info?.decimals;
  if (typeof places === 'number') PLACES.set(mint, places);
  const account = await associatedAccount(owner, mint, program);
  const { value } = await rpc.getAccountInfo(account, { encoding: 'jsonParsed', commitment: 'confirmed' }).send();
  const amount = (value?.data as Parsed | null | undefined)?.parsed?.info?.tokenAmount?.amount;
  return amount ? BigInt(amount) : 0n;
}

/** The wallet's SOL and its holdings of the given coins, now. */
export async function snapshotOf(ctx: Ctx, owner: string, mints: readonly string[]): Promise<Snapshot> {
  // The same commitment as the token reads: one snapshot, one moment of the chain.
  const balance = (async () => BigInt((await ctx.client.solanaRpc.getBalance(owner, { commitment: 'confirmed' }).send()).value))();
  const [sol, ...amounts] = await Promise.all([balance, ...mints.map((mint) => walletToken(ctx, owner, mint))]);
  const tokens: Record<string, bigint> = {};
  mints.forEach((mint, i) => {
    tokens[mint] = amounts[i];
  });
  return { sol, tokens };
}

/** Whether the private balance takes this coin: its token program and extensions, read from the chain. */
export async function ringTakes(ctx: Ctx, mint: string): Promise<boolean> {
  try {
    return (await mintFactsOf(ctx, mint)).ring.admitted;
  } catch {
    return false;
  }
}
