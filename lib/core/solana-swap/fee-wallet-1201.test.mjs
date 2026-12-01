// Run from repo root: node --test lib/core/solana-swap/fee-wallet-1201.test.mjs
//
// The fee wallet of 2026-12-01, between the release and the operator's signature that opens its wSOL and USDT accounts: the
// chain as it stood on 01.12 (USDC's account on chain, wSOL's and USDT's not). A swap whose fee would land in a missing
// account never asks `/build` for it — it goes by `/order` with the referral — and a fee in USDC goes to the new wallet.
// Nothing here reaches the network: the node is a stand-in with the accounts read on mainnet that day.
import assert from "node:assert/strict";
import test from "node:test";

import { SOLANA_FEE_WALLET, SOLANA_FEE_WALLET_2026_10 } from "../../attribution/registry.ts";
import { buildFeeFor, chooseExecutableOrder, resetFeeAccountCache } from "./fee-route.server.ts";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const MEME = "Meme111111111111111111111111111111111111111";
/* The new wallet's canonical fee accounts (associated token accounts under Token). */
const NEW_WSOL = "8b7WfXWc7aKfX3cU73wbeyoUpEDydcDHchw4K9TvWKAL";
const NEW_USDC = "9xctRfSVbBJKDf2A3YDyUwvtY2EWreGUjs26uhPsq1u1";
const NEW_USDT = "5dMNrgsks38y3Tex2ZBQ5QwkVTJoq5bN7LQjQfUD4Gu6";
const TAKER = "Taker111111111111111111111111111111111111111";

/** A node that holds only `present` — each a token account of the new wallet in its mint. */
function nodeWith(present) {
  const asked = [];
  const handle = {
    timeoutMs: 1_000,
    retries: 0,
    endpoints: ["stand-in"],
    rpc: {
      getMultipleAccounts: (addresses) => ({
        send: async () => {
          asked.push([...addresses]);
          return { value: addresses.map((address) => (present[address] ? { owner: TOKEN_PROGRAM, data: { parsed: { info: { mint: present[address], owner: SOLANA_FEE_WALLET } } } } : null)) };
        },
      }),
    },
  };
  return { handle, asked };
}

/* The chain on 01.12: the USDC account opened, wSOL's and USDT's waiting for the operator's signature. */
const DAY_ONE = { [NEW_USDC]: USDC };

test("the registry's open fee wallet is the new one, and its fee accounts are the ones the node is asked for", async () => {
  resetFeeAccountCache();
  const { handle, asked } = nodeWith(DAY_ONE);
  await buildFeeFor("MAJOR", WSOL, USDC, handle);
  assert.deepEqual(asked, [[NEW_WSOL, NEW_USDC, NEW_USDT]], "the new wallet's three accounts — never the lost wallet's");
  assert.notEqual(SOLANA_FEE_WALLET, SOLANA_FEE_WALLET_2026_10);
});

test("before the new wallet's wSOL and USDT accounts are opened: a fee in them is not asked of /build; a fee in USDC lands in the new wallet", async () => {
  resetFeeAccountCache();
  const { handle } = nodeWith(DAY_ONE);
  /* SOL in: the fee would be the input's — its account is missing, so no /build fee. */
  assert.deepEqual(await buildFeeFor("MAJOR", WSOL, USDC, handle), { ok: false, reason: "The fee wallet has no account for this mint." });
  assert.deepEqual(await buildFeeFor("MAJOR", USDT, MEME, handle), { ok: false, reason: "The fee wallet has no account for this mint." });
  /* A token sold for USDC: the fee is the output's, in USDC — on chain, the new wallet's. */
  const usdc = await buildFeeFor("MEME", MEME, USDC, handle);
  assert.equal(usdc.ok, true);
  assert.deepEqual([usdc.fee.owner, usdc.fee.account, usdc.fee.mint, usdc.fee.side], [SOLANA_FEE_WALLET, NEW_USDC, USDC, "OUTPUT"]);
  /* Once wSOL's account is opened (and the five-minute read is over), the SOL side carries the fee again. */
  resetFeeAccountCache();
  const opened = await buildFeeFor("MAJOR", WSOL, USDC, nodeWith({ ...DAY_ONE, [NEW_WSOL]: WSOL, [NEW_USDT]: USDT }).handle);
  assert.deepEqual([opened.ok, opened.fee?.account, opened.fee?.owner], [true, NEW_WSOL, SOLANA_FEE_WALLET]);
});

test("a person's SOL swap in that window still completes: /order with the referral is the swap, /build is never asked", async () => {
  resetFeeAccountCache();
  const { handle } = nodeWith(DAY_ONE);
  const calls = { build: 0, order: [] };
  const REFERRAL = { account: "F9pV233uBksW4U1BKiK7u9qShgXkwoR6F8MzU4FZYPUv", feeBps: 10 };
  const order = { ok: true, order: { path: "ORDER_EXECUTE", inputMint: WSOL, inAmountRaw: "1000000000", outAmountRaw: "121000000", inUsdValue: "121.3", gasless: false, signatureFeePayer: TAKER, priorityFeePayer: TAKER, taker: TAKER, ryntraFee: { mechanism: "JUPITER_REFERRAL", state: "QUOTED", basisPoints: 10 } } };
  const choice = await chooseExecutableOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "1000000000", taker: TAKER, endpoint: {}, handle, config: { jupiterReferralAccount: null, relayAppFeeRecipient: null, mayanReferrerSolana: null } },
    {
      policy: "v2",
      lanes: "both",
      dflow: null,
      jupiterLow: () => false,
      dollars: async () => null,
      flow: async () => "MAJOR",
      /* The real fee read, against the node of 01.12. */
      fee: (flow, inputMint, outputMint, _handle, bps) => buildFeeFor(flow, inputMint, outputMint, handle, bps),
      referral: async () => REFERRAL,
      fetchBuild: async () => ((calls.build += 1), { ok: false, code: "NO_ROUTE", reason: "never asked" }),
      fetchOrder: async (request) => (calls.order.push(request.referral), order),
    },
  );
  assert.deepEqual([choice.ok, choice.lane, calls.build], [true, "ORDER", 0]);
  assert.deepEqual(calls.order, [REFERRAL], "the referral account takes the fee, as before /build");
  assert.equal(choice.order.ryntraFee.mechanism, "JUPITER_REFERRAL");
});
