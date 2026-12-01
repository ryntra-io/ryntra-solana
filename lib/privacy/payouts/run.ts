/**
 * The payout's steps on the ring, one at a time — each built with the Privacy Rings SDK, signed by the person's wallet
 * and sent through `flows.ts`'s `submit` (the wallet's answer must carry the same bytes; Ryntra's relay; the chain and
 * the ring's indexer waited for). Nothing here keeps a key or decides what to pay: the plan is `plan.ts`'s, the keys are
 * handed in.
 *
 * What the SDK bundle in this build can do decides two things, read once (`abilities`): a transfer to up to 15 people
 * needs `buildMultiTransferTransaction`, a merge needs `buildMergeTransaction` (and, the first time, turning merging on
 * with `buildSetMergeEncryptionTransaction`). The bundle exports all three; a build without
 * them pays each person in a transfer of their own, charges no fee and cannot merge — the plan says so before anything
 * is signed.
 */

import { PrivateError, TOKEN_2022_PROGRAM_ID, passGate, readMintInfo, sdkCodes, submit, sync, type Book, type Ctx, type Landed, type PrivateSigner } from '../flows.ts';
import { takeRelayRefusal } from '../relay-refusal.ts';
import { MAX_PACK_BATCHES, type Batch, type Payment } from './plan.ts';
import { MAX_PAYMENTS } from './shapes.ts';

/** The ring's code for «merges are sealed this way» (`MergeEncryptionScheme.PoseidonCtrV1`). */
const MERGE_SCHEME = 1;

/** Recipients asked about at once when reading who has a private balance. */
const READ_AT_ONCE = 20;

export type Abilities = Readonly<{ perTransfer: number; canMerge: boolean; canTurnMergeOn: boolean }>;

export function abilities(ctx: Ctx): Abilities {
  const { sdk } = ctx;
  return {
    perTransfer: typeof sdk.buildMultiTransferTransaction === 'function' ? 15 : 1,
    canMerge: typeof sdk.buildMergeTransaction === 'function',
    canTurnMergeOn: typeof sdk.buildSetMergeEncryptionTransaction === 'function',
  };
}

/** Which of these addresses have a private balance. */
export async function readRegistered(ctx: Ctx, addresses: readonly string[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  for (let i = 0; i < addresses.length; i += READ_AT_ONCE) {
    const chunk = addresses.slice(i, i + READ_AT_ONCE);
    const { records } = (await ctx.client.getUserRecords(chunk)) as { records: readonly unknown[] };
    chunk.forEach((address, j) => out.set(address, Boolean(records[j])));
  }
  return out;
}

/** Whether the ring's record lets this wallet merge (a merge is refused while it is off). */
export async function mergeIsOn(ctx: Ctx, owner: string): Promise<boolean> {
  const { records } = (await ctx.client.getUserRecords([owner])) as { records: readonly ({ mergeEncryption?: number } | null | undefined)[] };
  return records[0]?.mergeEncryption === MERGE_SCHEME;
}

type Entry = Readonly<{ spent: boolean; utxo: { asset: unknown; amount: bigint; ringProgramId?: unknown; data?: { isEmpty?: () => boolean } }; dataHash?: unknown; ringDataHash?: unknown }>;

/** The parts of the private balance a spend may take: unspent, in this coin, plain (a part with a memo is never taken). */
export function partsOf(book: Book, mint: string): bigint[] {
  const wallet = book.wallet as { utxos(): readonly Entry[] };
  return wallet
    .utxos()
    .filter((e) => !e.spent && String(e.utxo.asset) === mint && BigInt(e.utxo.amount) > 0n && e.utxo.ringProgramId === undefined && e.dataHash === undefined && e.ringDataHash === undefined && (e.utxo.data?.isEmpty?.() ?? true))
    .map((e) => BigInt(e.utxo.amount));
}

/** Where a step stands, for the screen: the proof is being made, the wallet is open, the chain is being waited for. */
export type Stage = 'proving' | 'signing' | 'landing';

/** The person's wallet, telling the screen when it opens and when it has signed. */
export function watched(wallet: PrivateSigner, on: (stage: Stage) => void): PrivateSigner {
  return {
    address: wallet.address,
    async signWire(wire) {
      on('signing');
      const signed = await wallet.signWire(wire);
      on('landing');
      return signed;
    },
    ...(wallet.signWires
      ? {
          async signWires(wires) {
            on('signing');
            const signed = await wallet.signWires!(wires);
            on('landing');
            return signed;
          },
        }
      : {}),
  };
}

export type StepCtx = Readonly<{ ctx: Ctx; book: Book; wallet: PrivateSigner; mint: string; on: (stage: Stage) => void }>;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i < to; i += 1) out.push(i);
  return out;
}

/** SDK codes signaling that earlier transfers in the current wave reserved the available parts until change lands. */
const NEEDS_CHANGE_CODES: ReadonlySet<string> = new Set([
  'WALLET_INSUFFICIENT_BALANCE',
  'WALLET_NOTE_RESERVED',
  'WALLET_TOO_MANY_INPUTS',
  'WALLET_INPUT_UTXO_UNAVAILABLE',
  'WALLET_NO_INPUTS',
]);

/**
 * Splits any batch carrying more than `maxOutputs` (15 by default; 14 recipients when a fee output is present) into
 * ordered batches of at most `maxOutputs` outputs each, so `buildMultiTransferTransaction` is never given > 15 outputs.
 */
export function splitBatch(batch: Batch, maxOutputs: number = MAX_PAYMENTS): Batch[] {
  const limit = Math.max(1, Math.min(maxOutputs, MAX_PAYMENTS));
  const extra = batch.fee > 0n ? 1 : 0;
  if (batch.payments.length + extra <= limit) return [batch];
  const size = Math.max(1, limit - extra);
  const chunks: Payment[][] = [];
  for (let i = 0; i < batch.payments.length; i += size) chunks.push(batch.payments.slice(i, i + size));
  if (batch.fee === 0n) return chunks.map((payments) => ({ coin: batch.coin, payments, fee: 0n }));
  const total = batch.payments.reduce((a, p) => a + p.units, 0n);
  let left = batch.fee;
  return chunks.map((payments, idx) => {
    const isLast = idx === chunks.length - 1;
    const sum = payments.reduce((a, p) => a + p.units, 0n);
    const fee = isLast || total === 0n ? left : (batch.fee * sum) / total;
    left -= fee;
    return { coin: batch.coin, payments, fee };
  });
}

function buildTransferTx(step: StepCtx, batch: Batch, feeTo: string | null): Promise<unknown> {
  const { sdk, client } = step.ctx;
  const base = { client, wallet: step.book.wallet, keys: step.book.keys, feePayer: step.wallet.address, asset: step.mint };
  const payments = batch.payments.map((p) => ({ recipient: p.to, amount: p.units }));
  if (batch.fee > 0n && feeTo) payments.push({ recipient: feeTo, amount: batch.fee });
  if (payments.length === 1) return sdk.buildTransferTransaction({ ...base, recipient: payments[0].recipient, amount: payments[0].amount });
  return sdk.buildMultiTransferTransaction({ ...base, payments });
}

export type PackLanded = Readonly<{ index: number; batch: Batch; done: Landed }>;

export type PackOptions = Readonly<{
  /** Max batches packed into a single Wallet Standard multi-tx prompt (clamped to `MAX_PACK_BATCHES`). */
  maxWave?: number;
  /** Called immediately after each transaction confirms on chain, so the ledger persists incrementally. */
  onBatchLanded?: (index: number, done: Landed, batch: Batch) => void | Promise<void>;
}>;

export type PackOutcome = Readonly<{
  /** Normalized batches (each <= 15 outputs) in list order. */
  batches: readonly Batch[];
  /** Batches confirmed on chain. */
  landed: readonly PackLanded[];
  /** Batch index broadcast to the network whose confirmation was lost — never auto-retried. */
  unknown: number | null;
  /** Batch indices that surely did not land (unsent, refused, byte-changed, or preflight-rejected). */
  failed: readonly number[];
  /** Stopping error, or null when every batch landed. */
  error: unknown;
  /** True when the stopping error occurred strictly before the failed batch was broadcast. */
  sure: boolean;
}>;

/**
 * Runs one or more private-transfer batches (automatically splitting any batch > 15 outputs into <= 15 outputs).
 * Disjoint-part batches are built together and signed under ONE Wallet Standard `solana:signTransaction` approval
 * (`wallet.signWires`), verified byte-for-byte before anything is sent, then submitted one-by-one in order with honest
 * partial-landing handling. If a later batch needs change from an earlier batch in the wave, the current wave lands
 * and syncs first, then the next wave continues seamlessly.
 */
export async function transferPack(step: StepCtx, batches: readonly Batch[], feeTo: string | null, opts?: PackOptions): Promise<PackOutcome> {
  const list = batches.flatMap((b) => splitBatch(b, MAX_PAYMENTS));
  if (list.length === 0) return { batches: [], landed: [], unknown: null, failed: [], error: null, sure: true };

  // Rules before money: check EVERY recipient across ALL batches before building any proof or opening the wallet.
  try {
    for (const batch of list) {
      for (const p of batch.payments) await passGate(step.ctx, { kind: 'send', owner: step.wallet.address, to: p.to });
    }
  } catch (error) {
    return { batches: list, landed: [], unknown: null, failed: range(0, list.length), error, sure: true };
  }

  const { sdk, client } = step.ctx;
  const signer = watched(step.wallet, step.on);
  const waveCap = signer.signWires ? Math.max(1, Math.min(opts?.maxWave ?? MAX_PACK_BATCHES, MAX_PACK_BATCHES)) : 1;
  const landedAll: PackLanded[] = [];
  let cursor = 0;

  while (cursor < list.length) {
    step.on('proving');
    const wave: { index: number; batch: Batch; message: Uint8Array; wire: Uint8Array }[] = [];
    for (let k = 0; k < waveCap && cursor + k < list.length; k += 1) {
      const idx = cursor + k;
      try {
        const tx = (await buildTransferTx(step, list[idx], feeTo)) as { messageBytes: Uint8Array };
        const message = new Uint8Array(tx.messageBytes);
        const wire = new Uint8Array(sdk.getTransactionEncoder().encode(tx));
        wave.push({ index: idx, batch: list[idx], message, wire });
      } catch (error) {
        // Earlier batches in this wave reserved the available parts; send & sync this wave first, then continue with `idx`.
        if (wave.length > 0 && sdkCodes(error).some((c) => NEEDS_CHANGE_CODES.has(c))) break;
        return { batches: list, landed: landedAll, unknown: null, failed: range(cursor, list.length), error, sure: true };
      }
    }

    // One wallet approval for the entire wave.
    let signedWires: readonly Uint8Array[];
    try {
      if (wave.length === 1) {
        signedWires = [await signer.signWire(wave[0].wire)];
      } else {
        const out = await signer.signWires!(wave.map((w) => w.wire));
        if (out.length !== wave.length) throw new Error('wallet returned fewer signed transactions than given');
        signedWires = out;
      }
    } catch (error) {
      const refused = new PrivateError('WALLET_REFUSED', error instanceof Error ? error.message : String(error));
      return { batches: list, landed: landedAll, unknown: null, failed: range(cursor, list.length), error: refused, sure: true };
    }

    // Byte-for-byte check over EVERY transaction in the wave before ANY transaction is broadcast.
    const decoded: unknown[] = [];
    for (let k = 0; k < wave.length; k += 1) {
      const tx = sdk.getTransactionDecoder().decode(signedWires[k]) as { messageBytes: Uint8Array };
      if (!sameBytes(new Uint8Array(tx.messageBytes), wave[k].message)) {
        return { batches: list, landed: landedAll, unknown: null, failed: range(cursor, list.length), error: new PrivateError('WALLET_CHANGED_MESSAGE'), sure: true };
      }
      decoded.push(tx);
    }

    // Send one-by-one in order, each at most once; stop on the first refusal or lost confirmation.
    let lastSlot: bigint | undefined;
    for (let k = 0; k < wave.length; k += 1) {
      const item = wave[k];
      const signature = sdk.getSignatureFromTransaction(decoded[k]) as string;
      try {
        await client.solanaRpc.sendTransaction(toBase64(signedWires[k]), { encoding: 'base64', preflightCommitment: 'confirmed' }).send();
      } catch (error) {
        const held = takeRelayRefusal();
        const sendError = held && held !== 'LINK_READ_ONLY' ? new PrivateError(held) : new PrivateError('SEND_FAILED', error instanceof Error ? error.message : String(error));
        if (lastSlot !== undefined) await sync(step.ctx, step.book, lastSlot).catch(() => undefined);
        return { batches: list, landed: landedAll, unknown: null, failed: range(item.index, list.length), error: sendError, sure: true };
      }
      let slot: bigint;
      try {
        slot = (await client.confirmTransaction(signature)) as bigint;
      } catch (error) {
        takeRelayRefusal();
        if (lastSlot !== undefined) await sync(step.ctx, step.book, lastSlot).catch(() => undefined);
        return { batches: list, landed: landedAll, unknown: item.index, failed: range(item.index + 1, list.length), error, sure: false };
      }
      lastSlot = slot;
      const done: Landed = { signature, slot };
      landedAll.push({ index: item.index, batch: item.batch, done });
      await opts?.onBatchLanded?.(item.index, done, item.batch);
    }

    // Sync after the wave so the next wave sees any change parts created here.
    await sync(step.ctx, step.book, lastSlot).catch(() => undefined);
    cursor += wave.length;
  }

  return { batches: list, landed: landedAll, unknown: null, failed: [], error: null, sure: true };
}

async function landed(step: StepCtx, build: () => Promise<unknown>): Promise<Landed> {
  step.on('proving');
  const tx = await build();
  const done = await submit(step.ctx, tx, { wallet: watched(step.wallet, step.on) });
  // The next spend is built only once the wallet has read this one (the SDK's rule for spends in a row).
  await sync(step.ctx, step.book, done.slot).catch(() => undefined);
  return done;
}

export function turnMergeOn(step: StepCtx): Promise<Landed> {
  return landed(step, () => step.ctx.sdk.buildSetMergeEncryptionTransaction({ client: step.ctx.client, owner: step.wallet.address, scheme: MERGE_SCHEME }));
}

export function merge(step: StepCtx): Promise<Landed> {
  return landed(step, () => step.ctx.sdk.buildMergeTransaction({ client: step.ctx.client, wallet: step.book.wallet, keys: step.book.keys, feePayer: step.wallet.address, asset: step.mint }));
}

/** One private transfer: its payments, then Ryntra's fee as the same transfer's extra output. Every recipient passes the rules before money first. */
export async function transfer(step: StepCtx, batch: Batch, feeTo: string | null): Promise<Landed> {
  for (const p of batch.payments) await passGate(step.ctx, { kind: 'send', owner: step.wallet.address, to: p.to });
  return landed(step, () => buildTransferTx(step, batch, feeTo));
}

/** An open payment: straight from the private balance to the person's wallet — who gets it and how much are seen. */
export async function payOpen(step: StepCtx, payment: Payment): Promise<Landed> {
  // Out of the private balance to someone else's wallet: the rules before money are asked first, as for «Return».
  const gate = await passGate(step.ctx, { kind: 'return', owner: step.wallet.address, to: payment.to });
  const sol = step.mint === String(step.ctx.sdk.SOL_MINT);
  let splTokenProgram: string | undefined;
  if (!sol) {
    const info = await readMintInfo(step.ctx, step.mint).catch(() => null);
    if (info?.program === TOKEN_2022_PROGRAM_ID) splTokenProgram = TOKEN_2022_PROGRAM_ID;
  }
  const done = await landed(step, () =>
    step.ctx.sdk.buildWithdrawalTransaction({
      client: step.ctx.client,
      wallet: step.book.wallet,
      keys: step.book.keys,
      feePayer: step.wallet.address,
      recipient: payment.to,
      amount: payment.units,
      asset: step.mint,
      ...(splTokenProgram ? { splTokenProgram } : {}),
    }),
  );
  if (sol) gate.landed('out', payment.units);
  return done;
}
