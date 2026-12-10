import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createMemoryGuardStore } from "../guard/store.ts";
import { FixedWindowLimiter } from "../http-control.ts";
import {
  PrivateError,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  giveBack,
  hide,
  makeLink,
  readLink,
  readMintInfo,
  takeLink,
} from "./flows.ts";
import { LINK_FEE_LAMPORTS, LINK_MIN_LAMPORTS, RING_SOL } from "./network.ts";
import { checkList } from "./payouts/check.ts";
import { parseList } from "./payouts/list.ts";
import { MAX_PACK_BATCHES, planPayout } from "./payouts/plan.ts";
import { payOpen, splitBatch, transferPack } from "./payouts/run.ts";
import { RELAY_INTENT_HEADER, RELAY_REFUSAL_HEADER, RELAY_SESSION_HEADER } from "./relay.ts";
import {
  EXIT_PACE_DEFAULT,
  EXIT_RESERVE_DEFAULT,
  RELAY_BUDGET_DEFAULT,
  budgetLine,
  consumeRelayBudget,
  readExitReserve,
  sweepAddressShares,
} from "./relay-budget.server.ts";
import { relayCall } from "./relay-handler.server.ts";
import { currentRelayIntent } from "./relay-intent.ts";
import { linkProofMessage } from "./relay-link.ts";
import { STOCK_EXTENSIONS } from "./stocks/ring-admits.ts";

globalThis.isSecureContext = true;

const BUNDLE = fileURLToPath(new URL("../../public/privacy/spr-0.9.0-alpha.mjs", import.meta.url));
const sdk = existsSync(BUNDLE) ? await import(pathToFileURL(BUNDLE).href) : null;
const noBundle = sdk ? false : "the SDK bundle is not in this checkout";
if (sdk) await sdk.initializePoseidon({});

const POOL = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW";
const PAYER = "GQ4fK7a5x3mQ8wPZ9WxG3CwW3Zr9Hn2Gq7mP6w3wq9Zt";
const OTHER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const BAD = "Bad1111111111111111111111111111111111111111";
const VAULT = "CiNmas621VuyofiDSrEPfTXHKrdZuB6jMKECyNiMpLXE";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const NOW = 1_800_000_000_000;
const DAY_MS = 86_400_000;
const IP = "203.0.113.42";
const KEY = "K";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let v = 0n;
  for (const x of bytes) v = v * 256n + BigInt(x);
  let s = "";
  while (v > 0n) {
    s = B58[Number(v % 58n)] + s;
    v /= 58n;
  }
  for (const x of bytes) {
    if (x !== 0) break;
    s = "1" + s;
  }
  return s;
}
const addr = (n) => base58(new Uint8Array(32).map((_, j) => (n * 37 + j * 11 + 1) % 256));

const sharedStore = () => ({ ...createMemoryGuardStore(), durability: "DURABLE_MULTI_WRITER" });
const allClear = async (addresses) => ({ paused: false, stale: false, marks: Object.fromEntries(addresses.map((a) => [a, "clear"])) });
const proofOf = (address = PAYER) => ({ status: "ok", proof: { sessionId: "s1", chain: "solana", address, method: "solana_siws", expiresAt: new Date(NOW + DAY_MS).toISOString(), via: "proof" } });

const clearGate = () => {
  const asked = [];
  const counted = [];
  return {
    asked,
    counted,
    ask: async (addresses) => {
      asked.push(addresses);
      return { paused: false, cap: null, marks: Object.fromEntries(addresses.map((a) => [a, a === BAD ? "flagged" : "clear"])) };
    },
    landed: (move, lamports) => counted.push([move, lamports]),
  };
};

function mockTx(tag) {
  const messageBytes = new TextEncoder().encode(`msg:${tag}`);
  return { messageBytes, tag };
}

function mockSdk(extra = {}) {
  return {
    SOL_MINT: RING_SOL,
    getTransactionEncoder: () => ({
      encode: (tx) => new Uint8Array([0, ...tx.messageBytes]),
    }),
    getTransactionDecoder: () => ({
      decode: (wire) => ({ messageBytes: wire.slice(1), sig: `sig-${new TextDecoder().decode(wire.slice(1))}` }),
    }),
    getSignatureFromTransaction: (signed) => signed.sig,
    partiallySignTransactionWithSigners: async (_signers, tx) => tx,
    syncWallet: async () => undefined,
    getPrivateTokenBalances: () => [],
    ...extra,
  };
}

function mockWallet(address = PAYER, opts = {}) {
  const single = [];
  const packs = [];
  return {
    address,
    single,
    packs,
    signWire: async (wire) => {
      single.push(wire);
      if (opts.onSignWire) return opts.onSignWire(wire);
      return new Uint8Array(wire);
    },
    ...(opts.noMulti
      ? {}
      : {
          signWires: async (wires) => {
            packs.push(wires);
            if (opts.onSignWires) return opts.onSignWires(wires);
            return wires.map((w) => new Uint8Array(w));
          },
        }),
  };
}

/* ========================================================================== */
/* P1 — Guaranteed Helius proof & read exit reserve for proven wallets        */
/* ========================================================================== */

test("P1: proven wallets' exit stays open from exit reserve even after shared daily cap and IP share are exhausted", async () => {
  const store = sharedStore();
  const signals = [];
  const budget = {
    day: { proofs: 2, reads: 3, linkReads: 2 },
    cycle: { proofs: 2, reads: 3, linkReads: 2 },
    cycleDay: 26,
    exit: {
      day: { proofs: 3, reads: 4 },
      cycle: { proofs: 3, reads: 4 },
      walletDay: { proofs: 2, reads: 3 },
    },
  };
  const signal = (s) => signals.push(s);

  // Exhaust shared proofs with regular (non-exit) traffic.
  const r1 = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: IP, nowMs: NOW, budget, signal });
  const r2 = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: "198.51.100.1", nowMs: NOW, budget, signal });
  assert.equal(r1.kind, "counted");
  assert.equal(r2.kind, "counted");

  // Regular call is now blocked at shared cap.
  const blockedRegular = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: "198.51.100.2", nowMs: NOW, budget, signal });
  assert.equal(blockedRegular.kind, "spent");

  // Unverified caller claiming exit=true NEVER accesses exit reserve.
  const blockedUnverified = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: IP, wallet: null, exit: true, nowMs: NOW, budget, signal });
  assert.equal(blockedUnverified.kind, "spent");

  // Link read NEVER accesses exit reserve.
  await consumeRelayBudget(store, { network: "mainnet", kind: "linkReads", address: IP, nowMs: NOW, budget });
  await consumeRelayBudget(store, { network: "mainnet", kind: "linkReads", address: "198.51.100.1", nowMs: NOW, budget });
  const blockedLink = await consumeRelayBudget(store, { network: "mainnet", kind: "linkReads", address: IP, wallet: PAYER, exit: true, nowMs: NOW, budget });
  assert.equal(blockedLink.kind, "spent");

  // Proven wallet's exit SUCCEEDS from exit reserve (even from the SAME IP that spent its shared share!).
  const e1 = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: IP, wallet: PAYER, exit: true, nowMs: NOW, budget, signal });
  const e2 = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: IP, wallet: PAYER, exit: true, nowMs: NOW, budget, signal });
  assert.equal(e1.kind, "counted");
  assert.equal(e2.kind, "counted");

  // Past the wallet's own exit day (walletDay.proofs = 2) its way back is slowed, never shut: the paced lane.
  const e3SameWallet = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: IP, wallet: PAYER, exit: true, nowMs: NOW, budget, signal });
  assert.deepEqual(e3SameWallet, { kind: "counted", reserve: "pace" }, "the third proof of the day passes on the pace");
  const e4SameWallet = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: IP, wallet: PAYER, exit: true, nowMs: NOW, budget, signal });
  assert.equal(e4SameWallet.kind, "spent");
  assert.equal(e4SameWallet.window, "pace", "waits for the next window, not the next day");
  assert.ok(e4SameWallet.retryAfterSeconds <= EXIT_PACE_DEFAULT.everyMs / 1_000, "minutes, not hours");
  const nextWindow = NOW + EXIT_PACE_DEFAULT.everyMs;
  assert.deepEqual(await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: IP, wallet: PAYER, exit: true, nowMs: nextWindow, budget, signal }), { kind: "counted", reserve: "pace" }, "the next window lets it through");

  // Another proven wallet can still exit from remaining network exit reserve (3rd of 3).
  const e3Other = await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: "198.51.100.9", wallet: OTHER, exit: true, nowMs: NOW, budget, signal });
  assert.equal(e3Other.kind, "counted");

  // Telemetry signals fired for exit reserve thresholds (with reserve: 'exit').
  const exitSignals = signals.filter((s) => s.reserve === "exit" && s.kind === "proofs");
  assert.ok(exitSignals.length > 0, "exit reserve emits threshold signals");
  assert.match(budgetLine(exitSignals[0]), /kind=proofs reserve=exit used=/);

  // Read exit reserve reports exact counts; sweepAddressShares cleans yesterday's exit wallet/addr rows.
  const snap = await readExitReserve(store, { network: "mainnet", nowMs: NOW, budget });
  const dayProofs = snap.find((u) => u.kind === "proofs" && u.window === "day");
  assert.equal(dayProofs.used, 3);
  assert.equal(dayProofs.limit, 3);
  const swept = await sweepAddressShares(store, { network: "mainnet", nowMs: NOW + DAY_MS });
  assert.ok(swept >= 2, "sweeps exit-wallet and exit-addr rows from yesterday");

  // Default exit reserve is non-zero and strictly bounded.
  assert.ok(EXIT_RESERVE_DEFAULT.day.proofs > 0 && EXIT_RESERVE_DEFAULT.day.proofs <= RELAY_BUDGET_DEFAULT.day.proofs);
  assert.ok(EXIT_RESERVE_DEFAULT.walletDay.proofs >= 2);
});

test("a proven wallet's way back has no daily ceiling — past every exit reserve it is paced, and one address spinning wallets is paced too", async () => {
  const store = sharedStore();
  const tiny = { proofs: 1, reads: 1, linkReads: 1 };
  const budget = { day: tiny, cycle: tiny, cycleDay: 26, exit: { day: { proofs: 1, reads: 1 }, cycle: { proofs: 1, reads: 1 }, walletDay: { proofs: 1, reads: 1 } } };
  const proofOf = (wallet, address, nowMs) => consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address, wallet, exit: true, nowMs, budget });
  // Burn the regular day and the whole exit reserve of the network.
  assert.equal((await consumeRelayBudget(store, { network: "mainnet", kind: "proofs", address: "198.51.100.50", nowMs: NOW, budget })).kind, "counted");
  assert.deepEqual(await proofOf(OTHER, "198.51.100.51", NOW), { kind: "counted", reserve: "exit" });
  // A person far past «4 proofs a day»: a whole day of slow windows (30 min once the network reserve is spent), each one passes.
  let passed = 0;
  for (let at = NOW; at < NOW + DAY_MS; at += EXIT_PACE_DEFAULT.slowEveryMs) {
    const answer = await proofOf(PAYER, IP, at);
    if (answer.kind === "counted") passed += 1;
  }
  assert.equal(passed, DAY_MS / EXIT_PACE_DEFAULT.slowEveryMs, "every window of the day lets the way back through");
  assert.ok(passed > 4, "no ceiling of four proofs a day");
  // Within one window: one proof per wallet, two per address — a third wallet from the same address waits.
  const later = NOW + 2 * DAY_MS;
  const w1 = await proofOf("Wa11et1111111111111111111111111111111111111", "203.0.113.77", later);
  const w2 = await proofOf("Wa11et2222222222222222222222222222222222222", "203.0.113.77", later);
  const w3 = await proofOf("Wa11et3333333333333333333333333333333333333", "203.0.113.77", later);
  assert.equal(w1.kind, "counted");
  assert.equal(w2.kind, "counted");
  assert.deepEqual([w3.kind, w3.window], ["spent", "pace"], "a fourth wallet behind one address is held to the address's pace");
  // Never for an unproven caller or a link.
  assert.equal((await proofOf(null, "203.0.113.78", later)).kind, "spent");
  assert.notEqual((await proofOf(null, "203.0.113.78", later)).window, "pace");
  // The pace rows go with their day.
  assert.ok((await sweepAddressShares(store, { network: "mainnet", nowMs: later + DAY_MS })) >= 2);
});

test("P1: relayCall verifies sendTransaction exit from tx bytes (ignoring spoofed header) and never grants exit reserve to link sessions", { skip: noBundle }, async () => {
  const store = sharedStore();
  const budget = {
    day: { proofs: 1, reads: 1, linkReads: 1 },
    cycle: { proofs: 1, reads: 1, linkReads: 1 },
    cycleDay: 26,
    exit: { day: { proofs: 4, reads: 8 }, cycle: { proofs: 4, reads: 8 }, walletDay: { proofs: 4, reads: 8 } },
  };
  const upstream = [];
  const deps = {
    fetch: async (url, init) => {
      upstream.push(String(url));
      const body = init?.body ? (() => { try { return JSON.parse(new TextDecoder().decode(init.body)); } catch { return null; } })() : null;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? 1, result: "ok" }), { status: 200, headers: { "content-type": "application/json" } });
    },
    store: () => store,
    limiter: new FixedWindowLimiter({ limit: 1000, windowMs: 60_000, maxKeys: 100, now: () => NOW }),
    now: () => NOW,
    walletProof: async () => proofOf(PAYER),
    gate: allClear,
    budget,
  };
  const call = (target, { method = "GET", path = [], headers = {}, body } = {}) =>
    relayCall(
      new Request(`https://ryntra.io/api/v1/privacy/mainnet/${target}${path.length ? `/${path.join("/")}` : ""}`, {
        method,
        headers: { "sec-fetch-site": "same-origin", "x-forwarded-for": IP, ...headers },
        body,
      }),
      { network: "mainnet", key: KEY, target, path },
      deps,
    );

  // Issue a proven wallet session.
  const token = (await (await call("session")).json()).token;
  const auth = { [RELAY_SESSION_HEADER]: token };

  // Spend the entire shared daily proof and read budget on regular traffic.
  const firstProof = await call("spr", { method: "POST", path: ["prove", "transfer_2_2"], headers: auth, body: "ciphertext" });
  assert.equal(firstProof.status, 200);
  const firstRead = await call("rpc", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }) });
  assert.equal(firstRead.status, 200);

  // Regular proof and read are now refused with 429 RELAY_BUDGET.
  const refusedProof = await call("spr", { method: "POST", path: ["prove", "transfer_2_2"], headers: auth, body: "ciphertext" });
  assert.equal(refusedProof.status, 429);
  assert.equal(refusedProof.headers.get(RELAY_REFUSAL_HEADER), "RELAY_BUDGET");

  // Exit proof & exit read from the proven wallet SUCCEED via exit reserve.
  const exitProof = await call("spr", { method: "POST", path: ["prove", "transfer_2_2"], headers: { ...auth, [RELAY_INTENT_HEADER]: "exit" }, body: "ciphertext" });
  assert.equal(exitProof.status, 200);
  const exitRead = await call("rpc", { method: "POST", headers: { ...auth, [RELAY_INTENT_HEADER]: "exit", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "getSlot" }) });
  assert.equal(exitRead.status, 200);

  // Build real Solana v1 wires: (a) ownWayBack withdrawal (tag 16 `transact`, pool program, payer = PAYER), (b) deposit (tag 15 `deposit`).
  const buildWire = (tag, recipient) => {
    const msg = sdk.pipe(
      sdk.createTransactionMessage({ version: 1 }),
      (m) => sdk.setTransactionMessageFeePayer(PAYER, m),
      (m) => sdk.setTransactionMessageLifetimeUsingBlockhash({ blockhash: BLOCKHASH, lastValidBlockHeight: 1n }, m),
      (m) => sdk.appendTransactionMessageInstruction({ programAddress: POOL, accounts: [{ address: PAYER, role: 3 }, { address: recipient, role: 1 }], data: new Uint8Array([tag, 0, 0]) }, m),
    );
    const tx = sdk.compileTransaction(msg);
    return Buffer.from(sdk.getTransactionEncoder().encode(tx)).toString("base64");
  };

  // Spoofed exit header on a DEPOSIT sendTransaction (tag 15) is STILL refused (header ignored on deposit).
  const depositWire = buildWire(15, VAULT);
  const spoofDeposit = await call("rpc", {
    method: "POST",
    headers: { ...auth, [RELAY_INTENT_HEADER]: "exit", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "sendTransaction", params: [depositWire, { encoding: "base64" }] }),
  });
  assert.equal(spoofDeposit.status, 429, "deposit cannot spoof exit intent on sendTransaction");
  assert.equal(spoofDeposit.headers.get(RELAY_REFUSAL_HEADER), "RELAY_BUDGET");

  // Real ownWayBack withdrawal (tag 16 `transact`) SUCCEEDS from exit reserve even WITHOUT the intent header!
  const withdrawWire = buildWire(16, PAYER);
  const ownExit = await call("rpc", {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "sendTransaction", params: [withdrawWire, { encoding: "base64" }] }),
  });
  assert.equal(ownExit.status, 200, "verified own-wallet withdrawal uses exit reserve");

  // Link session (unverified visitor) claiming exit header NEVER gets exit reserve.
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const signer = await sdk.createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(seed));
  const linkAddr = String(signer.address);
  const ch = (await (await call("session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ link: linkAddr }) })).json()).challenge;
  const sig = Buffer.from(new Uint8Array(await sdk.signBytes(signer.keyPair.privateKey, linkProofMessage(ch)))).toString("base64url");
  const linkToken = (await (await call("session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ link: linkAddr, challenge: ch, signature: sig }) })).json()).token;
  // Exhaust linkReads (cap = 1).
  const lr1 = await call("rpc", { method: "POST", headers: { [RELAY_SESSION_HEADER]: linkToken, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "getBalance", params: [linkAddr] }) });
  assert.equal(lr1.status, 200);
  const lr2 = await call("rpc", { method: "POST", headers: { [RELAY_SESSION_HEADER]: linkToken, [RELAY_INTENT_HEADER]: "exit", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "getBalance", params: [linkAddr] }) });
  assert.equal(lr2.status, 429, "link session cannot touch exit reserve");
});

test("P1: giveBack runs inside exit intent so reads & proofs tag exit header", async () => {
  const intents = [];
  const gate = clearGate();
  const ctx = {
    sdk: mockSdk({
      buildWithdrawalTransaction: async () => {
        intents.push(currentRelayIntent());
        return mockTx("exit");
      },
    }),
    client: {
      solanaRpc: {
        sendTransaction: () => ({
          send: async () => {
            intents.push(currentRelayIntent());
          },
        }),
      },
      confirmTransaction: async () => 99n,
    },
    gate,
  };
  assert.equal(currentRelayIntent(), null);
  await giveBack(ctx, mockWallet(PAYER), { wallet: {}, keys: {}, owner: PAYER }, 100n);
  assert.deepEqual(intents, ["exit", "exit"]);
  assert.equal(currentRelayIntent(), null, "intent cleanly unwound after giveBack");
});

/* ========================================================================== */
/* P2 — Envelope links for ANY ring coin (classic SPL, Token-2022, and SOL)   */
/* ========================================================================== */

test("P2: makeLink, readLink, and takeLink support any ring coin while keeping SOL minimum & OFAC gate", async () => {
  const seed = new Uint8Array(32).fill(9);
  const transfers = [];
  const withdrawals = [];
  const remembered = [];
  let linkHeld = [];
  let mintProgram = TOKEN_PROGRAM_ID;

  const ctx = {
    sdk: mockSdk({
      createKeyPairSignerFromPrivateKeyBytes: async () => ({ address: OTHER }),
      SigningKey: { fromEd25519Bytes: () => ({}) },
      ShieldedKeypair: { fromKeypair: () => ({}) },
      LocalKeys: { fromKeypair: () => ({ address: () => "shielded-link" }) },
      Wallet: class {},
      getPrivateTokenBalances: () => linkHeld,
      buildRegistrationTransaction: async () => undefined,
      buildTransferTransaction: async (args) => {
        transfers.push(args);
        return mockTx(`tr-${transfers.length}`);
      },
      buildWithdrawalTransaction: async (args) => {
        withdrawals.push(args);
        return mockTx(`wd-${withdrawals.length}`);
      },
      pipe: (v, ...fns) => fns.reduce((a, f) => f(a), v),
      createTransactionMessage: () => ({}),
      setTransactionMessageFeePayer: (p, m) => ({ ...m, p }),
      setTransactionMessageLifetimeUsingBlockhash: (b, m) => ({ ...m, b }),
      appendTransactionMessageInstruction: (ix, m) => ({ ...m, ix }),
      getTransferSolInstruction: (x) => x,
      compileTransaction: () => mockTx("topup"),
    }),
    client: {
      getBalance: async () => LINK_FEE_LAMPORTS,
      getUserRecords: async () => ({ records: [{}] }),
      solanaRpc: {
        getBalance: () => ({ send: async () => ({ value: LINK_FEE_LAMPORTS }) }),
        getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 10n } }) }),
        getAccountInfo: () => ({
          send: async () => ({
            value: {
              owner: mintProgram,
              data: { parsed: { type: "mint", info: { decimals: 6, extensions: [] } } },
            },
          }),
        }),
        sendTransaction: () => ({ send: async () => "ok" }),
      },
      confirmTransaction: async () => 50n,
    },
    gate: clearGate(),
  };

  const remember = async (a) => { remembered.push(a); };
  const book = { wallet: {}, keys: { address: () => "shielded-owner" }, owner: PAYER };

  // SOL still enforces LINK_MIN_LAMPORTS.
  await assert.rejects(makeLink(ctx, mockWallet(PAYER), book, LINK_MIN_LAMPORTS - 1n, seed, remember), (e) => e instanceof PrivateError && e.code === "TOO_SMALL");
  // Non-SOL refuses 0n, accepts 1n+ (no SOL rent minimum applied to USDC units!).
  await assert.rejects(makeLink(ctx, mockWallet(PAYER), book, 0n, seed, remember, USDC), (e) => e instanceof PrivateError && e.code === "TOO_SMALL");

  // Create a USDC envelope link of 25 USDC (25_000_000 units).
  const made = await makeLink(ctx, mockWallet(PAYER), book, 25_000_000n, seed, remember, USDC);
  assert.equal(made.link, OTHER);
  assert.deepEqual(remembered, [OTHER]);
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].asset, USDC, "passes non-SOL asset to buildTransferTransaction");
  assert.equal(transfers[0].amount, 25_000_000n);

  // readLink reads the non-SOL balance cleanly.
  linkHeld = [{ mint: USDC, amount: 25_000_000n }];
  const state = await readLink(ctx, seed);
  assert.equal(state.mint, USDC);
  assert.equal(state.held, 25_000_000n);
  assert.deepEqual(state.balances, [{ mint: USDC, amount: 25_000_000n }]);

  // OFAC gate still blocks a flagged recipient on non-SOL claim BEFORE building anything.
  await assert.rejects(takeLink(ctx, state, BAD, "wallet"), (e) => e instanceof PrivateError && e.code === "GATE_FLAGGED_TO");
  assert.equal(withdrawals.length, 0);

  // Claim USDC into private balance: passes asset to buildTransferTransaction.
  await takeLink(ctx, state, PAYER, "private");
  assert.equal(transfers[1].asset, USDC);
  assert.equal(transfers[1].recipient, PAYER);
  assert.equal(transfers[1].amount, 25_000_000n);

  // Claim classic SPL USDC into public wallet: passes asset and classic token program, does NOT count in SOL tally.
  await takeLink(ctx, state, PAYER, "wallet");
  assert.equal(withdrawals[0].asset, USDC);
  assert.equal(withdrawals[0].splTokenProgram, TOKEN_PROGRAM_ID);
  assert.deepEqual(ctx.gate.counted, [], "non-SOL withdrawal is not counted in SOL tally");

  // Claim Token-2022 coin into public wallet: auto-resolves splTokenProgram: TOKEN_2022_PROGRAM_ID!
  mintProgram = TOKEN_2022_PROGRAM_ID;
  linkHeld = [{ mint: PYUSD, amount: 10_000_000n }];
  const t22State = await readLink(ctx, seed);
  assert.equal(t22State.mint, PYUSD);
  await takeLink(ctx, t22State, PAYER, "wallet");
  assert.equal(withdrawals[1].asset, PYUSD);
  assert.equal(withdrawals[1].splTokenProgram, TOKEN_2022_PROGRAM_ID);

  // Claim SOL into public wallet still counts in SOL tally and omits asset.
  linkHeld = [{ mint: RING_SOL, amount: 2_000_000n }];
  const solState = await readLink(ctx, seed);
  await takeLink(ctx, solState, PAYER, "wallet");
  assert.equal(withdrawals[2].asset, undefined);
  assert.deepEqual(ctx.gate.counted, [["out", 2_000_000n]]);
});

/* ========================================================================== */
/* P3 — Shielding («Hide») safe Token-2022 coins; refusing unsafe extensions  */
/* ========================================================================== */

test("P3: hide admits safe Token-2022 with splTokenProgram and refuses hook/pausable/frozen/stocks before signing", async () => {
  const deposits = [];
  const book = { wallet: {}, keys: { address: () => "shielded-owner" }, owner: PAYER };
  const makeCtx = (accountValue) => ({
    sdk: mockSdk({
      buildDepositTransaction: async (args) => {
        deposits.push(args);
        return mockTx("dep");
      },
    }),
    client: {
      solanaRpc: {
        getAccountInfo: () => ({ send: async () => ({ value: accountValue }) }),
        sendTransaction: () => ({ send: async () => "ok" }),
      },
      confirmTransaction: async () => 12n,
    },
    gate: clearGate(),
  });

  // Safe Token-2022 (metadataPointer + tokenMetadata + transferFeeConfig): admitted and passes splTokenProgram!
  const safeCtx = makeCtx({
    owner: TOKEN_2022_PROGRAM_ID,
    data: {
      parsed: {
        type: "mint",
        info: {
          decimals: 6,
          extensions: [
            { extension: "metadataPointer", state: {} },
            { extension: "tokenMetadata", state: { symbol: "PYUSD" } },
            { extension: "transferFeeConfig", state: {} },
          ],
        },
      },
    },
  });
  const info = await readMintInfo(safeCtx, PYUSD);
  assert.equal(info.program, TOKEN_2022_PROGRAM_ID);
  assert.equal(info.decimals, 6);
  assert.equal(info.symbol, "PYUSD");
  assert.equal(info.admission.admitted, true);

  const wallet = mockWallet(PAYER);
  await hide(safeCtx, wallet, book, 5_000_000n, PYUSD, undefined, TOKEN_2022_PROGRAM_ID);
  assert.equal(deposits.length, 1);
  assert.equal(deposits[0].asset, PYUSD);
  assert.equal(deposits[0].splTokenProgram, TOKEN_2022_PROGRAM_ID);
  assert.equal(wallet.single.length, 1);

  // Refused Token-2022 cases: transferHook, pausableConfig, defaultAccountState (frozen), stock extensions, and unreadable mint.
  const refusedCases = [
    ["transferHook", [{ extension: "transferHook", state: {} }]],
    ["pausableConfig", [{ extension: "pausableConfig", state: {} }]],
    ["defaultAccountState", [{ extension: "defaultAccountState", state: { state: "frozen" } }]],
    ["stocks", STOCK_EXTENSIONS.map((extension) => ({ extension, state: {} }))],
  ];
  for (const [label, extensions] of refusedCases) {
    const badCtx = makeCtx({ owner: TOKEN_2022_PROGRAM_ID, data: { parsed: { type: "mint", info: { decimals: 6, extensions } } } });
    const w = mockWallet(PAYER);
    await assert.rejects(hide(badCtx, w, book, 1_000n, PYUSD, undefined, TOKEN_2022_PROGRAM_ID), (e) => e instanceof PrivateError && e.code === "COIN_NOT_ADMITTED", label);
    assert.equal(w.single.length, 0, `${label}: wallet never asked to sign`);
    assert.equal(deposits.length, 1, `${label}: deposit never built`);
  }

  // Unreadable Token-2022 mint (null account) is refused safely too.
  const missingCtx = makeCtx(null);
  await assert.rejects(hide(missingCtx, mockWallet(PAYER), book, 1_000n, PYUSD, undefined, TOKEN_2022_PROGRAM_ID), (e) => e instanceof PrivateError && e.code === "COIN_NOT_ADMITTED");
});

/* ========================================================================== */
/* P5 — Batch payouts > 15 recipients under ONE Wallet Standard approval      */
/* ========================================================================== */

test("P5: splitBatch & planPayout pack disjoint batches into one approval and report change-dependent waves honestly", () => {
  // splitBatch splits 32 recipients into [15, 15, 2] without fee, and [14, 14, 4] with fee preserving total fee.
  const payments = Array.from({ length: 32 }, (_, i) => ({ id: `p${i}`, to: addr(100 + i), units: 1_000_000n }));
  const noFee = splitBatch({ coin: "USDC", payments, fee: 0n });
  assert.deepEqual(noFee.map((b) => b.payments.length), [15, 15, 2]);
  assert.deepEqual(noFee.flatMap((b) => b.payments.map((p) => p.id)), payments.map((p) => p.id));

  const withFee = splitBatch({ coin: "USDC", payments, fee: 320_000n });
  assert.deepEqual(withFee.map((b) => b.payments.length), [14, 14, 4]);
  assert.equal(withFee.reduce((a, b) => a + b.fee, 0n), 320_000n);
  assert.ok(withFee.every((b) => b.payments.length + (b.fee > 0n ? 1 : 0) <= 15));

  // planPayout with canPack: true on 20 recipients.
  const rows20 = checkList({
    rows: parseList(Array.from({ length: 20 }, (_, i) => `${addr(200 + i)} 0.01`).join("\n")),
    owner: PAYER,
    contacts: new Map(),
    paid: new Set(),
    registered: new Map(Array.from({ length: 20 }, (_, i) => [addr(200 + i), true])),
    way: "link",
  });
  const baseInput = { rows: rows20, coin: "SOL", mergeOn: true, perTransfer: 15, canMerge: true, canPack: true, fee: { bps: 0, to: null, cap: null } };

  // 2 disjoint UTXOs -> 2 txs packed into 1 wallet approval!
  const packed = planPayout({ ...baseInput, parts: [500_000_000n, 500_000_000n] });
  assert.equal(packed.signatures, 2);
  assert.equal(packed.approvals, 1);
  assert.deepEqual(packed.packs, [[0, 1]]);

  // 1 single UTXO -> batch 1 depends on batch 0's change -> honestly 2 approvals!
  const singleUtxo = planPayout({ ...baseInput, parts: [1_000_000_000n] });
  assert.equal(singleUtxo.signatures, 2);
  assert.equal(singleUtxo.approvals, 2);
  assert.deepEqual(singleUtxo.packs, [[0], [1]]);

  // 65 recipients (5 batches) on 5 disjoint UTXOs -> waves capped at MAX_PACK_BATCHES (4 + 1 -> 2 approvals).
  const rows65 = checkList({
    rows: parseList(Array.from({ length: 65 }, (_, i) => `${addr(300 + i)} 0.01`).join("\n")),
    owner: PAYER,
    contacts: new Map(),
    paid: new Set(),
    registered: new Map(Array.from({ length: 65 }, (_, i) => [addr(300 + i), true])),
    way: "link",
  });
  const big = planPayout({ ...baseInput, rows: rows65, parts: [500_000_000n, 500_000_000n, 500_000_000n, 500_000_000n, 500_000_000n] });
  assert.equal(MAX_PACK_BATCHES, 4);
  assert.equal(big.signatures, 5);
  assert.equal(big.approvals, 2);
  assert.deepEqual(big.packs, [[0, 1, 2, 3], [4]]);
});

test("P5: transferPack auto-splits >15 recipients, signs under one approval, verifies bytes, and handles partial landing honestly", async () => {
  const payments32 = Array.from({ length: 32 }, (_, i) => ({ id: `r${i}`, to: addr(400 + i), units: 1_000n }));

  // 1) Happy path: 32 recipients passed as 1 batch -> split into [15, 15, 2], signed in ONE signWires approval, sent in order.
  {
    const built = [];
    const sent = [];
    const landedOrder = [];
    let synced = 0;
    const wallet = mockWallet(PAYER);
    const step = {
      ctx: {
        sdk: mockSdk({
          buildMultiTransferTransaction: async (args) => {
            assert.ok(args.payments.length <= 15, "never exceeds 15 outputs");
            built.push(args.payments.length);
            return mockTx(`b${built.length}`);
          },
          syncWallet: async () => { synced += 1; },
        }),
        client: {
          solanaRpc: { sendTransaction: (b64) => ({ send: async () => { sent.push(b64); } }) },
          confirmTransaction: async () => BigInt(10 + sent.length),
        },
        gate: clearGate(),
      },
      book: { wallet: {}, keys: {}, owner: PAYER },
      wallet,
      mint: USDC,
      on: () => undefined,
    };
    const out = await transferPack(step, [{ coin: "USDC", payments: payments32, fee: 0n }], null, {
      onBatchLanded: (idx) => { landedOrder.push(idx); },
    });
    assert.equal(out.error, null);
    assert.deepEqual(built, [15, 15, 2]);
    assert.equal(wallet.packs.length, 1, "ONE Wallet Standard multi-tx approval for all 3 batches");
    assert.equal(wallet.packs[0].length, 3);
    assert.equal(wallet.single.length, 0);
    assert.equal(sent.length, 3);
    assert.deepEqual(landedOrder, [0, 1, 2]);
    assert.equal(out.landed.length, 3);
    assert.equal(synced, 1);
  }

  // 2) Byte integrity: if wallet alters ANY tx in the wave, ZERO transactions are sent.
  {
    let sentCount = 0;
    const wallet = mockWallet(PAYER, {
      onSignWires: (wires) => [new Uint8Array(wires[0]), new Uint8Array([0, 99, 99, 99]), new Uint8Array(wires[2])],
    });
    const step = {
      ctx: {
        sdk: mockSdk({ buildMultiTransferTransaction: async () => mockTx("orig") }),
        client: { solanaRpc: { sendTransaction: () => ({ send: async () => { sentCount += 1; } }) }, confirmTransaction: async () => 1n },
        gate: clearGate(),
      },
      book: { wallet: {}, keys: {}, owner: PAYER },
      wallet,
      mint: USDC,
      on: () => undefined,
    };
    const out = await transferPack(step, [{ coin: "USDC", payments: payments32, fee: 0n }], null);
    assert.equal(sentCount, 0, "nothing broadcast when any tx messageBytes was modified");
    assert.ok(out.error instanceof PrivateError && out.error.code === "WALLET_CHANGED_MESSAGE");
    assert.equal(out.sure, true);
    assert.deepEqual(out.failed, [0, 1, 2]);
  }

  // 3) Partial landing (preflight refusal on tx 1): tx 0 lands, tx 1 fails send -> stops, tx 2 NEVER sent!
  {
    let sends = 0;
    const landedIdx = [];
    const step = {
      ctx: {
        sdk: mockSdk({ buildMultiTransferTransaction: async () => mockTx(`t${Math.random()}`) }),
        client: {
          solanaRpc: {
            sendTransaction: () => ({
              send: async () => {
                sends += 1;
                if (sends === 2) throw new Error("preflight failed");
              },
            }),
          },
          confirmTransaction: async () => 20n,
        },
        gate: clearGate(),
      },
      book: { wallet: {}, keys: {}, owner: PAYER },
      wallet: mockWallet(PAYER),
      mint: USDC,
      on: () => undefined,
    };
    const out = await transferPack(step, [{ coin: "USDC", payments: payments32, fee: 0n }], null, { onBatchLanded: (i) => landedIdx.push(i) });
    assert.equal(sends, 2, "stopped on first preflight refusal; batch 2 never sent");
    assert.deepEqual(landedIdx, [0]);
    assert.equal(out.unknown, null);
    assert.deepEqual(out.failed, [1, 2]);
    assert.equal(out.sure, true);
    assert.ok(out.error instanceof PrivateError && out.error.code === "SEND_FAILED");
  }

  // 4) Partial landing (lost confirmation on tx 1): tx 0 lands, tx 1 unknown (waiting), tx 2 failed (never sent).
  {
    let sends = 0;
    const step = {
      ctx: {
        sdk: mockSdk({ buildMultiTransferTransaction: async () => mockTx(`u${Math.random()}`) }),
        client: {
          solanaRpc: { sendTransaction: () => ({ send: async () => { sends += 1; } }) },
          confirmTransaction: async () => {
            if (sends === 2) throw new Error("timeout");
            return 30n;
          },
        },
        gate: clearGate(),
      },
      book: { wallet: {}, keys: {}, owner: PAYER },
      wallet: mockWallet(PAYER),
      mint: USDC,
      on: () => undefined,
    };
    const out = await transferPack(step, [{ coin: "USDC", payments: payments32, fee: 0n }], null);
    assert.equal(sends, 2, "batch 2 never sent after batch 1 confirmation lost");
    assert.equal(out.landed.length, 1);
    assert.equal(out.unknown, 1);
    assert.deepEqual(out.failed, [2]);
    assert.equal(out.sure, false);
  }

  {
    let synced = 0;
    let built = 0;
    const wallet = mockWallet(PAYER);
    const step = {
      ctx: {
        sdk: mockSdk({
          buildMultiTransferTransaction: async () => {
            built += 1;
            if (built === 2 && synced === 0) throw Object.assign(new Error("reserved"), { code: "WALLET_NOTE_RESERVED" });
            return mockTx(`w${built}`);
          },
          buildTransferTransaction: async () => mockTx("last"),
          syncWallet: async () => { synced += 1; },
        }),
        client: {
          solanaRpc: { sendTransaction: () => ({ send: async () => "ok" }) },
          confirmTransaction: async () => 40n,
        },
        gate: clearGate(),
      },
      book: { wallet: {}, keys: {}, owner: PAYER },
      wallet,
      mint: USDC,
      on: () => undefined,
    };
    const batches2 = [
      { coin: "USDC", payments: payments32.slice(0, 15), fee: 0n },
      { coin: "USDC", payments: payments32.slice(15, 20), fee: 0n },
    ];
    const out = await transferPack(step, batches2, null);
    assert.equal(out.error, null);
    assert.equal(out.landed.length, 2, "both batches landed across two synced waves");
    assert.equal(synced, 2);
    assert.equal(wallet.single.length, 2);
  }

  // 6) OFAC gate checks ALL batches before building anything.
  {
    let built = 0;
    const badList = [...payments32.slice(0, 16), { id: "bad", to: BAD, units: 1_000n }];
    const step = {
      ctx: {
        sdk: mockSdk({ buildMultiTransferTransaction: async () => { built += 1; return mockTx("x"); } }),
        client: { solanaRpc: { sendTransaction: () => ({ send: async () => "ok" }) }, confirmTransaction: async () => 1n },
        gate: clearGate(),
      },
      book: { wallet: {}, keys: {}, owner: PAYER },
      wallet: mockWallet(PAYER),
      mint: USDC,
      on: () => undefined,
    };
    const out = await transferPack(step, [{ coin: "USDC", payments: badList, fee: 0n }], null);
    assert.equal(built, 0, "no proof built when a later batch recipient is flagged");
    assert.ok(out.error instanceof PrivateError && out.error.code === "GATE_FLAGGED_TO");
  }
});

test("P2/P3/P5: payOpen resolves splTokenProgram for Token-2022 open payouts", async () => {
  const withdrawals = [];
  const step = {
    ctx: {
      sdk: mockSdk({
        buildWithdrawalTransaction: async (args) => {
          withdrawals.push(args);
          return mockTx("open");
        },
      }),
      client: {
        solanaRpc: {
          getAccountInfo: () => ({ send: async () => ({ value: { owner: TOKEN_2022_PROGRAM_ID, data: { parsed: { type: "mint", info: { decimals: 6, extensions: [] } } } } }) }),
          sendTransaction: () => ({ send: async () => "ok" }),
        },
        confirmTransaction: async () => 77n,
      },
      gate: clearGate(),
    },
    book: { wallet: {}, keys: {}, owner: PAYER },
    wallet: mockWallet(PAYER),
    mint: PYUSD,
    on: () => undefined,
  };
  await payOpen(step, { id: "1", to: OTHER, units: 5_000_000n });
  assert.equal(withdrawals.length, 1);
  assert.equal(withdrawals[0].asset, PYUSD);
  assert.equal(withdrawals[0].splTokenProgram, TOKEN_2022_PROGRAM_ID);
});
