/**
 * What the pari signer reads of the chain for itself — each pari a message names, its creation's launch rent and rule,
 * its launch — through the pari engine's own readers (`../pm-amm/bet/chain.server.ts`), and, for a rent's return,
 * whether the judge already returned that rent: its own signed returns from the journal, each read back by its
 * signature, and the judge's history on chain, where only a transaction the judge itself paid for and that pays the
 * rent back to the wallet that put it aside counts. Never the caller's word; never a stranger's memo.
 */

import { PublicKey, type Connection } from "@solana/web3.js";

import { getTransactionAnyVersion } from "../../solana/v1-tx.ts";
import { readGraduation } from "../judge/graduation.server.ts";
import { rentMemo } from "../judge/memo.ts";
import { pmAmmConnection } from "../pm-amm/chain.server.ts";
import { SYSTEM_PROGRAM_ID } from "../pm-amm/constants.ts";
import { launchIn, originIn, readBetVault, readLaunch, readOrigin } from "../pm-amm/bet/chain.server.ts";
import type { BetVaultState } from "../pm-amm/bet/vault.ts";
import { NO_ORIGIN, type PariLaunch, type PariOrigin } from "../pm-amm/bet/view.ts";
import { isGraduatedRule } from "../rule/rule.ts";
import type { VaultFacts } from "./bounds.ts";
import type { ChainFacts, RentSigned } from "./signer.server.ts";

/** How many pages of a thousand signatures of the judge's history are read back for a rent's memo, at most. */
export const RENT_HISTORY_PAGES = 50;
/** How many transactions carrying the rent's memo are read whole to see who paid for them, at most. */
export const RENT_PROOFS = 10;
/** A signed return younger than this, seconds, and still unseen may yet land. */
export const RENT_PENDING_SECONDS = 300;

/** One page of an address's history as the network gives it: the signature, its error, its memo line, its time. */
export type HistoryRow = Readonly<{ signature: string; err: unknown; memo: string | null; blockTime?: number | null }>;
export type HistoryPage = (address: string, before: string | undefined) => Promise<readonly HistoryRow[]>;
/** A landed transaction as far as a return goes: who paid its fee and the System transfers in it; null — not found. */
export type PaidTransaction = Readonly<{ payer: string; transfers: readonly Readonly<{ from: string; to: string }>[] }>;

export type RentWitness = Readonly<{
  page: HistoryPage;
  /** The transaction whole; null — not found or failed. Throws when the network does not answer. */
  tx: (signature: string) => Promise<PaidTransaction | null>;
  /** A signature's word from the network's whole history. Throws when the network does not answer. */
  word: (signature: string) => Promise<"landed" | "failed" | "unknown">;
}>;

export function liveWitness(connection: Connection): RentWitness {
  return {
    page: (address, before) => connection.getSignaturesForAddress(new PublicKey(address), { limit: 1_000, ...(before ? { before } : {}) }, "confirmed"),
    async tx(signature) {
      const tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!tx || tx.meta?.err) return null;
      const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
      const at = (i: number | undefined) => (i === undefined ? "" : (keys.get(i)?.toBase58() ?? ""));
      const transfers = tx.transaction.message.compiledInstructions
        .filter((ix) => at(ix.programIdIndex) === SYSTEM_PROGRAM_ID && ix.data.length === 12 && ix.data[0] === 2 && ix.data[1] === 0 && ix.data[2] === 0 && ix.data[3] === 0)
        .map((ix) => ({ from: at(ix.accountKeyIndexes[0]), to: at(ix.accountKeyIndexes[1]) }));
      return { payer: at(0), transfers };
    },
    async word(signature) {
      const status = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
      if (!status) return "unknown";
      if (status.err) return "failed";
      return status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized" ? "landed" : "unknown";
    },
  };
}

export type RentQuestion = Readonly<{
  judge: string;
  vault: Pick<BetVaultState, "address" | "commitEndTs">;
  /** The wallet that put the rent aside: a return pays it. */
  paidBy: string;
  /** The judge's own signed returns of this rent, from its journal. */
  signed: readonly RentSigned[];
  now: number;
  /** Absolute time, ms, by which the answer is given or given up. */
  untilMs?: number;
}>;

/**
 * Whether the judge already returned this pari's rent, or may still have — throws then, and the return is not signed.
 *
 * 1. The judge's own signed returns (its journal), each read back by its signature: one that landed is the answer; one
 *    signed moments ago and still unseen may land yet.
 * 2. The judge's history on chain, back to the end of the pari's collection (no return is due earlier): a transaction
 *    carrying the rent's memo counts only when the judge paid for it and it pays the wallet that put the rent aside.
 *    A stranger can send the judge anything with any memo; only the judge's own key makes a return.
 *
 * A history too long to read back, slower to read than the time given, or holding more strangers' memos than are read
 * whole, does not stop a person's money: the journal's answer stands. Only a return of our own that may still land, or
 * a journal that cannot be read back, holds a return back — for a round.
 */
export async function rentReturned(question: RentQuestion, witness: RentWitness): Promise<boolean> {
  const { judge, vault, paidBy, signed, now } = question;
  const until = question.untilMs ?? Number.POSITIVE_INFINITY;
  const late = () => Date.now() >= until;
  /* One answer of the network within the time left; null — none in time. */
  const inTime = <T>(asked: Promise<T>): Promise<T | null> => {
    const left = until - Date.now();
    if (!Number.isFinite(left)) return asked;
    return Promise.race([asked, new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(0, left)).unref?.())]);
  };

  /* The journal is read whole: a return of ours that may still land is the one thing that holds a return back. */
  for (const row of signed) {
    if (late()) throw new Error("the judge's own returns could not be read back in time");
    const word = await inTime(witness.word(row.signature));
    if (word === null) throw new Error("the judge's own returns could not be read back in time");
    if (word === "landed") return true;
    if (word === "unknown" && now - Math.floor(Date.parse(row.at) / 1000) < RENT_PENDING_SECONDS) throw new Error("a return of that rent may still land");
  }

  const own = new Set(signed.map((row) => row.signature));
  const memo = rentMemo(vault.address);
  /* A minute's slack for the clock of the block that carried it. */
  const madeBy = vault.commitEndTs - 60;
  let before: string | undefined;
  let proofs = 0;
  for (let i = 0; i < RENT_HISTORY_PAGES; i += 1) {
    /* Out of time: the journal answered already — a history flooded or slow to read stops no one. */
    if (late()) return false;
    const rows = await inTime(witness.page(judge, before));
    if (rows === null) return false;
    for (const row of rows) {
      if (row.err !== null || typeof row.memo !== "string" || !row.memo.includes(memo)) continue;
      /* The journal's own return, seen landed in the history after all. */
      if (own.has(row.signature)) return true;
      /* Past the strangers' memos read whole: only the journal's own signatures are looked for further. */
      if (proofs >= RENT_PROOFS || late()) continue;
      proofs += 1;
      const tx = await inTime(witness.tx(row.signature));
      if (tx && tx.payer === judge && tx.transfers.some((t) => t.from === judge && t.to === paidBy)) return true;
    }
    const last = rows[rows.length - 1];
    if (!last || rows.length < 1_000) return false;
    if (typeof last.blockTime === "number" && last.blockTime < madeBy) return false;
    before = last.signature;
  }
  /* Longer than it reads back: the journal answered already. */
  return false;
}

/** A transaction read by its signature, as the creation's and the launch's readers take it; null — not found or failed. */
async function messageAt(signature: string, connection: Connection) {
  const tx = await getTransactionAnyVersion(connection, signature, { commitment: "confirmed" });
  if (!tx || tx.meta?.err) return null;
  const accountKeys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
  const keys: string[] = [];
  for (let i = 0; i < accountKeys.length; i += 1) keys.push(accountKeys.get(i)?.toBase58() ?? "");
  return { keys, instructions: tx.transaction.message.compiledInstructions, pre: tx.meta?.preBalances ?? [], post: tx.meta?.postBalances ?? [] };
}

/**
 * A pari's creation and launch, read by the signatures the sentinel kept when it first read them (`kept`) whenever its
 * history has grown too long to page back to them: the signer still reads the chain itself and checks each transaction
 * as the readers do (`originIn`, `launchIn`) — only the paging is spared.
 */
export async function originBy(vault: BetVaultState, connection: Connection, created: string | null | undefined): Promise<PariOrigin> {
  const read = await readOrigin(vault, connection);
  if (read !== NO_ORIGIN || !created) return read;
  const message = await messageAt(created, connection).catch(() => null);
  return (message && originIn(message, vault)) ?? NO_ORIGIN;
}

export async function launchBy(vault: BetVaultState, connection: Connection, launched: string | null | undefined): Promise<PariLaunch | null> {
  const read = await readLaunch(vault, connection);
  if (read || !launched) return read;
  const message = await messageAt(launched, connection).catch(() => null);
  return message ? launchIn(message, vault) : null;
}

export function liveChainFacts(connection: Connection = pmAmmConnection(), witness: RentWitness = liveWitness(connection)): ChainFacts {
  return async (names, need = {}) => {
    const out = new Map<string, Omit<VaultFacts, "rentBack">>();
    for (const name of names) {
      const vault = await readBetVault(name, connection);
      if (!vault) continue;
      const kept = need.rentOf === name || need.resolveOf === name ? need.kept : undefined;
      const origin = vault.resolver !== vault.authority ? await originBy(vault, connection, kept?.created) : null;
      const launch = vault.launched && origin?.launchRent ? await launchBy(vault, connection, kept?.launched) : null;
      const asked = need.rentOf === name && need.judge && origin?.launchRent;
      const rentOnChain = asked
        ? await rentReturned({ judge: need.judge as string, vault, paidBy: origin.launchRent!.paidBy, signed: need.rentSigned ?? [], now: Math.floor(Date.now() / 1000), ...(need.untilMs ? { untilMs: need.untilMs } : {}) }, witness).catch(() => null)
        : null;
      const needsGrad = origin?.rule && isGraduatedRule(origin.rule) && (need.resolveOf === undefined || need.resolveOf === name);
      const gradRead = needsGrad ? await readGraduation(origin.rule, connection, need.untilMs ? { untilMs: need.untilMs } : {}).catch(() => ({ ok: false as const })) : null;
      const graduation = gradRead && gradRead.ok ? gradRead.value : null;
      out.set(name, { vault, launchRent: origin?.launchRent ?? null, launch, rule: origin?.rule ?? null, graduation, rentOnChain });
    }
    return out;
  };
}
