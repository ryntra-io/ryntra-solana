import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { driveKeyboard, driveKindOf } from "../agent-drive/note.ts";
import { createMemoryGuardStore } from "../guard/store.ts";
import { deliverOutbox } from "../monitoring/deliver.ts";
import { listInbox, outboxOf, preferencesOf } from "../monitoring/store.ts";
import { AGENT_BOOK, carryIncome, entryKey, writeEntry } from "./book.server.ts";
import {
  WATCHDOG_BOOTSTRAP_LOOKBACK_MS,
  runAgentWatchdog,
  txMessageSha256,
  txSignedByAgent,
  watchdogAlertKey,
  watchdogCursorKey,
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

test("watchdog detects out-of-book agent-signed tx, alerts operator + active owners with Stop and withdraw, and stays idempotent", async () => {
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
    deliver: async (rows) => void deliveredRows.push(...rows),
  });

  assert.deepEqual(report.unknown, [sigRogue]);
  assert.equal(report.ownersNotified, 2, "working + paused owners notified, stopped owner skipped");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].messageSha256, expectedHash);
  assert.equal(telegramSent.length, 1);
  assert.match(telegramSent[0].body.text, /RYNTRA WATCHDOG/);

  const keptAlert = await store.collection(AGENT_BOOK).get(watchdogAlertKey("mainnet", sigRogue));
  assert.equal(keptAlert.kind, "watchdog-alert");
  assert.equal(keptAlert.signature, sigRogue);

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

  /* Repeat pass with reset cursor still never double-notifies because incident + trigger are claimed once. */
  await store.collection(AGENT_BOOK).delete(watchdogCursorKey("mainnet"));
  const second = await runAgentWatchdog({
    gate: GATE,
    store,
    connection,
    now: () => NOW + 60_000,
    onAlert: (a) => void alerts.push(a),
    deliver: async () => {},
  });
  assert.equal(second.ownersNotified, 0);
  assert.equal(alerts.length, 1, "idempotent incident alert");
});

test("watchdog stops advancing cursor on RPC miss and skips ancient history on cold bootstrap", async () => {
  const store = createMemoryGuardStore();
  const sigAncient = sigOf("old1");
  const sigMissed = sigOf("miss1");
  const sigNewer = sigOf("new1");

  const connection = {
    getSignaturesForAddress: async () => [
      { signature: sigNewer, slot: 30, err: null, memo: null, blockTime: NOW_SEC - 10 },
      { signature: sigMissed, slot: 20, err: null, memo: null, blockTime: NOW_SEC - 20 },
      { signature: sigAncient, slot: 10, err: null, memo: null, blockTime: NOW_SEC - Math.floor(WATCHDOG_BOOTSTRAP_LOOKBACK_MS / 1000) - 600 },
    ],
    getTransaction: async () => null,
  };

  const report = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW, deliver: async () => {} });
  assert.equal(report.ignored, 1, "ancient bootstrap tx skipped");
  assert.equal(report.deferred, true, "stopped at unreadable tx");
  const cursor = await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"));
  assert.equal(cursor.lastSignature, sigAncient, "cursor stopped before sigMissed so next tick retries it");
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

test("watchdog paginates backwards past dust-transfer bursts and never skips a gap", async () => {
  const store = createMemoryGuardStore();
  await writeEntry(store, bookEntry(OWNER_A, POLICY_A, "working"));
  const sigCursor = sigOf("cur0");
  const sigRogue = sigOf("rog2");
  const sigDust1 = sigOf("dst1");
  const sigDust2 = sigOf("dst2");
  await store.collection(AGENT_BOOK).set(watchdogCursorKey("mainnet"), {
    v: 1,
    kind: "watchdog-cursor",
    cluster: "mainnet",
    agent: AGENT.publicKey.toBase58(),
    lastSignature: sigCursor,
    updatedAt: NOW - 300_000,
  });

  const txDust1 = fakeTx(STRANGER, AGENT.publicKey);
  const txDust2 = fakeTx(STRANGER, AGENT.publicKey);
  const txRogue = fakeTx(AGENT.publicKey, STRANGER);
  const fullFeed = [
    { signature: sigDust2, slot: 40, err: null, memo: null, blockTime: NOW_SEC - 10 },
    { signature: sigDust1, slot: 30, err: null, memo: null, blockTime: NOW_SEC - 20 },
    { signature: sigRogue, slot: 20, err: null, memo: null, blockTime: NOW_SEC - 30 },
  ];
  const connection = {
    getSignaturesForAddress: async (_addr, opts) => {
      const start = opts?.before ? fullFeed.findIndex((item) => item.signature === opts.before) + 1 : 0;
      return fullFeed.slice(start, start + (opts?.limit ?? 40));
    },
    getTransaction: async (sig) => ({ [sigDust1]: txDust1, [sigDust2]: txDust2, [sigRogue]: txRogue }[sig] ?? null),
  };

  /* If page cap cuts off before reaching cursor, cursor MUST NOT advance past the uninspected gap. */
  const capped = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW, limit: 2, maxPages: 1, deliver: async () => {} });
  assert.equal(capped.deferred, true);
  assert.equal((await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"))).lastSignature, sigCursor, "cursor stays put over uninspected gap");

  /* With enough page room, watchdog paginates back to cursor, catches the hidden rogue tx, and advances cursor cleanly. */
  const full = await runAgentWatchdog({ gate: GATE, store, connection, now: () => NOW + 1_000, limit: 2, maxPages: 4, deliver: async () => {} });
  assert.equal(full.deferred, false);
  assert.deepEqual(full.unknown, [sigRogue]);
  assert.equal(full.ownersNotified, 1);
  assert.equal((await store.collection(AGENT_BOOK).get(watchdogCursorKey("mainnet"))).lastSignature, sigDust2);
});

test("watchdog security alerts bypass quiet hours during outbox delivery", async () => {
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
  const sent = [];
  await runAgentWatchdog({
    gate: GATE,
    store,
    connection,
    now: () => NOW,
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
  assert.equal(sent.length, 0, "no Telegram chat linked yet — outbox stays clean without quiet-hour deferral");
  const rows = await outboxOf(store).valuesWithPrefix("");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "skipped_no_destination", "processed immediately instead of deferred by quiet hours");
});
