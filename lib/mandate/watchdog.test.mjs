import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { driveKeyboard, driveKindOf } from "../agent-drive/note.ts";
import { createMemoryGuardStore } from "../guard/store.ts";
import { deliverOutbox } from "../monitoring/deliver.ts";
import { listInbox, outboxOf, preferencesOf } from "../monitoring/store.ts";
import { watchdogGate, watchdogMinute } from "./agent-service.server.ts";
import { AGENT_BOOK, carryIncome, entryKey, writeEntry } from "./book.server.ts";
import { MAINNET_GENESIS, registryAgent } from "./service.server.ts";
import {
  WATCHDOG_BOOTSTRAP_LOOKBACK_MS,
  WATCHDOG_HEARTBEAT_STALE_MS,
  WATCHDOG_OWNER_COOLDOWN_MS,
  assertWatchdogOutboxDelivered,
  confirmWatchdogAlert,
  isPermanentUnreadableTxError,
  isWatchdogHeartbeatStale,
  readWatchdogHeartbeat,
  runAgentWatchdog,
  txMessageSha256,
  txSignedByAgent,
  watchdogAlertKey,
  watchdogCatchupKey,
  watchdogCursorKey,
  watchdogOwnerWindowKey,
} from "./watchdog.server.ts";

const BLOCKHASH = "11111111111111111111111111111111";
const NOW = Date.parse("2026-11-30T15:00:00.000Z");
const NOW_SEC = Math.floor(NOW / 1000);

const AGENT = Keypair.generate();
const OWNER_A = Keypair.generate().publicKey;
const OWNER_B = Keypair.generate().publicKey;
const OWNER_STOPPED = Keypair.generate().publicKey;
const POLICY_A = Keypair.generate().publicKey;
const POLICY_B = Keypair.generate().publicKey;
const POLICY_STOPPED = Keypair.generate().publicKey;
const STRANGER = Keypair.generate().publicKey;

const GATE = { open: true, network: "mainnet", pool: null, agent: AGENT.publicKey };

function fakeTx(payer, to, lamports = 1_000n) {
  const ix = SystemProgram.transfer({ fromPubkey: payer, toPubkey: to, lamports });
  const message = new TransactionMessage({ payerKey: payer, recentBlockhash: BLOCKHASH, instructions: [ix] }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  return { transaction: tx };
}

function bookEntry(owner, policy, status, trades = []) {
  return {
    v: 1,
    cluster: "mainnet",
    record: {
      owner: owner.toBase58(),
      settings: owner.toBase58(),
      vault: owner.toBase58(),
      policy: policy.toBase58(),
      budget: owner.toBase58(),
      perTrade: "100000000",
      perDay: "500000000",
      expiresAt: String(NOW_SEC + 86_400),
    },
    strategy: "steady",
    said: null,
    receiveMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    status,
    trades,
    createdAt: NOW - 3_600_000,
    updatedAt: NOW - 60_000,
  };
}

function sigOf(tag) {
  return `5${tag}${"K".repeat(86 - tag.length)}`;
}

test("watchdog ignores known journal signatures, message-hash matches, book trades, and human-funded transfers", async () => {
  const store = createMemoryGuardStore();
  const sigBook = sigOf("book1");
  const sigJournal = sigOf("jour1");
  const sigCare = sigOf("care1");
  const sigGrid = sigOf("grid1");
  const sigPro = sigOf("pro1");
  const sigFund = sigOf("fund1");

  await writeEntry(store, bookEntry(OWNER_A, POLICY_A, "working", [{ at: NOW - 10_000, status: "ok", signature: sigBook, spentRaw: "100", receivedRaw: "200", reason: null }]));

  const txCare = fakeTx(AGENT.publicKey, OWNER_A, 100n);
  const txGrid = fakeTx(AGENT.publicKey, OWNER_A, 200n);
  const txPro = fakeTx(AGENT.publicKey, OWNER_A, 300n);
  const txFund = fakeTx(OWNER_A, AGENT.publicKey, 10_000_000n); // Human signs, agent is recipient only

  const journal = store.collection("agentSignatures");
  await journal.set(`solana:mainnet:agent:${NOW}:aaaa:SIGNED`, { v: 1, cluster: "mainnet", signature: sigJournal, messageSha256: "00".repeat(32), outcome: "SIGNED" });
  await journal.set(`care:mainnet:${txMessageSha256(txCare)}:SIGNED`, { v: 1, cluster: "mainnet", messageSha256: txMessageSha256(txCare), outcome: "SIGNED" });
  await journal.set(`grid:mainnet:${txMessageSha256(txGrid)}:SIGNED`, { v: 1, cluster: "mainnet", messageSha256: txMessageSha256(txGrid), outcome: "SIGNED" });
  await journal.set(`pro:mainnet:${txMessageSha256(txPro)}:SIGNED`, { v: 1, cluster: "mainnet", signature: sigPro, messageSha256: txMessageSha256(txPro), outcome: "SIGNED" });

  assert.equal(txSignedByAgent(txCare, AGENT.publicKey), true);
  assert.equal(txSignedByAgent(txFund, AGENT.publicKey), false);

  const txs = new Map([
    [sigCare, txCare],
    [sigGrid, txGrid],
    [sigPro, txPro],
    [sigFund, txFund],
  ]);
  let getTxCalls = 0;
  const connection = {
    getSignaturesForAddress: async () => [
      { signature: sigPro, slot: 6, err: null, memo: null, blockTime: NOW_SEC - 10 },
      { signature: sigFund, slot: 5, err: null, memo: null, blockTime: NOW_SEC - 20 },
      { signature: sigGrid, slot: 4, err: null, memo: null, blockTime: NOW_SEC - 30 },
      { signature: sigCare, slot: 3, err: null, memo: null, blockTime: NOW_SEC - 40 },
      { signature: sigJournal, slot: 2, err: null, memo: null, blockTime: NOW_SEC - 50 },
      { signature: sigBook, slot: 1, err: null, memo: null, blockTime: NOW_SEC - 60 },
    ],
    getTransaction: async (signature) => {
      getTxCalls += 1;
      return txs.get(signature) ?? null;
    },
  };

  const alerts = [];
  const report = await runAgentWatchdog({
    gate: GATE,
    store,
    connection,
    now: () => NOW,
    onAlert: (a) => void alerts.push(a),
    deliver: async () => {},
  });

  assert.deepEqual(report.unknown, []);
  assert.equal(report.ownersNotified, 0);
  assert.equal(report.deferred, false);
  assert.equal(report.ignored, 1, "human funding transfer ignored");
  assert.equal(report.checked, 5);
  assert.equal(getTxCalls, 4, "only unknown-by-signature txs fetched via getTransaction (care, grid, pro, fund)");
  assert.equal(alerts.length, 0);
  const cursor = await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"));
  assert.equal(cursor.lastSignature, sigPro);
});

test("watchdog alerts operator first on out-of-book tx, notifies owners only after confirmation (marking notified after delivery), and enforces per-owner cooldown", async () => {
  const store = createMemoryGuardStore();
  await writeEntry(store, bookEntry(OWNER_A, POLICY_A, "working"));
  await writeEntry(store, bookEntry(OWNER_B, POLICY_B, "paused"));
  await writeEntry(store, bookEntry(OWNER_STOPPED, POLICY_STOPPED, "stopped"));

  const sigRogue = sigOf("rogue1");
  const txRogue = fakeTx(AGENT.publicKey, STRANGER, 5_000_000n);
  const expectedHash = createHash("sha256").update(txRogue.transaction.message.serialize()).digest("hex");

  const telegramSent = [];
  const deliveredRows = [];
  const alerts = [];
  const connection = {
    getSignaturesForAddress: async (_addr, opts) =>
      opts?.until === sigRogue ? [] : [{ signature: sigRogue, slot: 99, err: null, memo: null, blockTime: NOW_SEC - 5 }],
    getTransaction: async (signature) => (signature === sigRogue ? txRogue : null),
  };

  const report = await runAgentWatchdog({
    gate: GATE,
    store,
    connection,
    now: () => NOW,
    env: { TELEGRAM_BOT_TOKEN: "bot-token", RYNTRA_OPERATOR_TELEGRAM_CHAT: "999001" },
    fetch: async (url, init) => {
      telegramSent.push({ url, body: JSON.parse(init.body) });
      return new Response("{\"ok\":true}", { status: 200 });
    },
    onAlert: (a) => void alerts.push(a),
  });

  assert.deepEqual(report.unknown, [sigRogue]);
  assert.equal(report.ownersNotified, 0, "owners are held pending operator confirmation");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].messageSha256, expectedHash);
  assert.equal(alerts[0].status, "pending_operator");
  assert.deepEqual(alerts[0].ownersNotified, []);
  assert.equal(telegramSent.length, 1);
  assert.match(telegramSent[0].body.text, /RYNTRA WATCHDOG/);
  assert.match(telegramSent[0].body.text, /pending operator confirmation/);

  const keptPending = await store.collection(AGENT_BOOK).get(watchdogAlertKey("mainnet", sigRogue));
  assert.equal(keptPending.kind, "watchdog-alert");
  assert.equal(keptPending.status, "pending_operator");
  assert.deepEqual(keptPending.ownersNotified, []);
  assert.equal(keptPending.operatorNotifiedAt, NOW);
  assert.equal((await listInbox(store, OWNER_A.toBase58())).length, 0, "no owner inbox alert before confirmation");
  assert.equal((await listInbox(store, OWNER_B.toBase58())).length, 0);

  /* Failed delivery must NOT mark the alert notified or record ownersNotified. */
  const failedConfirm = await confirmWatchdogAlert({
    gate: GATE,
    store,
    signature: sigRogue,
    confirmedBy: "op-1",
    now: () => NOW + 10_000,
    deliver: async () => {
      throw new Error("telegram unreachable");
    },
  });
  assert.equal(failedConfirm.ok, false);
  assert.equal(failedConfirm.code, "DELIVERY_FAILED");
  const stillPending = await store.collection(AGENT_BOOK).get(watchdogAlertKey("mainnet", sigRogue));
  assert.equal(stillPending.status, "pending_operator", "not marked notified when delivery failed");
  assert.deepEqual(stillPending.ownersNotified, []);

  /* Operator retries confirmation: recovers pending outbox rows, delivers, then marks notified. */
  const confirmed = await confirmWatchdogAlert({
    gate: GATE,
    store,
    signature: sigRogue,
    confirmedBy: "op-1",
    now: () => NOW + 20_000,
    deliver: async (rows) => void deliveredRows.push(...rows),
  });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.alreadyNotified, false);
  assert.equal(confirmed.ownersNotified.length, 2, "working + paused owners notified, stopped owner skipped");
  assert.deepEqual(confirmed.skippedCooldown, []);

  const keptNotified = await store.collection(AGENT_BOOK).get(watchdogAlertKey("mainnet", sigRogue));
  assert.equal(keptNotified.status, "notified");
  assert.equal(keptNotified.confirmedBy, "op-1");
  assert.equal(keptNotified.ownersNotified.length, 2);

  const inboxA = await listInbox(store, OWNER_A.toBase58());
  const inboxB = await listInbox(store, OWNER_B.toBase58());
  const inboxStopped = await listInbox(store, OWNER_STOPPED.toBase58());
  assert.equal(inboxA.length, 1);
  assert.equal(inboxB.length, 1);
  assert.equal(inboxStopped.length, 0);
  assert.equal(inboxA[0].href, `/agent/pulse?p=${POLICY_A.toBase58()}&do=home`);
  assert.equal(driveKindOf(inboxA[0]), "watchdog");
  const kb = driveKeyboard(inboxA[0], { text: inboxA[0].cta, url: `https://ryntra.io${inboxA[0].href}` }, "https://ryntra.io");
  assert.equal(kb.length, 1, "single Stop and withdraw button, never duplicated");
  assert.equal(kb[0][0].text, "Stop and withdraw");
  assert.equal(kb[0][0].url, `https://ryntra.io/agent/pulse?p=${POLICY_A.toBase58()}&do=home`);
  assert.ok(deliveredRows.length >= 2);
  assert.ok((await outboxOf(store).valuesWithPrefix("")).length >= 2);

  /* Second confirmation of the same alert is idempotent. */
  const repeatConfirm = await confirmWatchdogAlert({
    gate: GATE,
    store,
    signature: sigRogue,
    confirmedBy: "op-1",
    now: () => NOW + 30_000,
    deliver: async () => assert.fail("already-notified alert must not redeliver"),
  });
  assert.equal(repeatConfirm.ok, true);
  assert.equal(repeatConfirm.alreadyNotified, true);

  /* A second distinct rogue incident inside the per-owner cooldown window does not spam the same owners again. */
  const sigRogue2 = sigOf("rogue2");
  const txRogue2 = fakeTx(AGENT.publicKey, STRANGER, 6_000_000n);
  const conn2 = {
    getSignaturesForAddress: async () => [{ signature: sigRogue2, slot: 100, err: null, memo: null, blockTime: NOW_SEC - 2 }],
    getTransaction: async () => txRogue2,
  };
  await runAgentWatchdog({ gate: GATE, store, connection: conn2, now: () => NOW + 60_000 });
  let secondDeliverCalls = 0;
  const secondConfirm = await confirmWatchdogAlert({
    gate: GATE,
    store,
    signature: sigRogue2,
    confirmedBy: "op-1",
    now: () => NOW + 120_000,
    cooldownMs: WATCHDOG_OWNER_COOLDOWN_MS,
    deliver: async () => {
      secondDeliverCalls += 1;
    },
  });
  assert.equal(secondConfirm.ok, true);
  assert.deepEqual(secondConfirm.ownersNotified, [], "rate-limited inside cooldown window");
  assert.equal(secondConfirm.skippedCooldown.length, 2);
  assert.equal(secondDeliverCalls, 0);

  /* Repeat pass with reset cursor still never double-alerts operator because incident key is claimed once. */
  await store.collection(AGENT_BOOK).delete(watchdogCursorKey("mainnet"));
  const second = await runAgentWatchdog({
    gate: GATE,
    store,
    connection,
    now: () => NOW + 180_000,
    onAlert: (a) => void alerts.push(a),
  });
  assert.equal(second.ownersNotified, 0);
  assert.equal(alerts.length, 1, "idempotent incident alert");
});

test("watchdog records unreadable v1 transaction as an incident and advances cursor without stalling, and retires persistent RPC misses", async () => {
  assert.equal(isPermanentUnreadableTxError(new Error("Transaction version (1) is not supported by the requesting client")), true);
  assert.equal(isPermanentUnreadableTxError(new Error("socket hang up")), false);

  /* Case 1: v1 transaction throws unsupported-version error -> immediate unreadable incident, cursor advances to sigAfterV1. */
  const storeV1 = createMemoryGuardStore();
  const sigV1 = sigOf("v1tx1");
  const sigAfterV1 = sigOf("after1");
  const txAfterV1 = fakeTx(OWNER_A, AGENT.publicKey);
  const v1Alerts = [];
  const v1Conn = {
    getSignaturesForAddress: async () => [
      { signature: sigAfterV1, slot: 20, err: null, memo: null, blockTime: NOW_SEC - 5 },
      { signature: sigV1, slot: 10, err: null, memo: null, blockTime: NOW_SEC - 10 },
    ],
    getTransaction: async (sig) => {
      if (sig === sigV1) throw new Error("Transaction version (1) is not supported by the requesting client");
      return txAfterV1;
    },
  };
  const v1Report = await runAgentWatchdog({
    gate: GATE,
    store: storeV1,
    connection: v1Conn,
    now: () => NOW,
    onAlert: (a) => void v1Alerts.push(a),
  });
  assert.equal(v1Report.deferred, false, "v1 tx never stalls the cursor");
  assert.deepEqual(v1Report.unreadable, [sigV1]);
  assert.equal(v1Report.ignored, 1, "subsequent tx inspected cleanly");
  assert.equal(v1Alerts.length, 1);
  assert.equal(v1Alerts[0].reason, "unreadable_transaction");
  assert.equal((await storeV1.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"))).lastSignature, sigAfterV1);

  /* Case 2: transient RPC null retries twice, then on the 3rd miss records unreadable incident and advances. */
  const store = createMemoryGuardStore();
  const sigAncient = sigOf("old1");
  const sigMissed = sigOf("miss1");
  const sigNewer = sigOf("new1");
  const txNewer = fakeTx(OWNER_A, AGENT.publicKey);

  const connection = {
    getSignaturesForAddress: async (_addr, opts) => {
      const feed = [
        { signature: sigNewer, slot: 30, err: null, memo: null, blockTime: NOW_SEC - 10 },
        { signature: sigMissed, slot: 20, err: null, memo: null, blockTime: NOW_SEC - 20 },
        { signature: sigAncient, slot: 10, err: null, memo: null, blockTime: NOW_SEC - Math.floor(WATCHDOG_BOOTSTRAP_LOOKBACK_MS / 1000) - 600 },
      ];
      if (!opts?.until) return feed;
      const idx = feed.findIndex((item) => item.signature === opts.until);
      return idx >= 0 ? feed.slice(0, idx) : feed;
    },
    getTransaction: async (sig) => (sig === sigNewer ? txNewer : null),
  };

  const pass1 = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW, missRetryLimit: 3 });
  assert.equal(pass1.ignored, 1, "ancient bootstrap tx skipped");
  assert.equal(pass1.deferred, true, "stopped at transient unreadable tx on attempt 1");
  assert.equal((await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"))).lastSignature, sigAncient);

  const pass2 = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW + 60_000, missRetryLimit: 3 });
  assert.equal(pass2.deferred, true, "retried once more on attempt 2");
  assert.equal((await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"))).lastSignature, sigAncient);

  const pass3 = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW + 120_000, missRetryLimit: 3 });
  assert.equal(pass3.deferred, false, "attempt 3 records unreadable incident and unblocks cursor");
  assert.deepEqual(pass3.unreadable, [sigMissed]);
  assert.equal((await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"))).lastSignature, sigNewer);
});

test("carryIncome refuses requests without matching provenOwner", async () => {
  const store = createMemoryGuardStore();
  const owner = OWNER_A.toBase58();
  const oldPolicy = POLICY_A.toBase58();
  const newPolicy = POLICY_B.toBase58();
  const record = {
    owner,
    settings: owner,
    vault: owner,
    policy: newPolicy,
    budget: owner,
    perTrade: "100000000",
    perDay: "500000000",
    expiresAt: String(NOW_SEC + 86_400),
    incomePolicy: STRANGER.toBase58(),
    incomeHash: "a".repeat(64),
  };
  const connection = { getAccountInfo: async () => null };
  await store.collection(AGENT_BOOK).set(entryKey("devnet", oldPolicy), bookEntry(OWNER_A, POLICY_A, "working"));

  const missing = await carryIncome({ from: oldPolicy, record }, { open: true, network: "devnet", pool: STRANGER, agent: AGENT.publicKey }, { store, connection });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "UNAUTHORIZED");

  const wrong = await carryIncome(
    { from: oldPolicy, record },
    { open: true, network: "devnet", pool: STRANGER, agent: AGENT.publicKey },
    { store, connection, provenOwner: OWNER_B.toBase58() },
  );
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "UNAUTHORIZED");
});

test("watchdog persists catch-up pointer across passes on large bursts without re-reading pages, and never skips a gap", async () => {
  const store = createMemoryGuardStore();
  await writeEntry(store, bookEntry(OWNER_A, POLICY_A, "working"));
  const sigCursor = sigOf("cur0");
  const sigRogue = sigOf("rog2");
  const sigDust1 = sigOf("dst1");
  const sigDust2 = sigOf("dst2");
  const sigDust3 = sigOf("dst3");
  await store.collection(AGENT_BOOK).set(watchdogCursorKey("mainnet"), {
    v: 1,
    kind: "watchdog-cursor",
    cluster: "mainnet",
    agent: AGENT.publicKey.toBase58(),
    lastSignature: sigCursor,
    updatedAt: NOW - 300_000,
  });

  const txDust = fakeTx(STRANGER, AGENT.publicKey);
  const txRogue = fakeTx(AGENT.publicKey, STRANGER);
  const fullFeed = [
    { signature: sigDust3, slot: 50, err: null, memo: null, blockTime: NOW_SEC - 5 },
    { signature: sigDust2, slot: 40, err: null, memo: null, blockTime: NOW_SEC - 10 },
    { signature: sigDust1, slot: 30, err: null, memo: null, blockTime: NOW_SEC - 20 },
    { signature: sigRogue, slot: 20, err: null, memo: null, blockTime: NOW_SEC - 30 },
  ];
  const requestedBefores = [];
  const fetchedTxSigs = [];
  const connection = {
    getSignaturesForAddress: async (_addr, opts) => {
      requestedBefores.push(opts?.before ?? null);
      const start = opts?.before ? fullFeed.findIndex((item) => item.signature === opts.before) + 1 : 0;
      return fullFeed.slice(start, start + (opts?.limit ?? 40));
    },
    getTransaction: async (sig) => {
      fetchedTxSigs.push(sig);
      return sig === sigRogue ? txRogue : txDust;
    },
  };

  /* Pass 1 hits page cap (limit=2, maxPages=1): inspects [sigDust3, sigDust2], persists catch-up pointer, keeps cursor at sigCursor. */
  const pass1 = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW, limit: 2, maxPages: 1 });
  assert.equal(pass1.deferred, true);
  assert.equal((await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"))).lastSignature, sigCursor, "cursor stays put over uninspected gap");
  const catchup = await store.collection(AGENT_BOOK).get(watchdogCatchupKey("mainnet"));
  assert.equal(catchup.kind, "watchdog-catchup");
  assert.equal(catchup.highWaterSignature, sigDust3);
  assert.equal(catchup.resumeBeforeSignature, sigDust2);

  /* Pass 2 (same tight limit=2, maxPages=1) resumes from before=sigDust2 without re-reading sigDust3 or sigDust2! */
  const pass2 = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW + 1_000, limit: 2, maxPages: 1 });
  assert.equal(requestedBefores[1], sigDust2, "pass 2 resumed from persisted catch-up pointer");
  assert.deepEqual(pass2.unknown, [sigRogue]);
  assert.equal(pass2.deferred, true, "exact-full page needs boundary confirmation");

  /* Pass 3 reads empty page below sigRogue -> proves continuity, promotes cursor to highWaterSignature, deletes catch-up pointer. */
  const pass3 = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW + 2_000, limit: 2, maxPages: 1 });
  assert.equal(pass3.deferred, false);
  assert.equal((await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"))).lastSignature, sigDust3);
  assert.equal(await store.collection(AGENT_BOOK).get(watchdogCatchupKey("mainnet")), undefined, "catch-up pointer cleaned up");
  assert.deepEqual(fetchedTxSigs, [sigDust3, sigDust2, sigDust1, sigRogue], "each signature inspected exactly once across all passes");
});

test("confirmed watchdog security alerts bypass quiet hours during outbox delivery", async () => {
  const store = createMemoryGuardStore();
  await writeEntry(store, bookEntry(OWNER_A, POLICY_A, "working"));
  await preferencesOf(store).compareAndSet(`solana:mainnet:${OWNER_A.toBase58()}`, null, {
    version: 1,
    owner: OWNER_A.toBase58(),
    inbox: true,
    telegram: true,
    push: false,
    quietHours: { start: "00:00", end: "23:59", timezone: "UTC" },
    updatedAt: new Date(NOW).toISOString(),
  });
  const sigRogue = sigOf("qhr1");
  const txRogue = fakeTx(AGENT.publicKey, STRANGER);
  const connection = {
    getSignaturesForAddress: async () => [{ signature: sigRogue, slot: 50, err: null, memo: null, blockTime: NOW_SEC - 5 }],
    getTransaction: async () => txRogue,
  };
  await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW });
  assert.equal((await outboxOf(store).valuesWithPrefix("")).length, 0, "unconfirmed incident never wakes users");

  const sent = [];
  const confirmed = await confirmWatchdogAlert({
    gate: GATE,
    store,
    signature: sigRogue,
    confirmedBy: "operator",
    now: () => NOW + 5_000,
    deliver: async (_rows, atMs) => {
      await deliverOutbox(store, atMs, {
        telegram: {
          accountByWallet: async () => "acc_owner_a",
          send: async (chatId, text, keyboard) => {
            sent.push({ chatId, text, keyboard });
            return true;
          },
        },
      });
    },
  });
  assert.equal(confirmed.ok, true);
  assert.equal(sent.length, 0, "no Telegram chat linked yet — outbox stays clean without quiet-hour deferral");
  const rows = await outboxOf(store).valuesWithPrefix("");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "skipped_no_destination", "processed immediately instead of deferred by quiet hours");
});

test("watchdogMinute runs independently of signing key / KMS and writes healthy and failure heartbeats", async () => {
  const base = createMemoryGuardStore();
  const durable = {
    ...base,
    durability: "DURABLE_MULTI_WRITER",
    collection: (...args) => base.collection(...args),
  };

  /* Even with NO signing key configured (and even when trading mandates are emergency-closed), watchdogGate stays open on mainnet. */
  const envNoKey = { RYNTRA_AGENT_MANDATE: "mainnet" };
  const envClosedMandate = { RYNTRA_AGENT_MANDATE: "closed" };
  assert.ok(watchdogGate(envNoKey));
  assert.ok(watchdogGate(envClosedMandate));
  assert.equal(watchdogGate({ RYNTRA_AGENT_MANDATE: "closed", RYNTRA_AGENT_WATCHDOG: "closed" }), null);

  const healthyConn = {
    getGenesisHash: async () => MAINNET_GENESIS,
    getSignaturesForAddress: async () => [],
    getTransaction: async () => null,
  };
  const okAns = await watchdogMinute(envNoKey, { store: durable, connection: healthyConn, now: () => NOW });
  assert.equal(okAns.ran, true);
  const hb = await readWatchdogHeartbeat(durable, "mainnet");
  assert.ok(hb);
  assert.equal(hb.ok, true);
  assert.equal(hb.agent, registryAgent().toBase58());
  assert.equal(isWatchdogHeartbeatStale(hb, NOW + 60_000), false);
  assert.equal(isWatchdogHeartbeatStale(hb, NOW + WATCHDOG_HEARTBEAT_STALE_MS + 1), true);

  /* When RPC fails, watchdogMinute records a failed heartbeat and alerts the operator instead of going silent. */
  const opAlerts = [];
  const failingConn = {
    getGenesisHash: async () => MAINNET_GENESIS,
    getSignaturesForAddress: async () => {
      throw new Error("RPC timeout");
    },
    getTransaction: async () => null,
  };
  const failAns = await watchdogMinute(
    { ...envClosedMandate, TELEGRAM_BOT_TOKEN: "tok", RYNTRA_OPERATOR_TELEGRAM_CHAT: "12345" },
    {
      store: durable,
      connection: failingConn,
      now: () => NOW + 120_000,
      fetch: async (_url, init) => {
        opAlerts.push(JSON.parse(init.body));
        return new Response("{\"ok\":true}", { status: 200 });
      },
    },
  );
  assert.equal(failAns.ran, false);
  assert.equal(failAns.why, "error");
  const failedHb = await readWatchdogHeartbeat(durable, "mainnet");
  assert.equal(failedHb.ok, false);
  assert.match(failedHb.error, /RPC timeout/);
  assert.equal(isWatchdogHeartbeatStale(failedHb, NOW + 120_000), true);
  assert.equal(opAlerts.length, 1);
  assert.match(opAlerts[0].text, /Pass failed on mainnet/);
});

test("confirmWatchdogAlert catches silent deliverOutbox failures and resets nextAttemptAt on immediate operator retry", async () => {
  const store = createMemoryGuardStore();
  await writeEntry(store, bookEntry(OWNER_A, POLICY_A, "working"));

  const sigRogue = sigOf("silentfail");
  const txRogue = fakeTx(AGENT.publicKey, STRANGER, 1_000n);
  await runAgentWatchdog({
    gate: GATE,
    store,
    connection: {
      getSignaturesForAddress: async (_addr, opts) =>
        opts?.until === sigRogue ? [] : [{ signature: sigRogue, slot: 700, err: null, memo: null, blockTime: NOW_SEC - 5 }],
      getTransaction: async (signature) => (signature === sigRogue ? txRogue : null),
    },
    now: () => NOW,
  });

  const accountId = "00000000-0000-4000-8000-000000000001";
  await store.collection("notificationChannels").set(accountId, {
    schema: "ryntra.notification-channel",
    schemaVersion: "1.0.0",
    version: 0,
    accountId,
    telegramId: 555111,
    username: "owner_a",
    connectedAt: new Date(NOW).toISOString(),
  });

  /* Simulate real deliverOutbox behavior where Telegram transport returns false without throwing:
     deliverOutbox sets row state="pending" with nextAttemptAt=+60s and resolves normally. */
  let telegramUp = false;
  const sentMessages = [];
  const realDeliver = async (rows, atMs) => {
    await deliverOutbox(store, atMs, {
      telegram: {
        accountByWallet: async () => accountId,
        chatLocale: async () => "en",
        send: async (chatId, text) => {
          if (!telegramUp) return false;
          sentMessages.push({ chatId, text });
          return true;
        },
      },
    });
    await assertWatchdogOutboxDelivered(store, rows);
  };

  const first = await confirmWatchdogAlert({
    gate: GATE,
    store,
    signature: sigRogue,
    confirmedBy: "tg:1001",
    now: () => NOW + 1_000,
    deliver: realDeliver,
  });
  assert.equal(first.ok, false);
  assert.equal(first.code, "DELIVERY_FAILED");
  assert.equal(sentMessages.length, 0);

  /* Alert stays pending_operator and no 60m owner cooldown is written after transport failure. */
  const afterFail = await store.collection(AGENT_BOOK).get(watchdogAlertKey("mainnet", sigRogue));
  assert.equal(afterFail.status, "pending_operator");
  assert.deepEqual(afterFail.ownersNotified, []);
  assert.equal(await store.collection(AGENT_BOOK).get(watchdogOwnerWindowKey("mainnet", OWNER_A.toBase58())), undefined);

  /* Immediate operator retry only 5s later (well before the 60s transport backoff nextAttemptAt):
     confirmWatchdogAlert resets nextAttemptAt, delivers cleanly, and only then marks notified + cooldown. */
  telegramUp = true;
  const retry = await confirmWatchdogAlert({
    gate: GATE,
    store,
    signature: sigRogue,
    confirmedBy: "tg:1001",
    now: () => NOW + 6_000,
    deliver: realDeliver,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.alreadyNotified, false);
  assert.deepEqual(retry.ownersNotified, [OWNER_A.toBase58()]);
  assert.equal(sentMessages.length, 1);

  const afterOk = await store.collection(AGENT_BOOK).get(watchdogAlertKey("mainnet", sigRogue));
  assert.equal(afterOk.status, "notified");
  assert.ok(await store.collection(AGENT_BOOK).get(watchdogOwnerWindowKey("mainnet", OWNER_A.toBase58())));
});
