/* What her stop's deposit into her private balance puts in: never more than the stop brings home as SOL. Pure. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { stopAlongAmount } from "./along-amount.ts";

const TRADE = 5_000_000n;

test("alone on the vault: the budget's SOL less one trade while its rule stands", () => {
  assert.equal(stopAlongAmount({ lamports: 30_000_000n, active: true, perTrade: TRADE, answer: null }), 25_000_000n);
  assert.equal(stopAlongAmount({ lamports: 30_000_000n, active: false, perTrade: TRADE, answer: null }), 30_000_000n);
  assert.equal(stopAlongAmount({ lamports: 3_000_000n, active: true, perTrade: TRADE, answer: null }), 0n);
  /* The stop says all of it comes home: the same figure. */
  assert.equal(stopAlongAmount({ lamports: 30_000_000n, active: true, perTrade: TRADE, answer: { returnLamports: "30000000", homeWrapped: false } }), 25_000_000n);
});

test("another bot on the vault: never more than the stop brings home — the other bot's money is never asked of her wallet", () => {
  /* The devnet pass 3: 0.03 SOL in the shared account, 0.01 comes home — the deposit asks 0.01, not 0.025. */
  assert.equal(stopAlongAmount({ lamports: 30_000_000n, active: true, perTrade: TRADE, answer: { returnLamports: "10000000", homeWrapped: false } }), 10_000_000n);
  /* Nothing comes home now: nothing rides along. */
  assert.equal(stopAlongAmount({ lamports: 30_000_000n, active: true, perTrade: TRADE, answer: { returnLamports: "0", homeWrapped: false } }), 0n);
  /* What comes home stays wrapped in her own account (another bot's sale pays into it): none of it is SOL in her wallet yet. */
  assert.equal(stopAlongAmount({ lamports: 30_000_000n, active: true, perTrade: TRADE, answer: { returnLamports: "10000000", homeWrapped: true } }), 0n);
  /* The stop answered but did not say what comes home: nothing rides along. */
  assert.equal(stopAlongAmount({ lamports: 30_000_000n, active: true, perTrade: TRADE, answer: { returnLamports: null, homeWrapped: false } }), 0n);
});
