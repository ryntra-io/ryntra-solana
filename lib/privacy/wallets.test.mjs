// The private mode in every wallet: a wallet that turns the key request down by itself is told apart from the
// person's «Cancel»; the band names, in one quiet line, a wallet that can; nothing new where the person cancelled.
// The refusals here are imitated from the wallets' own sources (`docs/research/ryntra-private-2026-11-27/WALLETS.md`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { askKeysWith, keysDeclined, keysLine, phaseOf, reportText, signedFits, walletToSuggest } from "./check.ts";
import { DERIVE_FROM_WALLET, KEYS_WALLETS_HELIUS } from "./network.ts";
import { PRIVATE_KIT } from "../../terminal/ui/words.ts";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");

/** An error as a wallet throws it: its message, and a code and a name when it gives them. */
function thrown(message, extra = {}) {
  return Object.assign(new Error(message), extra);
}

/** Mobile Wallet Adapter's Wallet Standard rethrows the protocol's error as the cause of a plain one. */
function mwa(code, message) {
  const cause = Object.assign(new Error(message), { name: "SolanaMobileWalletAdapterProtocolError", code, jsonRpcMessageId: 1 });
  return new Error(message, { cause });
}

/** `@solana/wallet-adapter-base` wraps the wallet's error as `error`. */
function adapter(inner) {
  return Object.assign(new Error(inner.message), { name: "WalletSignMessageError", error: inner });
}

/* What the wallets' sources name — kept in step with `WALLETS.md`. */
const CANCELLED = [
  thrown("User rejected the request.", { code: 4001 }), // Phantom, Solflare, Backpack: «User Rejected Request»
  { code: 4001, message: "User rejected the request." }, // the same as a plain object, as an injected provider throws it
  adapter(thrown("User rejected the request.", { code: 4001 })),
  mwa(-3, "sign request declined"), // Mobile Wallet Adapter: ERROR_NOT_SIGNED
  thrown("The user rejected the request", { code: 4001000 }), // @wallet-standard/errors
  // A cancel never turns into «cannot», whatever words come with it.
  thrown("Invalid Input", { code: 4001 }),
  thrown("The requested method and/or account has not been authorized by the user.", { code: 4100 }), // Unauthorized
  thrown("Internal Error", { code: -32603 }), // ambiguous: a cancel, as before
];
const DECLINED = [
  thrown("Invalid Input", { code: -32000 }), // Phantom, Solflare, Backpack; Phantom rejects these before any prompt
  { code: -32000, message: "Invalid Input" },
  thrown("Method Not Found", { code: -32601 }),
  adapter(thrown("Invalid Input", { code: -32000 })),
  mwa(-2, "payloads invalid for signing"), // Mobile Wallet Adapter: ERROR_INVALID_PAYLOADS
  new Error("payloads invalid for signing"), // the words only, the code dropped by a wrapper
  thrown("Wallet feature not implemented", { code: 6160002 }), // @wallet-standard/errors
  thrown("Wallet account feature not implemented", { code: 6160001 }),
  thrown("Invalid Input", { code: "-32000" }),
];

/** JSON-RPC's generic server error without Phantom's words: a passing failure, never «cannot». */
const PASSING = [thrown("Server error", { code: -32000 }), thrown("x", { code: "-32000" }), { code: -32000, message: "Wallet is locked" }];

test("the person's «Cancel» is never taken for a wallet that cannot", () => {
  for (const error of CANCELLED) assert.equal(keysDeclined(error), false, String(error?.message ?? error));
  // Nothing the sources name: as before, a cancel.
  for (const error of [undefined, null, "", "boom", new Error(""), thrown("Something went wrong"), { code: "x" }, { code: 0 }, ...PASSING]) {
    assert.equal(keysDeclined(error), false, String(error?.message ?? error));
  }
});

test("a wallet that will not serve the key request is told apart, by its own code or words", () => {
  for (const error of DECLINED) assert.equal(keysDeclined(error), true, `${error?.code ?? ""} ${error?.message ?? error}`);
});

test("one signature of the key request: the answer, no message signing, the wallet's own refusal, the person's cancel", async () => {
  const answer = { signedMessage: new Uint8Array([1]), signature: new Uint8Array([2]) };
  assert.equal(await askKeysWith(async () => answer), answer);
  assert.equal(await askKeysWith(async () => null), "no-sign");
  for (const error of DECLINED) assert.equal(await askKeysWith(async () => Promise.reject(error)), "declined");
  for (const error of [...CANCELLED, thrown("Something went wrong")]) {
    await assert.rejects(askKeysWith(async () => Promise.reject(error)), (e) => e.code === "KEYS_REFUSED" && e.message === error.message);
  }
});

test("the Seeker's wallet returns the request with the signature after it: that fits; other bytes do not", () => {
  const request = Uint8Array.from([255, 115, 111, 108, 1, 2, 3]);
  const signature = new Uint8Array(64).fill(7);
  const whole = new Uint8Array([...request, ...signature]);
  assert.equal(signedFits(request, request, signature), "yes", "the request itself");
  assert.equal(signedFits(whole, request, signature), "yes", "Mobile Wallet Adapter: the payload and its signature");
  assert.equal(signedFits(null, request, signature), "unknown", "a wallet that returns no bytes says nothing");
  assert.equal(signedFits(Uint8Array.from([1, 2, 3]), request, signature), "no");
  assert.equal(signedFits(new Uint8Array([...request, ...new Uint8Array(64).fill(8)]), request, signature), "no", "another signature after it");
  assert.equal(signedFits(new Uint8Array([9, ...request.subarray(1), ...signature]), request, signature), "no", "a changed request");
});

test("the owner's check names a wallet's own refusal, and a wallet that gives the keys through tspp:deriveSeed", () => {
  const base = { wallet: "Phantom", address: "A", device: "desktop", versions: ["legacy", "0"], signMessage: true, v1: { signed: "unknown", messageKept: "unknown", valid: "unknown", landed: null, refused: null }, registry: "unread" };
  const unknown = { sameBytes: "unknown", valid: "unknown", repeatable: "unknown" };
  assert.deepEqual(keysLine({ ...base, keys: { ...unknown, refused: "Invalid Input", declined: true } }), { line: "no", why: "declined" });
  assert.deepEqual(keysLine({ ...base, keys: { ...unknown, refused: "User rejected the request.", declined: false } }), { line: "refused", why: null });
  assert.match(reportText({ ...base, keys: { ...unknown, refused: "Invalid Input", declined: true } }, new Date(0)), /1\. key request: no — the wallet turns the key request down by itself/);
  // No signMessage, but tspp:deriveSeed: not «no-sign».
  const seeds = { ...base, signMessage: false, deriveSeed: true, keys: { sameBytes: "unknown", valid: "yes", repeatable: "yes", refused: null } };
  assert.deepEqual(keysLine(seeds), { line: "yes", why: null });
  assert.match(reportText(seeds, new Date(0)), /tspp:deriveSeed: yes/);
  assert.deepEqual(keysLine({ ...seeds, deriveSeed: false }), { line: "no", why: "no-sign" });
});

test("the key request goes through tspp:deriveSeed where the wallet has it; its words are dropped, its seed checked", () => {
  const wallet = read("lib/privacy/wallet.client.ts");
  assert.match(wallet, /export const DERIVE_SEED_FEATURE = 'tspp:deriveSeed';/);
  assert.match(wallet, /feature\?\.version === '1\.0\.0' && typeof feature\.deriveSeed === 'function'/);
  assert.match(wallet, /feature\.deriveSeed\(\{ account, protocol: 'tspp-v1' \}\)/);
  assert.match(wallet, /given\.length !== 64\) throw new Error/, "a seed of 64 bytes, or none");
  assert.match(wallet, /if \(deriveSeedOf\(registeredWallet\(wallet\)\)\) return deriveSeedBytes\(wallet, address\);\n  return signMessageBytes\(wallet, address, request\);/);
  const refusal = wallet.slice(wallet.indexOf("} catch (error) {", wallet.indexOf("deriveSeedBytes")), wallet.indexOf("const given = output?.derivationSeed"));
  assert.doesNotMatch(refusal, /error\.message|String\(error\)/, "a wallet's words may carry the seed: never kept");
  assert.match(read("lib/privacy/usePrivate.ts"), /askKeysWith\(\(\) => keysAnswerBytes\(wallet, owner, request\)\)/);
  assert.match(read("lib/privacy/usePrivate.ts"), /const noSign = can && !can\.signMessage && !can\.deriveSeed/);
  assert.match(read("terminal/portfolio/private/WalletCheckScreen.tsx"), /answer = await keysAnswerBytes\(wallet, owner, request\);/);
  assert.match(read("lib/privacy/check.ts"), /if \(signedFits\(answer\.signedMessage, request, answer\.signature\) === 'no'\) return \{ ok: false, why: 'changed' \};/);
});

test("a wallet that turned the key request down: the block says it cannot, on a new or a registered address", () => {
  const at = (facts) => phaseOf({ open: true, owner: "A", record: "some", inTab: null, sealed: null, cannot: null, ...facts });
  assert.deepEqual(at({ record: "none", cannot: "declined" }), { phase: "cannot", keys: null });
  assert.deepEqual(at({ cannot: "declined" }), { phase: "cannot", keys: null });
  // Keys this tab holds still open their balance.
  assert.deepEqual(at({ cannot: "declined", inTab: "mine" }), { phase: "ready", keys: "wallet" });
});

test("the band names one wallet that can — never the one the person is on", () => {
  assert.deepEqual([...KEYS_WALLETS_HELIUS], ["Backpack"], "Helius's word 27.11: Backpack gives the keys today");
  assert.deepEqual([...DERIVE_FROM_WALLET], [], "the owner's check names none yet");
  assert.equal(walletToSuggest("Phantom"), "Backpack");
  assert.equal(walletToSuggest("Solflare"), "Backpack");
  assert.equal(walletToSuggest(null), "Backpack");
  assert.equal(walletToSuggest("Backpack"), null, "on Backpack itself: no wallet to name");
  assert.equal(walletToSuggest(" backpack "), null);
  assert.equal(walletToSuggest("Backpack", ["Backpack", "Solflare"]), "Solflare");
  assert.equal(walletToSuggest("Phantom", []), null);
});

test("the band's line: plain words, no technical text, the why behind its «i»", () => {
  for (const w of [PRIVATE_KIT.en, PRIVATE_KIT.uk]) {
    const all = [w.keysWith("Backpack"), w.keysNot, w.keysLabel, w.keysWhy, w.keysSoon];
    for (const line of all) assert.doesNotMatch(line, /TSPP|signMessage|derive|seed|nullifier|viewing key|API|SDK|error|code|4\d\d\d/i, line);
    assert.ok(w.keysWith("Backpack").length <= 34, "one short line");
  }
  assert.equal(PRIVATE_KIT.uk.keysWith("Backpack"), "Увімкни приватно з Backpack");
  assert.equal(PRIVATE_KIT.en.keysWith("Backpack"), "Turn on private with Backpack");
});

test("the band reads one small mirror, not the private balance's engine; the line stands only in the private mode", () => {
  const band = read("terminal/ui/PrivacyBand.tsx");
  assert.match(band, /from '@\/lib\/privacy\/keys-now'/);
  assert.doesNotMatch(band, /usePrivate|sdk\.client|vault\.client|flows/, "the kit's band brings none of the private steps into every screen");
  assert.match(band, /band\.mode === 'private' \? <PrivacyKeysLine/);
  assert.match(band, /<Info label=\{w\.keysLabel\}>/);
  const mirror = read("lib/privacy/keys-now.ts");
  assert.doesNotMatch(mirror, /fetch|localStorage|sessionStorage|indexedDB/i, "a mirror in memory only");
  const store = read("lib/privacy/usePrivate.ts");
  assert.match(store, /useKeysNow\.setState\(\{ cannot: privateNetwork\(\) && phase === 'cannot' \? facts\.cannot : null, wallet: get\(\)\.wallet, owner: get\(\)\.owner \}\)/, "never over a balance that opened");
  // Said only for the wallet and address connected now.
  assert.match(band, /const live = Boolean\(now\.cannot\) && here\?\.address === now\.owner && here\?\.wallet === now\.wallet;/);
  // Both copies of the seed are zeroed: the signature, and the Seeker's signed payload that carries it.
  assert.equal([...store.matchAll(/signedMessage\?\.fill\(0\)/g)].length, 6);
  const wallet = read("lib/privacy/wallet.client.ts");
  assert.match(wallet, /zero\(output\.signedMessage\);\n  zero\(output\.signature\);/);
  assert.match(wallet, /const seed = Uint8Array\.from\(given\);\n  zero\(given\);/);
  assert.match(store, /if \(first === 'no-sign' \|\| first === 'declined'\)/);
  assert.match(store, /if \(answer === 'no-sign' \|\| answer === 'declined'\) return cannot\(answer\)/);
});

test("the person's cancel is said where the step ran, as before; a screen with the band does not say «cannot» twice", () => {
  const stage = read("terminal/portfolio/private/stage.ts");
  assert.match(stage, /if \(failure\.code === 'KEYS_REFUSED'\) return w\.keysRefused;/);
  const earn = read("terminal/earn/private/PrivateEarn.tsx");
  assert.match(earn, /if \(phase === 'cannot' && banded\) \{\n    return \(\n      <div className=\{x\.line\}>\n        <QuietLink href="\/private\/check">/, "the band says why; the way on stays");
  assert.match(earn, /<PocketLine off=\{w\.offLine\} banded \/>/);
  assert.match(earn, /<PocketLine off=\{w\.backOffLine\} banded \/>/);
  assert.match(read("terminal/portfolio/private/PrivateBalance.tsx"), /<PrivacyKeysLine \/>/);
  assert.match(read("terminal/money/private/PrivateSend.tsx"), /phase === 'cannot' \? <PrivacyKeysLine \/> : null/);
});
