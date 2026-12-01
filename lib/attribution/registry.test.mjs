// Run from repo root: node --test lib/attribution/registry.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { findCapability, resolveFeeIdentity } from "../core/capabilities.ts";
import {
  isPublishable,
  ATTRIBUTION_REGISTRY,
  ATTRIBUTION_REGISTRY_VERSION,
  FEE_WALLET_PRODUCTS,
  SOLANA_FEE_WALLET,
  SOLANA_FEE_WALLET_2026_10,
  SOLANA_FEE_WALLET_2026_10_END,
  awaitingAddresses,
  feeWalletOf,
  feeWalletsOf,
  publicRegistry,
  publicRegistryDocument,
  registryFacts,
  registryStatus,
  solanaFeeOwners,
  validateRegistry,
} from "./registry.ts";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const REFERRAL = "F9pV233uBksW4U1BKiK7u9qShgXkwoR6F8MzU4FZYPUv";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
const NEW_WALLET = "MemeFeeWa11et1111111111111111111111111111111";
/* The fee wallet since 2026-12-01, and the one of 2026-10-05 it replaced — retired, kept. */
const FEE_WALLET = "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N";
const FEE_WALLET_2026_10 = "5sWCoxARMPyGdqTu9ru6z69REZ1ZZLojcb1rfABDP2Ne";
const SIG = (seed) => `constructed${seed}`.padEnd(88, "1");
/* Ryntra Launch's identities, published since Launch opened to people (2026-10-06); the pool payer once its address is written. */
const LAUNCH_ROWS = [
  ["solana-launch-config-classic", "B6gheJ5PL6tpE9V3vQGYA8wLqe3pcFh1fgKf4aPxZh1G"],
  ["solana-launch-config-protected", "33KU1WNMVAXLBuGF1EQAHqWFnrsDevofJnw4VAamiK2G"],
  /* «Спільнота» on JUP (the operator's signature 2026-10-20). */
  ["solana-launch-config-community-jup", "6PmbsMGNeFifnshbBYn2MC5mNhxexzfqVQceGJ2bv9qC"],
  ["solana-launch-fee-claimer", "22BZNVD9FuZPQvGwALBwhopSyxUCTuNNeTW1Lr1KsSvA"],
  ...ATTRIBUTION_REGISTRY.filter((row) => row.id === "solana-launch-pool-payer" && row.address !== null).map((row) => [row.id, row.address]),
  ["solana-launch-executor", "9o6PpWvnkoxeGHvKddzV6UgfzVxqBPimT9Q619bWYow6"],
  /* Micro and the demo market on the KMS executor, and Ryntra's revenue from Micro on the executor's own wallet. */
  ["solana-launch-config-micro", "6SwkHZqfYc77gwi6eKTw5atR7cn78deR73xGn88T7614"],
  ["solana-launch-config-demo", "AkYhPZaJme13FAWordkRSwSHX5R6nGLPvnaykoN2SzvX"],
  ["solana-launch-revenue-micro", "9o6PpWvnkoxeGHvKddzV6UgfzVxqBPimT9Q619bWYow6"],
  /* The identities before KMS, retired and still published: their history stays Ryntra's. */
  ["solana-launch-pool-payer-env", "H2Bzv5pcrEGug1STGbZhvX98DGb3SCFa4pnAtUwktyyV"],
  ["solana-launch-executor-env", "J7zLmXSewhb1kcqwpL4SKpKfivivwn6wmSHwSg6H4JeU"],
  ["solana-launch-config-micro-env", "3xh95YxdDBDiR35mWJo4E3hVoXNDqW4hdXemuWwsBD8w"],
  ["solana-launch-config-demo-env", "GVDLyxgHraJcbmzds6i6hMgb3jSUUhSaHq5XVFnq6AS5"],
  ["solana-launch-referral-usdc", "4kVogGhWqheXKjteM2urywUS5L8q7AnSNJCYDna4VrDy"],
];
/* Ryntra's builder on Phoenix's Flight and its trader account (registered by the operator 2026-10-22). */
const BUILDER = "AAsopcXAB2WzeaTtCfuPS7nanGod8EefReaeVQCSopyN";
const PERPS_ROWS = [
  ["solana-perps-builder", BUILDER],
  ["solana-perps-builder-trader", "4e2gmdF9VF4dLJB6DiLKmEfnYSJJMiDY8vUriroj6nqB"],
];
const byId = (id, rows = ATTRIBUTION_REGISTRY) => rows.find((row) => row.id === id);
const withRow = (id, patch) => ATTRIBUTION_REGISTRY.map((row) => (row.id === id ? { ...row, ...patch } : row));

test("the registry holds: every row valid, every address once, every role in its place", () => {
  assert.equal(ATTRIBUTION_REGISTRY_VERSION, "1.0.0");
  assert.deepEqual(validateRegistry(), []);
});

test("one fee wallet for swap, memes, stocks, bots and API; payouts for cashback, friends and integrators; one treasury", () => {
  assert.deepEqual([...FEE_WALLET_PRODUCTS], ["swap", "memes", "stocks", "bots", "api"]);
  const row = byId("solana-fee-wallet-2");
  assert.deepEqual([row.network, row.role, row.kind, row.countedAs, row.address, row.products.join(), row.end], ["solana", "FEE", "FEE_WALLET", "FEES", FEE_WALLET, "swap,memes,stocks,bots,api", null]);
  assert.equal(SOLANA_FEE_WALLET, FEE_WALLET);
  for (const product of FEE_WALLET_PRODUCTS) assert.equal(feeWalletOf(product), FEE_WALLET, `${product}: its fee lands in the one fee wallet`);
  for (const [id, role] of [["solana-payout-cashback", "PAYOUT_CASHBACK"], ["solana-payout-friends", "PAYOUT_FRIENDS"], ["solana-payout-integrators", "PAYOUT_INTEGRATORS"]]) {
    const row = byId(id);
    assert.deepEqual([row.role, row.kind, row.countedAs], [role, "PAYOUT_WALLET", "SUPPLY_SIDE"], `${id}: a payout is the supply side's share, never revenue`);
  }
  assert.deepEqual([byId("solana-treasury").kind, byId("solana-treasury").countedAs], ["TREASURY_WALLET", "NONE"], "nothing is charged into the treasury");
  assert.equal(byId("solana-payout-rewards").role, "PAYOUT_REWARDS", "the wallet that pays cashback and friends today has its own row until the payouts move");
  assert.equal(byId("relay-app-fee").address, null, "the bridge's recipient is published once it is used for nothing else");
});

test("the identities at work are the referral account, its two token accounts, the fee wallet and Ryntra Launch's; where each started is read from the chain, never written here", () => {
  assert.deepEqual(publicRegistry().map((row) => [row.id, row.address]), [
    ["solana-jupiter-referral", REFERRAL],
    ["solana-jupiter-referral-sol", "A3QWi67fFpQ2PrGXghjLMQdWAkHeN43NbFp9FxpCeorY"],
    ["solana-jupiter-referral-usdc", "55p9Zk8tzq6YhnPgopW5X1sX5kHX1v1zuRiQNwqa5hYH"],
    ["solana-fee-wallet", FEE_WALLET_2026_10],
    ["solana-fee-wallet-2", FEE_WALLET],
    ...LAUNCH_ROWS,
    ...PERPS_ROWS,
    ["solana-agent-signer", "E1w1XFq33ft6rGz19qTSzKKNuFvChbrUCZuY47adMfLV"],
  ]);
  for (const row of ATTRIBUTION_REGISTRY) assert.equal("start" in row || "example" in row, false, `${row.id}: no start written in code`);
  const text = read("lib/attribution/registry.ts");
  assert.doesNotMatch(text, /[1-9A-HJ-NP-Za-km-z]{80,90}|0x[0-9a-fA-F]{64}/, "no transaction is committed in the registry");
  assert.doesNotMatch(text, /secret|private.?key|seed phrase|mnemonic/i);
});

test("chain facts: a fee identity starts at its earliest credit in any mint, a referral token account at its earliest credit in its own mint", () => {
  const credits = [
    { identity: "solana-jupiter-referral", mint: USDC, signature: SIG("b"), slot: 300, blockTime: 1_790_000_300 },
    { identity: "solana-jupiter-referral", mint: WSOL, signature: SIG("a"), slot: 100, blockTime: 1_790_000_100 },
    { identity: "solana-fee-wallet", mint: WSOL, signature: SIG("m"), slot: 500, blockTime: null },
    { identity: "solana-fee-wallet-2", mint: USDC, signature: SIG("n"), slot: 476_200_000, blockTime: null },
    { identity: "solana-payout-cashback", mint: WSOL, signature: SIG("p"), slot: 50, blockTime: null },
  ];
  const facts = registryFacts(credits);
  assert.deepEqual(facts.get("solana-jupiter-referral"), { network: "solana", block: 100, time: new Date(1_790_000_100_000).toISOString(), tx: SIG("a") });
  assert.equal(facts.get("solana-jupiter-referral-sol").block, 100);
  assert.equal(facts.get("solana-jupiter-referral-usdc").block, 300);
  assert.deepEqual(facts.get("solana-fee-wallet"), { network: "solana", block: 500, time: null, tx: SIG("m") });
  assert.equal(facts.has("solana-payout-cashback"), false, "a place without an address has no facts");

  /* A launch identity is not credited: its start is the first transaction it took part in, read on its own. */
  const starts = new Map([["solana-launch-config-classic", { network: "solana", block: 453_497_859, time: null, tx: SIG("c") }]]);
  const document = publicRegistryDocument(undefined, facts, new Map(), starts);
  assert.equal(document.observed, true);
  assert.deepEqual(document.rows.map((row) => [row.id, row.status, row.start?.block ?? null, row.example]), [
    ["solana-jupiter-referral", "LISTED", 100, SIG("a")],
    ["solana-jupiter-referral-sol", "LISTED", 100, SIG("a")],
    ["solana-jupiter-referral-usdc", "LISTED", 300, SIG("b")],
    ["solana-fee-wallet", "RETIRED", 500, SIG("m")],
    ["solana-fee-wallet-2", "LISTED", 476_200_000, SIG("n")],
    ...LAUNCH_ROWS.map(([id]) => [id, id.endsWith("-env") ? "RETIRED" : "LISTED", id === "solana-launch-config-classic" ? 453_497_859 : null, id === "solana-launch-config-classic" ? SIG("c") : null]),
    ...PERPS_ROWS.map(([id]) => [id, "LISTED", null, null]),
    ["solana-agent-signer", "LISTED", null, null],
  ]);
  assert.equal(publicRegistryDocument(undefined, facts, new Map(), new Map([["solana-fee-wallet", { network: "solana", block: 1, time: null, tx: SIG("z") }]])).rows.find((row) => row.id === "solana-fee-wallet").start.block, 500, "a credited identity starts at its first credit, never at a start read for another kind");
  assert.equal(document.rows.find((row) => row.id === "solana-launch-fee-claimer").observed, false, "a launch identity without its start read is unknown, not «none yet»");
  const unread = publicRegistryDocument();
  assert.equal(unread.observed, false, "without a whole read, a missing start means unknown — never 'none yet'");
  assert.ok(unread.rows.every((row) => row.start === null && row.example === null));
});

/* Micro, the demo market and Ryntra's revenue from Micro: places until the configs exist on mainnet. */
const MICRO_ROWS = ["solana-launch-config-micro", "solana-launch-config-demo", "solana-launch-revenue-micro"];

test("a place without an address counts nothing and is never published", () => {
  assert.deepEqual(
    awaitingAddresses(),
    [
      "relay-app-fee",
      "solana-payout-cashback",
      "solana-payout-friends",
      "solana-payout-integrators",
      "solana-treasury",
      ...MICRO_ROWS.filter((id) => byId(id).address === null),
    ].sort((left, right) => ATTRIBUTION_REGISTRY.findIndex((row) => row.id === left) - ATTRIBUTION_REGISTRY.findIndex((row) => row.id === right)),
  );
  for (const id of awaitingAddresses()) assert.equal(registryStatus(byId(id)), "AWAITING_ADDRESS");
});

test("Ryntra Launch: each preset's config counts the launchpad's fees, the multisig that collects them counts nothing twice", () => {
  for (const id of ["solana-launch-config-classic", "solana-launch-config-protected"]) {
    const row = byId(id);
    assert.deepEqual([row.role, row.kind, row.countedAs, row.products.join()], ["LAUNCH_CONFIG", "DBC_CONFIG", "FEES", "launch"], id);
  }
  assert.deepEqual([byId("solana-launch-fee-claimer").kind, byId("solana-launch-fee-claimer").countedAs], ["DBC_FEE_CLAIMER", "NONE"], "the same money, arriving later");
  assert.deepEqual([byId("solana-launch-pool-payer").kind, byId("solana-launch-pool-payer").countedAs], ["LAUNCH_POOL_PAYER", "NONE"]);
  /* The executor sends graduations and holds Ryntra's liquidity: it takes no fee and is paid none of the partner's. */
  assert.deepEqual([byId("solana-launch-executor").role, byId("solana-launch-executor").kind, byId("solana-launch-executor").countedAs], ["LAUNCH_EXECUTOR", "LAUNCH_EXECUTOR", "NONE"]);
  /* The executor's own wallet, its key in KMS: drawn on the public page, its actions attributable to it. */
  assert.equal(byId("solana-launch-executor").address, "9o6PpWvnkoxeGHvKddzV6UgfzVxqBPimT9Q619bWYow6");
  assert.equal(isPublishable(byId("solana-launch-executor")), true, "the executor's address is on the public page");
  assert.deepEqual(
    ["solana-launch-config-classic", "solana-launch-config-protected", "solana-launch-fee-claimer"].map((id) => byId(id).address),
    ["B6gheJ5PL6tpE9V3vQGYA8wLqe3pcFh1fgKf4aPxZh1G", "33KU1WNMVAXLBuGF1EQAHqWFnrsDevofJnw4VAamiK2G", "22BZNVD9FuZPQvGwALBwhopSyxUCTuNNeTW1Lr1KsSvA"],
    "the mainnet configs and the multisig vault that claims their fees",
  );
  for (const id of ["solana-launch-config-classic", "solana-launch-config-protected", "solana-launch-fee-claimer"]) {
    assert.equal(isPublishable(byId(id)), true, `${id}: drawn on the public page since Launch opened to people`);
  }
  assert.equal(solanaFeeOwners().some((owner) => owner.id.startsWith("solana-launch")), false, "the swap fee reader counts no launch identity");
  /* Meteora's referral in a launch's trades: the vault's USDC account, counted by the swap event's referral fee. */
  const referral = byId("solana-launch-referral-usdc");
  assert.deepEqual([referral.role, referral.kind, referral.countedAs, referral.parent, referral.mint, referral.products.join()], ["LAUNCH_REFERRAL", "METEORA_REFERRAL_TOKEN_ACCOUNT", "FEES", "solana-launch-fee-claimer", USDC, "launch"]);
  assert.equal(isPublishable(referral), true);
  assert.match(validateRegistry(withRow("solana-launch-referral-usdc", { mint: null })).join("\n"), /names its account and its mint/);
  assert.match(validateRegistry(withRow("solana-launch-referral-usdc", { countedAs: "NONE" })).join("\n"), /disagree/);
  assert.match(validateRegistry(withRow("solana-launch-fee-claimer", { address: FEE_WALLET })).join("\n"), /already solana-fee-wallet-2's/, "the launch claimer is no other wallet");
  assert.match(validateRegistry(withRow("solana-launch-config-classic", { countedAs: "NONE" })).join("\n"), /disagree/);
  assert.match(validateRegistry(withRow("solana-launch-pool-payer", { products: ["launch", "memes"] })).join("\n"), /Ryntra Launch alone/);
  assert.match(validateRegistry([...ATTRIBUTION_REGISTRY, { ...byId("solana-launch-fee-claimer"), id: "solana-launch-fee-claimer-two" }]).join("\n"), /LAUNCH_FEE_CLAIMER: more than one open row/);
});

test("Perps: Ryntra's builder on Phoenix's Flight and its trader account count the builder's fee; the swap fee reader counts neither", () => {
  const builder = byId("solana-perps-builder");
  const trader = byId("solana-perps-builder-trader");
  assert.deepEqual([builder.network, builder.role, builder.kind, builder.countedAs, builder.parent, builder.products.join()], ["solana", "PERPS_BUILDER", "PHOENIX_FLIGHT_BUILDER", "FEES", null, "perps"]);
  assert.deepEqual([trader.role, trader.kind, trader.countedAs, trader.parent, trader.mint, trader.products.join()], ["PERPS_BUILDER", "PHOENIX_BUILDER_TRADER_ACCOUNT", "FEES", "solana-perps-builder", null, "perps"]);
  assert.equal(isPublishable(builder) && isPublishable(trader), true, "drawn on /stats since Perps opened to people (2026-10-22)");
  assert.equal(solanaFeeOwners().some((owner) => owner.id.startsWith("solana-perps")), false, "the fee lands as Phoenix collateral, never as a token credit");
  assert.match(validateRegistry(withRow("solana-perps-builder-trader", { parent: null })).join("\n"), /names its builder/);
  assert.match(validateRegistry(withRow("solana-perps-builder", { parent: "solana-fee-wallet" })).join("\n"), /names no parent/);
  assert.match(validateRegistry(withRow("solana-perps-builder", { countedAs: "NONE" })).join("\n"), /disagree/);
  assert.match(validateRegistry(withRow("solana-perps-builder", { products: ["perps", "swap"] })).join("\n"), /Perps alone/);
  assert.match(validateRegistry(withRow("solana-perps-builder", { address: FEE_WALLET })).join("\n"), /already solana-fee-wallet-2's/, "the builder is no other wallet");
});

test("the agent's key in KMS: one signer for every mandate, counts nothing, named on the public page since mainnet opened (4.11)", () => {
  const agent = byId("solana-agent-signer");
  assert.deepEqual([agent.network, agent.role, agent.kind, agent.countedAs, agent.parent, agent.products.join(), agent.address], ["solana", "AGENT_SIGNER", "AGENT_SIGNER", "NONE", null, "bots", "E1w1XFq33ft6rGz19qTSzKKNuFvChbrUCZuY47adMfLV"]);
  assert.equal(isPublishable(agent), true, "mainnet is open: /stats names the agent");
  assert.equal(solanaFeeOwners().some((owner) => owner.address === agent.address), false, "Ryntra's fee lands in the fee wallet, never on the agent");
  assert.match(validateRegistry(withRow("solana-agent-signer", { countedAs: "FEES" })).join("\n"), /disagree/);
  assert.match(validateRegistry(withRow("solana-agent-signer", { products: ["bots", "swap"] })).join("\n"), /the agent alone/);
  assert.match(validateRegistry(withRow("solana-agent-signer", { address: FEE_WALLET })).join("\n"), /already solana-fee-wallet-2's/);
  assert.match(validateRegistry([...ATTRIBUTION_REGISTRY, { ...agent, id: "solana-agent-signer-two", address: REFERRAL.replace(/.$/, "1") }]).join("\n"), /AGENT_SIGNER: more than one open row/);
});

test("the validator refuses what would mislead a counter", () => {
  assert.match(validateRegistry(withRow("solana-fee-wallet-2", { address: REFERRAL })).join("\n"), /already solana-jupiter-referral's/, "one address, one job");
  assert.match(validateRegistry(withRow("solana-fee-wallet-2", { address: FEE_WALLET_2026_10 })).join("\n"), /already solana-fee-wallet's/, "a retired wallet is never written again under a new row");
  assert.match(validateRegistry(withRow("solana-fee-wallet-2", { address: `0x${"1".repeat(40)}` })).join("\n"), /not a base58 address/);
  assert.match(validateRegistry(withRow("relay-app-fee", { address: REFERRAL })).join("\n"), /not a 0x address/);
  assert.match(validateRegistry(withRow("solana-payout-cashback", { countedAs: "FEES" })).join("\n"), /disagree/, "a payout is never counted as fees");
  assert.match(validateRegistry(withRow("solana-treasury", { end: { block: 1, time: "2026-10-04T00:00:00.000Z" } })).join("\n"), /without an address cannot end/);
  assert.match(validateRegistry(withRow("solana-fee-wallet-2", { products: ["swap", "memes", "stocks", "bots"] })).join("\n"), /fee wallet for api: 0 rows/);
  assert.match(validateRegistry([...ATTRIBUTION_REGISTRY, { ...byId("solana-fee-wallet-2"), id: "solana-fee-memes", address: NEW_WALLET, products: ["memes"] }]).join("\n"), /fee wallet for memes: 2 rows/, "one open fee wallet per product");
  assert.match(validateRegistry(withRow("solana-fee-wallet", { end: null })).join("\n"), /fee wallet for swap: 2 rows/, "the wallet of 2026-10 is retired: one open fee wallet per product");
  assert.match(validateRegistry([...ATTRIBUTION_REGISTRY, { ...byId("solana-treasury"), id: "solana-treasury-two" }]).join("\n"), /TREASURY: 2 rows/);
});

test("the chain reader counts the referral account and every fee wallet with an address; a product may move to a wallet of its own", () => {
  assert.deepEqual(solanaFeeOwners().map((owner) => [owner.id, owner.kind]), [["solana-jupiter-referral", "JUPITER_REFERRAL_ACCOUNT"], ["solana-fee-wallet", "FEE_WALLET"], ["solana-fee-wallet-2", "FEE_WALLET"]]);
  assert.equal(feeWalletOf("memes"), FEE_WALLET);
  const split = [...withRow("solana-fee-wallet-2", { products: ["swap", "stocks", "bots", "api"] }), { ...byId("solana-fee-wallet-2"), id: "solana-fee-memes", address: NEW_WALLET, products: ["memes"] }];
  assert.deepEqual(validateRegistry(split), []);
  assert.deepEqual(solanaFeeOwners(split).map((owner) => owner.id), ["solana-jupiter-referral", "solana-fee-wallet", "solana-fee-wallet-2", "solana-fee-memes"]);
  assert.equal(feeWalletOf("memes", "solana", split), NEW_WALLET);
  assert.equal(feeWalletOf("swap", "solana", split), FEE_WALLET);
  assert.equal(feeWalletOf("swap", "base"), null, "a Solana wallet is never another network's");
  assert.equal(publicRegistry(split).length, 7 + LAUNCH_ROWS.length + PERPS_ROWS.length, "an address once written is published");
  const retired = withRow("solana-jupiter-referral", { end: { block: 460_000_000, time: "2026-11-01T00:00:00.000Z" } });
  assert.deepEqual(solanaFeeOwners(retired).map((owner) => [owner.id, owner.endSlot]), [["solana-jupiter-referral", 460_000_000], ["solana-fee-wallet", SOLANA_FEE_WALLET_2026_10_END.block], ["solana-fee-wallet-2", null]], "a retired identity keeps its history, bounded by its end");
  assert.equal(registryStatus(byId("solana-jupiter-referral", retired)), "RETIRED");
});

test("the fee wallet of 2026-12-01: the new wallet is every product's, the lost one is retired at the switch and still counted up to it", () => {
  assert.deepEqual(validateRegistry(), []);
  for (const product of FEE_WALLET_PRODUCTS) assert.equal(feeWalletOf(product), FEE_WALLET, `${product}: its fee lands in the new wallet`);
  const old = byId("solana-fee-wallet");
  assert.deepEqual([old.address, old.role, old.kind, old.countedAs, old.products.join()], [FEE_WALLET_2026_10, "FEE", "FEE_WALLET", "FEES", "swap,memes,stocks,bots,api"]);
  assert.equal(SOLANA_FEE_WALLET_2026_10, FEE_WALLET_2026_10);
  assert.deepEqual(old.end, SOLANA_FEE_WALLET_2026_10_END);
  assert.equal(old.end.block > 460_000_000 && Date.parse(old.end.time) >= Date.parse("2026-12-01T00:00:00Z"), true, "the switch is the slot of 2026-12-01");
  assert.equal(registryStatus(old), "RETIRED");
  assert.equal(isPublishable(old), true, "its history stays on the public page");
  assert.deepEqual(solanaFeeOwners().filter((owner) => owner.kind === "FEE_WALLET").map((owner) => [owner.address, owner.endSlot]), [[FEE_WALLET_2026_10, old.end.block], [FEE_WALLET, null]], "the chain reader counts both: the old one up to its end");
  /* What a signature made before the switch may still name: the open wallet first, then the retired one. */
  for (const product of FEE_WALLET_PRODUCTS) assert.deepEqual(feeWalletsOf(product), [FEE_WALLET, FEE_WALLET_2026_10], product);
  assert.deepEqual(feeWalletsOf("launch"), []);
  assert.deepEqual(feeWalletsOf("bots", "base"), []);
  /* The public JSON names both, with each one's canonical fee accounts. */
  const document = publicRegistryDocument(undefined, null, new Map([["solana-fee-wallet", ["4kbERimV3PwxwiL72n1NBRpX5HG2Mwja1QNhb4yEp578"]], ["solana-fee-wallet-2", ["8b7WfXWc7aKfX3cU73wbeyoUpEDydcDHchw4K9TvWKAL"]]]));
  assert.deepEqual(document.rows.filter((row) => row.kind === "FEE_WALLET").map((row) => [row.id, row.status, row.accounts?.[0]]), [["solana-fee-wallet", "RETIRED", "4kbERimV3PwxwiL72n1NBRpX5HG2Mwja1QNhb4yEp578"], ["solana-fee-wallet-2", "LISTED", "8b7WfXWc7aKfX3cU73wbeyoUpEDydcDHchw4K9TvWKAL"]]);
});

test("the core's capability registry asks this registry for a product's fee wallet", () => {
  const pump = findCapability("solana", "pump", "swap");
  assert.deepEqual(resolveFeeIdentity(pump, "memes", { jupiterReferralAccount: REFERRAL, relayAppFeeRecipient: null, mayanReferrerSolana: null }), { product: "memes", kind: "FEE_WALLET", address: FEE_WALLET });
});

test("the JSON route serves the published rows with the chain's facts, public, cached at the edge", () => {
  const route = read("app/api/stats/registry/route.ts");
  assert.match(route, /registryDocumentOf\(await readAttribution\(\)\)/);
  assert.match(route, /s-maxage=600/);
  assert.doesNotMatch(route, /getAdminSession|cookies\(/);
  const server = read("lib/attribution/stats.server.ts");
  assert.match(server, /chain\.coverage\.complete && !chain\.coverage\.truncated/, "facts only from a read that saw the whole history");
});

test("a fee wallet is rotated by giving the old row an end and adding a new one: both kept, one open", () => {
  const old = { ...byId("solana-fee-wallet-2"), end: { block: 480_000_000, time: "2026-12-15T00:00:00.000Z" } };
  const rotated = [...ATTRIBUTION_REGISTRY.filter((row) => row.id !== "solana-fee-wallet-2"), old, { ...old, id: "solana-fee-wallet-3", address: "MemeFeeWa11et2222222222222222222222222222222", end: null }];
  assert.deepEqual(validateRegistry(rotated), []);
  assert.equal(feeWalletOf("memes", "solana", rotated), "MemeFeeWa11et2222222222222222222222222222222");
  assert.deepEqual(solanaFeeOwners(rotated).map((owner) => [owner.id, owner.endSlot]), [["solana-jupiter-referral", null], ["solana-fee-wallet", SOLANA_FEE_WALLET_2026_10_END.block], ["solana-fee-wallet-2", 480_000_000], ["solana-fee-wallet-3", null]]);
  assert.deepEqual(feeWalletsOf("bots", "solana", rotated), ["MemeFeeWa11et2222222222222222222222222222222", FEE_WALLET_2026_10, FEE_WALLET]);
});

test("a wallet that pays friends' rewards is registered and never published: everyone it pays would be named as an inviter", () => {
  const filled = withRow("solana-payout-friends", { address: NEW_WALLET });
  const withRewards = filled.map((row) => (row.id === "solana-payout-rewards" ? { ...row, address: "Rewards1111111111111111111111111111111111111" } : row));
  assert.deepEqual(validateRegistry(withRewards), []);
  assert.equal(isPublishable(byId("solana-payout-friends", withRewards)), false);
  assert.equal(isPublishable(byId("solana-payout-rewards", withRewards)), false);
  assert.ok(!publicRegistry(withRewards).some((row) => row.role === "PAYOUT_FRIENDS" || row.role === "PAYOUT_REWARDS"));
});

test("the move to KMS: the identities in the environment are retired at their last transaction, never overwritten", () => {
  assert.deepEqual(validateRegistry(), []);
  for (const id of ["solana-launch-pool-payer-env", "solana-launch-executor-env", "solana-launch-config-micro-env", "solana-launch-config-demo-env"]) {
    const row = byId(id);
    assert.equal(registryStatus(row), "RETIRED", id);
    assert.equal(isPublishable(row), true, `${id}: its history stays on the public page`);
  }
  for (const id of ["solana-launch-config-micro-env", "solana-launch-config-demo-env"]) assert.equal(byId(id).parent, "solana-launch-executor-env", "a retired config names the key that still claims it");
  assert.equal(byId("solana-launch-config-demo-env").technicalValidation, true, "the old demo market still counts nothing");
  /* Each role has one open row: that is the address a key must match on mainnet. */
  for (const role of ["LAUNCH_POOL_PAYER", "LAUNCH_EXECUTOR"]) assert.equal(ATTRIBUTION_REGISTRY.filter((row) => row.role === role && row.end === null).length, 1, role);
});

test("Micro and the demo market: the executor claims their partner fees; Ryntra's revenue from Micro is the executor's wallet under its own role", () => {
  const executor = byId("solana-launch-executor").address;
  const micro = byId("solana-launch-config-micro");
  const demo = byId("solana-launch-config-demo");
  const revenue = byId("solana-launch-revenue-micro");
  assert.deepEqual([micro.role, micro.kind, micro.countedAs, micro.parent], ["LAUNCH_CONFIG", "DBC_CONFIG", "FEES", "solana-launch-executor"]);
  assert.deepEqual([demo.role, demo.countedAs, demo.parent, demo.technicalValidation], ["LAUNCH_CONFIG", "NONE", "solana-launch-executor", true], "the demo market is technical validation, never demand");
  assert.deepEqual([revenue.role, revenue.kind, revenue.countedAs, revenue.parent], ["LAUNCH_REVENUE", "LAUNCH_EXECUTOR", "NONE", "solana-launch-executor"]);
  if (revenue.address !== null) assert.equal(revenue.address, executor);
  /* The revenue row may share the executor's address — and only it, and only that address. */
  const written = withRow("solana-launch-revenue-micro", { address: executor });
  assert.deepEqual(validateRegistry(written), []);
  assert.match(validateRegistry(withRow("solana-launch-revenue-micro", { address: FEE_WALLET })).join("\n"), /already solana-fee-wallet-2's|executor's own address/);
  assert.match(validateRegistry(withRow("solana-launch-revenue-micro", { parent: "solana-launch-fee-claimer", address: "22BZNVD9FuZPQvGwALBwhopSyxUCTuNNeTW1Lr1KsSvA" })).join("\n"), /executor's wallet/);
  assert.match(validateRegistry(withRow("solana-launch-pool-payer", { address: executor })).join("\n"), /already solana-launch-(executor|pool-payer)'s/, "no other row borrows the executor's address");
  assert.match(validateRegistry(withRow("solana-launch-config-micro", { parent: "solana-launch-fee-claimer" })).join("\n"), /claimer is the executor or the partner's vault/);
  assert.match(validateRegistry(withRow("solana-launch-config-micro", { countedAs: "NONE" })).join("\n"), /disagree/, "Micro's fees are people's fees");
  assert.match(validateRegistry(withRow("solana-launch-config-demo", { countedAs: "FEES" })).join("\n"), /disagree/, "what Ryntra pays itself is not counted");
  assert.match(validateRegistry(withRow("solana-launch-executor", { technicalValidation: true })).join("\n"), /only a launch config/);
});
