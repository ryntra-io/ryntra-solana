import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PRIVATE_EARN } from "./words.ts";
import { holdsProTarget, proMints, proReviewKeyOf, proTargetOf } from "./pro-press.ts";

/* The words of «Earn» from the private balance, and where the screen puts them. */

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (p) => readFileSync(join(REPO, p), "utf8");
const EN = PRIVATE_EARN.en;
const UK = PRIVATE_EARN.uk;
const sayings = (half) => Object.values(half).map((v) => (typeof v === "string" ? v : v(...Array.from({ length: v.length }, () => "1"))));

test("the words say «private», never what it is not, and nothing technical, in both languages", () => {
  const banned = [/анонімн/iu, /anonym/i, /не\s*відстеж|невідстеж|без\s+слід/iu, /untrace|untrack|no trace/i, /як\s+готівк/iu, /like\s+cash/i, /міксер/iu, /\bmix/i, /x\d{2,}|ікс/iu, /гарант|guarantee/iu];
  const technical = [/\bdevnet\b|\bmainnet\b|\bAPI\b|\bRPC\b|\bengine\b|\bZap\b|\bring\b|\bvault\b|\bproof\b|\btransaction\b/i, /двигун|кільц|сховищ|доказ|транзакц|квитанц/iu];
  for (const half of [EN, UK]) {
    for (const said of sayings(half)) {
      for (const rule of [...banned, ...technical]) assert.doesNotMatch(said, rule, said);
      assert.doesNotMatch(said, /!/, `no exclamation: ${said}`);
    }
  }
  assert.deepEqual(Object.keys(UK).sort(), Object.keys(EN).sort());
});

test("the band's one line is honest: the pool and the position are seen; the rest is called hidden only once a private transfer blurred it", () => {
  // A balance that only went in and came out is counted by anyone, so the line promises nothing hidden.
  assert.equal(EN.addSeen, "The pool, your position and the amount going out are seen, as always.");
  assert.equal(UK.addSeen, "Пул, позицію й суму на виході видно, як завжди.");
  assert.equal(UK.backSeen, "Пул, позицію й суму на вході видно, як завжди.");
  for (const line of [EN.addSeen, UK.addSeen, EN.backSeen, UK.backSeen]) assert.doesNotMatch(line, /isn’t|hidden|— ні|сховано/i, `nothing promised hidden: ${line}`);
  assert.match(EN.addSeenRest, /pool and your position are seen/);
  assert.match(UK.addSeenRest, /Пул і позицію видно/);
  // After the review: not «isn't seen» outright — a transfer to one's own link, taken to a wallet, shows its sum.
  assert.match(UK.addSeenRest, /Решту із самого входу й виходу вже не скласти/);
  assert.match(EN.addSeenRest, /no longer adds up from money in and out/);
  for (const line of [EN.addSeenRest, UK.addSeenRest, EN.backSeenRest, UK.backSeenRest]) assert.doesNotMatch(line, /isn’t\.|— ні\./, line);
  assert.match(UK.backSeenRest, /Пул і позицію видно/);
  assert.match(UK.addHow2, /сховано лише після приватних переказів/);
  assert.match(EN.addHow2, /hidden only after private transfers/);
  const part = readFileSync(new URL("./PrivateEarn.tsx", import.meta.url), "utf8");
  assert.match(part, /useSeenNow\(\(st\) => st\.balance\) === 'blurred'/, "the line follows the person's own state");
  assert.match(part, /\{blurred \? w\.addSeenRest : w\.addSeen\}/);
  assert.match(part, /\{blurred \? w\.backSeenRest : w\.backSeen\}/);
  // The amount on its way out is said behind «i», not hidden.
  assert.match(UK.addHow2, /Видно: суму на виході/);
  assert.match(EN.addHow2, /Seen: the amount on its way out/);
  for (const line of [EN.addSeen, UK.addSeen, EN.backSeen, UK.backSeen, EN.addSeenRest, UK.addSeenRest, EN.backSeenRest, UK.backSeenRest]) assert.ok(line.length < 110, `one line: ${line}`);
  // Wrapped SOL is said as it is, not as a coin the private balance does not take.
  assert.match(UK.staysWrapped('1'), /загорнутим/);
});

test("the tickets: one amber button, the band above it, the private balance's figure in the amount, the automatic Review off while private", () => {
  const pool = read("terminal/earn/PoolTicket.tsx");
  assert.match(pool, /pierChoice\(pier, style, typed, fromPrivate \? null : holdings/);
  assert.match(pool, /const fromPrivate = priv && !caring;/, "the agent's care is the open path, its wallet check stands");
  assert.match(pool, /if \(held \|\| caring \|\| !connection \|\| fromPrivate \|\|/);
  assert.match(pool, /\{fromPrivate \? <PrivateAddPart pool=\{pier\.pool\.address\}/);
  assert.match(pool, /if \(fromPrivate\) return void usePrivateEarn\.getState\(\)\.add\(/);
  assert.match(pool, /<PrivateAddEnd pool=\{pier\.pool\.address\} \/>/);
  const position = read("terminal/earn/PositionTicket.tsx");
  assert.match(position, /const fromPrivate = privateOn && !\(priv\.on && act === 'claim'\)/, "a stock pool's fees keep the one approval");
  assert.match(position, /if \(fromPrivate\) return void usePrivateEarn\.getState\(\)\.back\(connection, act, view\)/);
  assert.match(position, /\{fromPrivate \? <PrivateBackPart position=\{view\} name=\{names\} \/> : null\}/);
  // The private part names the band's existing actions: the way out is a «Return», the way back a «Hide».
  const part = read("terminal/earn/private/PrivateEarn.tsx");
  assert.match(part, /<PrivacyBand action="return" \/>/);
  assert.match(part, /<PrivacyBand action="hide" \/>/);
  assert.doesNotMatch(part, /<Action\b/, "the amber button stays the ticket's own");
});

/* Pools of DLMM Pro from the private balance: the same flow as Earn's pools, the Pro store's own target. */

test("Pro: the store must hold the very target pressed before its Review and its signature", () => {
  const pier = { address: "PIER" };
  const boat = { nftMint: "NFT" };
  const open = { kind: "open" };
  assert.ok(holdsProTarget({ pier, boat: null, target: { kind: "open", zap: true } }, open, "PIER"));
  assert.ok(!holdsProTarget({ pier, boat: null, target: { kind: "open" } }, open, "OTHER"), "another pier in front");
  assert.ok(!holdsProTarget({ pier: null, boat, target: null }, open, "PIER"), "a position in front");
  assert.ok(!holdsProTarget({ pier, boat: null, target: { kind: "open" } }, open, null));
  const leave = { kind: "leave", nftMint: "NFT" };
  assert.ok(holdsProTarget({ pier: null, boat, target: null }, leave, null));
  assert.ok(holdsProTarget({ pier: null, boat, target: { kind: "leave", nftMint: "NFT" } }, leave, null));
  assert.ok(!holdsProTarget({ pier: null, boat, target: { kind: "collect", nftMint: "NFT" } }, leave, null), "another action asked");
  assert.ok(!holdsProTarget({ pier: null, boat: { nftMint: "OTHER" }, target: null }, leave, null), "another position");
  assert.deepEqual(proTargetOf(open), { kind: "open", zap: true }, "the opening in one transaction, as the ticket asks it");
  assert.deepEqual(proTargetOf(leave), leave);
});

test("Pro: a Review is of the target pressed — this pier's opening in one transaction, this position's action", () => {
  assert.ok(proReviewKeyOf("pro:open:OWNER:PIER:balanced:even:100:zap", "OWNER", { kind: "open" }, "PIER"));
  assert.ok(!proReviewKeyOf("pro:open:OWNER:PIER:balanced:even:100", "OWNER", { kind: "open" }, "PIER"), "not asked in one transaction");
  assert.ok(!proReviewKeyOf("pro:open:OTHER:PIER:balanced:even:100:zap", "OWNER", { kind: "open" }, "PIER"));
  assert.ok(!proReviewKeyOf("pro:open:OWNER:PIERX:balanced:even:100:zap", "OWNER", { kind: "open" }, "PIER"));
  assert.ok(proReviewKeyOf("pro:collect:OWNER:NFT", "OWNER", { kind: "collect", nftMint: "NFT" }, null));
  assert.ok(!proReviewKeyOf("pro:leave:OWNER:NFT", "OWNER", { kind: "collect", nftMint: "NFT" }, null));
  assert.ok(!proReviewKeyOf(null, "OWNER", { kind: "close", nftMint: "NFT" }, null));
});

test("Pro: a position's coins to read — the pier's two and each reward's own, once", () => {
  const pier = { x: { mint: "X" }, y: { mint: "Y" } };
  assert.deepEqual(proMints(pier, null), ["X", "Y", "So11111111111111111111111111111111111111112"], "wrapped SOL always read");
  assert.deepEqual(proMints(pier, { rewards: [{ mint: "R" }, { mint: "X" }] }), ["X", "Y", "R", "So11111111111111111111111111111111111111112"]);
});

test("Pro tickets: the same private parts and the same amber button as Earn's pools; «Add back» stays as it is", () => {
  const pro = read("terminal/earn/ProTicket.tsx");
  assert.match(pro, /proChoice\(pier, style, goal, typed, fromPrivate \? null : holdings/);
  assert.match(pro, /if \(held \|\| soon \|\| fromPrivate \|\| !connection/, "no automatic Review while private");
  assert.match(pro, /\{fromPrivate \? <PrivateAddPart pool=\{pier\.address\}/);
  assert.match(pro, /if \(fromPrivate\) return void usePrivateEarn\.getState\(\)\.addPro\(/);
  assert.match(pro, /part=\{<PrivateAddEnd pool=\{pier\.address\} \/>\}/);
  const position = read("terminal/earn/PositionTicket.tsx");
  assert.match(position, /const fromPrivate = privateOn && act !== 'compound' && act !== 'reposition';/);
  assert.match(position, /usePrivateEarn\.getState\(\)\.backPro\(connection, act, boat, pier\)/);
  assert.match(position, /\{fromPrivate \? <PrivateBackPart position=\{privTarget\} name=\{names\} \/> : null\}/);
  const store = read("terminal/earn/private/usePrivateEarn.ts");
  assert.match(store, /if \(!holdsProTarget\(useProPier\.getState\(\), press, pool\)\) return \{ kind: 'stopped', code: 'MOVED' \};\n\s+if \(!proReviewKeyOf\(/);
});
