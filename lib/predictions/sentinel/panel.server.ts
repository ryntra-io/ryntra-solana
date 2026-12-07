/**
 * The sentinel's steps by hand, from the panel `/admin/predictions`, while the pari keys are not set up: the server
 * plans the same round, builds one planned step's bytes (simulated on mainnet), shows them; a person with the right
 * signs them in their own wallet; the server checks that the signed core is the one it built for that step (the
 * blockhash and the compute budget aside), holds it to the same bounds the key would be held to
 * (`../signer/bounds.ts`), keeps the row in the same journal, and sends — in the same turn as the round
 * (`takeTurn`), so the two never sign at once past a ceiling. The server holds no key and signs nothing.
 *
 * The role's address is the server's (`RYNTRA_PARI_MARKETS`, `RYNTRA_PARI_JUDGE`) when it is set; otherwise the
 * operator names the wallet that takes the role, and the plan is made for that wallet.
 */

import { createHash } from "node:crypto";

import { verifyAsync } from "@noble/ed25519";
import { PublicKey, VersionedTransaction, type Connection } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import type { GuardStore } from "../../guard/store.ts";
import { latestBlockhash } from "../pm-amm/chain.server.ts";
import { walletCore } from "../pm-amm/signed.ts";
import { COMPUTE_BUDGET_PROGRAM_ID, MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID } from "../pm-amm/constants.ts";
import { readResolveBetVault } from "../pm-amm/bet/ix.ts";
import { judgeFor, DAY_CEILINGS, namedVaults, type PariRole, type VaultFacts } from "../signer/bounds.ts";
import { liveChainFacts } from "../signer/chain.server.ts";
import { PARI_SENTINEL, storeLedger } from "../signer/journal.server.ts";
import { factsWith, utcDay, type ChainFacts, type PariLedger } from "../signer/signer.server.ts";
import { pariMessageView, type PariMessageView } from "../signer/view.ts";
import { readRentMemo } from "../judge/memo.ts";
import { CALLS_CLUSTER, readCalls, utcDayOf } from "../calls/record.server.ts";
import { planRound, type Step } from "./plan.ts";
import { giveTurn, keptSignatures, noteLanded, prepareStep, readWorld, takeTurn, type SentinelDeps } from "./run.server.ts";

export type PanelRoles = Readonly<{ markets: string | null; judge: string | null }>;
export type PanelDeps = Readonly<{ store: GuardStore; connection: Connection; now?: () => number; ledger?: PariLedger; chain?: ChainFacts }>;

const base58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes);
const sentinelDeps = (deps: PanelDeps, roles: PanelRoles): SentinelDeps => ({ store: deps.store, connection: deps.connection, markets: roles.markets, judge: roles.judge, signers: {}, ...(deps.now ? { now: deps.now } : {}) });

/** How long the bytes the panel built for a step may be signed and sent, ms. */
export const BUILT_FOR_MS = 10 * 60_000;
/** How long a send at the panel holds the turn at most, ms. */
const PANEL_TURN_MS = 40_000;
/** How long the panel reads the world for a status, a build or a send, ms: what is not read is read at the next ask. */
const PANEL_READ_MS = 20_000;

/** What the panel built for a step: its core's digest, kept until it is sent or built again. */
type BuiltRow = Readonly<{ kind: Step["kind"]; vault: string | null; payer: string; core: string; at: number }>;
const builtKey = (kind: Step["kind"], vault: string | null) => `build:${CALLS_CLUSTER}:${kind}:${vault ?? "day"}`;

/**
 * A message's core: its fee payer and every instruction but the compute budget's — the program, each account with its
 * signer and writable flags, the data — as one digest. The blockhash and the budget are not part of it.
 */
export function coreDigest(view: PariMessageView): string {
  const hash = createHash("sha256").update(`payer:${view.feePayer}\n`);
  for (const ix of view.instructions) {
    if (ix.programId === COMPUTE_BUDGET_PROGRAM_ID) continue;
    hash.update(`ix:${ix.programId}|${ix.keys.map((key) => `${key.pubkey}:${key.isSigner ? 1 : 0}${key.isWritable ? 1 : 0}`).join(",")}|${Buffer.from(ix.data).toString("hex")}\n`);
  }
  return hash.digest("hex");
}

/** The round's planned steps and the calls, for the panel. */
export async function panelStatus(roles: PanelRoles, deps: PanelDeps) {
  const world = await readWorld(sentinelDeps(deps, roles), (deps.now ?? Date.now)() + PANEL_READ_MS);
  return { roles, planned: planRound(world), calls: world.calls.slice(0, 20), now: world.now, ...(world.partial ? { partial: true } : {}) };
}

/** A planned step that matches the request: only what the plan holds can be built. */
async function plannedStep(kind: Step["kind"], vault: string | null, roles: PanelRoles, deps: PanelDeps): Promise<Step | null> {
  const world = await readWorld(sentinelDeps(deps, roles), (deps.now ?? Date.now)() + PANEL_READ_MS);
  return planRound(world).find((step) => step.kind === kind && step.vault === vault) ?? null;
}

export async function panelBuild(request: Readonly<{ kind: Step["kind"]; vault: string | null }>, roles: PanelRoles, deps: PanelDeps) {
  const step = await plannedStep(request.kind, request.vault, roles, deps);
  if (!step) return { ok: false as const, reason: "this step is not in the round's plan now" };
  const payer = step.role === "markets" ? roles.markets : roles.judge;
  if (!payer) return { ok: false as const, reason: `no ${step.role} wallet named` };
  const prepared = await prepareStep(step, payer, sentinelDeps(deps, roles), roles.judge);
  if (!prepared.ok) return { ok: false as const, reason: prepared.reason, outcome: prepared.outcome };
  const core = coreDigest(pariMessageView(VersionedTransaction.deserialize(prepared.bytes).message.serialize()));
  const row: BuiltRow = { kind: step.kind, vault: step.vault, payer, core, at: (deps.now ?? Date.now)() };
  await deps.store.collection<BuiltRow>(PARI_SENTINEL).set(builtKey(step.kind, step.vault), row);
  return { ok: true as const, step, payer, transaction: Buffer.from(prepared.bytes).toString("base64"), units: prepared.units };
}

/**
 * The bytes the role's wallet signed: the wallet's own guard instructions set aside, the core held to what the panel
 * built for this step, the rest held to the role's bounds with the chain's facts and the day's journal, the signature
 * verified, a rent's return claimed once — then sent once, in the round's turn. The row is written before the send:
 * no row, no send.
 */
export async function panelSend(request: Readonly<{ kind: Step["kind"]; vault: string | null; signed: string }>, roles: PanelRoles, deps: PanelDeps) {
  const step = await plannedStep(request.kind, request.vault, roles, deps);
  if (!step) return { ok: false as const, reason: "this step is not in the round's plan now" };
  const role: PariRole = step.role;
  const self = role === "markets" ? roles.markets : roles.judge;
  if (!self) return { ok: false as const, reason: `no ${role} wallet named` };
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Uint8Array.from(Buffer.from(request.signed, "base64")));
  } catch {
    return { ok: false as const, reason: "the signed transaction does not read" };
  }
  const core = walletCore(tx.message);
  if (!core.ok) return { ok: false as const, reason: `the wallet changed the transaction: ${core.detail}` };
  const message = VersionedTransaction.deserialize(core.core).message.serialize();
  const view = pariMessageView(message);
  const clock = deps.now ?? Date.now;

  const built = await deps.store.collection<BuiltRow>(PARI_SENTINEL).get(builtKey(step.kind, step.vault));
  if (!built || built.payer !== self || clock() - built.at > BUILT_FOR_MS) return { ok: false as const, reason: "build this step again: the bytes it was built with are gone" };
  if (coreDigest(view) !== built.core) return { ok: false as const, reason: "these are not the bytes the panel built for this step" };

  const turn = await takeTurn(deps.store, clock(), PANEL_TURN_MS).catch(() => null);
  if (!turn) return { ok: false as const, reason: "a round is signing now; send again in a minute" };
  try {
    const now = Math.floor(clock() / 1000);
    const ledger = deps.ledger ?? storeLedger(() => deps.store);
    const names = namedVaults(view);
    const rentVault = view.instructions.filter((ix) => ix.programId === MEMO_PROGRAM_ID).map((ix) => readRentMemo(new TextDecoder().decode(ix.data))).find(Boolean) ?? null;
    const resolveVault = view.instructions.find((ix) => ix.programId === PM_AMM_PROGRAM_ID && readResolveBetVault(ix.data) !== null)?.keys[1]?.pubkey ?? null;
    const rentSigned = rentVault ? await ledger.rentSignatures(CALLS_CLUSTER, rentVault) : [];
    const keptTarget = rentVault ?? resolveVault;
    const kept = keptTarget ? await keptSignatures(deps.store)(keptTarget).catch(() => null) : null;
    const chain = await (deps.chain ?? liveChainFacts(deps.connection))(names, { rentOf: rentVault, resolveOf: resolveVault, judge: roles.judge, rentSigned, kept, untilMs: clock() + PANEL_READ_MS });
    const vaults = new Map<string, VaultFacts>();
    for (const name of names) vaults.set(name, factsWith(chain.get(name), await ledger.rentBack(CALLS_CLUSTER, name)));
    const spent = await ledger.spent(CALLS_CLUSTER, role, utcDay(new Date(now * 1000)));
    const judged = judgeFor(role)(view, { self, judge: roles.judge, markets: roles.markets, vaults, spent, ceilings: DAY_CEILINGS[role], now });
    if (judged.refusal) return { ok: false as const, reason: judged.refusal };
    const signature = tx.signatures[0];
    if (!signature || !(await verifyAsync(signature, tx.message.serialize(), new PublicKey(self).toBytes()).catch(() => false))) return { ok: false as const, reason: "the signature is not the role wallet's over these bytes" };
    const id = base58(signature);
    const messageSha256 = createHash("sha256").update(message).digest("hex");
    if (rentVault) {
      /* The latest blockhash's last height bounds the signed one's from above: the marker is never let go too early. */
      const { lastValidBlockHeight } = await latestBlockhash(deps.connection);
      if (!(await ledger.claimRent(CALLS_CLUSTER, rentVault, messageSha256, { blockhash: view.blockhash, lastValidBlockHeight }))) return { ok: false as const, reason: "that pari's rent went back already" };
    }
    const at = new Date(now * 1000);
    await ledger.write({ v: 1, cluster: CALLS_CLUSTER, role, mode: "panel", signer: self, keyRef: null, day: utcDay(at), vaults: names, messageSha256, signature: id, outcome: "SIGNED", reason: null, cost: { usdc: judged.cost.usdc.toString(), lamports: judged.cost.lamports.toString(), launches: judged.cost.launches, transactions: judged.cost.transactions }, at: at.toISOString(), ...(rentVault ? { rentOf: rentVault } : {}) });
    if (rentVault) await ledger.keepRent(CALLS_CLUSTER, rentVault, messageSha256, id);
    await deps.store.collection<BuiltRow>(PARI_SENTINEL).delete(builtKey(step.kind, step.vault)).catch(() => undefined);
    try {
      await deps.connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 2 });
    } catch (error) {
      /* Whatever the network said, the marker stays: the round lets it go once its blockhash is certainly gone (`reconcileRents`). */
      return { ok: false as const, reason: `the network refused it: ${(error instanceof Error ? error.message : String(error)).slice(0, 160)}`, signature: id };
    }
    for (let i = 0; i < 10; i += 1) {
      const status = (await deps.connection.getSignatureStatuses([id]).catch(() => ({ value: [null] }))).value[0];
      if (status?.err) return { ok: false as const, reason: "the transaction failed on chain", signature: id };
      if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
        if (rentVault) await ledger.landRent(CALLS_CLUSTER, rentVault, messageSha256).catch(() => undefined);
        if (step.kind === "open-call" || step.kind === "resolve") {
          const calls = await readCalls(deps.store, CALLS_CLUSTER);
          const call = step.kind === "open-call" ? (calls.find((row) => row.day === utcDayOf(now)) ?? null) : (calls.find((row) => row.n === step.n) ?? null);
          await noteLanded(deps.store, step, call, message, id).catch(() => undefined);
        }
        return { ok: true as const, signature: id, landed: true };
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    return { ok: true as const, signature: id, landed: false };
  } finally {
    await giveTurn(deps.store, turn).catch(() => undefined);
  }
}
