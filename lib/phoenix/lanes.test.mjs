/**
 * Which counter a request to «Ф'ючерси» is held to (`lanes.ts`): the Reviews built ahead never take an
 * action's place, and the person's way out — a close, a cut, a TP/SL, a cancel, a withdrawal, «Stop» and the key's SOL
 * back — is never refused by a counter at all.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createFairRateLimiter } from "../agent-control/http.ts";

import { issueTicket } from "./collateral.ts";
import { NO_COUNTER } from "./collateral-routes.ts";
import { issueDelegateTicket } from "./delegate.ts";
import { AHEAD_WINDOW, collateralReviewLane, collateralSubmitLane, countBy, delegateLane, delegateSubmitLane, orderReviewLane, orderSubmitLane } from "./lanes.ts";
import { issueOrderTicket } from "./orders.ts";

const OWNER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const KEY = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const env = { BETA_TOKEN_SECRET: "a-test-key-long-enough-for-the-seal" };
const at = (query = "") => new Request(`https://ryntra.io/api/solana/futures/orders/review${query}`, { method: "POST" });
const message = ["a".repeat(64)];
const orderTicket = (kind) => issueOrderTicket({ owner: OWNER, kind, symbol: "SOL", notionalMicro: "1000000", messages: message }, env, Date.now(), 60_000);
/* The seal's first character carries six whole bits, so changing it always changes the bytes; its last one carries two
   padding bits a decoder drops, which once let a swapped tail leave the seal valid (about one run in a thousand). */
const touched = (sealed) => {
  const at = sealed.lastIndexOf(".") + 1;
  return `${sealed.slice(0, at)}${sealed[at] === "A" ? "B" : "A"}${sealed.slice(at + 1)}`;
};

test("an order's Review: every way out is an exit; an open is an action; an open built ahead has its own window", () => {
  for (const kind of ["reduce", "protect", "cancel", "cancelAll", "cancelConditional"]) {
    assert.equal(orderReviewLane({ kind }, at()), "exit", kind);
    assert.equal(orderReviewLane({ kind }, at("?ahead=1")), "exit", `${kind}, even when asked ahead`);
  }
  assert.equal(orderReviewLane({ kind: "open" }, at()), "action");
  assert.equal(orderReviewLane({ kind: "open" }, at("?ahead=1")), "ahead");
  /* A kind no one knows, a body that is not one: the actions' window. */
  assert.equal(orderReviewLane({ kind: "withdrawAll" }, at("?ahead=1")), "action");
  assert.equal(orderReviewLane(null, at()), "action");
  assert.equal(orderReviewLane("reduce", at()), "action");
});

test("an order's relay is read from its sealed ticket: a forged or another route's ticket goes back to the actions", () => {
  const lane = orderSubmitLane(() => env);
  for (const kind of ["reduce", "protect", "cancel", "cancelAll", "cancelConditional"]) assert.equal(lane({ ticket: orderTicket(kind) }, at()), "exit", kind);
  assert.equal(lane({ ticket: orderTicket("open") }, at()), "action");
  assert.equal(lane({ ticket: touched(orderTicket("reduce")) }, at()), "action", "a touched seal");
  assert.equal(lane({ ticket: orderTicket("reduce") }, at()), "exit");
  assert.equal(orderSubmitLane(() => ({ BETA_TOKEN_SECRET: "another-key-long-enough-too" }))({ ticket: orderTicket("reduce") }, at()), "action", "another server's seal");
  const withdrawal = issueTicket({ owner: OWNER, action: "withdraw", amount: "1000000", messages: message }, env);
  assert.equal(lane({ ticket: withdrawal }, at()), "action", "a collateral ticket is not an order's");
  assert.equal(lane({ kind: "reduce" }, at()), "action", "a kind written in the body is not a ticket");
});

test("collateral: a withdrawal is the person's money going back — never counted; a deposit is an action", () => {
  assert.equal(collateralReviewLane({ action: "withdraw" }, at()), "exit");
  assert.equal(collateralReviewLane({ action: "deposit" }, at()), "action");
  assert.equal(collateralReviewLane({}, at()), "action");
  const lane = collateralSubmitLane(() => env);
  const sealed = (action) => issueTicket({ owner: OWNER, action, amount: "1000000", messages: message }, env);
  assert.equal(lane({ ticket: sealed("withdraw") }, at()), "exit");
  assert.equal(lane({ ticket: sealed("deposit") }, at()), "action");
  assert.equal(lane({ ticket: touched(sealed("withdraw")) }, at()), "action");
  assert.equal(lane({ ticket: orderTicket("reduce") }, at()), "action", "an order's ticket is not a collateral one");
});

test("the key: «Stop» and its SOL back are exits; its status is a read; turning it on is an action", () => {
  assert.equal(delegateLane({ action: "stop" }, at()), "exit");
  assert.equal(delegateLane({ action: "sweep" }, at()), "exit");
  assert.equal(delegateLane({ action: "status" }, at()), "read");
  assert.equal(delegateLane({ action: "enable" }, at()), "action");
  assert.equal(delegateLane(null, at()), "action");
  const lane = delegateSubmitLane(() => env);
  const sealed = (action, payer = OWNER) => issueDelegateTicket({ owner: OWNER, key: KEY, action, payer, messages: message }, env, Date.now(), 30_000);
  assert.equal(lane({ ticket: sealed("stop") }, at()), "exit");
  assert.equal(lane({ ticket: sealed("sweep", KEY) }, at()), "exit");
  assert.equal(lane({ ticket: sealed("enable") }, at()), "action");
  assert.equal(lane({ ticket: touched(sealed("stop")) }, at()), "action");
});

test("the counters: the way out is never refused nor counted; the Reviews built ahead never eat the actions' budget", () => {
  let clock = 1_000;
  const window = { principalLimit: 3, ipLimit: 3, provenIpCeiling: 10, windowMs: 60_000, now: () => clock };
  const counters = { action: createFairRateLimiter({ namespace: "t-action", ...window }), ahead: createFairRateLimiter({ namespace: "t-ahead", ...window }), read: createFairRateLimiter({ namespace: "t-read", ...window }) };
  const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
  /* A hundred ways out before anything else: none refused, none counted. */
  for (let i = 0; i < 100; i += 1) assert.equal(countBy("exit", headers, counters), NO_COUNTER);
  /* The page builds ahead until its own window is spent… */
  const ahead = Array.from({ length: 10 }, () => countBy("ahead", headers, counters).allowed);
  assert.deepEqual(ahead, [true, true, true, false, false, false, false, false, false, false]);
  /* …and every action still has its whole window. */
  const actions = Array.from({ length: 4 }, () => countBy("action", headers, counters));
  assert.deepEqual(actions.map((d) => d.allowed), [true, true, true, false]);
  assert.equal(actions[0].remaining, 2, "the Reviews built ahead took none of it");
  /* The actions' window spent: closing, cutting, cancelling, withdrawing and «Stop» are still let through. */
  for (let i = 0; i < 100; i += 1) assert.equal(countBy("exit", headers, counters).allowed, true);
  /* A status read is a read, apart from both. */
  assert.equal(countBy("read", headers, counters).allowed, true);
  /* The window of the Reviews built ahead is as wide as the actions' own and named apart from it. */
  assert.equal(AHEAD_WINDOW.namespace, "futures-ahead");
  assert.equal(AHEAD_WINDOW.principalLimit, 60);
  clock += 60_000;
  assert.equal(countBy("action", headers, counters).allowed, true, "a new window");
});

test("every futures route that acts names its lanes; the door reads the body to choose the counter, and the way out carries no rate headers", () => {
  const route = (path) => readFileSync(new URL(`../../app/api/solana/futures/${path}/route.ts`, import.meta.url), "utf8");
  assert.match(route("orders/review"), /openDoor: doorFor\(orderReviewLane\)/);
  assert.match(route("orders/submit"), /openDoor: doorFor\(orderSubmitLane\(\(\) => process\.env\)\)/);
  assert.match(route("collateral/review"), /openDoor: doorFor\(collateralReviewLane\)/);
  assert.match(route("collateral/submit"), /openDoor: doorFor\(collateralSubmitLane\(\(\) => process\.env\)\)/);
  assert.match(route("delegate"), /openCollateralDoor\(request, delegateLane\)/);
  assert.match(route("delegate/submit"), /openCollateralDoor\(request, delegateSubmitLane\(\(\) => process\.env\)\)/);
  const door = readFileSync(new URL("./http.server.ts", import.meta.url), "utf8");
  assert.match(door, /const body = await readAgentControlJson\(request\);\s*const lane: DoorLane = body\.ok && laneOf \? laneOf\(body\.value, request\) : "action";\s*const rate = countBy\(lane, request\.headers, COUNTERS\);/);
  assert.match(door, /ahead: createFairRateLimiter\(AHEAD_WINDOW\)/);
  const routes = readFileSync(new URL("./collateral-routes.ts", import.meta.url), "utf8");
  assert.match(routes, /rate === NO_COUNTER \? privateNoStoreHeaders\(\)/);
});
