import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Keypair, PublicKey, SendTransactionError, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { budgetFor, tradeBytes } from "../pm-amm/build.ts";
import { decodeMarket } from "../pm-amm/market.ts";
import { checkPredictionTransaction, checkRecordedTransaction, decodeCreateOrder, marketHashOf, marketResultAccount, orderAccount, ownTokenAccount, positionAccount, priceBound } from "./jupiter/check.ts";
import { CREATE_ORDER_TAG, FEE_CEILING_BPS, JUPITER_PREDICTION_COSIGNER, JUPITER_PREDICTION_PROGRAM, JUPITER_PREDICTION_VAULT, JUPITER_SELL_FLOOR_BPS, JUPUSD_MINT, MIN_OUT_TOLERANCE_BPS, PAY_MINTS, USDC_MINT } from "./jupiter/constants.ts";
import { buildRefusalOf, eventOf, eventsOf, positionMarketHash, positionsOf, yesProbability } from "./jupiter/map.ts";
import { jupiterShelf, setJupiterFetch } from "./jupiter/provider.server.ts";
import { setShelfConnection } from "./chain.server.ts";
import { judgeEffects, tokenAmountOf, tokenHolderOf } from "./effects.ts";
import { BUY_SIMULATIONS_A_MINUTE, buyAllowed, intentOf } from "./http.server.ts";
import { shelfImageSrc, shelfImageUrl } from "./images.ts";
import { pmAmmAccept } from "./pm-amm-signed.server.ts";
import { SHELF_PROVIDERS, providerOf, shelfActionOpen, shelfTradingOpen } from "./providers.server.ts";
import { sendAnswer, sendRefusal, ticketAnswer } from "./routes.server.ts";
import { acceptSigned, openSeal, sealTicket } from "./signed.server.ts";
import { fromWalletProvider, walletNote, walletNoteOf, walletPositionId } from "./wallet-provider.ts";

/* The «Predictions» shelf's providers: Jupiter's bytes held to what the person asked before any wallet sees them, on
   real mainnet transactions of Jupiter's prediction program (read 01.12.2026); what a simulation moves judged;
   Jupiter's answers in the shelf's views; the stop that holds a new buy and never an exit; and the seal that lets only
   the ticket's own bytes be sent, once. */

const read = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`./jupiter/fixtures/${name}`, import.meta.url)), "utf8"));
const CHAIN = read("mainnet-transactions.json").transactions;
const API = read("api.json");
const show = (value) => JSON.stringify(value, (_, x) => (typeof x === "bigint" ? x.toString() : x));

/** What the fill of the recorded $5 buy then paid as its fee, micro-USD (its `FillBuyOrder2` on mainnet: vault − base). */
const BUY_FEE = 106_100n;

/** The markets of the recorded transactions, by Jupiter's own ids: the ids whose hashes are the ones in the bytes. */
const MARKET_OF = { buy: "POLY-7480532-1", sell: "POLY-7467179-0", swapbuy: "POLY-7319908" };

/** A real transaction of the chain, unsigned again, with what it does read from its own bytes — its market by its hash. */
function real(kind) {
  const fx = CHAIN[kind];
  const tx = VersionedTransaction.deserialize(Buffer.from(fx.wire, "base64"));
  const keys = [...tx.message.staticAccountKeys.map((k) => k.toBase58()), ...fx.loaded.writable, ...fx.loaded.readonly];
  const ix = tx.message.compiledInstructions.find((i) => keys[i.programIdIndex] === JUPITER_PREDICTION_PROGRAM);
  const accounts = ix.accountKeyIndexes.map((i) => keys[i]);
  const unsigned = Buffer.from(new VersionedTransaction(tx.message).serialize()).toString("base64");
  const order = decodeCreateOrder(ix.data);
  const expect = order
    ? { kind: "order", owner: keys[0], marketHash: order.marketHash, isBuy: order.isBuy, isYes: order.isYes, payMint: accounts[8], depositRaw: order.deposit, contractsMicro: order.isBuy ? null : order.contracts, priceBound: order.price, feeMicroUsd: order.isBuy ? BUY_FEE : 0n }
    : { kind: "claim", owner: keys[0], position: accounts[2] };
  return { tx, unsigned, loaded: fx.loaded, order, accounts, expect, data: Buffer.from(ix.data) };
}

/** `CreateOrder2`'s data, written again with some of its fields changed. */
function orderData(from, change) {
  const o = { ...decodeCreateOrder(from), ...change };
  const text = (value) => Buffer.concat([Buffer.from(Uint32Array.of(value.length).buffer), Buffer.from(value)]);
  const u64 = (value) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(value);
    return b;
  };
  return Buffer.concat([from.subarray(0, 8), text(o.orderId), text(o.marketHash), Buffer.from([o.isYes ? 1 : 0, o.isBuy ? 1 : 0]), u64(o.contracts), u64(o.price), u64(o.deposit), from.subarray(from.length - 3)]);
}

/**
 * The recorded buy built again as an answer might build it: the order's fields and accounts changed (`change`,
 * `accounts` by their place in the instruction), every key in the message itself. With `marketId`, it is the same buy
 * on that market: the market's hash, its result account and the person's position there.
 */
function rebuilt({ marketId = null, change = {}, accounts = {} } = {}) {
  const buy = real("buy");
  const owner = buy.expect.owner;
  const lookup = buy.tx.message.addressTableLookups[0];
  const addresses = [];
  lookup.writableIndexes.forEach((at, i) => (addresses[at] = new PublicKey(buy.loaded.writable[i])));
  lookup.readonlyIndexes.forEach((at, i) => (addresses[at] = new PublicKey(buy.loaded.readonly[i])));
  for (let i = 0; i < addresses.length; i += 1) addresses[i] ??= Keypair.generate().publicKey;
  const message = TransactionMessage.decompile(buy.tx.message, { addressLookupTableAccounts: [{ key: lookup.accountKey, state: { addresses }, isActive: () => true }] });
  const ix = message.instructions.find((i) => i.programId.toBase58() === JUPITER_PREDICTION_PROGRAM);
  const hash = marketId === null ? buy.order.marketHash : marketHashOf(marketId);
  const fields = { marketHash: hash, ...change };
  const places = marketId === null ? accounts : { 4: positionAccount(hash, owner, buy.order.isYes), 6: marketResultAccount(hash), ...accounts };
  ix.data = orderData(buy.data, fields);
  for (const [at, key] of Object.entries(places)) ix.keys[Number(at)].pubkey = new PublicKey(key);
  const wire = Buffer.from(new VersionedTransaction(message.compileToV0Message()).serialize()).toString("base64");
  const expect = { kind: "order", owner, marketId: marketId ?? "", isBuy: true, isYes: buy.order.isYes, payMint: buy.expect.payMint, depositRaw: buy.order.deposit, contractsMicro: null, priceBound: buy.order.price, feeMicroUsd: BUY_FEE };
  return { wire, loaded: { writable: [], readonly: [] }, expect, buy };
}

test("a real buy, sell and claim of Jupiter's prediction program pass the byte check, with what they do read from the bytes", () => {
  const buy = real("buy");
  assert.equal(buy.order.isBuy, true);
  assert.equal(buy.order.deposit, 5_000_000n, "a $5 buy");
  assert.equal(buy.order.marketHash.length, 32);
  const okBuy = checkRecordedTransaction(buy.unsigned, buy.loaded, buy.expect);
  assert.equal(okBuy.ok, true, show(okBuy));
  assert.equal(okBuy.decoded.contractsMicro, buy.order.contracts);
  assert.equal(okBuy.decoded.limitMicroUsd, buy.order.price);
  assert.deepEqual([okBuy.decoded.position, okBuy.decoded.order, okBuy.decoded.escrow], [buy.accounts[4], buy.accounts[5], buy.accounts[9]], "the order's accounts are read from the bytes");

  const sell = real("sell");
  assert.equal(sell.order.isBuy, false);
  assert.equal(sell.order.deposit, 0n, "a sell deposits nothing");
  assert.equal(checkRecordedTransaction(sell.unsigned, sell.loaded, sell.expect).ok, true);

  const claim = real("claim");
  assert.equal(claim.order, null);
  const okClaim = checkRecordedTransaction(claim.unsigned, claim.loaded, claim.expect);
  assert.equal(okClaim.ok, true, show(okClaim));
  assert.ok(PAY_MINTS[okClaim.decoded.payMint], "the payout lands in the person's account of a pay coin");
});

test("the program's own accounts are worked out, never taken from an answer: a market's hash, its result account, a position, an order", () => {
  // Jupiter's own answers name a market by its id and by its hash: the hash is the one the id gives.
  for (const p of API.positions.data) assert.equal(marketHashOf(p.marketId), p.marketIdHash, p.marketId);
  assert.notEqual(marketHashOf("POLY-7350058"), marketHashOf("POLY-7350055"));
  // On real transactions the accounts are the ones the hash, the person, the side and the order's id give.
  for (const kind of ["buy", "sell", "swapbuy"]) {
    const { order, accounts } = real(kind);
    assert.equal(marketResultAccount(order.marketHash), accounts[6], `${kind}: the market's result account`);
    assert.equal(positionAccount(order.marketHash, accounts[0], order.isYes), accounts[4], `${kind}: the person's position`);
    assert.equal(orderAccount(accounts[0], order.orderId), accounts[5], `${kind}: the order`);
    assert.equal(ownTokenAccount(accounts[5], accounts[8]), accounts[9], `${kind}: the order's escrow`);
  }
  // Each recorded order's hash is the one its market's own id gives — ids of both shapes Jupiter lists.
  for (const [kind, id] of Object.entries(MARKET_OF)) assert.equal(marketHashOf(id), real(kind).order.marketHash, `${kind}: ${id}`);
  const owner = real("buy").expect.owner;
  assert.notEqual(positionAccount(marketHashOf("POLY-1"), owner, true), positionAccount(marketHashOf("POLY-1"), owner, false), "«Yes» and «No» are two positions");
});

test("a buy is bound to the market the person chose: bytes for another market, or with no market hash to read, are refused", () => {
  // The recorded buy, byte for byte as mainnet has it, held to its own market by the market's id — and to no other.
  const recorded = real("buy");
  const asked = { kind: "order", owner: recorded.expect.owner, marketId: MARKET_OF.buy, isBuy: true, isYes: recorded.order.isYes, payMint: recorded.accounts[8], depositRaw: recorded.order.deposit, contractsMicro: null, priceBound: recorded.order.price, feeMicroUsd: BUY_FEE };
  const own = checkPredictionTransaction(recorded.unsigned, recorded.loaded, asked);
  assert.equal(own.ok, true, show(own));
  for (const marketId of ["POLY-7480532-0", "POLY-7480532", "POLY-7480533-1", MARKET_OF.sell, ""]) {
    const other = checkPredictionTransaction(recorded.unsigned, recorded.loaded, { ...asked, marketId });
    assert.deepEqual([other.ok, other.reason], [false, "MARKET"], `asked for «${marketId}»`);
  }
  // The recorded sell under its own market's id, with no holding read: the id alone holds it too.
  const sold = real("sell");
  const sellAsked = { kind: "order", owner: sold.expect.owner, marketId: MARKET_OF.sell, isBuy: false, isYes: sold.order.isYes, payMint: sold.accounts[8], depositRaw: 0n, contractsMicro: sold.order.contracts, priceBound: sold.order.price, feeMicroUsd: 0n };
  assert.equal(checkPredictionTransaction(sold.unsigned, sold.loaded, sellAsked).ok, true);
  assert.equal(checkPredictionTransaction(sold.unsigned, sold.loaded, { ...sellAsked, marketId: MARKET_OF.buy }).reason, "MARKET");

  const A = "POLY-7350058";
  const B = "POLY-7350055";
  const forA = rebuilt({ marketId: A });
  const ok = checkPredictionTransaction(forA.wire, forA.loaded, { ...forA.expect, marketId: A });
  assert.equal(ok.ok, true, show(ok));

  // The answer built market B; the person asked for market A.
  const forB = rebuilt({ marketId: B });
  const other = checkPredictionTransaction(forB.wire, forB.loaded, { ...forB.expect, marketId: A });
  assert.deepEqual([other.ok, other.reason], [false, "MARKET"], show(other));
  // The same bytes with nothing said of the market by the answer change nothing: the answer is not asked.
  assert.equal(checkPredictionTransaction(forB.wire, forB.loaded, { ...forB.expect, marketId: A, marketHash: null }).reason, "MARKET");

  // No hash to read in the bytes: refused, never skipped.
  for (const marketHash of ["", "0".repeat(31), "Z".repeat(32), marketHashOf(A).toUpperCase()]) {
    const none = rebuilt({ marketId: A, change: { marketHash } });
    assert.equal(checkPredictionTransaction(none.wire, none.loaded, { ...none.expect, marketId: A }).reason, "MARKET", `hash «${marketHash}»`);
  }
  // Market A's hash in the instruction, market B's accounts beside it.
  const mixed = rebuilt({ marketId: A, accounts: { 6: marketResultAccount(marketHashOf(B)) } });
  assert.equal(checkPredictionTransaction(mixed.wire, mixed.loaded, { ...mixed.expect, marketId: A }).reason, "MARKET");
  const elsewhere = rebuilt({ marketId: A, accounts: { 4: positionAccount(marketHashOf(B), forA.expect.owner, true) } });
  assert.equal(checkPredictionTransaction(elsewhere.wire, elsewhere.loaded, { ...elsewhere.expect, marketId: A }).reason, "ACCOUNTS", "a position of another market");
  // The recorded path is held to its hash the same way.
  const buy = real("buy");
  assert.equal(checkRecordedTransaction(buy.unsigned, buy.loaded, { ...buy.expect, marketHash: marketHashOf(A) }).reason, "MARKET");
});

test("a buy gives no fewer contracts than its deposit pays for: the fee is bounded, and contracts at the limit with the fee cover the deposit", () => {
  const A = "POLY-7350058";
  const honest = rebuilt({ marketId: A });
  const check = (built, expect = {}) => checkPredictionTransaction(built.wire, built.loaded, { ...built.expect, marketId: A, ...expect });
  // The recorded order: 5.69 contracts at no more than $0.86 for $5 — $4.8934 at the limit, and the fill's fee of $0.1061.
  const { contracts, price, deposit } = honest.buy.order;
  assert.deepEqual([contracts, price, deposit], [5_690_000n, 860_000n, 5_000_000n]);
  assert.equal(check(honest).ok, true);
  assert.ok((contracts * price) / 1_000_000n + BUY_FEE >= (deposit * (10_000n - MIN_OUT_TOLERANCE_BPS)) / 10_000n);
  assert.equal(check(honest, { feeMicroUsd: 100_000n }).ok, true, "a fee estimated a little under");

  // The full deposit for almost nothing.
  const nothing = rebuilt({ marketId: A, change: { contracts: 1n } });
  assert.deepEqual([check(nothing).ok, check(nothing).reason], [false, "AMOUNT"]);
  // …and a fee claimed to explain it.
  assert.equal(check(nothing, { feeMicroUsd: 4_999_999n }).reason, "FEE");
  assert.equal(check(honest, { feeMicroUsd: (deposit * FEE_CEILING_BPS) / 10_000n + 1n }).reason, "FEE", "a fee beyond a tenth of the deposit is no market's");
  assert.equal(check(honest, { feeMicroUsd: -1n }).reason, "FEE");
  // A tenth fewer contracts than the deposit pays for.
  const fewer = rebuilt({ marketId: A, change: { contracts: (contracts * 9n) / 10n } });
  assert.equal(check(fewer).reason, "AMOUNT");
  // No fee shown: the contracts alone must cover the deposit, and these do not.
  assert.equal(check(honest, { feeMicroUsd: 0n }).reason, "AMOUNT");
  // More contracts than the deposit can pay at the limit.
  const beyond = rebuilt({ marketId: A, change: { contracts: contracts * 2n } });
  assert.equal(check(beyond).reason, "AMOUNT");
  // A limit worse than the price the person saw plus their slippage: the price shown $0.82, slippage 3 % — at most $0.8446.
  assert.equal(check(honest, { priceBound: priceBound(820_000, 300, true) }).reason, "PRICE");
  assert.equal(check(honest, { priceBound: priceBound(820_000, 500, true) }).ok, true, "$0.86 is within 5 % of $0.82");
});

test("a sell is of the holding the server read for this wallet, at no less than Jupiter's own floor: a way out never hangs on a hash worked out here", () => {
  const sell = real("sell");
  const base = { kind: "order", owner: sell.expect.owner, marketId: "POLY-1", isBuy: false, isYes: sell.order.isYes, payMint: sell.accounts[8], depositRaw: 0n, contractsMicro: sell.order.contracts, priceBound: sell.order.price, feeMicroUsd: 0n };
  const held = { position: sell.accounts[4], marketHash: sell.order.marketHash };
  const check = (expect) => checkPredictionTransaction(sell.unsigned, sell.loaded, expect);
  assert.equal(check({ ...base, held }).ok, true, show(check({ ...base, held })));
  // The holding's own account and market are what the bytes must name.
  assert.equal(check({ ...base, held: { ...held, position: Keypair.generate().publicKey.toBase58() } }).reason, "ACCOUNTS");
  assert.equal(check({ ...base, held: { ...held, marketHash: marketHashOf("POLY-1") } }).reason, "MARKET");
  // With no holding read, the market's id holds it — and this recorded market is not POLY-1.
  assert.equal(check(base).reason, "MARKET");
  // Jupiter's own answer names each position's market by its hash.
  for (const p of API.positions.data) assert.equal(positionMarketHash(API.positions, p.pubkey), p.marketIdHash);
  assert.equal(positionMarketHash(API.positions, sell.accounts[4]), null);
  assert.equal(positionMarketHash({ data: [{ pubkey: "P", marketIdHash: "not-a-hash" }] }, "P"), null);
  // A buy never reads a holding: its market is the one the person chose, by its id.
  const A = "POLY-7350058";
  const B = "POLY-7350055";
  const forB = rebuilt({ marketId: B });
  const lent = { position: positionAccount(marketHashOf(B), forB.expect.owner, true), marketHash: marketHashOf(B) };
  assert.equal(checkPredictionTransaction(forB.wire, forB.loaded, { ...forB.expect, marketId: A, held: lent }).reason, "MARKET");

  // The floor: Jupiter builds every sell a quarter under the price selling fetches (real sells on mainnet: a floor of
  // $0.33 filled at $0.43, $0.18 at $0.24, $0.57 at $0.75, $0.36 at $0.47). Held to 5 %, each of them would be refused.
  for (const [floor, fetched] of [[330_000n, 430_000], [180_000n, 240_000], [570_000n, 750_000], [360_000n, 470_000]]) {
    assert.ok(floor >= priceBound(fetched, Math.max(500, JUPITER_SELL_FLOOR_BPS), false), `${floor} at ${fetched}`);
    assert.ok(floor < priceBound(fetched, 500, false), "the person's 5 % alone would refuse an honest sell");
  }
  assert.equal(priceBound(460_000, Math.max(3_000, JUPITER_SELL_FLOOR_BPS), false), 322_000n, "a wider slippage of the person's own is theirs to set");
});

test("the byte check refuses anything else: another payer, side, amount, price, escrow, position or a program it does not know", () => {
  const buy = real("buy");
  const refuse = (expect, reason) => {
    const got = checkRecordedTransaction(buy.unsigned, buy.loaded, { ...buy.expect, ...expect });
    assert.equal(got.ok, false, `${reason}: ${show(expect)}`);
    assert.equal(got.reason, reason);
  };
  refuse({ owner: Keypair.generate().publicKey.toBase58() }, "PAYER");
  refuse({ isYes: !buy.expect.isYes }, "SIDE");
  refuse({ isBuy: false, depositRaw: 0n, contractsMicro: buy.order.contracts }, "SIDE");
  refuse({ depositRaw: buy.expect.depositRaw - 1n }, "AMOUNT");
  refuse({ priceBound: buy.expect.priceBound - 1n }, "PRICE");
  refuse({ marketHash: "0".repeat(32) }, "MARKET");
  refuse({ payMint: buy.expect.payMint === USDC_MINT ? JUPUSD_MINT : USDC_MINT }, "MINT");
  // Bytes that name another escrow, another position or another order account than the ones the person's order has.
  const stranger = Keypair.generate().publicKey.toBase58();
  for (const [place, key] of [[9, ownTokenAccount(buy.expect.owner, buy.expect.payMint)], [4, stranger], [5, stranger]]) {
    const moved = rebuilt({ accounts: { [place]: key } });
    assert.equal(checkRecordedTransaction(moved.wire, moved.loaded, buy.expect).reason, "ACCOUNTS", `account ${place}`);
  }
  // The other side written in the instruction, with that side's position beside it.
  const flipped = rebuilt({ change: { isYes: !buy.order.isYes }, accounts: { 4: positionAccount(buy.order.marketHash, buy.expect.owner, !buy.order.isYes) } });
  assert.equal(checkRecordedTransaction(flipped.wire, flipped.loaded, buy.expect).reason, "SIDE");
  // The asked side in the instruction, the other side's position beside it.
  const crossed = rebuilt({ accounts: { 4: positionAccount(buy.order.marketHash, buy.expect.owner, !buy.order.isYes) } });
  assert.equal(checkRecordedTransaction(crossed.wire, crossed.loaded, buy.expect).reason, "ACCOUNTS", "the position is the asked side's");

  const sell = real("sell");
  const fewer = checkRecordedTransaction(sell.unsigned, sell.loaded, { ...sell.expect, contractsMicro: sell.order.contracts + 1n });
  assert.equal(fewer.reason, "AMOUNT", "a sell names exactly the contracts held");
  assert.equal(checkRecordedTransaction(sell.unsigned, sell.loaded, { ...sell.expect, priceBound: sell.order.price + 1n }).reason, "PRICE", "a sell takes at least the person's bound");

  const claim = real("claim");
  assert.equal(checkRecordedTransaction(claim.unsigned, claim.loaded, { ...claim.expect, position: Keypair.generate().publicKey.toBase58() }).reason, "ACCOUNTS");
  assert.equal(checkRecordedTransaction(buy.unsigned, buy.loaded, claim.expect).ok, false, "an order is no claim");

  // A buy that first swaps another coin through a router: a program the check does not know.
  const swap = real("swapbuy");
  assert.equal(checkRecordedTransaction(swap.unsigned, swap.loaded, swap.expect).reason, "PROGRAM");
  assert.equal(checkRecordedTransaction(buy.unsigned.slice(0, 40), buy.loaded, buy.expect).reason, "UNREADABLE");
});

test("the byte check refuses a transaction that adds a transfer of the person’s money", () => {
  const buy = real("buy");
  const owner = new PublicKey(buy.expect.owner);
  // The table as the chain holds it, as far as this message reads it.
  const lookup = buy.tx.message.addressTableLookups[0];
  const addresses = [];
  lookup.writableIndexes.forEach((at, i) => (addresses[at] = new PublicKey(buy.loaded.writable[i])));
  lookup.readonlyIndexes.forEach((at, i) => (addresses[at] = new PublicKey(buy.loaded.readonly[i])));
  for (let i = 0; i < addresses.length; i += 1) addresses[i] ??= Keypair.generate().publicKey;
  const message = TransactionMessage.decompile(buy.tx.message, { addressLookupTableAccounts: [{ key: lookup.accountKey, state: { addresses }, isActive: () => true }] });
  message.instructions.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
  const tampered = new VersionedTransaction(message.compileToV0Message());
  const wire = Buffer.from(tampered.serialize()).toString("base64");
  const got = checkRecordedTransaction(wire, { writable: [], readonly: [] }, buy.expect);
  assert.equal(got.ok, false);
  assert.equal(got.reason, "PROGRAM");
});

test("the slippage the person sets bounds the price: a buy pays at most, a sell takes at least", () => {
  assert.equal(priceBound(500_000, 500, true), 525_000n);
  assert.equal(priceBound(500_000, 500, false), 475_000n);
  assert.equal(priceBound(860_000, 0, true), 860_000n);
  assert.equal(priceBound(10, 10_000, false), 0n);
  assert.equal(CREATE_ORDER_TAG.length, 16);
  for (const key of [JUPITER_PREDICTION_PROGRAM, JUPITER_PREDICTION_COSIGNER, JUPITER_PREDICTION_VAULT]) assert.doesNotThrow(() => new PublicKey(key));
});

/** A token account's raw data: who owns it, what it holds, and who — if anybody — may spend how much of it. */
function tokenAccount(owner, amount, delegate = null, delegated = 0n) {
  const data = Buffer.alloc(165);
  new PublicKey(USDC_MINT).toBuffer().copy(data, 0);
  new PublicKey(owner).toBuffer().copy(data, 32);
  data.writeBigUInt64LE(amount, 64);
  if (delegate) {
    data.writeUInt32LE(1, 72);
    new PublicKey(delegate).toBuffer().copy(data, 76);
    data.writeBigUInt64LE(delegated, 121);
  }
  return data;
}

test("what a simulation moved is judged: a buy takes exactly the amount into the order's escrow; a sell and a claim take nothing", () => {
  const person = Keypair.generate().publicKey;
  const owner = person.toBuffer().toString("hex");
  const mine = tokenHolderOf(tokenAccount(person, 0n));
  assert.deepEqual(mine, { owner, delegate: null, delegated: 0n });
  const before = { sol: 100_000_000n, pay: 10_000_000n, escrow: null, holder: mine };
  const ceiling = { action: "buy", owner, depositRaw: 5_000_000n, solCeiling: 8_310_000n };
  const after = (sol, pay, escrow, holder = mine) => ({ sol, pay, escrow, holder });
  assert.deepEqual(judgeEffects(before, after(94_000_000n, 5_000_000n, 5_000_000n), ceiling), { ok: true, payDelta: -5_000_000n, solDelta: -6_000_000n });
  assert.equal(judgeEffects(before, after(94_000_000n, 4_999_999n, 5_000_001n), ceiling).reason, "PAY");
  assert.equal(judgeEffects(before, after(94_000_000n, 5_000_000n, 4_000_000n), ceiling).reason, "ESCROW");
  assert.equal(judgeEffects(before, after(90_000_000n, 5_000_000n, 5_000_000n), ceiling).reason, "SOL");
  assert.equal(judgeEffects(before, after(null, 5_000_000n, 5_000_000n), ceiling).reason, "UNREAD");
  const exit = { action: "claim", owner, depositRaw: 0n, solCeiling: 8_310_000n };
  assert.deepEqual(judgeEffects(before, after(97_955_720n, 23_600_000n, null), exit), { ok: true, payDelta: 13_600_000n, solDelta: -2_044_280n });
  assert.equal(judgeEffects(before, after(99_000_000n, 9_000_000n, null), { ...exit, action: "sell" }).reason, "PAY");
  const account = Buffer.alloc(165);
  account.writeBigUInt64LE(42n, 64);
  assert.equal(tokenAmountOf(account), 42n);
  assert.equal(tokenAmountOf(Buffer.alloc(10)), null);
  assert.equal(tokenHolderOf(Buffer.alloc(72)), null, "a token account is read whole or not at all");
});

test("after the simulation the person's account is still the person's own: the same owner, and nobody new with leave to spend", () => {
  const person = Keypair.generate().publicKey;
  const stranger = Keypair.generate().publicKey;
  const owner = person.toBuffer().toString("hex");
  const holder = (...account) => tokenHolderOf(tokenAccount(...account));
  const buy = { action: "buy", owner, depositRaw: 5_000_000n, solCeiling: 8_310_000n };
  const run = (was, now, expect = buy) => judgeEffects({ sol: 100_000_000n, pay: 10_000_000n, escrow: null, holder: was }, { sol: 94_000_000n, pay: 5_000_000n, escrow: 5_000_000n, holder: now }, expect);
  const own = holder(person, 0n);
  assert.equal(run(own, own).ok, true);
  // The account handed to another owner by the trade.
  assert.equal(run(own, holder(stranger, 0n)).reason, "HOLDER");
  // Somebody given leave to spend from it by the trade.
  assert.equal(run(own, holder(person, 0n, stranger, 1n)).reason, "HOLDER");
  // Leave the person gave before the trade, unchanged or used up, is the person's own business.
  const lent = holder(person, 0n, stranger, 7_000_000n);
  assert.equal(run(lent, lent).ok, true);
  assert.equal(run(lent, holder(person, 0n, stranger, 2_000_000n)).ok, true);
  assert.equal(run(lent, holder(person, 0n, stranger, 7_000_001n)).reason, "HOLDER", "more leave than before");
  assert.equal(run(lent, holder(person, 0n, Keypair.generate().publicKey, 1n)).reason, "HOLDER", "leave moved to another");
  // A buy pays from the account: an account that cannot be read after it is not judged as fine.
  assert.equal(run(own, null).reason, "UNREAD");
  // A claim into an account that is not there yet: nothing to hold, nothing to judge.
  const claim = { action: "claim", owner, depositRaw: 0n, solCeiling: 8_310_000n };
  assert.equal(judgeEffects({ sol: 1n, pay: null, escrow: null, holder: null }, { sol: 1n, pay: null, escrow: null, holder: null }, claim).ok, true);
  assert.equal(judgeEffects({ sol: 1n, pay: null, escrow: null, holder: null }, { sol: 1n, pay: 9n, escrow: null, holder: holder(stranger, 9n) }, claim).reason, "HOLDER", "a payout into an account that is another's");
});

test("a ticket of Jupiter's: only the bytes and the fee shown are read of its answer — whatever else it says of the market changes nothing", async () => {
  const buy = real("buy");
  const owner = buy.expect.owner;
  // The recorded buy on its own market, paid in USDC as the shelf asks Jupiter to build it (the recorded one paid JupUSD).
  const bytes = rebuilt({ marketId: MARKET_OF.buy, accounts: { 7: ownTokenAccount(owner, USDC_MINT), 8: USDC_MINT, 9: ownTokenAccount(buy.accounts[5], USDC_MINT) } }).wire;
  // The chain, as a fake: the lookup table of the recorded bytes, the person's balances, and what the simulation moved.
  const lookup = buy.tx.message.addressTableLookups[0];
  const addresses = [];
  lookup.writableIndexes.forEach((at, i) => (addresses[at] = new PublicKey(buy.loaded.writable[i])));
  lookup.readonlyIndexes.forEach((at, i) => (addresses[at] = new PublicKey(buy.loaded.readonly[i])));
  for (let i = 0; i < addresses.length; i += 1) addresses[i] ??= Keypair.generate().publicKey;
  const simulated = [];
  const account = (holder, amount) => ({ lamports: 2_039_280, data: [tokenAccount(holder, amount).toString("base64"), "base64"] });
  setShelfConnection({
    getAddressLookupTable: async () => ({ value: { state: { addresses } } }),
    getMultipleAccountsInfo: async () => [{ lamports: 1_000_000_000, data: Buffer.alloc(0) }, { lamports: 2_039_280, data: tokenAccount(owner, 10_000_000n) }, null],
    simulateTransaction: async (tx) => {
      simulated.push(Buffer.from(tx.serialize()).toString("base64"));
      return { value: { err: null, logs: [], unitsConsumed: 62_248, accounts: [{ lamports: 995_817_060, data: ["", "base64"] }, account(owner, 5_000_000n), account(buy.accounts[5], 5_000_000n)] } };
    },
    getBlockHeight: async () => 900,
  });
  const market = (id, status = "open") => ({ marketId: id, status, pricing: { buyYesPriceUsd: 830_000, sellYesPriceUsd: 820_000, buyNoPriceUsd: 180_000, sellNoPriceUsd: 170_000 } });
  setJupiterFetch(async (url) => {
    const id = decodeURIComponent(url.split("/markets/")[1] ?? "");
    return new Response(JSON.stringify(id ? market(id) : { data: [] }), { status: 200 });
  });
  try {
    const intent = { provider: "jupiter", owner, event: "POLY-1", market: MARKET_OF.buy, action: "buy", side: "yes", amountRaw: "5000000", slippageBps: 500, position: null };
    // An answer as Jupiter gives it — and everything it says of accounts and of the market is somebody else's.
    const stranger = Keypair.generate().publicKey.toBase58();
    const answer = { transaction: bytes, txMeta: { lastValidBlockHeight: 1_000 }, order: { orderPubkey: stranger, orderAtaPubkey: stranger, positionPubkey: stranger, marketId: "POLY-1", marketIdHash: marketHashOf("POLY-1"), estimatedTotalFeeUsd: String(BUY_FEE), payoutUsd: "999000000" } };
    const ticket = await jupiterShelf.ticket(intent, answer);
    assert.equal(ticket.ok, true, show(ticket));
    assert.deepEqual(
      [ticket.value.market, ticket.value.payRaw, ticket.value.contractsMicro, ticket.value.limitMicroUsd, ticket.value.feeMicroUsd, ticket.value.payoutMicroUsd, ticket.value.track],
      [MARKET_OF.buy, "5000000", "5690000", 860_000, "106100", "5690000", buy.accounts[5]],
      "the figures are the bytes' own, and the order followed is the one the bytes open",
    );
    assert.deepEqual(ticket.value.simulated, { payDelta: "-5000000", solDelta: "-4182940", units: 62_248 });
    assert.deepEqual(simulated, [bytes], "the exact bytes were simulated, once");
    // The recorded bytes themselves pay in JupUSD: not the coin this buy was asked in.
    assert.equal((await jupiterShelf.ticket(intent, { ...answer, transaction: buy.unsigned })).message, "check:MINT");

    // The same bytes under an intent for another market: refused, whether the answer names a hash, another, or none.
    for (const marketIdHash of [marketHashOf("POLY-7480532-0"), buy.order.marketHash, null, undefined]) {
      const other = await jupiterShelf.ticket({ ...intent, market: "POLY-7480532-0" }, { ...answer, order: { ...answer.order, marketIdHash } });
      assert.deepEqual([other.ok, other.code, other.message], [false, "ORDER_REFUSED", "check:MARKET"], `answer's hash ${marketIdHash}`);
    }
    // No fee shown, or a fee no market charges: the contracts do not account for the deposit.
    assert.equal((await jupiterShelf.ticket(intent, { ...answer, order: {} })).message, "check:AMOUNT");
    assert.equal((await jupiterShelf.ticket(intent, { ...answer, order: { estimatedTotalFeeUsd: "600000" } })).message, "check:FEE");
    // The other side asked, a smaller amount asked, a price that moved past the person's slippage.
    assert.equal((await jupiterShelf.ticket({ ...intent, side: "no" }, answer)).message, "check:SIDE");
    assert.equal((await jupiterShelf.ticket({ ...intent, amountRaw: "4000000" }, answer)).message, "check:AMOUNT");
    const moved = await jupiterShelf.ticket({ ...intent, slippageBps: 100 }, answer);
    assert.deepEqual([moved.code, moved.message], ["QUOTE_EXPIRED", "moved"]);
    assert.equal(simulated.length, 1, "nothing refused by the check reached the simulation");
    // A simulation that hands the person's account to another owner.
    setShelfConnection({
      getAddressLookupTable: async () => ({ value: { state: { addresses } } }),
      getMultipleAccountsInfo: async () => [{ lamports: 1_000_000_000, data: Buffer.alloc(0) }, { lamports: 2_039_280, data: tokenAccount(owner, 10_000_000n) }, null],
      simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 1, accounts: [{ lamports: 995_817_060, data: ["", "base64"] }, account(stranger, 5_000_000n), account(buy.accounts[5], 5_000_000n)] } }),
      getBlockHeight: async () => 900,
    });
    assert.equal((await jupiterShelf.ticket(intent, answer)).message, "effects:HOLDER");
  } finally {
    setShelfConnection(null);
    setJupiterFetch((url, init) => fetch(url, init));
  }
});

test("a sell of Jupiter's: the holding is the one the server read for the wallet, and Jupiter's own floor passes at the default slippage", async () => {
  const sell = real("sell");
  const owner = sell.expect.owner;
  const lookup = sell.tx.message.addressTableLookups[0];
  const addresses = [];
  lookup.writableIndexes.forEach((at, i) => (addresses[at] = new PublicKey(sell.loaded.writable[i])));
  lookup.readonlyIndexes.forEach((at, i) => (addresses[at] = new PublicKey(sell.loaded.readonly[i])));
  for (let i = 0; i < addresses.length; i += 1) addresses[i] ??= Keypair.generate().publicKey;
  const mine = tokenAccount(owner, 1_000_000n);
  setShelfConnection({
    getAddressLookupTable: async () => ({ value: { state: { addresses } } }),
    getMultipleAccountsInfo: async () => [{ lamports: 1_000_000_000, data: Buffer.alloc(0) }, { lamports: 2_039_280, data: mine }, null],
    simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 40_000, accounts: [{ lamports: 995_817_060, data: ["", "base64"] }, { lamports: 2_039_280, data: [mine.toString("base64"), "base64"] }, null] } }),
    getBlockHeight: async () => 900,
  });
  // The price selling fetches now is $0.25; the recorded sell's floor is $0.19 — Jupiter's quarter under it.
  let held = [{ pubkey: sell.accounts[4], marketId: MARKET_OF.sell, marketIdHash: sell.order.marketHash, isYes: true, contractsMicro: sell.order.contracts.toString(), eventId: "POLY-9", marketMetadata: { status: "open" } }];
  let fetches = 0;
  setJupiterFetch(async (url) => {
    fetches += 1;
    const body = url.includes("/markets/") ? { marketId: MARKET_OF.sell, status: "open", pricing: { buyYesPriceUsd: 260_000, sellYesPriceUsd: 250_000, buyNoPriceUsd: 750_000, sellNoPriceUsd: 740_000 } } : { data: held };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  try {
    assert.equal(sell.order.price, 190_000n);
    const intent = { provider: "jupiter", owner, event: "POLY-9", market: MARKET_OF.sell, action: "sell", side: "yes", amountRaw: sell.order.contracts.toString(), slippageBps: 500, position: sell.accounts[4] };
    const answer = { transaction: sell.unsigned, txMeta: { lastValidBlockHeight: 1_000 }, order: { estimatedTotalFeeUsd: "200000" } };
    const ticket = await jupiterShelf.ticket(intent, answer);
    assert.equal(ticket.ok, true, show(ticket));
    assert.deepEqual([ticket.value.action, ticket.value.contractsMicro, ticket.value.limitMicroUsd, ticket.value.pay.symbol], ["sell", sell.order.contracts.toString(), 190_000, PAY_MINTS[sell.accounts[8]].symbol]);
    assert.equal(JUPITER_SELL_FLOOR_BPS, 2_500);
    // A holding that is not this wallet's as the server reads it: no ticket.
    const before = fetches;
    assert.equal((await jupiterShelf.ticket({ ...intent, position: Keypair.generate().publicKey.toBase58() }, answer)).code, "NOT_FOUND");
    assert.ok(fetches > before, "the holding was asked of the provider by the server");
    // The wallet holds fewer contracts than the bytes sell.
    held = [{ ...held[0], contractsMicro: "1000000" }];
    assert.equal((await jupiterShelf.ticket(intent, answer)).message, "check:AMOUNT");
  } finally {
    setShelfConnection(null);
    setJupiterFetch((url, init) => fetch(url, init));
  }
});

test("Jupiter's events, pages and positions read as the shelf's views, with nothing invented", () => {
  const events = eventsOf(API.events);
  assert.equal(events.length, 2);
  for (const e of events) {
    assert.equal(e.venue, "jupiter");
    assert.ok(e.leading.length === 2 && e.leading[0].label === "Yes" && e.leading[1].label === "No");
    assert.ok(e.leading[0].probability > 0 && e.leading[0].probability < 1);
    assert.ok(Math.abs(e.leading[0].probability + e.leading[1].probability - 1) < 1e-9);
  }
  const page = eventOf(API.events.data[0]);
  assert.ok(page.event.markets.length >= 1);
  for (const m of page.event.markets) assert.ok(page.prices[m.id], "every market has its prices");
  assert.equal(yesProbability({ buyYes: 470_000, sellYes: 460_000, buyNo: null, sellNo: null }), 0.465);
  assert.equal(yesProbability({ buyYes: null, sellYes: null, buyNo: 1, sellNo: 1 }), null);
  assert.deepEqual(eventsOf({ nope: 1 }), []);

  const positions = positionsOf(API.positions);
  assert.equal(positions.length, 2);
  assert.equal(positions[0].state, "open");
  assert.ok(positions[0].valueMicroUsd !== null && positions[0].pnlMicroUsd !== null);
  assert.equal(positions[1].state, "claimable");
  assert.equal(positions[1].valueMicroUsd, null, "a resolved holding has no market value, only its payout");
  assert.ok(positions[1].payoutMicroUsd);
});

test("Jupiter's refusal of a build reads as what the person can do", () => {
  assert.equal(buildRefusalOf(400, { type: "invalid_request_error", message: "Trading is not available in your region", code: "unsupported_region" }), "region");
  assert.equal(buildRefusalOf(400, { message: "Minimum order is $5" }), "minimum");
  assert.equal(buildRefusalOf(400, { code: "INSUFFICIENT_FUNDS", message: "x" }), "balance");
  assert.equal(buildRefusalOf(429, null), "busy");
  assert.equal(buildRefusalOf(500, null), "other");
});

test("only the ticket's own bytes, signed by the person, pass the seal — once, while they are fresh", () => {
  const env = { BETA_TOKEN_SECRET: "test-secret-of-the-shelf" };
  const person = Keypair.generate();
  const cosigner = Keypair.generate();
  const message = new TransactionMessage({
    payerKey: person.publicKey,
    recentBlockhash: "11111111111111111111111111111111",
    instructions: [SystemProgram.transfer({ fromPubkey: person.publicKey, toPubkey: cosigner.publicKey, lamports: 0 })],
  }).compileToV0Message();
  const built = new VersionedTransaction(message);
  const unsigned = Buffer.from(built.serialize()).toString("base64");
  const ticket = { provider: "jupiter", owner: person.publicKey.toBase58(), action: "buy", market: "POLY-1", transaction: unsigned, at: 1_000, signableMs: 45_000 };
  assert.equal(sealTicket(ticket, {}), null, "without the server's key there is no seal");
  const seal = sealTicket(ticket, env);
  const signedTx = new VersionedTransaction(message);
  signedTx.sign([person]);
  const signed = Buffer.from(signedTx.serialize()).toString("base64");

  const ok = acceptSigned(seal, unsigned, signed, 2_000, env);
  assert.equal(ok.ok, true, show(ok));
  assert.equal(acceptSigned(seal, unsigned, signed, 50_000, env).reason, "AGED");
  assert.equal(acceptSigned(`${seal.split(".")[0]}.x`, unsigned, signed, 2_000, env).reason, "SEAL");
  assert.equal(acceptSigned(seal, unsigned, signed, 2_000, { BETA_TOKEN_SECRET: "another" }).reason, "SEAL");
  // Another key's signature in the person's place.
  const stranger = new VersionedTransaction(message);
  stranger.signatures[0] = Keypair.generate().secretKey.slice(0, 64);
  assert.equal(acceptSigned(seal, unsigned, Buffer.from(stranger.serialize()).toString("base64"), 2_000, env).reason, "SIGNATURE");
  const other = new TransactionMessage({ payerKey: person.publicKey, recentBlockhash: "11111111111111111111111111111111", instructions: [SystemProgram.transfer({ fromPubkey: person.publicKey, toPubkey: cosigner.publicKey, lamports: 1 })] }).compileToV0Message();
  const changed = new VersionedTransaction(other);
  changed.sign([person]);
  assert.equal(acceptSigned(seal, unsigned, Buffer.from(changed.serialize()).toString("base64"), 2_000, env).reason, "MESSAGE", "a message the wallet changed is another transaction");
});

test("an intent is read strictly; a sell and a claim name their position, each provider by its own id", () => {
  const owner = Keypair.generate().publicKey.toBase58();
  const base = { provider: "jupiter", owner, event: "POLY-1", market: "POLY-2", action: "buy", side: "yes", amountRaw: "5000000", slippageBps: 500 };
  assert.ok(intentOf(base));
  assert.equal(intentOf({ ...base, side: "maybe" }), null);
  assert.equal(intentOf({ ...base, amountRaw: "5.5" }), null);
  assert.equal(intentOf({ ...base, owner: "nope" }), null);
  assert.equal(intentOf({ ...base, slippageBps: 10_001 }), null);
  assert.equal(intentOf({ ...base, action: "sell" }), null, "a sell names its position");
  assert.ok(intentOf({ ...base, action: "claim", position: owner }));
  // pm-AMM names a holding by its market and side: the id passes for a sell and for a claim.
  const market = Keypair.generate().publicKey.toBase58();
  const held = { ...base, provider: "pm-amm", event: market, market, position: walletPositionId(market, "yes") };
  assert.equal(intentOf({ ...held, action: "sell" })?.position, `${market}:yes`);
  assert.equal(intentOf({ ...held, action: "claim" })?.position, `${market}:yes`);
  assert.equal(intentOf({ ...held, action: "sell", position: "../etc" }), null);
  assert.equal(intentOf({ ...held, action: "sell", position: "x".repeat(91) }), null);
});

/* ------------------------------------------------------------------ the providers' list, the stop, the limiter */

const RISK = { en: "Unaudited protocol.", uk: "Протокол без аудиту." };
const EVENT = { id: "M1", title: "Will it rain?", subtitle: null, image: null, status: "open", venue: "pm-amm", venues: ["pm-amm"], volume: null, endDate: null, categories: [], marketCount: 1, aggKey: null, structureType: "binary", arbReturn: null, leading: [], description: null, startDate: null, settlement: null, markets: [{ id: "M1", venue: "pm-amm", question: "Will it rain?", status: "open", outcomes: [{ id: "M1:yes", label: "Yes", probability: 0.4, venueMarketId: "M1", winner: null, matched: [] }, { id: "M1:no", label: "No", probability: 0.6, venueMarketId: "M1", winner: null, matched: [] }], volume: null, endDate: null, resolutionDate: null, description: null, rules: { primary: null, secondary: null }, tickSize: null, minOrderSize: null, aggKey: null, arbReturn: null, matched: [], image: null }] };

/** Some unsigned transaction of nobody's, for a ticket that only has to carry bytes. */
const SOME_BYTES = signedPair(Keypair.generate()).unsigned;

/** pm-AMM's shape, as a fake: its markets, page, positions and server-built tickets. `asked` records what it was asked. */
function fakeWallet(asked = []) {
  const built = (kind, r) => ({ ok: true, value: { provider: "pm-amm", kind, side: r.side ?? "yes", market: r.market, owner: r.owner, transaction: SOME_BYTES, lastValidBlockHeight: 9, amountIn: (r.amount ?? 0n).toString(), expectedOut: "12000000", leastOut: "11880000", fee: "100000", yesNow: 0.4, units: 500000, risk: RISK } });
  return {
    id: "pm-amm",
    label: "pm-AMM",
    markets: async () => ({ ok: true, value: [EVENT] }),
    market: async () => ({ ok: true, value: { event: EVENT, collateral: { mint: USDC_MINT, symbol: "USDC", decimals: 6 }, risk: RISK } }),
    ticket: async (r) => (asked.push(r.kind), built(r.kind, r)),
    claim: async (owner, market) => (asked.push("claim"), built("claim", { owner, market })),
    positions: async () => ({ ok: true, value: [{ market: "M1", title: "Will it rain?", yes: "3000000", no: "0", status: "open", winner: null, claimable: "0" }] }),
  };
}

test("the providers' list holds pm-AMM alone; the stop holds a new buy and never an exit", () => {
  // The shelf stands on pm-AMM: Jupiter's adapter stays in the repository, unlisted.
  assert.deepEqual(SHELF_PROVIDERS.map((p) => p.id), ["pm-amm"]);
  assert.equal(providerOf("jupiter"), null, "Jupiter's markets are not on the shelf: no page, ticket or send of theirs answers");
  assert.equal(jupiterShelf.id, "jupiter", "its adapter is still in the repository");
  assert.doesNotMatch(readFileSync(new URL("./providers.server.ts", import.meta.url), "utf8"), /^import .*jupiter/m, "the list reads nothing of it");
  assert.equal(providerOf("pm-amm")?.label, "pm-AMM");
  assert.equal(typeof providerOf("pm-amm").accept, "function", "pm-AMM reads signed bytes with its own check");
  assert.equal(providerOf("pm-amm").request({}), null, "pm-AMM builds on the server: the browser asks for nothing");
  assert.equal(providerOf("agg"), null, "AGG is not a provider of the shelf");
  assert.equal(shelfTradingOpen({}), true);
  assert.equal(shelfTradingOpen({ RYNTRA_PREDICTIONS: "closed" }), false);
  assert.equal(shelfTradingOpen({ RYNTRA_PREDICTIONS: "anything" }), true);
  const stopped = { RYNTRA_PREDICTIONS: "closed" };
  assert.equal(shelfActionOpen("buy", stopped), false);
  assert.equal(shelfActionOpen("sell", stopped), true);
  assert.equal(shelfActionOpen("claim", stopped), true);
  for (const action of ["buy", "sell", "claim"]) assert.equal(shelfActionOpen(action, {}), true);
});

test("a wallet-signed provider reads as the shelf's: its page, its holdings by market and side, no invented network cost", async () => {
  const shelf = fromWalletProvider(fakeWallet());
  assert.equal(shelf.request({}), null, "the server builds its bytes: the browser asks for nothing");
  const page = await shelf.page("M1");
  assert.equal(page.value.prices.M1.buyYes, 400_000);
  assert.equal(page.value.risk.en, RISK.en);
  const owner = Keypair.generate().publicKey.toBase58();
  const intent = { provider: "pm-amm", owner, event: "M1", market: "M1", action: "buy", side: "yes", amountRaw: "5000000", slippageBps: 100 };
  const t = await shelf.ticket(intent);
  assert.equal(t.value.payRaw, "5000000");
  assert.equal(t.value.contractsMicro, "11880000", "the contracts a buy gets at least");
  assert.equal(t.value.simulated.solDelta, null, "a network cost the provider did not measure is not shown as zero");
  assert.deepEqual(walletNoteOf(t.value.note), { side: "yes", amountIn: "5000000", leastOut: "11880000" });
  assert.equal(walletNoteOf(walletNote({ side: null, amountIn: "0", leastOut: "7" })).side, null);
  for (const bad of [null, "", "yes|1", "maybe|1|2", "yes|1|2|3", "yes|x|2"]) assert.equal(walletNoteOf(bad), null, String(bad));

  const positions = await shelf.positions(owner);
  assert.deepEqual(positions.value.map((p) => [p.id, p.side, p.contractsMicro, p.state]), [["M1:yes", "yes", "3000000", "open"]]);
  // A sell and a claim are of the holding the person names: this market, this side.
  const sell = await shelf.ticket({ ...intent, action: "sell", amountRaw: "3000000", position: positions.value[0].id });
  assert.equal(sell.value.contractsMicro, "3000000");
  assert.equal((await shelf.ticket({ ...intent, action: "sell", amountRaw: "3000000", position: "M1:no" })).code, "VALIDATION_ERROR");
  assert.equal((await shelf.ticket({ ...intent, action: "claim", amountRaw: "0", position: "M2:yes" })).code, "VALIDATION_ERROR");
  assert.equal((await shelf.ticket({ ...intent, action: "claim", amountRaw: "0", position: "M1:yes" })).value.action, "claim");
  const refusing = fromWalletProvider({ ...fakeWallet(), claim: async () => ({ ok: false, code: "ORDER_REFUSED", message: "The market has no result yet." }) });
  assert.equal((await refusing.ticket({ ...intent, action: "claim", amountRaw: "0", position: "M1:yes" })).code, "ORDER_REFUSED");

  // Its own switch closed, or no market made yet: it lists nothing, and the shelf stands as it is.
  const off = fromWalletProvider(fakeWallet(), { open: () => false });
  assert.deepEqual(await off.markets({}), { ok: true, value: [] });
  assert.deepEqual(await off.trading(), { ok: true, value: false });
  const empty = fromWalletProvider({ ...fakeWallet(), markets: async () => ({ ok: true, value: [] }) });
  assert.deepEqual(await empty.markets({}), { ok: true, value: [] });
  assert.deepEqual(await empty.trading(), { ok: true, value: true });
});

const SEAL_ENV = { BETA_TOKEN_SECRET: "test-secret-of-the-shelf" };
const post = (body, ip = "203.0.113.7") => new Request("https://ryntra.test/api", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
const answerOf = async (response) => ({ status: response.status, body: await response.json() });

test("a ticket: the stop refuses a new buy and builds a sell and a claim; a buy is counted once, an exit never", async () => {
  const owner = Keypair.generate().publicKey.toBase58();
  const asked = [];
  // A provider that builds for the asker's own region: first the call the browser makes, then the ticket.
  const regional = { ...fromWalletProvider(fakeWallet(asked)), id: "regional", request: () => ({ ok: true, value: { url: "https://provider.test/orders", method: "POST", body: {} } }) };
  const providers = [regional, fromWalletProvider(fakeWallet(asked))];
  const counted = [];
  const allowed = (request, intent, simulates) => buyAllowed(request, intent, simulates, { consume: (key) => (counted.push(key), { allowed: true }) });
  const buy = { provider: "regional", owner, event: "M1", market: "M1", action: "buy", side: "yes", amountRaw: "5000000", slippageBps: 100 };
  const sell = { ...buy, action: "sell", amountRaw: "3000000", position: "M1:yes" };
  const claim = { ...buy, action: "claim", amountRaw: "0", position: "M1:yes" };
  const ticket = (intent, fetched, env = SEAL_ENV) => ticketAnswer(post(fetched === undefined ? { intent } : { intent, fetched }), { env, providers, allowed }).then(answerOf);

  // One build of a buy is two calls to the route — the call to make, then the ticket — and is counted once.
  const first = await ticket(buy);
  assert.equal(first.body.request.url, "https://provider.test/orders");
  assert.deepEqual(counted, [], "naming the call the browser makes is not counted");
  const second = await ticket(buy, { transaction: "AA==" });
  assert.equal(second.status, 200);
  assert.ok(second.body.ticket && second.body.seal);
  assert.deepEqual(counted, ["203.0.113.7"], "one build, one count");
  // A sell and a claim are never counted.
  await ticket(sell, {});
  await ticket(claim, {});
  assert.equal(counted.length, 1);

  // Stopped: no new buy at either step; a sell and a claim are built as before.
  const stopped = { ...SEAL_ENV, RYNTRA_PREDICTIONS: "closed" };
  asked.length = 0;
  for (const fetched of [undefined, {}]) {
    const refused = await ticket(buy, fetched, stopped);
    assert.deepEqual([refused.status, refused.body.error], [503, { code: "UNAVAILABLE", reason: "closed" }]);
  }
  assert.deepEqual(asked, [], "a stopped buy never reaches the provider");
  for (const exit of [sell, claim, { ...sell, provider: "pm-amm" }, { ...claim, provider: "pm-amm" }]) {
    const out = await ticket(exit, exit.provider === "regional" ? {} : undefined, stopped);
    assert.equal(out.status, 200, `${exit.provider} ${exit.action}: ${show(out.body)}`);
    assert.equal(out.body.ticket.action, exit.action);
    assert.ok(out.body.seal);
  }
  assert.deepEqual(asked, ["sell", "claim", "sell", "claim"]);

  // The limiter itself: a person typing an amount — a build after every pause — never reaches it; an exit never touches it.
  assert.ok(BUY_SIMULATIONS_A_MINUTE > 60_000 / 450, "more than the form can ask for in a minute");
  const typing = post({});
  for (let i = 0; i < 134; i += 1) assert.equal(buyAllowed(typing, buy, true), true, `build ${i + 1}`);
  const flooding = post({}, "198.51.100.9");
  let passed = 0;
  for (let i = 0; i < BUY_SIMULATIONS_A_MINUTE + 50; i += 1) if (buyAllowed(flooding, buy, true)) passed += 1;
  assert.equal(passed, BUY_SIMULATIONS_A_MINUTE, "a flood is held");
  assert.equal(buyAllowed(flooding, buy, false), true, "the free step stays free");
  assert.equal(buyAllowed(flooding, sell, true), true, "a sell is never held");
  assert.equal(buyAllowed(flooding, claim, true), true, "a claim is never held");
  const busy = await ticketAnswer(post({ intent: buy, fetched: {} }, "198.51.100.9"), { env: SEAL_ENV, providers });
  assert.deepEqual([busy.status, (await busy.json()).error.code], [429, "RATE_LIMITED"]);
});

/** A person's own transaction, as a ticket hands it out and as their wallet signs it. */
function signedPair(person, lamports = 0) {
  const message = new TransactionMessage({
    payerKey: person.publicKey,
    recentBlockhash: "11111111111111111111111111111111",
    instructions: [SystemProgram.transfer({ fromPubkey: person.publicKey, toPubkey: person.publicKey, lamports })],
  }).compileToV0Message();
  const unsigned = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
  const tx = new VersionedTransaction(message);
  tx.sign([person]);
  return { unsigned, signed: Buffer.from(tx.serialize()).toString("base64"), signature: tx.signatures[0] };
}

test("a send: once, held to the seal; the stop holds a buy and never an exit; a node's refusal is said, silence is asked of the chain", async () => {
  const person = Keypair.generate();
  const owner = person.publicKey.toBase58();
  const { unsigned, signed } = signedPair(person);
  const plain = { id: "plain", label: "Plain" };
  const sealOf = (action, provider = "plain", note = null) => sealTicket({ provider, owner, action, market: "POLY-1", transaction: unsigned, note, at: 1_000, signableMs: 45_000 }, SEAL_ENV);
  const sent = [];
  const deps = (over = {}) => ({ env: SEAL_ENV, providers: [plain], now: () => 2_000, send: async (wire) => (sent.push(wire), "SIGNATURE"), ...over });
  const send = (seal, over, body = {}) => sendAnswer(post({ seal, unsigned, signed, ...body }), deps(over)).then(answerOf);

  const ok = await send(sealOf("buy"));
  assert.deepEqual([ok.status, ok.body], [200, { signature: "SIGNATURE" }]);
  assert.equal(sent.length, 1);
  assert.equal((await send(sealOf("buy"), { now: () => 50_000 })).body.error.reason, "aged");
  assert.equal((await send(`${sealOf("buy").split(".")[0]}.x`)).body.error.reason, "signed:SEAL");
  assert.equal((await send(sealOf("buy"), {}, { signed: signedPair(Keypair.generate()).signed })).body.error.reason, "signed:MESSAGE");
  assert.equal((await send(sealOf("buy"), {}, { unsigned: signedPair(person, 1).unsigned })).body.error.reason, "signed:MESSAGE", "the bytes handed back are the ticket's own");
  assert.equal(sent.length, 1, "nothing refused was sent");

  // Stopped: a buy sealed before the stop is not sent; a sell and a claim are.
  const stopped = { env: { ...SEAL_ENV, RYNTRA_PREDICTIONS: "closed" } };
  const held = await send(sealOf("buy"), stopped);
  assert.deepEqual([held.status, held.body.error], [503, { code: "UNAVAILABLE", reason: "closed" }]);
  assert.equal(sent.length, 1);
  for (const action of ["sell", "claim"]) assert.equal((await send(sealOf(action), stopped)).status, 200, action);
  assert.equal(sent.length, 3);

  // The node answered and refused: said as a refusal, with what the person can do — never «not known yet».
  const node = (transactionMessage, logs) => ({ send: async () => Promise.reject(new SendTransactionError({ action: "simulate", signature: "", transactionMessage, logs })) });
  const unverified = await send(sealOf("sell"), node("Transaction signature verification failure"));
  assert.deepEqual([unverified.status, unverified.body], [422, { error: { code: "ORDER_REFUSED", reason: "signed:SIGNATURE" } }]);
  assert.equal((await send(sealOf("sell"), node("Blockhash not found"))).body.error.reason, "aged");
  assert.equal((await send(sealOf("buy"), node("Transaction simulation failed: custom program error: 0x1", ["Program log: Error: insufficient funds"]))).body.error.reason, "balance");
  assert.equal((await send(sealOf("buy"), node("Transaction simulation failed: custom program error: 0x1770"))).body.error.reason, "refused");
  assert.equal(sendRefusal(new Error("failed to send transaction: Transaction signature verification failure")).message, "signed:SIGNATURE", "the same refusal in an older shape");
  // No answer at all: the signature is given back to ask the chain with, and nothing is sent again.
  const silent = await send(sealOf("sell"), { send: async () => Promise.reject(new Error("fetch failed")) });
  assert.equal(silent.status, 200);
  assert.equal(silent.body.unclear, true);
  assert.equal(typeof silent.body.signature, "string");
  assert.equal(sendRefusal(new Error("The operation was aborted due to timeout")), null);
});

test("pm-AMM's signed bytes are read by pm-AMM's own check: the wallet's guard passes, another trade does not", async () => {
  const fixture = JSON.parse(readFileSync(fileURLToPath(new URL("../pm-amm/fixtures/markets-mainnet.json", import.meta.url)), "utf8"));
  const address = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
  const market = decodeMarket(address, Buffer.from(fixture.accounts[address], "base64"));
  const person = Keypair.generate();
  const owner = person.publicKey.toBase58();
  const bytes = (amountIn) => tradeBytes({ owner, market, kind: "buy", side: "yes", amountIn, minOutput: 3_000_000n, exist: { collateral: true, yes: true, no: true }, blockhash: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", budget: budgetFor(300_000) });
  const b64 = (raw) => Buffer.from(raw).toString("base64");
  const signedOf = (raw) => {
    const tx = VersionedTransaction.deserialize(raw);
    tx.sign([person]);
    return b64(tx.serialize());
  };
  const unsigned = b64(bytes(2_000_000n));
  const note = walletNote({ side: "yes", amountIn: "2000000", leastOut: "3000000" });
  const sealed = { provider: "pm-amm", owner, action: "buy", market: address, note };
  const chain = { market: async () => market, check: (await import("../pm-amm/signed.ts")).acceptSigned };

  const ok = await pmAmmAccept(sealed, unsigned, signedOf(bytes(2_000_000n)), chain);
  assert.equal(ok.ok, true, show(ok));
  assert.equal(ok.value.wire.length > 100 && typeof ok.value.signature === "string", true);
  // Bytes of another trade under this ticket's seal.
  assert.equal((await pmAmmAccept(sealed, unsigned, signedOf(bytes(2_000_001n)), chain)).message, "signed:AMOUNT");
  assert.equal((await pmAmmAccept(sealed, unsigned, unsigned, chain)).message, "signed:SIGNATURE", "unsigned");
  assert.equal((await pmAmmAccept({ ...sealed, note: "yes|2000000" }, unsigned, signedOf(bytes(2_000_000n)), chain)).message, "signed:SEAL");
  assert.equal((await pmAmmAccept(sealed, unsigned, signedOf(bytes(2_000_000n)), { ...chain, market: async () => null })).code, "NOT_FOUND");
  assert.equal((await pmAmmAccept(sealed, unsigned, signedOf(bytes(2_000_000n)), { ...chain, market: async () => Promise.reject(new Error("down")) })).code, "PROVIDER_UNAVAILABLE");

  // Through the send: the seal is opened first, then pm-AMM's own check reads the signed bytes.
  const provider = fromWalletProvider(fakeWallet(), { accept: (s, u, signed) => pmAmmAccept(s, u, signed, chain) });
  const seal = sealTicket({ provider: "pm-amm", owner, action: "buy", market: address, transaction: unsigned, note, at: 1_000, signableMs: 45_000 }, SEAL_ENV);
  const sent = [];
  const deps = { env: SEAL_ENV, providers: [provider], now: () => 2_000, send: async (wire) => (sent.push(wire), "SIG") };
  const through = await sendAnswer(post({ seal, unsigned, signed: signedOf(bytes(2_000_000n)) }), deps).then(answerOf);
  assert.deepEqual([through.status, through.body], [200, { signature: "SIG" }]);
  const forged = await sendAnswer(post({ seal, unsigned, signed: signedOf(bytes(9_000_000n)) }), deps).then(answerOf);
  assert.equal(forged.body.error.reason, "signed:AMOUNT");
  // A note changed after sealing breaks the seal: the ticket the check reads is the one the server handed out.
  const other = sealTicket({ provider: "pm-amm", owner, action: "buy", market: address, transaction: unsigned, note: walletNote({ side: "yes", amountIn: "9000000", leastOut: "1" }), at: 1_000, signableMs: 45_000 }, { BETA_TOKEN_SECRET: "another" });
  assert.equal((await sendAnswer(post({ seal: other, unsigned, signed: signedOf(bytes(9_000_000n)) }), deps).then(answerOf)).body.error.reason, "signed:SEAL");
  assert.equal(sent.length, 1);
  assert.equal(openSeal(seal, unsigned, 2_000, SEAL_ENV).body.note, note);
});

test("an event's picture is asked of Ryntra's own address, and only for a host on the list", () => {
  const picture = "https://polymarket-upload.s3.us-east-2.amazonaws.com/BTC+fullsize.png";
  assert.equal(shelfImageSrc(picture), `/api/predictions/shelf/image?u=${encodeURIComponent(picture)}`);
  assert.equal(new URL(shelfImageSrc(picture), "https://ryntra.test").searchParams.get("u"), picture, "the address comes back whole");
  for (const none of [null, "", "nope", "http://polymarket-upload.s3.us-east-2.amazonaws.com/a.png", "https://example.com/a.png", "https://polymarket-upload.s3.us-east-2.amazonaws.com.example.com/a.png", "https://user:pass@polymarket-upload.s3.us-east-2.amazonaws.com/a.png", "https://polymarket-upload.s3.us-east-2.amazonaws.com:8443/a.png", `https://polymarket-upload.s3.us-east-2.amazonaws.com/${"a".repeat(600)}`]) {
    assert.equal(shelfImageUrl(none), null, String(none).slice(0, 80));
    assert.equal(shelfImageSrc(none), null);
  }
  // Jupiter's own answers: every event's picture is on the list, and a holding carries its event's.
  for (const event of API.events.data) assert.ok(shelfImageSrc(event.metadata.imageUrl), event.eventId);
  assert.ok(shelfImageSrc(positionsOf(API.positions)[0].image));
});

test("the person's browser may reach exactly Jupiter's API origin, nothing wider", () => {
  const config = readFileSync(fileURLToPath(new URL("../../../next.config.ts", import.meta.url)), "utf8");
  const line = config.match(/`connect-src 'self' [^`]+`/)?.[0] ?? "";
  const sources = line.slice(1, -1).split(/\s+/);
  assert.deepEqual(sources.filter((s) => /jup/.test(s)), ["https://api.jup.ag"]);
});
