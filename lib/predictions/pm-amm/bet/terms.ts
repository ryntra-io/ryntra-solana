/**
 * A pari ticket's terms: the plan of its transaction in plain JSON — who, which vault, the action and every figure the
 * byte check holds the bytes to — and the blockhash the bytes were built on. The server seals them when it hands the
 * ticket out (`seal.server.ts`); the send rebuilds the plan from the sealed terms and the vault as the chain holds it
 * then, never from the request, and takes only bytes on that same blockhash: a seal then opens one transaction, and a
 * second send of the same bytes is the same signature, which the network keeps once.
 */

import { canonicalJson } from "../../rule/rule.ts";
import type { PariPlan } from "./build.ts";
import type { BetSide } from "./ix.ts";
import type { BetVaultState } from "./vault.ts";

export type PariTerms =
  | Readonly<{
      kind: "open";
      owner: string;
      collateralMint: string;
      vaultId: string;
      name: string;
      commitSeconds: number;
      marketSeconds: number;
      minTotal: string;
      lpBps: number;
      resolver: string;
      allowlist: readonly string[];
      voidGraceSeconds: number;
      side: BetSide;
      amount: string;
      memo: string | null;
      prepay: Readonly<{ to: string; lamports: string }> | null;
      /** A price pari's deciding minute, unix seconds: its market must end no later. Null — the creator's own event. */
      decidesAt: number | null;
      blockhash: string;
    }>
  | Readonly<{ kind: "commit"; owner: string; vault: string; side: BetSide; amount: string; blockhash: string }>
  | Readonly<{ kind: "launch"; owner: string; vault: string; marketId: string; blockhash: string }>
  | Readonly<{ kind: "resolve"; owner: string; vault: string; side: BetSide; blockhash: string }>
  | Readonly<{ kind: "claim"; owner: string; vault: string; settle: boolean; blockhash: string }>
  | Readonly<{ kind: "refund"; owner: string; vault: string; blockhash: string }>
  | Readonly<{ kind: "void"; owner: string; vault: string; blockhash: string }>;

export const PARI_KINDS = ["open", "commit", "launch", "resolve", "claim", "refund", "void"] as const;
export type PariKind = (typeof PARI_KINDS)[number];

/** New risk: money goes into a pari. The emergency stop holds these, and only these. */
export const PARI_NEW_RISK: readonly PariKind[] = ["open", "commit"];
export const isPariNewRisk = (kind: PariKind): boolean => PARI_NEW_RISK.includes(kind);

/** The terms of a plan built on `blockhash`; `decidesAt` — a price pari's deciding minute (openings only). */
export function termsOf(plan: PariPlan, blockhash: string, decidesAt: number | null = null): PariTerms {
  switch (plan.kind) {
    case "open":
      return {
        kind: "open",
        owner: plan.owner,
        collateralMint: plan.collateralMint,
        vaultId: plan.args.vaultId.toString(),
        name: plan.args.name,
        commitSeconds: plan.args.commitSeconds,
        marketSeconds: plan.args.marketSeconds,
        minTotal: plan.args.minTotal.toString(),
        lpBps: plan.args.lpBps,
        resolver: plan.args.resolver,
        allowlist: [...plan.args.allowlist],
        voidGraceSeconds: plan.args.voidGraceSeconds,
        side: plan.side,
        amount: plan.amount.toString(),
        memo: plan.memo,
        prepay: plan.prepay ? { to: plan.prepay.to, lamports: plan.prepay.lamports.toString() } : null,
        decidesAt,
        blockhash,
      };
    case "commit":
      return { kind: "commit", owner: plan.owner, vault: plan.vault.address, side: plan.side, amount: plan.amount.toString(), blockhash };
    case "launch":
      return { kind: "launch", owner: plan.owner, vault: plan.vault.address, marketId: plan.marketId.toString(), blockhash };
    case "resolve":
      return { kind: "resolve", owner: plan.owner, vault: plan.vault.address, side: plan.side, blockhash };
    case "claim":
      return { kind: "claim", owner: plan.owner, vault: plan.vault.address, settle: plan.settle, blockhash };
    case "refund":
    case "void":
      return { kind: plan.kind, owner: plan.owner, vault: plan.vault.address, blockhash };
  }
}

/**
 * The plan sealed terms stand for, against the vault as the chain holds it now (null for an opening: the vault is not
 * there yet). Null when the terms and the vault do not belong together.
 */
export function planOf(terms: PariTerms, vault: BetVaultState | null): PariPlan | null {
  if (terms.kind === "open") {
    if (vault !== null) return null;
    return {
      kind: "open",
      owner: terms.owner,
      collateralMint: terms.collateralMint,
      args: {
        vaultId: BigInt(terms.vaultId),
        name: terms.name,
        commitSeconds: terms.commitSeconds,
        marketSeconds: terms.marketSeconds,
        minTotal: BigInt(terms.minTotal),
        lpBps: terms.lpBps,
        resolver: terms.resolver,
        allowlist: terms.allowlist,
        voidGraceSeconds: terms.voidGraceSeconds,
      },
      side: terms.side,
      amount: BigInt(terms.amount),
      memo: terms.memo,
      prepay: terms.prepay ? { to: terms.prepay.to, lamports: BigInt(terms.prepay.lamports) } : null,
    };
  }
  if (!vault || vault.address !== terms.vault) return null;
  switch (terms.kind) {
    case "commit":
      return { kind: "commit", owner: terms.owner, vault, side: terms.side, amount: BigInt(terms.amount) };
    case "launch":
      return { kind: "launch", owner: terms.owner, vault, marketId: BigInt(terms.marketId) };
    case "resolve":
      return { kind: "resolve", owner: terms.owner, vault, side: terms.side };
    case "claim":
      return { kind: "claim", owner: terms.owner, vault, settle: terms.settle };
    case "refund":
    case "void":
      return { kind: terms.kind, owner: terms.owner, vault };
  }
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BLOCKHASH = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DIGITS = /^\d{1,20}$/;
const isAddress = (v: unknown): v is string => typeof v === "string" && ADDRESS.test(v);
const isDigits = (v: unknown): v is string => typeof v === "string" && DIGITS.test(v) && BigInt(v) < 1n << 64n;
const isSide = (v: unknown): v is BetSide => v === "yes" || v === "no";
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const keysAre = (v: Record<string, unknown>, names: readonly string[]) => Object.keys(v).sort().join(",") === [...names].sort().join(",");

/** Terms read strictly — the shape `termsOf` writes and nothing else; null otherwise. */
export function readPariTerms(value: unknown): PariTerms | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!isAddress(v.owner) || typeof v.blockhash !== "string" || !BLOCKHASH.test(v.blockhash)) return null;
  switch (v.kind) {
    case "open": {
      const prepay = v.prepay as Record<string, unknown> | null | undefined;
      const prepayOk = prepay === null || (typeof prepay === "object" && prepay !== undefined && !Array.isArray(prepay) && keysAre(prepay, ["to", "lamports"]) && isAddress(prepay.to) && isDigits(prepay.lamports));
      const names = ["kind", "owner", "collateralMint", "vaultId", "name", "commitSeconds", "marketSeconds", "minTotal", "lpBps", "resolver", "allowlist", "voidGraceSeconds", "side", "amount", "memo", "prepay", "decidesAt", "blockhash"];
      if (!keysAre(v, names) || !isAddress(v.collateralMint) || !isDigits(v.vaultId) || typeof v.name !== "string" || !isInt(v.commitSeconds) || !isInt(v.marketSeconds)) return null;
      if (!isDigits(v.minTotal) || !isInt(v.lpBps) || !isAddress(v.resolver) || !Array.isArray(v.allowlist) || !v.allowlist.every(isAddress) || !isInt(v.voidGraceSeconds)) return null;
      if (!isSide(v.side) || !isDigits(v.amount) || !(v.memo === null || typeof v.memo === "string") || !prepayOk || !(v.decidesAt === null || isInt(v.decidesAt))) return null;
      return v as unknown as PariTerms;
    }
    case "commit":
      return keysAre(v, ["kind", "owner", "vault", "side", "amount", "blockhash"]) && isAddress(v.vault) && isSide(v.side) && isDigits(v.amount) ? (v as unknown as PariTerms) : null;
    case "launch":
      return keysAre(v, ["kind", "owner", "vault", "marketId", "blockhash"]) && isAddress(v.vault) && isDigits(v.marketId) ? (v as unknown as PariTerms) : null;
    case "resolve":
      return keysAre(v, ["kind", "owner", "vault", "side", "blockhash"]) && isAddress(v.vault) && isSide(v.side) ? (v as unknown as PariTerms) : null;
    case "claim":
      return keysAre(v, ["kind", "owner", "vault", "settle", "blockhash"]) && isAddress(v.vault) && typeof v.settle === "boolean" ? (v as unknown as PariTerms) : null;
    case "refund":
    case "void":
      return keysAre(v, ["kind", "owner", "vault", "blockhash"]) && isAddress(v.vault) ? (v as unknown as PariTerms) : null;
    default:
      return null;
  }
}

/** The terms' one text: what the seal is taken over. */
export const canonicalPariTerms = (terms: PariTerms): string => canonicalJson(terms);
