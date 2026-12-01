import assert from "node:assert/strict";
import test from "node:test";

import { swapFailureCopy } from "../solana/swap-failure-copy.ts";
import { stockBuyRefusal } from "./swap-guard.ts";

const NOW = Date.parse("2026-11-30T15:00:00.000Z");

function mintRead(extensions = []) {
  return {
    ok: true,
    raw: {
      programKind: "TOKEN_2022",
      observedAt: new Date(NOW).toISOString(),
      slot: 100n,
    },
    decoded: {
      decimals: 8,
      supply: 1_000_000n,
      mintAuthority: { __option: "None" },
      freezeAuthority: { __option: "None" },
      extensions: { __option: "Some", value: extensions },
    },
  };
}

test("stockBuyRefusal blocks paused Token-2022 mints", () => {
  const read = mintRead([{ __kind: "PausableConfig", paused: true, authority: { __option: "None" } }]);
  const refusal = stockBuyRefusal({ outputMintRead: read, nowMs: NOW });
  assert.equal(refusal?.code, "ASSET_PAUSED");

  const unpaused = mintRead([{ __kind: "PausableConfig", paused: false, authority: { __option: "None" } }]);
  assert.equal(stockBuyRefusal({ outputMintRead: unpaused, nowMs: NOW }), null);
});

test("stockBuyRefusal blocks buys inside ±15m ScaledUiAmount activation window and allows outside", () => {
  const effectiveSoonSec = BigInt(Math.floor((NOW + 10 * 60_000) / 1000));
  const insideBefore = mintRead([
    {
      __kind: "ScaledUiAmountConfig",
      multiplier: 1,
      newMultiplier: 1.05,
      newMultiplierEffectiveTimestamp: effectiveSoonSec,
      authority: "11111111111111111111111111111111",
    },
  ]);
  assert.equal(stockBuyRefusal({ outputMintRead: insideBefore, nowMs: NOW })?.code, "ASSET_ACTIVATION_WINDOW");

  /* Post-activation half [T, T + 15m] must ALSO block buys while off-chain routes settle. */
  const effectiveJustPassedSec = BigInt(Math.floor((NOW - 5 * 60_000) / 1000));
  const insideAfter = mintRead([
    {
      __kind: "ScaledUiAmountConfig",
      multiplier: 1,
      newMultiplier: 1.05,
      newMultiplierEffectiveTimestamp: effectiveJustPassedSec,
      authority: "11111111111111111111111111111111",
    },
  ]);
  assert.equal(stockBuyRefusal({ outputMintRead: insideAfter, nowMs: NOW })?.code, "ASSET_ACTIVATION_WINDOW");

  /* No-op multiplier (multiplier === newMultiplier) must never false-positive. */
  const noop = mintRead([
    {
      __kind: "ScaledUiAmountConfig",
      multiplier: 1.05,
      newMultiplier: 1.05,
      newMultiplierEffectiveTimestamp: effectiveSoonSec,
      authority: "11111111111111111111111111111111",
    },
  ]);
  assert.equal(stockBuyRefusal({ outputMintRead: noop, nowMs: NOW }), null);

  const effectiveLaterSec = BigInt(Math.floor((NOW + 60 * 60_000) / 1000));
  const outside = mintRead([
    {
      __kind: "ScaledUiAmountConfig",
      multiplier: 1,
      newMultiplier: 1.05,
      newMultiplierEffectiveTimestamp: effectiveLaterSec,
      authority: "11111111111111111111111111111111",
    },
  ]);
  assert.equal(stockBuyRefusal({ outputMintRead: outside, nowMs: NOW }), null);
});

test("stockBuyRefusal blocks issuer tradingHalted stocks and allows active stocks", () => {
  const active = mintRead([]);
  assert.equal(stockBuyRefusal({ outputMintRead: active, stockRow: { representation: { tradingHalted: true } }, nowMs: NOW })?.code, "ASSET_HALTED");
  assert.equal(stockBuyRefusal({ outputMintRead: active, stockRow: { representation: { tradingHalted: false } }, nowMs: NOW }), null);
  assert.equal(stockBuyRefusal({ outputMintRead: active, stockRow: null, nowMs: NOW }), null);
});

test("swapFailureCopy maps all stock buy refusal codes to non-retryable plain sentences", () => {
  for (const code of ["ASSET_PAUSED", "ASSET_HALTED", "ASSET_ACTIVATION_WINDOW"]) {
    const copy = swapFailureCopy(code, (s) => s);
    assert.equal(copy.retryable, false, code);
    assert.notEqual(copy.message, "Swap could not continue. Try again.", code);
  }
});
