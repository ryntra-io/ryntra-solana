/**
 * The shelf's reads of Solana mainnet: the lookup tables a transaction names, the balances it touches, a
 * simulation of its exact bytes without a signature, one send of the person's signed bytes, and the chain's word on a
 * signature. One connection per process on the configured mainnet endpoint. Nothing here signs.
 */

import { AddressLookupTableAccount, Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";

import { resolveEndpoint } from "../../solana/rpc.ts";
import type { Loaded } from "./jupiter/check.ts";
import { tokenAmountOf, tokenHolderOf, type Balances } from "./effects.ts";

let cached: { url: string; connection: Connection } | null = null;
let given: Connection | null = null;

/** Tests put their own reach here; null gives the configured endpoint back. */
export function setShelfConnection(next: Connection | null): void {
  given = next;
}

export function shelfConnection(): Connection {
  if (given) return given;
  const url = resolveEndpoint("mainnet");
  if (!cached || cached.url !== url) cached = { url, connection: new Connection(url, { commitment: "confirmed", disableRetryOnRateLimit: true }) };
  return cached.connection;
}

/** The addresses each lookup table of the message holds, read from the chain; a table that is not there refuses. */
export async function loadedAddresses(tx: VersionedTransaction, connection: Connection = shelfConnection()): Promise<Readonly<{ loaded: Loaded; tables: AddressLookupTableAccount[] }>> {
  const tables: AddressLookupTableAccount[] = [];
  for (const lookup of tx.message.addressTableLookups) {
    const table = (await connection.getAddressLookupTable(lookup.accountKey, { commitment: "confirmed" })).value;
    if (!table) throw new Error("lookup table missing");
    tables.push(table);
  }
  const writable: string[] = [];
  const readonly: string[] = [];
  tx.message.addressTableLookups.forEach((lookup, i) => {
    const addresses = tables[i]!.state.addresses;
    for (const index of lookup.writableIndexes) writable.push(addresses[index]!.toBase58());
    for (const index of lookup.readonlyIndexes) readonly.push(addresses[index]!.toBase58());
  });
  for (const key of [...writable, ...readonly]) if (!key) throw new Error("lookup index out of range");
  return { loaded: { writable, readonly }, tables };
}

export type Watch = Readonly<{ owner: string; pay: string; escrow: string | null }>;

/** The balances a trade touches, now: the person's SOL, the person's account of the pay coin, the order's escrow. */
export async function readBalances(watch: Watch, connection: Connection = shelfConnection()): Promise<Balances> {
  const keys = [watch.owner, watch.pay, ...(watch.escrow ? [watch.escrow] : [])].map((key) => new PublicKey(key));
  const infos = await connection.getMultipleAccountsInfo(keys, "confirmed");
  return {
    sol: BigInt(infos[0]?.lamports ?? 0),
    pay: infos[1] ? tokenAmountOf(infos[1].data) : null,
    escrow: watch.escrow ? (infos[2] ? tokenAmountOf(infos[2].data) : null) : null,
    holder: infos[1] ? tokenHolderOf(infos[1].data) : null,
  };
}

export type Simulation = Readonly<{ error: string | null; logs: readonly string[]; units: number | null; after: Balances }>;

/**
 * The exact bytes run on mainnet now, without a signature (`sigVerify: false`). `replaceBlockhash` only for a replay of
 * old bytes; a ticket's own bytes are simulated with their own blockhash.
 */
export async function simulate(tx: VersionedTransaction, watch: Watch, replaceBlockhash = false, connection: Connection = shelfConnection()): Promise<Simulation> {
  const addresses = [watch.owner, watch.pay, ...(watch.escrow ? [watch.escrow] : [])];
  const answer = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: replaceBlockhash,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses },
  });
  const value = answer.value;
  const accounts = value.accounts ?? [];
  const data = (i: number) => {
    const account = accounts[i];
    return account ? Buffer.from(account.data[0], "base64") : null;
  };
  return {
    error: value.err ? JSON.stringify(value.err) : null,
    logs: value.logs ?? [],
    units: value.unitsConsumed ?? null,
    after: {
      sol: accounts[0] ? BigInt(accounts[0].lamports) : null,
      pay: tokenAmountOf(data(1)),
      escrow: watch.escrow ? tokenAmountOf(data(2)) : null,
      holder: tokenHolderOf(data(1)),
    },
  };
}

export async function blockHeight(connection: Connection = shelfConnection()): Promise<number> {
  return connection.getBlockHeight("confirmed");
}

/**
 * The person's signed bytes, sent once: preflight on, no retries by the endpoint. The caller never sends the same intent
 * again on an unclear answer — it asks the chain for the signature.
 */
export async function sendOnce(wire: Uint8Array, connection: Connection = shelfConnection()): Promise<string> {
  return connection.sendRawTransaction(wire, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 0 });
}

export type ChainWord = "landed" | "failed" | "unknown";

/** The chain's word on a signature: landed, failed (only the network fee spent), or not known yet. */
export async function signatureWord(signature: string, connection: Connection = shelfConnection()): Promise<ChainWord> {
  const status = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
  if (!status) return "unknown";
  if (status.err) return "failed";
  return status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized" ? "landed" : "unknown";
}
