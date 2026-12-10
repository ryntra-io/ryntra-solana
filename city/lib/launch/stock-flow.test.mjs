import assert from "node:assert/strict";
import test from "node:test";

import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

import { CURVE_PROGRAM, checkConfig, partnerVault } from "./config-check.ts";
import { checkCreation } from "./create-check.ts";
import { STOCK_HALF_WAY, runStockPairLaunch } from "./stock-flow.ts";
import { httpEngine } from "./engine.ts";

/* «Paired with a stock» from the city: the pair (a config of one launch) read back and signed first, then the
   coin on it, read back with that config as its one curve. Every route is the engine's own; nothing is signed unread. */

const BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const FIELDS = { name: "Kite", symbol: "KITE", picture: { base64: BASE64, url: `data:image/png;base64,${BASE64}` } };
const key = (n) => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58();
const CREATOR = key(1);
const CONFIG = key(2);
const STOCK = key(3);
const OTHER = key(4);
const VAULT = partnerVault("solana:mainnet");
const HASH = "11111111111111111111111111111111";

/** A `create_config` transaction as DBC's IDL lays it out: config, fee claimer, leftover receiver, quote mint, payer. */
function configWire({ payer = CREATOR, config = CONFIG, quote = STOCK, claimer = VAULT, extra = null } = {}) {
  const data = Buffer.from([201, 207, 243, 114, 75, 111, 47, 189, 0, 0]);
  const keys = [config, claimer, claimer, quote, payer, SystemProgram.programId.toBase58(), key(9), CURVE_PROGRAM].map((address, index) => ({
    pubkey: new PublicKey(address),
    isSigner: index === 0 || index === 4,
    isWritable: index === 0 || index === 4,
  }));
  const tx = new Transaction({ feePayer: new PublicKey(payer), recentBlockhash: HASH });
  if (extra) tx.add(extra);
  tx.add(new TransactionInstruction({ programId: new PublicKey(CURVE_PROGRAM), keys, data }));
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

test("the pair's bytes are read back: the creator pays, the config is the one named, in the stock picked, Ryntra's vault its claimer", () => {
  const args = { network: "solana:mainnet", creator: CREATOR, config: CONFIG, quoteMint: STOCK };
  assert.ok(VAULT, "the registry names the partner vault on mainnet");
  assert.deepEqual(checkConfig({ ...args, wire: configWire() }), { ok: true });
  assert.equal(checkConfig({ ...args, wire: configWire({ quote: OTHER }) }).ok, false, "another pair");
  assert.equal(checkConfig({ ...args, wire: configWire({ config: OTHER }) }).ok, false, "another config");
  assert.equal(checkConfig({ ...args, wire: configWire({ claimer: OTHER }) }).ok, false, "another claimer");
  assert.equal(checkConfig({ ...args, wire: configWire({ payer: OTHER }) }).ok, false, "someone else pays");
  const transfer = SystemProgram.transfer({ fromPubkey: new PublicKey(CREATOR), toPubkey: new PublicKey(OTHER), lamports: 1 });
  assert.equal(checkConfig({ ...args, wire: configWire({ extra: transfer }) }).ok, false, "a transfer beside the config");
  assert.equal(checkConfig({ ...args, wire: "not bytes" }).ok, false);
  /* On the stand the vault is the stand's own: only the rest is read. */
  assert.deepEqual(checkConfig({ ...args, network: "solana:devnet", wire: configWire({ claimer: OTHER }) }), { ok: true });
});

test("a creation on a config of its own names it: «Розширений» without the config is never read as a launch", () => {
  const base = { wire: configWire(), network: "solana:devnet", creator: CREATOR, token: OTHER, payerCoveredLamports: "1", coin: { name: "Kite", symbol: "KITE", uri: "https://x" } };
  assert.equal(checkCreation({ ...base, preset: "advanced" }).reason, "No config named for this preset.");
  assert.equal(checkCreation({ ...base, preset: "classic", config: CONFIG }).reason, "No config named for this preset.");
});

/** An engine that answers the stock-pair routes and the launch's, and keeps what it was asked. */
function engine(over = {}) {
  const calls = [];
  const bodies = {};
  const ok = (data) => ({ ok: true, data });
  return {
    calls,
    bodies,
    metadata: async (body) => (calls.push("metadata"), ok({ name: body.name, symbol: body.symbol, metadataUri: "https://ryntra.io/m/1", imageUri: "https://ryntra.io/i/1" })),
    stockPairBuild: async (body) => {
      calls.push("stockPairBuild");
      bodies.stockPairBuild = body;
      return over.stockPairBuild?.(body) ?? ok({ buildId: "a".repeat(32), network: "solana:devnet", config: CONFIG, unsignedWireBase64: "CONFIG", creatorCostLamports: "3000000", quote: { mint: body.quoteMint }, signableMs: 20_000 });
    },
    configSubmit: async (body) => {
      calls.push("configSubmit");
      bodies.configSubmit = body;
      return over.configSubmit?.(body) ?? ok({ config: CONFIG, signature: "sig", state: "CREATED" });
    },
    build: async (body) => {
      calls.push("build");
      bodies.build = body;
      return over.build?.(body) ?? ok({ buildId: "b".repeat(32), network: "solana:devnet", unsignedWireBase64: "COIN", lockUnsignedWireBase64: null, token: OTHER, payerCoveredLamports: "7000000", creatorCostLamports: "9000000", signableMs: 20_000 });
    },
    submit: async (body) => {
      calls.push("submit");
      bodies.submit = body;
      return ok({ token: OTHER, signature: "sig2", state: "LAUNCHED" });
    },
  };
}

const signer = { wallet: "Phantom", address: CREATOR, sign: async (wires) => ({ ok: true, signed: wires }) };
const pass = () => ({ ok: true });

async function launch(over = {}) {
  const phases = [];
  const made = [];
  const eng = over.engine ?? engine();
  const result = await runStockPairLaunch({
    engine: eng,
    signer,
    fields: FIELDS,
    network: "solana:devnet",
    quoteMint: STOCK,
    onPhase: (phase) => phases.push(phase),
    onMade: (next) => made.push(next),
    switchOpen: true,
    checkConfig: pass,
    checkCreation: pass,
    ...over,
  });
  return { result, phases, made, engine: eng };
}

test("a stock-paired launch: the pair is built, read, signed and sent, then the coin on that very config", async () => {
  const { result, phases, made, engine: eng } = await launch();
  assert.deepEqual(eng.calls, ["metadata", "stockPairBuild", "configSubmit", "build", "submit"]);
  assert.deepEqual(eng.bodies.stockPairBuild, { creator: CREATOR, quoteMint: STOCK });
  assert.equal(eng.bodies.build.preset, "advanced");
  assert.equal(eng.bodies.build.advancedConfig, CONFIG);
  assert.equal(eng.bodies.build.firstBuyRaw, "0");
  assert.deepEqual(
    phases.filter((phase) => phase.step === "sign").map((phase) => phase.stock.stage),
    ["PAIR", "COIN"],
  );
  assert.equal(result.step, "done");
  assert.equal(result.liftoff.token, OTHER);
  /* Made, then used: the next coin makes its own pair. */
  assert.deepEqual(made, [{ config: CONFIG, quoteMint: STOCK, creator: CREATOR, network: "solana:devnet" }, null]);
});

test("a pair the creator made and did not launch on is taken up: no second rent is asked", async () => {
  const { result, engine: eng } = await launch({ made: { config: CONFIG, quoteMint: STOCK, creator: CREATOR, network: "solana:devnet" } });
  assert.deepEqual(eng.calls, ["metadata", "build", "submit"]);
  assert.equal(result.step, "done");
  /* Another stock's pair is not this launch's. */
  const other = await launch({ made: { config: CONFIG, quoteMint: OTHER, creator: CREATOR, network: "solana:devnet" } });
  assert.deepEqual(other.engine.calls, ["metadata", "stockPairBuild", "configSubmit", "build", "submit"]);
});

test("bytes that do not read as the pair shown never reach the wallet", async () => {
  let asked = 0;
  const { result, engine: eng } = await launch({ signer: { ...signer, sign: async (wires) => ((asked += 1), { ok: true, signed: wires }) }, checkConfig: () => ({ ok: false, reason: "Another pair." }) });
  assert.equal(asked, 0);
  assert.equal(result.step, "failed");
  assert.equal(result.failure.code, "CITY_BUILD_UNEXPECTED");
  assert.deepEqual(eng.calls, ["metadata", "stockPairBuild"]);
});

test("an engine that built another stock is refused before the wallet", async () => {
  const eng = engine({ stockPairBuild: () => ({ ok: true, data: { buildId: "a".repeat(32), network: "solana:devnet", config: CONFIG, unsignedWireBase64: "X", creatorCostLamports: null, quote: { mint: OTHER }, signableMs: 20_000 } }) });
  const { result } = await launch({ engine: eng });
  assert.equal(result.failure.code, "CITY_BUILD_UNEXPECTED");
});

test("a send that answers another config than the one read back: refused in one line, no coin built or signed on it", async () => {
  let asked = 0;
  const eng = engine({ configSubmit: () => ({ ok: true, data: { config: OTHER, signature: "sig", state: "CREATED" } }) });
  const { result, made } = await launch({ engine: eng, signer: { ...signer, sign: async (wires) => ((asked += 1), { ok: true, signed: wires }) } });
  assert.equal(result.step, "failed");
  assert.equal(result.failure.code, "CITY_BUILD_UNEXPECTED");
  assert.equal(result.failure.message, "The engine sent another pair than the one read.");
  assert.equal(asked, 1, "only the pair was signed — the coin never reached the wallet");
  assert.deepEqual(eng.calls, ["metadata", "stockPairBuild", "configSubmit"]);
  assert.deepEqual(made, [], "a pair that does not match is never kept for the next press");
});

test("the coin stopped after its pair landed: said half-way — the pair's rent spent — and the pair kept for the next press", async () => {
  const eng = engine({ build: () => ({ ok: false, code: "NETWORK_BUSY", message: "busy" }) });
  const { result, made } = await launch({ engine: eng });
  assert.equal(result.step, "failed");
  assert.equal(result.failure.code, STOCK_HALF_WAY);
  assert.match(result.failure.message, /^NETWORK_BUSY/);
  assert.deepEqual(made, [{ config: CONFIG, quoteMint: STOCK, creator: CREATOR, network: "solana:devnet" }]);
});

test("the coin's creation is read with the pair's config as its one curve", async () => {
  const seen = [];
  await launch({ checkCreation: (args) => (seen.push(args), { ok: true }) });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].preset, "advanced");
  assert.equal(seen[0].config, CONFIG);
});

test("closed where launching is closed, and where the engine serves no stock pair", async () => {
  const closed = await launch({ switchOpen: false });
  assert.equal(closed.result.failure.code, "CITY_LAUNCH_CLOSED");
  const { stockPairBuild: _a, configSubmit: _b, ...plain } = engine();
  const none = await launch({ engine: plain });
  assert.equal(none.result.failure.code, "CITY_LAUNCH_CLOSED");
});

test("over HTTP the stock pair is the engine's own routes", async () => {
  const seen = [];
  const eng = httpEngine(async (path, init) => (seen.push(`${init?.method ?? "GET"} ${path}`), Response.json({})));
  await eng.stockPairs();
  await eng.stockPairBuild({ creator: CREATOR, quoteMint: STOCK });
  await eng.configSubmit({ buildId: "a".repeat(32), creator: CREATOR, signedWireBase64: "x" });
  assert.deepEqual(seen, ["GET /api/v1/launch/stock-pair", "POST /api/v1/launch/stock-pair/build", "POST /api/v1/launch/advanced/config/submit"]);
});
