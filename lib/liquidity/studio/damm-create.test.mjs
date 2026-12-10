// Run from repo root: node --test lib/liquidity/studio/damm-create.test.mjs
//
// «Create a pool»: a DAMM v2 pool of any two coins the program takes, with the person's first position, on a
// chain played by a fake connection — the mints read, the pair's pool looked for, the price the two amounts make, the
// rent, the bytes held to the relay's own rules, and every refusal in the program's terms.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import BN from "bn.js";
import { CP_AMM_PROGRAM_ID, CollectFeeMode, MAX_FEE_BPS_V1, MAX_SQRT_PRICE, MIN_FEE_BPS, Rounding, calculateTransferFeeIncludedAmount, cpAmmCoder, deriveCustomizablePoolAddress, getAmountAFromLiquidityDelta } from "@meteora-ag/cp-amm-sdk";
import { MINT_SIZE, MintLayout, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackMint } from "@solana/spl-token";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";

import { token2022Mint, transferFee } from "../../solana/fixtures/token-2022-mints.mjs";
import { parseCreateInput, reviewCreateAction, startGapOf } from "./actions.ts";
import { CREATE_FEE_CHOICES, CREATE_FEE_MAX_BPS, CREATE_FEE_MIN_BPS, feeFits } from "./create-fee.ts";
import { CREATE_COMPUTE_UNITS, createDammPoolVenue, flatPoolFees } from "./damm-create.ts";
import { builtCallsOnly, withoutSignaturesOf } from "./ticket.ts";

const OWNER = Keypair.generate().publicKey.toBase58();
const MINE = Keypair.generate().publicKey;
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

/** A plain SPL mint account: so many decimals, no authorities. */
function mintAccount(decimals) {
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 1_000_000_000_000n, decimals, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data);
  return { owner: TOKEN_PROGRAM_ID, data, lamports: 1_461_600, executable: false };
}

/** A coin of Token-2022 that takes 1 % of every transfer (9 decimals). */
const FEE_COIN = Keypair.generate().publicKey;
const ONE_PCT = { epoch: 0n, maximumFee: 10n ** 18n, transferFeeBasisPoints: 100 };
const FEE_COIN_ACCOUNT = token2022Mint({ decimals: 9, extensions: transferFee({ older: ONE_PCT, newer: ONE_PCT }) });

/** The chain: the person's own coin (9 decimals) and USDC; `pools` — the addresses that already hold an account. */
function chain({ pools = [] } = {}) {
  const accounts = new Map([
    [MINE.toBase58(), mintAccount(9)],
    [USDC.toBase58(), mintAccount(6)],
    [NATIVE_MINT.toBase58(), mintAccount(9)],
    [FEE_COIN.toBase58(), FEE_COIN_ACCOUNT],
    ...pools.map((address) => [address, { owner: CP_AMM_PROGRAM_ID, data: Buffer.alloc(8), lamports: 1, executable: false }]),
  ]);
  const read = (key) => accounts.get(key.toBase58()) ?? null;
  return {
    getAccountInfo: async (key) => read(key),
    getMultipleAccountsInfo: async (keys) => keys.map(read),
    getMinimumBalanceForRentExemption: async (size) => (size + 128) * 6_960,
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 300_000_150 }),
    getSlot: async () => 300_000_000,
    getEpochInfo: async () => ({ epoch: 800 }),
  };
}

const request = (over = {}) => ({ owner: OWNER, mintA: MINE.toBase58(), amountA: "1000000000000", mintB: USDC.toBase58(), amountB: "500000000", feeBps: 100, ...over });
const venue = (over = {}) => createDammPoolVenue({ connection: chain(over), now: () => 1_000 });

test("the fee: any the program takes, the screen's three a choice inside it", () => {
  assert.deepEqual([CREATE_FEE_MIN_BPS, CREATE_FEE_MAX_BPS], [MIN_FEE_BPS, MAX_FEE_BPS_V1], "held equal to the SDK's own");
  for (const bps of CREATE_FEE_CHOICES) assert.ok(feeFits(bps));
  for (const bps of [0, 9_901, 1.5, "100", null]) assert.equal(feeFits(bps), false, String(bps));
  assert.equal(feeFits(9_900), true, "99 % is the program's, so it is the person's");
  assert.ok(flatPoolFees(25).baseFee.data.length > 0);
});

test("the request: two different coins, whole units, a fee the program takes — anything else is not built", () => {
  const body = (over) => ({ action: "create", venue: "meteora-damm2", request: request(over) });
  assert.deepEqual(parseCreateInput(body({})), request());
  assert.equal(parseCreateInput(body({ mintB: MINE.toBase58() })), null);
  assert.equal(parseCreateInput(body({ amountA: "1.5" })), null);
  assert.equal(parseCreateInput(body({ feeBps: 0 })), null);
  assert.equal(parseCreateInput({ ...body({}), venue: "meteora-dlmm" }), null);
  assert.equal(parseCreateInput({ ...body({}), action: "add" }), null);
});

test("the preview: the pair's pool, the start price the two amounts make, what goes in, the rent that comes back and the rent that stays", async () => {
  const preview = await venue().previewCreate(request());
  assert.equal(preview.pool, deriveCustomizablePoolAddress(MINE, USDC).toBase58());
  assert.equal(preview.pool, deriveCustomizablePoolAddress(USDC, MINE).toBase58(), "one pool for a pair, whichever coin comes first");
  assert.ok(Math.abs(Number(preview.price) - 0.5) / 0.5 < 1e-6, `1 000 of mine for 500 USDC — 0.5 USDC each: ${preview.price}`);
  assert.ok(BigInt(preview.deposit.x.units) <= 1_000_000_000_000n && BigInt(preview.deposit.x.units) > 999_000_000_000n);
  assert.ok(BigInt(preview.deposit.y.units) <= 500_000_000n && BigInt(preview.deposit.y.units) > 499_000_000n);
  assert.deepEqual(preview.rent.map((rent) => [rent.what, rent.refundable]), [["position", true], ["pool", false]]);
  assert.equal(preview.feeBps, 100);
  assert.deepEqual(preview.notices, []);
});

test("the bytes: one transaction the wallet pays for, the pool's program and the wallet's own accounts only, the NFT's fresh key signed", async () => {
  const v = venue();
  const built = await v.buildCreate(await v.previewCreate(request()));
  assert.equal(built.transactions.length, 1);
  const [tx] = built.transactions;
  assert.equal(tx.presigned.length, 1, "the NFT's fresh key — it holds nothing");
  const bare = withoutSignaturesOf(tx.wireBase64, tx.presigned);
  assert.deepEqual(builtCallsOnly(bare, OWNER, v.program), { ok: true });
  const read = Transaction.from(Buffer.from(tx.wireBase64, "base64"));
  assert.equal(read.feePayer.toBase58(), OWNER);
  assert.equal(read.instructions[0].data.readUInt32LE(1), CREATE_COMPUTE_UNITS);
  assert.ok(read.instructions.some((ix) => ix.programId.equals(CP_AMM_PROGRAM_ID)));
  assert.ok(built.position.length >= 32);
});

test("refusals in the program's terms: a pair that has its pool goes there; one coin alone, an expired preview", async () => {
  const existing = deriveCustomizablePoolAddress(MINE, USDC).toBase58();
  await assert.rejects(venue({ pools: [existing] }).previewCreate(request()), (error) => error.code === "POOL_EXISTS" && error.message === existing);
  await assert.rejects(venue().previewCreate(request({ amountB: "0" })), (error) => error.code === "AMOUNT_ZERO");
  await assert.rejects(venue().previewCreate(request({ mintB: Keypair.generate().publicKey.toBase58() })), (error) => error.code === "POOL_NOT_FOUND");
  const v = createDammPoolVenue({ connection: chain(), now: () => 1_000_000 });
  const stale = { ...(await venue().previewCreate(request())), expiresAt: 10 };
  await assert.rejects(v.buildCreate(stale), (error) => error.code === "PREVIEW_EXPIRED");
});

test("SOL as a coin of the pair: wrapped for the pool and what is left given back to the wallet — within the relay's rules", async () => {
  const v = venue();
  const built = await v.buildCreate(await v.previewCreate(request({ mintB: NATIVE_MINT.toBase58(), amountB: "2000000000" })));
  const [tx] = built.transactions;
  assert.deepEqual(builtCallsOnly(withoutSignaturesOf(tx.wireBase64, tx.presigned), OWNER, v.program), { ok: true });
  const read = Transaction.from(Buffer.from(tx.wireBase64, "base64"));
  const last = read.instructions.at(-1);
  assert.equal(last.programId.toBase58(), TOKEN_PROGRAM_ID.toBase58());
  assert.deepEqual([...last.data], [9], "the wallet's own wrapped SOL closed to the wallet");
});

test("a coin that takes its own fee on every transfer: the liquidity is counted from what reaches the vault, so the wallet is never asked for more than was typed — and the Review says so", async () => {
  const v = venue();
  const typed = 1_000_000_000_000n;
  const preview = await v.previewCreate(request({ mintA: FEE_COIN.toBase58(), amountA: typed.toString() }));
  assert.deepEqual(preview.notices, ["transfer_fee"]);
  assert.ok(BigInt(preview.deposit.x.units) <= typed);
  const built = await v.buildCreate(preview);
  const read = Transaction.from(Buffer.from(built.transactions[0].wireBase64, "base64"));
  const create = read.instructions.find((ix) => ix.programId.equals(CP_AMM_PROGRAM_ID));
  const params = cpAmmCoder.instruction.decode(create.data).data.params;
  const sqrtPrice = params.sqrt_price ?? params.sqrtPrice;
  /* What the program takes into the vault for this liquidity, and the coin's fee on top of it — what leaves the wallet. */
  const vault = getAmountAFromLiquidityDelta(sqrtPrice, MAX_SQRT_PRICE, params.liquidity, Rounding.Up, CollectFeeMode.BothToken);
  const mint = unpackMint(FEE_COIN, FEE_COIN_ACCOUNT, TOKEN_2022_PROGRAM_ID);
  const pulled = BigInt(calculateTransferFeeIncludedAmount(new BN(vault.toString()), mint, 800).amount.toString());
  assert.ok(pulled <= typed, `the wallet gives ${pulled}, it typed ${typed}`);
  assert.ok(pulled > (typed * 99n) / 100n, "and nearly all of it goes in");
  assert.ok(BigInt(preview.deposit.x.units) >= pulled - 1n, "the Review says what leaves the wallet");
});

test("the start price against the market's: per cent of the market's price, far beyond 1 % — said, never refused", () => {
  assert.deepEqual(startGapOf(0.5, 0.5, 1), { pct: 0, far: false });
  const above = startGapOf(0.55, 0.5, 1);
  assert.ok(Math.abs(above.pct - 10) < 1e-9 && above.far);
  const below = startGapOf(0.45, 0.5, 1);
  assert.ok(Math.abs(below.pct + 10) < 1e-9 && below.far);
  assert.equal(startGapOf(0.504, 0.5, 1).far, false, "0.8 % is the market's");
  assert.equal(startGapOf(0.5, undefined, 1), null, "the market prices a coin not: nothing to set it against");
  assert.equal(startGapOf(0.5, 0.5, 0), null);
  assert.equal(startGapOf(0, 0.5, 1), null);
});

const KEY = "a-test-key-that-is-long-enough";
const NFT = Keypair.generate();
/** The Review's own door, on the fake chain: the build, the seal, the simulation, the blockhash's life. */
function createDeps(over = {}) {
  const connection = { ...chain(), simulateTransaction: async () => ({ value: { err: null, logs: [] } }) };
  return {
    env: { BETA_TOKEN_SECRET: KEY },
    connections: [connection],
    venuesFor: () => ({}),
    pricesOf: async () => ({ x: null, y: null, xMint: null, yMint: null }),
    forget: () => {},
    now: () => 1_000,
    takeFreshKey: (publicKey) => (publicKey === NFT.publicKey.toBase58() ? NFT : null),
    chainReader: () => ({ epochInfo: async () => ({ blockHeight: 300_000_050n, absoluteSlot: 9_000_000n }), performanceSamples: async () => [{ numSlots: 300n, samplePeriodSecs: 60 }] }),
    createVenueFor: (on) => createDammPoolVenue({ connection: on, newKeypair: () => NFT, now: () => 1_000 }),
    ...over,
  };
}
const createBody = (over = {}) => ({ action: "create", venue: "meteora-damm2", request: request(over) });

test("Review: a new pool is new money — the Harbor's stop holds it as it holds every deposit", async () => {
  const stopped = await reviewCreateAction(createBody(), createDeps({ env: { BETA_TOKEN_SECRET: KEY, RYNTRA_CITY_HARBOR_STOP: "1" } }));
  assert.deepEqual([stopped.ok, stopped.status, stopped.code], [false, 403, "PIER_STOPPED"]);
  for (const off of ["", "0", "false", "off", "no"]) {
    const open = await reviewCreateAction(createBody(), createDeps({ env: { BETA_TOKEN_SECRET: KEY, RYNTRA_CITY_HARBOR_STOP: off } }));
    assert.equal(open.ok, true, `stop «${off}» is no stop`);
  }
});

test("Review: both coins pass the coins' own door — a pause, a step of units — before anything is offered for signing", async () => {
  const paused = { code: "COIN_PAUSED", message: "Its issuer has paused this coin." };
  let asked = null;
  const held = await reviewCreateAction(createBody(), createDeps({ coinHold: async (mints) => ((asked = mints), paused) }));
  assert.deepEqual([held.ok, held.status, held.code], [false, 409, "COIN_PAUSED"]);
  assert.deepEqual(asked, [MINE.toBase58(), USDC.toBase58()]);
  const unread = await reviewCreateAction(createBody(), createDeps({ coinHold: async () => { throw new Error("rpc"); } }));
  assert.equal(unread.code, "COIN_UNREAD", "the door not read: held, try again");
  const refusedToo = await reviewCreateAction(createBody({ mintB: Keypair.generate().publicKey.toBase58() }), createDeps({ coinHold: async () => paused }));
  assert.equal(refusedToo.code, "COIN_PAUSED", "the coin's own word comes first, also where the build failed");
  assert.equal((await reviewCreateAction(createBody(), createDeps({ coinHold: async () => null }))).ok, true);
});

test("Review: the start price is set against the market's — far, it carries one warning; near, or unpriced, nothing", async () => {
  const far = await reviewCreateAction(createBody(), createDeps({ marketUsd: async () => ({ [MINE.toBase58()]: 0.4, [USDC.toBase58()]: 1 }) }));
  assert.equal(far.ok, true, JSON.stringify(far));
  assert.equal(far.value.startGap.far, true);
  assert.ok(Math.abs(far.value.startGap.pct - 25) < 0.01, "0.5 against the market's 0.4: 25 % above");
  const near = await reviewCreateAction(createBody(), createDeps({ marketUsd: async () => ({ [MINE.toBase58()]: 0.502, [USDC.toBase58()]: 1 }) }));
  assert.equal(near.value.startGap.far, false);
  assert.equal((await reviewCreateAction(createBody(), createDeps({ marketUsd: async () => ({}) }))).value.startGap, null);
  assert.equal((await reviewCreateAction(createBody(), createDeps({ marketUsd: async () => { throw new Error("down"); } }))).value.startGap, null, "the market not read: no warning, no refusal");
  assert.equal((await reviewCreateAction(createBody(), createDeps())).value.startGap, null);
});

test("the route: «Create a pool» is reviewed by the engine's own Review, which holds the stop and the coins' door", () => {
  const route = readFileSync(new URL("../../../app/api/liquidity/create/route.ts", import.meta.url), "utf8");
  assert.match(route, /const reviewed = await reviewCreateAction\(door\.body\);/);
  const server = readFileSync(new URL("./actions.server.ts", import.meta.url), "utf8");
  assert.match(server, /coinHold: \(mints\) => mintsCoinHold\(mints\)/);
  assert.match(server, /marketUsd: \(mints\) => jupiterUsd\(mints\)/);
});
