// What a pool's coin itself says before new money goes in: a hook, its issuer's pause, a step of its units.
import assert from "node:assert/strict";
import test from "node:test";

import { ExtensionType, MintLayout, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";

const { coinFactsOf, coinHold, coinHoldReason, plainCoin, readCoinFacts } = await import("./coin-door.ts");
const { GUARD_BEFORE_MS } = await import("../../city/lib/earn/stock-pier-hours.ts");
const { ACTIVATION_WINDOW_MS } = await import("../stocks/units.ts");

const MINT = Keypair.generate().publicKey.toBase58();
const NOW = Date.parse("2026-12-01T12:00:00Z");

/** A Token-2022 mint with the extensions named, each `{ type, data }`, as the token program lays them out. */
function mint2022(extensions) {
  const body = Buffer.concat(extensions.map(({ type, data }) => {
    const head = Buffer.alloc(4);
    head.writeUInt16LE(type, 0);
    head.writeUInt16LE(data.length, 2);
    return Buffer.concat([head, data]);
  }));
  const data = Buffer.alloc(166 + body.length);
  MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 0n, decimals: 6, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data);
  data.writeUInt8(1, 165); /* the account type: a mint */
  body.copy(data, 166);
  return { owner: TOKEN_2022_PROGRAM_ID, data };
}

const pausable = (paused) => {
  const data = Buffer.alloc(33);
  Keypair.generate().publicKey.toBuffer().copy(data, 0);
  data.writeUInt8(paused ? 1 : 0, 32);
  return { type: ExtensionType.PausableConfig, data };
};
const hook = (program) => {
  const data = Buffer.alloc(64);
  Keypair.generate().publicKey.toBuffer().copy(data, 0);
  program.toBuffer().copy(data, 32);
  return { type: ExtensionType.TransferHook, data };
};
/** A scheduled step of the multiplier, as an issuer sets one: `from` until `atMs`, `to` after. */
const scaled = (from, to, atMs) => {
  const data = Buffer.alloc(56);
  Keypair.generate().publicKey.toBuffer().copy(data, 0);
  data.writeDoubleLE(from, 32);
  data.writeBigInt64LE(BigInt(Math.floor(atMs / 1000)), 40);
  data.writeDoubleLE(to, 48);
  return { type: ExtensionType.ScaledUiAmountConfig, data };
};

test("a classic coin, an unread mint, a Token-2022 coin with nothing to say: nothing holds", () => {
  assert.deepEqual(coinFactsOf(MINT, null), plainCoin(MINT));
  assert.deepEqual(coinFactsOf(MINT, { owner: TOKEN_PROGRAM_ID, data: Buffer.alloc(82) }), plainCoin(MINT));
  assert.deepEqual(coinFactsOf(MINT, mint2022([pausable(false)])), plainCoin(MINT));
  assert.equal(coinHold([coinFactsOf(MINT, mint2022([pausable(false)]))], NOW), null);
  assert.deepEqual(coinFactsOf(MINT, { owner: TOKEN_2022_PROGRAM_ID, data: Buffer.alloc(10) }), plainCoin(MINT), "bytes that are no mint say nothing");
});

test("a hook of an issuer's program: no deposit is built through it; a hook of the default key runs nothing", () => {
  const hooked = coinFactsOf(MINT, mint2022([hook(Keypair.generate().publicKey)]));
  assert.equal(hooked.hook, true);
  const held = coinHold([hooked], NOW);
  assert.equal(held.code, "COIN_HOOK");
  assert.match(held.message, /transfer hook/u);
  assert.equal(coinFactsOf(MINT, mint2022([hook(PublicKey.default)])).hook, false);
});

test("an issuer's pause holds new money while it holds", () => {
  const paused = coinFactsOf(MINT, mint2022([pausable(true)]));
  assert.equal(paused.paused, true);
  assert.equal(coinHold([paused], NOW).code, "COIN_PAUSED");
});

test("a dividend holds new money from a day before its step until a quarter of an hour after — the Stock Pier's rule", () => {
  const at = NOW + 6 * 60 * 60_000; /* six hours ahead */
  const dividend = coinFactsOf(MINT, mint2022([scaled(1, 1.004, at)]));
  assert.deepEqual(dividend.step, { at: new Date(at).toISOString(), from: 1, to: 1.004 });
  const held = coinHold([dividend], NOW);
  assert.equal(held.code, "COIN_STEP_HOLD");
  assert.equal(held.step, "dividend");
  assert.equal(held.until, at + ACTIVATION_WINDOW_MS);
  assert.match(held.message, /a dividend/u);
  /* Before the window: nothing yet. After it: nothing any more. */
  assert.equal(coinHold([coinFactsOf(MINT, mint2022([scaled(1, 1.004, NOW + GUARD_BEFORE_MS + 60_000)]))], NOW), null);
  assert.equal(coinHold([coinFactsOf(MINT, mint2022([scaled(1, 1.004, NOW - ACTIVATION_WINDOW_MS - 60_000)]))], NOW), null);
  /* Just after the step, inside the quarter of an hour: still held. */
  assert.equal(coinHold([coinFactsOf(MINT, mint2022([scaled(1, 1.004, NOW - 60_000)]))], NOW).code, "COIN_STEP_HOLD");
});

test("a split holds only the issuer's quarter of an hour either side", () => {
  const far = coinFactsOf(MINT, mint2022([scaled(1, 2, NOW + 60 * 60_000)]));
  assert.equal(coinHold([far], NOW), null, "an hour ahead: a split changes units, not worth");
  const near = coinHold([coinFactsOf(MINT, mint2022([scaled(1, 2, NOW + 5 * 60_000)]))], NOW);
  assert.deepEqual([near.code, near.step], ["COIN_STEP_HOLD", "split"]);
});

test("the hook is said first, then the pause, then a step — one line, the first that stands", () => {
  const all = coinFactsOf(MINT, mint2022([pausable(true), hook(Keypair.generate().publicKey), scaled(1, 1.004, NOW + 60_000)]));
  assert.equal(coinHold([all], NOW).code, "COIN_HOOK");
  assert.equal(coinHold([plainCoin("A"), { ...all, hook: false }], NOW).code, "COIN_PAUSED");
  assert.match(coinHoldReason("COIN_STEP_HOLD", "2026-12-01T18:15:00.000Z"), /until 2026-12-01T18:15:00\.000Z/u);
  assert.match(coinHoldReason("COIN_PAUSED", null), /paused/u);
});

test("the facts of many coins in one read of their accounts, a hundred a call", async () => {
  const calls = [];
  const connection = {
    getMultipleAccountsInfo: async (keys) => {
      calls.push(keys.length);
      return keys.map((key, index) => (index === 0 ? mint2022([pausable(true)]) : null));
    },
  };
  const mints = Array.from({ length: 150 }, () => Keypair.generate().publicKey.toBase58());
  const facts = await readCoinFacts(connection, [...mints, mints[0]]);
  assert.deepEqual(calls, [100, 50]);
  assert.equal(facts.size, 150);
  assert.equal(facts.get(mints[0]).paused, true);
  assert.equal(facts.get(mints[100]).paused, true, "the first of the second call");
  assert.equal(facts.get(mints[1]).paused, false);
});
