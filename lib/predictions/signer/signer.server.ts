/**
 * The signer of Ryntra's two pari keys — `markets` and `judge` — over the same key adapters Launch uses
 * (`lib/launch/signer/gcp-kms.server.ts`: the key never leaves KMS). Every signature goes the same way:
 *
 * 1. the message is read from its own bytes (`./view.ts`): a legacy or v0 message with every account in it;
 * 2. the facts are read by the signer itself — the paris the message names, as the chain holds them now, and what the
 *    role has signed today from its own journal — never taken from the caller;
 * 3. the bounds (`./bounds.ts`) judge the message against the facts and the day's ceilings of our own wallet: anything
 *    else is refused with its reason, and the key is never asked;
 * 4. a rent's return claims its pari's marker first, once (`claimRent`): a second return of the same rent is refused
 *    even when two instances ask at once. The marker keeps the message's blockhash and the height after which it is
 *    gone, so the marker is let go only once that transaction can certainly never land;
 * 5. the signature is verified against the role's public address before it is given back;
 * 6. the journal keeps the row — what was signed, its cost, the message's hash, the signature. No row, no signature.
 *
 * No exit of a person passes through here: a person's claim, refund and void are their own transactions, signed by
 * their own wallet, and nothing of this signer — no ceiling, no journal, no queue — stands in their way.
 */

import { createHash } from "node:crypto";

import { PublicKey } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import { ed25519Valid } from "../../solana/limits/trigger-tx.ts";
import type { KeySigner } from "../../launch/signer/signer.server.ts";
import { readRentMemo } from "../judge/memo.ts";
import { readResolveBetVault } from "../pm-amm/bet/ix.ts";
import { MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID } from "../pm-amm/constants.ts";
import { DAY_CEILINGS, judgeFor, namedVaults, NO_COST, TEMPORARY_REFUSALS, type Ceilings, type DayCost, type PariRole, type VaultFacts } from "./bounds.ts";
import { pariMessageView, type PariMessageView } from "./view.ts";

/** A journal row: public data only — never a key, never a credential. Amounts as decimal strings. */
export type PariSignatureRow = Readonly<{
  v: 1;
  cluster: string;
  role: PariRole;
  /** `panel` — signed by a person with the right in their own wallet, checked by the same bounds. */
  mode: KeySigner["mode"] | "panel";
  signer: string;
  keyRef: string | null;
  /** The UTC day it counts against: `YYYY-MM-DD`. */
  day: string;
  /** The paris the message names. */
  vaults: readonly string[];
  messageSha256: string;
  signature: string | null;
  outcome: "SIGNED" | "REFUSED";
  reason: string | null;
  /** The pari whose launch rent the message returns; absent — none. */
  rentOf?: string | null;
  cost: Readonly<{ usdc: string; lamports: string; launches: number; transactions: number }>;
  at: string;
}>;

/** What a rent marker holds of the transaction it was claimed for: its blockhash and the last height it may land at. */
export type RentHold = Readonly<{ blockhash: string; lastValidBlockHeight: number }>;

/** A rent's return as the ledger holds it: being signed (`signature` null) or signed; `landed` — final, never read again. */
export type RentBack = Readonly<{ signature: string | null; landed?: boolean }>;

/** A return of a rent the role signed, as its journal keeps it. */
export type RentSigned = Readonly<{ signature: string; at: string }>;

/** The signatures of a pari's creation and launch, kept when the sentinel first read them; read whole when its history is too long to page. */
export type KeptSignatures = Readonly<{ created?: string | null; launched?: string | null }>;

/** What the signer keeps: its journal, its day's count and the rent markers. A store-backed one is `./journal.server.ts`. */
export type PariLedger = Readonly<{
  /** Keeps a row; throws when it cannot — and then the signature is not given back. */
  write(row: PariSignatureRow): Promise<void>;
  /** What the role signed on that UTC day. */
  spent(cluster: string, role: PariRole, day: string): Promise<DayCost>;
  /** The rent's return of a pari, once: false — it was claimed already. */
  claimRent(cluster: string, vault: string, messageSha256: string, hold: RentHold): Promise<boolean>;
  /**
   * The return signed: its signature is kept beside the claim of the same message. Throws when the marker is not that
   * message's any more.
   */
  keepRent(cluster: string, vault: string, messageSha256: string, signature: string): Promise<void>;
  /** The return of that message landed: its marker is final and is never let go. */
  landRent(cluster: string, vault: string, messageSha256: string): Promise<void>;
  /**
   * The return of that message can certainly never land (its blockhash is gone, or it failed), or it was not signed:
   * its claim is let go — only while the marker is still that message's and has not landed.
   */
  releaseRent(cluster: string, vault: string, messageSha256: string): Promise<void>;
  rentBack(cluster: string, vault: string): Promise<RentBack | null>;
  /** Every return of a pari's rent the judge signed, from the journal. */
  rentSignatures(cluster: string, vault: string): Promise<readonly RentSigned[]>;
}>;

/**
 * What the chain holds of the paris a message names; the signer adds the rent markers from its ledger. `rentOf` — the
 * pari whose rent the message returns: its `rentOnChain` says whether the judge returned it already — its own signed
 * returns (`rentSigned`) read back, and its history on chain — answered by `untilMs` or not at all.
 */
export type ChainFacts = (
  vaults: readonly string[],
  need?: Readonly<{ rentOf?: string | null; resolveOf?: string | null; judge?: string | null; rentSigned?: readonly RentSigned[]; untilMs?: number; kept?: KeptSignatures | null }>,
) => Promise<ReadonlyMap<string, Omit<VaultFacts, "rentBack">>>;

/**
 * What the caller knows of the message's blockhash — the last block height it may land at (`getLatestBlockhash`) —
 * and by when, ms, its facts must be read.
 */
export type SignContext = Readonly<{ lastValidBlockHeight?: number; untilMs?: number }>;

export class PariRefused extends Error {
  readonly role: PariRole;
  readonly reason: string;
  /** The refusal stands only until the chain or the key can be read: a failed read, not the message's fault. */
  readonly temporary: boolean;
  constructor(role: PariRole, reason: string, temporary = false) {
    super(`The ${role} key refuses to sign: ${reason}.`);
    this.name = "PariRefused";
    this.role = role;
    this.reason = reason;
    this.temporary = temporary;
  }
}

export type PariSigner = Readonly<{
  role: PariRole;
  mode: KeySigner["mode"];
  address: string;
  publicKey: PublicKey;
  keyRef: string | null;
  /**
   * The signature over a message once the bounds allow it and the journal kept it; throws `PariRefused` otherwise. A
   * rent's return needs `lastValidBlockHeight` of its blockhash: without it the marker could not be let go safely.
   */
  signMessage(message: Uint8Array, context?: SignContext): Promise<Uint8Array>;
}>;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const base58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes);
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200);
export const utcDay = (date: Date) => date.toISOString().slice(0, 10);

const costText = (cost: DayCost) => ({ usdc: cost.usdc.toString(), lamports: cost.lamports.toString(), launches: cost.launches, transactions: cost.transactions });

/** The pari whose rent a message returns, by its rent memo; null — none. */
function rentVaultOf(view: PariMessageView): string | null {
  for (const ix of view.instructions) {
    if (ix.programId !== MEMO_PROGRAM_ID) continue;
    const vault = readRentMemo(new TextDecoder().decode(ix.data));
    if (vault) return vault;
  }
  return null;
}

/** The pari whose result a message names (`resolve_bet_vault`); null — none. */
function resolveVaultOf(view: PariMessageView): string | null {
  for (const ix of view.instructions) {
    if (ix.programId !== PM_AMM_PROGRAM_ID) continue;
    if (readResolveBetVault(ix.data) !== null && ix.keys[1]) return ix.keys[1].pubkey;
  }
  return null;
}

export function pariSigner(
  key: KeySigner,
  options: Readonly<{
    role: PariRole;
    address: string;
    /** The judge's address the markets key names as resolver; null — the markets key judges its own calls. */
    judge: string | null;
    /** The markets key's address: the judge names its calls' results without a rent put aside. */
    markets?: string | null;
    cluster: string;
    chain: ChainFacts;
    ledger: PariLedger;
    /** The kept signatures of a pari's creation and launch; none by default. */
    kept?: (vault: string) => Promise<KeptSignatures | null>;
    ceilings?: Ceilings;
    now?: () => Date;
  }>,
): PariSigner {
  const publicKey = new PublicKey(options.address);
  const now = options.now ?? (() => new Date());
  const ceilings = options.ceilings ?? DAY_CEILINGS[options.role];
  const bounds = judgeFor(options.role);

  const row = (at: Date, fields: Pick<PariSignatureRow, "vaults" | "messageSha256" | "signature" | "outcome" | "reason"> & { cost: DayCost }): PariSignatureRow => ({
    v: 1,
    cluster: options.cluster,
    role: options.role,
    mode: key.mode,
    signer: options.address,
    keyRef: key.keyRef,
    day: utcDay(at),
    ...fields,
    cost: costText(fields.cost),
    at: at.toISOString(),
  });

  return {
    role: options.role,
    mode: key.mode,
    address: options.address,
    publicKey,
    keyRef: key.keyRef,
    async signMessage(message, context = {}) {
      const at = now();
      const messageSha256 = sha256(message);
      let vaults: readonly string[] = [];
      const refuse = async (reason: string, temporary = false): Promise<never> => {
        await options.ledger.write(row(at, { vaults, messageSha256, signature: null, outcome: "REFUSED", reason, cost: NO_COST })).catch(() => undefined);
        throw new PariRefused(options.role, reason, temporary);
      };

      let view: PariMessageView;
      try {
        view = pariMessageView(message);
      } catch (error) {
        return refuse(`not a transaction message (${reasonOf(error)})`);
      }
      vaults = namedVaults(view);
      const rentVault = rentVaultOf(view);
      const resolveVault = resolveVaultOf(view);
      const lastValidBlockHeight = context.lastValidBlockHeight;
      if (rentVault && !(typeof lastValidBlockHeight === "number" && Number.isSafeInteger(lastValidBlockHeight) && lastValidBlockHeight > 0)) {
        return refuse("a rent's return needs the last block height of its blockhash");
      }

      let facts: Map<string, VaultFacts>;
      let spent: DayCost;
      try {
        const rentSigned = rentVault ? await options.ledger.rentSignatures(options.cluster, rentVault) : [];
        const keptTarget = rentVault ?? resolveVault;
        const kept = keptTarget && options.kept ? await options.kept(keptTarget).catch(() => null) : null;
        const need = { rentOf: rentVault, resolveOf: resolveVault, judge: options.address, rentSigned, kept, ...(context.untilMs ? { untilMs: context.untilMs } : {}) };
        const [chain, day] = await Promise.all([options.chain(vaults, need), options.ledger.spent(options.cluster, options.role, utcDay(at))]);
        facts = new Map();
        for (const vault of vaults) facts.set(vault, factsWith(chain.get(vault), await options.ledger.rentBack(options.cluster, vault)));
        spent = day;
      } catch (error) {
        return refuse(`the facts could not be read (${reasonOf(error)})`, true);
      }

      const judged = bounds(view, { self: options.address, judge: options.judge, markets: options.markets ?? null, vaults: facts, spent, ceilings, now: Math.floor(at.getTime() / 1000) });
      if (judged.refusal) return refuse(judged.refusal, TEMPORARY_REFUSALS.has(judged.refusal));

      const hold = { blockhash: view.blockhash, lastValidBlockHeight: lastValidBlockHeight ?? 0 };
      if (rentVault && !(await options.ledger.claimRent(options.cluster, rentVault, messageSha256, hold).catch(() => false))) return refuse("that pari's rent went back already");
      const letGo = async () => {
        if (rentVault) await options.ledger.releaseRent(options.cluster, rentVault, messageSha256).catch(() => undefined);
      };

      let signature: Uint8Array;
      try {
        signature = await key.sign(message);
      } catch (error) {
        await letGo();
        return refuse(`the ${key.mode} key did not sign (${reasonOf(error)})`, true);
      }
      if (signature.length !== 64 || !ed25519Valid(message, signature, publicKey)) {
        await letGo();
        return refuse(`the ${key.mode} key's signature is not ${options.address}'s`);
      }
      try {
        await options.ledger.write({ ...row(at, { vaults, messageSha256, signature: base58(signature), outcome: "SIGNED", reason: null, cost: judged.cost }), ...(rentVault ? { rentOf: rentVault } : {}) });
        if (rentVault) await options.ledger.keepRent(options.cluster, rentVault, messageSha256, base58(signature));
      } catch (error) {
        await letGo();
        throw new PariRefused(options.role, `the journal did not keep the row (${reasonOf(error)})`);
      }
      return Uint8Array.from(signature);
    },
  };
}

/** A vault's facts for the bounds: what the chain holds of it and its rent marker. */
export function factsWith(read: Omit<VaultFacts, "rentBack"> | undefined, rentBack: RentBack | null): VaultFacts {
  return {
    vault: read?.vault ?? null,
    launchRent: read?.launchRent ?? null,
    launch: read?.launch ?? null,
    rule: read?.rule ?? null,
    graduation: read?.graduation ?? null,
    rentOnChain: read?.rentOnChain ?? null,
    rentBack,
  };
}

/** A memory ledger — for tests and the fork run. */
export function memoryLedger(): PariLedger & { rows: PariSignatureRow[] } {
  const rows: PariSignatureRow[] = [];
  const rents = new Map<string, { sha: string; signature: string | null; landed?: boolean }>();
  const mine = (cluster: string, vault: string, sha: string) => {
    const held = rents.get(`${cluster}:${vault}`);
    return held && held.sha === sha ? held : null;
  };
  return {
    rows,
    async write(row) {
      rows.push(row);
    },
    async spent(cluster, role, day) {
      return sumCost(rows.filter((row) => row.cluster === cluster && row.role === role && row.day === day));
    },
    async claimRent(cluster, vault, messageSha256) {
      const key = `${cluster}:${vault}`;
      if (rents.has(key)) return false;
      rents.set(key, { sha: messageSha256, signature: null });
      return true;
    },
    async keepRent(cluster, vault, messageSha256, signature) {
      const held = mine(cluster, vault, messageSha256);
      if (!held) throw new Error("the rent's marker is not this message's");
      rents.set(`${cluster}:${vault}`, { ...held, signature });
    },
    async landRent(cluster, vault, messageSha256) {
      const held = mine(cluster, vault, messageSha256);
      if (held) rents.set(`${cluster}:${vault}`, { ...held, landed: true });
    },
    async releaseRent(cluster, vault, messageSha256) {
      const held = mine(cluster, vault, messageSha256);
      if (held && !held.landed) rents.delete(`${cluster}:${vault}`);
    },
    async rentBack(cluster, vault) {
      const held = rents.get(`${cluster}:${vault}`);
      return held ? { signature: held.signature, ...(held.landed ? { landed: true } : {}) } : null;
    },
    async rentSignatures(cluster, vault) {
      return rows.filter((row) => row.cluster === cluster && row.outcome === "SIGNED" && row.rentOf === vault && row.signature).map((row) => ({ signature: row.signature as string, at: row.at }));
    },
  };
}

/** The sum of signed rows' cost (exported for the store ledger). */
export function sumCost(rows: readonly PariSignatureRow[]): DayCost {
  return rows
    .filter((row) => row.outcome === "SIGNED")
    .reduce<DayCost>(
      (sum, row) => ({
        usdc: sum.usdc + BigInt(row.cost.usdc),
        lamports: sum.lamports + BigInt(row.cost.lamports),
        launches: sum.launches + row.cost.launches,
        transactions: sum.transactions + row.cost.transactions,
      }),
      NO_COST,
    );
}
