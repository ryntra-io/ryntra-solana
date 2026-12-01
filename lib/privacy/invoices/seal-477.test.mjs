// The seal itself now reads the kept invoices again, under a lock, and the list never shows one payment
// under two paid invoices.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { RING_SOL } from "../network.ts";
import { settle } from "./status.ts";

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const NOW = 1_800_000_000_000;
const invoice = (id, createdAt) => ({ id, to: "GQ4fK7a5x3mQ8wPZ9WxG3CwW3Zr9Hn2Gq7mP6w3wq9Zt", mint: RING_SOL, amount: 500n, forWhat: null, createdAt, expiresAt: createdAt + 86_400_000 });
const payment = { key: "sigT#0", signature: "sigT", slot: 10n, mint: RING_SOL, amount: 500n };
const paid = { signature: "sigT", slot: 10n, key: "sigT#0", by: "mark", payer: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" };

test("one payment reads as paid under one invoice only — the older — even if two records were sealed with it", () => {
  const kept = [
    { invoice: invoice("bbbbbbbbbbbbbbbb", NOW + 1), sinceSlot: 1n, paid },
    { invoice: invoice("aaaaaaaaaaaaaaaa", NOW), sinceSlot: 1n, paid },
  ];
  const settled = settle(kept, [payment], NOW + 10);
  assert.equal(settled.get("aaaaaaaaaaaaaaaa").state, "paid");
  assert.notEqual(settled.get("bbbbbbbbbbbbbbbb").state, "paid", "the second record of the same payment is not «Paid»");
  // And the payment it shares is not offered to it again as «came»: it stands under the first.
  assert.equal(settled.get("bbbbbbbbbbbbbbbb").came, null);
});

test("the seal reads the kept invoices again at the moment of sealing, under a lock, and says whether it sealed", () => {
  const store = read("./store.client.ts");
  const seal = store.slice(store.indexOf("export async function markPaid"), store.indexOf("export async function forgetInvoice"));
  assert.match(seal, /Promise<boolean>/);
  assert.match(seal, /const all = await keptInvoices\(owner\);/, "read again, not the list the check began with");
  assert.match(seal, /if \(!kept \|\| kept\.paid\) return false;/);
  assert.match(seal, /all\.some\(\(one\) => one\.invoice\.id !== id && one\.paid\?\.key === paid\.key\)\) return false;/, "a payment another invoice holds seals nothing");
  assert.ok(seal.indexOf("keptInvoices(owner)") < seal.indexOf("await seal("), "checked before it is written");
  assert.match(seal, /navigator\.locks/, "two tabs cannot both pass the check");
  const hook = read("./usePrivateInvoices.ts");
  assert.match(hook, /if \(!\(await markPaid\(owner, decided\.id, decided\.paid\)\)\) \{/, "a seal that did not happen is not said to be «Paid»");
  assert.match(hook, /why: 'taken'/);
});
