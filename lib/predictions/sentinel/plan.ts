/**
 * The sentinel's round, planned from what the chain holds now — pure, so every case is a test.
 *
 * Each pari of Ryntra's two keys asks for at most one step a round, in this order — people's money first:
 * 1. **rent-back** (judge) — a person's launch rent goes back to the wallet that put it aside: all of it when the pari
 *    can never start or someone else launched it, what is left when the judge launched it. Once.
 * 2. **the fund's own way out** (markets) — `refund-call` when a call did not start, `claim-call` (settling first when
 *    the result is in and no one settled yet), `void-call` and its claim when the judge named no result in time.
 * 3. **settle** and **void** (judge) — a person's pari made ready for its people to claim. Anyone may send either; the
 *    judge pays the fee. People's own claim, refund and void never wait for this: each is a person's own transaction.
 * 4. **resolve** (judge) — the result of a rule whose minute has passed, by `../judge/read.ts`. A judge's word of «no
 *    result» is final: the pari is never asked again and waits for its void.
 *
 * The judge serves the agent's calls and the paris whose creator put the launch's rent aside for it — the condition is
 * the rent itself, whoever made the pari; it spends its own SOL on no other.
 * 5. **launch-pari** (judge) — a person's pari launched at the rent its creator put aside; **launch-call** (markets).
 * 6. **open-call** (markets) — the day's call, once a day, from about 08:00 UTC.
 *
 * A step whose key this server does not have is still planned: it waits in the panel, built and shown, for a person
 * with the right to sign.
 */

import { launchBlock, refundOpen, voidAtOf } from "../pm-amm/bet/math.ts";
import type { BetVaultState } from "../pm-amm/bet/vault.ts";
import type { PariLaunch } from "../pm-amm/bet/view.ts";
import { callDay, OPEN_HOUR_UTC } from "../calls/engine.ts";
import { judgeReads, type Rule } from "../rule/rule.ts";
import { LAUNCH_RENT_LAMPORTS } from "../pm-amm/bet/constants.ts";
import { RENT_RETURN_MIN, rentDue, type PariRole } from "../signer/bounds.ts";

export const STEP_KINDS = ["rent-back", "refund-call", "claim-call", "void-call", "settle", "void", "resolve", "launch-pari", "launch-call", "open-call"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export type Step = Readonly<{
  kind: StepKind;
  role: PariRole;
  /** The pari it acts on; null for the day's opening. */
  vault: string | null;
  /** rent-back: where it goes and how much, lamports. */
  to?: string;
  lamports?: string;
  /** resolve: the rule read; the call's number when it is a call. */
  rule?: Rule;
  n?: number | null;
}>;

export type WorldVault = Readonly<{
  vault: BetVaultState;
  /** The pari's market as the chain holds it; null before the launch. */
  market: Readonly<{ resolved: boolean; endTs: number }> | null;
  /** The rule the judge reads: the call's own, or the one the creation's memo names; null — none Ryntra reads. */
  rule: Rule | null;
  /** The call's number when the pari is one of the agent's calls. */
  n: number | null;
  launchRent: Readonly<{ paidBy: string; lamports: bigint }> | null;
  launch: PariLaunch | null;
  /** The markets key still has a position in it (a call's stake not yet taken back). */
  fundPosition: boolean;
  /** Its launch rent's return is claimed already. */
  rentBack: boolean;
  /** The judge said «no result» of its rule, for good. */
  noResult?: boolean;
}>;

export type World = Readonly<{
  now: number;
  markets: string | null;
  judge: string | null;
  vaults: readonly WorldVault[];
  /** The day's call: none yet, numbered and waiting to open, or open on chain. */
  todayCall: "none" | "pending" | "opened";
}>;

const ORDER: Readonly<Record<StepKind, number>> = Object.fromEntries(STEP_KINDS.map((kind, i) => [kind, i])) as Record<StepKind, number>;

function stepFor(w: WorldVault, world: World): Step | null {
  const v = w.vault;
  const now = world.now;
  const isCall = world.markets !== null && v.authority === world.markets;
  const judged = world.judge !== null && v.resolver === world.judge;
  const open = v.launched && !v.settled && w.market !== null && !w.market.resolved;
  const voidAt = voidAtOf(v);
  const prepaid = w.launchRent !== null && w.launchRent.paidBy === v.authority && w.launchRent.lamports >= BigInt(LAUNCH_RENT_LAMPORTS);

  if (judged && w.launchRent && w.launchRent.lamports >= RENT_RETURN_MIN && !w.rentBack) {
    const due = rentDue({ vault: v, launchRent: w.launchRent, launch: w.launch, rentBack: null }, world.judge as string, now);
    if (due !== null && due > 0n) return { kind: "rent-back", role: "judge", vault: v.address, to: w.launchRent.paidBy, lamports: due.toString() };
  }
  if (isCall && w.fundPosition) {
    if (v.settled || (v.launched && w.market?.resolved)) return { kind: "claim-call", role: "markets", vault: v.address };
    if (refundOpen(v, now)) return { kind: "refund-call", role: "markets", vault: v.address };
    if (open && now >= voidAt) return { kind: "void-call", role: "markets", vault: v.address };
  }
  if (judged && !isCall && prepaid && v.launched && !v.settled && w.market?.resolved) return { kind: "settle", role: "judge", vault: v.address };
  if (judged && !isCall && prepaid && open && now >= voidAt) return { kind: "void", role: "judge", vault: v.address };
  if (judged && (isCall || prepaid) && !w.noResult && open && w.rule && judgeReads(w.rule, v.marketEndTs) && now >= w.rule.at + 60 && now < voidAt && now >= (w.market?.endTs ?? Infinity)) {
    return { kind: "resolve", role: "judge", vault: v.address, rule: w.rule, n: w.n };
  }
  if (!v.launched && launchBlock(v, now) === null) {
    if (judged && !isCall && prepaid) return { kind: "launch-pari", role: "judge", vault: v.address };
    if (isCall) return { kind: "launch-call", role: "markets", vault: v.address };
  }
  return null;
}

/** The round's steps, people's money first. */
export function planRound(world: World): Step[] {
  const steps: Step[] = [];
  for (const w of world.vaults) {
    const step = stepFor(w, world);
    if (step) steps.push(step);
  }
  const day = callDay(world.now);
  const opensAt = Math.floor(world.now / 86_400) * 86_400 + OPEN_HOUR_UTC * 3600;
  if (world.markets && world.todayCall !== "opened" && day && world.now >= opensAt) steps.push({ kind: "open-call", role: "markets", vault: null });
  return steps.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
}
