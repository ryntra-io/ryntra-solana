import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readBridgeChains } from "../../lib/relay/bridge-chains.ts";
import { RELAY_CHAIN_IDS } from "../../lib/relay/chains.ts";
import { BRIDGE_EVM_CHAINS, bridgeEvmChain, bridgeEvmTransports } from "./bridge-evm.ts";

const RECORDED_RELAY_CHAINS = JSON.parse(
  readFileSync(new URL("../../lib/relay/fixtures/bridge-2026-11-18/chains.json", import.meta.url), "utf8"),
);

test("EVM bridge config covers Ethereum and all major L2/EVM networks with unique chain ids and transports", () => {
  const ids = BRIDGE_EVM_CHAINS.map((chain) => chain.id);
  assert.equal(new Set(ids).size, ids.length, "every configured EVM chain id is unique");

  const core = [
    RELAY_CHAIN_IDS.ethereum,
    RELAY_CHAIN_IDS.base,
    RELAY_CHAIN_IDS.arbitrum,
    RELAY_CHAIN_IDS.optimism,
    RELAY_CHAIN_IDS.polygon,
    RELAY_CHAIN_IDS.bnb,
    RELAY_CHAIN_IDS.robinhood,
    43_114, // Avalanche
    59_144, // Linea
    534_352, // Scroll
    324, // zkSync
    81_457, // Blast
    5_000, // Mantle
    80_094, // Berachain
    130, // Unichain
  ];
  const transports = bridgeEvmTransports();
  for (const chainId of core) {
    const chain = bridgeEvmChain(chainId);
    assert.ok(chain, `chain ${chainId} must be configured`);
    assert.equal(chain.id, chainId);
    assert.equal(typeof transports[chainId], "function", `transport for chain ${chainId} must exist`);
  }
  assert.equal(bridgeEvmChain(999_999_999), null);
});

test("every active EVM chain in Relay's chain index is wired into bridge-evm.ts", () => {
  const chains = readBridgeChains(RECORDED_RELAY_CHAINS);
  assert.ok(chains && chains.length > 0);
  const relayEvm = chains.filter((chain) => chain.vm === "evm");
  assert.ok(relayEvm.length >= 40, `expected full Relay EVM catalog, got ${relayEvm.length}`);

  const missing = relayEvm.filter((chain) => bridgeEvmChain(chain.id) === null).map((chain) => `${chain.id}:${chain.name}`);
  assert.deepEqual(missing, [], "every active Relay EVM chain must have a viem/wagmi chain config");

  const transports = bridgeEvmTransports(BRIDGE_EVM_CHAINS);
  for (const chain of relayEvm) {
    assert.equal(typeof transports[chain.id], "function", `missing transport for Relay EVM chain ${chain.id} (${chain.name})`);
  }
});

test("multi-chain EVM bridge keeps Relay contract verification intact and fetches no external hosts from the browser", () => {
  const evmSource = readFileSync(new URL("./bridge-evm.ts", import.meta.url), "utf8");
  const runSource = readFileSync(new URL("./bridge-run.ts", import.meta.url), "utf8");
  const quoteSource = readFileSync(new URL("../../lib/relay/bridge-quote.ts", import.meta.url), "utf8");

  assert.match(evmSource, /chains:\s*BRIDGE_EVM_CHAINS/);
  assert.match(evmSource, /transports:\s*bridgeEvmTransports\(BRIDGE_EVM_CHAINS\)/);
  assert.match(runSource, /evmWallet\(originChain\)/);
  assert.match(quoteSource, /request\.origin\.contracts/, "Relay EVM contract allowlist check stays intact");
  assert.match(quoteSource, /request\.origin\.spenders/, "Relay ERC-20 spender allowlist check stays intact");
  assert.doesNotMatch(evmSource, /https?:\/\//, "bridge-evm.ts hardcodes no external RPC URLs");
});
