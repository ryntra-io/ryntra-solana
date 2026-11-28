import { WSOL } from '@/lib/privacy/earn/plan';
import { presignedPocket } from '@/lib/privacy/earn/presigned';
import { ringTakes } from '@/lib/privacy/earn/read';
import type { PoolEnd } from '@/lib/privacy/earn/flow';
import type { Book, Ctx } from '@/lib/privacy/flows';
import { ALONG_DEADLINE_MS, alongsideMany, buildAlong, sendAlong, within, type AlongWire, type Presigned, type SignMany } from '@/lib/privacy/income/along';
import { incomePrivate } from '@/lib/privacy/income/model';
import { defaultGate } from '@/lib/privacy/gate/client';
import { privateNetwork } from '@/lib/privacy/network';
import { openPrivateBook } from '@/lib/privacy/usePrivate';
import { walletSignsV1 } from '@/lib/solana/wallet.client';
import { readSettings } from '@/terminal/agents/drive/read';
import { usePrivateEarn } from './usePrivateEarn';

/**
 * A step of hers that brings money back to her wallet (a grid's «Stop», a creator's «Take»), with what it
 * brings put into her private balance in the same wallet approval, the way her budget's «Stop» does it.
 * Only where all of it holds: income goes private — her word in her bots' settings, read for this very wallet, else
 * the terminal's switch; the private balance runs on the step's network and is open in this browser for this wallet;
 * her wallet signs the ring's transactions. Otherwise — and whenever any of it is not ready — the step is the one it
 * always was: `plain` tells the caller to run it so.
 *
 * The deposits are built the moment she signs and signed with the step (`lib/privacy/income/along.ts`
 * `alongsideMany`); once the step lands her wallet is read, a deposit goes out only when that much arrived, and the
 * rest goes in with the private balance's own «Hide» (`lib/privacy/earn/presigned.ts`, `lib/privacy/earn/flow.ts`) —
 * never more than arrived. The screen shows the end under the step's own row (`PrivateBackPart`, keyed by `key`).
 */

export type Opened = Readonly<{ ctx: Ctx; book: Book }>;

export type BesideAsk = Readonly<{
  connection: Readonly<{ wallet: string; address: string }>;
  /** The step's network, as the private balance names its own: devnet or the main one. */
  network: string | null;
  privateMode: boolean;
  /** What the screen keys the flow by. */
  key: string;
  /** The coins to read on her wallet besides SOL — or a read of them, run beside her word's (one deadline for both). */
  mints: readonly string[] | (() => Promise<readonly string[]>);
  deadlineMs?: number;
  /** The wallet's own «sign these together», as the step signs. */
  sign: SignMany;
  /** What to deposit beside the step, read the moment she signs: SOL as `SOL`. */
  parts: (open: Opened) => Promise<readonly Readonly<{ mint: string; amount: bigint }>[]>;
  /** The step itself, signed with the signer handed in. */
  step: (sign: SignMany) => Promise<PoolEnd>;
}>;

/** Whether her income goes private, by her word read for this very wallet; null — not known, nothing rides along. */
async function wantsPrivate(owner: string, privateMode: boolean): Promise<boolean | null> {
  const kept = await within(readSettings(false), ALONG_DEADLINE_MS);
  if (!kept?.ok || kept.value.owner !== owner) return null;
  return incomePrivate(kept.value.incomePrivate, privateMode);
}

/** The deposits for `parts`: each coin the private balance takes and SOL, built; a part that cannot be built is left out. */
export async function besideWires(open: Opened, parts: readonly Readonly<{ mint: string; amount: bigint }>[]): Promise<readonly AlongWire[]> {
  const built = await Promise.all(
    parts.map(async (part): Promise<AlongWire | null> => {
      if (part.amount <= 0n) return null;
      if (part.mint !== 'SOL' && !(await ringTakes(open.ctx, part.mint))) return null;
      const wire = await buildAlong(open.ctx, { book: open.book, amount: part.amount, ...(part.mint === 'SOL' ? {} : { mint: part.mint }) }).catch(() => null);
      return wire ? { ...part, wire } : null;
    }),
  );
  return built.filter((wire): wire is AlongWire => wire !== null);
}

/** Runs the step with its deposits beside it, or says `plain` — the private part could not start, the step is the caller's. */
export async function runBeside(ask: BesideAsk): Promise<'ran' | 'plain'> {
  const ring = privateNetwork();
  if (!ring || !ask.network || ring !== ask.network || !walletSignsV1(ask.connection.wallet)) return 'plain';
  const open = openPrivateBook(ask.connection.address);
  if (!open) return 'plain';
  const [wants, coins] = await Promise.all([wantsPrivate(ask.connection.address, ask.privateMode), typeof ask.mints === 'function' ? within(ask.mints(), ALONG_DEADLINE_MS) : Promise.resolve(ask.mints)]);
  if (wants !== true || !coins) return 'plain';
  // Wrapped SOL is always read: a step that unwraps what she held before must not count it as arrived (`plan.ts` `arrivedOf`).
  const mints = [...new Set([...coins, WSOL])];
  const many = alongsideMany(ask.sign, async () => besideWires(open, await ask.parts(open)), ask.deadlineMs ?? ALONG_DEADLINE_MS);
  const send = async (deposit: Presigned) => {
    const landed = await sendAlong(open.ctx, deposit.signed, deposit.unsigned);
    if (deposit.mint === 'SOL') (open.ctx.gate ?? defaultGate()).landed('in', deposit.amount);
    return landed.signature;
  };
  const ran = await usePrivateEarn.getState().backVia(ask.connection, ask.key, mints, `solana:${ask.network}`, () => ask.step(many.sign), (pocket) => presignedPocket(pocket, many.signed, send), ALONG_DEADLINE_MS);
  return ran ? 'ran' : 'plain';
}
