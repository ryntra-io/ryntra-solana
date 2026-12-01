/**
 * «Business and projects privately»: a payout list from a file with `.skr` names and any coin, the address
 * book's names, a look-alike address waiting for the person's word, «Monthly» on the autopay's windows, and one
 * payment's receipt as a link.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PERIOD_SECONDS } from "../../autopay/schedule.ts";
import { isRecord } from "../ledger/ledger.ts";
import { RING_SOL } from "../network.ts";
import { checkReceipt, readReceiptFragment, receiptFragment, receiptMessage, receiptOf, receiptSigner, receiptUrl, RECEIPT_PATH } from "../report/receipt.ts";
import { checkList, contactsFrom, listCoin, namesToFind, stopping, weightOf } from "./check.ts";
import { parseList } from "./list.ts";
import { planPayout } from "./plan.ts";
import { dueNow, isRepeat, repeatFrom, repeatNow, scheduleOf, standing, stopRepeat, takenWindows } from "./repeat.ts";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");
const code = (path) => read(path).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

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
const OWNER = "4EotVUjoPNgsBtTd82vAZMiey6Uw9uQgX4fVgkgxzFmS";
const SIG = "5".repeat(30) + "abcdefghijk".repeat(4) + "2222";
const USDC = { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 };
const SOLC = { symbol: "SOL", mint: RING_SOL, decimals: 9 };
const COINS = [SOLC, USDC];
const DAY = 86_400_000;
const MONTH_MS = Number(PERIOD_SECONDS.month) * 1000;

const base = (rows, more = {}) => ({ rows, owner: OWNER, contacts: new Map(), paid: new Set(), registered: new Map(), way: "link", coins: COINS, ...more });

test("a file «address/.sol, amount, coin, note» is read line by line; a name in the address column is read as a name", () => {
  const a = addr(1);
  const rows = parseList(`address/.sol,amount,coin,note\n${a},120,USDC,design\noleh.skr,0.5,SOL,ops\nmaria.sol,1,SOL,`);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((r) => [r.to, r.name, r.amount, r.coin, r.note]),
    [
      [a, null, "120", "USDC", "design"],
      [null, "oleh.skr", "0.5", "SOL", "ops"],
      [null, "maria.sol", "1", "SOL", null],
    ],
  );
  // A coin the private balance holds is read as a coin even when the list words do not know it.
  const wif = parseList(`${a} 3 WIF rent`, ["WIF"]);
  assert.equal(wif[0].coin, "WIF");
  assert.equal(wif[0].note, "rent");
  assert.equal(parseList(`${a} 3 WIF rent`)[0].note, "WIF rent", "without it, the word is what it is for");
});

test("names are read as «Send» reads «To»: .skr only once the engine answered, .sol never, the address book first", () => {
  const found = addr(2);
  const book = addr(3);
  const earlier = addr(4);
  const rows = parseList("oleh.skr 1\nnone.skr 1\nslow.skr 1\nnew.skr 1\nmaria.sol 1\nAnna 1\nIvan 1\nTeam 1");
  const contacts = contactsFrom(
    [
      { name: "Anna", to: book },
      { name: "Team", to: "team.skr" },
    ],
    new Map([
      ["anna", earlier],
      ["ivan", earlier],
    ]),
  );
  assert.equal(contacts.get("anna"), book, "the address book names first");
  assert.deepEqual(namesToFind(rows, contacts).sort(), ["new.skr", "none.skr", "oleh.skr", "slow.skr", "team.skr"]);
  const names = new Map([
    ["oleh.skr", { state: "FOUND", address: found }],
    ["none.skr", { state: "NOT_FOUND" }],
    ["slow.skr", { state: "UNAVAILABLE" }],
    ["team.skr", { state: "FOUND", address: addr(5) }],
  ]);
  const checked = checkList(base(rows, { contacts, names }));
  const issues = checked.map((r) => r.issues[0] ?? null);
  assert.deepEqual(issues, [null, "noName", "unchecked", "finding", "solName", null, null, null]);
  assert.equal(checked[0].address, found);
  assert.equal(checked[5].address, book);
  assert.equal(checked[6].address, earlier);
  assert.equal(checked[7].address, addr(5), "a contact that is a .skr name is the name's address");
  for (const issue of ["noName", "unchecked", "finding", "solName"]) assert.equal(weightOf(issue), "stop", issue);
});

test("an address that copies the edges of one paid before waits for the person's word; the same address does not", () => {
  const paidOne = addr(6);
  const fake = `${paidOne.slice(0, 4)}${addr(7).slice(4, -4)}${paidOne.slice(-4)}`;
  const rows = parseList(`${fake} 1\n${paidOne} 1`);
  const first = checkList(base(rows, { paid: new Set([paidOne]) }));
  assert.ok(first[0].issues.includes("lookalike"));
  assert.ok(!first[1].issues.includes("lookalike"));
  assert.equal(stopping(first).length, 1);
  const after = checkList(base(rows, { paid: new Set([paidOne]), accepted: new Set([fake]) }));
  assert.ok(!after[0].issues.includes("lookalike"), "said to be the one");
  // The person's own wallet is a known address too.
  const self = `${OWNER.slice(0, 4)}${addr(8).slice(4, -4)}${OWNER.slice(-4)}`;
  assert.ok(checkList(base(parseList(`${self} 1`)))[0].issues.includes("lookalike"));
});

test("any coin the private balance holds: one coin per payout, its own decimals, and links/open work for non-SOL too", () => {
  const [a, b, c] = [addr(9), addr(10), addr(11)];
  const rows = parseList(`${a} 120.5 USDC\n${b} 0.5 SOL\n${c} 3 USDC\n${addr(12)} 1 BONK`);
  assert.deepEqual(listCoin(rows, COINS), USDC);
  const registered = new Map([
    [a, true],
    [b, true],
    [c, false],
  ]);
  const checked = checkList(base(rows, { registered }));
  assert.equal(checked[0].units, 120_500_000n, "USDC has six places");
  assert.ok(checked[1].issues.includes("mixed"));
  assert.equal(checked[2].route, "link", "unregistered recipient in USDC routes by envelope link");
  assert.ok(checked[2].issues.includes("noPrivate"));
  assert.ok(!checked[2].issues.includes("onlyPrivate"), "any ring coin can go by link or open withdrawal");
  assert.ok(checked[3].issues.includes("coin"), "a coin the private balance does not hold");
  for (const issue of ["mixed", "coin"]) assert.equal(weightOf(issue), "stop");
  assert.equal(listCoin(parseList(`${a} 1`), [SOLC]).symbol, "SOL", "a line without a coin pays in SOL");
});

test("more than 15 people in a coin: transfers of 15 in list order, every signature counted before the first", () => {
  const lines = Array.from({ length: 31 }, (_, i) => `${addr(100 + i)} 2 USDC`).join("\n");
  const rows = parseList(lines);
  const registered = new Map(rows.map((r) => [r.to, true]));
  const checked = checkList(base(rows, { registered }));
  assert.equal(stopping(checked).length, 0);
  const plan = planPayout({ rows: checked, coin: "USDC", parts: [100_000_000n], mergeOn: false, perTransfer: 15, canMerge: true, fee: { bps: 0, to: null, cap: null } });
  assert.deepEqual(
    plan.batches.map((b) => b.payments.length),
    [15, 15, 1],
  );
  assert.equal(plan.signatures, 3);
  assert.equal(plan.total, 62_000_000n);
});

/* ---------------- Monthly ---------------- */

const T0 = Date.UTC(2026, 10, 27, 9);
const paidRecord = (id, at, lines, repeat) => ({ v: 1, id, at, network: "devnet", coin: "SOL", fee: "0", lines, ...(repeat ? { repeat } : {}) });
const line = (to, amount, state = "paid") => ({ name: "Oleh", to, amount, coin: "SOL", note: "ops", how: "private", state, signature: state === "paid" ? SIG : null, link: null });

test("«Monthly» is the autopay's months: thirty days a window, month 0 is the payout it was made from", () => {
  const first = paidRecord("r0", T0, [line(addr(20), "0.5"), line(addr(21), "1.25"), line(addr(22), "9", "failed")]);
  const repeat = repeatFrom(first, "m1");
  assert.ok(isRepeat(repeat));
  assert.equal(repeat.people, 2, "only the lines that went");
  assert.equal(repeat.total, "1.75");
  assert.equal(parseList(repeat.text).length, 2);
  assert.equal(scheduleOf(repeat).every, "month");
  assert.equal(scheduleOf(repeat).startAt, BigInt(Math.floor(T0 / 1000)));
  assert.equal(repeatFrom(paidRecord("rx", T0, [line(addr(20), "1", "failed")]), "m2"), null, "nothing went — nothing to repeat");
  assert.equal(repeatFrom({ ...first, repeat: { id: "m0", window: 3 } }, "m3"), null, "a month of another monthly payout");

  const records = [first];
  assert.deepEqual(repeatNow(repeat, records, T0 + DAY), { kind: "paid", window: 0, next: T0 + MONTH_MS });
  assert.deepEqual(repeatNow(repeat, records, T0 + MONTH_MS + DAY), { kind: "due", window: 1, at: T0 + MONTH_MS, missed: 0 });
  assert.deepEqual(dueNow([repeat], records, T0 + MONTH_MS + DAY), { repeat, window: 1 });
  assert.equal(dueNow([repeat], records, T0 + DAY), null);
});

test("a month is taken by its payout — even one stopped halfway or not known; only a payout that surely did not go leaves it due", () => {
  const repeat = repeatFrom(paidRecord("r0", T0, [line(addr(20), "1")]), "m1");
  const at = T0 + MONTH_MS + DAY;
  const month = (state) => paidRecord(`r1-${state}`, at, [line(addr(20), "1", state)], { id: "m1", window: 1 });
  assert.equal(repeatNow(repeat, [month("paid")], at).kind, "paid");
  assert.equal(repeatNow(repeat, [month("waiting")], at).kind, "paid", "not known is never offered again whole");
  assert.equal(repeatNow(repeat, [month("failed")], at).kind, "due");
  assert.deepEqual([...takenWindows(repeat, [month("paid")])].sort(), [0, 1]);
  // Another monthly payout's month says nothing of this one.
  assert.equal(repeatNow(repeat, [{ ...month("paid"), repeat: { id: "other", window: 1 } }], at).kind, "due");
});

test("a month that passed unpaid is missed: the next window never carries two", () => {
  const repeat = repeatFrom(paidRecord("r0", T0, [line(addr(20), "1")]), "m1");
  const now = T0 + 3 * MONTH_MS + DAY;
  assert.deepEqual(repeatNow(repeat, [], now), { kind: "due", window: 3, at: T0 + 3 * MONTH_MS, missed: 2 });
  const stopped = stopRepeat([repeat], "m1", now);
  assert.equal(stopped[0].stopped, now);
  assert.deepEqual(repeatNow(stopped[0], [], now), { kind: "stopped" });
  assert.equal(dueNow(stopped, [], now), null);
});

test("the record keeps the month a payout pays; anything else in its place is not a record", () => {
  const ok = paidRecord("r1", T0, [line(addr(20), "1")], { id: "m1", window: 2 });
  assert.equal(isRecord(ok), true);
  assert.equal(isRecord(paidRecord("r1", T0, [line(addr(20), "1")])), true);
  assert.equal(isRecord({ ...ok, repeat: { id: "m1", window: -1 } }), false);
  assert.equal(isRecord({ ...ok, repeat: "m1" }), false);
});

test("«Monthly» is the person's own: sealed beside the payouts, the wallet signs each month, no executor and no server", () => {
  const store = code("lib/privacy/ledger/store.client.ts");
  assert.match(store, /`repeat:\$\{network\}:\$\{owner\}:\$\{id\}`/);
  assert.match(store, /await seal\(repeatIdOf\(network, owner, repeat\.id\), repeat\)/);
  const repeat = code("lib/privacy/payouts/repeat.ts");
  assert.match(repeat, /from '\.\.\/\.\.\/autopay\/schedule\.ts'/, "the autopay's own windows");
  assert.doesNotMatch(repeat, /signer\.server|run\.server|service\.server|fetch\(/, "nothing signs or calls out");
  const store2 = code("lib/privacy/payouts/usePayouts.ts");
  assert.match(store2, /const month = repeat \?\? get\(\)\.due \?\? undefined;/);
  assert.match(store2, /set\(\{ run: null, due: null, result:/, "a month is paid once from the screen");
});

/* ---------------- one payment's receipt ---------------- */

const reportRow = (more = {}) => ({ at: T0, kind: "payout", name: "Oleh", to: addr(30), amount: "120.5", coin: "USDC", note: "design, November", how: "private", state: "paid", signature: SIG, ref: "r1:0", ...more });

test("a receipt link carries one payment — and nothing of any other — in its fragment", () => {
  const r = receiptOf(reportRow(), OWNER, "devnet");
  assert.deepEqual(Object.keys(r).sort(), ["amount", "at", "coin", "from", "kind", "name", "net", "note", "to", "tx", "v"]);
  const url = receiptUrl("https://ryntra.io/", r);
  assert.ok(url.startsWith(`https://ryntra.io${RECEIPT_PATH}#r=`));
  assert.deepEqual(readReceiptFragment(new URL(url).hash), r);
  assert.equal(receiptOf(reportRow({ kind: "invoice" }), OWNER, "devnet").from, null, "the payer of an invoice is not in the record");
  for (const row of [reportRow({ state: "failed" }), reportRow({ signature: null }), reportRow({ kind: "fee", to: "" })]) assert.equal(receiptOf(row, OWNER, "devnet"), null);
});

test("a receipt link that is not whole, or says more than a payment, opens nothing", () => {
  const r = receiptOf(reportRow(), OWNER, "devnet");
  const frag = receiptFragment(r);
  assert.equal(readReceiptFragment(frag.slice(0, -3)), null);
  assert.equal(readReceiptFragment("#r=%%%"), null);
  assert.equal(readReceiptFragment("#k=abc"), null);
  const enc = (value) => `#r=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
  assert.equal(readReceiptFragment(enc({ ...r, amount: "1e9" })), null);
  assert.equal(readReceiptFragment(enc({ ...r, to: "not-an-address" })), null);
  assert.equal(readReceiptFragment(enc({ ...r, net: "testnet" })), null);
  assert.equal(readReceiptFragment(enc({ ...r, note: "a\u0000b" })), null);
  assert.ok(readReceiptFragment(enc({ ...r, viewingKey: "x" })), "an extra field is dropped, never shown");
  // The person's words are folded and cut as the receipt shows them.
  const long = receiptOf(reportRow({ note: `${"x".repeat(200)}\n` }), OWNER, "devnet");
  assert.equal(long.note.length, 140);
});

test("the receipt page reads only its fragment — no route, no ring — and stands only with the private balance open", () => {
  const screen = code("terminal/money/private/ReceiptScreen.tsx");
  assert.doesNotMatch(screen, /fetch\(|['"`]\/api\/|loadPrivate|usePrivate|localStorage|sessionStorage/);
  assert.match(screen, /checkReceipt\(window\.location\.hash\)/);
  assert.match(screen, /beforeSend/, "analytics never carry the fragment");
  const page = code("app/(terminal)/private/receipt/page.tsx");
  assert.match(page, /if \(!privateNetwork\(\) \|\| !shelfOn\("portfolio"\)\) notFound\(\);/);
  const report = code("terminal/money/report/Report.tsx");
  assert.match(report, /const message = receiptMessage\(receipt\);\s*const signed = await signMessageWithWallet\(connection\.wallet, owner, message\)/, "the record's own wallet signs the receipt's text");
  assert.match(report, /receiptUrl\(window\.location\.origin, receipt, signed\.signature\)/);
  const receipt = code("lib/privacy/report/receipt.ts");
  assert.doesNotMatch(receipt, /transactionViewingKey|secretBytes|viewing/, "no key goes into a receipt");
});

/* ---------------- the review of 27.11 ---------------- */

test("a name beside an address must stand for it: a .skr name is asked, a contact is compared", () => {
  const mine = addr(40);
  const other = addr(41);
  const rows = parseList(`name,address,amount,coin\nalice.skr,${mine},1,SOL\nalice.skr,${other},1,SOL\nghost.skr,${mine},1,SOL\nOleh,${other},1,SOL\nOleh,${mine},1,SOL`);
  assert.deepEqual(namesToFind(rows, new Map()).sort(), ["alice.skr", "ghost.skr"], "a .skr name beside an address is asked too");
  const contacts = new Map([["oleh", mine]]);
  const waiting = checkList(base(rows, { contacts }));
  assert.deepEqual(waiting[0].issues.filter((i) => weightOf(i) === "stop"), ["finding"], "nothing pays before the engine answered");
  const names = new Map([["alice.skr", { state: "FOUND", address: mine }], ["ghost.skr", { state: "NOT_FOUND" }]]);
  const checked = checkList(base(rows, { contacts, names }));
  assert.equal(checked[0].address, mine);
  assert.deepEqual(checked[0].issues.filter((i) => weightOf(i) === "stop"), []);
  for (const i of [1, 2, 3]) assert.ok(checked[i].issues.includes("nameMismatch") && checked[i].address === null, `line ${i + 1} stops`);
  assert.equal(weightOf("nameMismatch"), "stop");
  assert.equal(checked[4].address, mine, "a contact beside its own address pays");
});

test("a .sol or .skr name from an earlier payout's line is not a contact", () => {
  const map = contactsFrom([{ name: "Team", to: addr(42) }], new Map([["maria.sol", addr(43)], ["oleh.skr", addr(44)], ["anna", addr(45)]]));
  assert.deepEqual([...map.keys()].sort(), ["anna", "team"]);
  const [row] = checkList(base(parseList("maria.sol 1"), { contacts: map }));
  assert.ok(row.issues.includes("solName"));
});

test("a contact's name in a sheet's address column is read as a name; anything as long as an address stays the address", () => {
  const rows = parseList(`address/.sol,amount,coin\nAnna,1,SOL\n${addr(46).slice(0, -1)}0,1,SOL`);
  assert.deepEqual([rows[0].name, rows[0].to], ["Anna", null]);
  assert.equal(rows[1].name, null);
  const [anna, broken] = checkList(base(rows, { contacts: new Map([["anna", addr(47)]]) }));
  assert.equal(anna.address, addr(47));
  assert.ok(broken.issues.includes("address"));
});

test("one «Monthly» counts for each payout: a second one made of the same payout pays nothing", () => {
  const record = paidRecord("p1", T0, [line(addr(48), "1")]);
  const a = repeatFrom(record, "m-a");
  const b = { ...repeatFrom(record, "m-b"), startAt: a.startAt };
  assert.deepEqual(standing([b, a]).map((r) => r.id), ["m-a"]);
  const later = T0 + MONTH_MS + DAY;
  assert.equal(dueNow([a, b], [record], later).repeat.id, "m-a");
  const month1 = paidRecord("p2", later, [line(addr(48), "1")], { id: "m-a", window: 1 });
  assert.equal(dueNow([a, b], [record, month1], later), null, "after month 1 is paid, the twin does not offer it again");
});

test("a payout runs once per wallet across tabs, its month is read again from the record, and nothing signs before the record holds it", () => {
  const store = code("lib/privacy/payouts/usePayouts.ts");
  assert.match(store, /locks\.request\(`ryntra\.payout\.\$\{NETWORK\}\.\$\{owner\}`, \{ ifAvailable: true \}/);
  assert.match(store, /await withPayoutLock\(owner, \(\) => payNow\(wallet, owner, input\)\)/);
  assert.match(store, /readLedger\(NETWORK, owner\), readRepeats\(NETWORK, owner\)/);
  assert.match(store, /now\.kind !== 'due' \|\| now\.window !== month\.window/);
  const first = store.indexOf("await writePayout(NETWORK, owner, record);\n");
  assert.ok(first > 0 && first < store.indexOf("const step: StepCtx"), "the first write is awaited, not swallowed, before any step");
  assert.match(store.slice(first, first + 400), /catch \{\s*set\(\{ readFailed: true \}\);\s*return;/s);
  assert.match(store, /if \(!owner \|\| repeating\) return null;/);
  assert.match(store, /setText: \(text\) => set\(\{ text, due: null \}\)/, "a list written by hand never marks the month");
});

test("a receipt shows «Paid» only when the record's own wallet signed it", async () => {
  const { subtle } = globalThis.crypto;
  const keys = await subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const owner = base58(new Uint8Array(await subtle.exportKey("raw", keys.publicKey)));
  const r = receiptOf(reportRow(), owner, "devnet");
  assert.equal(receiptSigner(r), owner);
  const sign = async (receipt, key = keys.privateKey) => new Uint8Array(await subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(receiptMessage(receipt))));
  const signed = receiptUrl("https://ryntra.io", r, await sign(r));
  assert.deepEqual(await checkReceipt(new URL(signed).hash), { state: "signed", receipt: r });
  assert.deepEqual(readReceiptFragment(new URL(signed).hash), r);
  assert.deepEqual(await checkReceipt(receiptFragment(r)), { state: "broken" }, "a link nobody signed opens nothing");
  const forged = { ...r, amount: "1000" };
  assert.deepEqual(await checkReceipt(`${receiptFragment(forged)}.${new URL(signed).hash.split(".")[1]}`), { state: "broken" }, "another amount under the same signature");
  const stranger = await subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  assert.deepEqual(await checkReceipt(receiptFragment(r, await sign(r, stranger.privateKey))), { state: "broken" }, "signed by another wallet");
  const noEd25519 = { importKey: async () => { throw new Error("NotSupportedError"); } };
  assert.deepEqual(await checkReceipt(new URL(signed).hash, noEd25519), { state: "unchecked", receipt: r }, "a browser that cannot check never says «Paid»");
  const far = { ...r, at: 9e15 };
  assert.deepEqual(await checkReceipt(receiptFragment(far, await sign(far))), { state: "broken" }, "a date no calendar shows");
  assert.equal(receiptSigner(receiptOf(reportRow({ kind: "invoice", to: owner }), owner, "devnet")), owner, "an invoice is signed by whom it paid");
});

test("second round: a name that only looks like .skr or .sol, or a contact that is a .skr name, never covers another address", () => {
  const x = addr(50);
  const y = addr(51);
  const rows = parseList(`name,address,amount,coin\nalice.sol,${x},1,SOL\nаlice.skr,${x},1,SOL\nalice​.skr,${x},1,SOL\nOleh,${x},1,SOL\nOleh,${y},1,SOL`);
  const contacts = new Map([["oleh", "oleh.skr"]]);
  assert.deepEqual(namesToFind(rows, contacts), ["oleh.skr"], "a contact that is a .skr name is asked beside an address too");
  const names = new Map([["oleh.skr", { state: "FOUND", address: y }]]);
  const checked = checkList(base(rows, { contacts, names }));
  assert.ok(checked[0].issues.includes("solName"), ".sol beside an address stops");
  assert.ok(checked[1].issues.includes("nameMismatch"), "another alphabet's .skr stops");
  assert.ok(checked[2].issues.includes("nameMismatch"), "a hidden mark stops");
  assert.ok(checked[3].issues.includes("nameMismatch"), "the contact's .skr points elsewhere");
  assert.equal(checked[4].address, y, "the contact's .skr pointing here pays");
  for (const row of checked.slice(0, 4)) assert.equal(row.address, null);
});

test("second round: lines added to the month's list keep its month; a stopped «Monthly» stops its twin", () => {
  const store = code("lib/privacy/payouts/usePayouts.ts");
  const add = store.slice(store.indexOf("    add: (text) => {"), store.indexOf("    drop: (line)"));
  assert.doesNotMatch(add, /due: null/, "adding a line never drops the month's mark");
  assert.match(store, /catch \{\s*set\(\{ readFailed: true \}\);\s*return;/, "a record not written leaves the month's list in the panel");
  const record = paidRecord("p1", T0, [line(addr(52), "1")]);
  const a = repeatFrom(record, "m-a");
  const b = repeatFrom(record, "m-b");
  assert.deepEqual(standing(stopRepeat([a, b], "m-a", T0 + DAY)), [], "the twin does not surface after «Stop»");
});

test("second round: a payout's receipt names its payer, the page says who signed — and only a signature of the text itself", async () => {
  const r = receiptOf(reportRow(), OWNER, "devnet");
  const enc = (value) => `#r=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
  assert.equal(readReceiptFragment(enc({ ...r, from: null })), null, "a payout without its payer opens nothing");
  assert.ok(readReceiptFragment(enc({ ...r, kind: "invoice", from: null })));
  const { signedAsIs } = await import("../report/receipt.ts");
  const text = receiptMessage(r);
  assert.equal(signedAsIs(text, new TextEncoder().encode(text)), true);
  assert.equal(signedAsIs(text, new TextEncoder().encode(`ÿsolana offchain${text}`)), false);
  const words = read("terminal/money/private/receipt-words.ts");
  assert.doesNotMatch(words, /paid: '(Paid|Сплачено)'/, "the chip says who signed, not that money moved");
  assert.match(code("terminal/money/report/Report.tsx"), /!signedAsIs\(message, signed\.signedMessage\)/);
});
