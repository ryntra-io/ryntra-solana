/**
 * The reads behind the Sunrise gate (`./gate.ts`): every static account of the transaction as the chain
 * holds it now, and as the simulation of these exact bytes leaves it. Raw JSON-RPC, so a version-1 message travels as
 * the bytes Sunrise built — nothing here re-encodes, signs or sends a transaction.
 *
 * `simulateTransaction` runs with `sigVerify: false` (the person has not signed yet) and `replaceRecentBlockhash:
 * false` (the bytes are judged as they are). A node that cannot simulate a version-1 message, or does not answer, is a
 * refusal: the route steps aside and the person trades on the other lanes.
 */

import { resolveEndpoint } from "../../../solana/rpc.ts";
import type { AccountBeforeAfter, AccountState } from "./gate.ts";

const RPC_TIMEOUT_MS = 4_000;
/** A node reads at most this many accounts in one call. */
const MAX_ACCOUNTS = 100;

type RpcAccount = Readonly<{ owner: string; lamports: number; data: readonly [string, string] | string }> | null;

export type SunriseRpc = Readonly<{
  /** Every address as the chain holds it now (`confirmed`). */
  accounts: (addresses: readonly string[]) => Promise<readonly RpcAccount[]>;
  /** The simulation of the wire bytes; the addresses read after it. */
  simulate: (wireBase64: string, addresses: readonly string[]) => Promise<Readonly<{ err: unknown; accounts: readonly RpcAccount[] | null }>>;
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

/** The mainnet node of the deployment (`lib/solana/rpc.ts`), or one a test hands in. */
export function sunriseRpc(url: string = resolveEndpoint("mainnet"), fetchImpl: typeof fetch = fetch): SunriseRpc {
  return {
    accounts: async (addresses) => (await rpcCall<{ value: RpcAccount[] }>(url, "getMultipleAccounts", [addresses, { encoding: "base64", commitment: "confirmed" }], fetchImpl)).value,
    simulate: async (wireBase64, addresses) => {
      const result = await rpcCall<{ value: { err: unknown; accounts: RpcAccount[] | null } }>(
        url,
        "simulateTransaction",
        [wireBase64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: false, commitment: "confirmed", accounts: { encoding: "base64", addresses } }],
        fetchImpl,
      );
      return { err: result.value.err ?? null, accounts: result.value.accounts };
    },
  };
}

const stateOf = (account: RpcAccount): AccountState => {
  if (!account) return null;
  const encoded = Array.isArray(account.data) ? account.data[0] : account.data;
  return { owner: account.owner, lamports: BigInt(account.lamports), data: new Uint8Array(Buffer.from(String(encoded ?? ""), "base64")) };
};

export type SimulatedEffects = Readonly<{ ok: true; accounts: readonly AccountBeforeAfter[] }> | Readonly<{ ok: false; reason: string }>;

/** Every static account before and after the simulation of these bytes; a failed simulation or an unread account refuses. */
export async function simulateSunrise(wireBase64: string, staticAccounts: readonly string[], rpc: SunriseRpc): Promise<SimulatedEffects> {
  const addresses = [...new Set(staticAccounts)].slice(0, MAX_ACCOUNTS);
  if (addresses.length < new Set(staticAccounts).size) return { ok: false, reason: "The transaction holds more accounts than one read covers." };
  try {
    const [before, after] = await Promise.all([rpc.accounts(addresses), rpc.simulate(wireBase64, addresses)]);
    if (after.err !== null) return { ok: false, reason: "The transaction fails in simulation." };
    if (!after.accounts || after.accounts.length !== addresses.length || before.length !== addresses.length) return { ok: false, reason: "The node did not read every account." };
    return { ok: true, accounts: addresses.map((address, index) => ({ address, pre: stateOf(before[index] ?? null), post: stateOf(after.accounts![index] ?? null) })) };
  } catch {
    return { ok: false, reason: "The node did not answer." };
  }
}
