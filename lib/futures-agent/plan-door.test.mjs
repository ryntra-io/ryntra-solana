// Run from repo root: node --test lib/futures-agent/plan-door.test.mjs
//
// «Trade from the day's plan» is set by her proven wallet for her own agent only: another wallet, a stranger's site, a
// risk of nothing or a finished agent are refused; what is kept is what she asked.
import assert from "node:assert/strict";
import test from "node:test";

import { PublicKey } from "@solana/web3.js";

import { createMemoryGuardStore } from "../guard/store.ts";
import { futuresAccountsOf } from "./accounts.ts";
import { answerPlanMode } from "./plan-door.server.ts";
import { newRecord, readRecord, recordKey } from "./record.ts";

const human = new PublicKey("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
const agentKey = new PublicKey("4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T");
const settings = new PublicKey("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
const accounts = futuresAccountsOf(settings, human, 1n, 60);
const NOW_MS = 1_800_000_000_000;
const terms = { human, agent: agentKey, symbol: "SOL", marginMicro: 50_000_000n, leverage: 3, stopPercent: 5, takePercent: 10, side: "auto", expiresAt: BigInt(NOW_MS / 1000 + 86_400) };
const key = recordKey("mainnet", human.toBase58(), accounts.policy.toBase58());

async function setup(over = {}) {
  const store = createMemoryGuardStore();
  await store.collection("agentMandates").set(key, { ...newRecord({ terms, ...accounts }, NOW_MS), ...over });
  return store;
}
const ask = (body, headers = {}) => new Request("https://ryntra.io/api/agents/futures/plan", { method: "POST", headers: { "content-type": "application/json", origin: "https://ryntra.io", "sec-fetch-site": "same-origin", ...headers }, body: JSON.stringify(body) });
const proven = (address) => async () => ({ ok: true, address });
const body = (plan) => ({ owner: human.toBase58(), policy: accounts.policy.toBase58(), plan });

test("her proven wallet sets her agent to trade from the day's plan, at her risk and her gap", async () => {
  const store = await setup();
  const answer = await answerPlanMode(ask(body({ on: true, riskUsd: 25, gapPercent: 0.5 })), { store: () => store, prove: proven(human.toBase58()) });
  assert.equal(answer.status, 200);
  const kept = readRecord(await store.collection("agentMandates").get(key));
  assert.deepEqual(kept.plan, { on: true, riskUsd: 25, gapPercent: 0.5 });
  /* Off again keeps her gap. */
  await answerPlanMode(ask(body({ on: false, riskUsd: null, gapPercent: 2 })), { store: () => store, prove: proven(human.toBase58()) });
  assert.deepEqual(readRecord(await store.collection("agentMandates").get(key)).plan, { on: false, riskUsd: null, gapPercent: 2 });
});

test("refused: another wallet, another site, a risk of nothing, a gap of nothing, a finished agent", async () => {
  const store = await setup();
  const other = "3Kz9gq2yPAhxTm3DvsVyWUwBQS5bJqzxK4o8eyY3u9pR";
  assert.equal((await answerPlanMode(ask(body({ on: true, riskUsd: 25, gapPercent: 1 })), { store: () => store, prove: proven(other) })).status, 403);
  assert.equal((await answerPlanMode(ask(body({ on: true, riskUsd: 25, gapPercent: 1 }), { origin: "https://evil.example", "sec-fetch-site": "cross-site" }), { store: () => store, prove: proven(human.toBase58()) })).status, 403);
  assert.equal((await answerPlanMode(ask(body({ on: true, riskUsd: 0, gapPercent: 1 })), { store: () => store, prove: proven(human.toBase58()) })).status, 422);
  assert.equal((await answerPlanMode(ask(body({ on: true, riskUsd: null, gapPercent: 1 })), { store: () => store, prove: proven(human.toBase58()) })).status, 422);
  assert.equal((await answerPlanMode(ask(body({ on: false, riskUsd: null, gapPercent: 0 })), { store: () => store, prove: proven(human.toBase58()) })).status, 422);
  assert.equal(readRecord(await store.collection("agentMandates").get(key)).plan, undefined, "nothing written");
  const done = await setup({ status: "done" });
  assert.equal((await answerPlanMode(ask(body({ on: true, riskUsd: 25, gapPercent: 1 })), { store: () => done, prove: proven(human.toBase58()) })).status, 409);
});
