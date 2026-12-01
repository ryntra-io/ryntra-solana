import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PublicKey } from "@solana/web3.js";

import { RING_SOL } from "./network.ts";
import { RING_PROGRAMS, RELAY_HOST, rpcAllowed } from "./relay.ts";
import {
  ASSET_REGISTRY_BYTES,
  ASSET_REGISTRY_MARK,
  RING_COUNT_KEEP_MS,
  RING_POOL,
  RING_REGISTRY,
  RING_SOL_VAULT,
  USER_RECORD_BYTES,
  balancesFrom,
  forgetRingCount,
  lamportsFrom,
  mintsFrom,
  parseMintDecimals,
  parseVaultBalance,
  readRingCount,
  ringCountBatch,
  splVaultOf,
} from "./ring-count.ts";

/* The ring's counter: SOL and every registered SPL / Token-2022 coin in the ring plus private balances, read on the
   server through Helius, kept a minute; a read that fails says «unknown», never zero. */

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";

/** Encodes an `splAssetRegistry` account matching the SDK's 48-byte layout: [5, 7×0, 32-byte mint, u64 LE assetId]. */
function assetRegistryAccount(mint, assetId) {
  const buf = Buffer.alloc(ASSET_REGISTRY_BYTES);
  buf[0] = 5;
  new PublicKey(mint).toBuffer().copy(buf, 8);
  buf.writeBigUInt64LE(BigInt(assetId), 40);
  return { pubkey: `reg-${assetId}`, account: { data: [buf.toString("base64"), "base64"] } };
}

/** Encodes a minimal SPL / Token-2022 token account with u64 LE amount at byte 64. */
function tokenAccount(amount) {
  const buf = Buffer.alloc(165);
  buf.writeBigUInt64LE(BigInt(amount), 64);
  return { data: [buf.toString("base64"), "base64"] };
}

/** Encodes a minimal SPL / Token-2022 mint account with decimals u8 at byte 44. */
function mintAccount(decimals) {
  const buf = Buffer.alloc(82);
  buf[44] = decimals;
  return { data: [buf.toString("base64"), "base64"] };
}

const ANSWER = [
  { jsonrpc: "2.0", id: "registry", result: Array.from({ length: 37 }, (_, i) => ({ pubkey: `p${i}`, account: {} })) },
  { jsonrpc: "2.0", id: "vault", result: { context: { slot: 1 }, value: 12_480_000_000 } },
  { jsonrpc: "2.0", id: "assets", result: [] },
];

function fakeFetch(answer, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    const next = typeof answer === "function" ? answer(calls.length - 1, JSON.parse(init.body)) : answer;
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("the counter reads the ring's SOL vault, user records, and SPL asset registries as the SDK names them", () => {
  assert.equal(RING_SOL_VAULT, "CiNmas621VuyofiDSrEPfTXHKrdZuB6jMKECyNiMpLXE", "the vault of PROBE.md, CiNm…pLXE");
  assert.ok(RING_PROGRAMS.has(RING_REGISTRY), "the registry is one of the ring's two programs");
  assert.ok(RING_PROGRAMS.has(RING_POOL), "the pool is the other of the ring's two programs");
  assert.equal(USER_RECORD_BYTES, 100);
  assert.equal(ASSET_REGISTRY_BYTES, 48);
  assert.equal(ASSET_REGISTRY_MARK, "6");
  const [vault, registry, assets] = ringCountBatch();
  assert.deepEqual([vault.method, registry.method, assets.method], ["getBalance", "getProgramAccounts", "getProgramAccounts"]);
  assert.equal(vault.params[0], RING_SOL_VAULT);
  assert.equal(registry.params[0], RING_REGISTRY);
  assert.deepEqual(registry.params[1].dataSlice, { offset: 0, length: 0 }, "records counted without their data");
  assert.deepEqual(registry.params[1].filters, [{ dataSize: 100 }, { memcmp: { offset: 0, bytes: "2" } }], "a user record: 100 bytes, first byte 1");
  assert.equal(assets.params[0], RING_POOL);
  assert.deepEqual(assets.params[1].filters, [{ dataSize: 48 }, { memcmp: { offset: 0, bytes: "6" } }], "an splAssetRegistry: 48 bytes, first byte 5");
  assert.ok(rpcAllowed(ringCountBatch()), "nothing the relay would not pass");
  const bundle = read("../../public/privacy/spr-0.9.0-alpha.mjs");
  // The minifier's names change with every rebuild of the bundle; the bytes and the checks stay.
  assert.ok(bundle.includes("(Uint8Array.from([174,9,251,185,56,68,80,105,187,159,161,65,25,120,15,51,227,171,191,213,18,39,39,20,57,237,147,228,185,57,125,253]))"), "the SDK's SOL vault, byte for byte");
  const record = bundle.match(/\{if\([\w$]+\.length!==([\w$]+)\)throw new [\w$]+\("WALLET_INVALID_USER_RECORD"\);let ([\w$]+)=new [\w$]+\([\w$]+\);if\(\2\.u8\(\)!==1\)/);
  assert.ok(record && bundle.includes(`${record[1]}=100`), "the SDK's user record: 100 bytes, first byte 1");
  assert.ok(bundle.includes("splAssetRegistry:5"), "the SDK's splAssetRegistry discriminator byte");
  assert.ok(bundle.includes(',48,') && bundle.includes('"spl_asset_vault"'), "the SDK's 48-byte asset registry and spl_asset_vault PDA seed");
});

test("the answer is read by id; anything else is unknown, never zero", () => {
  assert.equal(lamportsFrom(ANSWER), "12480000000");
  assert.equal(balancesFrom(ANSWER), 37);
  assert.deepEqual(mintsFrom(ANSWER), []);
  assert.equal(balancesFrom([{ id: "registry", result: { context: {}, value: [{}, {}] } }]), 2, "the answer with its context");
  assert.equal(lamportsFrom([{ id: "vault", result: 5 }]), "5");
  assert.deepEqual(mintsFrom([{ id: "assets", result: [assetRegistryAccount(PYUSD, 2), assetRegistryAccount(USDC, 1)] }]), [USDC, PYUSD], "ordered by assetId");
  assert.equal(parseVaultBalance(tokenAccount(500_000_000n)), "500000000");
  assert.equal(parseVaultBalance(null), "0");
  assert.equal(parseVaultBalance({ data: ["AA==", "base64"] }), null);
  assert.equal(parseMintDecimals(mintAccount(6)), 6);
  assert.equal(parseMintDecimals(null), null);
  for (const bad of [null, {}, [], [{ id: "vault", error: { code: 1 } }], [{ id: "vault", result: { value: -1 } }], [{ id: "vault", result: { value: 1.5 } }], [{ id: "vault", result: { value: "9" } }]]) {
    assert.equal(lamportsFrom(bad), null, JSON.stringify(bad));
    assert.equal(balancesFrom(bad), null, JSON.stringify(bad));
    assert.equal(mintsFrom(bad), null, JSON.stringify(bad));
  }
});

test("one batch when only SOL is registered; kept a minute; without a key nothing is read", async () => {
  forgetRingCount();
  assert.equal(await readRingCount({ key: "", fetchImpl: fakeFetch(ANSWER, []) }), null);
  const calls = [];
  let clock = 1_000_000;
  const now = () => clock;
  const first = await readRingCount({ key: "K", fetchImpl: fakeFetch(ANSWER, calls), now });
  assert.deepEqual(first, {
    network: "devnet",
    lamports: "12480000000",
    balances: 37,
    coins: [{ mint: RING_SOL, amount: "12480000000", decimals: 9 }],
    coinCount: 1,
    readAt: new Date(1_000_000).toISOString(),
  });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.host, RELAY_HOST);
  assert.equal(url.searchParams.get("api-key"), "K");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), ringCountBatch());
  clock += RING_COUNT_KEEP_MS - 1;
  assert.equal(await readRingCount({ key: "K", fetchImpl: fakeFetch(ANSWER, calls), now }), first, "kept");
  assert.equal(calls.length, 1);
  clock += 2;
  await readRingCount({ key: "K", fetchImpl: fakeFetch(ANSWER, calls), now });
  assert.equal(calls.length, 2, "asked again after a minute");
});

test("counts all ring coins (SOL + registered SPL & Token-2022 vaults) via spl_asset_vault PDAs", async () => {
  forgetRingCount();
  const calls = [];
  const multi = (callIndex, body) => {
    if (callIndex === 0) {
      return [
        { jsonrpc: "2.0", id: "vault", result: { context: { slot: 10 }, value: 3_000_000_000 } },
        { jsonrpc: "2.0", id: "registry", result: [{ pubkey: "u1", account: {} }, { pubkey: "u2", account: {} }] },
        { jsonrpc: "2.0", id: "assets", result: [assetRegistryAccount(PYUSD, 2), assetRegistryAccount(USDC, 1)] },
      ];
    }
    assert.equal(body[0].method, "getMultipleAccounts");
    assert.deepEqual(body[0].params[0], [splVaultOf(USDC), splVaultOf(PYUSD), USDC, PYUSD]);
    assert.ok(rpcAllowed(body), "vault batch stays within the relay's allowed RPC methods");
    return [
      {
        jsonrpc: "2.0",
        id: body[0].id,
        result: {
          context: { slot: 10 },
          value: [tokenAccount(250_000_000n), tokenAccount(0n), mintAccount(6), mintAccount(6)],
        },
      },
    ];
  };
  const count = await readRingCount({ key: "K", fetchImpl: fakeFetch(multi, calls), now: () => 5_000 });
  assert.equal(calls.length, 2);
  assert.deepEqual(count, {
    network: "devnet",
    lamports: "3000000000",
    balances: 2,
    coins: [
      { mint: RING_SOL, amount: "3000000000", decimals: 9 },
      { mint: USDC, amount: "250000000", decimals: 6 },
      { mint: PYUSD, amount: "0", decimals: 6 },
    ],
    coinCount: 2,
    readAt: new Date(5_000).toISOString(),
  });
  // If the follow-up vault read fails, coins stays null (never pretends SPL balances are zero), while SOL & balances still return.
  forgetRingCount();
  const brokenVault = (callIndex) =>
    callIndex === 0
      ? [
          { jsonrpc: "2.0", id: "vault", result: { value: 1_000_000_000 } },
          { jsonrpc: "2.0", id: "registry", result: [{}] },
          { jsonrpc: "2.0", id: "assets", result: [assetRegistryAccount(USDC, 1)] },
        ]
      : new Error("rpc timeout");
  const partial = await readRingCount({ key: "K", fetchImpl: fakeFetch(brokenVault, []), now: () => 6_000 });
  assert.deepEqual({ lamports: partial.lamports, balances: partial.balances, coins: partial.coins, coinCount: partial.coinCount }, { lamports: "1000000000", balances: 1, coins: null, coinCount: null });
  forgetRingCount();
});

test("a failed read keeps the last good one, and with none says unknown", async () => {
  forgetRingCount();
  assert.equal(await readRingCount({ key: "K", fetchImpl: fakeFetch(new Error("down"), []) }), null);
  assert.equal(await readRingCount({ key: "K", fetchImpl: fakeFetch([{ id: "vault", error: {} }], []) }), null);
  let clock = 0;
  const good = await readRingCount({ key: "K", fetchImpl: fakeFetch(ANSWER, []), now: () => clock });
  clock += RING_COUNT_KEEP_MS + 1;
  assert.equal(await readRingCount({ key: "K", fetchImpl: fakeFetch(new Error("down"), []), now: () => clock }), good);
  forgetRingCount();
  const half = await readRingCount({ key: "K", fetchImpl: fakeFetch([ANSWER[1]], []), now: () => clock });
  assert.deepEqual({ lamports: half.lamports, balances: half.balances, coins: half.coins, coinCount: half.coinCount }, { lamports: "12480000000", balances: null, coins: null, coinCount: null }, "one half read is still a count");
  forgetRingCount();
});

test("the door is a read on the switch's network only, behind the private switch, and keeps the key on the server", () => {
  const route = read("../../app/api/v1/privacy/ring/route.ts");
  assert.match(route, /export async function GET/);
  assert.doesNotMatch(route, /export async function (POST|PUT|PATCH|DELETE)/);
  assert.match(route, /const network = openNetwork\(\);\n  if \(!network\) return new NextResponse\(null, \{ status: 404 \}\);/);
  assert.match(route, /readRingCount\(\{ key: relayKey\(network\), network \}\)/, "the network's own key, on the server");
  assert.doesNotMatch(route, /HELIUS_[A-Z_]*API_KEY/);
  assert.match(route, /publicCacheHeaders\(60, 120\)/);
  assert.doesNotMatch(read("./ring-count.ts"), /mainnet/i, "the counter follows the network it is handed, names none");
  assert.doesNotMatch(read("../../terminal/ui/PrivacyBand.tsx"), /helius-rpc|api-key|HELIUS/, "the browser reads Ryntra's door only");
});
