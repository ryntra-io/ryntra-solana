/**
 * What a wallet asks of a pari — `POST /api/predictions/pari/action` — read strictly from a body. Raw amounts are
 * strings of digits; moments are unix seconds.
 *
 * - `open` — a new pari and the creator's first stake. `template` is a price (`asset`, `kind`, `threshold`, and `at`, the
 *   round minute whose bar decides; Ryntra's judge by default) or the creator's own event (`question`, `marketEnd`;
 *   the creator judges by default). The rest are the creator's own choices with the program's own defaults: `resolver`,
 *   `launchBy` (`"ryntra"` — Ryntra's judge launches on rent the creator puts aside; `"self"`), `minTotalRaw`, `lpBps`,
 *   `allowlist` (up to eight wallets), `voidGraceSeconds`, `collateral` (any classic SPL coin; USDC when left out).
 * - `commit` — a stake: `vault`, `side`, `amountRaw`;
 * - `launch` — `vault`; `resolve` — `vault`, `side`; `claim`, `refund`, `void` — `vault`.
 */

import { PRICE_RULE_KINDS, type PriceRuleKind } from "../../rule/rule.ts";
import type { BetSide } from "./ix.ts";
import { PARI_KINDS, type PariKind } from "./terms.ts";

export type OpenTemplate =
  | Readonly<{ type: "price"; asset: string; kind: PriceRuleKind; threshold: string; at: number }>
  | Readonly<{ type: "graduated"; asset: string; mint: string; at: number; curve?: string; launchTx?: string }>
  | Readonly<{ type: "event"; question: string; marketEnd: number }>;

export type PariRequest =
  | Readonly<{
      kind: "open";
      owner: string;
      template: OpenTemplate;
      side: BetSide;
      amount: bigint;
      commitEnd: number;
      collateral: string | null;
      resolver: string | null;
      launchBy: "ryntra" | "self" | null;
      minTotal: bigint | null;
      lpBps: number | null;
      allowlist: readonly string[];
      voidGraceSeconds: number | null;
    }>
  | Readonly<{ kind: "commit"; owner: string; vault: string; side: BetSide; amount: bigint }>
  | Readonly<{ kind: "launch"; owner: string; vault: string }>
  | Readonly<{ kind: "resolve"; owner: string; vault: string; side: BetSide }>
  | Readonly<{ kind: "claim" | "refund" | "void"; owner: string; vault: string }>;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const DIGITS = /^\d{1,20}$/;

const address = (v: unknown): string | null => (typeof v === "string" && ADDRESS.test(v) ? v : null);
const signature = (v: unknown): string | null => (typeof v === "string" && SIGNATURE.test(v) ? v : null);
const raw = (v: unknown): bigint | null => (typeof v === "string" && DIGITS.test(v) && BigInt(v) < 1n << 64n ? BigInt(v) : null);
const side = (v: unknown): BetSide | null => (v === "yes" || v === "no" ? v : null);
const seconds = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
const optional = <T>(v: unknown, read: (v: unknown) => T | null): T | null | undefined => (v === undefined || v === null ? null : (read(v) ?? undefined));

function templateOf(value: unknown): OpenTemplate | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const t = value as Record<string, unknown>;
  if (t.type === "price") {
    const kind = PRICE_RULE_KINDS.find((k) => k === t.kind);
    const at = seconds(t.at);
    if (!kind || typeof t.asset !== "string" || typeof t.threshold !== "string" || at === null) return null;
    return { type: "price", asset: t.asset, kind, threshold: t.threshold, at };
  }
  if (t.type === "graduated") {
    const mint = address(t.mint);
    const at = seconds(t.at);
    const curve = optional(t.curve, address);
    const launchTx = optional(t.launchTx, signature);
    if (typeof t.asset !== "string" || mint === null || at === null || curve === undefined || launchTx === undefined) return null;
    return { type: "graduated", asset: t.asset, mint, at, ...(curve ? { curve } : {}), ...(launchTx ? { launchTx } : {}) };
  }
  if (t.type === "event") {
    const marketEnd = seconds(t.marketEnd);
    if (typeof t.question !== "string" || t.question.length > 200 || marketEnd === null) return null;
    return { type: "event", question: t.question, marketEnd };
  }
  return null;
}

/** A request read strictly; null when any part is missing or malformed. */
export function pariRequestOf(value: unknown): PariRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const kind = PARI_KINDS.find((k) => k === v.kind) as PariKind | undefined;
  const owner = address(v.owner);
  if (!kind || !owner) return null;
  if (kind === "open") {
    const template = templateOf(v.template);
    const s = side(v.side);
    const amount = raw(v.amountRaw);
    const commitEnd = seconds(v.commitEnd);
    const collateral = optional(v.collateral, address);
    const resolver = optional(v.resolver, address);
    const launchBy = optional(v.launchBy, (x) => (x === "ryntra" || x === "self" ? x : null));
    const minTotal = optional(v.minTotalRaw, raw);
    const lpBps = optional(v.lpBps, (x) => (typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 10_000 ? x : null));
    const grace = optional(v.voidGraceSeconds, (x) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null));
    const list = v.allowlist === undefined || v.allowlist === null ? [] : Array.isArray(v.allowlist) && v.allowlist.length <= 8 && v.allowlist.every((a) => address(a) !== null) ? (v.allowlist as string[]) : null;
    if (!template || !s || amount === null || commitEnd === null || list === null) return null;
    if (collateral === undefined || resolver === undefined || launchBy === undefined || minTotal === undefined || lpBps === undefined || grace === undefined) return null;
    return { kind, owner, template, side: s, amount, commitEnd, collateral, resolver, launchBy, minTotal, lpBps, allowlist: [...new Set(list)], voidGraceSeconds: grace };
  }
  const vault = address(v.vault);
  if (!vault) return null;
  switch (kind) {
    case "commit": {
      const s = side(v.side);
      const amount = raw(v.amountRaw);
      return s && amount !== null ? { kind, owner, vault, side: s, amount } : null;
    }
    case "resolve": {
      const s = side(v.side);
      return s ? { kind, owner, vault, side: s } : null;
    }
    case "launch":
    case "claim":
    case "refund":
    case "void":
      return { kind, owner, vault };
  }
}
