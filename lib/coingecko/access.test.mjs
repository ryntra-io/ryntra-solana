import assert from "node:assert/strict";
import test from "node:test";

import { COINGECKO_API_KEY_ENV, COINGECKO_KEY_HEADER, coingeckoAccess, coingeckoKeyed, onchainProUrl, withoutKey } from "./access.ts";

const KEY = "CG-test0key0value0000";

test("with the key: the paid API, the key only in the headers' closure", () => {
  const access = coingeckoAccess({ [COINGECKO_API_KEY_ENV]: KEY });
  assert.equal(access.plan, "pro");
  assert.equal(access.base, "https://pro-api.coingecko.com/api/v3");
  assert.equal(access.onchainBase, "https://pro-api.coingecko.com/api/v3/onchain");
  assert.equal(access.headers()[COINGECKO_KEY_HEADER], KEY);
  assert.ok(!JSON.stringify(access).includes(KEY), "the key is no field of the access");
  assert.ok(!String(Object.values(access)).includes(KEY));
  assert.equal(coingeckoKeyed({ [COINGECKO_API_KEY_ENV]: KEY }), true);
});

test("without the key, or a value that is no key: the public API, no key header", () => {
  for (const env of [{}, { [COINGECKO_API_KEY_ENV]: "" }, { [COINGECKO_API_KEY_ENV]: "  " }, { [COINGECKO_API_KEY_ENV]: "has spaces in it" }]) {
    const access = coingeckoAccess(env);
    assert.equal(access.plan, "public");
    assert.equal(access.base, "https://api.coingecko.com/api/v3");
    assert.equal(access.onchainBase, "https://api.geckoterminal.com/api/v2");
    assert.equal(access.headers()[COINGECKO_KEY_HEADER], undefined);
  }
});

test("the paid on-chain address of a public GeckoTerminal one; any other address is not rewritten", () => {
  assert.equal(
    onchainProUrl("https://api.geckoterminal.com/api/v2/networks/solana/pools/X/ohlcv/minute?aggregate=5"),
    "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/X/ohlcv/minute?aggregate=5",
  );
  assert.equal(onchainProUrl("https://example.com/api/v2/networks/solana"), null);
});

test("a reason with the key in it loses the key", () => {
  assert.equal(withoutKey(`failed ${KEY} here`, { [COINGECKO_API_KEY_ENV]: KEY }), "failed ••• here");
  assert.equal(withoutKey("nothing", {}), "nothing");
});
