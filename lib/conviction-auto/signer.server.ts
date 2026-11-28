/**
 * The agent's signer for a ladder it puts in by itself: the same key as the agent's budget, the care and the grid (the
 * registry's `AGENT_SIGNER`, its key in Google Cloud KMS `agent-mandate` — `KeySigner` from
 * `../launch/signer/signer.server.ts`, through its interface only), and the bounds it signs within, read again from the
 * message's own bytes and from the chain every time:
 *
 * - the ladder is the agent's to put in, in the book — a stop the person asked for pauses it before the chain has heard;
 * - the ladder's policy still stands on the chain, carrying the ladder's own rules — revoked, or another policy at the
 *   address, the agent signs nothing for it;
 * - the bytes pass `./judge.ts` against the chain as the signer reads it now: the main pool's price, the DLMM Pro pool's
 *   tick and clock, the vault's positions.
 *
 * No journal row, no signature. The chain holds the coins' bounds again and is the authority.
 */

import { createHash } from "node:crypto";
import { PublicKey, type Connection } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import type { KeySigner, LaunchSignerMode } from "../launch/signer/signer.server.ts";
import { ed25519Valid } from "../solana/limits/trigger-tx.ts";
import type { DlmmProVenue } from "../core/venues/meteora-dlmm-pro/venue.server.ts";
import { ladderPolicyCarries, readLadderOnChain } from "./chain.server.ts";
import type { ConvictionAuto } from "./enable.ts";
import { convictionAutoRefusal, type LadderJudgeFacts } from "./judge.ts";
import { floorTickOf, rawPriceOfSqrtX64 } from "./terms.ts";

export class LadderSignerRefused extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`The agent refuses to sign: ${reason}.`);
    this.name = "LadderSignerRefused";
    this.reason = reason;
  }
}

export type LadderSignatureRow = Readonly<{
  v: 1;
  cluster: string;
  role: "agent";
  mode: LaunchSignerMode;
  signer: string;
  keyRef: string | null;
  policy: string;
  action: "conviction.ladder";
  messageSha256: string;
  signature: string | null;
  outcome: "SIGNED" | "REFUSED";
  reason: string | null;
  at: string;
}>;

export type LadderJournal = (row: LadderSignatureRow) => Promise<void>;

export type LadderSigner = Readonly<{ publicKey: PublicKey; signMessage(message: Uint8Array): Promise<Uint8Array> }>;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The main pool's price now, Q64.64 — the coin's DAMM v2 pool, read by the caller's reader; null where it is not there. */
export type MainPrice = () => Promise<bigint | null>;

/** What the judge reads of the chain, read by the signer itself — never handed by the caller. */
export async function ladderJudgeFacts(connection: Connection, venue: Pick<DlmmProVenue, "pools" | "positions">, ladder: ConvictionAuto, mainPrice: MainPrice): Promise<LadderJudgeFacts> {
  const [chain, main] = await Promise.all([readLadderOnChain(connection, venue, ladder), mainPrice()]);
  const { terms } = ladder;
  /*
   * The floor of the moment: the terms' own, or ×X of the main pool's price now where higher. Never the DLMM Pro pool's:
   * anyone may make that pool, at any price — the judge holds it to the main pool instead.
   */
  const mainRaw = main === null ? 0 : rawPriceOfSqrtX64(main);
  const floorTick = mainRaw > 0 ? Math.max(terms.floorTick, floorTickOf(mainRaw, terms.x, terms.pool.tickSpacing)) : terms.floorTick;
  const nowPoint = chain.pool ? chain.pool.point : BigInt(Math.floor(Date.now() / 1000));
  return { floorTick, poolTick: chain.pool?.tick ?? null, nowPoint, mainSqrtPrice: main, poolSqrtPrice: chain.pool?.sqrtPriceX64 ?? null, positions: chain.positions.map((entry) => ({ position: entry.position, lowestTick: entry.lowestTick, empty: entry.empty })) };
}

export function convictionAutoSigner(
  key: KeySigner,
  options: Readonly<{ ladder: ConvictionAuto; connection: Connection; venue: Pick<DlmmProVenue, "pools" | "positions">; journal: LadderJournal; active: () => Promise<boolean>; mainPrice: MainPrice; now?: () => Date }>,
): LadderSigner {
  const { ladder } = options;
  const publicKey = ladder.terms.agent;
  const now = options.now ?? (() => new Date());
  const row = (fields: Pick<LadderSignatureRow, "messageSha256" | "signature" | "outcome" | "reason">): LadderSignatureRow => ({
    v: 1,
    cluster: ladder.cluster,
    role: "agent",
    mode: key.mode,
    signer: publicKey.toBase58(),
    keyRef: key.keyRef,
    policy: ladder.policy.toBase58(),
    action: "conviction.ladder",
    ...fields,
    at: now().toISOString(),
  });
  const refuse = async (messageSha256: string, reason: string): Promise<never> => {
    await options.journal(row({ messageSha256, signature: null, outcome: "REFUSED", reason })).catch(() => undefined);
    throw new LadderSignerRefused(reason);
  };
  return {
    publicKey,
    async signMessage(message) {
      const messageSha256 = sha256(message);
      if (!(await options.active().catch(() => false))) return refuse(messageSha256, "the ladder is not the agent's to put in: the person stopped it");
      const live = await options.connection.getAccountInfo(ladder.policy, "confirmed").catch(() => undefined);
      if (live === undefined) return refuse(messageSha256, "the ladder's policy was not read");
      if (!live) return refuse(messageSha256, "the ladder's policy is gone: the person revoked it");
      if (!ladderPolicyCarries(live, ladder)) return refuse(messageSha256, "a policy at the ladder's address is not the ladder's");
      const facts = await ladderJudgeFacts(options.connection, options.venue, ladder, options.mainPrice).catch(() => null);
      if (!facts) return refuse(messageSha256, "the pools were not read");
      const refusal = convictionAutoRefusal(message, ladder, facts);
      if (refusal) return refuse(messageSha256, refusal);
      const signature = await key.sign(message);
      if (signature.length !== 64 || !ed25519Valid(message, signature, publicKey)) throw new LadderSignerRefused("the key's signature does not verify against the agent's address");
      await options.journal(row({ messageSha256, signature: getBase58Decoder().decode(signature), outcome: "SIGNED", reason: null }));
      return signature;
    },
  };
}
