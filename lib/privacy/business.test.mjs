import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { needsDevelopmentRepository } from "../development-repository.mjs";

import { send } from "./flows.ts";
import { RING_SOL } from "./network.ts";
import { INVOICE_BYTES_MAX, decodeInvoice, encodeInvoice, invoiceFits } from "./invoices/code.ts";
import { ITEMS_MAX, QTY_MAX, cartTotal, itemsFrom, makeInvoice } from "./invoices/model.ts";
import { PAY_REFUSAL_TEXT, SOLANA_PAY_PATH, accountOf, fragmentOfQuery, payMessage, solanaPayUrl } from "./invoices/solana-pay.ts";
import { PAY_HELIUS_CALLS, PAY_MINUTE_LIMIT, countPay } from "./invoices/pay-count.server.ts";
import { WIRE_MAX, depositChecked, depositInput, heldBy, payGet, payPost } from "./invoices/solana-pay.server.ts";
import { dropRefund, holdRefund, landRefund, mayHaveSent, refundHeld, refundLeft, refundTo } from "./invoices/status.ts";
import { NO_PAYOUT_FEE, PAYOUT_FEE_ENV, PRIVATE_FEE_ENV, payableSendFee, payoutFeeSetting, sendFeeOf } from "./payouts/fee.ts";
import { createMemoryGuardStore } from "../guard/store.ts";
import { readRelayBudget } from "./relay-budget.server.ts";
import { noteOf, reportRows, totalsOf } from "./report/report.ts";
import { canReceipt } from "./report/receipt.ts";

/* The business's private money: the till (lines, total, receipt, refund), Ryntra's fee as a private
   transfer's own output, the Solana Pay request into the seller's private balance, and the accountant's report. */

const SELLER = "4EotVUjoPNgsBtTd82vAZMiey6Uw9uQgX4fVgkgxzFmS";
const PAYER = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const RYNTRA = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const RANDOM = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
const SOL = 1_000_000_000n;

/* One ring deposit of 0.001 SOL as the SDK builds it for PAYER, unsigned (mainnet, 8.12.2026); and the same with a
   foreign program (Memo) put in front of it. */
const DEPOSIT_WIRE =
  "gQEAAgwAAADSN0qbgRTUdz7Zj6dEMoS8ELNfSxes4LOMB0OEEBY5uwEFZ1IFXCCz6dh0Zlbd9zhVUH+Hq22HUj5Mdqf6Nglqmetat1MprkWxuOeNGouJcvg88pq2E6PzD0dLYgdkwY33ca4J+7k4RFBpu5+hQRl4DzPjq7/VEicnFDntk+S5OX39AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMvLV4rmElgTLur2rBIcCkK4ii6E+xHn4tW6Cv0ScxY0ANAwAAAAAEBAVOAAEABAMCDwEAAQD042bps6hmFkFcQC1D9kRaTzbtuRFjihtsgbdZ0iyBGREArb2eFciXx/vmNlih/kRz15Vn3VAVpO6ReqGgRp2HQEIPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";
const FOREIGN_WIRE =
  "gQEAAwwAAADSN0qbgRTUdz7Zj6dEMoS8ELNfSxes4LOMB0OEEBY5uwIGZ1IFXCCz6dh0Zlbd9zhVUH+Hq22HUj5Mdqf6Nglqmetat1MprkWxuOeNGouJcvg88pq2E6PzD0dLYgdkwY33ca4J+7k4RFBpu5+hQRl4DzPjq7/VEicnFDntk+S5OX39AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFSlNamSkhBk0k6HFg2jh8fDW13bySu4HkH6hAQQVEjQy8tXiuYSWBMu6vasEhwKQriKLoT7Eefi1boK/RJzFjQA0DAAAAAAQEAAIABQVOAGhpAQAFAwIPAQABAPTjZumzqGYWQVxALUP2RFpPNu25EWOKG2yBt1nSLIEZEQCtvZ4VyJfH++Y2WKH+RHPXlWfdUBWk7pF6oaBGnYdAQg8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const till = (rows) => makeInvoice({ to: SELLER, mint: RING_SOL, typed: "", forWhat: "Table 4", expiry: "24h", items: rows }, NOW, RANDOM);

/* ------------------------------------------------------------------ the till */

test("the till: lines make the sum — never a typed sum beside them; a half-written line makes no invoice", () => {
  const invoice = till([
    { name: "Coffee", qty: "2", price: "0.01" },
    { name: "Cake", qty: "1", price: "0.025" },
    { name: "", qty: "1", price: "" },
  ]);
  assert.ok(invoice);
  assert.equal(invoice.amount, 45_000_000n, "2 × 0.01 + 1 × 0.025 SOL");
  assert.deepEqual(invoice.items.map((i) => [i.name, i.qty, i.price]), [["Coffee", 2, 10_000_000n], ["Cake", 1, 25_000_000n]], "the empty row is left out");
  const typedBeside = makeInvoice({ to: SELLER, mint: RING_SOL, typed: "9", forWhat: "", expiry: "24h", items: [{ name: "Tea", qty: "1", price: "0.5" }] }, NOW, RANDOM);
  assert.equal(typedBeside.amount, SOL / 2n, "the lines win over a typed sum");
  assert.equal(till([{ name: "Tea", qty: "0", price: "1" }]), null, "no line of nothing");
  assert.equal(till([{ name: "Tea", qty: "1", price: "" }]), null, "no line without a price");
  assert.equal(till([{ name: "", qty: "1", price: "1" }]), null, "no line without a name");
  assert.equal(till([{ name: "Tea", qty: String(QTY_MAX + 1), price: "1" }]), null);
  assert.equal(till([{ name: "Tea", qty: "1", price: "0.0000000001" }]), null, "more places than the coin has — refused, never rounded");
  assert.equal(itemsFrom([{ name: "", qty: "1", price: "" }], 9), null, "only empty rows — no lines");
  const many = Array.from({ length: ITEMS_MAX + 1 }, (_, i) => ({ name: `Item ${i}`, qty: 1, price: 1n }));
  assert.equal(cartTotal(many), null, `at most ${ITEMS_MAX} lines`);
  assert.equal(cartTotal(many.slice(0, ITEMS_MAX)), BigInt(ITEMS_MAX));
  const plain = makeInvoice({ to: SELLER, mint: RING_SOL, typed: "0.5", forWhat: "", expiry: "24h", items: [] }, NOW, RANDOM);
  assert.equal(plain.amount, SOL / 2n);
  assert.equal("items" in plain, false, "a plain invoice carries no lines");
});

test("the till's link: the lines ride with the sum, and a changed line or a changed sum is no invoice", async () => {
  const invoice = till([
    { name: "Coffee", qty: "2", price: "0.01" },
    { name: "Cake", qty: "1", price: "0.025" },
  ]);
  const fragment = await encodeInvoice(invoice);
  const back = await decodeInvoice(fragment);
  assert.equal(back.amount, invoice.amount);
  assert.deepEqual(back.items, invoice.items);
  // Change the wire by hand and sign it again: the sum no longer matches its lines.
  const body = JSON.parse(Buffer.from(fragment.slice(2), "base64url").subarray(0, -4).toString("utf8"));
  const resign = async (wire) => {
    const bytes = new TextEncoder().encode(JSON.stringify(wire));
    const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).slice(0, 4);
    return `i=${Buffer.from([...bytes, ...sum]).toString("base64url")}`;
  };
  assert.equal(await decodeInvoice(await resign({ ...body, a: "1" })), null, "a sum that is not the lines' total");
  assert.equal(await decodeInvoice(await resign({ ...body, l: [["Coffee", 0, "10000000"]] })), null, "a line of nothing");
  assert.equal(await decodeInvoice(await resign({ ...body, l: [] })), null, "an empty list of lines");
  assert.ok(await decodeInvoice(await resign(body)), "the same wire signed again reads");
});

/* ------------------------------------------------------------------ the refund */

test("the refund: back to the payer the mark named, never more than was paid, never before it is paid", () => {
  const invoice = till([{ name: "Coffee", qty: "2", price: "0.01" }]);
  const unpaid = { invoice, paid: null };
  assert.equal(refundLeft(unpaid), 0n);
  assert.equal(refundTo(unpaid), null);
  const before = { invoice, paid: { signature: "S", slot: 1n, key: "k" } };
  assert.equal(refundTo(before), null, "sealed before marks: no payer known, so no refund is guessed from the chain");
  const paid = { invoice, paid: { signature: "S", slot: 1n, key: "k", by: "mark", payer: PAYER } };
  assert.equal(refundTo(paid), PAYER);
  assert.equal(refundLeft(paid), 20_000_000n);
  assert.equal(refundLeft({ ...paid, refunds: [{ signature: "R1", amount: 5_000_000n, at: NOW }] }), 15_000_000n);
  assert.equal(refundLeft({ ...paid, refunds: [{ signature: "R1", amount: 20_000_000n, at: NOW }] }), 0n);
  const store = readFileSync("lib/privacy/invoices/store.client.ts", "utf8");
  assert.match(store, /holdRefund\(kept, hold, at\)/, "a refund past what is left is not held, so not sent");
  const hook = readFileSync("lib/privacy/invoices/usePrivateInvoices.ts", "utf8");
  assert.match(hook, /priv\.send\(to, left,/, "the refund is a private transfer from the seller's private balance");
  assert.doesNotMatch(hook.slice(hook.indexOf("refund: async")), /fee/, "a refund carries no Ryntra fee");
});

/* ------------------------------------------------------------------ the report */

test("the accountant's report: the till's lines in the note, a refund as money out, a receipt for payments only", () => {
  const invoice = till([
    { name: "Coffee", qty: "2", price: "0.01" },
    { name: "Cake", qty: "1", price: "0.025" },
  ]);
  assert.equal(noteOf(invoice), "2 × Coffee; 1 × Cake — Table 4");
  assert.equal(noteOf({ ...invoice, items: undefined, forWhat: null }), null);
  const kept = [{ invoice, paid: { signature: "PAY", payer: PAYER }, refunds: [{ signature: "BACK", amount: 25_000_000n, at: NOW + 1_000 }] }];
  const rows = reportRows([], kept);
  assert.deepEqual(rows.map((r) => [r.kind, r.amount, r.signature, r.to]), [["invoice", "0.045", "PAY", SELLER], ["refund", "0.025", "BACK", PAYER]]);
  const totals = totalsOf(rows);
  assert.equal(totals.in.byCoin.get("SOL"), "0.045");
  assert.equal(totals.out.byCoin.get("SOL"), "0.025", "a refund is money out");
  assert.equal(canReceipt(rows[0]), true, "the payment has its receipt");
  assert.equal(canReceipt(rows[1]), false, "a refund is no receipt of a payment");
});

/* ------------------------------------------------------------------ Ryntra's fee */

test("Ryntra's fee: one setting, read first; an empty setting adds no output", () => {
  assert.deepEqual(payoutFeeSetting({}), NO_PAYOUT_FEE);
  assert.deepEqual(payoutFeeSetting({ [PRIVATE_FEE_ENV.bps]: "20", [PRIVATE_FEE_ENV.to]: RYNTRA }), { bps: 20, to: RYNTRA });
  assert.deepEqual(payoutFeeSetting({ [PAYOUT_FEE_ENV.bps]: "30", [PAYOUT_FEE_ENV.to]: RYNTRA }), { bps: 30, to: RYNTRA }, "the payouts' older names still read");
  assert.deepEqual(payoutFeeSetting({ [PRIVATE_FEE_ENV.bps]: "20", [PRIVATE_FEE_ENV.to]: RYNTRA, [PAYOUT_FEE_ENV.bps]: "30", [PAYOUT_FEE_ENV.to]: RYNTRA }), { bps: 20, to: RYNTRA }, "the one setting wins");
  assert.deepEqual(payoutFeeSetting({ [PRIVATE_FEE_ENV.bps]: "20" }), NO_PAYOUT_FEE, "a rate without an address charges nothing");
  assert.equal(sendFeeOf(SOL, NO_PAYOUT_FEE), null, "no setting — no output");
  assert.deepEqual(sendFeeOf(SOL, { bps: 20, to: RYNTRA }), { to: RYNTRA, amount: 2_000_000n, bps: 20 }, "0.2 % of 1 SOL");
  assert.equal(sendFeeOf(100n, { bps: 20, to: RYNTRA }), null, "a fee that rounds to nothing adds nothing");
  assert.equal(sendFeeOf(null, { bps: 20, to: RYNTRA }), null);
});

function sendCtx({ registered }) {
  const built = [];
  const sent = [];
  const tx = (tag) => ({ messageBytes: new TextEncoder().encode(tag) });
  return {
    built,
    sent,
    ctx: {
      sdk: {
        SOL_MINT: RING_SOL,
        buildTransferTransaction: async (input) => {
          built.push(["one", input]);
          return tx("one");
        },
        buildMultiTransferTransaction: async (input) => {
          built.push(["multi", input]);
          return tx("multi");
        },
        getTransactionEncoder: () => ({ encode: (t) => new Uint8Array([0, ...t.messageBytes]) }),
        getTransactionDecoder: () => ({ decode: (wire) => ({ messageBytes: wire.slice(1), sig: "SIG" }) }),
        getSignatureFromTransaction: (signed) => signed.sig,
        partiallySignTransactionWithSigners: async (_s, t) => t,
      },
      client: {
        getUserRecords: async ([address]) => ({ records: [registered.includes(address) ? {} : null] }),
        solanaRpc: { sendTransaction: (wire) => ({ send: async () => sent.push(wire) }) },
        confirmTransaction: async () => 7n,
      },
      gate: { ask: async (addresses) => ({ paused: false, cap: null, marks: Object.fromEntries(addresses.map((a) => [a, "clear"])) }), landed: () => undefined },
    },
  };
}

const wallet = { address: PAYER, signWire: async (wire) => new Uint8Array(wire) };
const book = { wallet: "W", keys: { address: () => "K" } };

test("a private transfer with the fee: one transfer, two outputs — the recipient, then Ryntra; none without a setting", async () => {
  const withFee = sendCtx({ registered: [SELLER, RYNTRA] });
  await send(withFee.ctx, wallet, book, SELLER, SOL, undefined, { to: RYNTRA, amount: 2_000_000n });
  assert.equal(withFee.built.length, 1);
  assert.equal(withFee.built[0][0], "multi");
  assert.deepEqual(withFee.built[0][1].payments, [{ recipient: SELLER, amount: SOL }, { recipient: RYNTRA, amount: 2_000_000n }]);
  assert.equal(withFee.sent.length, 1, "one signature, one transaction");

  const none = sendCtx({ registered: [SELLER, RYNTRA] });
  await send(none.ctx, wallet, book, SELLER, SOL);
  assert.equal(none.built[0][0], "one", "no setting — the plain transfer, no extra output");

  const unreg = sendCtx({ registered: [SELLER] });
  await send(unreg.ctx, wallet, book, SELLER, SOL, undefined, { to: RYNTRA, amount: 2_000_000n });
  assert.equal(unreg.built[0][0], "one", "Ryntra's address takes no private transfer yet — no fee, never a failed payment");

  const toRyntra = sendCtx({ registered: [RYNTRA] });
  await send(toRyntra.ctx, wallet, book, RYNTRA, SOL, undefined, { to: RYNTRA, amount: 2_000_000n });
  assert.equal(toRyntra.built[0][0], "one", "a transfer to Ryntra's own address pays no fee on top");
});

test("the private send form shows the fee before the signature and passes it to the transfer", () => {
  const form = readFileSync("terminal/money/private/PrivateSend.tsx", "utf8");
  assert.match(form, /const fee = needsLink \? null : payableSendFee\(units, feeSetting, feeTakes, \{ from: owner, to: recipient \}\);/, "no fee on a link");
  assert.match(form, /st\.send\(recipient, units, sol \? undefined : coin\.mint, fee\)/);
  assert.match(form, /data-send-fee=""/);
  assert.match(readFileSync("terminal/money/MoneyScreen.tsx", "utf8"), /<PrivateSend feeSetting=\{payoutFee\} \/>/, "the same setting the payouts read on the server");
});

/* ------------------------------------------------------------------ Solana Pay */

test("Solana Pay: the QR is a transaction request on this site, carrying the invoice's own link part", async () => {
  const invoice = till([{ name: "Coffee", qty: "1", price: "0.01" }]);
  const fragment = await encodeInvoice(invoice);
  const url = solanaPayUrl("https://ryntra.io", fragment);
  assert.ok(url.startsWith("solana:https%3A%2F%2Fryntra.io%2Fapi%2Fv1%2Fprivacy%2Fpay%3Fi%3D"), url);
  const inner = new URL(decodeURIComponent(url.slice("solana:".length)));
  assert.equal(inner.pathname, SOLANA_PAY_PATH);
  assert.equal(fragmentOfQuery(inner.search), fragment);
  assert.equal(fragmentOfQuery("?i=<script>"), null);
  assert.equal(accountOf({ account: PAYER }), PAYER);
  assert.equal(accountOf({ account: "nope" }), null);
  assert.equal(accountOf(null), null);
  assert.equal(payMessage(invoice), "Pay 0.01 SOL · Table 4 · into a private balance on Ryntra");
  assert.equal(payMessage({ ...invoice, forWhat: null }), "Pay 0.01 SOL · into a private balance on Ryntra");
  assert.deepEqual(depositInput(PAYER, invoice), { feePayer: PAYER, recipient: SELLER, amount: 10_000_000n }, "SOL by the ring's own name");
  assert.deepEqual(depositInput(PAYER, { ...invoice, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }).asset, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
});

function payDeps(over = {}) {
  const asked = [];
  return {
    asked,
    deps: {
      network: () => "mainnet",
      count: async () => ({ kind: "counted" }),
      gate: async (addresses) => ({ paused: false, stale: false, marks: Object.fromEntries(addresses.map((a) => [a, "clear"])) }),
      registered: async () => true,
      deposit: async (network, input) => {
        asked.push([network, input]);
        return DEPOSIT_WIRE;
      },
      now: () => NOW,
      label: "Ryntra",
      icon: "https://ryntra.io/apple-icon.png",
      ...over,
    },
  };
}

test("Solana Pay: the wallet's two calls — who asks, then the deposit to sign; every refusal says why and moves nothing", async () => {
  const invoice = till([{ name: "Coffee", qty: "1", price: "0.01" }]);
  const fragment = await encodeInvoice(invoice);
  const at = `https://ryntra.io${SOLANA_PAY_PATH}?${fragment}`;
  const post = (body, url = at) => new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  const { deps, asked } = payDeps();
  assert.deepEqual(await payGet(deps).json(), { label: "Ryntra", icon: "https://ryntra.io/apple-icon.png" });
  const answer = await payPost(post({ account: PAYER }), deps);
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { transaction: DEPOSIT_WIRE, message: "Pay 0.01 SOL · Table 4 · into a private balance on Ryntra" });
  assert.deepEqual(asked, [["mainnet", { payer: PAYER, invoice: await decodeInvoice(fragment) }]], "built for the payer as fee payer, made out to the seller");

  const refusal = async (request, over) => {
    const one = payDeps(over);
    const res = await payPost(request, one.deps);
    assert.equal(one.asked.length, 0, "nothing is built");
    return [res.status, (await res.json()).code];
  };
  assert.deepEqual(await refusal(post({ account: PAYER }), { network: () => null }), [404, "closed"]);
  assert.deepEqual(await refusal(post({ account: PAYER }, `https://ryntra.io${SOLANA_PAY_PATH}?i=AAAAAAAAAAAA`)), [400, "invalid"]);
  assert.deepEqual(await refusal(post({ account: "x" })), [400, "invalid"]);
  assert.deepEqual(await refusal(post({ account: SELLER })), [400, "own"]);
  assert.deepEqual(await refusal(post({ account: PAYER }), { now: () => NOW + 2 * 86_400_000 }), [400, "expired"]);
  assert.deepEqual(await refusal(post({ account: PAYER }), { registered: async () => false }), [400, "unregistered"]);
  assert.deepEqual(await refusal(post({ account: PAYER }), { gate: async () => ({ paused: true, stale: false, marks: {} }) }), [403, "held"]);
  assert.deepEqual(await refusal(post({ account: PAYER }), { gate: async (a) => ({ paused: false, stale: false, marks: { [a[0]]: "flagged", [a[1]]: "clear" } }) }), [403, "held"]);
  assert.deepEqual(await refusal(post({ account: PAYER }), { gate: async (a) => ({ paused: false, stale: false, marks: { [a[0]]: "clear" } }) }), [403, "held"], "an address the list could not say is held, as the relay holds a deposit");
  assert.deepEqual(await refusal(post({ account: PAYER }), { gate: async () => { throw new Error("down"); } }), [403, "held"]);
  const failing = payDeps({ deposit: async () => { throw new Error("indexer"); } });
  assert.equal((await payPost(post({ account: PAYER }), failing.deps)).status, 502);
  for (const text of Object.values(PAY_REFUSAL_TEXT)) assert.doesNotMatch(text, /anonym/i, "«private», never «anonymous»");
  assert.equal(heldBy({ paused: false, stale: false, marks: { a: "clear", b: "clear" } }, ["a", "b"]), false);
});

test("Solana Pay route: thin, on the server's own key and the relay's rules, and the SDK bundle travels with it", () => {
  const route = readFileSync("app/api/v1/privacy/pay/route.ts", "utf8");
  assert.match(route, /network: \(\) => openNetwork\(\)/);
  assert.match(route, /gate: \(addresses, network\) => relayGate\(addresses, network\)/);
  assert.match(route, /serverPrivate\(network, relayKey\(network\)\)/);
  assert.doesNotMatch(route, /sign(Transaction|Message)|Keypair|secretKey/, "nothing is signed on the server");
  const server = readFileSync("lib/privacy/sdk.server.ts", "utf8");
  assert.match(server, /digest !== PRIVATE_SDK_SHA256/, "the bundle is held to its pinned sha256 before it loads");
  assert.match(readFileSync("next.config.ts", "utf8"), /"\/api\/v1\/privacy\/pay": \["\.\/public\/privacy\/spr-0\.9\.0-alpha\.mjs"\]/);
  const screen = readFileSync("terminal/money/private/PrivateInvoices.tsx", "utf8");
  assert.match(screen, /solanaPayUrl\(new URL\(made\.url\)\.origin, made\.kept\.fragment\)/, "the till's QR is the Solana Pay request");
});

/* ------------------------------------------------------------------ the review */

test("Solana Pay: a wallet brings no confirmation — the page's link is the QR first, Solana Pay second with its one line", () => {
  // The ring refuses a Solana Pay reference on its deposit (mainnet simulation 8.12.2026, no signature: custom error 7009
  // with the extra read-only account, none without), so a scan-and-pay can never be found as «Paid» with its payer.
  const screen = readFileSync("terminal/money/private/PrivateInvoices.tsx", "utf8");
  assert.match(screen, /useState<'pay' \| 'link'>\('link'\)/, "the payer's page is the QR first");
  assert.match(screen, /options=\{\[\{ id: 'link', label: w\.qrLink \}, \{ id: 'pay', label: w\.qrPay \}\]\}/, "Solana Pay second");
  assert.match(screen, /\{qr === 'pay' \? \(\s*<span className=\{p\.qrNote\} data-qr-pay-note="">\s*\{w\.qrPayNote\}/, "one line under the Solana Pay QR");
  const words = readFileSync("terminal/money/private/words.ts", "utf8");
  assert.match(words, /qrPayNote: 'Paid by a scan, it shows as «Came in» — refund it from «Send»\.'/);
  assert.match(words, /qrPayNote: 'Оплата сканом покажеться як «Надійшло» — повернути можна з «Надіслати»\.'/);
  assert.doesNotMatch(words, /no confirmation yet|підтвердження ще немає/, "«came in» promises no confirmation that may never come");
});

test("Solana Pay: the POST is counted before Helius — a caller past its minute waits, a store that cannot count refuses", async () => {
  const invoice = till([{ name: "Coffee", qty: "1", price: "0.01" }]);
  const fragment = await encodeInvoice(invoice);
  const post = () => new Request(`https://ryntra.io/api/v1/privacy/pay?${fragment}`, { method: "POST", body: JSON.stringify({ account: PAYER }) });
  const calls = [];
  const watched = (count) =>
    payDeps({
      count,
      gate: async (addresses) => (calls.push("gate"), { paused: false, stale: false, marks: Object.fromEntries(addresses.map((a) => [a, "clear"])) }),
      registered: async () => (calls.push("registered"), true),
    });
  const spent = watched(async () => ({ kind: "spent", retryAfterSeconds: 42 }));
  const waited = await payPost(post(), spent.deps);
  assert.equal(waited.status, 429);
  assert.equal(waited.headers.get("retry-after"), "42");
  assert.equal((await waited.json()).code, "busy");
  assert.equal(spent.asked.length + calls.length, 0, "nothing reached the rules, the ring or Helius");
  const down = watched(async () => ({ kind: "refused" }));
  assert.equal((await payPost(post(), down.deps)).status, 503);
  assert.equal(down.asked.length + calls.length, 0);

  // The count itself, in the relay's shared store: the caller's minute, then each Helius call as a link's read.
  const NOW_MS = Date.UTC(2026, 11, 8, 10, 0, 5);
  const store = { ...createMemoryGuardStore(), durability: "DURABLE_MULTI_WRITER" };
  const one = { network: "mainnet", address: "203.0.113.7", nowMs: NOW_MS };
  for (let i = 0; i < PAY_MINUTE_LIMIT; i += 1) assert.deepEqual(await countPay(store, one), { kind: "counted" });
  const past = await countPay(store, one);
  assert.equal(past.kind, "spent", "a caller in a loop waits for its next minute");
  assert.ok(past.retryAfterSeconds > 0 && past.retryAfterSeconds <= 60);
  assert.deepEqual(await countPay(store, { ...one, address: "198.51.100.9" }), { kind: "counted" }, "another caller still pays");
  const used = await readRelayBudget(store, { network: "mainnet", nowMs: NOW_MS });
  const day = (kind) => used.find((u) => u.window === "day" && u.kind === kind).used;
  assert.equal(day("linkReads"), (PAY_MINUTE_LIMIT + 1) * PAY_HELIUS_CALLS, "every Helius call of a POST counted, as a link's read");
  assert.equal(day("reads") + day("proofs"), 0, "never the reads and proofs a wallet needs to bring its money back");
  assert.deepEqual(await countPay(createMemoryGuardStore(), one), { kind: "refused" }, "a store that is not shared lets nothing through uncounted");

  const route = readFileSync("app/api/v1/privacy/pay/route.ts", "utf8");
  assert.match(route, /countPay\(getGuardRuntime\(\)\.store, \{ network, address, nowMs: Date\.now\(\), budget: relayBudget\(\), signal: logBudget \}\)/);
  assert.match(route, /strictRelay\(network\) \? networkOf\(ip\) : ip/, "an IPv6 caller by its /64, as the relay counts it");
});

test("Solana Pay: the deposit's bytes are held to what a deposit for this payer must be before they go to the wallet", async () => {
  assert.equal(depositChecked(DEPOSIT_WIRE, PAYER), true, "the ring's deposit, the payer the one signer and fee payer");
  assert.equal(depositChecked(DEPOSIT_WIRE, SELLER), false, "another fee payer");
  assert.equal(depositChecked(FOREIGN_WIRE, PAYER), false, "a program that is not the ring's or its helper's");
  assert.equal(depositChecked("AAEC", PAYER), false, "bytes that are no transaction");
  assert.equal(depositChecked("not base64!", PAYER), false);
  const wire = Buffer.from(DEPOSIT_WIRE, "base64");
  assert.equal(depositChecked(Buffer.concat([wire, Buffer.alloc(WIRE_MAX + 1 - wire.length)]).toString("base64"), PAYER), false, "past 1 232 bytes");
  const twoSigners = Buffer.from(wire);
  twoSigners[1] = 2; // the header's count of signers
  assert.equal(depositChecked(twoSigners.toString("base64"), PAYER), false, "a second signer");
  const invoice = till([{ name: "Coffee", qty: "1", price: "0.01" }]);
  const fragment = await encodeInvoice(invoice);
  const post = () => new Request(`https://ryntra.io/api/v1/privacy/pay?${fragment}`, { method: "POST", body: JSON.stringify({ account: PAYER }) });
  for (const bytes of [FOREIGN_WIRE, "AAEC"]) {
    const res = await payPost(post(), payDeps({ deposit: async () => bytes }).deps);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).code, "failed", "refused in one line, nothing handed over");
  }
});

/* The mainnet simulation script lives beside the development repository's tooling, not in the product's tree. */
test("Solana Pay: the mainnet simulation holds the route's own deposit check", { skip: needsDevelopmentRepository("scripts/privacy/solana-pay-simulate.mjs") }, () => {
  const script = readFileSync("scripts/privacy/solana-pay-simulate.mjs", "utf8");
  assert.match(script, /depositChecked\(body\.transaction, payer\)/, "the simulation holds the route's own check");
  assert.doesNotMatch(script, /const signers = wire\[0\]/, "version 1 bytes begin with the message, not the signatures");
});

test("the refund: what is left is held before it is signed — two tabs, a lost seal or a reload never send it twice", () => {
  const invoice = till([{ name: "Coffee", qty: "2", price: "0.01" }]);
  const paid = { invoice, sinceSlot: 1n, paid: { signature: "S", slot: 1n, key: "k", by: "mark", payer: PAYER } };
  const held = holdRefund(paid, "h1", NOW);
  assert.deepEqual(held.held, { id: "h1", amount: 20_000_000n, at: NOW });
  assert.equal(refundLeft(held), 0n, "the hold counts as gone");
  assert.equal(refundHeld(held), true);
  assert.equal(holdRefund(held, "h2", NOW), null, "a second tab finds the hold and sends nothing");
  assert.equal(holdRefund({ ...paid, paid: { signature: "S", slot: 1n, key: "k" } }, "h", NOW), null, "no payer known — nothing held");
  assert.equal(holdRefund({ ...paid, paid: null }, "h", NOW), null);
  assert.equal(landRefund(held, "other", "SIG", NOW), null, "only its own hold lands");
  const landed = landRefund(held, "h1", "SIG", NOW + 1);
  assert.deepEqual(landed.refunds, [{ signature: "SIG", amount: 20_000_000n, at: NOW + 1 }]);
  assert.equal(landed.held, null);
  assert.equal(refundLeft(landed), 0n);
  assert.equal(holdRefund(landed, "h3", NOW), null, "nothing left — nothing held");
  const dropped = dropRefund(held, "h1");
  assert.equal(refundLeft(dropped), 20_000_000n, "nothing moved — free again");
  assert.equal(dropRefund(held, "other"), null);
  const part = holdRefund({ ...paid, refunds: [{ signature: "R1", amount: 5_000_000n, at: NOW }] }, "h4", NOW);
  assert.equal(part.held.amount, 15_000_000n, "only what is left is held");

  assert.equal(mayHaveSent(null), false);
  assert.equal(mayHaveSent({ code: "WALLET_REFUSED" }), false);
  assert.equal(mayHaveSent({ code: "SEND_FAILED" }), false);
  assert.equal(mayHaveSent({ code: "CLIENT_RPC" }), true, "a confirmation that did not come may still land");

  const hook = readFileSync("lib/privacy/invoices/usePrivateInvoices.ts", "utf8");
  const refund = hook.slice(hook.indexOf("refund: async"));
  assert.ok(refund.indexOf("holdKeptRefund(") > 0 && refund.indexOf("holdKeptRefund(") < refund.indexOf("priv.send("), "held before the transfer");
  assert.match(refund, /return saved \? 'done' : 'unsaved';/, "a seal that failed is said, not swallowed");
  assert.match(refund, /mayHaveSent\(after\.failure\)/);
  const store = readFileSync("lib/privacy/invoices/store.client.ts", "utf8");
  assert.match(store, /held\?: Readonly<\{ id: string; amount: string; at: number \}>;/, "the hold is sealed with the invoice, so it outlives a reload");
  assert.match(store, /locks\.request\(`ryntra-invoice-seal:\$\{NETWORK\}:\$\{owner\}`, write\)/, "under the seal's lock");
  const screen = readFileSync("terminal/money/private/PrivateInvoices.tsx", "utf8");
  assert.match(screen, /unsaved: w\.refundUnsaved, unsure: w\.refundUnsure/);
  assert.match(screen, /refundHeld\(one\) \? w\.refundHeld/);
});

test("the till's link: an invoice too long for its link is refused when it is made, in one line", async () => {
  const name = "Капучино на вівсяному молоці з кленовим сиропом".slice(0, 45);
  const long = Array.from({ length: 18 }, (_, i) => ({ name: `${name} ${String(i).padStart(2, "0")}`, qty: "1", price: "0.01" }));
  const invoice = till(long);
  assert.ok(invoice, "the lines themselves are fine");
  assert.equal(invoiceFits(invoice), false);
  assert.equal(await decodeInvoice(await encodeInvoice(invoice)), null, "its link would say «not a Ryntra invoice»");
  const short = till(long.slice(0, 8));
  assert.equal(invoiceFits(short), true);
  assert.ok(await decodeInvoice(await encodeInvoice(short)), "what fits reads back");
  assert.equal(INVOICE_BYTES_MAX, 2048);
  const hook = readFileSync("lib/privacy/invoices/usePrivateInvoices.ts", "utf8");
  assert.match(hook, /if \(!invoiceFits\(invoice\)\) return \{ ok: false, reason: 'long' \};/);
  assert.ok(hook.indexOf("invoiceFits(invoice)") < hook.indexOf("keepInvoice(owner"), "checked before it is kept");
  const screen = readFileSync("terminal/money/private/PrivateInvoices.tsx", "utf8");
  assert.match(screen, /done\.reason === 'long' \? w\.tooLong/);
  const words = readFileSync("terminal/money/private/words.ts", "utf8");
  assert.equal((words.match(/tooLong: '/g) ?? []).length, 2, "said in English and Ukrainian");
});

test("Ryntra's fee setting: each field on its own — a new name set alone never drops the other old one", () => {
  assert.deepEqual(payoutFeeSetting({ [PRIVATE_FEE_ENV.to]: RYNTRA, [PAYOUT_FEE_ENV.bps]: "30" }), { bps: 30, to: RYNTRA });
  assert.deepEqual(payoutFeeSetting({ [PRIVATE_FEE_ENV.bps]: "20", [PAYOUT_FEE_ENV.to]: RYNTRA }), { bps: 20, to: RYNTRA });
  assert.deepEqual(payoutFeeSetting({ [PRIVATE_FEE_ENV.bps]: " ", [PAYOUT_FEE_ENV.bps]: "30", [PAYOUT_FEE_ENV.to]: RYNTRA }), { bps: 30, to: RYNTRA }, "a blank new name is unset");
  assert.deepEqual(payoutFeeSetting({ [PRIVATE_FEE_ENV.bps]: "1001", [PAYOUT_FEE_ENV.bps]: "30", [PAYOUT_FEE_ENV.to]: RYNTRA }), NO_PAYOUT_FEE, "a set name past the maximum charges nothing — never the old one instead");
});

test("the private send form shows Ryntra's fee only when the transfer will really carry it", () => {
  const setting = { bps: 20, to: RYNTRA };
  const parties = { from: PAYER, to: SELLER };
  assert.equal(payableSendFee(SOL, setting, new Map(), parties), null, "until the ring says the fee's address takes it");
  assert.equal(payableSendFee(SOL, setting, new Map([[RYNTRA, false]]), parties), null, "no private balance there — no fee shown, none charged");
  assert.deepEqual(payableSendFee(SOL, setting, new Map([[RYNTRA, true]]), parties), { to: RYNTRA, amount: 2_000_000n, bps: 20 });
  assert.equal(payableSendFee(SOL, setting, new Map([[RYNTRA, true]]), { from: PAYER, to: RYNTRA }), null, "to Ryntra's own address");
  assert.equal(payableSendFee(SOL, setting, new Map([[RYNTRA, true]]), { from: RYNTRA, to: SELLER }), null, "from Ryntra's own address");
  assert.equal(payableSendFee(SOL, undefined, new Map([[RYNTRA, true]]), parties), null, "no setting");
  const form = readFileSync("terminal/money/private/PrivateSend.tsx", "utf8");
  assert.match(form, /canReceive\(ctx, feeTo\)/, "the ring is asked about the fee's address");
  assert.doesNotMatch(form, /sendFeeOf\(/, "never the fee from the setting alone");
});
