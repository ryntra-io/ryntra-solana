/**
 * The sentinel as a step of the minute cron (`app/api/cron/futures-brief`), beside the brief's warm-up, with its own
 * deadline. Nothing is read when no pari role is set up here; a role is set up by its address in the server's
 * environment (`../signer/keys.server.ts`) and signs only with its KMS key; without the key its steps wait in the panel.
 */

import { getGuardRuntime } from "../../guard/runtime.ts";
import { storeSupportsConcurrentInstances } from "../../guard/store.ts";
import { pmAmmConnection } from "../pm-amm/chain.server.ts";
import { PARI_ROLES, type PariRole } from "../signer/bounds.ts";
import { liveChainFacts } from "../signer/chain.server.ts";
import { storeLedger } from "../signer/journal.server.ts";
import { pariAddress, pariKey, pariSignerClosed } from "../signer/keys.server.ts";
import { pariSigner, type PariSigner } from "../signer/signer.server.ts";
import { CALLS_CLUSTER } from "../calls/record.server.ts";
import { keptSignatures, sentinelRound } from "./run.server.ts";

export async function pariSentinelStep(deadlineMs: number, env: Readonly<Record<string, string | undefined>> = process.env) {
  const markets = pariAddress("markets", env);
  const judge = pariAddress("judge", env);
  if (!markets && !judge) return { ran: false, reason: "no pari role here" };
  const store = getGuardRuntime().store;
  if (!storeSupportsConcurrentInstances(store)) return { ran: false, reason: "the store is not shared" };
  const connection = pmAmmConnection();
  const signers: Partial<Record<PariRole, PariSigner>> = {};
  if (!pariSignerClosed(env)) {
    for (const role of PARI_ROLES) {
      const key = pariKey(role, env);
      if (!key) continue;
      signers[role] = pariSigner(key.key, { role, address: key.address, judge, markets, cluster: CALLS_CLUSTER, chain: liveChainFacts(connection), ledger: storeLedger(() => store), kept: keptSignatures(store) });
    }
  }
  const round = await sentinelRound({ store, connection, markets, judge, signers }, deadlineMs);
  return { ran: round.ran, planned: round.planned.length, steps: round.steps, ...(round.reason ? { reason: round.reason } : {}) };
}
