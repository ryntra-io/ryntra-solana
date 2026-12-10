import { VersionedTransaction } from '@solana/web3.js';
import { ATTRIBUTION_REGISTRY } from '../../../lib/attribution/registry.ts';
import type { Network } from './engine.ts';

/**
 * The config of one launch, read before the wallet sees it. The engine builds a
 * config made for this launch alone (`lib/launch/stock-pair.server.ts` → `buildOneLaunchConfig`): the creator pays its
 * rent and signs first, its fresh key signs after on the server. Before the creator's wallet is opened, the city reads
 * the bytes back, so a config that is not the one shown never reaches the wallet:
 *
 * - two signers and no more: the creator, who pays the fee and the rent, and the config's own fresh key;
 * - one instruction of the bonding curve, `create_config` — never a swap, a transfer or another program's — beside, at
 *   most, the compute budget's own;
 * - that instruction makes exactly the config the engine named, in the pair the creator picked (the stock's mint), with
 *   the creator as its payer — and, on mainnet, Ryntra's partner vault as the fee claimer and leftover receiver, as the
 *   published registry names it. On the devnet stand the vault is the stand's own and only the rest is read.
 *
 * The layout is the program's IDL (`@meteora-ag/dynamic-bonding-curve-sdk` `create_config`). Nothing here signs.
 */

export const CURVE_PROGRAM = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';

/** `create_config`: its discriminator and where its accounts stand. */
const CREATE_CONFIG = { data: [201, 207, 243, 114, 75, 111, 47, 189], at: { config: 0, feeClaimer: 1, leftoverReceiver: 2, quoteMint: 3, payer: 4 } } as const;

export type ConfigCheck = Readonly<{ ok: true }> | Readonly<{ ok: false; reason: string }>;

const fromBase64 = (value: string) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
const starts = (data: Uint8Array, prefix: readonly number[]) => prefix.every((byte, i) => data[i] === byte);

/** Ryntra's partner vault on mainnet, as the published registry names it — the claimer of every config Ryntra makes. */
export function partnerVault(network: Network): string | null {
  if (network !== 'solana:mainnet') return null;
  return ATTRIBUTION_REGISTRY.find((row) => row.id === 'solana-launch-fee-claimer' && row.end === null)?.address ?? null;
}

export function checkConfig(args: Readonly<{ wire: string; network: Network; creator: string; config: string; quoteMint: string }>): ConfigCheck {
  const no = (reason: string): ConfigCheck => ({ ok: false, reason });
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(fromBase64(args.wire));
  } catch {
    return no('Unreadable transaction.');
  }
  const message = tx.message;
  if (message.addressTableLookups.length) return no('Unexpected lookup tables.');
  const keys = message.staticAccountKeys.map((key) => key.toBase58());
  const signers = keys.slice(0, message.header.numRequiredSignatures);
  /* The creator pays: the first key is the fee payer. */
  if (keys[0] !== args.creator || signers.length !== 2 || !signers.includes(args.config)) return no('Unexpected signers.');
  const vault = partnerVault(args.network);
  if (args.network === 'solana:mainnet' && !vault) return no('No partner vault named.');

  let made = 0;
  for (const ix of message.compiledInstructions) {
    const program = keys[ix.programIdIndex];
    if (program === COMPUTE_BUDGET_PROGRAM) continue;
    if (program !== CURVE_PROGRAM || !starts(ix.data, CREATE_CONFIG.data) || made) return no('Not the config the review showed.');
    made += 1;
    const account = (at: number) => keys[ix.accountKeyIndexes[at] ?? -1];
    const at = CREATE_CONFIG.at;
    if (account(at.config) !== args.config) return no('Another config.');
    if (account(at.payer) !== args.creator) return no('Another payer.');
    if (account(at.quoteMint) !== args.quoteMint) return no('Another pair.');
    if (vault && (account(at.feeClaimer) !== vault || account(at.leftoverReceiver) !== vault)) return no('Another claimer.');
  }
  if (!made) return no('Not the config the review showed.');
  return { ok: true };
}
