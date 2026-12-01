/**
 * The person's connected wallet, as the private balance asks it: sign these exact transaction bytes for the private balance's network, sign
 * these exact message bytes — the key request (`check.ts`), from which the private balance's keys come. Both go through
 * the wallet modules Ryntra already uses (`lib/solana/wallet.client.ts`); nothing here sends, keeps or logs anything.
 */

import { registeredWallet, signTransaction, signTransactions } from '../solana/wallet.client.ts';
import type { PrivateSigner } from './flows.ts';
import { PRIVATE_CHAIN } from './network.ts';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** The wallet as the private steps' signer (single transaction or Wallet Standard multi-tx pack). A refusal is thrown as the wallet worded it. */
export function walletSigner(wallet: string, address: string): PrivateSigner {
  return {
    address,
    async signWire(wire) {
      const result = await signTransaction({ wallet, address, unsignedWireBase64: toBase64(wire), chain: PRIVATE_CHAIN });
      if (!result.ok) throw new Error(result.reason);
      return fromBase64(result.signedWireBase64);
    },
    async signWires(wires) {
      const result = await signTransactions({ wallet, address, unsignedWireBase64: wires.map(toBase64), chain: PRIVATE_CHAIN });
      if (!result.ok) throw new Error(result.reason);
      return result.signedWireBase64.map(fromBase64);
    },
  };
}

/**
 * The same signer, telling the screen when the wallet is asked and when it has answered — so a long wait reads as
 * «preparing», «sign in your wallet» or «sending», never as a frozen button.
 */
export function watchedSigner(base: PrivateSigner, on: (moment: 'asked' | 'answered') => void): PrivateSigner {
  return {
    address: base.address,
    async signWire(wire) {
      on('asked');
      try {
        return await base.signWire(wire);
      } finally {
        on('answered');
      }
    },
    ...(base.signWires
      ? {
          async signWires(wires) {
            on('asked');
            try {
              return await base.signWires!(wires);
            } finally {
              on('answered');
            }
          },
        }
      : {}),
  };
}

type SignMessageFeature = {
  signMessage?: (input: Readonly<{ account: unknown; message: Uint8Array }>) => Promise<readonly { signedMessage?: Uint8Array; signature: Uint8Array }[]>;
};

/** Zeroes a buffer the wallet handed back, where it can be written; anything else is left. */
function zero(bytes: unknown): void {
  try {
    (bytes as { fill?: (value: number) => unknown } | null | undefined)?.fill?.(0);
  } catch {
    // A frozen or foreign buffer: nothing more to do here.
  }
}

/** `signedMessage` is null when the wallet did not return the bytes it signed. */
export type SignedMessage = Readonly<{ signedMessage: Uint8Array | null; signature: Uint8Array }>;

/**
 * `solana:signMessage` over raw bytes; null when the wallet has no such feature. A refusal is thrown as the wallet
 * worded it. The answer is the caller's to drop: the key request's signature is a secret and lives only in memory.
 */
export async function signMessageBytes(wallet: string, address: string, message: Uint8Array): Promise<SignedMessage | null> {
  const found = registeredWallet(wallet);
  const feature = found?.features['solana:signMessage'] as SignMessageFeature | undefined;
  if (!found || typeof feature?.signMessage !== 'function') return null;
  const account = found.accounts.find((a) => a.address === address);
  if (!account) throw new Error(`${wallet} no longer offers ${address}.`);
  const [output] = await feature.signMessage({ account, message: new Uint8Array(message) });
  if (!output) throw new Error(`${wallet} returned nothing.`);
  const answer = { signedMessage: output.signedMessage ? new Uint8Array(output.signedMessage) : null, signature: new Uint8Array(output.signature) };
  // The key request's signature is a secret: the wallet's own buffers are zeroed once copied.
  zero(output.signedMessage);
  zero(output.signature);
  return answer;
}

/**
 * The wallet feature Helius proposes for the private balance's keys instead of `solana:signMessage`
 * (`helius-labs/wallet-standard`, `packages/core/features/src/deriveSeed.ts`; `WALLETS.md`): the wallet itself signs the
 * key request for this site and returns the 64-byte signature as `derivationSeed`. A wallet that follows Helius's rule
 * turns the same bytes down through `signMessage`, so this is asked first wherever the wallet has it.
 */
export const DERIVE_SEED_FEATURE = 'tspp:deriveSeed';

type DeriveSeedFeature = {
  version?: string;
  deriveSeed?: (input: Readonly<{ account: unknown; protocol: 'tspp-v1' }>) => Promise<{ derivationSeed?: Uint8Array }>;
};

function deriveSeedOf(found: ReturnType<typeof registeredWallet>): DeriveSeedFeature | null {
  const feature = found?.features[DERIVE_SEED_FEATURE] as DeriveSeedFeature | undefined;
  return feature?.version === '1.0.0' && typeof feature.deriveSeed === 'function' ? feature : null;
}

/**
 * The key request's signature through `tspp:deriveSeed`; null when the wallet has no such feature. The wallet's own words
 * on a refusal are dropped — Helius's adapter does the same, «wallet errors can contain the seed» —, only its code is
 * kept. The answer is the caller's to drop, as with `signMessageBytes`.
 */
export async function deriveSeedBytes(wallet: string, address: string): Promise<SignedMessage | null> {
  const found = registeredWallet(wallet);
  const feature = deriveSeedOf(found);
  if (!found || !feature?.deriveSeed) return null;
  const account = found.accounts.find((a) => a.address === address);
  if (!account) throw new Error(`${wallet} no longer offers ${address}.`);
  let output: { derivationSeed?: Uint8Array };
  try {
    output = await feature.deriveSeed({ account, protocol: 'tspp-v1' });
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    throw Object.assign(new Error(`${wallet} did not give the keys.`), typeof code === 'number' || typeof code === 'string' ? { code } : {});
  }
  const given = output?.derivationSeed as ArrayLike<number> | undefined;
  if (!given || typeof given.length !== 'number' || given.length !== 64) throw new Error(`${wallet} returned no seed.`);
  const seed = Uint8Array.from(given);
  zero(given);
  return { signedMessage: null, signature: seed };
}

/**
 * The key request through the wallet: `tspp:deriveSeed` where the wallet has it, `solana:signMessage` otherwise; null —
 * the wallet has neither.
 */
export async function keysAnswerBytes(wallet: string, address: string, request: Uint8Array): Promise<SignedMessage | null> {
  if (deriveSeedOf(registeredWallet(wallet))) return deriveSeedBytes(wallet, address);
  return signMessageBytes(wallet, address, request);
}

/**
 * What the wallet declares for `solana:signTransaction`, whether it has `solana:signMessage` at all, and whether it gives
 * the keys through `tspp:deriveSeed`.
 */
export function walletFeatures(wallet: string): Readonly<{ signTransaction: unknown; signMessage: boolean; deriveSeed: boolean }> {
  const found = registeredWallet(wallet);
  return {
    signTransaction: found?.features['solana:signTransaction'],
    signMessage: typeof (found?.features['solana:signMessage'] as SignMessageFeature | undefined)?.signMessage === 'function',
    deriveSeed: deriveSeedOf(found) !== null,
  };
}
