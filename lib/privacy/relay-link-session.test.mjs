// Private money without traps, one test per rule:
// A. a private link is read without a sign-in: the link's own key proves itself to the mainnet relay, end to end —
//    the SDK, the page's keeper and the relay as they run (before: 401 on every call, «not read», no way on);
// B. that session is the read of one link: no proof, no transaction, no other address, never a wallet's session; a
//    challenge is spent once, bound to its caller and its link; sessions are counted;
// C. the rules before money stand in the relay: the list held against the session's wallet and every account a
//    transaction names, the pause, a list with no answer — and the wallet's own way back stays open;
// D. the network has a ceiling of proofs and reads for a day and a billing cycle, with a signal at 70 %;
// E. the relay names its own refusal, and the page takes it once.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createMemoryGuardStore } from "../guard/store.ts";
import { FixedWindowLimiter } from "../http-control.ts";
import { PrivateError, readLink, takeLink } from "./flows.ts";
import { RELAY_REFUSAL_HEADER, RELAY_SESSION_HEADER } from "./relay.ts";
import { RELAY_BUDGET_DEFAULT, addressShare, addressShareKey, addressSharePrefix, lightFloor, openCeiling, budgetKey, budgetLine, consumeRelayBudget, cycleStart, dayStart, readRelayBudget, relayBudget, sweepAddressShares } from "./relay-budget.server.ts";
import { RING_DEPOSIT_TAGS, depositsIn, gateParties, movesNothing, ownWayBack, relayGateRefusal } from "./relay-gate.ts";
import { relayCall } from "./relay-handler.server.ts";
import { relayKeeper } from "./relay-keeper.ts";
import { RELAY_COLLECTION, RELAY_LIMIT, relayQuotaKey, spendOnce } from "./relay-limit.server.ts";
import { LINK_MAX_NULLIFIERS, LINK_PROOF_DOMAIN, LINK_SESSION_LIMIT, linkCallRefusal, linkProofMessage, linkRouteRefusal } from "./relay-link.ts";
import { REFUSAL_FRESH_MS, noteRelayRefusal, takeRelayRefusal } from "./relay-refusal.ts";
import { addressBytes, issueLinkChallenge, issueLinkSession, isLinkSession, relaySessionWallet, signedBy, verifyLinkProof, verifyLinkSession, verifyRelaySession } from "./relay-session.server.ts";
import { readTransaction } from "./relay-tx.ts";

globalThis.isSecureContext = true;

const BUNDLE = fileURLToPath(new URL("../../public/privacy/spr-0.9.0-alpha.mjs", import.meta.url));
const sdk = existsSync(BUNDLE) ? await import(pathToFileURL(BUNDLE).href) : null;
const noBundle = sdk ? false : "the SDK bundle is not in this checkout";
if (sdk) await sdk.initializePoseidon({});

const POOL = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW";
const REGISTRY = "regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ";
const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const PAYER = "GQ4fK7a5x3mQ8wPZ9WxG3CwW3Zr9Hn2Gq7mP6w3wq9Zt";
const OTHER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const VAULT = "CiNmas621VuyofiDSrEPfTXHKrdZuB6jMKECyNiMpLXE";
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const NOW = 1_800_000_000_000;
const IP = "203.0.113.7";
const KEY = "K";

const sharedStore = () => ({ ...createMemoryGuardStore(), durability: "DURABLE_MULTI_WRITER" });
const allClear = async (addresses) => ({ paused: false, stale: false, marks: Object.fromEntries(addresses.map((a) => [a, "clear"])) });
const proofOf = (address = PAYER) => ({ status: "ok", proof: { sessionId: "s1", chain: "solana", address, method: "solana_siws", expiresAt: new Date(NOW + 86_400_000).toISOString(), via: "proof" } });
const ABSENT = { status: "absent" };

/** Helius stood in: the indexer's and the node's answers in the shapes the SDK reads. */
const jsonOf = (text) => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null; // a proof's body is ciphertext
  }
};

function heliusAnswer(url, body) {
  const rpc = new URL(String(url)).pathname === "/";
  const context = { blockTime: 1_764_400_000, slot: 5 };
  let result = "fine";
  if (rpc && body?.method === "getBalance") result = { context: { slot: 5 }, value: 4_000_000 };
  else if (rpc && body?.method === "getSlot") result = 5;
  else if (!rpc && body?.method === "getUserRecords") result = { context, records: body.params.owners.map(() => null) };
  else if (!rpc && body) result = { context, data: [], paginationToken: null };
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? null, result }), { status: 200, headers: { "content-type": "application/json" } });
}

/** The relay as it runs on `network`, with Helius, the wallet proof and the gate stood in. */
function stand(network, { proof = ABSENT, gate = allClear, budget, signals = [], now = () => NOW } = {}) {
  const store = sharedStore();
  const upstream = [];
  const deps = {
    fetch: async (url, init) => {
      const text = init?.body ? new TextDecoder().decode(init.body) : null;
      const read = jsonOf(text);
      upstream.push({ url: String(url), text, method: read?.method ?? null });
      return heliusAnswer(url, read);
    },
    store: () => store,
    limiter: new FixedWindowLimiter({ limit: 10_000, windowMs: 60_000, maxKeys: 100, now }),
    now,
    walletProof: async () => proof,
    gate,
    budget,
    signal: (signal) => signals.push(signal),
  };
  const call = (target, { method = "GET", path = [], search = "", headers = {}, body } = {}) => {
    const request = new Request(`https://ryntra.io/api/v1/privacy/${network}/${target}${path.length ? `/${path.join("/")}` : ""}${search}`, {
      method,
      headers: { "sec-fetch-site": "same-origin", "x-forwarded-for": IP, ...headers },
      body,
    });
    return relayCall(request, { network, key: KEY, target, path }, deps);
  };
  const rpc = (payload, headers = {}) => call("rpc", { method: "POST", body: JSON.stringify(payload), headers: { "content-type": "application/json", ...headers } });
  const indexer = (name, params, headers = {}) =>
    call("spr", { method: "POST", path: [name], body: JSON.stringify({ id: "test-account", jsonrpc: "2.0", method: name, params }), headers: { "content-type": "application/json", ...headers } });
  const post = (body, headers = {}) => call("session", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
  const walletSession = async () => ({ [RELAY_SESSION_HEADER]: (await (await call("session")).json()).token });
  return { call, rpc, indexer, post, walletSession, upstream, store, signals, deps };
}

/** A fresh private link: its seed, its address, and its key's signature of a challenge. */
async function linkOf() {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const signer = await sdk.createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(seed));
  const sign = async (message) => new Uint8Array(await sdk.signBytes(signer.keyPair.privateKey, message));
  const signed = async (challenge) => Buffer.from(await sign(linkProofMessage(challenge))).toString("base64url");
  return { seed, address: String(signer.address), sign, signed };
}

/** A link's session, asked as the page asks: a challenge, the link's signature, the token. */
async function linkSession(relay, link, headers = {}) {
  const { challenge } = await (await relay.post({ link: link.address }, headers)).json();
  const given = await relay.post({ link: link.address, challenge, signature: await link.signed(challenge) }, headers);
  return given.ok ? { [RELAY_SESSION_HEADER]: (await given.json()).token, ...headers } : null;
}

const ix = (programAddress, data, accounts = [{ address: PAYER, role: 3 }, { address: VAULT, role: 1 }]) => ({ programAddress, accounts, data: new Uint8Array(data) });

/** A wire transaction as the SDK encodes it (signatures zeroed: the relay reads, Helius verifies). */
function wire(instructions, payer = PAYER, version = 1) {
  let message = sdk.pipe(
    sdk.createTransactionMessage({ version }),
    (m) => sdk.setTransactionMessageFeePayer(payer, m),
    (m) => sdk.setTransactionMessageLifetimeUsingBlockhash({ blockhash: BLOCKHASH, lastValidBlockHeight: 1n }, m),
  );
  for (const instruction of instructions) message = sdk.appendTransactionMessageInstruction(instruction, message);
  return new Uint8Array(sdk.getTransactionEncoder().encode(sdk.compileTransaction(message)));
}
const send = (bytes) => ({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [Buffer.from(bytes).toString("base64"), { encoding: "base64", preflightCommitment: "confirmed" }] });

const DEPOSIT = [15, 1, 0, 1, 0];
const TRANSACT = [16, 9, 9];

/* ---------------- A. a link is read without a sign-in ---------------- */

/** The page's SDK client and keeper, every call going to the relay in this process — as `sdk.client.ts` wires them. */
async function pageOf(relay, link) {
  const origin = "https://ryntra.io";
  const net = "mainnet";
  const viaRelay = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const [target, ...path] = url.pathname.replace(`/api/v1/privacy/${net}/`, "").split("/");
    const headers = { ...Object.fromEntries(new Headers(init?.headers)), "content-type": "application/json" };
    return relay.call(target, { method: init?.method ?? "GET", path, search: url.search, headers, body: init?.body });
  };
  const keeper = relayKeeper({ fetch: viaRelay, now: () => NOW, sessionUrl: `${origin}/api/v1/privacy/${net}/session` });
  if (link) keeper.withLink(async () => ({ address: link.address, sign: link.sign }));
  const relayFetch = (input, init) =>
    keeper.call((token) => {
      const headers = new Headers(init?.headers);
      if (token) headers.set(RELAY_SESSION_HEADER, token);
      return viaRelay(input, { ...init, headers });
    }, true);
  const client = await sdk.createSprClient({
    solanaRpcUrl: `${origin}/api/v1/privacy/${net}/rpc`,
    solanaRpcSubscriptionsUrl: "wss://api.mainnet-beta.solana.com",
    indexerUrl: `${origin}/api/v1/privacy/${net}/spr`,
    proverUrl: `${origin}/api/v1/privacy/${net}/spr`,
    proverTee: sdk.SignedTeePolicy.forNetwork(net),
    fetch: relayFetch,
  });
  return { ctx: { sdk, client }, keeper };
}

test("A·1 · before: with no proven wallet the mainnet relay gives no session, and a link's page reads nothing", { skip: noBundle }, async () => {
  const relay = stand("mainnet");
  const link = await linkOf();
  // The page as it was: it never named its link to the keeper.
  const page = await pageOf(relay, null);
  assert.equal((await relay.call("session")).status, 401, "no wallet proved in this browser");
  await assert.rejects(readLink(page.ctx, link.seed), "every call comes back 401: «not read»");
  assert.equal(relay.upstream.length, 0, "and nothing reached Helius");
});

test("A·2 · a link is read without a sign-in: its own key proves itself, and the SDK's sync and the balance come back", { skip: noBundle }, async () => {
  const relay = stand("mainnet");
  const link = await linkOf();
  const page = await pageOf(relay, link);
  const state = await readLink(page.ctx, link.seed);
  assert.equal(state.address, link.address);
  assert.equal(state.held, 0n, "an empty ring wallet reads as empty — read, not failed");
  assert.equal(state.feeLeft, 4_000_000n);
  const asked = relay.upstream.map((u) => u.method);
  assert.ok(asked.includes("getShieldedTransactionsByTags") && asked.includes("getEncryptedUtxosByTags") && asked.includes("getBalance"), "the sync's two reads and the link's balance");
  // Every read by tag names the link's own address — that is what ties the session to one link.
  for (const one of relay.upstream.filter((u) => /ByTags$/.test(u.method ?? ""))) assert.ok(JSON.parse(one.text).params.tags.includes(link.address));
  // And whether a wallet takes private payments — the page's next question — passes too.
  assert.deepEqual((await page.ctx.client.getUserRecords([PAYER])).records, [null]);
});

test("A·3 · a proven wallet's session is asked first and held when given: the link proves itself only where no wallet has", { skip: noBundle }, async () => {
  const relay = stand("mainnet", { proof: proofOf() });
  const link = await linkOf();
  const page = await pageOf(relay, link);
  const token = await page.keeper.token();
  assert.equal(isLinkSession(token), false);
  assert.equal(verifyRelaySession({ token, key: KEY, network: "mainnet", address: IP, nowMs: NOW, proven: true }), "ok");
});

/* ---------------- B. the read of one link, and nothing else ---------------- */

test("B·1 · a link's session opens the read of its link — no proof, no transaction, no other address", { skip: noBundle }, async () => {
  const relay = stand("mainnet");
  const link = await linkOf();
  const session = await linkSession(relay, link);
  assert.ok(session);
  const readOnly = async (answer) => {
    const got = await answer;
    assert.equal(got.status, 403);
    assert.equal(got.headers.get(RELAY_REFUSAL_HEADER), "LINK_READ_ONLY");
  };
  assert.equal((await relay.rpc({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [link.address, { commitment: "confirmed" }] }, session)).status, 200);
  assert.equal((await relay.indexer("getEncryptedUtxosByTags", { tags: [link.address, BLOCKHASH], limit: 1000 }, session)).status, 200);
  assert.equal((await relay.indexer("getUserRecords", { owners: [OTHER] }, session)).status, 200);
  assert.equal((await relay.call("policy", { headers: session })).status, 200);
  const before = relay.upstream.length;
  await readOnly(relay.rpc({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [OTHER, { commitment: "confirmed" }] }, session));
  await readOnly(relay.indexer("getEncryptedUtxosByTags", { tags: [OTHER], limit: 1000 }, session));
  await readOnly(relay.indexer("getUserRecords", { owners: [OTHER, PAYER] }, session));
  await readOnly(relay.indexer("getMerkleProofs", { treeAccount: VAULT, leaves: [BLOCKHASH] }, session));
  await readOnly(relay.rpc(send(wire([ix(POOL, TRANSACT)], link.address)), session));
  await readOnly(relay.rpc({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [VAULT, { encoding: "base64" }] }, session));
  await readOnly(relay.call("spr", { method: "POST", path: ["prove", "transfer_2_2"], body: "ciphertext", headers: session }));
  await readOnly(relay.call("spr", { path: ["attestation"], search: "?nonce=ab", headers: session }));
  assert.equal(relay.upstream.length, before, "none of them reached Helius");
});

test("B·2 · a link's token is never a wallet's session, and a wallet's is never a link's", { skip: noBundle }, async () => {
  const link = await linkOf();
  const token = issueLinkSession({ key: KEY, network: "mainnet", address: IP, nowMs: NOW, link: link.address }).token;
  assert.equal(isLinkSession(token), true);
  assert.equal(verifyLinkSession({ token, key: KEY, network: "mainnet", address: IP, nowMs: NOW }), link.address);
  assert.equal(verifyRelaySession({ token, key: KEY, network: "mainnet", address: IP, nowMs: NOW, proven: true }), "malformed");
  assert.equal(relaySessionWallet(token), null, "the link's address is never read as a proven wallet");
  // Another caller, another network, another key, after its time — nothing.
  assert.equal(verifyLinkSession({ token, key: KEY, network: "mainnet", address: "198.51.100.1", nowMs: NOW }), null);
  assert.equal(verifyLinkSession({ token, key: KEY, network: "devnet", address: IP, nowMs: NOW }), null);
  assert.equal(verifyLinkSession({ token, key: "other", network: "mainnet", address: IP, nowMs: NOW }), null);
  assert.equal(verifyLinkSession({ token, key: KEY, network: "mainnet", address: IP, nowMs: NOW + 11 * 60_000 }), null);
  // A token with the link's name swapped for another keeps the old signature: forged.
  const parts = token.split(".");
  assert.equal(verifyLinkSession({ token: [...parts.slice(0, 3), OTHER, ...parts.slice(4)].join("."), key: KEY, network: "mainnet", address: IP, nowMs: NOW }), null);
});

test("B·3 · a challenge is the server's own, for one caller and one link, signed by that link's key, alive for a minute", { skip: noBundle }, async () => {
  const link = await linkOf();
  const stranger = await linkOf();
  const base = { key: KEY, network: "mainnet", address: IP, nowMs: NOW };
  const { challenge } = issueLinkChallenge({ ...base, link: link.address });
  const signature = await link.signed(challenge);
  assert.equal(verifyLinkProof({ ...base, challenge, signature, link: link.address }).ok, true);
  const why = (over) => verifyLinkProof({ ...base, challenge, signature, link: link.address, ...over }).why;
  assert.equal(why({ address: "198.51.100.1" }), "forged", "taken from one address, it opens nothing from another");
  assert.equal(why({ network: "devnet" }), "network");
  assert.equal(why({ nowMs: NOW + 61_000 }), "expired");
  assert.equal(why({ link: stranger.address }), "link", "a challenge for one link is not another's");
  assert.equal(why({ signature: await stranger.signed(challenge) }), "signature", "only the link's own key");
  assert.equal(why({ signature: "x" }), "malformed");
  // A challenge the server did not write: the same shape, another signature.
  assert.equal(why({ challenge: `${challenge.slice(0, -4)}AAAA`, signature: await link.signed(`${challenge.slice(0, -4)}AAAA`) }), "forged");
  // The signed text is the page's own line and the challenge — letters, digits and dots: never a transaction's bytes.
  const text = new TextDecoder().decode(linkProofMessage(challenge));
  assert.ok(text.startsWith(`${LINK_PROOF_DOMAIN}\n`) && text.charCodeAt(0) < 0x80);
  assert.equal(readTransaction(linkProofMessage(challenge)), null);
  assert.equal(signedBy(link.address, linkProofMessage(challenge), new Uint8Array(Buffer.from(signature, "base64url"))), true);
});

test("B·4 · a signed challenge goes once, and sessions are counted per link and per caller", { skip: noBundle }, async () => {
  const relay = stand("mainnet");
  const link = await linkOf();
  const { challenge } = await (await relay.post({ link: link.address })).json();
  const signature = await link.signed(challenge);
  assert.equal((await relay.post({ link: link.address, challenge, signature })).status, 200);
  const again = await relay.post({ link: link.address, challenge, signature });
  assert.equal(again.status, 401, "the same signed challenge opens nothing the second time");
  assert.equal((await again.json()).error, "LINK_PROOF");
  // The same from another address: the challenge was written for the first.
  assert.equal((await relay.post({ link: link.address, challenge, signature }, { "x-forwarded-for": "198.51.100.9" })).status, 401);
  // No more than a handful of sessions a minute for one link.
  // The replay above was counted too: a signed challenge sent again spends the link's minute, not Helius.
  for (let i = 2; i < LINK_SESSION_LIMIT.link; i += 1) assert.ok(await linkSession(relay, link), `session ${i + 1}`);
  const { challenge: next } = await (await relay.post({ link: link.address })).json();
  assert.equal((await relay.post({ link: link.address, challenge: next, signature: await link.signed(next) })).status, 429);
  // Nor for one caller trying link after link.
  const fresh = stand("mainnet");
  for (let i = 0; i < LINK_SESSION_LIMIT.address; i += 1) assert.ok(await linkSession(fresh, await linkOf()));
  assert.equal(await linkSession(fresh, await linkOf()), null, "a caller that walks links is stopped");
  // Devnet asks for no session, so it has no such door.
  assert.equal((await stand("devnet").post({ link: link.address })).status, 405);
  // A body that names no link, or too much of one.
  assert.equal((await relay.post({ link: "nope" })).status, 400);
  assert.equal((await relay.post({ link: link.address, challenge: "x".repeat(2_000) })).status, 413);
});

test("B·5 · a mark is spent once, whichever instance asks, and a store that cannot say spends nothing", async () => {
  const store = sharedStore();
  const input = { network: "mainnet", subject: "link-nonce:abc", untilMs: NOW };
  assert.equal(await spendOnce(store, input), "spent");
  assert.equal(await spendOnce(store, input), "again");
  assert.equal(await spendOnce(store, { ...input, subject: "link-nonce:other" }), "spent");
  assert.equal(await spendOnce(createMemoryGuardStore(), input), "unavailable", "a store of one instance is no answer");
  const row = await store.versioned(RELAY_COLLECTION).get(relayQuotaKey("mainnet", input.subject, Math.floor(NOW / RELAY_LIMIT.windowMs) * RELAY_LIMIT.windowMs));
  assert.equal(row.used, 1, "kept as a minute's row: swept with that minute, never by hand");
});

test("B·6 · the link's rules, as a table", () => {
  const LINK = PAYER;
  const refusal = (method, target, path, body) => linkCallRefusal({ method, target, path, body, link: LINK });
  assert.equal(refusal("GET", "policy", [], null), null);
  assert.equal(refusal("POST", "rpc", [], { method: "getSlot", params: [] }), null);
  assert.equal(refusal("POST", "rpc", [], { method: "getBalance", params: [LINK] }), null);
  assert.equal(refusal("POST", "rpc", [], { method: "getBalance", params: [OTHER] }), "address");
  for (const method of ["sendTransaction", "simulateTransaction", "getAccountInfo", "getMultipleAccounts", "getProgramAccounts", "getTransaction", "getSignatureStatuses", "getTokenAccountsByOwner", "getLatestBlockhash"]) {
    assert.equal(refusal("POST", "rpc", [], { method, params: [LINK] }), "method", method);
  }
  assert.equal(refusal("POST", "spr", ["getShieldedTransactionsByTags"], { method: "getShieldedTransactionsByTags", params: { tags: [LINK, OTHER] } }), null);
  assert.equal(refusal("POST", "spr", ["getShieldedTransactionsByTags"], { method: "getShieldedTransactionsByTags", params: { tags: [OTHER] } }), "tags");
  assert.equal(refusal("POST", "spr", ["getShieldedTransactionsByTags"], { method: "getShieldedTransactionsByTags", params: { tags: Array(9).fill(LINK) } }), "tags");
  assert.equal(refusal("POST", "spr", ["getShieldedTransactionsByNullifiers"], { method: "getShieldedTransactionsByNullifiers", params: { nullifiers: [OTHER] } }), null);
  assert.equal(refusal("POST", "spr", ["getUserRecords"], { method: "getUserRecords", params: { owners: [OTHER] } }), null);
  assert.equal(refusal("POST", "spr", ["getUserRecords"], { method: "getUserRecords", params: { owners: [OTHER, LINK] } }), "owners");
  assert.equal(refusal("POST", "spr", ["getMerkleProofs"], { method: "getMerkleProofs", params: {} }), "method");
  assert.equal(refusal("POST", "spr", ["prove", "transfer_2_2"], null), "route");
  assert.equal(refusal("GET", "spr", ["attestation"], null), "route");
});

/* ---------------- C. the rules before money, in the relay ---------------- */

const marksOf = (over = {}) => async (addresses) => ({ paused: false, stale: false, ...over, marks: Object.fromEntries(addresses.map((a) => [a, over.marks?.[a] ?? over.all ?? "clear"])) });

async function sentWith(gate, bytes, proof = proofOf()) {
  const relay = stand("mainnet", { proof, gate });
  const answer = await relay.rpc(send(bytes), await relay.walletSession());
  return { refusal: answer.headers.get(RELAY_REFUSAL_HEADER), sent: relay.upstream.some((u) => u.method === "sendTransaction"), body: await answer.json() };
}

test("C·1 · a transaction is held to the list in the relay: a flagged wallet's deposit, a flagged account, a link taken by a flagged wallet", { skip: noBundle }, async () => {
  const deposit = wire([ix(POOL, DEPOSIT)]);
  assert.deepEqual(await sentWith(allClear, deposit).then((r) => [r.refusal, r.sent]), [null, true], "a clear wallet's deposit goes");
  const flaggedWallet = await sentWith(marksOf({ marks: { [PAYER]: "flagged" } }), deposit);
  assert.deepEqual([flaggedWallet.refusal, flaggedWallet.sent], ["GATE_FLAGGED", false], "a changed page cannot step around it");
  assert.ok(flaggedWallet.body.error, "refused as the SDK reads a refusal");
  // A withdrawal names its recipient: a flagged one is refused whoever sends.
  const out = wire([ix(POOL, TRANSACT, [{ address: PAYER, role: 3 }, { address: OTHER, role: 1 }])]);
  assert.deepEqual(await sentWith(marksOf({ marks: { [OTHER]: "flagged" } }), out).then((r) => [r.refusal, r.sent]), ["GATE_FLAGGED_TO", false]);
  // A link taken for a flagged wallet: the link's key pays, the session's wallet is the one it is taken for.
  const link = await linkOf();
  const take = wire([ix(POOL, TRANSACT, [{ address: link.address, role: 3 }, { address: VAULT, role: 1 }])], link.address);
  assert.deepEqual(await sentWith(marksOf({ marks: { [PAYER]: "flagged" } }), take).then((r) => [r.refusal, r.sent]), ["GATE_FLAGGED_TO", false]);
  assert.deepEqual(await sentWith(allClear, take).then((r) => [r.refusal, r.sent]), [null, true]);
  // A flagged wallet's route of a private trade does not go either.
  const route = wire([ix(JUPITER, [1, 2, 3])], PAYER, 0);
  assert.deepEqual(await sentWith(marksOf({ marks: { [PAYER]: "flagged" } }), route).then((r) => [r.refusal, r.sent]), ["GATE_BACK_ONLY", false]);
});

test("C·2 · the way back stays open — flagged, paused or unanswered — and the pause holds deposits", { skip: noBundle }, async () => {
  const back = wire([ix(POOL, TRANSACT)]);
  const deposit = wire([ix(POOL, DEPOSIT)]);
  for (const gate of [marksOf({ marks: { [PAYER]: "flagged" } }), marksOf({ all: "unchecked" }), marksOf({ all: "unchecked", stale: true }), marksOf({ paused: true }), async () => null, async () => Promise.reject(new Error("down"))]) {
    assert.deepEqual(await sentWith(gate, back).then((r) => [r.refusal, r.sent]), [null, true]);
  }
  assert.deepEqual(await sentWith(marksOf({ paused: true }), deposit).then((r) => [r.refusal, r.sent]), ["GATE_PAUSED", false]);
});

test("C·3 · a list with no answer holds what moves money in or on, and says which silence it is", { skip: noBundle }, async () => {
  const deposit = wire([ix(POOL, DEPOSIT)]);
  assert.deepEqual(await sentWith(marksOf({ all: "unchecked" }), deposit).then((r) => [r.refusal, r.sent]), ["GATE_UNCHECKED", false]);
  assert.deepEqual(await sentWith(marksOf({ all: "unchecked", stale: true }), deposit).then((r) => [r.refusal, r.sent]), ["GATE_STALE", false], "a list past its age is said apart");
  assert.deepEqual(await sentWith(async () => null, deposit).then((r) => [r.refusal, r.sent]), ["GATE_UNCHECKED", false], "a gate that gives nothing is never a yes");
  assert.deepEqual(await sentWith(async () => Promise.reject(new Error("down")), deposit).then((r) => [r.refusal, r.sent]), ["GATE_UNCHECKED", false]);
  // A link's fee top-up is part of a send: held too. Turning the balance on moves nothing: it goes.
  const topUp = wire([sdk.getTransferSolInstruction({ source: { address: PAYER }, destination: OTHER, amount: 5_000_000n })], PAYER, 0);
  assert.deepEqual(await sentWith(marksOf({ all: "unchecked" }), topUp).then((r) => [r.refusal, r.sent]), ["GATE_UNCHECKED", false]);
  const enable = wire([ix(REGISTRY, [0, 1])]);
  assert.deepEqual(await sentWith(marksOf({ all: "unchecked" }), enable).then((r) => [r.refusal, r.sent]), [null, true]);
  // A private trade's route moves nothing into the ring: a silent list does not hold it.
  const route = wire([ix(JUPITER, [1, 2, 3])], PAYER, 0);
  assert.deepEqual(await sentWith(marksOf({ all: "unchecked" }), route).then((r) => [r.refusal, r.sent]), [null, true]);
  // But a deposit does not step around the silence behind a route program beside it.
  const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
  const besideRoute = wire([ix(POOL, DEPOSIT), ix(MEMO, [1])]);
  assert.deepEqual(await sentWith(marksOf({ all: "unchecked" }), besideRoute).then((r) => [r.refusal, r.sent]), ["GATE_UNCHECKED", false]);
  assert.deepEqual(await sentWith(marksOf({ all: "unchecked", stale: true }), besideRoute).then((r) => [r.refusal, r.sent]), ["GATE_STALE", false]);
  assert.deepEqual(await sentWith(allClear, besideRoute).then((r) => [r.refusal, r.sent]), [null, true]);
  // A link being taken is not held by a silent list: that money left its sender when the link was made.
  const link = await linkOf();
  const take = wire([ix(POOL, TRANSACT, [{ address: link.address, role: 3 }, { address: VAULT, role: 1 }])], link.address);
  assert.deepEqual(await sentWith(marksOf({ all: "unchecked", stale: true }), take).then((r) => [r.refusal, r.sent]), [null, true]);
  assert.deepEqual(await sentWith(async () => null, take).then((r) => [r.refusal, r.sent]), [null, true]);
});

test("C·4 · the gate's reading of a transaction, as a table", { skip: noBundle }, () => {
  const read = (instructions, payer = PAYER, version = 1) => readTransaction(wire(instructions, payer, version));
  const deposit = read([ix(POOL, DEPOSIT)]);
  const back = read([ix(POOL, TRANSACT)]);
  assert.deepEqual([...RING_DEPOSIT_TAGS], [15, 18], "the SDK's own tags for `deposit` and `ringDeposit`");
  assert.equal(depositsIn(deposit), true);
  assert.equal(depositsIn(back), false);
  assert.equal(ownWayBack(back, PAYER), true);
  assert.equal(ownWayBack(back, OTHER), false, "paid by another: not this wallet's own");
  assert.equal(ownWayBack(back, null), false);
  assert.equal(ownWayBack(deposit, PAYER), false);
  assert.equal(ownWayBack(read([ix(POOL, TRANSACT), ix(POOL, DEPOSIT)]), PAYER), false, "a deposit beside it");
  assert.equal(ownWayBack(read([ix(POOL, TRANSACT), ix(REGISTRY, [0])]), PAYER), false, "the registry beside it");
  assert.equal(ownWayBack(read([ix(POOL, [17, 1])]), PAYER), true, "a merge of one's own");
  const two = read([ix(POOL, TRANSACT, [{ address: PAYER, role: 3 }, { address: OTHER, role: 3 }])]);
  assert.equal(two.signers, 2);
  assert.equal(ownWayBack(two, PAYER), false, "signed by two: not the wallet's alone");
  assert.equal(movesNothing(read([ix(REGISTRY, [0])])), true);
  assert.equal(movesNothing(back), false);
  assert.deepEqual(gateParties(back, PAYER).slice(0, 1), [PAYER]);
  assert.ok(gateParties(back, OTHER).includes(OTHER) && gateParties(back, OTHER).includes(VAULT) && gateParties(back, OTHER).includes(POOL), "the wallet and every account named");
  // The verdicts.
  const state = (marks, more = {}) => ({ paused: false, stale: false, marks, ...more });
  const clear = Object.fromEntries(gateParties(deposit, PAYER).map((a) => [a, "clear"]));
  assert.equal(relayGateRefusal({ read: deposit, wallet: PAYER, state: state(clear), ring: true }), null);
  assert.equal(relayGateRefusal({ read: deposit, wallet: PAYER, state: state({}), ring: true }), "GATE_UNCHECKED", "an address missing from the answer is not clear");
  assert.equal(relayGateRefusal({ read: deposit, wallet: PAYER, state: state({}, { stale: true }), ring: true }), "GATE_STALE");
  assert.equal(relayGateRefusal({ read: deposit, wallet: PAYER, state: state({ ...clear, [PAYER]: "flagged" }), ring: true }), "GATE_FLAGGED");
  assert.equal(relayGateRefusal({ read: deposit, wallet: PAYER, state: state({ ...clear, [VAULT]: "flagged" }), ring: true }), "GATE_FLAGGED_TO");
  assert.equal(relayGateRefusal({ read: deposit, wallet: PAYER, state: state(clear, { paused: true }), ring: true }), "GATE_PAUSED");
  assert.equal(relayGateRefusal({ read: back, wallet: PAYER, state: state({ [PAYER]: "flagged" }), ring: true }), null);
  assert.equal(relayGateRefusal({ read: read([ix(REGISTRY, [0])]), wallet: PAYER, state: state({ ...clear, [REGISTRY]: "clear", [PAYER]: "flagged" }), ring: true }), "GATE_BACK_ONLY");
});

test("C·5 · taking a link asks the rules before anything is built", async () => {
  const asked = [];
  const built = [];
  const gateOf = (marks) => ({ ask: async (addresses) => (asked.push(addresses), { paused: false, cap: null, marks }), landed: () => undefined });
  const ctxOf = (gate) => ({ gate, client: {}, sdk: { buildTransferTransaction: async () => (built.push("transfer"), Promise.reject(new Error("stop"))), buildWithdrawalTransaction: async () => (built.push("withdrawal"), Promise.reject(new Error("stop"))) } });
  const state = { address: OTHER, held: 5n, feeLeft: 0n, book: { wallet: {} }, link: { address: OTHER, keys: {}, signer: {} } };
  const code = (run) => run.then(() => "passed", (error) => (error instanceof PrivateError ? error.code : "built"));
  assert.equal(await code(takeLink(ctxOf(gateOf({ [OTHER]: "clear", [PAYER]: "flagged" })), state, PAYER, "wallet")), "GATE_FLAGGED_TO");
  assert.deepEqual(built, [], "nothing was built for a wallet the list marks");
  assert.deepEqual(asked[0], [OTHER, PAYER], "the link's address and the wallet it goes to");
  // A list that does not answer does not close a link: its money left the sender already.
  assert.equal(await code(takeLink(ctxOf(gateOf({ [OTHER]: "clear", [PAYER]: "unchecked" })), state, PAYER, "private")), "built");
  assert.equal(await code(takeLink(ctxOf({ ask: async () => null, landed: () => undefined }), state, PAYER, "private")), "built", "nor does a gate that gives nothing");
  assert.equal(await code(takeLink(ctxOf(gateOf({ [OTHER]: "clear", [PAYER]: "clear" })), state, PAYER, "wallet")), "built", "a clear one goes on to be built");
  assert.deepEqual(built, ["transfer", "transfer", "withdrawal"]);
});

/* ---------------- D. the network's ceiling ---------------- */

test("D·1 · the ceilings are settings with defaults, never none; the day is UTC and the cycle turns on its day", () => {
  assert.deepEqual(relayBudget({}), RELAY_BUDGET_DEFAULT);
  const set = relayBudget({ RYNTRA_PRIVATE_RELAY_PROOFS_DAY: "50", RYNTRA_PRIVATE_RELAY_READS_CYCLE: "9_000", RYNTRA_PRIVATE_RELAY_CYCLE_DAY: "1" });
  assert.equal(set.day.proofs, 50);
  assert.equal(set.cycle.reads, 9_000);
  assert.equal(set.cycleDay, 1);
  for (const bad of ["0", "-5", "none", "", "1e9", "99999999999", "off"]) assert.equal(relayBudget({ RYNTRA_PRIVATE_RELAY_PROOFS_DAY: bad }).day.proofs, RELAY_BUDGET_DEFAULT.day.proofs, `«${bad}» keeps the default`);
  assert.equal(relayBudget({ RYNTRA_PRIVATE_RELAY_CYCLE_DAY: "31" }).cycleDay, 26, "a day not every month has keeps the default");
  const at = Date.UTC(2026, 10, 29, 15, 30);
  assert.equal(dayStart(at), Date.UTC(2026, 10, 29));
  assert.equal(cycleStart(at, 26), Date.UTC(2026, 10, 26));
  assert.equal(cycleStart(Date.UTC(2026, 10, 25, 23, 59), 26), Date.UTC(2026, 9, 26));
  assert.equal(cycleStart(Date.UTC(2027, 0, 3), 26), Date.UTC(2026, 11, 26), "over the year's end");
  assert.ok(budgetKey("mainnet", "day", "proofs").startsWith("mainnet:budget:"), "no prefix of a minute's rows or of the ledger");
});

test("D·2 · every caller together stops at the ceiling; a signal goes at 70 % and 90 % and once when it is spent", async () => {
  const store = sharedStore();
  const budget = { day: { proofs: 10, reads: 1_000 }, cycle: { proofs: 1_000, reads: 10_000 }, cycleDay: 26 };
  const signals = [];
  const one = (nowMs = NOW) => consumeRelayBudget(store, { network: "mainnet", kind: "proofs", nowMs, budget, signal: (s) => signals.push(s) });
  for (let i = 0; i < 10; i += 1) assert.equal((await one()).kind, "counted", `proof ${i + 1}`);
  assert.deepEqual(signals.map((s) => [s.share, s.used, s.window]), [[70, 7, "day"], [90, 9, "day"]]);
  const spent = await one();
  assert.equal(spent.kind, "spent");
  assert.equal(spent.window, "day");
  assert.ok(spent.retryAfterSeconds > 0 && spent.retryAfterSeconds <= 86_400);
  await one();
  assert.deepEqual(signals.filter((s) => s.share === 100).length, 1, "«spent» is said once a window");
  assert.match(budgetLine(signals[0]), /^privacy relay budget: 70% network=mainnet window=day kind=proofs used=7 limit=10$/);
  // The refused proofs spent nothing of the cycle either.
  const use = await readRelayBudget(store, { network: "mainnet", nowMs: NOW, budget });
  assert.deepEqual(use.filter((u) => u.kind === "proofs").map((u) => [u.window, u.used]), [["day", 10], ["cycle", 10]]);
  // Reads have their own count; the next day opens the day again, the cycle goes on.
  assert.equal((await consumeRelayBudget(store, { network: "mainnet", kind: "reads", nowMs: NOW, budget })).kind, "counted");
  assert.equal((await one(NOW + 86_400_000)).kind, "counted");
  const next = await readRelayBudget(store, { network: "mainnet", nowMs: NOW + 86_400_000, budget });
  assert.deepEqual(next.filter((u) => u.kind === "proofs").map((u) => [u.window, u.used]), [["day", 1], ["cycle", 11]]);
  // Devnet is not counted; a store of one instance refuses.
  assert.equal((await consumeRelayBudget(store, { network: "devnet", kind: "proofs", nowMs: NOW, budget })).kind, "local");
  assert.equal((await consumeRelayBudget(createMemoryGuardStore(), { network: "mainnet", kind: "proofs", nowMs: NOW, budget })).kind, "refused");
});

test("D·3 · no one address takes the day; past the network's ceiling the relay says so, sends nothing and gives the call back", { skip: noBundle }, async () => {
  // A day of ten reads: one address may take a fifth of it — two — and the last fifth of the day is kept for callers
  // who have used little: a caller's second read stops at eight, a first read passes up to ten.
  const budget = { day: { proofs: 5, reads: 10, linkReads: 5 }, cycle: { proofs: 100, reads: 100, linkReads: 100 }, cycleDay: 26 };
  const relay = stand("mainnet", { proof: proofOf(), budget });
  const from = async (ip) => ({ [RELAY_SESSION_HEADER]: (await (await relay.call("session", { headers: { "x-forwarded-for": ip } })).json()).token, "x-forwarded-for": ip });
  const slot = (session) => relay.rpc({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] }, session);
  const first = await from(IP);
  assert.equal((await slot(first)).status, 200);
  assert.equal((await slot(first)).status, 200);
  const share = await slot(first);
  assert.equal(share.status, 429, "the third read of one address: its share of the day is spent");
  assert.equal(share.headers.get(RELAY_REFUSAL_HEADER), "RELAY_BUDGET");
  assert.ok(Number(share.headers.get("retry-after")) > 0);
  assert.equal(relay.upstream.length, 2, "nothing past it reached Helius");
  const minute = Math.floor(NOW / RELAY_LIMIT.windowMs) * RELAY_LIMIT.windowMs;
  assert.equal((await relay.store.versioned(RELAY_COLLECTION).get(relayQuotaKey("mainnet", `address:${IP}`, minute))).used, 2, "the refused call is not in its caller's minute");
  assert.deepEqual((await readRelayBudget(relay.store, { network: "mainnet", nowMs: NOW, budget })).filter((u) => u.kind === "reads").map((u) => u.used), [2, 2], "nor in the network's day or cycle");
  // The rest of the day is everyone else's: three more addresses bring it to eight.
  for (const ip of ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) {
    const session = await from(ip);
    assert.equal((await slot(session)).status, 200);
    assert.equal((await slot(session)).status, 200);
  }
  // The last two are the reserve: a caller's first read of the day passes, its second does not.
  const fifth = await from("198.51.100.4");
  assert.equal((await slot(fifth)).status, 200, "a first read: within the reserve");
  const heavy = await slot(fifth);
  assert.equal(heavy.status, 429, "a second: the open part of the day is spent");
  assert.equal(heavy.headers.get(RELAY_REFUSAL_HEADER), "RELAY_BUDGET");
  assert.equal((await slot(await from("198.51.100.5"))).status, 200, "another caller's first read still passes");
  const over = await slot(await from("198.51.100.6"));
  assert.equal(over.status, 429, "the ceiling itself");
  assert.equal(over.headers.get(RELAY_REFUSAL_HEADER), "RELAY_BUDGET");
  assert.equal(relay.upstream.length, 10);
  assert.deepEqual(relay.signals.map((s) => `${s.kind}:${s.window}:${s.share}`), ["reads:day:70", "reads:day:90", "reads:day:100"], "the signal names the network's count, never a caller's share");
  // Proofs are counted apart: the reads being spent does not spend them.
  const prove = (session) => relay.call("spr", { method: "POST", path: ["prove", "transfer_2_2"], body: "ciphertext", headers: session });
  assert.equal((await prove(first)).status, 200);
  assert.equal((await prove(first)).headers.get(RELAY_REFUSAL_HEADER), "RELAY_BUDGET", "one address's share of the day's proofs");
  // A link's session spends a count of its own: it reads while the wallets' reads are spent, and never spends them.
  const link = await linkOf();
  const asLink = await linkSession(relay, link, { "x-forwarded-for": "198.51.100.9" });
  const balance = () => relay.rpc({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [link.address, { commitment: "confirmed" }] }, asLink);
  assert.equal((await balance()).status, 200);
  assert.equal((await balance()).headers.get(RELAY_REFUSAL_HEADER), "RELAY_BUDGET", "its own share of the links' day");
  const use = Object.fromEntries((await readRelayBudget(relay.store, { network: "mainnet", nowMs: NOW, budget })).filter((u) => u.window === "day").map((u) => [u.kind, u.used]));
  assert.deepEqual(use, { proofs: 1, reads: 10, linkReads: 1 });
  // The policy file is not Helius's: it is not counted.
  assert.equal((await relay.call("policy", { headers: first })).status, 200);
});

test("D·4 · a caller's share of the day is its own row, taken back with a refused call and gone with the day", async () => {
  const store = sharedStore();
  const budget = { day: { proofs: 10, reads: 10, linkReads: 10 }, cycle: { proofs: 3, reads: 100, linkReads: 100 }, cycleDay: 26 };
  assert.equal(addressShare(RELAY_BUDGET_DEFAULT, "reads"), 3_000, "a fifth of the day");
  assert.equal(lightFloor(RELAY_BUDGET_DEFAULT, "reads"), 300, "«little»: a tenth of one's own share");
  assert.equal(lightFloor(RELAY_BUDGET_DEFAULT, "proofs"), 8);
  assert.equal(openCeiling(15_000), 12_000, "a fifth of every ceiling is the reserve");
  assert.equal(openCeiling(1), 1);
  assert.equal(addressShare({ ...budget, day: { ...budget.day, reads: 3 } }, "reads"), 1, "one at least");
  const one = (address, kind = "reads", nowMs = NOW) => consumeRelayBudget(store, { network: "mainnet", kind, nowMs, budget, address });
  assert.equal((await one("a")).kind, "counted");
  assert.equal((await one("a")).kind, "counted");
  assert.deepEqual(await one("a").then((r) => [r.kind, r.window]), ["spent", "address"]);
  assert.equal((await one("b")).kind, "counted", "another address has its own");
  const row = (address, kind = "reads", day = dayStart(NOW)) => store.versioned(RELAY_COLLECTION).get(addressShareKey("mainnet", day, kind, address));
  assert.equal((await row("a")).used, 2);
  assert.doesNotMatch(addressShareKey("mainnet", dayStart(NOW), "reads", "203.0.113.7"), /203\.0\.113\.7/, "no address in the clear");
  // The cycle refuses the fourth proof: the address's share and the day give it back.
  for (const address of ["p1", "p2", "p3"]) assert.equal((await one(address, "proofs")).kind, "counted");
  assert.deepEqual(await one("p4", "proofs").then((r) => [r.kind, r.window]), ["spent", "cycle"]);
  assert.equal((await row("p4", "proofs")).used, 0);
  assert.deepEqual((await readRelayBudget(store, { network: "mainnet", nowMs: NOW, budget })).filter((u) => u.kind === "proofs").map((u) => u.used), [3, 3]);
  // The next day the share opens again, and the daily check removes the day that is over — never the one that runs.
  const tomorrow = NOW + 86_400_000;
  assert.equal((await one("a", "reads", tomorrow)).kind, "counted");
  assert.ok(await sweepAddressShares(store, { network: "mainnet", nowMs: tomorrow }) >= 5);
  assert.equal(await row("a"), undefined);
  assert.equal((await row("a", "reads", dayStart(tomorrow))).used, 1);
  assert.ok(addressSharePrefix("mainnet", dayStart(NOW)).startsWith("mainnet:budget:addr:"), "no prefix of a minute's rows, of the ledger or of the network's counts");
});

/* ---------------- B, after the review: what a link's address and the page's keeper must not let through ---------------- */

test("B·7 · a link's address is written one way and is a real key; a token that comes after the link was closed is dropped", { skip: noBundle }, async () => {
  const link = await linkOf();
  const base = { key: KEY, network: "mainnet", address: IP, nowMs: NOW };
  // The same key written with a leading `1` more is not an address: no second set of counts for one key.
  assert.equal(addressBytes(`1${link.address}`), null);
  assert.ok(addressBytes(link.address));
  // A point of small order «signs» anything without a key: it is never a link.
  const zero = "11111111111111111111111111111111";
  const { challenge } = issueLinkChallenge({ ...base, link: zero });
  assert.equal(signedBy(zero, linkProofMessage(challenge), new Uint8Array(64)), false);
  assert.equal(verifyLinkProof({ ...base, challenge, signature: Buffer.alloc(64).toString("base64url"), link: zero }).ok, false);
  // A follow-up names a handful of nullifiers, not a thousand.
  const many = (n) => linkCallRefusal({ method: "POST", target: "spr", path: ["getShieldedTransactionsByNullifiers"], body: { method: "getShieldedTransactionsByNullifiers", params: { nullifiers: Array(n).fill(BLOCKHASH) } }, link: link.address });
  assert.equal(many(LINK_MAX_NULLIFIERS), null);
  assert.equal(many(LINK_MAX_NULLIFIERS + 1), "nullifiers");
  // The prover and every GET under `spr` are refused from the route alone — before a proof's megabytes are read.
  assert.equal(linkRouteRefusal("POST", "spr", ["prove", "transfer_2_2"]), "route");
  assert.equal(linkRouteRefusal("GET", "spr", ["attestation"]), "route");
  assert.equal(linkRouteRefusal("POST", "spr", ["getUserRecords"]), null);
  assert.equal(linkRouteRefusal("POST", "rpc", []), null);
  assert.equal(linkRouteRefusal("GET", "policy", []), null);
  // The page closes the link while its session is still being asked for: the token that arrives is held by nobody.
  const relay = stand("mainnet");
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const keeper = relayKeeper({
    now: () => NOW,
    sessionUrl: "https://ryntra.io/api/v1/privacy/mainnet/session",
    fetch: async (input, init) => {
      if (init?.method === "POST" && JSON.parse(init.body).challenge) await gate;
      return relay.call("session", { method: init?.method ?? "GET", headers: { "content-type": "application/json" }, body: init?.body });
    },
  });
  keeper.withLink(async () => ({ address: link.address, sign: link.sign }));
  const asked = keeper.token();
  await new Promise((resolve) => setTimeout(resolve, 20));
  keeper.withLink(null);
  release();
  assert.equal(await asked, null, "the ask's own answer is dropped");
  assert.equal(await keeper.token(), null, "and nothing of the closed link is held");
});

/* ---------------- E. the relay's own refusal, for the page's line ---------------- */

test("E·1 · the page keeps the relay's own refusal and takes it once, while it is fresh", () => {
  assert.equal(takeRelayRefusal(NOW), null);
  noteRelayRefusal("GATE_STALE", NOW);
  assert.equal(takeRelayRefusal(NOW + 1_000), "GATE_STALE");
  assert.equal(takeRelayRefusal(NOW + 1_000), null, "once");
  noteRelayRefusal("RELAY_BUDGET", NOW);
  assert.equal(takeRelayRefusal(NOW + REFUSAL_FRESH_MS + 1), null, "an old one belongs to another step");
  noteRelayRefusal("anything else", NOW);
  noteRelayRefusal(null, NOW);
  assert.equal(takeRelayRefusal(NOW), null, "only the relay's own words are kept");
});
