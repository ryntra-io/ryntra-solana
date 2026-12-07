/**
 * The pari keys' ledger in the Guard store (a value in the same column; no DDL):
 * - `pariSignatures` — one row for every signature of the `markets` or `judge` key and every request refused, keyed
 *   `solana:<cluster>:<role>:<UTC day>:<time>:<message hash>:<outcome>`; a day's rows are what the day's ceilings count;
 *   beside them `rentsig:<cluster>:<vault>:<signature>` — each signed return of a pari's rent, written with its row;
 * - `pariSentinel`, keys `rent:<cluster>:<vault>` — a launch rent's return claimed once, with the blockhash of its
 *   message and the last height it may land at, then its signature, then `landed` — final, never let go. A versioned
 *   record: every change is made only while the marker is still the same message's (compare-and-set on its version
 *   and its message hash), so a round that outlived its turn never overwrites or lets go of a newer claim. A claim
 *   let go stays as a `released` record that the next claim takes over.
 *
 * Public data only: addresses, amounts, hashes and signatures — what the chain shows anyway once a transaction lands.
 */

import { withBoundedCasRetry, type GuardStore } from "../../guard/store.ts";
import type { PariRole } from "./bounds.ts";
import { sumCost, type PariLedger, type PariSignatureRow, type RentHold } from "./signer.server.ts";

export const PARI_SIGNATURES = "pariSignatures";
export const PARI_SENTINEL = "pariSentinel";

export type RentMarker = Readonly<{
  version: number;
  vault: string;
  messageSha256: string;
  signature: string | null;
  at: string;
  /** The message's blockhash and the last block height it may land at; absent on a marker that cannot be let go by height. */
  blockhash?: string;
  lastValidBlockHeight?: number;
  /** The return landed: the marker is final. */
  landed?: boolean;
  /** The claim was let go: the marker is no claim, and the next claim takes its place. */
  released?: boolean;
}>;

const rowKey = (row: PariSignatureRow) => `solana:${row.cluster}:${row.role}:${row.day}:${row.at}:${row.messageSha256.slice(0, 16)}:${row.outcome}`;
const rentKey = (cluster: string, vault: string) => `rent:${cluster}:${vault}`;
/** The index of a pari's signed returns: `rentsig:<cluster>:<vault>:<signature>`. */
type RentSignedRow = Readonly<{ signature: string; at: string }>;
const rentSignedKey = (cluster: string, vault: string, signature: string) => `rentsig:${cluster}:${vault}:${signature}`;

export function storeLedger(store: () => GuardStore, log: (line: string) => void = (line) => console.info(line)): PariLedger {
  const rents = () => store().versioned<RentMarker>(PARI_SENTINEL);
  /** Changes the marker of `messageSha256` by `next`, compare-and-set; nothing when it is no longer that message's. */
  const change = async (cluster: string, vault: string, messageSha256: string, next: (held: RentMarker) => RentMarker | null): Promise<boolean> =>
    withBoundedCasRetry(async () => {
      const held = await rents().get(rentKey(cluster, vault));
      if (!held || held.released || held.messageSha256 !== messageSha256) return null;
      const changed = next(held);
      if (!changed) return null;
      return (await rents().compareAndSet(rentKey(cluster, vault), held.version, { ...changed, version: held.version + 1 })) ? true : false;
    }).then((done) => done === true);
  return {
    async write(row) {
      const written = await store().collection<PariSignatureRow>(PARI_SIGNATURES).insertIfAbsent(rowKey(row), row);
      if (!written) throw new Error("the pari journal already has this row");
      /* A signed return of a rent is also indexed by its pari: one small read finds every return of it. */
      if (row.outcome === "SIGNED" && row.rentOf && row.signature) {
        await store().collection<RentSignedRow>(PARI_SIGNATURES).set(rentSignedKey(row.cluster, row.rentOf, row.signature), { signature: row.signature, at: row.at });
      }
      try {
        log(JSON.stringify({ event: "pari.signature", ...row }));
      } catch {
        /* The store holds the row. */
      }
    },
    async spent(cluster, role, day) {
      return sumCost(await store().collection<PariSignatureRow>(PARI_SIGNATURES).valuesWithPrefix(`solana:${cluster}:${role}:${day}:`));
    },
    claimRent: (cluster, vault, messageSha256, hold: RentHold) =>
      withBoundedCasRetry(async () => {
        const held = await rents().get(rentKey(cluster, vault));
        if (held && !held.released) return null;
        const claim: RentMarker = { version: (held?.version ?? 0) + 1, vault, messageSha256, signature: null, at: new Date().toISOString(), blockhash: hold.blockhash, lastValidBlockHeight: hold.lastValidBlockHeight };
        return (await rents().compareAndSet(rentKey(cluster, vault), held?.version ?? null, claim)) ? true : false;
      }).then((done) => done === true),
    async keepRent(cluster, vault, messageSha256, signature) {
      if (!(await change(cluster, vault, messageSha256, (held) => ({ ...held, signature, at: new Date().toISOString() })))) throw new Error("the rent's marker is not this message's");
    },
    async landRent(cluster, vault, messageSha256) {
      await change(cluster, vault, messageSha256, (held) => (held.landed ? null : { ...held, landed: true }));
    },
    async releaseRent(cluster, vault, messageSha256) {
      await change(cluster, vault, messageSha256, (held) => (held.landed ? null : { ...held, released: true }));
    },
    async rentBack(cluster, vault) {
      const held = await rents().get(rentKey(cluster, vault));
      return held && !held.released ? { signature: held.signature, ...(held.landed ? { landed: true } : {}) } : null;
    },
    async rentSignatures(cluster, vault) {
      const rows = await store().collection<RentSignedRow>(PARI_SIGNATURES).valuesWithPrefix(rentSignedKey(cluster, vault, ""));
      return rows.map((row) => ({ signature: row.signature, at: row.at }));
    },
  };
}

/** The journal's rows of a role on a UTC day, oldest first — the panel's and the report's reading. */
export async function readPariSignatures(store: GuardStore, cluster: string, role: PariRole, day: string): Promise<readonly PariSignatureRow[]> {
  const rows = await store.collection<PariSignatureRow>(PARI_SIGNATURES).valuesWithPrefix(`solana:${cluster}:${role}:${day}:`);
  return [...rows].sort((a, b) => a.at.localeCompare(b.at));
}

/** Every rent's return claimed on a network — the sentinel reads back each one's signature, and lets go of one that never landed. */
export async function readRentMarkers(store: GuardStore, cluster: string): Promise<readonly RentMarker[]> {
  return (await store.collection<RentMarker>(PARI_SENTINEL).valuesWithPrefix(`rent:${cluster}:`)).filter((marker) => !marker.released);
}
