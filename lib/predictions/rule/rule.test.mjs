// Run from repo root: node --test lib/predictions/rule/rule.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { ruleHash, ruleOnChain } from "./hash.ts";
import {
  callMemo,
  canonicalJson,
  DECIDING_ROOM_SECONDS,
  gradResultMemo,
  graduatedRule,
  graduatedRulesFromName,
  isGraduatedRule,
  isPriceRule,
  judgeReads,
  pariMemo,
  priceRule,
  readMemo,
  readRule,
  resultMemo,
  ruleName,
  rulesFromName,
  ruleText,
  sideFor,
} from "./rule.ts";

/** 08 Dec 2026 16:00 UTC: the minute the rules below name. */
const AT = 1_796_745_600;
/** The rule as the design writes it, keys in order: the canonical text must be exactly this — its minute included. */
const CANONICAL =
  '{"asset":"SOL","at":1796745600,"bar_s":60,"check":{"max_gap_bps":200,"same_side":true,"source":"coingecko"},"kind":"price_above","market":"SOL-PERP","no_result":"void","pick":"close_at","source":"phoenix_mark","threshold":"75.00","v":1}';
const SOL75 = (over = {}) => priceRule({ asset: "SOL", kind: "price_above", threshold: "75.00", at: AT, ...over });

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");

test("the canonical text of a rule is the design's own, byte for byte", () => {
  const rule = SOL75();
  assert.equal(AT, Date.UTC(2026, 11, 8, 16) / 1000);
  assert.equal(ruleText(rule), CANONICAL);
  assert.equal(ruleHash(rule), sha(CANONICAL));
  assert.match(ruleHash(rule), /^[0-9a-f]{64}$/);
});

test("the same content gives the same hash, whatever order its keys were written in", () => {
  const shuffled = JSON.parse(
    '{"v":1,"threshold":"75.00","source":"phoenix_mark","pick":"close_at","no_result":"void","market":"SOL-PERP","kind":"price_above","check":{"source":"coingecko","same_side":true,"max_gap_bps":200},"bar_s":60,"at":1796745600,"asset":"SOL"}',
  );
  const pretty = JSON.parse(JSON.stringify(JSON.parse(CANONICAL), null, 2));
  const a = readRule(shuffled);
  const b = readRule(pretty);
  assert.ok(a && b);
  assert.equal(ruleHash(a), ruleHash(b));
  assert.equal(canonicalJson(shuffled), CANONICAL);
  assert.equal(canonicalJson(pretty), CANONICAL);
});

test("different content gives a different hash: the threshold is text, its digits are the rule's, and so is its minute", () => {
  const base = ruleHash(SOL75());
  assert.notEqual(ruleHash(SOL75({ threshold: "75.0" })), base);
  assert.notEqual(ruleHash(SOL75({ kind: "price_below" })), base);
  assert.notEqual(ruleHash(SOL75({ maxGapBps: 100 })), base);
  assert.notEqual(ruleHash(SOL75({ asset: "JUP" })), base);
  assert.notEqual(ruleHash(SOL75({ at: AT + 60 })), base, "a minute later is another rule");
  assert.notEqual(ruleHash(SOL75({ at: AT - 365 * 86_400 })), base, "the same day a year earlier is another rule");
});

test("the canonical text sorts nested keys, keeps arrays in order, and takes no float", () => {
  assert.equal(canonicalJson({ b: [3, { z: 1, a: 2 }], a: "x" }), '{"a":"x","b":[3,{"a":2,"z":1}]}');
  assert.equal(canonicalJson({ a: undefined, b: null }), '{"b":null}');
  assert.equal(canonicalJson("кит"), '"кит"');
  assert.throws(() => canonicalJson({ p: 0.1 }), RangeError);
  assert.throws(() => canonicalJson({ p: Number.MAX_SAFE_INTEGER + 2 }), RangeError);
  assert.throws(() => canonicalJson({ p: 1n }), TypeError);
});

test("a rule is read strictly: a missing, extra or malformed key is no rule", () => {
  const ok = JSON.parse(CANONICAL);
  assert.ok(readRule(ok));
  assert.equal(readRule({ ...ok, extra: 1 }), null);
  const { kind: _kind, ...missing } = ok;
  assert.equal(readRule(missing), null);
  for (const bad of [
    { ...ok, v: 2 },
    { ...ok, kind: "price_equal" },
    { ...ok, asset: "sol" },
    { ...ok, market: "SOL" },
    { ...ok, threshold: "75" + ".000000001" },
    { ...ok, threshold: "-1" },
    { ...ok, threshold: "0" },
    { ...ok, threshold: "1e3" },
    { ...ok, bar_s: 30 },
    { ...ok, source: "pyth" },
    { ...ok, no_result: "refund" },
    { ...ok, check: { ...ok.check, same_side: false } },
    { ...ok, check: { ...ok.check, max_gap_bps: 1.5 } },
    { ...ok, check: { ...ok.check, extra: true } },
    { ...ok, pick: "first_close_at_or_after_end" },
    { ...ok, at: AT + 30 },
    { ...ok, at: String(AT) },
    { ...ok, at: 0 },
  ]) {
    assert.equal(readRule(bad), null, JSON.stringify(bad));
  }
  assert.equal(readRule([ok]), null);
  assert.equal(readRule(null), null);
  const { at: _at, ...noMinute } = ok;
  assert.equal(readRule(noMinute), null, "a rule without its minute is no rule");
  assert.equal(readRule({ ...noMinute, pick: "first_close_at_or_after_end" }), null, "the old shape is no rule either");
});

test("the memo lines are written and read back exactly", () => {
  const h = sha(CANONICAL);
  assert.equal(pariMemo(h), `ryntra:pari:1|h=${h}`);
  assert.deepEqual(readMemo(pariMemo(h)), { kind: "pari", hash: h });
  assert.equal(callMemo(42, 6100, h), `ryntra:call:1|n=42|p=6100|h=${h}`);
  assert.deepEqual(readMemo(callMemo(42, 6100, h)), { kind: "call", n: 42, chanceBps: 6100, hash: h });
  const result = resultMemo({ n: 42, price: "75.31", bar: 1_765_209_600, check: "75.28" });
  assert.equal(result, "ryntra:result:1|n=42|price=75.31|bar=1765209600|chk=75.28");
  assert.deepEqual(readMemo(result), { kind: "result", n: 42, price: "75.31", bar: 1_765_209_600, check: "75.28" });
  const person = resultMemo({ price: "75.31", bar: 1_765_209_600, check: "75.28" });
  assert.equal(person, "ryntra:result:1|price=75.31|bar=1765209600|chk=75.28");
  assert.equal(readMemo(person).n, null);

  assert.throws(() => pariMemo(h.toUpperCase()), RangeError);
  assert.throws(() => pariMemo(h.slice(1)), RangeError);
  assert.throws(() => callMemo(0, 6100, h), RangeError);
  assert.throws(() => callMemo(1, 10_001, h), RangeError);
  assert.throws(() => resultMemo({ price: "-1", bar: 1, check: "1" }), RangeError);
  for (const other of ["", "ryntra:pari:2|h=" + h, `ryntra:pari:1|h=${h} `, `ryntra:call:1|n=1|p=10001|h=${h}`, "ryntra:result:1|price=1..2|bar=1|chk=1", "hello"]) {
    assert.equal(readMemo(other), null, other);
  }
});

test("the vault's name: Latin, the rule's minute in UTC, within 64 bytes", () => {
  const name = ruleName(SOL75());
  assert.equal(name, "SOL > 75.00 USD @ 08 Dec 16:00 UTC");
  assert.ok(new TextEncoder().encode(name).length <= 64);
  assert.equal(ruleName(priceRule({ asset: "JUP", kind: "price_below", threshold: "0.4512", at: AT })), "JUP < 0.4512 USD @ 08 Dec 16:00 UTC");
  const longest = ruleName(priceRule({ asset: "ABCDEFGHIJ", kind: "price_below", threshold: "123456789012.12345678", at: AT }));
  assert.ok(new TextEncoder().encode(longest).length <= 64, longest);
  assert.deepEqual(rulesFromName("Will SOL close above 75?", AT), []);
  assert.deepEqual(rulesFromName("SOL >= 75.00 USD @ 08 Dec 16:00 UTC", AT), []);
  assert.deepEqual(rulesFromName("SOL > 75.00 USD @ 31 Feb 16:00 UTC", AT), [], "no such day");
});

test("rule → name → rule: the memo's hash picks the same rule back, its minute with it — the year included", () => {
  for (const at of [AT, Date.UTC(2027, 0, 1) / 1000, Date.UTC(2026, 11, 31, 23, 59) / 1000, Date.UTC(2028, 1, 29, 12) / 1000]) {
    const rule = SOL75({ at });
    const name = ruleName(rule);
    const candidates = rulesFromName(name, at - 180);
    assert.ok(candidates.length >= 1 && candidates.length <= 3, name);
    const back = candidates.filter((c) => ruleHash(c) === ruleHash(rule));
    assert.equal(back.length, 1, `${name}: one candidate carries the hash`);
    assert.deepEqual(back[0], rule);
    assert.equal(back[0].at, at, `${name}: the minute comes back from the rule`);
    assert.deepEqual(ruleOnChain(name, pariMemo(ruleHash(rule)), at - 180).rule, rule, "read from the chain: name, memo and the market's end");
  }
});

test("a vault's rule is read from the chain only when its name and its memo agree", () => {
  const rule = SOL75();
  const name = ruleName(rule);
  const h = ruleHash(rule);
  const end = AT - 180;
  assert.deepEqual(ruleOnChain(name, pariMemo(h), end), { rule, hash: h });
  assert.deepEqual(ruleOnChain(name, callMemo(7, 5_000, h), end), { rule, hash: h });
  const other = sha("another rule");
  assert.deepEqual(ruleOnChain(name, pariMemo(other), end), { rule: null, hash: other });
  assert.deepEqual(ruleOnChain("Our own event", pariMemo(h), end), { rule: null, hash: h });
  assert.deepEqual(ruleOnChain(name, null, end), { rule: null, hash: null });
  assert.deepEqual(ruleOnChain(name, "free text", end), { rule: null, hash: null });
  const minuteLater = ruleHash(SOL75({ at: AT + 60 }));
  assert.deepEqual(ruleOnChain(name, pariMemo(minuteLater), end), { rule: null, hash: minuteLater }, "a memo over another minute is not this name's rule");
});

test("strictly above is «Yes», equal is «No»; the digits compare exactly", () => {
  const above = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.00" });
  const below = priceRule({ asset: "SOL", kind: "price_below", threshold: "75.00" });
  assert.equal(sideFor(above, "75.01"), "yes");
  assert.equal(sideFor(above, "75"), "no");
  assert.equal(sideFor(above, "75.000"), "no");
  assert.equal(sideFor(above, "74.999999"), "no");
  assert.equal(sideFor(below, "74.99"), "yes");
  assert.equal(sideFor(below, "75.0"), "no");
  assert.equal(sideFor(below, "100"), "no");
});

test("Ryntra's judge reads a rule only when its minute comes at or after the market's end, within ten minutes of it", () => {
  const rule = SOL75();
  for (const landedLate of [0, 1, 45, 120, 180]) assert.ok(judgeReads(rule, AT - 180 + landedLate), `landed ${landedLate} s late`);
  assert.equal(judgeReads(rule, AT + 1), false, "a market that ends after its minute is not one the judge reads");
  assert.equal(judgeReads(rule, AT - DECIDING_ROOM_SECONDS - 1), false, "a minute far after the market's end is not this market's");
});

/* ------------------------------------------------------------------ graduated_by */

const MINT = "KiteMint11111111111111111111111111111111111";
const CURVE = "KiteCurve1111111111111111111111111111111111";
const TX_SIG = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const GRAD_CANONICAL = `{"asset":"KITE","at":1796745600,"curve":"${CURVE}","kind":"graduated_by","mint":"${MINT}","no_result":"void","source":"meteora_dbc","v":1}`;
const KITE_GRAD = (over = {}) => graduatedRule({ asset: "KITE", mint: MINT, curve: CURVE, at: AT, ...over });

test("graduated_by: canonical text, hash sensitivity, strict readRule and type guards", () => {
  const rule = KITE_GRAD();
  assert.equal(isGraduatedRule(rule), true);
  assert.equal(isPriceRule(rule), false);
  assert.equal(isPriceRule(SOL75()), true);
  assert.equal(isGraduatedRule(SOL75()), false);
  assert.equal(ruleText(rule), GRAD_CANONICAL);
  assert.equal(ruleHash(rule), sha(GRAD_CANONICAL));
  assert.deepEqual(readRule(JSON.parse(GRAD_CANONICAL)), rule);

  const base = ruleHash(rule);
  assert.notEqual(ruleHash(KITE_GRAD({ asset: "MOTH" })), base);
  assert.notEqual(ruleHash(KITE_GRAD({ at: AT + 60 })), base);
  assert.notEqual(ruleHash(KITE_GRAD({ curve: "8therCurve111111111111111111111111111111111" })), base);

  const ok = JSON.parse(GRAD_CANONICAL);
  assert.equal(readRule({ ...ok, extra: 1 }), null);
  const { curve: _c, ...noCurve } = ok;
  assert.equal(readRule(noCurve), null);
  for (const bad of [
    { ...ok, v: 2 },
    { ...ok, source: "pumpfun" },
    { ...ok, asset: "kite" },
    { ...ok, mint: "bad!" },
    { ...ok, curve: MINT },
    { ...ok, at: AT + 15 },
    { ...ok, no_result: "refund" },
  ]) {
    assert.equal(readRule(bad), null, JSON.stringify(bad));
  }
});

test("graduated_by: name, creation memo, result memo and trustless chain reconstruction", () => {
  const rule = KITE_GRAD();
  const name = ruleName(rule);
  assert.equal(name, "KITE graduates @ 08 Dec 16:00 UTC");
  assert.ok(new TextEncoder().encode(name).length <= 64);
  const maxName = ruleName(KITE_GRAD({ asset: "ABCDEFGHIJ" }));
  assert.ok(new TextEncoder().encode(maxName).length <= 64, maxName);
  assert.deepEqual(rulesFromName(name, AT - 180), [], "a graduation name never parses as a price rule");

  const h = ruleHash(rule);
  const memo = pariMemo(h, { mint: MINT, curve: CURVE });
  assert.equal(memo, `ryntra:pari:1|h=${h}|m=${MINT}|c=${CURVE}`);
  assert.deepEqual(readMemo(memo), { kind: "pari", hash: h, mint: MINT, curve: CURVE });
  assert.throws(() => pariMemo(h, { mint: MINT, curve: MINT }), RangeError);
  assert.equal(readMemo(`ryntra:pari:1|h=${h}|m=${MINT}|c=${MINT}`), null);

  for (const at of [AT, Date.UTC(2027, 0, 1) / 1000, Date.UTC(2026, 11, 31, 23, 59) / 1000, Date.UTC(2028, 1, 29, 12) / 1000]) {
    const r = KITE_GRAD({ at });
    const n = ruleName(r);
    const m = pariMemo(ruleHash(r), { mint: MINT, curve: CURVE });
    assert.deepEqual(ruleOnChain(n, m, at - 180), { rule: r, hash: ruleHash(r) });
    assert.equal(graduatedRulesFromName(n, MINT, CURVE, at - 180).filter((c) => ruleHash(c) === ruleHash(r)).length, 1);
  }

  /* Cross-kind and tampered memos never reconstruct a rule. */
  assert.deepEqual(ruleOnChain(name, pariMemo(h), AT - 180), { rule: null, hash: h }, "graduation name without m/c");
  assert.deepEqual(ruleOnChain(ruleName(SOL75()), memo, AT - 180), { rule: null, hash: h }, "price name with m/c");
  assert.deepEqual(ruleOnChain(name, pariMemo(h, { mint: MINT, curve: "8therCurve111111111111111111111111111111111" }), AT - 180), { rule: null, hash: h }, "tampered curve");

  /* Result memos for graduated_by: yes, no (unmigrated), no (late migration). */
  const yesMemo = gradResultMemo({ grad: true, at: AT - 45, tx: TX_SIG });
  assert.equal(yesMemo, `ryntra:result:1|grad=1|at=${AT - 45}|tx=${TX_SIG}`);
  assert.deepEqual(readMemo(yesMemo), { kind: "grad_result", grad: true, at: AT - 45, tx: TX_SIG });

  const noMemo = gradResultMemo({ grad: false, by: AT });
  assert.equal(noMemo, `ryntra:result:1|grad=0|by=${AT}`);
  assert.deepEqual(readMemo(noMemo), { kind: "grad_result", grad: false, by: AT, at: null, tx: null });

  const lateMemo = gradResultMemo({ grad: false, by: AT, at: AT + 12, tx: TX_SIG });
  assert.equal(lateMemo, `ryntra:result:1|grad=0|by=${AT}|at=${AT + 12}|tx=${TX_SIG}`);
  assert.deepEqual(readMemo(lateMemo), { kind: "grad_result", grad: false, by: AT, at: AT + 12, tx: TX_SIG });

  assert.throws(() => gradResultMemo({ grad: true, at: 0, tx: TX_SIG }), RangeError);
  assert.throws(() => gradResultMemo({ grad: true, at: AT, tx: "short" }), RangeError);
  assert.throws(() => gradResultMemo({ grad: false, by: AT + 30 }), RangeError);
  assert.throws(() => gradResultMemo({ grad: false, by: AT, at: AT, tx: TX_SIG }), RangeError, "late time must be strictly after deadline");
  assert.throws(() => gradResultMemo({ grad: false, by: AT, at: AT + 10 }), RangeError, "late time requires tx");
  assert.equal(readMemo(`ryntra:result:1|grad=0|by=${AT}|at=${AT}|tx=${TX_SIG}`), null, "at == by is not late");
  assert.equal(readMemo(`ryntra:result:1|grad=0|by=${AT + 15}`), null, "by must be a whole minute");
  assert.ok(judgeReads(rule, AT - 180));
});
