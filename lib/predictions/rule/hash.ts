/**
 * A rule's hash: `sha256` of its canonical text (`rule.ts`), 64 lowercase hex digits — what the creation's memo carries
 * and what anyone can recompute from the rule.
 */

import { createHash } from "node:crypto";

import { graduatedRulesFromName, readMemo, rulesFromName, ruleText, type Rule } from "./rule.ts";

export const ruleHash = (rule: Rule): string => createHash("sha256").update(ruleText(rule), "utf8").digest("hex");

/**
 * The rule a vault stands for, read from the chain alone: of the candidates its name (and, for `graduated_by`, its
 * memo's mint and curve) gives around `nearTs` (the market's end), the one whose hash is the one the creation's memo
 * wrote — its minute included. `hash` — the memo's hash, null when the creation wrote none.
 */
export function ruleOnChain(name: string, memo: string | null, nearTs: number): Readonly<{ rule: Rule | null; hash: string | null }> {
  const read = memo === null ? null : readMemo(memo);
  const hash = read && (read.kind === "pari" || read.kind === "call") ? read.hash : null;
  if (hash === null) return { rule: null, hash: null };
  const candidates: readonly Rule[] =
    read?.kind === "pari" && read.mint && read.curve ? graduatedRulesFromName(name, read.mint, read.curve, nearTs) : rulesFromName(name, nearTs);
  return { rule: candidates.find((candidate) => ruleHash(candidate) === hash) ?? null, hash };
}
