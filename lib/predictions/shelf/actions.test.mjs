// Run from repo root: node --test lib/predictions/shelf/actions.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { SendTransactionError } from "@solana/web3.js";

import { termsOf } from "../pm-amm/action.ts";
import { sealAction } from "../pm-amm/seal.server.ts";
import { ACTION_SIGNABLE_MS, EXIT_TICKETS_A_MINUTE, actionAllowed, actionOpen, actionRequestOf, actionSendAnswer, actionTicketAnswer, groupsAnswer, mineAnswer, numbersAnswer, poolAnswer } from "./action-routes.server.ts";
import { BUY_SIMULATIONS_A_MINUTE } from "./http.server.ts";

/* The shelf's routes for a market created, its result named, liquidity and a pair redeemed: a request read strictly,
   the stop and the limiter that hold new risk and never a way out, the seal between a ticket and its one send. */

const OWNER = "5fyDQGEkupmkacUwG1CSmzfL7e1AUA2uUe7VgvuH63Xx";
const MARKET = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
const SEAL_ENV = { BETA_TOKEN_SECRET: "test-key" };
const post = (body, headers = {}) => new Request("https://ryntra.test/api/predictions/shelf/action", { method: "POST", body: JSON.stringify(body), headers });
const get = (path) => new Request(`https://ryntra.test/api/predictions/shelf/${path}`);
const read = async (response) => ({ status: response.status, body: await response.json() });

const CREATE = { action: "create", owner: OWNER, question: "Will it rain?", endsAt: "2027-01-01T00:00:00Z", openingBps: 6_000, liquidityRaw: "25000000", rule: "Yes if it rains.", source: "https://example.org" };
const EXITS = [
  { action: "resolve", owner: OWNER, market: MARKET, side: "no" },
  { action: "collect", owner: OWNER, market: MARKET },
  { action: "withdraw", owner: OWNER, market: MARKET, shareBps: 10_000 },
  { action: "residuals", owner: OWNER, market: MARKET },
  { action: "redeem", owner: OWNER, market: MARKET },
];
const ADD = { action: "add", owner: OWNER, market: MARKET, amountRaw: "4000000" };

test("an action's request is read strictly: every part present and well formed, or none of it", () => {
  assert.deepEqual(actionRequestOf(CREATE), { action: "create", owner: OWNER, question: "Will it rain?", endTs: 1_798_761_600, openingBps: 6_000, liquidity: 25_000_000n, rule: "Yes if it rains.", source: "https://example.org", collateral: null });
  assert.equal(actionRequestOf({ ...CREATE, endsAt: undefined, endTs: 1_798_761_600 }).endTs, 1_798_761_600);
  assert.deepEqual([actionRequestOf({ ...CREATE, rule: undefined, source: null }).rule, actionRequestOf({ ...CREATE, rule: undefined, source: null }).source], [null, null]);
  assert.equal(actionRequestOf({ ...CREATE, collateral: MARKET }).collateral, MARKET);
  for (const bad of [
    { owner: "x" },
    { question: "" },
    { question: "q".repeat(201) },
    { endsAt: "soon" },
    { openingBps: "6000" },
    { openingBps: 60.5 },
    { liquidityRaw: 25_000_000 },
    { liquidityRaw: "-1" },
    { liquidityRaw: "1.5" },
    { rule: 7 },
    { rule: "r".repeat(1_201) },
    { collateral: "not-an-address" },
    { action: "mint" },
  ]) {
    assert.equal(actionRequestOf({ ...CREATE, ...bad }), null, JSON.stringify(bad));
  }
  assert.deepEqual(actionRequestOf(ADD), { action: "add", owner: OWNER, market: MARKET, amount: 4_000_000n }, "unnamed, the tolerance is the ticket's default");
  assert.deepEqual(actionRequestOf({ ...ADD, slippageBps: 250 }), { action: "add", owner: OWNER, market: MARKET, amount: 4_000_000n, slippageBps: 250 }, "the person's own tolerance of the pool's price");
  for (const bad of [{ slippageBps: -1 }, { slippageBps: 10_001 }, { slippageBps: "100" }, { slippageBps: 1.5 }]) assert.equal(actionRequestOf({ ...ADD, ...bad }), null, JSON.stringify(bad));
  assert.equal(actionRequestOf({ ...ADD, amountRaw: undefined }), null);
  assert.equal(actionRequestOf({ ...ADD, market: "x" }), null);
  assert.deepEqual(actionRequestOf(EXITS[0]), { action: "resolve", owner: OWNER, market: MARKET, side: "no" });
  assert.equal(actionRequestOf({ ...EXITS[0], side: "maybe" }), null);
  assert.deepEqual(actionRequestOf(EXITS[1]), { action: "collect", owner: OWNER, market: MARKET });
  assert.deepEqual(actionRequestOf(EXITS[2]), { action: "withdraw", owner: OWNER, market: MARKET, shareBps: 10_000, redeem: true, redeemHeld: false }, "the pairs a withdrawal mints are redeemed; tokens held before are not, unless asked");
  assert.deepEqual(actionRequestOf({ ...EXITS[2], shareBps: 2_500, redeem: false, slippageBps: 50 }), { action: "withdraw", owner: OWNER, market: MARKET, shareBps: 2_500, redeem: false, redeemHeld: false, slippageBps: 50 });
  assert.equal(actionRequestOf({ ...EXITS[2], redeemHeld: true }).redeemHeld, true);
  for (const bad of [{ shareBps: 0 }, { shareBps: 10_001 }, { shareBps: 12.5 }, { redeem: "yes" }, { redeemHeld: 1 }, { slippageBps: -1 }, { slippageBps: 10_001 }]) assert.equal(actionRequestOf({ ...EXITS[2], ...bad }), null, JSON.stringify(bad));
  assert.deepEqual(actionRequestOf(EXITS[3]), { action: "residuals", owner: OWNER, market: MARKET, redeem: true, redeemHeld: false });
  assert.deepEqual(actionRequestOf(EXITS[4]), { action: "redeem", owner: OWNER, market: MARKET, amount: null }, "every pair held");
  assert.deepEqual(actionRequestOf({ ...EXITS[4], amountRaw: "7" }), { action: "redeem", owner: OWNER, market: MARKET, amount: 7n });
  assert.equal(actionRequestOf({ ...EXITS[4], amountRaw: 7 }), null);
  assert.equal(actionRequestOf(null), null);
  assert.equal(actionRequestOf("create"), null);
});

const ticketFor = (request) => ({
  provider: "pm-amm",
  action: request.action,
  owner: request.owner,
  market: MARKET,
  transaction: "AA==",
  terms: termsOf(
    request.action === "add"
      ? { kind: "add", owner: OWNER, market: { address: MARKET }, amount: request.amount }
      : request.action === "create"
        ? { kind: "create", creator: OWNER, marketId: 5n, endTs: request.endTs, name: request.question, initialPriceBps: request.openingBps, liquidity: request.liquidity, collateralMint: MARKET, memo: null }
        : { kind: "redeem", owner: OWNER, market: { address: MARKET }, amount: 1n },
  ),
});

test("a ticket's route: the stop and the limiter hold a new market and added liquidity, and never a way out", async () => {
  const asked = [];
  const deps = (over = {}) => ({ env: SEAL_ENV, allowed: () => true, now: () => 1_000, ticket: async (request) => (asked.push(request.action), { ok: true, value: ticketFor(request) }), ...over });

  const made = await read(await actionTicketAnswer(post({ intent: ADD }), deps()));
  assert.equal(made.status, 200);
  assert.deepEqual([made.body.ticket.action, made.body.at, made.body.signableMs], ["add", 1_000, ACTION_SIGNABLE_MS]);
  assert.equal(typeof made.body.seal, "string");

  const bad = await read(await actionTicketAnswer(post({ intent: { ...ADD, amountRaw: "1e6" } }), deps()));
  assert.deepEqual([bad.status, bad.body.error], [400, { code: "VALIDATION_ERROR", reason: "intent" }]);
  assert.equal((await read(await actionTicketAnswer(post({}), deps()))).status, 400);

  /* The shelf's stop. */
  const stopped = { ...SEAL_ENV, RYNTRA_PREDICTIONS: "closed" };
  asked.length = 0;
  for (const intent of [CREATE, ADD]) {
    const held = await read(await actionTicketAnswer(post({ intent }), deps({ env: stopped })));
    assert.deepEqual([held.status, held.body.error], [503, { code: "UNAVAILABLE", reason: "closed" }], intent.action);
  }
  assert.deepEqual(asked, [], "new risk is not built while stopped");
  for (const intent of EXITS) assert.equal((await read(await actionTicketAnswer(post({ intent }), deps({ env: stopped })))).status, 200, `${intent.action} is a way out`);
  assert.deepEqual(asked, EXITS.map((e) => e.action));
  assert.deepEqual(["create", "add"].map((k) => actionOpen(k, stopped)), [false, false]);
  assert.deepEqual(["resolve", "collect", "withdraw", "residuals", "redeem"].map((k) => actionOpen(k, stopped)), [true, true, true, true, true]);
  assert.equal(actionOpen("create", {}), true, "open unless closed");

  /* New risk is counted by the asker's address. A way out is counted apart, by that address and the wallet together,
     at a pace a form cannot reach — and what anyone else asks never uses up a person's own. */
  const consumed = [];
  const limiter = { consume: (key) => (consumed.push(key), { allowed: consumed.length <= 2 }) };
  const from = (ip) => post({}, { "x-forwarded-for": ip });
  assert.equal(actionAllowed(from("10.0.0.1"), "create", OWNER, limiter), true);
  assert.equal(actionAllowed(from("10.0.0.1"), "add", OWNER, limiter), true);
  assert.equal(actionAllowed(from("10.0.0.1"), "add", OWNER, limiter), false);
  actionAllowed(from("10.0.0.1"), "withdraw", OWNER, limiter);
  assert.deepEqual(consumed, ["10.0.0.1", "10.0.0.1", "10.0.0.1", `10.0.0.1|${OWNER}`]);
  for (let i = 0; i < BUY_SIMULATIONS_A_MINUTE; i += 1) assert.equal(actionAllowed(from("10.9.9.9"), "create", OWNER), true, "a person never reaches the pace");
  assert.equal(actionAllowed(from("10.9.9.9"), "create", OWNER), false);
  assert.ok(EXIT_TICKETS_A_MINUTE > 133, "more than a form that rebuilds after every pause in typing can ask");
  for (let i = 0; i < EXIT_TICKETS_A_MINUTE; i += 1) assert.equal(actionAllowed(from("10.9.9.9"), i % 2 ? "withdraw" : "redeem", OWNER), true, "new risk used up does not touch a way out");
  assert.equal(actionAllowed(from("10.9.9.9"), "collect", OWNER), false, "a script that hammers one wallet's exit is slowed");
  assert.equal(actionAllowed(from("10.9.9.9"), "collect", MARKET), true, "another wallet from the same address is not");
  assert.equal(actionAllowed(from("10.7.7.7"), "collect", OWNER), true, "and the wallet's own person, from their own address, is never held by it");
  const busy = await read(await actionTicketAnswer(post({ intent: CREATE }), deps({ allowed: () => false })));
  assert.deepEqual([busy.status, busy.body.error.code], [429, "RATE_LIMITED"]);

  /* pm-AMM's own refusal reaches the person in its one line; without the server's key there is no ticket. */
  const refused = await read(await actionTicketAnswer(post({ intent: EXITS[0] }), deps({ ticket: async () => ({ ok: false, code: "FORBIDDEN", message: "Only the wallet that created the market names its result." }) })));
  assert.deepEqual([refused.status, refused.body.error], [403, { code: "FORBIDDEN", reason: "Only the wallet that created the market names its result." }]);
  const odd = await read(await actionTicketAnswer(post({ intent: EXITS[0] }), deps({ ticket: async () => ({ ok: false, code: "SOMETHING_ELSE", message: "x" }) })));
  assert.equal(odd.body.error.code, "PROVIDER_UNAVAILABLE");
  const keyless = await read(await actionTicketAnswer(post({ intent: ADD }), deps({ env: {} })));
  assert.deepEqual([keyless.status, keyless.body.error], [503, { code: "UNAVAILABLE", reason: "seal" }]);
});

test("a send's route: only the server's own sealed terms, fresh; the wallet's bytes held to them; sent once", async () => {
  const terms = ticketFor({ action: "add", owner: OWNER, amount: 4_000_000n }).terms;
  const exit = ticketFor({ action: "redeem", owner: OWNER }).terms;
  const seal = sealAction(terms, 46_000, SEAL_ENV);
  const sent = [];
  const accepted = [];
  const deps = (over = {}) => ({
    env: SEAL_ENV,
    now: () => 1_000,
    accept: async (t, signed) => (accepted.push([t.kind, signed]), { ok: true, value: { wire: Uint8Array.of(1, 2, 3), signature: "SIG" } }),
    send: async (wire) => (sent.push([...wire]), "LANDED"),
    ...over,
  });
  const ok = await read(await actionSendAnswer(post({ seal, signed: "c2lnbmVk" }), deps()));
  assert.deepEqual([ok.status, ok.body], [200, { signature: "LANDED" }]);
  assert.deepEqual([accepted, sent], [[["add", "c2lnbmVk"]], [[1, 2, 3]]], "the bytes the check accepted are the bytes sent");

  for (const body of [{}, { seal }, { seal, signed: 7 }, { seal: 7, signed: "x" }, { seal, signed: "x".repeat(4_001) }]) {
    assert.equal((await read(await actionSendAnswer(post(body), deps()))).status, 400, JSON.stringify(body).slice(0, 40));
  }
  const [head, tag] = seal.split(".");
  const forged = `${Buffer.from(JSON.stringify({ terms: { ...terms, amount: "9000000" }, until: 46_000 })).toString("base64url")}.${tag}`;
  const tampered = await read(await actionSendAnswer(post({ seal: forged, signed: "x" }), deps()));
  assert.deepEqual([tampered.status, tampered.body.error], [422, { code: "ORDER_REFUSED", reason: "signed:SEAL" }]);
  assert.equal((await read(await actionSendAnswer(post({ seal: `${head}.AAAA`, signed: "x" }), deps()))).body.error.reason, "signed:SEAL");
  assert.equal((await read(await actionSendAnswer(post({ seal, signed: "x" }), deps({ env: {} })))).body.error.reason, "signed:SEAL", "no key, nothing is sent");
  const aged = await read(await actionSendAnswer(post({ seal, signed: "x" }), deps({ now: () => 46_001 })));
  assert.deepEqual([aged.status, aged.body.error], [409, { code: "QUOTE_EXPIRED", reason: "aged" }]);

  /* New risk sealed before the stop is not sent; a way out sealed before it is. */
  const stopped = { ...SEAL_ENV, RYNTRA_PREDICTIONS: "closed" };
  sent.length = 0;
  const held = await read(await actionSendAnswer(post({ seal, signed: "x" }), deps({ env: stopped })));
  assert.deepEqual([held.status, held.body.error, sent], [503, { code: "UNAVAILABLE", reason: "closed" }, []]);
  const out = await read(await actionSendAnswer(post({ seal: sealAction(exit, 46_000, SEAL_ENV), signed: "x" }), deps({ env: stopped })));
  assert.deepEqual([out.status, out.body, sent.length], [200, { signature: "LANDED" }, 1]);

  /* The check's refusal is the answer and nothing is sent; a node's refusal is said; no answer is the chain's to tell. */
  sent.length = 0;
  const refused = await read(await actionSendAnswer(post({ seal, signed: "x" }), deps({ accept: async () => ({ ok: false, code: "ORDER_REFUSED", message: "signed:AMOUNT" }) })));
  assert.deepEqual([refused.status, refused.body.error, sent], [422, { code: "ORDER_REFUSED", reason: "signed:AMOUNT" }, []]);
  const node = await read(
    await actionSendAnswer(
      post({ seal, signed: "x" }),
      deps({
        send: async () => {
          throw new SendTransactionError({ action: "send", signature: "", transactionMessage: "Transaction simulation failed: insufficient funds" });
        },
      }),
    ),
  );
  assert.deepEqual([node.status, node.body.error], [422, { code: "ORDER_REFUSED", reason: "balance" }]);
  const silent = await read(
    await actionSendAnswer(
      post({ seal, signed: "x" }),
      deps({
        send: async () => {
          throw new Error("fetch failed");
        },
      }),
    ),
  );
  assert.deepEqual([silent.status, silent.body], [200, { signature: "SIG", unclear: true }], "asked of the chain by its signature, never sent again");
});

test("the reads answer for a market, a wallet and the program, and say plainly when the chain does not", async () => {
  const pool = { market: MARKET, question: "Q?", position: null };
  const seen = [];
  const reads = { pool: async (market, owner) => (seen.push([market, owner]), { ok: true, value: pool }) };
  const open = await poolAnswer(get(`pool?market=${MARKET}`), reads);
  assert.deepEqual([open.status, await open.json()], [200, pool]);
  assert.match(open.headers.get("cdn-cache-control") ?? "", /s-maxage=10/, "the pool alone is the same for everyone");
  const own = await poolAnswer(get(`pool?market=${MARKET}&owner=${OWNER}`), reads);
  assert.match(own.headers.get("cache-control") ?? "", /no-store/, "a wallet's own position is read fresh");
  assert.deepEqual(seen, [[MARKET, null], [MARKET, OWNER]]);
  assert.deepEqual((await read(await poolAnswer(get("pool?market=x"), reads))).body.error, { code: "VALIDATION_ERROR", reason: "market" });
  assert.deepEqual((await read(await poolAnswer(get(`pool?market=${MARKET}&owner=x`), reads))).body.error, { code: "VALIDATION_ERROR", reason: "owner" });
  assert.equal((await read(await poolAnswer(get(`pool?market=${MARKET}`), { pool: async () => ({ ok: false, code: "NOT_FOUND" }) }))).status, 404);
  assert.equal((await read(await poolAnswer(get(`pool?market=${MARKET}`), { pool: async () => ({ ok: false, code: "PROVIDER_UNAVAILABLE" }) }))).status, 503);

  const rows = [{ market: MARKET, created: true }];
  assert.deepEqual((await read(await mineAnswer(get(`mine?owner=${OWNER}`), { mine: async () => ({ ok: true, value: rows }) }))).body, { markets: rows });
  assert.equal((await read(await mineAnswer(get("mine"), {}))).status, 400);

  const figures = { markets: { total: 10, open: 0, awaiting: 1, resolved: 9, empty: 0 }, notOnChain: ["volume", "fees", "traders"] };
  const numbers = await numbersAnswer({ numbers: async () => ({ ok: true, value: figures }) });
  assert.deepEqual(await numbers.json(), figures);
  assert.match(numbers.headers.get("cdn-cache-control") ?? "", /s-maxage=60/);
  assert.equal((await numbersAnswer({ numbers: async () => ({ ok: false, code: "PROVIDER_UNAVAILABLE" }) })).status, 503);
  assert.deepEqual((await read(await groupsAnswer({ groups: async () => ({ ok: true, value: [] }) }))).body, { groups: [] });
});
