/**
 * The proof on the device: which proofs the device makes and which go to the enclave, the quiet way back to
 * the enclave, the keys kept in the Cache API, and the vendored prover pinned to its digest.
 *
 *   node --test lib/privacy/prover.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { DEVICE_KEY_MAX_BYTES, DEVICE_PROVER_URL, EVERYDAY_KEYS, canProveHere, deviceFetch, deviceKeys, proveKeyOf, routedProofs, withEnclaveBuilds } from "./prover-route.ts";
import { PRIVATE_PROVER_DIR, PRIVATE_PROVER_KEY_SET, PRIVATE_PROVER_KEYS, PRIVATE_PROVER_SHA256, PRIVATE_SDK_URL } from "./network.ts";
import { PROVER_KEY_HOST, proverKeyRewrites } from "./prover-keys.ts";

const REPO = join(import.meta.dirname, "..", "..");
const read = (path) => readFileSync(join(REPO, path), "utf8");
const DIR = join(REPO, "public", PRIVATE_PROVER_DIR);
const vendored = (file) => import(pathToFileURL(join(DIR, file)).href);
const hasVendor = existsSync(join(REPO, "scripts/privacy/vendor-prover/package.json"));

const PROVE = (key) => `${DEVICE_PROVER_URL}/prove/${key}`;
const post = { method: "POST", body: "{}" };

/* ---------------- which proofs the device makes ---------------- */

test("the device takes the everyday confidential transfers only: keys up to the cap, never a merge or a ring key", async () => {
  const shapes = [
    { keyFile: "transfer_confidential_1_2.key", keyBytes: 6_867_248 },
    { keyFile: "transfer_confidential_2_8.key", keyBytes: 16_700_949 },
    { keyFile: "transfer_confidential_3_2.key", keyBytes: 20_000_000 },
    { keyFile: "merge_8_1.key", keyBytes: 4_000_000 },
    { keyFile: "transfer_ring_1_2.key", keyBytes: 4_000_000 },
  ];
  assert.deepEqual([...deviceKeys(shapes)].sort(), ["transfer_confidential_1_2.key", "transfer_confidential_2_8.key"]);
  // The pinned prover's own shapes: the everyday keys are among them, the cap holds, nothing wide.
  const { TRANSFER_SHAPES } = await vendored("shapes.js");
  const keys = deviceKeys(TRANSFER_SHAPES);
  for (const key of EVERYDAY_KEYS) assert.ok(keys.has(key), key);
  for (const shape of TRANSFER_SHAPES) assert.equal(keys.has(shape.keyFile), shape.keyBytes <= DEVICE_KEY_MAX_BYTES, shape.keyFile);
  assert.ok(keys.size >= 4 && keys.size <= 10, `${keys.size} device keys`);
});

test("a /prove/<key> to the loopback prover names its key; its other routes are its own; any other URL goes to the relay", () => {
  assert.equal(proveKeyOf(PROVE("transfer_confidential_2_2")), "transfer_confidential_2_2.key");
  assert.equal(proveKeyOf(PROVE("merge_8_1")), "merge_8_1.key");
  assert.equal(proveKeyOf(`${DEVICE_PROVER_URL}/prove/transfer_confidential_2_2/indexed`), "other");
  assert.equal(proveKeyOf(`${DEVICE_PROVER_URL}/health`), "other");
  assert.equal(proveKeyOf(`${DEVICE_PROVER_URL}/prove/../../x_1_2`), "other");
  assert.equal(proveKeyOf("https://ryntra.io/api/v1/privacy/devnet/spr/prove/transfer_confidential_1_2"), null);
  assert.equal(proveKeyOf("not a url"), null);
  assert.equal(new URL(DEVICE_PROVER_URL).hostname, "127.0.0.1", "a loopback address: the SDK sends it the witness in plain and needs no enclave");
});

/* ---------------- the page's fetch ---------------- */

function fakeDevice({ ready = true, answer = () => new Response('{"proof":1}', { status: 200 }) } = {}) {
  const calls = { relay: [], prover: [], warm: [] };
  const device = {
    proverFetch: async (input) => {
      calls.prover.push(String(input));
      return answer();
    },
    ready: async () => ready,
    warm: (key) => calls.warm.push(key),
  };
  const relay = async (input) => {
    calls.relay.push(String(input));
    return new Response("relay", { status: 200 });
  };
  return { device, relay, calls };
}

test("the page's fetch: a ready everyday key is proven here; a cold one is refused at once and fetched for next time", async () => {
  const keys = new Set(["transfer_confidential_1_2.key"]);
  {
    const { device, relay, calls } = fakeDevice();
    const state = { broken: false };
    const f = deviceFetch({ relay, device, keys, state });
    assert.equal((await f(PROVE("transfer_confidential_1_2"), post)).status, 200);
    assert.deepEqual(calls.prover, [PROVE("transfer_confidential_1_2")]);
    assert.equal(calls.relay.length, 0, "the witness never reaches the relay");
    // Everything that is not the loopback prover's goes to the relay as it is.
    assert.equal(await (await f("http://localhost:3000/api/v1/privacy/devnet/spr/getMerkleProofs", post)).text(), "relay");
    assert.equal(calls.relay.length, 1);
  }
  {
    const { device, relay, calls } = fakeDevice({ ready: false });
    const state = { broken: false };
    const f = deviceFetch({ relay, device, keys, state });
    assert.equal((await f(PROVE("transfer_confidential_1_2"), post)).status, 503);
    assert.deepEqual(calls.warm, ["transfer_confidential_1_2.key"]);
    assert.equal(calls.prover.length + calls.relay.length, 0);
    assert.equal(state.broken, false, "a cold key is not a failure");
  }
});

test("the page's fetch: a wide shape, another loopback route, a GET and a failed device are never proven here, and nothing leaves", async () => {
  const keys = new Set(["transfer_confidential_1_2.key"]);
  const { device, relay, calls } = fakeDevice({ answer: () => new Response('{"code":"wasm_prove_failed"}', { status: 500 }) });
  const state = { broken: false };
  const f = deviceFetch({ relay, device, keys, state });
  assert.equal((await f(PROVE("transfer_confidential_16_2"), post)).status, 503);
  assert.equal((await f(PROVE("merge_8_1"), post)).status, 503);
  assert.equal((await f(`${DEVICE_PROVER_URL}/health`)).status, 404);
  assert.equal((await f(PROVE("transfer_confidential_1_2"))).status, 404);
  assert.equal(calls.relay.length + calls.warm.length, 0);
  // The device prover's own failure: not used again on this page.
  assert.equal((await f(PROVE("transfer_confidential_1_2"), post)).status, 500);
  assert.equal(state.broken, true);
  assert.equal((await f(PROVE("transfer_confidential_1_2"), post)).status, 503);
  assert.equal(calls.prover.length, 1);
});

/* ---------------- device first, the enclave after ---------------- */

function services({ device }) {
  const seen = { device: [], enclave: [], merge: [], indexed: [] };
  const enclave = {
    tag: "enclave",
    prove(inputs) {
      assert.equal(this.tag, "enclave", "called on the enclave's own client");
      seen.enclave.push(inputs);
      return Promise.resolve("enclave-proof");
    },
    proveMerge(inputs) {
      seen.merge.push(inputs);
      return Promise.resolve("enclave-merge");
    },
    proveIndexed(request) {
      assert.equal(this.tag, "enclave");
      seen.indexed.push(request);
      return Promise.resolve("enclave-indexed");
    },
  };
  const dev = {
    prove(inputs, context) {
      seen.device.push(inputs);
      return device(inputs, context);
    },
    proveMerge() {
      throw new Error("a merge never goes to the device");
    },
  };
  return { seen, enclave, dev };
}

test("a proof is made on the device; when the device fails, the same inputs go to the enclave, quietly", async () => {
  const paths = [];
  {
    const { seen, enclave, dev } = services({ device: async () => "device-proof" });
    const state = { broken: false };
    const r = routedProofs({ device: dev, enclave, state, onPath: (p) => paths.push(p) });
    assert.equal(await r.prove({ n: 1 }), "device-proof");
    assert.equal(seen.enclave.length, 0);
  }
  {
    const { seen, enclave, dev } = services({ device: async () => Promise.reject(new Error("CLIENT_PROVER_HTTP 503")) });
    const state = { broken: false };
    const r = routedProofs({ device: dev, enclave, state, onPath: (p) => paths.push(p) });
    const inputs = { n: 2 };
    assert.equal(await r.prove(inputs), "enclave-proof");
    assert.equal(seen.enclave[0], inputs, "the very same inputs");
    assert.equal(state.broken, false, "a refusal (cold key, wide shape) keeps the device for the next proof");
  }
  assert.deepEqual(paths, ["device", "enclave"]);
});

test("a device proof out of time is cancelled and made by the enclave; the device is not used again on the page", async () => {
  let cancelled = false;
  const { seen, enclave, dev } = services({
    device: (_inputs, context) =>
      new Promise((_, reject) =>
        context.signal.addEventListener("abort", () => {
          cancelled = true;
          reject(new Error("aborted"));
        }),
      ),
  });
  const state = { broken: false };
  const r = routedProofs({ device: dev, enclave, state, timeoutMs: 20 });
  assert.equal(await r.prove({ n: 3 }), "enclave-proof");
  assert.ok(cancelled, "the slow proof is stopped, not left running");
  assert.equal(state.broken, true);
  assert.equal(await r.prove({ n: 4 }), "enclave-proof");
  assert.equal(seen.device.length, 1, "after it ran out of time, straight to the enclave");
});

test("a step the person cancelled is not proven again by the enclave; merges and indexed proofs go to the enclave", async () => {
  const stop = new AbortController();
  const { seen, enclave, dev } = services({ device: async () => Promise.reject(new Error("aborted")) });
  const r = routedProofs({ device: dev, enclave, state: { broken: false } });
  stop.abort();
  await assert.rejects(r.prove({ n: 5 }, { signal: stop.signal }), /aborted/);
  assert.equal(seen.enclave.length, 0);
  const paths = [];
  const told = routedProofs({ device: dev, enclave, state: { broken: false }, onPath: (p) => paths.push(p) });
  await told.proveMerge({ m: 0 });
  await told.proveIndexed({ i: 0 });
  assert.deepEqual(paths, ["enclave", "enclave"], "a merge or an indexed proof tells the «i» the enclave made it");
  seen.merge.length = 0;
  seen.indexed.length = 0;
  assert.equal(await r.proveMerge({ m: 1 }), "enclave-merge");
  assert.equal(await r.proveIndexed({ i: 1 }), "enclave-indexed");
  assert.deepEqual([seen.merge.length, seen.indexed.length], [1, 1]);
});

test("the device prover runs only in a secure page with workers, WebAssembly and the Cache API", () => {
  const full = { isSecureContext: true, Worker: function Worker() {}, WebAssembly: {}, caches: {}, AbortSignal: { any: () => {} } };
  assert.equal(canProveHere(full), true);
  // Safari before 17.4 has no AbortSignal.any: the device would never prove there while the «i» said it does.
  assert.equal(canProveHere({ ...full, AbortSignal: {} }), false);
  for (const missing of ["isSecureContext", "Worker", "WebAssembly", "caches", "AbortSignal"]) assert.equal(canProveHere({ ...full, [missing]: undefined }), false, missing);
  assert.equal(canProveHere({ ...full, caches: null }), false);
});

/* ---------------- the keys in the Cache API ---------------- */

/** A Cache API in memory: what the browser's `caches` gives the prover's key store. */
function memoryCaches() {
  const stores = new Map();
  const open = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async (url) => store.get(String(url))?.clone(),
      put: async (url, response) => {
        store.set(String(url), new Response(await response.arrayBuffer(), { headers: response.headers }));
      },
      delete: async (url) => store.delete(String(url)),
    };
  };
  return { stores, api: { open: async (name) => open(name), keys: async () => [...stores.keys()], delete: async (name) => stores.delete(name) } };
}

test("a decoded key is kept in the Cache API under the pinned key set, read back on the next page, and dropped for another key set", async () => {
  const { KeyStore } = await vendored("key-store.js");
  const { TRANSFER_SHAPES } = await vendored("shapes.js");
  const { KEY_SET } = await vendored("key-digests.js");
  const { stores, api } = memoryCaches();
  const before = globalThis.caches;
  globalThis.caches = api;
  try {
    stores.set("zolana-proving-keys-oldset", new Map([["x", new Response("old")]]));
    const shape = TRANSFER_SHAPES.find((s) => s.keyFile === "transfer_confidential_1_2.key");
    const fetches = [];
    const store = new KeyStore({ fetch: async (url) => (fetches.push(url), new Response(null, { status: 599 })), keyBaseUrl: `https://ryntra.io${PRIVATE_PROVER_KEYS}` });
    assert.equal(await store.rawKept(shape, "zopro-raw-3"), false);
    await store.keepRaw(shape, "zopro-raw-3", new Uint8Array([1, 2, 3, 4]));
    assert.deepEqual([...stores.keys()], [`zolana-proving-keys-${KEY_SET}`], "kept under the pinned set; another set's store is gone");
    // The next page: a fresh store reads the decoded key from the cache, with no download.
    const next = new KeyStore({ fetch: async (url) => (fetches.push(url), new Response(null, { status: 599 })), keyBaseUrl: `https://ryntra.io${PRIVATE_PROVER_KEYS}` });
    assert.equal(await next.rawKept(shape, "zopro-raw-3"), true);
    const loaded = await next.load(shape, "zopro-raw-3");
    assert.deepEqual([loaded.raw, loaded.source, new Uint8Array(loaded.bytes)], [true, "cache", new Uint8Array([1, 2, 3, 4])]);
    const status = (await next.status()).find((s) => s.keyFile === shape.keyFile);
    assert.equal(status.decoded, true, "what `ready` reads: the key is decoded in the cache");
    assert.equal(fetches.length, 0);
    assert.equal(next.url(shape), `https://ryntra.io${PRIVATE_PROVER_KEYS}/transfer_confidential_1_2.zopro`, "from Ryntra's own address");
  } finally {
    globalThis.caches = before;
  }
});

/* ---------------- the vendored prover ---------------- */

test("the vendored prover is the pinned one, its keys are the SDK's, and its worker proves on the CPU", { skip: !hasVendor }, async () => {
  const pkg = JSON.parse(read("scripts/privacy/vendor-prover/package.json"));
  assert.equal(pkg.dependencies["@heliuslabs/spr-web-prover"], "0.7.0-alpha");
  assert.ok(PRIVATE_PROVER_DIR.endsWith(`spr-web-prover-${pkg.dependencies["@heliuslabs/spr-web-prover"]}`));
  const lock = JSON.parse(read("scripts/privacy/vendor-prover/package-lock.json"));
  assert.match(lock.packages["node_modules/@heliuslabs/spr-web-prover"].integrity, /^sha512-/);
  const { proverDigest } = await import(pathToFileURL(join(REPO, "scripts/privacy/vendor-prover.mjs")).href);
  assert.equal(proverDigest(DIR), PRIVATE_PROVER_SHA256, "the committed folder is the one its inputs give (scripts/privacy/vendor-prover.mjs --check)");
  // No threaded runtime, so no page isolation is ever asked for.
  assert.equal(existsSync(join(DIR, "runtime", "threads")), false);
  const worker = readFileSync(join(DIR, "ryntra-prover.worker.js"), "utf8");
  assert.ok(worker.indexOf("./ryntra-cpu-only.js") < worker.indexOf("./prover.worker.js"), "WebGPU is taken away before the prover's worker runs");
  assert.match(read("lib/privacy/prover.client.ts"), /threads: 0/);
  assert.match(read("lib/privacy/prover.client.ts"), /ryntra-prover\.worker\.js/);
  assert.match(read("lib/privacy/prover.client.ts"), /import\(\/\* webpackIgnore: true \*\/ `\$\{PRIVATE_PROVER_DIR\}\/index\.js`\)/);
  // Every key a device proof uses is pinned by the prover and by the SDK the private balance runs on.
  const { KEY_DIGESTS, KEY_SET, KEY_BASE_URL } = await vendored("key-digests.js");
  const { TRANSFER_SHAPES } = await vendored("shapes.js");
  assert.equal(KEY_SET, PRIVATE_PROVER_KEY_SET);
  assert.equal(KEY_BASE_URL, `${PROVER_KEY_HOST}/${PRIVATE_PROVER_KEY_SET}/`);
  const bundle = readFileSync(join(REPO, "public", PRIVATE_SDK_URL), "utf8");
  for (const key of deviceKeys(TRANSFER_SHAPES)) assert.ok(bundle.includes(KEY_DIGESTS[key].keySha256), `${key}: the SDK pins the same proving key`);
});

test("the keys come from Ryntra's own address: one rewrite, the pinned set's transfer keys only; the page's policy is unchanged", () => {
  const [rule, ...more] = proverKeyRewrites();
  assert.equal(more.length, 0);
  assert.equal(rule.source, `/privacy/keys/${PRIVATE_PROVER_KEY_SET}/:file(transfer_confidential_[0-9]+_[0-9]+\\.zopro)`);
  assert.equal(rule.destination, `${PROVER_KEY_HOST}/${PRIVATE_PROVER_KEY_SET}/:file`);
  const pattern = new RegExp(`^${rule.source.replace(":file(", "(").replace(/\\\\/g, "\\")}$`);
  assert.ok(pattern.test(`/privacy/keys/${PRIVATE_PROVER_KEY_SET}/transfer_confidential_2_2.zopro`));
  for (const bad of ["merge_8_1.zopro", "transfer_confidential_2_2.key", "..%2Fx.zopro", "transfer_ring_1_2.zopro"]) assert.ok(!pattern.test(`/privacy/keys/${PRIVATE_PROVER_KEY_SET}/${bad}`), bad);
  const config = read("next.config.ts");
  assert.match(config, /afterFiles: \[\.\.\.proverKeyRewrites\(\)\]/);
  assert.doesNotMatch(config, /cloudfront/i, "no new host in the page's policy");
  assert.doesNotMatch(config, /Cross-Origin-Embedder-Policy|Cross-Origin-Opener-Policy/, "no page isolation: the prover runs with threads: 0");
});

test("the person reads one line, behind the band's «i»: the proof is computed on the device", () => {
  const words = read("terminal/ui/words.ts");
  assert.match(words, /countProofHere: 'The proof is computed on your device\.'/);
  assert.match(words, /countProofHere: 'Доказ рахується на твоєму пристрої\.'/);
  const band = read("terminal/ui/PrivacyBand.tsx");
  assert.match(band, /onDevice \? w\.countProofHere : w\.countProof/);
  assert.equal((band.match(/countProofHere/g) ?? []).length, 1, "said in the «i» only");
});

/* ---------------- a step that fails before its proof ---------------- */

test("a step built with the device's client that fails before its proof is built again with the enclave's; merges always are", async () => {
  const device = { name: "device" };
  const enclave = { name: "enclave" };
  const calls = [];
  const paths = [];
  const sdk = {
    SOL_MINT: "11111111111111111111111111111111",
    async buildWithdrawalTransaction(input) {
      calls.push(["withdraw", input.client.name]);
      if (input.client !== enclave) throw Object.assign(new Error("indexer behind"), { code: "CLIENT_INDEXER_PROOF_DATA_NOT_READY" });
      return "tx-enclave";
    },
    async buildTransferTransaction(input) {
      calls.push(["transfer", input.client.name]);
      return `tx-${input.client.name}`;
    },
    async buildMergeTransaction(input) {
      calls.push(["merge", input.client.name]);
      return "merge";
    },
    async buildDepositTransaction(input) {
      calls.push(["deposit", input.client.name]);
      return "deposit";
    },
  };
  const wrapped = withEnclaveBuilds(sdk, device, enclave, (p) => paths.push(p));
  assert.equal(wrapped.SOL_MINT, sdk.SOL_MINT, "everything else is the SDK's own");
  assert.equal(await wrapped.buildWithdrawalTransaction({ client: device, amount: 1n }), "tx-enclave");
  assert.equal(await wrapped.buildTransferTransaction({ client: device }), "tx-device");
  assert.equal(await wrapped.buildMergeTransaction({ client: device }), "merge");
  assert.equal(await wrapped.buildDepositTransaction({ client: device }), "deposit");
  assert.deepEqual(calls, [["withdraw", "device"], ["withdraw", "enclave"], ["transfer", "device"], ["merge", "enclave"], ["deposit", "device"]]);
  assert.deepEqual(paths, ["enclave", "enclave"]);
  // Another client, or an error the enclave's client also gives: thrown as it is, built once.
  calls.length = 0;
  await assert.rejects(wrapped.buildWithdrawalTransaction({ client: { name: "other" } }));
  assert.deepEqual(calls, [["withdraw", "other"]]);
});

test("the page wires both clients: the enclave's keeps its signed policy, the device's proves through routedProofs, the steps get withEnclaveBuilds; keys go without cookies", () => {
  const source = read("lib/privacy/sdk.client.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  const has = (text, why) => assert.ok(source.includes(text), why ?? text);
  const enclaveAt = source.indexOf("const enclave = await sdk.createSprClient(");
  assert.ok(enclaveAt > 0 && source.indexOf("proverTee: sdk.SignedTeePolicy.forNetwork(PRIVATE_NET)", enclaveAt) > enclaveAt, "the enclave's client keeps its signed policy");
  has("if (!device) return { sdk, client: enclave };", "where the device cannot prove, the page is as before");
  has("proverUrl: DEVICE_PROVER_URL,");
  has("proofDataSource: 'client',");
  assert.doesNotMatch(source.slice(source.indexOf("proofDataSource")), /proverTee/, "the loopback client has no enclave policy: nothing it sends leaves the page");
  has("client.proofService = routedProofs({ device: client.proofService, enclave: enclave.proofService");
  has("return { sdk: withEnclaveBuilds(sdk, client, enclave, device.onPath), client };");
  assert.ok(read("lib/privacy/prover.client.ts").includes("keyUrl(input) ? fetch(input, { ...init, credentials: 'omit' })"), "keys go without cookies");
});
