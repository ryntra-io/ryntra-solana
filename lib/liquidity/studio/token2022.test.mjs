// A position from SOL alone in a classic DLMM pool whose other coin is of Token-2022: the coin's own token
// program everywhere it is written, the wallet's account of it counted from its mint, a fee on transfer counted exactly
// and said before the signature, the coin's own door before any new money — and a way out it never holds.
//
// The tape (`fixtures/token2022-zcat.tape.json.gz`) is mainnet as it stood on 30.11.2026: the DLMM pool of SOL against
// ZCAT, a coin of Token-2022 that takes 3 % of every transfer of it, recorded by
// `scripts/launch-qa/city-496-token2022-live.mjs --record` while a mainnet node simulated the very builds asserted here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { ACCOUNT_SIZE, AccountLayout, ExtensionType, MintLayout, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, calculateFee, getAssociatedTokenAddressSync, getExtraAccountMetaAddress, unpackMint } from "@solana/spl-token";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";

import { reviewZapAction } from "./actions.ts";
import { afterFee, coinFeeOf, feeAtMost, feeOn, isTokenProgram, ownAccountSpace } from "./coin.ts";
import { createDlmmVenue, DLMM_PROGRAM } from "./dlmm.ts";
import { decodeWire, readTicket } from "./ticket.ts";
import { createZapVenue } from "./zap.ts";
import { againstReference, DLMM_SWAP2, ledgerOf, ownAccountOf, ZAP_IX, ZAP_PROGRAM, zapCallsOnly } from "./zap-check.ts";
import { dlmmSdkFromCommonJs, fixedKeypair } from "./fixtures/scenarios.mjs";
import { jupiterDown, SOL, tapeConnection, ZAP_DLMM_SDK, ZAP_SDK } from "./fixtures/zap-tape.mjs";
import { coinFactsOf, coinFactsOfMint } from "../../earn-pools/coin-door.ts";

const require = createRequire(import.meta.url);
const DLMM_CJS = require("@meteora-ag/dlmm");

const TAPE = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/token2022-zcat.tape.json.gz", import.meta.url))).toString("utf8"));
const S = TAPE.scenario;
const TOKEN = TOKEN_PROGRAM_ID.toBase58();
const TOKEN_2022 = TOKEN_2022_PROGRAM_ID.toBase58();
const KEY = "a-test-key-that-is-long-enough";
const open = { RYNTRA_LIQUIDITY_ACTIONS: "OPEN", BETA_TOKEN_SECRET: KEY };
const POSITION = fixedKeypair("ryntra-zap-token2022-position");
const solOnX = S.tokenX.mint === SOL;

const rpcAccount = ({ owner, data, lamports = 2_000_000 }) => ({ data: [Buffer.from(data).toString("base64"), "base64"], executable: false, lamports, owner: typeof owner === "string" ? owner : owner.toBase58(), rentEpoch: 0, space: data.length });

/** The coin's mint as the tape holds it, and its decimals. */
const mintOnTape = (() => {
  for (const call of TAPE.calls) {
    if (call.method === "getAccountInfo" && call.params[0] === S.mint && call.response?.result?.value) return call.response.result.value;
    if (call.method === "getMultipleAccounts") {
      const at = call.params[0].indexOf(S.mint);
      if (at >= 0 && call.response?.result?.value?.[at]) return call.response.result.value[at];
    }
  }
  throw new Error("The tape holds no mint of the coin.");
})();
const MINT_DATA = Buffer.from(mintOnTape.data[0], "base64");
const DECIMALS = MINT_DATA[44];
const unpacked = (data = MINT_DATA) => unpackMint(new PublicKey(S.mint), { data, owner: TOKEN_2022_PROGRAM_ID, lamports: 0, executable: false }, TOKEN_2022_PROGRAM_ID);

/** A Token-2022 mint with the extensions named, each `{ type, data }`, as the token program lays them out. */
function mint2022(extensions, decimals = DECIMALS) {
  const body = Buffer.concat(
    extensions.map(({ type, data }) => {
      const head = Buffer.alloc(4);
      head.writeUInt16LE(type, 0);
      head.writeUInt16LE(data.length, 2);
      return Buffer.concat([head, data]);
    }),
  );
  const data = Buffer.alloc(166 + body.length);
  MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 10n ** 18n, decimals, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data);
  data.writeUInt8(1, 165);
  body.copy(data, 166);
  return data;
}
const hookOf = (program) => {
  const data = Buffer.alloc(64);
  Keypair.generate().publicKey.toBuffer().copy(data, 0);
  program.toBuffer().copy(data, 32);
  return { type: ExtensionType.TransferHook, data };
};
const pausable = (paused) => {
  const data = Buffer.alloc(33);
  data.writeUInt8(paused ? 1 : 0, 32);
  return { type: ExtensionType.PausableConfig, data };
};
const scaled = (from, to, atMs) => {
  const data = Buffer.alloc(56);
  data.writeDoubleLE(from, 32);
  data.writeBigInt64LE(BigInt(Math.floor(atMs / 1000)), 40);
  data.writeDoubleLE(to, 48);
  return { type: ExtensionType.ScaledUiAmountConfig, data };
};
/** A fee on transfer: `older` in force until `newer.epoch`, then `newer`. */
const feeConfig = (older, newer = older) => {
  const data = Buffer.alloc(108);
  const row = (at, fee) => {
    data.writeBigUInt64LE(BigInt(fee.epoch ?? 0), at);
    data.writeBigUInt64LE(BigInt(fee.maximum), at + 8);
    data.writeUInt16LE(fee.bps, at + 16);
  };
  row(72, older);
  row(90, newer);
  return { type: ExtensionType.TransferFeeConfig, data };
};
const blank = (type, length) => ({ type, data: Buffer.alloc(length) });

/** A wallet's account of a Token-2022 coin as the chain keeps it: the classic layout, then the account's own extensions. */
function account2022(mint, owner, amount, size) {
  const data = Buffer.alloc(size);
  AccountLayout.encode({ mint: new PublicKey(mint), owner: new PublicKey(owner), amount: BigInt(amount), delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, data);
  data.writeUInt8(2, ACCOUNT_SIZE);
  return rpcAccount({ owner: TOKEN_2022, data, lamports: 1_574_800 });
}

const chainAt = (blocksLeft) => () => ({
  epochInfo: async () => ({ blockHeight: 1_000n - BigInt(blocksLeft), absoluteSlot: 9_000_000n }),
  performanceSamples: async () => [{ numSlots: 300n, samplePeriodSecs: 60 }],
});

function deps({ extra = {}, prices = { x: S.tokenX.usd, y: S.tokenY.usd }, now = S.now } = {}) {
  const connection = tapeConnection(TAPE, { pool: S.pool, active: S.active, extra });
  const venue = createZapVenue({ connection, sdk: ZAP_SDK, dlmm: ZAP_DLMM_SDK, jupiter: { apiUrl: "https://api.jup.ag", apiKey: "test" }, newKeypair: () => POSITION, now: () => now });
  return {
    env: open,
    connections: [connection],
    venuesFor: () => ({}),
    pricesOf: async () => ({ ...prices, xMint: S.tokenX.mint, yMint: S.tokenY.mint }),
    forget: () => undefined,
    zapVenueFor: () => venue,
    zapFeeFor: async () => null,
    takeFreshKey: (publicKey) => (publicKey === POSITION.publicKey.toBase58() ? POSITION : null),
    chainReader: chainAt(100),
    now: () => 50_000,
    pollMs: 1,
    relayMs: 2_000,
  };
}
const zapIn = (amountIn = S.lamports) => ({ action: "zap_in", venue: "meteora-dlmm", request: { pool: S.pool, owner: S.wallet, amountIn, half: S.half, slippageBps: 100 } });
async function withFetch(fetchImpl, run) {
  const kept = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await run();
  } finally {
    globalThis.fetch = kept;
  }
}
const reviewIn = (options, body = zapIn()) => withFetch(jupiterDown, () => reviewZapAction(body, deps(options)));

/* ------------------------------------------------------------ the coin's own count */

test("a coin's fee on a transfer is Token-2022's own count: the rate rounded up, never above the coin's ceiling, by the epoch the chain is in", () => {
  const fee = coinFeeOf(unpacked(), TOKEN_2022, S.epoch);
  assert.deepEqual({ mint: fee.mint, bps: fee.bps }, { mint: S.mint, bps: 300 }, "ZCAT on mainnet: 3 %");
  for (const units of [0n, 1n, 33n, 34n, 10_000n, 175_386_490_185n, 10n ** 18n]) {
    assert.equal(feeOn(units, fee), calculateFee({ epoch: 0n, maximumFee: BigInt(fee.maximum), transferFeeBasisPoints: fee.bps }, units), `the token program's own figure for ${units}`);
    assert.equal(afterFee(units, fee), units - feeOn(units, fee));
  }
  assert.equal(feeOn(1n, fee), 1n, "rounded up: one unit pays one");
  assert.equal(feeOn(1_000_000n, { mint: S.mint, bps: 300, maximum: "500", next: null }), 500n, "the coin's ceiling holds");
  assert.equal(feeOn(5n, null), 0n);
  assert.equal(afterFee(5n, { mint: S.mint, bps: 10_000, maximum: "18446744073709551615", next: null }), 0n, "a fee of everything leaves nothing");

  const stepped = unpacked(mint2022([feeConfig({ epoch: 0, maximum: 1_000, bps: 100 }, { epoch: 900, maximum: 2_000, bps: 250 })]));
  assert.equal(coinFeeOf(stepped, TOKEN_2022, 898).bps, 100, "the rate in force before the newer one's epoch");
  assert.deepEqual(coinFeeOf(stepped, TOKEN_2022, 900), { mint: S.mint, bps: 250, maximum: "2000", next: null }, "the newer rate from its epoch on");
  assert.equal(coinFeeOf(unpacked(mint2022([feeConfig({ maximum: 0, bps: 0 })])), TOKEN_2022, 1), null, "a fee set to nothing is none");
  assert.equal(coinFeeOf(unpacked(mint2022([])), TOKEN_2022, 1), null);
  assert.equal(coinFeeOf(unpacked(), TOKEN, S.epoch), null, "a classic coin takes none");
  assert.equal(isTokenProgram(TOKEN) && isTokenProgram(TOKEN_2022) && !isTokenProgram(DLMM_PROGRAM), true);
});

test("the wallet's account of a coin is counted from its mint: 165 bytes for a classic coin, the token program's own rule for Token-2022", () => {
  const sized = (extensions) => ownAccountSpace(unpacked(mint2022(extensions)), TOKEN_2022);
  assert.equal(ownAccountSpace(unpacked(), TOKEN), 165);
  assert.equal(sized([]), 170, "the owner fixed");
  assert.equal(ownAccountSpace(unpacked(), TOKEN_2022), 182, "ZCAT: the fee it withholds is kept on the account");
  assert.equal(ownAccountSpace(unpacked(), TOKEN_2022), S.seen.accountBytes, "the account a mainnet node opened for it");
  assert.equal(sized([hookOf(PublicKey.default), blank(ExtensionType.MetadataPointer, 64)]), 175, "PUMP on mainnet: a hook's mark, nothing for its metadata");
  /* An xStock (NVDAx on mainnet, 179 bytes): a hook's mark and a pause's — and nothing for the mint's confidential-transfer setup or its delegate. */
  assert.equal(sized([blank(ExtensionType.PermanentDelegate, 32), blank(ExtensionType.DefaultAccountState, 1), scaled(1, 1, 0), pausable(false), blank(ExtensionType.ConfidentialTransferMint, 65), hookOf(PublicKey.default)]), 179);
  assert.equal(sized([feeConfig({ maximum: 1, bps: 1 }), blank(16, 129), blank(999, 8)]), 182, "an extension this build does not know asks nothing of an account, and never throws");
});

test("the coin's door reads the same facts from a mint already unpacked as from its bytes", () => {
  for (const data of [MINT_DATA, mint2022([hookOf(Keypair.generate().publicKey)]), mint2022([pausable(true)]), mint2022([scaled(1, 1.004, S.now + 3_600_000)])]) {
    assert.deepEqual(coinFactsOfMint(unpacked(data)), coinFactsOf(S.mint, { owner: TOKEN_2022, data }));
  }
});

/* ------------------------------------------------------------ the Zap on recorded mainnet state */

test("on mainnet's bytes: SOL alone into a pool of a Token-2022 coin — one approval, the coin under its own program, its account at its own size", async () => {
  const reviewed = await reviewIn();
  assert.equal(reviewed.ok, true, reviewed.reason);
  const { preview } = reviewed.value;
  const coin = solOnX ? preview.tokenY : preview.tokenX;
  const sol = solOnX ? preview.tokenX : preview.tokenY;
  assert.deepEqual([coin.mint, coin.program, sol.program], [S.mint, TOKEN_2022, TOKEN], "each coin under the program its mint names");
  assert.equal(preview.swap.route, "pool");
  assert.equal(preview.swap.fee, null, "the pool's own swap carries no fee of Ryntra's");
  assert.deepEqual(preview.fees, []);

  /* The wallet has no account of the coin: its deposit is the node's own figure for the size the mint asks — not for 165 bytes. */
  const rent = preview.rent.find((row) => row.what === "token_account");
  assert.deepEqual({ direction: rent.direction, refundable: rent.refundable, lamports: rent.lamports }, { direction: "pay", refundable: true, lamports: String(S.seen.accountLamports) });

  /* Every transaction names Token-2022 for the coin, and the Review's own rules hold each instruction. */
  const ticket = readTicket(reviewed.value.ticket, open, 50_000).ticket;
  assert.equal(ticket.action, "zap_in");
  const instructions = reviewed.value.transactions.flatMap((tx) => decodeWire(tx.wireBase64, []).instructions);
  const coinAccount = getAssociatedTokenAddressSync(new PublicKey(S.mint), new PublicKey(S.wallet), true, TOKEN_2022_PROGRAM_ID).toBase58();
  const classicAccount = getAssociatedTokenAddressSync(new PublicKey(S.mint), new PublicKey(S.wallet), true, TOKEN_PROGRAM_ID).toBase58();
  const named = new Set(instructions.flatMap((ix) => ix.keys.map((meta) => meta.pubkey.toBase58())));
  assert.equal(named.has(coinAccount) && !named.has(classicAccount), true, "the wallet's account of the coin is the one Token-2022 keeps");
  const deposit = instructions.find((ix) => ix.programId.toBase58() === ZAP_PROGRAM && Buffer.from(ix.data).subarray(0, 8).equals(ZAP_IX.zapInDlmmNew));
  assert.deepEqual([deposit.keys[13].pubkey.toBase58(), deposit.keys[14].pubkey.toBase58()], [preview.tokenX.program, preview.tokenY.program], "the deposit hands each coin to its own token program");
  for (const tx of reviewed.value.transactions) assert.ok(Buffer.from(tx.wireBase64, "base64").length <= 1232);
});

test("on mainnet's bytes: a coin that takes a fee on transfer — what reaches the position is counted after it, and said", async () => {
  const reviewed = await reviewIn();
  assert.equal(reviewed.ok, true, reviewed.reason);
  const { preview } = reviewed.value;
  const fee = coinFeeOf(unpacked(), TOKEN_2022, S.epoch);
  const brought = BigInt(preview.swap.expectedOut);
  assert.ok(brought > 0n);
  assert.deepEqual(preview.coinFee, { mint: S.mint, bps: 300, maximum: fee.maximum, next: null, withheld: feeOn(brought, fee).toString() });
  assert.deepEqual(preview.notices, ["transfer_fee"]);
  const [coinIn, solIn] = solOnX ? [preview.deposit.y, preview.deposit.x] : [preview.deposit.x, preview.deposit.y];
  assert.equal(coinIn.units, afterFee(brought, fee).toString(), "the coin in the position: what the swap brings, less the coin's own fee");
  assert.equal(BigInt(solIn.units) + BigInt(preview.swap.inAmount), BigInt(S.lamports), "nothing of the SOL is lost between the swap and the deposit");
  /* The node that simulated this very Zap withheld 3 % of what went in — within the swap's own band of the Review's figure. */
  const seen = BigInt(S.seen.withheldByDeposit);
  const said = BigInt(preview.coinFee.withheld);
  assert.ok(seen >= said && seen <= (said * 102n) / 100n, `the node withheld ${seen}, the Review said ${said}`);
  /* The swap's floor stands against the venue's prices after the coin's fee: it is neither a bad price nor a cover for one. */
  assert.ok(reviewed.value.referenceOut && BigInt(preview.swap.floor) <= BigInt(reviewed.value.referenceOut));
  const worse = await reviewIn({ prices: { x: solOnX ? S.tokenX.usd * 1.06 : S.tokenX.usd, y: solOnX ? S.tokenY.usd : S.tokenY.usd * 1.06 } });
  assert.deepEqual([worse.ok, worse.code], [false, "ZAP_PRICE"], "a swap 6 % under the market is refused, whatever the coin's fee");
});

test("the coin's own door before new money: its issuer's program on transfer, its pause, a step of its units — each refuses in the door's words", async () => {
  const withMint = (data) => ({ extra: { [S.mint]: rpcAccount({ owner: TOKEN_2022, data }) } });
  const hooked = await reviewIn(withMint(mint2022([hookOf(Keypair.generate().publicKey)])));
  assert.deepEqual([hooked.ok, hooked.status, hooked.code], [false, 409, "COIN_HOOK"]);
  assert.match(hooked.reason, /transfer hook.*Nothing was built/u);
  const paused = await reviewIn(withMint(mint2022([pausable(true)])));
  assert.deepEqual([paused.status, paused.code], [409, "COIN_PAUSED"]);
  const stepping = await reviewIn(withMint(mint2022([scaled(1, 1.004, S.now + 3_600_000)])));
  assert.deepEqual([stepping.status, stepping.code], [409, "COIN_STEP_HOLD"]);
  assert.match(stepping.reason, /new deposits wait until/u);

  /* What does not hold: a hook with no program (a tokenised stock's), a pause not set, a step long past. */
  const stock = await reviewIn(withMint(mint2022([hookOf(PublicKey.default), pausable(false), scaled(1, 1, 0)])));
  assert.equal(stock.ok, true, stock.reason);
  assert.equal(stock.value.preview.coinFee, null);
  assert.deepEqual(stock.value.preview.notices, []);
  /* Its account is the size its own mint asks: the hook's mark and the pause's. */
  const connection = tapeConnection(TAPE, { pool: S.pool, active: S.active });
  const rentOf179 = await connection.getMinimumBalanceForRentExemption(179, "confirmed");
  assert.equal(stock.value.preview.rent.find((row) => row.what === "token_account").lamports, String(rentOf179));
});

test("«Take the rest» of a Token-2022 coin: only what the Zap brought, each coin under its own program — and never held by the coin's door", async () => {
  const before = 1_000_000_000n;
  const brought = 3_524_118_018n;
  const owner = S.holder;
  const coinAccount = ownAccountOf(owner, S.mint, TOKEN_2022);
  const extraOf = (mintData) => ({
    [coinAccount]: account2022(S.mint, owner, before + brought, 182),
    ...(mintData ? { [S.mint]: rpcAccount({ owner: TOKEN_2022, data: mintData }) } : {}),
  });
  /* The venue's dollar price of the coin a little under the tape's, so the pool's own trade fee on the way back stands within the reference's band. */
  const prices = { x: solOnX ? S.tokenX.usd : S.tokenX.usd * 0.98, y: solOnX ? S.tokenY.usd * 0.98 : S.tokenY.usd };
  const rest = (mintData) => reviewZapAction({ action: "zap_rest", venue: "meteora-dlmm", request: { pool: S.pool, owner, otherBefore: before.toString() } }, deps({ extra: extraOf(mintData), prices }));

  const reviewed = await rest(null);
  assert.equal(reviewed.ok, true, reviewed.reason);
  const { preview } = reviewed.value;
  assert.deepEqual([preview.swap.route, preview.swap.inMint, preview.swap.outMint, preview.swap.inAmount], ["pool", S.mint, SOL, brought.toString()]);
  const fee = coinFeeOf(unpacked(), TOKEN_2022, S.epoch);
  assert.equal(preview.coinFee.withheld, feeOn(brought, fee).toString(), "the coin's fee on its way back into the pool is said");
  assert.deepEqual(preview.notices, ["transfer_fee"]);

  /* Zap Out's inner swap, in the pool's own order: the wallet's two accounts, the two mints, the two token programs, the Memo program. */
  const [tx] = reviewed.value.transactions.map((entry) => decodeWire(entry.wireBase64, []));
  const out = tx.instructions.find((ix) => ix.programId.toBase58() === ZAP_PROGRAM && Buffer.from(ix.data).subarray(0, 8).equals(ZAP_IX.zapOut));
  const inner = out.keys.slice(2).map((meta) => meta.pubkey.toBase58());
  const wsol = ownAccountOf(owner, SOL, TOKEN);
  assert.equal(out.keys[0].pubkey.toBase58(), coinAccount, "the account counted is the wallet's own account of the coin, under Token-2022");
  assert.deepEqual([inner[0], inner[4], inner[5], inner[6], inner[7]], [S.pool, coinAccount, wsol, S.tokenX.mint, S.tokenY.mint]);
  assert.deepEqual([inner[11], inner[12]], solOnX ? [TOKEN, TOKEN_2022] : [TOKEN_2022, TOKEN], "each coin's own token program — not the classic one for both");
  assert.equal(inner[13], String(DLMM_CJS.MEMO_PROGRAM_ID), "the Memo program the pool itself names (the address written before was not a program)");
  assert.equal(readTicket(reviewed.value.ticket, open, 50_000).ticket.action, "zap_rest");

  /* A way out is not held by what holds a way in: the issuer's program or a step of the coin's units, set after the Zap, refuses nothing here (a pause — below). */
  for (const mintData of [mint2022([hookOf(Keypair.generate().publicKey), feeConfig({ maximum: 10n ** 15n, bps: 300 })]), mint2022([scaled(1, 1.004, S.now + 3_600_000)])]) {
    const held = await rest(mintData);
    assert.equal(held.ok, true, held.reason);
    assert.equal(held.value.preview.swap.inAmount, brought.toString());
  }
});

/* ------------------------------------------------------------ the Review's rules, with a coin of Token-2022 */

test("the Review's rules under Token-2022: the wallet's account is the one its coin's program keeps, and no instruction hands a coin to another program", () => {
  const owner = Keypair.generate().publicKey;
  const address = owner.toBase58();
  const position = Keypair.generate().publicKey;
  const pool = new PublicKey(S.pool);
  const ctx = (patch = {}) => ({ owner: address, pool: S.pool, mintX: SOL, mintY: S.mint, programX: TOKEN, programY: TOKEN_2022, action: "zap_in", position: position.toBase58(), fee: null, swap: { maxIn: 50_000_000n, floor: 5_000_000n }, ...patch });
  const meta = (pubkey, isSigner = false, isWritable = true) => ({ pubkey: typeof pubkey === "string" ? new PublicKey(pubkey) : pubkey, isSigner, isWritable });
  const filler = (n) => Array.from({ length: n }, () => meta(Keypair.generate().publicKey));
  const wsol = ownAccountOf(address, SOL, TOKEN);
  const own = ownAccountOf(address, S.mint, TOKEN_2022);
  const classic = ownAccountOf(address, S.mint, TOKEN);
  const ledger = ledgerOf(address);
  function swap2({ receiver = own, programX = TOKEN, programY = TOKEN_2022, mintY = S.mint } = {}) {
    const data = Buffer.alloc(28);
    DLMM_SWAP2.copy(data, 0);
    data.writeBigUInt64LE(50_000_000n, 8);
    data.writeBigUInt64LE(5_100_000n, 16);
    return new TransactionInstruction({
      programId: new PublicKey(DLMM_PROGRAM),
      keys: [meta(pool), ...filler(3), meta(wsol), meta(receiver), meta(SOL, false, false), meta(mintY, false, false), ...filler(1), meta(DLMM_PROGRAM, false, false), meta(owner, true, false), meta(programX, false, false), meta(programY, false, false), ...filler(3)],
      data,
    });
  }
  const zapInto = ({ y = own, programX = TOKEN, programY = TOKEN_2022 } = {}) =>
    new TransactionInstruction({
      programId: new PublicKey(ZAP_PROGRAM),
      keys: [meta(ledger), meta(pool), meta(position, true), meta(ZAP_PROGRAM, false, false), meta(wsol), meta(y), ...filler(2), meta(SOL, false, false), meta(S.mint, false, false), meta(DLMM_PROGRAM, false, false), meta(owner, true, false), meta(owner, true), meta(programX, false, false), meta(programY, false, false), ...filler(3)],
      data: Buffer.from(ZAP_IX.zapInDlmmNew),
    });
  const check = (instructions, patch) => zapCallsOnly(instructions, address, ctx(patch));
  const refused = (result, pattern) => {
    assert.equal(result.ok, false, "refused");
    assert.match(result.reason, pattern);
  };

  assert.deepEqual(check([swap2(), zapInto()]), { ok: true, zapCalls: 1, swaps: 1 });
  refused(check([swap2({ receiver: classic }), zapInto()]), /outside the wallet's own/, "the coin's account under the classic program is not the wallet's account of it");
  refused(check([swap2(), zapInto({ y: classic })]), /accounts that are not the wallet's/);
  refused(check([swap2({ programY: TOKEN }), zapInto()]), /another token program/, "the swap hands the coin to the classic program");
  refused(check([swap2({ programX: TOKEN_2022, programY: TOKEN }), zapInto()]), /another token program/);
  refused(check([swap2({ mintY: Keypair.generate().publicKey })]), /other coins/);
  refused(check([swap2(), zapInto({ programY: TOKEN })]), /deposit that hands a coin to another token program/);
  /* The same build under a context that names the classic program for the coin: nothing of it is the wallet's own. */
  refused(check([swap2(), zapInto()], { programY: TOKEN }), /outside the wallet's own/);
});

test("the reference price with a coin's own fee: counted on the side the coin stands, exactly — never as slack", () => {
  const fee = { mint: S.mint, bps: 300, maximum: "18446744073709551615", next: null };
  const takes = (units) => feeOn(units, fee);
  /* SOL → coin at 100 coins a SOL: 0.5 SOL is worth 50 coins, 48.5 after the coin's 3 %. */
  const leg = { inAmount: 500_000_000n, inDecimals: 9, inUsd: 100, outDecimals: 6, outUsd: 1, feeBps: 0, slippageBps: 50 };
  const out = againstReference({ ...leg, floor: 48_000_000n, feeOut: takes });
  assert.deepEqual([out.ok, out.referenceOut], [true, 48_500_000n], "the reference is what the swap is worth after the coin's fee");
  assert.equal(againstReference({ ...leg, floor: 48_000_000n }).ok, false, "without the coin's fee the same floor reads as a bad price");
  assert.deepEqual(againstReference({ ...leg, floor: 47_500_000n, feeOut: takes }).code, "ZAP_PRICE", "2 % under the fee-counted reference is still refused: the fee is no cover");
  /* coin → SOL: the pool is credited the coin after its fee. */
  const back = { inAmount: 50_000_000n, inDecimals: 6, inUsd: 1, outDecimals: 9, outUsd: 100, feeBps: 0, slippageBps: 50 };
  const rest = againstReference({ ...back, floor: 480_000_000n, feeIn: takes });
  assert.deepEqual([rest.ok, rest.referenceOut], [true, 485_000_000n]);
  assert.equal(againstReference({ ...back, floor: 480_000_000n }).ok, false);
});

/* ------------------------------------------------------------ leaving a position opened elsewhere */

test("on mainnet's bytes: leaving a position somebody opened elsewhere in a Token-2022 pool — what arrives is counted after the coin's fee", async () => {
  const connection = tapeConnection(TAPE, { pool: S.pool, active: S.active });
  const venue = createDlmmVenue({ connection, sdk: dlmmSdkFromCommonJs(DLMM_CJS), actionsOpen: true, now: () => S.now });
  const held = await venue.position(S.position);
  assert.equal(held.owner, S.positionOwner);
  const fee = coinFeeOf(unpacked(), TOKEN_2022, S.epoch);
  const [coinHeld, solHeld] = solOnX ? [held.amounts.y, held.amounts.x] : [held.amounts.x, held.amounts.y];
  const exit = await venue.previewRemove({ position: S.position, owner: S.positionOwner, shareBps: 10_000, close: true, slippageBps: 100 });
  const [coinOut, solOut] = solOnX ? [exit.expected.y, exit.expected.x] : [exit.expected.x, exit.expected.y];
  assert.ok(BigInt(coinHeld.units) > 0n, "the position holds the coin");
  assert.equal(coinOut.units, afterFee(BigInt(coinHeld.units), fee).toString(), "the coin that arrives: what the position holds, less the coin's own fee");
  assert.equal(solOut.units, solHeld.units, "SOL arrives whole");
  assert.ok(exit.notices.includes("transfer_fee"));
  const [coinFees] = solOnX ? [held.unclaimedFees.y] : [held.unclaimedFees.x];
  const [feesOut] = solOnX ? [exit.feesClaimed.y] : [exit.feesClaimed.x];
  assert.equal(feesOut.units, afterFee(BigInt(coinFees.units), fee).toString(), "and the fees it takes with it");
  /* The build is the venue's own: nothing of the coin's door stands in a way out. */
  const built = await venue.buildRemove(exit);
  assert.ok(built.transactions.length >= 1);
});

/* ------------------------------------------------------------ what an independent review asked to be held */

/** An account as the tape holds it. */
function onTape(address) {
  for (const call of TAPE.calls) {
    if (call.method === "getAccountInfo" && call.params[0] === address && call.response?.result?.value) return call.response.result.value;
    if (call.method === "getMultipleAccounts") {
      const at = call.params[0].indexOf(address);
      if (at >= 0 && call.response?.result?.value?.[at]) return call.response.result.value[at];
    }
  }
  throw new Error(`The tape holds no account ${address}.`);
}
const WSOL_BYTES = (() => {
  const data = Buffer.alloc(ACCOUNT_SIZE);
  return (owner, lamports) => {
    AccountLayout.encode({ mint: new PublicKey(SOL), owner: new PublicKey(owner), amount: BigInt(lamports - 2_039_280), delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 1, isNative: 2_039_280n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, data);
    return rpcAccount({ owner: TOKEN, data: Buffer.from(data), lamports });
  };
})();
const LEDGER_ACCOUNT = rpcAccount({ owner: ZAP_PROGRAM, data: Buffer.alloc(56), lamports: 1_280_000 });
/** The accounts of a half-landed Zap in the holder's wallet: the coin it brought, the SOL it wrapped, its ledger. */
function halfLanded({ before = 1_000_000_000n, brought = 3_524_118_018n, wsol = true, ledger = true, mint = null, more = {} } = {}) {
  const owner = S.holder;
  return {
    [ownAccountOf(owner, S.mint, TOKEN_2022)]: account2022(S.mint, owner, before + brought, 182),
    ...(wsol ? { [ownAccountOf(owner, SOL, TOKEN)]: WSOL_BYTES(owner, 51_039_280) } : {}),
    ...(ledger ? { [ledgerOf(owner)]: LEDGER_ACCOUNT } : {}),
    ...(mint ? { [S.mint]: rpcAccount({ owner: TOKEN_2022, data: mint }) } : {}),
    ...more,
  };
}
const REST_PRICES = { x: solOnX ? S.tokenX.usd : S.tokenX.usd * 0.98, y: solOnX ? S.tokenY.usd * 0.98 : S.tokenY.usd };
const restOf = (extra, options = {}) => reviewZapAction({ action: "zap_rest", venue: "meteora-dlmm", request: { pool: S.pool, owner: S.holder, otherBefore: "1000000000" } }, { ...deps({ extra, prices: REST_PRICES, ...options }), ...(options.patch ?? {}) });
const programsOf = (reviewed) => reviewed.value.transactions.flatMap((tx) => decodeWire(tx.wireBase64, []).instructions).map((ix) => ix.programId.toBase58());
const zapOutOf = (reviewed) => reviewed.value.transactions.flatMap((tx) => decodeWire(tx.wireBase64, []).instructions).find((ix) => ix.programId.toBase58() === ZAP_PROGRAM && Buffer.from(ix.data).subarray(0, 8).equals(ZAP_IX.zapOut));

test("«Take the rest» is never all or nothing: a coin that cannot be swapped back stays in the wallet, the SOL and the ledger come back all the same", async () => {
  /* Its issuer paused the coin after the Zap: no swap is built, the ledger is closed and the wrapped SOL unwrapped. */
  const paused = await restOf(halfLanded({ mint: mint2022([pausable(true)]) }));
  assert.equal(paused.ok, true, paused.reason);
  assert.deepEqual([paused.value.preview.swap.route, paused.value.preview.coinKept, paused.value.preview.unwrapLamports], ["none", "3524118018", "51039280"]);
  assert.deepEqual(paused.value.preview.rent, [{ what: "ledger", direction: "return", lamports: "1280000", refundable: true }]);
  assert.equal(zapOutOf(paused), undefined, "no Zap Out: the coin is not touched");
  assert.equal(programsOf(paused).includes(ZAP_PROGRAM), true, "the ledger is closed");
  /* The bytes themselves: the wrapped SOL's account closed to the wallet by the wallet, and nothing of the coin's account in them. */
  const pausedIxs = paused.value.transactions.flatMap((tx) => decodeWire(tx.wireBase64, []).instructions);
  const wsolOfHolder = ownAccountOf(S.holder, SOL, TOKEN);
  assert.ok(pausedIxs.some((ix) => ix.programId.toBase58() === TOKEN && ix.data.length === 1 && ix.data[0] === 9 && ix.keys.map((meta) => meta.pubkey.toBase58()).join() === [wsolOfHolder, S.holder, S.holder].join()), "the unwrap is in the bytes");
  assert.equal(pausedIxs.some((ix) => ix.keys.some((meta) => meta.pubkey.toBase58() === ownAccountOf(S.holder, S.mint, TOKEN_2022))), false);

  /* A fee that takes every unit moved: the pool cannot quote the coin back (the SDK's own refusal) — the coin stays, the rest comes back. */
  const allTaken = await restOf(halfLanded({ mint: mint2022([feeConfig({ maximum: 2n ** 63n, bps: 10_000 })]) }));
  assert.equal(allTaken.ok, true, allTaken.reason);
  assert.deepEqual([allTaken.value.preview.swap.route, allTaken.value.preview.coinKept, allTaken.value.preview.coinFee], ["none", "3524118018", null]);

  /* The swap back as the network would refuse it now (a program its issuer set on transfers after the Zap): the same way out without it. */
  let simulations = 0;
  const refusing = (connection) => {
    const real = connection.simulateTransaction.bind(connection);
    connection.simulateTransaction = async (...args) => {
      simulations += 1;
      const answer = await real(...args);
      return simulations <= 2 ? { ...answer, value: { ...answer.value, err: { InstructionError: [3, { Custom: 1 }] }, logs: ["the coin's program refused the transfer"] } } : answer;
    };
    return connection;
  };
  const base = deps({ extra: halfLanded(), prices: REST_PRICES });
  refusing(base.connections[0]);
  const refused = await reviewZapAction({ action: "zap_rest", venue: "meteora-dlmm", request: { pool: S.pool, owner: S.holder, otherBefore: "1000000000" } }, base);
  assert.equal(refused.ok, true, refused.reason);
  assert.equal(simulations, 3, "the swap is tried, quoted and tried once more, then the way out without it");
  assert.deepEqual([refused.value.preview.swap.route, refused.value.preview.coinKept, refused.value.referenceOut], ["none", "3524118018", null]);
  /* What is sealed is the way out without the swap — its own bytes, never the refused build's. */
  assert.equal(zapOutOf(refused), undefined);
  const sealedTicket = readTicket(refused.value.ticket, open, 50_000).ticket;
  assert.equal(sealedTicket.messages.length, refused.value.transactions.length);

  /* The pool only moved between the quote and the node's run: the swap is quoted again and stands — the coin is not left behind for it. */
  let runs = 0;
  const moved = deps({ extra: halfLanded(), prices: REST_PRICES });
  const realRun = moved.connections[0].simulateTransaction.bind(moved.connections[0]);
  moved.connections[0].simulateTransaction = async (...args) => {
    runs += 1;
    const answer = await realRun(...args);
    return runs === 1 ? { ...answer, value: { ...answer.value, err: { InstructionError: [3, { Custom: 6003 }] }, logs: ["exceeded slippage"] } } : answer;
  };
  const retried = await reviewZapAction({ action: "zap_rest", venue: "meteora-dlmm", request: { pool: S.pool, owner: S.holder, otherBefore: "1000000000" } }, moved);
  assert.equal(retried.ok, true, retried.reason);
  assert.deepEqual([runs, retried.value.preview.swap.route, retried.value.preview.coinKept], [2, "pool", "0"]);
  assert.ok(zapOutOf(retried) && retried.value.referenceOut, "the swap back is in the sealed bytes, held to the reference");

  /* A swap back far under the venue's prices is left out — the SOL does not wait on the coin's price. */
  const underpriced = await restOf(halfLanded(), { prices: { x: solOnX ? S.tokenX.usd : S.tokenX.usd * 1.2, y: solOnX ? S.tokenY.usd * 1.2 : S.tokenY.usd } });
  assert.equal(underpriced.ok, true, underpriced.reason);
  assert.deepEqual([underpriced.value.preview.swap.route, underpriced.value.preview.coinKept], ["none", "3524118018"]);

  /* Nothing but the coin is left, and it cannot be swapped back: then, and only then, the refusal stands. */
  const onlyCoin = await restOf(halfLanded({ wsol: false, ledger: false, mint: mint2022([pausable(true)]) }));
  assert.deepEqual([onlyCoin.ok, onlyCoin.code], [false, "ZAP_NO_ROUTE"]);
  /* Only the wrapped SOL is left (no ledger, nothing brought): the wallet's own plumbing alone is a way out too. */
  const onlySol = await restOf(halfLanded({ brought: 0n, ledger: false }));
  assert.equal(onlySol.ok, true, onlySol.reason);
  assert.deepEqual(programsOf(onlySol).filter((program) => program === ZAP_PROGRAM), []);
});

test("a coin with a program on its transfers: the accounts that program asks for ride with the swap back — unless they reach the wallet", async () => {
  const hookProgram = Keypair.generate().publicKey;
  const asked = Keypair.generate().publicKey;
  /** The hook's own list of extra accounts, as the transfer-hook interface keeps it: one literal account. */
  const validation = (pubkey, isSigner = false) => {
    const data = Buffer.alloc(8 + 4 + 4 + 35);
    data.writeUInt32LE(4 + 35, 8);
    data.writeUInt32LE(1, 12);
    data.writeUInt8(0, 16);
    pubkey.toBuffer().copy(data, 17);
    data.writeUInt8(isSigner ? 1 : 0, 49);
    data.writeUInt8(1, 50);
    return rpcAccount({ owner: hookProgram, data });
  };
  const list = getExtraAccountMetaAddress(new PublicKey(S.mint), hookProgram).toBase58();
  const hooked = mint2022([hookOf(hookProgram), feeConfig({ maximum: 10n ** 15n, bps: 300 })]);

  const reviewed = await restOf(halfLanded({ mint: hooked, more: { [list]: validation(asked) } }));
  assert.equal(reviewed.ok, true, reviewed.reason);
  assert.equal(reviewed.value.preview.coinKept, "0");
  const out = zapOutOf(reviewed);
  const inner = out.keys.slice(2).map((meta) => meta.pubkey.toBase58());
  assert.deepEqual(inner.slice(16, 19), [asked.toBase58(), hookProgram.toBase58(), list], "after the pool's own sixteen: the hook's account, its program, its list — before the bin arrays");
  assert.ok(inner.length > 19, "the bin arrays follow");
  /* The inner swap's bytes name them to the pool as the hook's of the coin's side: one slice, three accounts. */
  const payload = Buffer.from(out.data).subarray(31);
  assert.deepEqual([payload.readUInt32LE(24), payload.readUInt8(28), payload.readUInt8(29)], [1, solOnX ? 1 : 0, 3]);

  /* A list that names the wallet itself, or asks for a signer: no swap is built through it — the coin stays, the rest comes back. */
  for (const reaching of [validation(new PublicKey(S.holder)), validation(asked, true)]) {
    const kept = await restOf(halfLanded({ mint: hooked, more: { [list]: reaching } }));
    assert.equal(kept.ok, true, kept.reason);
    assert.deepEqual([kept.value.preview.swap.route, kept.value.preview.coinKept], ["none", "3524118018"]);
    assert.equal(zapOutOf(kept), undefined);
  }
});

test("the Review's rules: nothing past a swap's own sixteen accounts is the wallet or a signer", () => {
  const owner = Keypair.generate();
  const address = owner.publicKey.toBase58();
  const meta = (pubkey, isSigner = false, isWritable = true) => ({ pubkey: typeof pubkey === "string" ? new PublicKey(pubkey) : pubkey, isSigner, isWritable });
  const filler = (n) => Array.from({ length: n }, () => meta(Keypair.generate().publicKey));
  const own = ownAccountOf(address, S.mint, TOKEN_2022);
  const wsol = ownAccountOf(address, SOL, TOKEN);
  const ctx = { owner: address, pool: S.pool, mintX: SOL, mintY: S.mint, programX: TOKEN, programY: TOKEN_2022, action: "zap_rest", position: null, fee: null, swap: { maxIn: 5_000_000n, floor: 40_000_000n } };
  const inner = (tail) => {
    const data = Buffer.alloc(28);
    DLMM_SWAP2.copy(data, 0);
    data.writeBigUInt64LE(40_000_000n, 16);
    return { data, keys: [meta(S.pool), ...filler(3), meta(own), meta(wsol), meta(SOL, false, false), meta(S.mint, false, false), ...filler(1), meta(DLMM_PROGRAM, false, false), meta(owner.publicKey, true, false), meta(TOKEN, false, false), meta(TOKEN_2022, false, false), ...filler(3), ...tail] };
  };
  const zapOut = (tail) => {
    const swap = inner(tail);
    const params = Buffer.alloc(23);
    params.writeUInt8(100, 0);
    params.writeBigUInt64LE(5_000_000n, 11);
    params.writeUInt32LE(swap.data.length, 19);
    return new TransactionInstruction({ programId: new PublicKey(ZAP_PROGRAM), keys: [meta(own), meta(DLMM_PROGRAM, false, false), ...swap.keys], data: Buffer.concat([ZAP_IX.zapOut, params, swap.data]) });
  };
  assert.deepEqual(zapCallsOnly([zapOut(filler(4))], address, ctx), { ok: true, zapCalls: 1, swaps: 1 });
  for (const tail of [[meta(owner.publicKey, false, true)], [meta(owner.publicKey, true, true)], [meta(Keypair.generate().publicKey, true, false)]]) {
    const refused = zapCallsOnly([zapOut([...filler(1), ...tail])], address, ctx);
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /hands the wallet to an account outside the pool's own/u);
  }
  /* The same at the top level, where the deposit's own swap stands. */
  const top = (tail) => new TransactionInstruction({ programId: new PublicKey(DLMM_PROGRAM), keys: inner(tail).keys, data: (() => { const data = inner([]).data; data.writeBigUInt64LE(1n, 8); return data; })() });
  const inCtx = { ...ctx, action: "zap_in", swap: { maxIn: 5_000_000n, floor: 40_000_000n } };
  assert.equal(zapCallsOnly([top(filler(3))], address, inCtx).ok, true);
  assert.match(zapCallsOnly([top([meta(owner.publicKey, false, true)])], address, inCtx).reason, /hands the wallet/u);
});

test("new money into a pool that takes none is refused; a way out of it is not — and a fee that leaves nothing is said as that", async () => {
  /* The pool's own switch (its status byte): no deposit, whichever program keeps its coin. */
  const pool = onTape(S.pool);
  const off = Buffer.from(pool.data[0], "base64");
  off.writeUInt8(1, 82);
  const disabled = { [S.pool]: { ...pool, data: [off.toString("base64"), "base64"] } };
  const refused = await reviewIn({ extra: disabled });
  assert.deepEqual([refused.ok, refused.code], [false, "POOL_DISABLED"]);
  const out = await restOf({ ...halfLanded({ brought: 0n }), ...disabled });
  assert.equal(out.ok, true, out.reason);

  /* A coin whose fee takes every unit moved: nothing would reach the position — refused in words, never built. */
  const all = await reviewIn({ extra: { [S.mint]: rpcAccount({ owner: TOKEN_2022, data: mint2022([feeConfig({ maximum: 2n ** 63n, bps: 10_000 })]) }) } });
  assert.deepEqual([all.ok, all.status, all.code], [false, 409, "COIN_FEE"]);
});

test("a rate set to begin with the very next epoch: what arrives is counted by whichever takes more of the very amount — the reference by the one in force", () => {
  const rising = unpacked(mint2022([feeConfig({ epoch: 0, maximum: 1_000, bps: 100 }, { epoch: 901, maximum: 9_000, bps: 500 })]));
  const eve = coinFeeOf(rising, TOKEN_2022, 900);
  assert.deepEqual(eve, { mint: S.mint, bps: 100, maximum: "1000", next: { bps: 500, maximum: "9000" } }, "the rate in force, and the one that begins with the next epoch");
  assert.deepEqual(coinFeeOf(rising, TOKEN_2022, 899), { mint: S.mint, bps: 100, maximum: "1000", next: null }, "two epochs before, only the rate in force");
  assert.deepEqual([feeOn(10_000n, eve), feeAtMost(10_000n, eve), afterFee(10_000n, eve)], [100n, 500n, 9_500n], "the reference counts 1 %, what is said to arrive counts 5 %");
  /* A rate and its ceiling are compared by what they take: a higher rate under a low ceiling may take less than the one in force. */
  const capped = coinFeeOf(unpacked(mint2022([feeConfig({ epoch: 0, maximum: 10n ** 12n, bps: 100 }, { epoch: 901, maximum: 100, bps: 200 })])), TOKEN_2022, 900);
  assert.deepEqual([feeOn(10n ** 9n, capped), feeAtMost(10n ** 9n, capped)], [10n ** 7n, 10n ** 7n], "never less than the fee in force");
  const uncapped = coinFeeOf(unpacked(mint2022([feeConfig({ epoch: 0, maximum: 100, bps: 500 }, { epoch: 901, maximum: 10n ** 12n, bps: 100 })])), TOKEN_2022, 900);
  assert.deepEqual([feeOn(10n ** 9n, uncapped), feeAtMost(10n ** 9n, uncapped)], [100n, 10n ** 7n], "a lower rate with no ceiling takes more of a large amount");
  /* A fee that is nothing now and begins tomorrow is still a coin with a fee; one that is nothing either way is none. */
  const tomorrow = coinFeeOf(unpacked(mint2022([feeConfig({ epoch: 0, maximum: 0, bps: 0 }, { epoch: 901, maximum: 10n ** 12n, bps: 300 })])), TOKEN_2022, 900);
  assert.deepEqual([tomorrow.bps, tomorrow.next.bps, feeOn(1_000n, tomorrow), feeAtMost(1_000n, tomorrow)], [0, 300, 0n, 30n]);
  const falling = coinFeeOf(unpacked(mint2022([feeConfig({ epoch: 0, maximum: 1_000, bps: 500 }, { epoch: 901, maximum: 1_000, bps: 100 })])), TOKEN_2022, 900);
  assert.equal(feeAtMost(1_000n, falling), 50n, "a rate about to fall is still the one that is taken now");
});

test("on mainnet's bytes: the fees taken from a position in a Token-2022 pool are said after the coin's fee", async () => {
  const connection = tapeConnection(TAPE, { pool: S.pool, active: S.active });
  const venue = createDlmmVenue({ connection, sdk: dlmmSdkFromCommonJs(DLMM_CJS), actionsOpen: true, now: () => S.now });
  const held = await venue.position(S.position);
  const fee = coinFeeOf(unpacked(), TOKEN_2022, S.epoch);
  const claim = await venue.previewClaim({ position: S.position, owner: S.positionOwner });
  const [coinFees, solFees] = solOnX ? [held.unclaimedFees.y, held.unclaimedFees.x] : [held.unclaimedFees.x, held.unclaimedFees.y];
  const [coinOut, solOut] = solOnX ? [claim.claimed.y, claim.claimed.x] : [claim.claimed.x, claim.claimed.y];
  assert.equal(coinOut.units, afterFee(BigInt(coinFees.units), fee).toString());
  assert.equal(solOut.units, solFees.units);
  assert.ok(claim.notices.includes("transfer_fee"));
});
