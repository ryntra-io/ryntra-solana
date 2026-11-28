/**
 * The deposit «alongside»: where she signs a step of her own that brings money back to her wallet (her
 * budget's «Stop», which takes the rest back), the private balance's deposit of that money rides in the same wallet
 * approval, and goes out once the step itself has landed. Where income goes private, nothing more is asked of her.
 *
 * The step is the engine's and stays exactly as it was: its transactions are signed first, in their order,
 * and handed back to it untouched; the deposit is one more transaction after them, of her wallet alone. A «Stop» is
 * never held up by the deposit: when the deposit cannot be built, nothing is added; when the wallet will not sign the
 * two together, the step is asked for alone, as before.
 *
 * The deposit goes only to the private balance open in this browser (its keys' own address, as «Hide» does), so it can
 * always be read and taken back here; and it passes the same gate as any «Hide» (`gate/`): a deposit the gate does not
 * pass is not built, and the money stays in her wallet as it would have. Nothing waits on it for long: what is not ready
 * within its deadline is left out, and the step goes alone.
 */

/** How long a stop waits for its deposit to be ready before it goes alone, ms. */
export const ALONG_DEADLINE_MS = 3_000;

/** `promise`'s answer, or null when it fails or is not there within `ms`. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

import { coinOf, passGate, PrivateError, sdkCodes, sync, type Book, type Ctx, type Landed } from '../flows.ts';

/** The wallet's «sign these together» as the city's signer offers it (`city/lib/solana/signer`). */
export type SignInput = Readonly<{ wallet: string; address: string; unsignedWireBase64: string[]; chain: string }>;
export type SignAnswer = Readonly<{ ok: true; signedWireBase64: readonly string[] }> | Readonly<{ ok: false; reason: string }>;
export type SignMany = (input: SignInput) => Promise<SignAnswer>;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** What one deposit alongside puts in: an amount of SOL (no mint) or of a coin, into the private balance `book` opens. */
export type AlongDeposit = Readonly<{ book: Book; amount: bigint; mint?: string }>;

/**
 * The deposit as unsigned wire bytes, base64 — or null when it cannot go: nothing to put in, her wallet has no private
 * balance on this network, or the gate does not pass it.
 */
export async function buildAlong(ctx: Ctx, deposit: AlongDeposit): Promise<string | null> {
  if (deposit.amount <= 0n) return null;
  const owner = deposit.book.owner;
  const coin = coinOf(ctx, deposit.mint);
  // The private balance is open here, so a cap — when one is set — is weighed against what it holds, as «Hide» does.
  const solHeld = async () => (await sync(ctx, deposit.book)).find((h) => h.mint === String(ctx.sdk.SOL_MINT))?.amount ?? 0n;
  await passGate(ctx, coin.sol ? { kind: 'hide', owner, amount: deposit.amount } : { kind: 'hide', owner, amount: deposit.amount, mint: deposit.mint as string }, solHeld);
  const tx = await ctx.sdk.buildDepositTransaction({ client: ctx.client, feePayer: owner, recipient: deposit.book.keys.address(), amount: deposit.amount, ...coin.asset });
  return toBase64(new Uint8Array(ctx.sdk.getTransactionEncoder().encode(tx)));
}

/**
 * Sends the signed deposit and waits for the chain and the ring's indexer. `unsignedBase64` — what was handed to the
 * wallet: its answer must carry the same message, byte for byte, as every private step's (`flows.ts` `submit`).
 */
export async function sendAlong(ctx: Ctx, signedBase64: string, unsignedBase64: string): Promise<Landed> {
  const wire = fromBase64(signedBase64);
  const signed = ctx.sdk.getTransactionDecoder().decode(wire);
  const asked = ctx.sdk.getTransactionDecoder().decode(fromBase64(unsignedBase64));
  const a = new Uint8Array(signed.messageBytes), b = new Uint8Array(asked.messageBytes);
  if (a.length !== b.length || a.some((x, i) => x !== b[i])) throw new PrivateError('WALLET_CHANGED_MESSAGE');
  const signature = ctx.sdk.getSignatureFromTransaction(signed) as string;
  try {
    await ctx.client.solanaRpc.sendTransaction(signedBase64, { encoding: 'base64', preflightCommitment: 'confirmed' }).send();
  } catch (error) {
    throw new PrivateError('SEND_FAILED', sdkCodes(error).join(',') || (error instanceof Error ? error.message : String(error)));
  }
  const slot = (await ctx.client.confirmTransaction(signature)) as bigint;
  return { signature, slot };
}

export type Along = Readonly<{
  /** The signer to hand the step: it signs the step's transactions with the deposit in one approval. */
  sign: SignMany;
  /** After the step landed: the deposit sent, if it was signed. Null — there was none. Never throws. */
  send: () => Promise<Landed | null>;
}>;

/**
 * Wraps the wallet's signer for one step. `build` makes the deposit's wire at the moment of signing (fresh blockhash);
 * `deliver` sends it. The step sees only its own transactions, signed in its own order.
 */
export function alongside(sign: SignMany, build: () => Promise<string | null>, deliver: (signed: string, unsigned: string) => Promise<Landed>, deadlineMs = ALONG_DEADLINE_MS): Along {
  let signedDeposit: string | null = null;
  let unsignedDeposit: string | null = null;
  return {
    sign: async (input) => {
      signedDeposit = null;
      const deposit = await within(build(), deadlineMs);
      if (!deposit) return sign(input);
      unsignedDeposit = deposit;
      const together = await sign({ ...input, unsignedWireBase64: [...input.unsignedWireBase64, deposit] }).catch((error: unknown) => ({ ok: false as const, reason: error instanceof Error ? error.message : String(error) }));
      const n = input.unsignedWireBase64.length;
      if (together.ok && together.signedWireBase64.length === n + 1) {
        signedDeposit = together.signedWireBase64[n]!;
        return { ok: true, signedWireBase64: together.signedWireBase64.slice(0, n) };
      }
      // The wallet would not sign the two together: the step alone, as it always was.
      return sign(input);
    },
    send: async () => {
      const signed = signedDeposit;
      const unsigned = unsignedDeposit;
      signedDeposit = null;
      unsignedDeposit = null;
      if (!signed || !unsigned) return null;
      return deliver(signed, unsigned).catch(() => null);
    },
  };
}

/** One deposit signed beside a step: its coin (`SOL` for SOL), what it puts in, and its bytes as asked and as signed. */
export type Presigned = Readonly<{ mint: string; amount: bigint; unsigned: string; signed: string }>;

/** A deposit to sign beside a step: its coin (`SOL` for SOL), its amount, its unsigned bytes. */
export type AlongWire = Readonly<{ mint: string; amount: bigint; wire: string }>;

export type AlongMany = Readonly<{
  /** The signer to hand the step: it signs the step's transactions with every deposit in one approval. */
  sign: SignMany;
  /** The deposits the wallet signed with the step — none when it signed the step alone. Each is sent only when asked. */
  signed: () => readonly Presigned[];
}>;

/**
 * `alongside` for a step that brings back more than one coin (a grid's «Stop», a creator's «Take»): every
 * deposit is built at the moment of signing and signed with the step in one approval; nothing is sent here. Whoever runs
 * the step sends a deposit only once the chain shows that much came back (`lib/privacy/earn/presigned.ts`), so a deposit
 * never takes more than the step brought. What is not ready within its deadline is left out; a wallet that will not sign
 * them together signs the step alone, as it always did.
 */
export function alongsideMany(sign: SignMany, build: () => Promise<readonly AlongWire[]>, deadlineMs = ALONG_DEADLINE_MS): AlongMany {
  let kept: readonly Presigned[] = [];
  return {
    sign: async (input) => {
      kept = [];
      const wires = ((await within(build(), deadlineMs)) ?? []).filter((wire) => wire.amount > 0n && wire.wire.length > 0);
      if (!wires.length) return sign(input);
      const together = await sign({ ...input, unsignedWireBase64: [...input.unsignedWireBase64, ...wires.map((w) => w.wire)] }).catch((error: unknown) => ({ ok: false as const, reason: error instanceof Error ? error.message : String(error) }));
      const n = input.unsignedWireBase64.length;
      if (together.ok && together.signedWireBase64.length === n + wires.length) {
        kept = wires.map((w, i) => ({ mint: w.mint, amount: w.amount, unsigned: w.wire, signed: together.signedWireBase64[n + i]! }));
        return { ok: true, signedWireBase64: together.signedWireBase64.slice(0, n) };
      }
      return sign(input);
    },
    signed: () => kept,
  };
}
