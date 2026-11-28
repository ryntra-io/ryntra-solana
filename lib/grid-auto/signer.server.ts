/**
 * The agent's signer for a grid that runs by itself: the same key as the agent's budget and the care (the
 * registry's `AGENT_SIGNER`, its key in Google Cloud KMS `agent-mandate` — `KeySigner` from
 * `../launch/signer/signer.server.ts`, through its interface only), and the bounds it signs within, read again from
 * the message's own bytes and from the chain every time:
 *
 * - the grid is working in the book — a stop the person asked for pauses it before the chain has heard of it;
 * - both of the grid's policies still stand on the chain, each carrying the grid's own rules (`gridPolicyCarries`) —
 *   revoked, or another policy at the address (a care's, an autopay's), the agent signs nothing for it;
 * - the bytes pass `./judge.ts` against the pool's tick and the coins' transfer fees as the signer reads them now.
 *
 * No journal row, no signature. The chain holds the money's bounds again and is the authority.
 */

import { createHash } from "node:crypto";
import { getTransferFeeConfig, unpackMint } from "@solana/spl-token";
import { PublicKey, type Connection } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import type { KeySigner, LaunchSignerMode } from "../launch/signer/signer.server.ts";
import { ed25519Valid } from "../solana/limits/trigger-tx.ts";
import { gridPolicyCarries } from "./chain.server.ts";
import type { GridAuto } from "./enable.ts";
import { gridAutoRefusal, type GridJudgeFacts } from "./judge.ts";
import { TOKEN_2022_PROGRAM } from "./terms.ts";

export class GridSignerRefused extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`The agent refuses to sign: ${reason}.`);
    this.name = "GridSignerRefused";
    this.reason = reason;
  }
}

export type GridSignatureRow = Readonly<{
  v: 1;
  cluster: string;
  role: "agent";
  mode: LaunchSignerMode;
  signer: string;
  keyRef: string | null;
  policy: string;
  action: "grid.action";
  messageSha256: string;
  signature: string | null;
  outcome: "SIGNED" | "REFUSED";
  reason: string | null;
  at: string;
}>;

export type GridJournal = (row: GridSignatureRow) => Promise<void>;

export type GridSigner = Readonly<{
  publicKey: PublicKey;
  /** The agent's signature over the message, once the bounds allow it and the journal kept it; throws `GridSignerRefused` otherwise. */
  signMessage(message: Uint8Array): Promise<Uint8Array>;
}>;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const TOKEN_2022 = TOKEN_2022_PROGRAM.toBase58();

/** The most a coin's transfer fee takes now, in basis points; 0 for a coin without one. */
async function feeBpsOf(connection: Connection, mint: PublicKey): Promise<number> {
  const info = await connection.getAccountInfo(mint, "confirmed");
  if (!info || info.owner.toBase58() !== TOKEN_2022) return 0;
  const config = getTransferFeeConfig(unpackMint(mint, info, info.owner));
  if (!config) return 0;
  return Math.max(config.olderTransferFee.transferFeeBasisPoints, config.newerTransferFee.transferFeeBasisPoints);
}

/** What the judge reads of the chain, read by the signer itself — never handed by the caller. */
export async function gridJudgeFacts(connection: Connection, grid: GridAuto, readTick: () => Promise<number>): Promise<GridJudgeFacts> {
  const [tickCurrent, x, y] = await Promise.all([readTick(), feeBpsOf(connection, grid.terms.pool.mintX), feeBpsOf(connection, grid.terms.pool.mintY)]);
  return { tickCurrent, transferFeeBps: { x, y } };
}

export function gridAutoSigner(
  key: KeySigner,
  options: Readonly<{ grid: GridAuto; connection: Connection; journal: GridJournal; working: () => Promise<boolean>; readTick: () => Promise<number>; now?: () => Date }>,
): GridSigner {
  const { grid } = options;
  const publicKey = grid.terms.agent;
  const now = options.now ?? (() => new Date());
  const row = (fields: Pick<GridSignatureRow, "messageSha256" | "signature" | "outcome" | "reason">): GridSignatureRow => ({
    v: 1,
    cluster: grid.cluster,
    role: "agent",
    mode: key.mode,
    signer: publicKey.toBase58(),
    keyRef: key.keyRef,
    policy: grid.placePolicy.toBase58(),
    action: "grid.action",
    ...fields,
    at: now().toISOString(),
  });
  const refuse = async (messageSha256: string, reason: string): Promise<never> => {
    await options.journal(row({ messageSha256, signature: null, outcome: "REFUSED", reason })).catch(() => undefined);
    throw new GridSignerRefused(reason);
  };
  return {
    publicKey,
    async signMessage(message) {
      const messageSha256 = sha256(message);
      if (!(await options.working().catch(() => false))) return refuse(messageSha256, "the grid is not working: the person stopped it");
      const live = await Promise.all([options.connection.getAccountInfo(grid.placePolicy, "confirmed"), options.connection.getAccountInfo(grid.tendPolicy, "confirmed")]).catch(() => null);
      if (!live) return refuse(messageSha256, "the grid's policies were not read");
      if (!live[0] || !live[1]) return refuse(messageSha256, "the grid's policies are gone: the person revoked them");
      if (!gridPolicyCarries(live[0], grid, "place") || !gridPolicyCarries(live[1], grid, "tend")) return refuse(messageSha256, "a policy at the grid's address is not the grid's");
      const facts = await gridJudgeFacts(options.connection, grid, options.readTick).catch(() => null);
      if (!facts) return refuse(messageSha256, "the pool was not read");
      const refusal = gridAutoRefusal(message, grid, facts);
      if (refusal) return refuse(messageSha256, refusal);
      const signature = await key.sign(message);
      if (signature.length !== 64 || !ed25519Valid(message, signature, publicKey)) throw new GridSignerRefused("the key's signature does not verify against the agent's address");
      await options.journal(row({ messageSha256, signature: getBase58Decoder().decode(signature), outcome: "SIGNED", reason: null }));
      return signature;
    },
  };
}
