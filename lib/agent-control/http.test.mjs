import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_CONTROL_IP_LIMIT,
  AGENT_CONTROL_PROVEN_IP_LIMIT,
  AGENT_CONTROL_WALLET_LIMIT,
  SOLANA_READ_IP_LIMIT,
  SOLANA_READ_PROVEN_IP_LIMIT,
  SOLANA_READ_WALLET_LIMIT,
  consumeAgentControlRequest,
  consumeSolanaReadRequest,
  createFairRateLimiter,
  provenPrincipalOf,
  readAgentControlJson,
} from "./http.ts";

test("Agent Control JSON reader rejects unsupported, malformed and oversized bodies", async () => {
  assert.deepEqual(
    await readAgentControlJson(new Request("https://ryntra.test", { method: "POST", body: "{}" })),
    { ok: false, status: 415, code: "JSON_REQUIRED" },
  );

  assert.deepEqual(
    await readAgentControlJson(new Request("https://ryntra.test", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "bad" },
      body: "{}",
    })),
    { ok: false, status: 400, code: "INVALID_CONTENT_LENGTH" },
  );

  assert.deepEqual(
    await readAgentControlJson(new Request("https://ryntra.test", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "5" },
      body: "{}",
    }), 4),
    { ok: false, status: 413, code: "BODY_TOO_LARGE" },
  );

  assert.deepEqual(
    await readAgentControlJson(new Request("https://ryntra.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    })),
    { ok: false, status: 400, code: "INVALID_JSON" },
  );
});

test("Agent Control JSON reader accepts bounded UTF-8 JSON", async () => {
  const result = await readAgentControlJson(new Request("https://ryntra.test", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ request: "перевірити" }),
  }));

  assert.deepEqual(result, { ok: true, value: { request: "перевірити" } });
});

test("the warm-instance upstream gate caps concurrency and releases each lease once", async () => {
  const http = await import("./http.ts");
  assert.equal(
    typeof http.WarmInstanceConcurrencyGate,
    "function",
    "the shared Agent Control HTTP boundary must expose the concurrency gate",
  );

  const gate = new http.WarmInstanceConcurrencyGate({
    limit: 2,
    retryAfterSeconds: 3,
  });
  const first = gate.acquire();
  const second = gate.acquire();
  const blocked = gate.acquire();

  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.deepEqual(blocked, { allowed: false, retryAfterSeconds: 3 });
  assert.equal(gate.inFlight, 2);

  first.release();
  first.release();
  assert.equal(gate.inFlight, 1, "a lease can release capacity only once");

  const replacement = gate.acquire();
  assert.equal(replacement.allowed, true, "released capacity is immediately reusable");
  second.release();
  replacement.release();
  assert.equal(gate.inFlight, 0);
});

const stubVerifier = (token) => {
  if (token === "rw-alice") return { subject: { kind: "session", sessionId: "11111111-1111-4111-8111-111111111111" }, admin: false };
  if (token === "rw-bob") return { subject: { kind: "session", sessionId: "22222222-2222-4222-8222-222222222222" }, admin: false };
  if (token === "rt-carol") return { subject: { kind: "wallet", wallet: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, admin: false };
  if (token === "bearer-dan") return { subject: { kind: "session", sessionId: "33333333-3333-4333-8333-333333333333" }, admin: false };
  return null;
};

test("provenPrincipalOf extracts verified bearer, rw/rt cookies, and explicit wallets without trusting forged tokens", () => {
  assert.equal(
    provenPrincipalOf(new Headers({ cookie: "other=1; rw=rw-alice; rt=rt-carol" }), { verify: stubVerifier }),
    "s:11111111-1111-4111-8111-111111111111",
    "rw wallet-proof cookie takes precedence over rt",
  );
  assert.equal(
    provenPrincipalOf(new Headers({ cookie: "rt=rt-carol" }), { verify: stubVerifier }),
    "w:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  );
  assert.equal(
    provenPrincipalOf(new Headers({ authorization: "Bearer bearer-dan", cookie: "rw=rw-alice" }), { verify: stubVerifier }),
    "s:33333333-3333-4333-8333-333333333333",
  );
  assert.equal(
    provenPrincipalOf(new Headers({ authorization: "Bearer forged", cookie: "rw=rw-alice" }), { verify: stubVerifier }),
    null,
    "a forged bearer does not fall through to cookies",
  );
  assert.equal(
    provenPrincipalOf(new Headers({ cookie: "rw=forged" }), { verify: stubVerifier }),
    null,
  );
  assert.equal(
    provenPrincipalOf(new Headers(), { wallet: "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1" }),
    "w:5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1",
  );
});

test("fair rate limiter isolates proven wallets behind a shared NAT IP and enforces anti-abuse ceilings", () => {
  let now = 1_000_000;
  const consume = createFairRateLimiter({
    namespace: "test-fair",
    principalLimit: 3,
    ipLimit: 2,
    provenIpCeiling: 5,
    windowMs: 60_000,
    now: () => now,
  });
  const sharedIp = "198.51.100.42";
  const aliceHeaders = new Headers({ "x-forwarded-for": sharedIp, cookie: "rw=rw-alice" });
  const bobHeaders = new Headers({ "x-forwarded-for": sharedIp, cookie: "rw=rw-bob" });
  const anonHeaders = new Headers({ "x-forwarded-for": sharedIp });

  // Anonymous traffic uses its own IP bucket and does not eat proven wallets' quota.
  assert.equal(consume(anonHeaders, { verify: stubVerifier }).allowed, true);
  assert.equal(consume(anonHeaders, { verify: stubVerifier }).allowed, true);
  assert.equal(consume(anonHeaders, { verify: stubVerifier }).allowed, false);

  // Alice gets her full 3-request proven window on the same NAT IP.
  for (let i = 0; i < 3; i += 1) {
    const decision = consume(aliceHeaders, { verify: stubVerifier });
    assert.equal(decision.allowed, true);
    assert.equal(decision.limit, 3);
  }
  // Alice's rejected excess retries do NOT burn the shared proven-IP ceiling for Bob.
  for (let i = 0; i < 10; i += 1) {
    assert.equal(consume(aliceHeaders, { verify: stubVerifier }).allowed, false);
  }

  // Bob on the exact same NAT IP still gets through until the shared proven-IP ceiling (5 total) trips.
  assert.equal(consume(bobHeaders, { verify: stubVerifier }).allowed, true);
  assert.equal(consume(bobHeaders, { verify: stubVerifier }).allowed, true);
  const ceilingHit = consume(bobHeaders, { verify: stubVerifier });
  assert.equal(ceilingHit.allowed, false);
  assert.equal(ceilingHit.limit, 5);

  // After the window rolls over, both anonymous and proven callers recover cleanly.
  now += 60_001;
  assert.equal(consume(anonHeaders, { verify: stubVerifier }).allowed, true);
  assert.equal(consume(aliceHeaders, { verify: stubVerifier }).allowed, true);
  assert.equal(consume(bobHeaders, { verify: stubVerifier }).allowed, true);
});

test("action and read budgets open past 12/min and 120/min while remaining bounded against abuse", () => {
  assert.equal(AGENT_CONTROL_WALLET_LIMIT, 60);
  assert.equal(AGENT_CONTROL_IP_LIMIT, 60);
  assert.equal(AGENT_CONTROL_PROVEN_IP_LIMIT, 300);
  assert.equal(SOLANA_READ_WALLET_LIMIT, 360);
  assert.equal(SOLANA_READ_IP_LIMIT, 360);
  assert.equal(SOLANA_READ_PROVEN_IP_LIMIT, 1_200);

  // Action budget: 60/min unauthenticated IP allows normal multi-swap sessions without 429, then throttles at 61.
  const actionIp = new Headers({ "x-forwarded-for": "203.0.113.10" });
  for (let i = 0; i < AGENT_CONTROL_IP_LIMIT; i += 1) {
    const res = consumeAgentControlRequest(actionIp);
    assert.equal(res.allowed, true, `action ${i + 1} should be allowed`);
    assert.equal(res.limit, AGENT_CONTROL_IP_LIMIT);
  }
  assert.equal(consumeAgentControlRequest(actionIp).allowed, false, "action 61 must throttle");

  // A proven wallet behind the same IP still has its own 60/min window.
  const provenAction = new Headers({ "x-forwarded-for": "203.0.113.10", cookie: "rw=rw-alice" });
  const firstProven = consumeAgentControlRequest(provenAction, { verify: stubVerifier });
  assert.equal(firstProven.allowed, true);
  assert.equal(firstProven.limit, AGENT_CONTROL_WALLET_LIMIT);

  // Read budget: 360/min allows coin pages and polling without 429, then throttles at 361.
  const readIp = new Headers({ "x-forwarded-for": "203.0.113.11" });
  for (let i = 0; i < SOLANA_READ_IP_LIMIT; i += 1) {
    const res = consumeSolanaReadRequest(readIp);
    assert.equal(res.allowed, true, `read ${i + 1} should be allowed`);
    assert.equal(res.limit, SOLANA_READ_IP_LIMIT);
  }
  assert.equal(consumeSolanaReadRequest(readIp).allowed, false, "read 361 must throttle");
});
