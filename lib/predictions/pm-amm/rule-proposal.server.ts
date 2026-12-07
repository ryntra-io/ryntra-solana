/**
 * The result each ended market's own rule proposes, from the rule's own source: Phoenix's one-minute bars for the day's
 * ladder (`phoenix-rule.ts`), Pyth's archive for the markets on record (`pyth-rule.ts`). Both are read the same way for
 * the pult and for the check of a batch of results, within one overall deadline, so the pult always loads. Reads only.
 */

import { phoenixRuleOf, type PhoenixRuleTerms } from "./phoenix-rule.ts";
import { PHOENIX_SETTLE_SECONDS, phoenixBarUrl, proposePhoenix, type PhoenixBarRead, type PhoenixProposal, type RuleProposal } from "./phoenix-result.ts";
import { pythProposalFor, pythProposalUnread, type PythArchiveDeps } from "./pyth-archive.server.ts";

export type ProposalDeps = PythArchiveDeps &
  Readonly<{
    /** One overall limit for several rules: what has not finished by then says its source did not answer in time. */
    deadlineMs?: number;
  }>;

/** The rule's bar from Phoenix's public market data: one request, no key. */
export async function readPhoenixBar(terms: Pick<PhoenixRuleTerms, "symbol" | "atSeconds">, deps: ProposalDeps = {}): Promise<PhoenixBarRead> {
  try {
    const response = await (deps.fetchImpl ?? fetch)(phoenixBarUrl(terms), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(deps.timeoutMs ?? 8_000), cache: "no-store" });
    if (!response.ok) return { ok: false, why: "unanswered" };
    return { ok: true, body: await response.json() };
  } catch (error) {
    return { ok: false, why: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unanswered" };
  }
}

/** The proposal for a Phoenix rule's terms; before the bar can be final nothing is asked. */
export async function phoenixProposalFor(terms: PhoenixRuleTerms, deps: ProposalDeps = {}): Promise<PhoenixProposal> {
  const nowSeconds = Math.floor((deps.nowMs ?? Date.now()) / 1000);
  if (nowSeconds < terms.atSeconds + PHOENIX_SETTLE_SECONDS) return proposePhoenix(terms, null, nowSeconds);
  return proposePhoenix(terms, await readPhoenixBar(terms, deps), nowSeconds);
}

/** The proposal for a market's rule, from the rule's own source; null for a rule of neither template. */
export async function ruleProposalFor(rule: string, deps: ProposalDeps = {}): Promise<RuleProposal | null> {
  const phoenix = phoenixRuleOf(rule);
  if (phoenix) return phoenixProposalFor(phoenix, deps);
  return pythProposalFor(rule, deps);
}

/** The proposal for a rule whose source did not answer (in time). */
export function ruleProposalUnread(rule: string, why: "timeout" | "unanswered", nowMs = Date.now()): RuleProposal | null {
  const phoenix = phoenixRuleOf(rule);
  if (phoenix) return proposePhoenix(phoenix, { ok: false, why }, Math.max(Math.floor(nowMs / 1000), phoenix.atSeconds + 60));
  return pythProposalUnread(rule, why === "timeout" ? "timeout" : "archive");
}

/** Reads at the same time: the sources' patience, not a limit on the markets. */
const READS_AT_ONCE = 4;

/** One overall limit for the sources in the pult: whatever has not answered by then is named by hand. */
export const PROPOSALS_DEADLINE_MS = 12_000;

/**
 * Proposals for several rules, in their order, within one overall deadline: a rule whose reads have not finished by
 * then gets «did not answer in time», so the pult always loads.
 */
export async function ruleProposals(rules: readonly string[], deps: ProposalDeps = {}): Promise<readonly (RuleProposal | null)[]> {
  const out: (RuleProposal | null | undefined)[] = rules.map(() => undefined);
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < rules.length) {
      const i = next++;
      out[i] = await ruleProposalFor(rules[i]!, deps).catch(() => ruleProposalUnread(rules[i]!, "unanswered", deps.nowMs));
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, deps.deadlineMs ?? PROPOSALS_DEADLINE_MS);
  });
  await Promise.race([Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, rules.length) }, worker)), deadline]);
  stopped = true;
  clearTimeout(timer);
  return out.map((p, i) => (p === undefined ? ruleProposalUnread(rules[i]!, "timeout", deps.nowMs) : p));
}
