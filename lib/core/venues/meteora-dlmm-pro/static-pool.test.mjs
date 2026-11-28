/**
 * A DLMM Pro pool from a public static config, and the table of those configs read from mainnet — with no
 * network: the rehearsal's recorded state (`./fixtures/rehearsal.json.gz`), the config's bytes written from the table
 * exactly as mainnet holds them. The same build lands on mainnet's program in LiteSVM in
 * `scripts/launch-qa/dlmm-pro-static-pool-rehearsal.mjs`; the table is checked against the chain by
 * `scripts/launch-qa/dlmm-pro-static-configs.mjs`.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { DlmmProIDL, derivePool, deriveStaticConfig } from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";

import { readFixture, rentOf, rpcConnection, snapshotSource } from "./fixture-kit.mjs";

const { createDlmmProVenue } = await import("./venue.server.ts");
const { DlmmProRefusal, DLMM_PRO_PROGRAM } = await import("./sdk.server.ts");
const { sqrtPriceX64OfPrice } = await import("./ticks.ts");
const configs = await import("./static-configs.server.ts");
const { DEFAULT_STATIC_CONFIG, STATIC_CONFIG_ROWS, STATIC_CONFIGS_READ, staticConfigAddress, staticConfigBytes, staticConfigRow, staticConfigRowOf, staticConfigTermsOf, staticConfigsWhere } = configs;

const fixture = readFixture(new URL("./fixtures/rehearsal.json.gz", import.meta.url));
const { who, addresses } = fixture;
const key = (address) => new PublicKey(address);
const refused = (work) => work().then(() => null, (error) => (error instanceof DlmmProRefusal ? error.code : `not a refusal: ${error}`));
const DEFAULT_ROW = staticConfigRow(DEFAULT_STATIC_CONFIG);
const configAccount = (data) => ({ owner: DLMM_PRO_PROGRAM, lamports: rentOf(data.length), data: Buffer.from(data).toString("base64"), executable: false });

function at(moment, changes = {}) {
  const snapshot = fixture.snapshots[moment];
  const accounts = { [DEFAULT_STATIC_CONFIG]: configAccount(staticConfigBytes(DEFAULT_ROW)), ...snapshot.accounts };
  for (const [address, entry] of Object.entries(changes)) {
    if (entry === null) delete accounts[address];
    else accounts[address] = { ...(accounts[address] ?? {}), ...entry };
  }
  const connection = rpcConnection(snapshotSource({ ...snapshot, accounts }, {}));
  return { connection, venue: createDlmmProVenue({ connection, referralOwner: who.referral }) };
}

function instructionsOf(wireBase64) {
  const message = VersionedTransaction.deserialize(Buffer.from(wireBase64, "base64")).message;
  const keys = message.staticAccountKeys.map((entry) => entry.toBase58());
  return {
    signers: keys.slice(0, message.header.numRequiredSignatures),
    list: message.compiledInstructions.map((ix) => ({ program: keys[ix.programIdIndex], accounts: ix.accountKeyIndexes.map((index) => keys[index]), data: Buffer.from(ix.data) })).filter((ix) => ix.program !== "ComputeBudget111111111111111111111111111111"),
  };
}

/* The rehearsal's coin at five millionths of a dollar — its own price, and the market's. */
const PRICE = "0.000005";
const request = { wallet: who.creator, tokenX: addresses.coin, tokenY: addresses.usdc, price: PRICE, marketPrice: PRICE };

test("the table holds every public static config of mainnet, each written again to the byte", () => {
  assert.equal(STATIC_CONFIG_ROWS.length, STATIC_CONFIGS_READ.count);
  assert.equal(STATIC_CONFIGS_READ.count, 1_848, "read 27.11.2026");
  assert.equal(STATIC_CONFIGS_READ.program, DLMM_PRO_PROGRAM);
  assert.match(STATIC_CONFIGS_READ.readAt, /^2026-11-27T/);
  assert.equal(new Set(STATIC_CONFIG_ROWS.map((row) => row[0])).size, STATIC_CONFIG_ROWS.length, "one row an index");
  const bytes = STATIC_CONFIG_ROWS.map((row) => staticConfigBytes(row));
  for (const [at, row] of STATIC_CONFIG_ROWS.entries()) {
    assert.deepEqual(staticConfigRowOf(bytes[at]).row, row);
    assert.equal(staticConfigRowOf(bytes[at]).creatorAuthority, "11111111111111111111111111111111");
  }
  assert.equal(createHash("sha256").update(Buffer.concat(bytes)).digest("hex"), STATIC_CONFIGS_READ.sha256, "the chain's own bytes, as read");
  /* The address is the index's: 50 of them by the SDK's own derivation. */
  for (const row of STATIC_CONFIG_ROWS.slice(0, 50)) assert.equal(staticConfigAddress(row[0]), deriveStaticConfig(row[0]).toBase58());
});

test("the default config is a fixed 1 % in token Y, liquidity 90 % and the protocol 10 %, at a spacing of 128", () => {
  const terms = staticConfigTermsOf(DEFAULT_ROW);
  assert.equal(terms.address, DEFAULT_STATIC_CONFIG);
  assert.equal(terms.index, 103);
  assert.deepEqual(terms.baseFee, { kind: "fixed", bps: 100 });
  assert.equal(terms.feeCoin, "tokenY");
  assert.equal(terms.tickSpacing, 128);
  assert.ok(Math.abs(terms.stepBps - 128.8) < 0.1, `one step ${terms.stepBps} bps`);
  assert.equal(terms.dynamicFee, false);
  assert.equal(terms.dynamicCeilingBps, 0);
  assert.equal(terms.liquidityMining, false);
  assert.equal(terms.activation, "timestamp");
  assert.equal(terms.protocolShareBps, 1_000);
  assert.equal(terms.liquidityShareBps, 9_000);
  /* Mainnet has four configs of a fixed 1 % in token Y, all at 128: with and without the volatility fee, with and without mining. */
  const onePercentInY = staticConfigsWhere((item) => item.baseFee.kind === "fixed" && item.baseFee.bps === 100 && item.feeCoin === "tokenY");
  assert.deepEqual(onePercentInY.map((item) => [item.index, item.tickSpacing, item.dynamicFee, item.liquidityMining]), [[101, 128, true, false], [103, 128, false, false], [1025, 128, true, true], [1027, 128, false, true]]);
  /* No public config has a spacing of 100. */
  assert.equal(staticConfigsWhere((item) => item.tickSpacing === 100).length, 0);
});

test("a row's bytes refuse what the table could not write again", () => {
  const good = staticConfigBytes(DEFAULT_ROW);
  assert.throws(() => staticConfigRowOf(good.subarray(0, 127)));
  const marked = Buffer.from(good);
  marked[0] ^= 1;
  assert.throws(() => staticConfigRowOf(marked), /Not a static config/);
  const padded = Buffer.from(good);
  padded[20] = 1;
  assert.throws(() => staticConfigRowOf(padded), /padding/);
  const owned = Buffer.from(good);
  key(who.creator).toBuffer().copy(owned, 24);
  assert.equal(staticConfigRowOf(owned).creatorAuthority, who.creator, "a private config reads, with its wallet named");
});

test("a pool from the default config: the pair at the config's address, the first price exactly, the wallet the one signer", async () => {
  const { venue } = at("beforeOpening");
  const build = await venue.pools.buildStaticPool(request);
  const address = derivePool(key(DEFAULT_STATIC_CONFIG), key(addresses.coin), key(addresses.usdc), key(DLMM_PRO_PROGRAM)).toBase58();
  assert.equal(build.pool, address);
  assert.equal(venue.pools.configPoolAddress(DEFAULT_STATIC_CONFIG, addresses.usdc, addresses.coin), address, "whichever coin is named first");
  assert.equal(build.config, DEFAULT_STATIC_CONFIG);
  assert.deepEqual(build.terms, staticConfigTermsOf(DEFAULT_ROW));
  const { signers, list } = instructionsOf(build.wireBase64);
  assert.deepEqual(signers, [who.creator], "nobody signs beside the payer: the config is public");
  assert.deepEqual(build.cosigners, []);
  assert.equal(build.feeLamports, 5_000);
  const call = list.at(-1);
  assert.equal(call.program, DLMM_PRO_PROGRAM);
  const mark = Buffer.from(DlmmProIDL.instructions.find((entry) => entry.name === "initialize_pool_with_static_config").discriminator);
  assert.ok(call.data.subarray(0, 8).equals(mark), "initialize_pool_with_static_config");
  const sqrt = sqrtPriceX64OfPrice(PRICE, 6, 6);
  const told = call.data.readBigUInt64LE(8) + (call.data.readBigUInt64LE(16) << 64n);
  assert.equal(told, sqrt, "the first price as asked — not moved to a tick");
  assert.equal(build.initialSqrtPriceX64, sqrt.toString());
  assert.ok(Math.abs(build.startPrice / Number(PRICE) - 1) < 1e-9);
  assert.equal(build.gapBps, 0);
  assert.ok(call.accounts.includes(DEFAULT_STATIC_CONFIG) && call.accounts.includes(address));
  /* The pair's launch pool is the rehearsal's, already made: told, not refused. */
  assert.equal(build.pairLaunchPool, addresses.pool);
  /*
   * The rent of what the program makes, as the stand measured it on mainnet's program (rehearsal B): the pool 648 bytes,
   * its oracle 72, two vaults of 165 — a Token-2022 coin that asks nothing of its accounts gets a bare one. A launch
   * pool's build sizes its vaults the same way (`vaultBytesOf`): the same accounts, the same rent.
   */
  assert.equal(build.rentLamports, rentOf(648) + rentOf(72) + 2 * rentOf(165));
  const launch = await at("beforeOpening", { [addresses.pool]: null }).venue.pools.buildLaunchPool({ wallet: who.creator, tokenX: addresses.coin, tokenY: addresses.usdc, tickSpacing: 128, initialTickId: venue.pools.tickOfPrice(PRICE, 6, 6, 128), baseFee: { kind: "fixed", bps: 100 }, dynamicFee: false, collectFee: "tokenY" });
  assert.equal(launch.rentLamports, build.rentLamports);
  const free = await at("beforeOpening", { [addresses.pool]: null }).venue.pools.buildStaticPool(request);
  assert.equal(free.pairLaunchPool, null, "no launch pool — none named");
});

test("the first price within one step of the market's — and refused beyond it", async () => {
  const { venue } = at("beforeOpening");
  /* One step at 128 is 1.29 %: 1.2 % above and below pass, 1.4 % does not. */
  const above = await venue.pools.buildStaticPool({ ...request, price: "0.00000506" });
  assert.ok(above.gapBps > 119 && above.gapBps < 121, `${above.gapBps}`);
  const below = await venue.pools.buildStaticPool({ ...request, price: "0.00000494" });
  assert.ok(below.gapBps < -119 && below.gapBps > -121, `${below.gapBps}`);
  assert.equal(await refused(() => venue.pools.buildStaticPool({ ...request, price: "0.00000507" })), "BAD_INPUT", "1.4 % above");
  /* Below, one step is ÷1.0129 — 1.27 %: 1.26 % passes, 1.30 % does not. */
  assert.ok((await venue.pools.buildStaticPool({ ...request, price: "0.000004937" })).gapBps < -125);
  assert.equal(await refused(() => venue.pools.buildStaticPool({ ...request, price: "0.000004935" })), "BAD_INPUT", "1.30 % below");
  /* Either order of the pair names the same pool. */
  const flipped = await venue.pools.buildStaticPool({ ...request, tokenX: addresses.usdc, tokenY: addresses.coin, price: "200000", marketPrice: "200000" }).catch((error) => error.code);
  assert.equal(flipped, "BAD_INPUT", "USDC as X: the config takes its fee in Y, and Y is not USDC");
  assert.equal(await refused(() => venue.pools.buildStaticPool({ ...request, marketPrice: "0.0000051" })), "BAD_INPUT", "the market 2 % above the first price");
  assert.equal(await refused(() => venue.pools.buildStaticPool({ ...request, price: "5e-6" })), "BAD_INPUT", "not a plain decimal");
  assert.equal(await refused(() => venue.pools.buildStaticPool({ ...request, price: "0" })), "BAD_INPUT");
  assert.equal(await refused(() => venue.pools.buildStaticPool({ ...request, marketPrice: undefined })), "BAD_INPUT", "no market price — no build");
});

test("refused before a signature: no config, a private one, one that changed, a pair already in it, a fee coin it does not take, two of one coin, an empty wallet", async () => {
  const base = at("beforeOpening");
  const elsewhere = PublicKey.unique().toBase58();
  assert.equal(await refused(() => base.venue.pools.buildStaticPool({ ...request, config: elsewhere })), "BAD_INPUT", "nothing there");
  assert.equal(await refused(() => base.venue.pools.buildStaticPool({ ...request, config: addresses.pool })), "BAD_INPUT", "a pool is not a config");
  const owned = Buffer.from(staticConfigBytes(DEFAULT_ROW));
  key(who.creator).toBuffer().copy(owned, 24);
  assert.equal(await refused(() => at("beforeOpening", { [DEFAULT_STATIC_CONFIG]: configAccount(owned) }).venue.pools.buildStaticPool(request)), "BAD_INPUT", "a private config");
  /* The default's index made again by an operator with a fee of 5 %: still public, no longer what the table read. */
  const changed = staticConfigBytes([DEFAULT_ROW[0], DEFAULT_ROW[1], DEFAULT_ROW[2], DEFAULT_ROW[3], DEFAULT_ROW[4], 0, "80f0fa02", null]);
  assert.equal(await refused(() => at("beforeOpening", { [DEFAULT_STATIC_CONFIG]: configAccount(changed) }).venue.pools.buildStaticPool(request)), "BAD_INPUT", "a config that changed");
  /* A config the table does not have, public: read from the chain and taken at its own terms. */
  const unknown = staticConfigAddress(999_999);
  const fresh = staticConfigBytes([999_999, 1, 64, 0, 1, 0, "40420f", null]);
  const other = await at("beforeOpening", { [unknown]: configAccount(fresh) }).venue.pools.buildStaticPool({ ...request, config: unknown });
  assert.deepEqual([other.terms.baseFee, other.terms.tickSpacing], [{ kind: "fixed", bps: 10 }, 64]);
  /* A config's bytes at an address its index does not derive are no config the program made. */
  assert.equal(await refused(() => at("beforeOpening", { [elsewhere]: configAccount(fresh) }).venue.pools.buildStaticPool({ ...request, config: elsewhere })), "BAD_INPUT");
  const address = derivePool(key(DEFAULT_STATIC_CONFIG), key(addresses.coin), key(addresses.usdc), key(DLMM_PRO_PROGRAM)).toBase58();
  assert.equal(await refused(() => at("beforeOpening", { [address]: fixture.snapshots.beforeOpening.accounts[addresses.pool] }).venue.pools.buildStaticPool(request)), "POOL_EXISTS");
  assert.equal(await refused(() => at("beforeOpening", { [address]: fixture.snapshots.beforeOpening.accounts[addresses.pool] }).venue.pools.buildStaticPool({ ...request, tokenX: addresses.usdc, tokenY: addresses.coin })), "POOL_EXISTS", "the same pool whichever coin is first");
  /* A config whose pools have opening rules (extension bit 1): their rent and their opening are not this build's. */
  const gated = staticConfigAddress(999_998);
  assert.equal(await refused(() => at("beforeOpening", { [gated]: configAccount(staticConfigBytes([999_998, 1, 128, 2, 1, 0, "809698", null])) }).venue.pools.buildStaticPool({ ...request, config: gated })), "BAD_INPUT", "opening rules");
  /* Values the release does not have are refused, never read as the nearest. */
  assert.throws(() => staticConfigRowOf(staticConfigBytes([1, 2, 128, 0, 1, 0, "809698", null])), /fee coin mode/);
  assert.throws(() => staticConfigRowOf(staticConfigBytes([1, 1, 128, 0, 2, 0, "809698", null])), /activation type/);
  assert.throws(() => staticConfigRowOf(staticConfigBytes([1, 1, 128, 4, 1, 0, "809698", null])), /Extensions/);
  assert.equal(await refused(() => base.venue.pools.buildStaticPool({ ...request, tokenY: addresses.coinB })), "BAD_INPUT", "a fee in token Y only pairs with USDC or wrapped SOL");
  assert.equal(await refused(() => base.venue.pools.buildStaticPool({ ...request, tokenY: addresses.coin })), "BAD_INPUT", "two of one coin");
  assert.equal(await refused(() => base.venue.pools.buildStaticPool({ ...request, wallet: who.pauper })), "BALANCE_LOW", "the rent and the fee");
});
