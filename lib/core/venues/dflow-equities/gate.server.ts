/**
 * The reads behind the equities gate (`./gate.ts`) and the lane's status: every account of a transaction as the chain
 * holds it now and as the simulation of these exact bytes leaves it, with the simulation's inner instructions (the
 * order program's events live there); a signature's fate; a blockhash's life; a landed transaction's inner
 * instructions; and the one send of a fully signed transaction. Raw JSON-RPC, so a version-1 message travels as the
 * bytes DFlow built — nothing here re-encodes or signs.
 *
 * `simulateTransaction` runs with `sigVerify: false` and `replaceRecentBlockhash: false`: the bytes are judged as they
 * are, before the person and the market maker have signed. A node that cannot simulate a version-1 message, does not
 * return inner instructions, or does not answer is a refusal: the lane steps aside and the pools serve.
 */

import { getBase58Encoder } from "@solana/kit";

import { resolveEndpoint } from "../../../solana/rpc.ts";
import type { AccountBeforeAfter, AccountState, InnerInstruction } from "./gate.ts";

const RPC_TIMEOUT_MS = 4_000;
/** A node reads at most this many accounts in one call. */
const MAX_ACCOUNTS = 100;

type RpcAccount = Readonly<{ owner: string; lamports: number; data: readonly [string, string] | string }> | null;
/**
 * Inner instructions as a node gives them: `getTransaction` in `json` names each program by its index among the
 * transaction's accounts; `simulateTransaction` names it by address (`programId`) — and decodes the ones it knows
 * (the system's, the token programs') into `parsed`, with no `data`.
 */
type RpcInstruction = Readonly<{ programIdIndex?: number; programId?: string; data?: string; parsed?: unknown }>;
type RpcInner = readonly Readonly<{ index: number; instructions: readonly RpcInstruction[] }>[];

export type SignatureFate = "landed" | "failed" | "unseen";

export type EquitiesRpc = Readonly<{
  accounts: (addresses: readonly string[]) => Promise<readonly RpcAccount[]>;
  simulate: (wireBase64: string, addresses: readonly string[]) => Promise<Readonly<{ err: unknown; accounts: readonly RpcAccount[] | null; inner: RpcInner | null }>>;
  /** Where a signature stands at `confirmed`: landed, landed and failed, or not seen. */
  signature: (signature: string) => Promise<SignatureFate>;
  /** Whether a blockhash can still carry a transaction. */
  blockhashValid: (blockhash: string) => Promise<boolean>;
  slot: () => Promise<number>;
  /**
   * A landed transaction's inner instructions as programs and data, by its own accounts — the message's and those its
   * lookup tables loaded; null — the node does not hold it (yet), or it failed.
   */
  landedInner: (signature: string) => Promise<readonly InnerInstruction[] | null>;
  /** The latest transactions that touched an address, newest first, each with whether it failed. */
  history: (address: string) => Promise<readonly Readonly<{ signature: string; failed: boolean }>[]>;
  /** One `sendTransaction` of fully signed bytes, with the node's own preflight; resolves the signature it names. */
  send: (wireBase64: string) => Promise<string>;
}>;

async function rpcCall<T>(url: string, method: string, params: unknown[], fetchImpl: typeof fetch): Promise<T> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`The node answered ${response.status}.`);
  const body = (await response.json()) as { result?: T; error?: { message?: string } };
  if (body.error || body.result === undefined) throw new Error(body.error?.message ?? "The node gave no result.");
  return body.result;
}

const base58 = getBase58Encoder();

/** A landed transaction as `getTransaction` gives it in `json`: its message's accounts and what its lookup tables loaded. */
export type LandedTransaction = Readonly<{
  transaction?: Readonly<{ message?: Readonly<{ accountKeys?: readonly unknown[] }> }> | null;
  meta?: Readonly<{ err: unknown; innerInstructions?: RpcInner | null; loadedAddresses?: Readonly<{ writable?: readonly string[]; readonly?: readonly string[] }> | null }> | null;
}> | null;

/**
 * Every account of a landed transaction in the order its instructions index them: the message's own, then the lookup
 * tables' writable, then their read-only ones. Null — the answer does not hold them. Pure.
 */
export function landedAccountsOf(landed: LandedTransaction): readonly string[] | null {
  const keys = landed?.transaction?.message?.accountKeys;
  if (!Array.isArray(keys)) return null;
  const own = keys.map((key) => (typeof key === "string" ? key : key && typeof key === "object" && typeof (key as { pubkey?: unknown }).pubkey === "string" ? (key as { pubkey: string }).pubkey : null));
  if (own.some((key) => key === null)) return null;
  const loaded = landed?.meta?.loadedAddresses;
  const writable = loaded?.writable ?? [];
  const readonly = loaded?.readonly ?? [];
  if (!Array.isArray(writable) || !Array.isArray(readonly) || [...writable, ...readonly].some((key) => typeof key !== "string")) return null;
  return [...(own as string[]), ...writable, ...readonly];
}

/** A landed transaction's inner instructions by its own accounts; null — not landed, failed, or not readable. Pure. */
export function landedInnerOf(landed: LandedTransaction): readonly InnerInstruction[] | null {
  if (!landed?.meta || landed.meta.err) return null;
  const accounts = landedAccountsOf(landed);
  return accounts ? innerOf(landed.meta.innerInstructions, accounts) : null;
}

/**
 * Inner instructions as programs and data, in either form a node gives (`RpcInstruction`): a program named by its
 * address, or by its index among `accounts` — all of the transaction's. An instruction the node decoded for a program
 * it knows carries no data and no event of the order program: it is passed by. Anything else unreadable — null.
 */
export function innerOf(groups: RpcInner | null | undefined, accounts: readonly string[]): readonly InnerInstruction[] | null {
  if (!Array.isArray(groups)) return null;
  const out: InnerInstruction[] = [];
  for (const group of groups) {
    for (const instruction of group?.instructions ?? []) {
      const program = typeof instruction?.programId === "string" ? instruction.programId : typeof instruction?.programIdIndex === "number" ? accounts[instruction.programIdIndex] : undefined;
      if (!program) return null;
      if (instruction.data === undefined && instruction.parsed !== undefined) continue;
      if (typeof instruction.data !== "string") return null;
      try {
        out.push({ program, data: Uint8Array.from(base58.encode(instruction.data)) });
      } catch {
        return null;
      }
    }
  }
  return out;
}

/** The mainnet node of the deployment (`lib/solana/rpc.ts`), or one a test hands in. */
export function equitiesRpc(url: string = resolveEndpoint("mainnet"), fetchImpl: typeof fetch = fetch): EquitiesRpc {
  return {
    accounts: async (addresses) => (await rpcCall<{ value: RpcAccount[] }>(url, "getMultipleAccounts", [addresses, { encoding: "base64", commitment: "confirmed" }], fetchImpl)).value,
    simulate: async (wireBase64, addresses) => {
      const result = await rpcCall<{ value: { err: unknown; accounts: RpcAccount[] | null; innerInstructions?: RpcInner | null } }>(
        url,
        "simulateTransaction",
        [wireBase64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: false, commitment: "confirmed", innerInstructions: true, accounts: { encoding: "base64", addresses } }],
        fetchImpl,
      );
      return { err: result.value.err ?? null, accounts: result.value.accounts, inner: result.value.innerInstructions ?? null };
    },
    signature: async (signature) => {
      const result = await rpcCall<{ value: (Readonly<{ err: unknown; confirmationStatus?: string }> | null)[] }>(url, "getSignatureStatuses", [[signature], { searchTransactionHistory: true }], fetchImpl);
      const status = result.value[0];
      if (!status) return "unseen";
      if (status.err) return "failed";
      return status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized" ? "landed" : "unseen";
    },
    blockhashValid: async (blockhash) => (await rpcCall<{ value: boolean }>(url, "isBlockhashValid", [blockhash, { commitment: "processed" }], fetchImpl)).value === true,
    slot: async () => rpcCall<number>(url, "getSlot", [{ commitment: "confirmed" }], fetchImpl),
    landedInner: async (signature) =>
      landedInnerOf(await rpcCall<LandedTransaction>(url, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }], fetchImpl)),
    history: async (address) =>
      (await rpcCall<Readonly<{ signature: string; err: unknown }>[]>(url, "getSignaturesForAddress", [address, { limit: 20, commitment: "confirmed" }], fetchImpl)).map((entry) => ({ signature: entry.signature, failed: Boolean(entry.err) })),
    send: async (wireBase64) => rpcCall<string>(url, "sendTransaction", [wireBase64, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 0 }], fetchImpl),
  };
}

const stateOf = (account: RpcAccount): AccountState => {
  if (!account) return null;
  const encoded = Array.isArray(account.data) ? account.data[0] : account.data;
  return { owner: account.owner, lamports: BigInt(account.lamports), data: new Uint8Array(Buffer.from(String(encoded ?? ""), "base64")) };
};

export type SimulatedOrder = Readonly<{ ok: true; accounts: readonly AccountBeforeAfter[]; inner: readonly InnerInstruction[] | null }> | Readonly<{ ok: false; reason: string }>;

/** Every account of the message before and after the simulation of these bytes, with its inner instructions. */
export async function simulateEquityOrder(wireBase64: string, staticAccounts: readonly string[], rpc: EquitiesRpc): Promise<SimulatedOrder> {
  const addresses = [...new Set(staticAccounts)].slice(0, MAX_ACCOUNTS);
  if (addresses.length < new Set(staticAccounts).size) return { ok: false, reason: "The transaction holds more accounts than one read covers." };
  try {
    const [before, after] = await Promise.all([rpc.accounts(addresses), rpc.simulate(wireBase64, addresses)]);
    if (after.err !== null) return { ok: false, reason: "The transaction fails in simulation." };
    if (!after.accounts || after.accounts.length !== addresses.length || before.length !== addresses.length) return { ok: false, reason: "The node did not read every account." };
    return {
      ok: true,
      accounts: addresses.map((address, index) => ({ address, pre: stateOf(before[index] ?? null), post: stateOf(after.accounts![index] ?? null) })),
      inner: innerOf(after.inner, staticAccounts),
    };
  } catch {
    return { ok: false, reason: "The node did not answer." };
  }
}
