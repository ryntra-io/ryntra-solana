/**
 * The surface of earning on DLMM Pro, with no network: its gate, its coins, its seal, its Review and relay,
 * and the agent's pass — on the moments of the chain the rehearsal froze (the build deployed on mainnet, in LiteSVM)
 * and with the rehearsal's own keys, which exist nowhere else.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { ZAP_PROGRAM_ID } from "@meteora-ag/zap-sdk-v2";

import { readFixture, rpcConnection, snapshotSource, toBase58 } from "../core/venues/meteora-dlmm-pro/fixture-kit.mjs";

const { coinKindOf, earnProCoins, pierPairOf, SOL_MINT } = await import("./coins.ts");
const { EARN_PRO_ACTIONS, earnProAnyPool, earnProGate, earnProStopped, earnProZapOpen, heldByStop } = await import("./gate.ts");
const { PRO_CARE_PENDING_MS, PRO_CARE_STOP_PCTS, STOP_OUTSIDE_BOUND_PCT, inTokenY, lamportsInTokenY, outsideWatchOf, proCareAction, proCareDay, proCareKey, settleExit, stopBelowOf, stopConfirmed, watchOf, withEvent, PRO_CARE_EVENTS_KEPT } = await import("./care.ts");
const { checkEarnProSigned, digestOf, issueEarnProTicket, readEarnProTicket, openCosigners, withoutComputeBudget } = await import("./ticket.ts");
const { readBoats, readPier, readPiers, lamportsOf, priceOfTick } = await import("./piers.server.ts");
const { proBinsAnswer, readProBins } = await import("./bins.server.ts");
const { stepBpsOfSpacing } = await import("../earn-pools/bins.ts");
const { EARN_PRO_MIN_LAMPORTS, parseEarnProReview, reviewEarnPro, submitEarnPro } = await import("./actions.server.ts");
const { actAsAgent, holdProCare, proCareGate, proCareMinute, proCareStep, proCaresOf, recordProCare, endProCare } = await import("./care.server.ts");
const { earnProPiersAnswer, earnProPositionsAnswer } = await import("./service.server.ts");
const { earnProVenue, DlmmProRefusal, DLMM_PRO_PROGRAM } = await import("./venue.server.ts");
const { EarnBinsResponseSchema, EarnProPiersResponseSchema, EarnProPositionsResponseSchema, EarnProReviewRequestSchema, EarnProSummarySchema } = await import("../api/v1/contract.ts");
const { createMemoryGuardStore } = await import("../guard/store.ts");
const { envKey } = await import("../launch/signer/env.server.ts");

const fixture = readFixture(new URL("../core/venues/meteora-dlmm-pro/fixtures/earn-rehearsal.json.gz", import.meta.url));
const { who, addresses } = fixture;
/* The test keys, each from a fixed 32-byte seed: the recorded answers and the pinned bytes name the addresses they give. */
const SEEDS = {
  "a-bare-owner": "9bffb53dcfa05b0bd7018fa59effff8ac696d39e5677a7dd37df5b308c1cc250",
  "a-bare-receiver": "7e5dbb723148a83692b9462b696091cca91ea8ec3273670aa76761701fb28d66",
  "a-fresh-nft": "718d8f9c965197b2d398a9046c7e5913569b50c0e8bff85b2396355d4244ade5",
  "a-fresh-zap-nft": "e9df870b9ae48478fb2d766ffe7a0d65311c318a1e0b1ffc73f9c153b55fcd4b",
  "a-fresh-zap-nft-2": "79b6ff0e2d2dd2777eb8aa622f4dfc9feae6217a0e6efe0dbf23e266ca008224",
  "a-stranger": "e0bdf57385f597390c8cca48664dc2d6e439e2415ba45811d5bf44c68d94b622",
  "agent": "a60dc5edd8b90e7b1d3db55773285d8716db4b3df5f6764dcd932df757aa7833",
  "another-zap-wallet": "ffbe61734ff9cbadd16565d2c53cec847a1db36879b4355151d23b3b6d53eb91",
  "person": "e11c550f19fa961e9b2c336575660a3148959c2e32961d2dc044f29d41da8712",
  "stranger": "2b775601ad0b7f94b09ce90a9c11ba91236d3b07bd88ff8f35036ea71d456cba",
  "zap-nft-named": "37a9f6fd98439496e8b493fef1a49ccc28fd5a8bd1fd0213ba8fd0c165972447",
  "zap-nft-other": "917dd4756bb315dcaa769068963781acd7a896d58fac720688bc1d7ee2dcecfa",
};
const keyOf = (name) => Keypair.fromSeed(Buffer.from(SEEDS[name], "hex"));
const person = keyOf("person");
const agent = keyOf("agent");
assert.equal(person.publicKey.toBase58(), who.person);
assert.equal(agent.publicKey.toBase58(), who.agent);

/* The stand's referral owner is a devnet deployment's own word. */
process.env.RYNTRA_EARN_PRO_DEVNET_REFERRAL = who.referral;
/* The door asks the deployment's own gate: this test is a devnet deployment. */
process.env.RYNTRA_EARN_PRO = "devnet";
const ENV = Object.freeze({
  RYNTRA_EARN_PRO: "devnet",
  /* The stand's pool is of SOL against USDC at mainnet's address: on devnet a deployment names its coin. */
  RYNTRA_EARN_PRO_DEVNET_COIN: `${addresses.usdc}:USDC`,
  BETA_TOKEN_SECRET: "a-test-secret-of-enough-length",
  RYNTRA_AGENT_CARE: "devnet",
  RYNTRA_AGENT_CARE_AGENT: who.agent,
  RYNTRA_AGENT_MANDATE_KEY: JSON.stringify([...agent.secretKey]),
});

/** A frozen moment that also takes what is sent to it: every send is kept and reads as confirmed. */
/** The person's own wrapped-SOL account, empty, as the owner's first collect in SOL leaves it. */
function wrappedSolOf(owner) {
  const data = Buffer.alloc(165);
  new PublicKey("So11111111111111111111111111111111111111112").toBuffer().copy(data, 0);
  new PublicKey(owner).toBuffer().copy(data, 32);
  data.writeUInt8(1, 108);
  data.writeUInt32LE(1, 109);
  data.writeBigUInt64LE(2_039_280n, 113);
  return { [getAssociatedTokenAddressSync(new PublicKey("So11111111111111111111111111111111111111112"), new PublicKey(owner), true).toBase58()]: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", lamports: 2_039_280, data: data.toString("base64") } };
}

function at(moment, extra = {}) {
  const sent = [];
  const snapshot = { ...fixture.snapshots[moment], accounts: { ...fixture.snapshots[moment].accounts, ...extra } };
  const source = {
    ...snapshotSource(snapshot, {}, () => ({ err: null, logs: [], unitsConsumed: 0, accounts: null, returnData: null })),
    send: (bytes) => {
      const tx = VersionedTransaction.deserialize(bytes);
      sent.push(tx);
      return toBase58(tx.signatures[0]);
    },
    status: () => ({ slot: 1, confirmations: null, err: null, confirmationStatus: "confirmed" }),
  };
  const connection = rpcConnection(source);
  return { connection, venue: earnProVenue("devnet", connection), sent };
}
const signedBy = (wire, signer) => {
  const tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
  tx.sign([signer]);
  return Buffer.from(tx.serialize()).toString("base64");
};

/* ------------------------------------------------------------------ the gate, the coins */

test("every switch of the gate reads «open, until `closed`»: a missing variable means open", async () => {
  const gate = await import("./gate.ts");
  const switches = [
    ["RYNTRA_EARN_PRO", (env) => gate.earnProGate(env).open],
    ["RYNTRA_EARN_PRO_SHAPE", gate.earnProShapeOpen],
    ["RYNTRA_EARN_PRO_WAVE", gate.earnProWaveOpen],
    ["RYNTRA_EARN_PRO_ANY_POOL", gate.earnProAnyPool],
    ["RYNTRA_EARN_PRO_STOCKS", gate.earnProStocks],
    ["RYNTRA_EARN_PRO_ZAP", (env) => gate.earnProZapOpen(env, who.person)],
  ];
  for (const [name, open] of switches) {
    assert.equal(open({}), true, `${name}: unset is open`);
    assert.equal(open({ [name]: "" }), true, `${name}: empty is open`);
    for (const value of ["closed", "CLOSED", " Closed "]) assert.equal(open({ [name]: value }), false, `${name}=${value} is the emergency switch`);
  }
  /* The stop is the one switch of the other kind: set to anything, new money stops — taking out never does. */
  assert.equal(gate.earnProStopped({}), false);
});

test("the surface is open on mainnet until `closed`; mainnet waits for the venue's own word; the stop holds only what brings money in", () => {
  assert.deepEqual(earnProGate({}), { open: true, network: "mainnet" }, "a missing variable means open");
  for (const value of ["closed", " CLOSED ", "Closed"]) assert.deepEqual(earnProGate({ RYNTRA_EARN_PRO: value }), { open: false, reason: "closed" }, value);
  for (const value of ["", "open", "on", "anything"]) assert.deepEqual(earnProGate({ RYNTRA_EARN_PRO: value }), { open: true, network: "mainnet" }, value);
  assert.deepEqual(earnProGate({}, false), { open: false, reason: "owner-word" });
  assert.deepEqual(earnProGate({ RYNTRA_EARN_PRO: "devnet" }), { open: true, network: "devnet" });
  assert.deepEqual(earnProGate({ RYNTRA_EARN_PRO: "mainnet" }), { open: true, network: "mainnet" });
  assert.deepEqual(earnProGate({ RYNTRA_EARN_PRO: "mainnet" }, false), { open: false, reason: "owner-word" });
  assert.equal(earnProStopped({}), false);
  assert.equal(earnProStopped({ RYNTRA_EARN_PRO_STOP: "1" }), true);
  assert.deepEqual(EARN_PRO_ACTIONS.filter(heldByStop), ["open", "compound", "care_on"]);
  assert.deepEqual(EARN_PRO_ACTIONS.filter((action) => !heldByStop(action)), ["collect", "leave", "close", "care_off"]);
});

test("a pier is SOL against a coin Earn knows — any other pool is not one", () => {
  const mainnet = earnProCoins("mainnet");
  assert.deepEqual(mainnet.map((coin) => coin.symbol), ["SOL", "USDC", "JupSOL", "INF", "JitoSOL"]);
  const usdc = mainnet[1].mint;
  assert.equal(pierPairOf(mainnet, SOL_MINT, usdc).solIsX, true);
  assert.equal(pierPairOf(mainnet, usdc, SOL_MINT).solIsX, false);
  assert.equal(pierPairOf(mainnet, usdc, mainnet[2].mint), null, "no SOL on either side");
  assert.equal(pierPairOf(mainnet, SOL_MINT, who.stranger), null, "a coin nobody checked");
  assert.equal(pierPairOf(mainnet, SOL_MINT, SOL_MINT), null);
  assert.equal(earnProCoins("devnet").length, 2);
  assert.deepEqual(earnProCoins("devnet", { RYNTRA_EARN_PRO_DEVNET_COIN: `${who.stranger}:TEST` }).at(-1), { mint: who.stranger, symbol: "TEST", kind: "test" });
  assert.equal(earnProCoins("devnet", { RYNTRA_EARN_PRO_DEVNET_COIN: "not-an-address:TEST" }).length, 2);
  assert.equal(earnProCoins("devnet", { RYNTRA_EARN_PRO_DEVNET_COIN: `${who.stranger}:<b>` }).length, 2);
  /* Where a deployment opened any pool, SOL against a coin nobody checked is a pier — that coin `other`. */
  const named = (mint) => (mint === who.stranger ? "MET" : "?");
  assert.deepEqual(pierPairOf(mainnet, SOL_MINT, who.stranger, named), { x: mainnet[0], y: { mint: who.stranger, symbol: "MET", kind: "other" }, solIsX: true });
  assert.equal(pierPairOf(mainnet, who.stranger, SOL_MINT, named).solIsX, false);
  assert.equal(pierPairOf(mainnet, usdc, who.stranger, named), null, "a pool without SOL is never one: an opening is paid in SOL");
  assert.equal(pierPairOf(mainnet, who.stranger, who.stranger, named), null);
  assert.equal(pierPairOf(mainnet, SOL_MINT, usdc, named).y.kind, "dollar", "a coin Earn knows stays what it is");
});

test("any pool of SOL is a pier — open by default, `closed` only an emergency switch; named from the catalogue, looked after by an agent as any", async () => {
  assert.equal(earnProAnyPool({}), true, "open: the code's own state");
  assert.equal(earnProAnyPool({ RYNTRA_EARN_PRO_ANY_POOL: "1" }), true, "anything but «closed» is open");
  assert.equal(earnProAnyPool({ RYNTRA_EARN_PRO_ANY_POOL: "open" }), true);
  assert.equal(earnProAnyPool({ RYNTRA_EARN_PRO_ANY_POOL: "closed" }), false, "the emergency switch");
  assert.equal(earnProAnyPool({ RYNTRA_EARN_PRO_ANY_POOL: " CLOSED " }), false);
  /* The stand's pool is SOL against a coin this devnet deployment does not name: the switch closed, it is no pier. */
  const { connection } = at("caring");
  const plain = { RYNTRA_EARN_PRO: "devnet", RYNTRA_EARN_PRO_ANY_POOL: "closed", BETA_TOKEN_SECRET: ENV.BETA_TOKEN_SECRET, RYNTRA_AGENT_CARE: "devnet", RYNTRA_AGENT_CARE_AGENT: who.agent, RYNTRA_AGENT_MANDATE_KEY: ENV.RYNTRA_AGENT_MANDATE_KEY };
  assert.deepEqual((await readPiers("devnet", { env: plain, connection })).piers, []);
  /* Nothing set: it is a pier, as every pool of SOL is. */
  const { RYNTRA_EARN_PRO_ANY_POOL: _closed, ...unset } = plain;
  assert.equal((await readPiers("devnet", { env: unset, connection, names: async () => ({}) })).piers.length, 1, "open by default");
  const any = { ...plain, RYNTRA_EARN_PRO_ANY_POOL: "open" };
  const asked = [];
  const names = async (mints) => {
    asked.push(...mints);
    return { [addresses.usdc]: { symbol: "MET", name: "Meteora" } };
  };
  const { piers } = await readPiers("devnet", { env: any, connection, names });
  assert.equal(piers.length, 1);
  assert.deepEqual([piers[0].address, piers[0].x.symbol, piers[0].y.symbol, piers[0].solIsX], [addresses.pool, "SOL", "MET", true]);
  assert.deepEqual(asked, [addresses.usdc], "only the coins Earn does not know are asked for");
  assert.deepEqual(piers[0].rewards.map((reward) => reward.symbol), ["MET"], "the pool's reward is named as its coin");
  /* No catalogue: the start of the address; a name with a hate word: no pier at all. */
  assert.equal((await readPiers("devnet", { env: any, connection, names: async () => ({}) })).piers[0].y.symbol, `${addresses.usdc.slice(0, 4)}…`);
  assert.deepEqual((await readPiers("devnet", { env: any, connection, names: async () => ({ [addresses.usdc]: { symbol: "KKK", name: null } }) })).piers, []);
  /* The person's own actions stand on such a pier as on any — and an agent's care as well: the coin is watched as its price in SOL. */
  const base = { owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition };
  const collect = await reviewEarnPro({ action: "collect", ...base }, { env: any, connection });
  assert.equal(collect.ok, true, JSON.stringify(collect));
  const leave = await reviewEarnPro({ action: "leave", ...base }, { env: any, connection });
  assert.equal(leave.ok, true, JSON.stringify(leave));
  const care = await reviewEarnPro({ action: "care_on", ...base, stopPct: 10 }, { env: any, connection });
  assert.equal(care.ok, true, JSON.stringify(care));
  assert.equal(care.value.summary.stopUnit, "SOL", "a coin Earn has no list for is watched in SOL");
  /* The switch closed again: no new money there — but what the person holds is shown and taken out, never held in. */
  const reopen = await reviewEarnPro({ action: "open", owner: who.person, pool: addresses.pool, goal: "near", style: "balanced", lamports: "1000000000" }, { env: plain, connection });
  assert.deepEqual([reopen.ok, reopen.code], [false, "NOT_A_PIER"]);
  assert.equal((await reviewEarnPro({ action: "compound", ...base }, { env: plain, connection })).code, "NOT_A_PIER");
  assert.equal((await reviewEarnPro({ action: "care_on", ...base, stopPct: 0 }, { env: plain, connection })).code, "NOT_A_PIER");
  for (const action of ["collect", "leave", "care_off"]) {
    const out = await reviewEarnPro({ action, ...base }, { env: plain, connection });
    assert.equal(out.ok, true, `${action}: ${JSON.stringify(out)}`);
  }
  const boats = await readBoats("devnet", who.person, null, { env: plain, connection });
  assert.deepEqual(boats.map((boat) => boat.nftMint), [addresses.personPosition], "a position held in such a pool is shown");
  /* The routes' answer carries the pier in the contract's own shape. */
  const answer = await earnProPiersAnswer(any, { connection, names });
  assert.equal(EarnProPiersResponseSchema.safeParse(answer).success, true, JSON.stringify(EarnProPiersResponseSchema.safeParse(answer).error?.issues));
});

/* ------------------------------------------------------------------ the piers and the boats, from the chain */

test("the piers are read from the chain: price, fee, depth in SOL, the reward — and a pool of an unknown coin is left out", async () => {
  const { connection } = at("caring");
  const { piers } = await readPiers("devnet", { env: ENV, connection });
  assert.equal(piers.length, 1);
  const [pier] = piers;
  assert.equal(pier.address, addresses.pool);
  assert.deepEqual([pier.x.symbol, pier.y.symbol, pier.solIsX, pier.tickSpacing, pier.takesDeposits], ["SOL", "USDC", true, 10, true]);
  assert.ok(Math.abs(pier.price - 150) < 3 && pier.feeBps === 25, `${pier.price} · ${pier.feeBps}`);
  assert.ok(BigInt(pier.depthLamports) > 800_000_000_000n, `${pier.depthLamports} lamports deep`);
  assert.deepEqual(pier.rewards.map((reward) => [reward.symbol, reward.perDayRaw, reward.running]), [["USDC", "864000000", true]]);
  assert.deepEqual((await readPiers("devnet", { env: { RYNTRA_EARN_PRO: "devnet", RYNTRA_EARN_PRO_ANY_POOL: "closed" }, connection })).piers, [], "without the coin named and «any pool» closed, the pool is no pier");
  assert.equal((await readPiers("devnet", { env: { RYNTRA_EARN_PRO: "devnet" }, connection, names: async () => ({}) })).piers.length, 1, "by default it is a pier all the same");
  assert.equal(pier.hold, null, "a classic coin holds nothing back");
  assert.equal(lamportsOf(pier, 1_000_000_000n, 150_000_000n) > 1_900_000_000n, true);
  assert.ok(Math.abs(priceOfTick(pier.tickId, 9, 6) - pier.price) / pier.price < 0.0002);
});

test("a wallet's boats: worth, the fees, the reward, and whether an agent looks after each", async () => {
  const { connection } = at("caring");
  const boats = await readBoats("devnet", who.person, who.agent, { env: ENV, connection });
  assert.equal(boats.length, 1);
  const [boat] = boats;
  assert.deepEqual([boat.nftMint, boat.pool, boat.inRange, boat.cared, boat.empty], [addresses.personPosition, addresses.pool, true, true, false]);
  assert.ok(boat.lowerPrice < 150 && boat.upperPrice > 150 && boat.ranges >= 2 && boat.ranges <= 7);
  assert.ok(BigInt(boat.worth.lamports) > 1_500_000_000n && BigInt(boat.fees.lamports) > 0n, JSON.stringify(boat.worth));
  assert.deepEqual(boat.rewards.map((reward) => [reward.symbol, reward.running]), [["USDC", true]]);
  assert.equal((await readBoats("devnet", who.person, null, { env: ENV, connection }))[0].cared, false, "where no agent is offered, nothing is cared for");
  assert.deepEqual(await readBoats("devnet", who.stranger, who.agent, { env: ENV, connection }), []);
});

test("a pier's liquidity by price: the steps around the price in the contract's shape, the market's price beside them, null for no pool, closed with the surface", async () => {
  const { connection } = at("caring");
  const market = async (mints) => ({ [mints[0]]: 150, [mints[1]]: 1 });
  const answer = await readProBins("devnet", addresses.pool, 20, { connection, env: ENV, market, now: () => 1_763_000_000_000 });
  assert.equal(EarnBinsResponseSchema.safeParse({ ...answer, bins: [...answer.bins] }).success, true);
  assert.equal(answer.venue, "pro");
  assert.equal(answer.rent, null);
  assert.equal(answer.bins.length, 41);
  assert.equal(answer.bins[20].offset, 0);
  assert.equal(answer.bins[20].id, answer.activeId);
  assert.ok(Math.abs(answer.stepBps - stepBpsOfSpacing(10)) < 1e-12 && answer.stepBps > 10 && answer.stepBps < 10.01);
  /* Each step is the spacing's ratio above the last; the price stands inside the step at offset 0. */
  assert.ok(Math.abs(answer.bins[21].price / answer.bins[20].price - (1 + answer.stepBps / 10_000)) < 1e-9);
  assert.ok(answer.bins[20].price <= answer.price && answer.price < answer.bins[21].price);
  assert.ok(answer.bins.slice(0, 20).every((bin) => bin.x === "0") && answer.bins.slice(21).every((bin) => bin.y === "0"));
  assert.ok(answer.bins.some((bin) => bin.x !== "0") && answer.bins.some((bin) => bin.y !== "0"));
  assert.equal(answer.market.price, 150);
  assert.ok(Math.abs(answer.market.gapPct - (answer.price / 150 - 1) * 100) < 1e-9);
  /* Jupiter silent, or a network it does not price: the bins stand without a market price. */
  const silent = await readProBins("devnet", addresses.pool, 20, { connection, env: ENV, market: async () => Promise.reject(new Error("down")) });
  assert.deepEqual(silent.market, { price: null, gapPct: null, seen: "unread" }, "asked, and nothing came back");
  assert.deepEqual((await readProBins("devnet", addresses.pool, 20, { connection, env: ENV })).market, { price: null, gapPct: null, seen: "none" }, "devnet: no market to ask");
  assert.equal(answer.market.seen, "read");
  assert.equal(await readProBins("devnet", addresses.usdc, 20, { connection, env: ENV }), null);
  await assert.rejects(() => readProBins("devnet", addresses.pool, 20, { connection, env: {} }), /not served/);
  /* A venue of the server's own: one read at a time for a pool and a width, the answer kept — «no pool» too. */
  let reads = 0;
  const steps = { pool: addresses.sol, tokenX: { mint: addresses.sol, decimals: 9 }, tokenY: { mint: addresses.usdc, decimals: 6 }, tickSpacing: 10, tickId: 5, hereTickId: 0, price: 1, steps: [{ offset: 0, tickLowerId: 0, tickUpperId: 10, price: 1, xRaw: "1", yRaw: "1" }] };
  const venue = { bins: { around: async () => ((reads += 1), await new Promise((resolve) => setTimeout(resolve, 5)), steps) } };
  const [first, second] = await Promise.all([readProBins("devnet", addresses.sol, 7, { venue, env: ENV, market: async () => ({}) }), readProBins("devnet", addresses.sol, 7, { venue, env: ENV, market: async () => ({}) })]);
  assert.deepEqual([reads, first === second, first.bins.length], [1, true, 1]);
  await readProBins("devnet", addresses.sol, 7, { venue, env: ENV });
  assert.equal(reads, 1, "kept twenty seconds");
  await readProBins("devnet", addresses.sol, 8, { venue, env: ENV, market: async () => ({}) });
  assert.equal(reads, 2, "another width is another read");
  let misses = 0;
  const none = { bins: { around: async () => ((misses += 1), Promise.reject(new DlmmProRefusal("NO_POOL", "none"))) } };
  assert.deepEqual([await readProBins("devnet", addresses.usdc, 9, { venue: none, env: ENV }), await readProBins("devnet", addresses.usdc, 9, { venue: none, env: ENV }), misses], [null, null, 1]);
  /* A chain that did not answer is not kept: the next read asks again. */
  let fails = 0;
  const down = { bins: { around: async () => ((fails += 1), Promise.reject(new Error("rpc down"))) } };
  await assert.rejects(() => readProBins("devnet", addresses.pool, 9, { venue: down, env: ENV }), /rpc down/);
  await assert.rejects(() => readProBins("devnet", addresses.pool, 9, { venue: down, env: ENV }), /rpc down/);
  assert.equal(fails, 2);
  assert.equal(proBinsAnswer({ pool: addresses.pool, tokenX: { mint: addresses.sol, decimals: 9 }, tokenY: { mint: addresses.usdc, decimals: 6 }, tickSpacing: 10, tickId: 5, hereTickId: 0, price: 1, steps: [] }, {}, 0).at, "1970-01-01T00:00:00.000Z");
});

test("the routes' answers are the contract's own shapes, and null where the surface is closed", async () => {
  const { connection } = at("caring");
  const store = createMemoryGuardStore();
  const piers = await earnProPiersAnswer(ENV, { connection });
  assert.equal(EarnProPiersResponseSchema.safeParse(piers).success, true, JSON.stringify(EarnProPiersResponseSchema.safeParse(piers).error?.issues));
  assert.equal(piers.care, true);
  await recordProCare({ owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, stopBelow: 135 }, { env: ENV, connection, store, now: () => 1_000 });
  const positions = await earnProPositionsAnswer(who.person, ENV, { connection, now: () => 2_000, care: { store } });
  assert.equal(EarnProPositionsResponseSchema.safeParse(positions).success, true, JSON.stringify(EarnProPositionsResponseSchema.safeParse(positions).error?.issues));
  assert.deepEqual(positions.positions[0].care, { status: "working", stoppedBy: null, stopBelow: 135, claimedInY: 0, lastAt: null });
  /* An approval not on the chain yet — held before the relay — says nothing on the boat, never «taken back». */
  await holdProCare({ owner: who.holder, pool: addresses.pool, nftMint: addresses.holderPosition, stopBelow: null }, { env: ENV, store, now: () => 1_000 });
  const theirs = await earnProPositionsAnswer(who.holder, ENV, { connection, now: () => 2_000, care: { store } });
  assert.equal(theirs.positions.find((boat) => boat.nftMint === addresses.holderPosition)?.care, null);
  /* The agent's key away: no care is offered, yet the boat still shows its agent — and can take it back. */
  const keyless = await earnProPositionsAnswer(who.person, { ...ENV, RYNTRA_AGENT_MANDATE_KEY: undefined }, { connection, now: () => 2_000, care: { store } });
  assert.deepEqual([keyless.care, keyless.positions[0].cared], [false, true]);
  assert.equal(await earnProPiersAnswer({ RYNTRA_EARN_PRO: "closed" }, { connection }), null);
  assert.equal((await earnProPositionsAnswer(who.person, { RYNTRA_EARN_PRO: "mainnet" }, { connection }))?.network, "mainnet", "mainnet answers once the code opened it (D-M4)");
  assert.equal((await earnProPiersAnswer({ ...ENV, RYNTRA_AGENT_CARE: undefined }, { connection })).care, false, "the piers work where no agent is offered");
});

/* ------------------------------------------------------------------ the seal */

test("a ticket is read back only as this server sealed it, and only while its transactions live", () => {
  const input = { network: "devnet", owner: who.person, action: "open", pool: addresses.pool, nftMint: addresses.personPosition, messages: ["a".repeat(64)], cosign: null, stopBelow: null };
  const ticket = issueEarnProTicket(input, ENV, 1_000_000);
  const read = readEarnProTicket(ticket, ENV, 1_000_500);
  assert.equal(read.ok && read.ticket.owner === who.person && read.ticket.expiresAt === 1_000_000 + 30_000, true);
  assert.deepEqual(readEarnProTicket(ticket, ENV, 1_031_000), { ok: false, code: "TICKET_EXPIRED" });
  assert.deepEqual(readEarnProTicket(`${ticket.slice(0, -2)}xx`, ENV, 1_000_500), { ok: false, code: "TICKET_INVALID" });
  assert.deepEqual(readEarnProTicket(ticket, { BETA_TOKEN_SECRET: "another-secret-of-enough-length" }, 1_000_500), { ok: false, code: "TICKET_INVALID" });
  assert.equal(issueEarnProTicket(input, {}, 1_000_000), null, "no key, no ticket");
  for (const broken of [{ action: "drain" }, { messages: [] }, { messages: ["zz"] }, { network: "testnet" }, { stopBelow: -1 }, { owner: "x" }]) {
    assert.deepEqual(readEarnProTicket(issueEarnProTicket({ ...input, ...broken }, ENV, 1_000_000), ENV, 1_000_500), { ok: false, code: "TICKET_INVALID" }, JSON.stringify(broken));
  }
});

/* ------------------------------------------------------------------ a Review and its relay */

test("a request is a Review's only as the contract shapes it", () => {
  const open = { action: "open", owner: who.person, pool: addresses.pool, goal: "near", style: "balanced", lamports: "2000000000" };
  assert.deepEqual(parseEarnProReview(open), open);
  assert.equal(EarnProReviewRequestSchema.safeParse(open).success, true);
  assert.equal(parseEarnProReview({ ...open, goal: "custom" }), null, "a shape of one's own names its columns");
  for (const broken of [{ goal: "moon" }, { style: "wide" }, { lamports: "2e9" }, { lamports: 2 }, { owner: "me" }, { action: "drain" }]) {
    assert.equal(parseEarnProReview({ ...open, ...broken }), null, JSON.stringify(broken));
    assert.equal(EarnProReviewRequestSchema.safeParse({ ...open, ...broken }).success, false, JSON.stringify(broken));
  }
  assert.equal(parseEarnProReview({ action: "leave", owner: who.person, pool: addresses.pool }), null, "a position's action names the position");
  assert.equal(parseEarnProReview({ action: "care_on", owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, stopPct: 5 }), null);
  assert.deepEqual([...PRO_CARE_STOP_PCTS], [0, 10, 25]);
});

test("a shape of one's own is the goal `custom` with its 32 columns — served only where the deployment opened it, and reviewed as any opening", async () => {
  const columns = [1, 1, 2, 2, 3, 3, 4, 5, 6, 7, 8, 8, 7, 6, 5, 4, 4, 5, 6, 7, 8, 8, 7, 6, 5, 4, 3, 3, 2, 2, 1, 1];
  const open = { action: "open", owner: who.person, pool: addresses.pool, goal: "custom", style: "balanced", lamports: "1000000000", columns };
  assert.deepEqual(parseEarnProReview(open), open);
  assert.equal(EarnProReviewRequestSchema.safeParse(open).success, true);
  for (const broken of [{ columns: undefined }, { columns: columns.slice(1) }, { columns: columns.map((cells, index) => (index ? cells : 9)) }, { columns: [...Array(16).fill(0), ...columns.slice(16)] }, { columns: "1".repeat(32) }]) {
    assert.equal(parseEarnProReview({ ...open, ...broken }), null, JSON.stringify(broken));
  }
  assert.equal(parseEarnProReview({ ...open, goal: "near" }), null, "a goal takes no columns");
  assert.equal(EarnProReviewRequestSchema.safeParse({ ...open, columns: [...columns, 1] }).success, false);
  assert.equal(EarnProReviewRequestSchema.safeParse({ ...open, columns: columns.map(() => 9) }).success, false);

  const { connection } = at("poolOpen");
  const closed = await reviewEarnPro(parseEarnProReview(open), { env: { ...ENV, RYNTRA_EARN_PRO_SHAPE: "closed" }, connection });
  assert.deepEqual([closed.ok, closed.status, closed.code], [false, 404, "EARN_PRO_CLOSED"], "closed only when the emergency switch sets closed");
  const closedUpper = await reviewEarnPro(parseEarnProReview(open), { env: { ...ENV, RYNTRA_EARN_PRO_SHAPE: "CLOSED" }, connection });
  assert.deepEqual([closedUpper.ok, closedUpper.status, closedUpper.code], [false, 404, "EARN_PRO_CLOSED"], "emergency switch is case-insensitive");
  const reviewed = await reviewEarnPro(parseEarnProReview(open), { env: ENV, connection, now: () => 5_000_000 });
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  const { summary } = reviewed.value;
  assert.equal(EarnProSummarySchema.safeParse(summary).success, true);
  assert.equal(reviewed.value.transactions.length, 2, "the pool's swap, then the opening with its deposit");
  /* Two humps stacked: a range per layer of each, never more than a position of one's own takes. */
  assert.ok(summary.ranges >= 2 && summary.ranges <= 15, `${summary.ranges} ranges`);
  assert.ok(summary.lowerPrice < 150 && summary.upperPrice > 150 && summary.depositLamports > 0);
  const teeth = Array.from({ length: 32 }, (_, index) => (index % 2 ? 1 : 8));
  const detailed = await reviewEarnPro(parseEarnProReview({ ...open, columns: teeth }), { env: ENV, connection });
  assert.deepEqual([detailed.ok, detailed.status, detailed.code], [false, 422, "REFUSED"], "a shape too detailed for one position is refused, never flattened");
  assert.equal((await reviewEarnPro(parseEarnProReview({ ...open, goal: "near", columns: undefined }), { env: { ...ENV, RYNTRA_EARN_PRO_SHAPE: "closed" }, connection })).ok, true, "the goals stand as they were with the switch closed");
});

test("an opening from SOL alone: two transactions for one approval, what they do in numbers, and a relay that sends exactly those — once, in order", async () => {
  const { connection, sent } = at("poolOpen");
  const fresh = keyOf("a-fresh-nft");
  const reviewed = await reviewEarnPro({ action: "open", owner: who.person, pool: addresses.pool, goal: "near", style: "balanced", lamports: "2000000000" }, { env: ENV, connection, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  const { value } = reviewed;
  assert.equal(value.transactions.length, 2);
  assert.equal(EarnProSummarySchema.safeParse(value.summary).success, true, JSON.stringify(EarnProSummarySchema.safeParse(value.summary).error?.issues));
  const summary = value.summary;
  assert.equal(summary.action, "open");
  /* The rehearsal's own numbers: what went in, the band, the ranges. */
  assert.deepEqual([summary.goesIn.xRaw, summary.goesIn.yRaw, summary.bandBps, summary.ranges], [fixture.kept.open.deposit.lamports, fixture.kept.open.deposit.usdcRaw, fixture.kept.open.bandBps, fixture.kept.open.ranges]);
  assert.ok(summary.lowerPrice < 150 && summary.upperPrice > 150);
  /* What was named is what goes in, what the pool's fee on the swap takes, and what stays in the wallet: «Near price» is sized for its whole band, and about a fifth stays — said before the signature. */
  const named = 2_000_000_000n;
  assert.ok(BigInt(summary.goesIn.lamports) + BigInt(summary.staysLamports) <= named && BigInt(summary.goesIn.lamports) * 100n > named * 75n && BigInt(summary.staysLamports) * 100n < named * 25n, JSON.stringify(summary));
  assert.equal(summary.swap.referral, true);
  assert.equal(summary.nftMint, fresh.publicKey.toBase58());
  /* The bytes carry no signature: the wallet signs first. */
  for (const wire of value.transactions) assert.ok(VersionedTransaction.deserialize(Buffer.from(wire, "base64")).signatures.every((signature) => signature.every((byte) => byte === 0)));

  const signed = value.transactions.map((wire) => signedBy(wire, person));
  const relayed = await submitEarnPro({ ticket: value.ticket, signed }, { env: ENV, connection, now: () => 5_010_000, pollMs: 1 });
  assert.equal(relayed.ok, true, JSON.stringify(relayed));
  assert.deepEqual(relayed.value.results.map((result) => result.state), ["LANDED", "LANDED"]);
  assert.equal(relayed.value.settled, true);
  assert.equal(sent.length, 2);
  /* The opening went out with the fresh key's signature beside the wallet's — added after the wallet's, by the relay. */
  assert.equal(sent[1].signatures.length, 2);
  assert.ok(sent[1].signatures.every((signature) => signature.some((byte) => byte !== 0)));
  assert.equal(sent[1].message.staticAccountKeys[1].toBase58(), fresh.publicKey.toBase58());

  /* What the relay refuses, before anything is sent. */
  const before = sent.length;
  const refusal = async (body, now = 5_010_000, env = ENV) => {
    const answer = await submitEarnPro(body, { env, connection, now: () => now, pollMs: 1 });
    return answer.ok ? "sent" : answer.code;
  };
  assert.equal(await refusal({ ticket: value.ticket, signed: [signed[1], signed[0]] }), "SIGNED_MISMATCH", "another order");
  assert.equal(await refusal({ ticket: value.ticket, signed: [signed[0]] }), "SIGNED_MISMATCH", "one short");
  assert.equal(await refusal({ ticket: value.ticket, signed: value.transactions }), "NOT_SIGNED", "unsigned");
  /* A signature in the wallet's slot that is not the wallet's: another key's over the same message. */
  const forged = value.transactions.map((wire) => {
    const tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    const other = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    other.message.staticAccountKeys[0] = keyOf("stranger").publicKey;
    other.sign([keyOf("stranger")]);
    tx.signatures[0] = other.signatures[0];
    return Buffer.from(tx.serialize()).toString("base64");
  });
  assert.equal(await refusal({ ticket: value.ticket, signed: forged }), "NOT_SIGNED", "signed by another wallet");
  const other = await reviewEarnPro({ action: "open", owner: who.person, pool: addresses.pool, goal: "even", style: "calm", lamports: "1000000000" }, { env: ENV, connection, now: () => 5_000_000 });
  assert.equal(await refusal({ ticket: value.ticket, signed: other.value.transactions.map((wire) => signedBy(wire, person)) }), "SIGNED_MISMATCH", "another Review's bytes");
  assert.equal(await refusal({ ticket: value.ticket, signed }, 5_031_000), "TICKET_EXPIRED");
  assert.equal(await refusal({ ticket: `${value.ticket}x`, signed }), "TICKET_INVALID");
  assert.equal(await refusal({ ticket: value.ticket, signed }, 5_010_000, { ...ENV, RYNTRA_EARN_PRO: "off" }), "EARN_PRO_CLOSED");
  assert.equal(await refusal({ ticket: value.ticket, signed }, 5_010_000, { ...ENV, RYNTRA_EARN_PRO_STOP: "1" }), "EARN_PRO_STOPPED");
  assert.equal(await refusal({ ticket: value.ticket }), "BAD_REQUEST");
  assert.equal(sent.length, before, "nothing of it was sent");
});

test("what a Review refuses before it builds: closed, stopped, too little, too much, not a pier, a wallet that cannot pay", async () => {
  const { connection } = at("poolOpen");
  const open = { action: "open", owner: who.person, pool: addresses.pool, goal: "even", style: "calm", lamports: "1000000000" };
  const code = async (input, env = ENV) => {
    const answer = await reviewEarnPro(input, { env, connection });
    return answer.ok ? "built" : `${answer.status} ${answer.code}`;
  };
  assert.equal(await code(open), "built");
  assert.equal(await code(open, { RYNTRA_EARN_PRO: "closed" }), "404 EARN_PRO_CLOSED");
  assert.equal(await code(open, { ...ENV, RYNTRA_EARN_PRO: "mainnet" }), "built", "mainnet is open once the code opened it (D-M4)");
  assert.equal(await code(open, { ...ENV, RYNTRA_EARN_PRO_STOP: "yes" }), "403 EARN_PRO_STOPPED");
  assert.equal(await code(open, { ...ENV, BETA_TOKEN_SECRET: undefined }), "503 UNAVAILABLE", "no key to seal with");
  assert.equal(EARN_PRO_MIN_LAMPORTS, 1n, "no minimum of Ryntra's");
  assert.equal(await code({ ...open, lamports: "1" }), "422 AMOUNT_LOW", "too little for both sides of the price: the pool's own refusal");
  assert.equal(await code({ ...open, lamports: "40000000" }), "built", "0.04 SOL — under the old 0.05 — builds where the pool takes it");
  assert.notEqual(await code({ ...open, lamports: "10000000001" }), "422 AMOUNT_HIGH", "no ceiling on an opening");
  assert.equal(await code({ ...open, pool: who.stranger }), "404 NOT_A_PIER");
  assert.equal(await code(open, { ...ENV, RYNTRA_EARN_PRO_DEVNET_COIN: undefined, RYNTRA_EARN_PRO_ANY_POOL: "closed" }), "404 NOT_A_PIER", "a pool of a coin Earn does not know, «any pool» closed");
  assert.equal(await code(open, { ...ENV, RYNTRA_EARN_PRO_DEVNET_COIN: undefined }), "built", "by default any pool of SOL takes an opening");
  assert.equal(await code({ ...open, owner: who.stranger, lamports: "9000000000" }), "built", "the stand's stranger holds 50 SOL");
  assert.equal(await code({ ...open, owner: addresses.usdc }), "422 BALANCE_LOW");
});

test("the position's own actions: what was earned in one approval, leaving in one approval, the care given and taken back — and the stop never holds money in", async () => {
  const { connection } = at("caring");
  const base = { owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition };
  const review = (action, more = {}, env = ENV) => reviewEarnPro({ action, ...base, ...more }, { env, connection });
  const collect = await review("collect");
  assert.equal(collect.ok, true, JSON.stringify(collect));
  assert.equal(collect.value.transactions.length, 2, "the fees, and the reward");
  assert.deepEqual([collect.value.summary.fees.xRaw, collect.value.summary.fees.yRaw], [fixture.kept.careFees.toOwner.lamportsWrapped, fixture.kept.careFees.toOwner.usdcRaw]);
  assert.deepEqual(collect.value.summary.rewards.map((reward) => reward.symbol), ["USDC"]);
  const leave = await review("leave");
  assert.equal(leave.ok && leave.value.transactions.length === 3 && leave.value.summary.bandBps === 100, true, JSON.stringify(leave));
  assert.ok(BigInt(leave.value.summary.expected.lamports) > 1_500_000_000n);
  /*
   * «at least» is ONE worth at the price now, never a coin each: what the removal pays anywhere in the band,
   * counted at the price now, is worth no less than what it pays at the price now — so the least worth is the expected
   * worth (0.33 USDC was told for 0.007 SOL + 2.87 USDC). It is a field of its own: `minimum` keeps its meaning for
   * every reader of 1.109.0 — the removal's own least of each coin, which the city's piers tell as «at least».
   */
  const { minimum, expected, leastWorthLamports } = leave.value.summary;
  assert.ok(leastWorthLamports, "a leaving says its least worth");
  assert.ok(BigInt(leastWorthLamports) <= BigInt(expected.lamports) && BigInt(leastWorthLamports) * 1_000n >= BigInt(expected.lamports) * 999n, JSON.stringify([leastWorthLamports, expected]));
  assert.ok(BigInt(minimum.xRaw) <= BigInt(expected.xRaw) && BigInt(minimum.yRaw) <= BigInt(expected.yRaw) && BigInt(minimum.lamports) <= BigInt(expected.lamports), JSON.stringify([minimum, expected]));
  const compound = await review("compound");
  assert.equal(compound.ok && compound.value.transactions.length === 1, true, JSON.stringify(compound));
  assert.equal((await review("close")).code, "REFUSED", "a position that still holds something is not closed");
  const off = await review("care_off");
  assert.equal(off.ok && off.value.transactions.length === 1, true);
  const on = await review("care_on", { stopPct: 10 });
  assert.equal(on.ok, true, JSON.stringify(on));
  assert.deepEqual([on.value.summary.agent, on.value.summary.rights], [who.agent, ["claimFee", "claimReward", "removeLiquidity"]]);
  /* The stand's pool pairs SOL with a test coin: the stop watches that coin in SOL. */
  assert.deepEqual([on.value.summary.stopCoin, on.value.summary.stopUnit], ["USDC", "SOL"]);
  assert.ok(Math.abs(on.value.summary.stopBelow * 150 - 0.9) < 0.02, `${on.value.summary.stopBelow}`);
  assert.equal((await review("care_on", { stopPct: 0 })).value.summary.stopBelow, null);
  assert.equal((await review("care_on", { stopPct: 10 }, { ...ENV, RYNTRA_AGENT_CARE: undefined })).code, "CARE_CLOSED");
  /* Somebody else's position, and a position of another pool's name. */
  assert.equal((await reviewEarnPro({ action: "collect", ...base, owner: who.holder }, { env: ENV, connection })).code, "REFUSED");
  assert.equal((await review("collect", { nftMint: who.stranger })).code, "REFUSED");
  /* The stop: new money and a new care are held; what takes out or takes back is not. */
  const stopped = { ...ENV, RYNTRA_EARN_PRO_STOP: "1" };
  assert.deepEqual(
    await Promise.all(["compound", "collect", "leave", "care_off"].map(async (action) => ((await review(action, {}, stopped)).ok ? "built" : "held"))),
    ["held", "built", "built", "built"],
  );
  assert.equal((await review("care_on", { stopPct: 0 }, stopped)).code, "EARN_PRO_STOPPED");
});

/* ------------------------------------------------------------------ the care */

test("the stop is a price under the price at the approval; the agent exits under it, collects what is worth its fee, and otherwise waits", () => {
  assert.equal(stopBelowOf(150, 0), null);
  assert.equal(stopBelowOf(150, 10), 135);
  assert.equal(stopBelowOf(0, 10), null);
  const reading = { price: 150, hasLiquidity: true, feesInY: 1, txCostInY: 0.0015 };
  assert.deepEqual(proCareAction({ ...reading, price: 134 }, { stopBelow: 135, lastClaimAt: null }, 0), { kind: "exit", reason: "stop" });
  assert.deepEqual(proCareAction(reading, { stopBelow: 135, lastClaimAt: null }, 0), { kind: "claim", to: "wallet" });
  assert.deepEqual(proCareAction({ ...reading, feesInY: 0.01 }, { stopBelow: null, lastClaimAt: null }, 0), { kind: "wait", reason: "fees-small" });
  assert.deepEqual(proCareAction(reading, { stopBelow: null, lastClaimAt: 1_000 }, 2_000), { kind: "wait", reason: "cooldown" });
  assert.deepEqual(proCareAction({ ...reading, hasLiquidity: false, feesInY: 0 }, { stopBelow: 135, lastClaimAt: null }, 0), { kind: "wait", reason: "empty" });
  /* It never moves the range and never puts fees back, whatever the price does. */
  for (const price of [1, 100, 150, 10_000]) assert.ok(["exit", "claim", "wait"].includes(proCareAction({ ...reading, price }, { stopBelow: 135, lastClaimAt: null }, 0).kind));
  assert.equal(inTokenY(1_000_000_000n, 5_000_000n, { price: 150, decimalsX: 9, decimalsY: 6 }), 155);
  assert.equal(lamportsInTokenY(10_000, { price: 150, solIsX: true }), 0.0015);
  assert.equal(lamportsInTokenY(10_000, { price: 0.002, solIsX: false }), 0.00001);
  assert.equal(proCareKey("devnet", "owner", "nft"), "p:devnet:owner:nft");
});

test("a row keeps what the agent did — the last sixty — and its day is what reached the wallet", () => {
  let entry = { v: 1, kind: "dlmm-pro", key: "p:devnet:o:n", network: "devnet", owner: "o", pool: "p", nftMint: "n", agent: "a", stopBelow: null, status: "working", stoppedBy: null, confirmed: true, lastClaimAt: null, events: [], createdAt: 0, updatedAt: 0 };
  for (let index = 0; index < PRO_CARE_EVENTS_KEPT + 5; index += 1) entry = withEvent(entry, { at: index * 1_000, kind: "claim", valueInY: 1, signature: `s${index}` }, { lastClaimAt: index * 1_000 });
  assert.equal(entry.events.length, PRO_CARE_EVENTS_KEPT);
  entry = withEvent(entry, { at: 90_000_000, kind: "refused", valueInY: 0, signature: null });
  entry = withEvent(entry, { at: 90_000_500, kind: "exit", valueInY: 300, signature: "x" }, { status: "stopped", stoppedBy: "stop" });
  assert.deepEqual(proCareDay(entry, 90_001_000), { claimedInY: 300, lastAt: 90_000_500, refusals: 1 });
  assert.deepEqual([entry.status, entry.stoppedBy, entry.updatedAt], ["stopped", "stop", 90_000_500]);
});

test("the care's gate is both switches on one network, and its book holds only what the chain shows", async () => {
  assert.deepEqual(proCareGate(ENV), { open: true, network: "devnet", agent: who.agent });
  assert.equal(proCareGate({ ...ENV, RYNTRA_AGENT_CARE: undefined }).open, false);
  assert.equal(proCareGate({ ...ENV, RYNTRA_EARN_PRO: undefined }).open, false);
  assert.equal(proCareGate({ ...ENV, RYNTRA_AGENT_CARE: "mainnet" }).open, false, "another network's care is not this one's");
  assert.equal(proCareGate({ ...ENV, RYNTRA_AGENT_MANDATE_KEY: undefined }).open, false, "no care is offered where no key would keep it");
  assert.equal(proCareGate({ ...ENV, RYNTRA_AGENT_MANDATE_KEY: JSON.stringify([...keyOf("stranger").secretKey]) }).open, false, "nor where the key is not the agent's");
  const store = createMemoryGuardStore();
  const { connection } = at("caring");
  const deps = { env: ENV, connection, store, now: () => 7_000 };
  const row = await recordProCare({ owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, stopBelow: 135 }, deps);
  assert.deepEqual([row.status, row.agent, row.stopBelow, row.key], ["working", who.agent, 135, `p:devnet:${who.person}:${addresses.personPosition}`]);
  /* A position the agent is not approved on is not written, whatever the request says. */
  assert.equal(await recordProCare({ owner: who.holder, pool: addresses.pool, nftMint: addresses.holderPosition, stopBelow: null }, deps), null);
  assert.equal(await recordProCare({ owner: who.stranger, pool: addresses.pool, nftMint: addresses.personPosition, stopBelow: null }, deps), null);
  assert.equal((await proCaresOf(who.person, deps)).length, 1);
  assert.deepEqual(await proCaresOf(who.holder, deps), []);
  await endProCare({ owner: who.person, nftMint: addresses.personPosition }, deps);
  assert.deepEqual((await proCaresOf(who.person, deps)).map((entry) => [entry.status, entry.stoppedBy]), [["stopped", "owner"]]);
});

test("the agent's key signs a care's build and nothing else; every signature has its journal row", async () => {
  const { connection, venue, sent } = at("caring");
  const store = createMemoryGuardStore();
  const key = envKey(ENV.RYNTRA_AGENT_MANDATE_KEY).signer;
  const entry = { v: 1, kind: "dlmm-pro", key: proCareKey("devnet", who.person, addresses.personPosition), network: "devnet", owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, agent: who.agent, stopBelow: null, status: "working", stoppedBy: null, confirmed: true, lastClaimAt: null, events: [], createdAt: 0, updatedAt: 0 };
  const context = { connection, store, key, now: () => 9_000 };
  const fees = await venue.positions.collect({ pool: addresses.pool, nftMint: addresses.personPosition, owner: who.person, signer: who.agent });
  const landed = await actAsAgent(fees, entry, context);
  assert.equal(landed.status, "landed", JSON.stringify(landed));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message.staticAccountKeys[0].toBase58(), who.agent);
  /* A build for the person's own wallet — an opening — is not the agent's to sign, even handed to it by our own code. */
  const approval = await venue.earn.endCare({ nftMint: addresses.personPosition, owner: who.person });
  assert.deepEqual(await actAsAgent(approval, entry, context), { status: "refused", reason: "the agent is not the one payer and signer" });
  /* Nor is a care's build for another care's position. */
  assert.deepEqual(await actAsAgent(fees, { ...entry, nftMint: addresses.holderPosition }, context), { status: "refused", reason: "a call on another position" });
  assert.equal(sent.length, 1, "what was refused was not sent");
  const journal = await store.collection("agentSignatures").valuesWithPrefix("care:devnet:");
  assert.deepEqual(journal.map((row) => row.outcome).sort(), ["REFUSED", "REFUSED", "SIGNED"]);
  assert.ok(journal.every((row) => row.signer === who.agent && row.policy.startsWith("dlmm-pro:") && row.action === "care.action"));
});

test("the agent's pass goes on where the last one stopped: a book longer than one pass is walked round, not only its head", async () => {
  const store = createMemoryGuardStore();
  const book = store.collection("agentCare");
  const keys = ["p:devnet:a:1", "p:devnet:b:2", "p:devnet:c:3", "p:devnet:d:4"];
  for (const key of keys) await book.set(key, { v: 1, kind: "dlmm-pro", key, network: "devnet", owner: "o", pool: "p", nftMint: "n", agent: "a", stopBelow: null, status: "working", stoppedBy: null, confirmed: true, lastClaimAt: null, events: [], createdAt: 0, updatedAt: 0 });
  let clock = 0;
  const seen = [];
  /* Each step takes 15 s of the pass's 20 and changes nothing — the rows a step leaves alone must not come first for ever. */
  const step = async (row) => {
    seen.push(row.key);
    clock += 15_000;
    return row;
  };
  const { connection } = at("caring");
  const pass = (from) => {
    clock = from;
    return proCareMinute(ENV, { connection, store, key: {}, now: () => clock, step });
  };
  for (const from of [100, 110, 120]) assert.deepEqual(await pass(from * 60_000), { ran: true, cares: 4, acted: 0, skipped: 2 });
  assert.deepEqual(seen, [keys[0], keys[1], keys[2], keys[3], keys[0], keys[1]]);
});

test("the agent's pass: fees worth their fee go to the owner; under the stop everything goes out; a care taken back stops the row", async () => {
  /* Fees this small do not pay for the owner's wrapped-SOL account the collect would have to open: the agent waits. */
  const bare = at("caring");
  const bareStore = createMemoryGuardStore();
  await recordProCare({ owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, stopBelow: null }, { env: ENV, connection: bare.connection, store: bareStore, now: () => 1 });
  assert.deepEqual(await proCareMinute(ENV, { connection: bare.connection, store: bareStore, now: () => 50_000_000 }), { ran: true, cares: 1, acted: 0, skipped: 0 });
  assert.equal(bare.sent.length, 0);

  /* With the account there, they do. */
  const store = createMemoryGuardStore();
  const { connection, sent } = at("caring", wrappedSolOf(who.person));
  const deps = { connection, store, now: () => 50_000_000 };
  await recordProCare({ owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, stopBelow: null }, { ...deps, env: ENV });
  const first = await proCareMinute(ENV, deps);
  assert.deepEqual(first, { ran: true, cares: 1, acted: 1, skipped: 0 });
  /* The fees and the reward: two transactions, each the agent's, each a care's. */
  assert.equal(sent.length, 2);
  const [row] = await proCaresOf(who.person, { env: ENV, store });
  assert.deepEqual([row.status, row.lastClaimAt, row.events.map((event) => event.kind)], ["working", 50_000_000, ["claim"]]);
  assert.ok(row.events[0].valueInY > 0 && typeof row.events[0].signature === "string");
  /* The same window again: the tick is held, nothing is sent twice. */
  assert.deepEqual(await proCareMinute(ENV, deps), { ran: true, cares: 1, acted: 0, skipped: 1 });
  assert.equal(sent.length, 2);

  /* The stop, on a fresh book: the price is under it, so the liquidity goes out, then what the position earned. */
  const stopStore = createMemoryGuardStore();
  const stop = at("caring");
  await recordProCare({ owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, stopBelow: 400 }, { env: ENV, connection: stop.connection, store: stopStore, now: () => 1 });
  assert.deepEqual(await proCareMinute(ENV, { connection: stop.connection, store: stopStore, now: () => 60_000_000 }), { ran: true, cares: 1, acted: 1, skipped: 0 });
  assert.equal(stop.sent.length, 3, "the removal, the fees, the reward");
  const [stopped] = await proCaresOf(who.person, { env: ENV, store: stopStore });
  assert.deepEqual([stopped.status, stopped.stoppedBy, stopped.events.at(-1).kind], ["stopped", "stop", "exit"]);
  assert.ok(stopped.events.at(-1).valueInY > 200, `${stopped.events.at(-1).valueInY} USDC out`);
  assert.deepEqual(await proCareMinute(ENV, { connection: stop.connection, store: stopStore, now: () => 70_000_000 }), { ran: true, cares: 0, acted: 0, skipped: 0 }, "a stopped care is not read again");

  /* A care the owner took back on the chain: the row stops, nothing is sent. */
  const backStore = createMemoryGuardStore();
  const back = at("careTakenBack");
  const entry = { v: 1, kind: "dlmm-pro", key: proCareKey("devnet", who.holder, addresses.holderPosition), network: "devnet", owner: who.holder, pool: addresses.pool, nftMint: addresses.holderPosition, agent: who.agent, stopBelow: null, status: "working", stoppedBy: null, confirmed: true, lastClaimAt: null, events: [], createdAt: 0, updatedAt: 0 };
  const key = envKey(ENV.RYNTRA_AGENT_MANDATE_KEY).signer;
  const after = await proCareStep(entry, { env: ENV, network: "devnet", connection: back.connection, venue: back.venue, store: backStore, key, now: () => 5 });
  assert.deepEqual([after.status, after.stoppedBy], ["stopped", "owner"]);
  /* A position that is no longer the owner's. */
  const gone = await proCareStep({ ...entry, owner: who.stranger }, { env: ENV, network: "devnet", connection: back.connection, venue: back.venue, store: backStore, key, now: () => 5 });
  assert.deepEqual([gone.status, gone.stoppedBy], ["stopped", "gone"]);
  assert.equal(back.sent.length, 0);

  /* Closed, or with no key here, the pass sits still and says why. */
  assert.deepEqual(await proCareMinute({ ...ENV, RYNTRA_EARN_PRO: undefined }, deps), { ran: false, reason: "closed" });
  assert.deepEqual(await proCareMinute({ ...ENV, RYNTRA_AGENT_MANDATE_KEY: undefined }, deps), { ran: false, reason: "closed" });
  assert.deepEqual(await proCareMinute(ENV, { ...deps, key: null }), { ran: false, reason: "no agent key here" });
  assert.equal(openCosigners(null, ENV).length, 0);
  assert.equal(typeof checkEarnProSigned, "function");
});

test("a care's row is written before its approval leaves; the pass confirms it from the chain, or lets it go", async () => {
  const { connection, venue } = at("caring");
  const store = createMemoryGuardStore();
  const key = envKey(ENV.RYNTRA_AGENT_MANDATE_KEY).signer;
  const context = (now) => ({ env: ENV, network: "devnet", connection, venue, store, key, now: () => now, act: async () => ({ status: "landed", signature: "s" }) });
  /* The person's own position, approved on the chain: the pending row is confirmed by the first pass that reads it. */
  const { entry: held } = await holdProCare({ owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, stopBelow: null }, { env: ENV, store, now: () => 1_000 });
  assert.deepEqual([held.status, held.confirmed], ["working", false]);
  const confirmed = await proCareStep(held, context(2_000));
  assert.deepEqual([confirmed.status, confirmed.confirmed], ["working", true]);
  /* A position the chain shows no approval on: the pending row waits, then is let go — never read as «taken back». */
  const hold = await holdProCare({ owner: who.holder, pool: addresses.pool, nftMint: addresses.holderPosition, stopBelow: null }, { env: ENV, store, now: () => 1_000 });
  const pending = hold.entry;
  assert.equal(await proCareStep(pending, context(1_000 + PRO_CARE_PENDING_MS - 1)), pending, "still on its way");
  const gone = await proCareStep(pending, context(1_000 + PRO_CARE_PENDING_MS));
  assert.deepEqual([gone.status, gone.stoppedBy], ["stopped", null]);
  /* Nothing sent after all: the book goes back — no row where there was none, the old row where there was one. */
  await hold.undo();
  assert.equal(await store.collection("agentCare").get(pending.key), undefined);
  await store.collection("agentCare").set(pending.key, { ...gone, stoppedBy: "stop" });
  const again = await holdProCare({ owner: who.holder, pool: addresses.pool, nftMint: addresses.holderPosition, stopBelow: 120 }, { env: ENV, store, now: () => 9_000 });
  await again.undo();
  assert.deepEqual((await store.collection("agentCare").get(pending.key)).stoppedBy, "stop");
  /* Another tab's approval written since: this hold's undo leaves it as it is. */
  const first = await holdProCare({ owner: who.holder, pool: addresses.pool, nftMint: addresses.holderPosition, stopBelow: 120 }, { env: ENV, store, now: () => 10_000 });
  await holdProCare({ owner: who.holder, pool: addresses.pool, nftMint: addresses.holderPosition, stopBelow: 130 }, { env: ENV, store, now: () => 11_000 });
  await first.undo();
  assert.equal((await store.collection("agentCare").get(pending.key)).stopBelow, 130);
  /* A removal at the stop not seen land: kept as sent, nothing written of an exit yet. */
  const sent = await proCareStep({ ...held, confirmed: true, stopBelow: 400 }, { ...context(12_000), act: async () => ({ status: "unknown", signature: "u" }) });
  assert.deepEqual([sent.status, sent.exitSent?.signature, sent.events.length], ["working", "u", 0]);
  /* The next pass asks the signature first: not seen yet and young — the row waits, nothing is sent again. */
  const asking = (status) => Object.assign(Object.create(connection), { getSignatureStatuses: async () => ({ context: { slot: 1 }, value: [status] }) });
  const never = async () => assert.fail("no second removal while the first may land");
  assert.equal(await proCareStep(sent, { ...context(12_000 + 60_000), connection: asking(null), act: never }), sent);
  /* Landed: the exit is written, as it was sent. */
  const landedRow = await proCareStep({ ...sent, stopBelow: null }, { ...context(12_000 + 60_000), connection: asking({ err: null, confirmationStatus: "confirmed" }) });
  assert.deepEqual([landedRow.exitSent, landedRow.events.find((event) => event.kind === "exit")?.signature], [null, "u"]);
  /* Refused: dropped — nothing of an exit. */
  const refusedRow = await proCareStep({ ...sent, stopBelow: null }, { ...context(12_000 + 60_000), connection: asking({ err: { InstructionError: [0, "Custom"] }, confirmationStatus: "confirmed" }) });
  assert.deepEqual([refusedRow.exitSent, refusedRow.events.some((event) => event.kind === "exit")], [null, false]);
  /* Where no care is offered, nothing is held. */
  assert.equal(await holdProCare({ owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, stopBelow: null }, { env: { ...ENV, RYNTRA_AGENT_CARE: undefined }, store }), null);
});

test("a pass cut short mid-step: the next one goes on after the row it stopped at", async () => {
  const store = createMemoryGuardStore();
  const book = store.collection("agentCare");
  const keys = ["p:devnet:a:1", "p:devnet:b:2", "p:devnet:c:3", "p:devnet:d:4"];
  for (const key of keys) await book.set(key, { v: 1, kind: "dlmm-pro", key, network: "devnet", owner: "o", pool: "p", nftMint: "n", agent: "a", stopBelow: null, status: "working", stoppedBy: null, confirmed: true, lastClaimAt: null, events: [], createdAt: 0, updatedAt: 0 });
  const seen = [];
  let hang = true;
  /* The second row's step never ends — the function's minute is over before it does. */
  const step = (row) => {
    seen.push(row.key);
    return hang && row.key === keys[1] ? new Promise(() => {}) : Promise.resolve(row);
  };
  const { connection } = at("caring");
  void proCareMinute(ENV, { connection, store, key: {}, now: () => 100 * 60_000, step });
  await new Promise((resolve) => setTimeout(resolve, 200));
  hang = false;
  await proCareMinute(ENV, { connection, store, key: {}, now: () => 110 * 60_000, step });
  assert.deepEqual(seen, [keys[0], keys[1], keys[2], keys[3], keys[0], keys[1]]);
});

test("a removal not seen land is settled from the chain on the next pass", () => {
  const row = { v: 1, kind: "dlmm-pro", key: "p:devnet:o:n", network: "devnet", owner: "o", pool: "p", nftMint: "n", agent: "a", stopBelow: 100, status: "working", stoppedBy: null, confirmed: true, lastClaimAt: null, events: [], createdAt: 0, updatedAt: 0, exitSent: { signature: "s", at: 5, valueInY: 99 } };
  /* Landed: the exit, as it was sent. */
  const gone = settleExit(row, true);
  assert.deepEqual([gone.exitSent, gone.events.map((event) => [event.kind, event.valueInY, event.signature])], [null, [["exit", 99, "s"]]]);
  /* Refused, or too old to land: nothing is written of it. */
  const there = settleExit(row, false);
  assert.deepEqual([there.exitSent, there.events.length], [null, 0]);
  /* Nothing sent: the same row. */
  const plain = { ...row, exitSent: null };
  assert.equal(settleExit(plain, false), plain);
});

test("the stop watches the coin whose fall is the risk, whichever side of the pool it was made on", () => {
  const sol = { symbol: "SOL" };
  const usdc = { symbol: "USDC" };
  const jito = { symbol: "JitoSOL" };
  assert.deepEqual(watchOf({ solIsX: true, price: 150, x: sol, y: usdc }, "dollar"), { value: 150, coin: "SOL", unit: "USDC" });
  assert.deepEqual(watchOf({ solIsX: false, price: 1 / 150, x: usdc, y: sol }, "dollar"), { value: 150, coin: "SOL", unit: "USDC" });
  assert.deepEqual(watchOf({ solIsX: false, price: 1.26, x: jito, y: sol }, "staked-sol"), { value: 1.26, coin: "JitoSOL", unit: "SOL" });
  const flipped = watchOf({ solIsX: true, price: 1 / 1.26, x: sol, y: jito }, "staked-sol");
  assert.ok(Math.abs(flipped.value - 1.26) < 1e-12 && flipped.coin === "JitoSOL" && flipped.unit === "SOL", "a depeg of the staked SOL lowers what the stop watches, on either side");
});

test("the door asks the gate itself: a caller that forgot to is refused", () => {
  const { connection } = at("caring");
  assert.throws(() => earnProVenue("mainnet", connection), /not served/);
  assert.throws(() => earnProVenue("devnet", connection, {}), /not served/);
  assert.ok(earnProVenue("devnet", connection, { RYNTRA_EARN_PRO: "devnet" }));
});

/* ------------------------------------------------------------------ A first deposit at a stale price */

test("each pier says how far its price stands from the market's, and whether anything is at its price", async () => {
  const { connection } = at("caring");
  const market = async (mints) => Object.fromEntries(mints.map((mint) => [mint, mint === addresses.usdc ? 1 : 157.5]));
  const { piers } = await readPiers("devnet", { env: ENV, connection, market, fresh: true });
  const [pier] = piers;
  assert.equal(pier.empty, false, "the stand's pool holds liquidity at its price");
  assert.ok(pier.market && Math.abs(pier.market.price - 157.5) < 1e-9 && pier.market.far && pier.market.gapPct < -3 && pier.market.steps < -30, JSON.stringify(pier.market));
  const near = (await readPiers("devnet", { env: ENV, connection, market: async (mints) => Object.fromEntries(mints.map((mint) => [mint, mint === addresses.usdc ? 1 : pier.price])), fresh: true })).piers[0];
  assert.equal(near.market.far, false);
  assert.equal((await readPiers("devnet", { env: ENV, connection, fresh: true })).piers[0].market, null, "devnet's coins have no market: nothing is said");
  assert.equal((await readPiers("devnet", { env: ENV, connection, market: async () => { throw new Error("down"); }, fresh: true })).piers[0].market, null, "a market that does not answer prices nothing");
  const answer = await earnProPiersAnswer(ENV, { connection, market });
  assert.equal(EarnProPiersResponseSchema.safeParse(answer).success, true, JSON.stringify(EarnProPiersResponseSchema.safeParse(answer).error?.issues));
  assert.deepEqual([answer.piers[0].empty, answer.piers[0].market.far], [false, true]);
});

test("an opening into a pier with nothing at its price, far from the market's, is refused before anything is built; with liquidity it stands", async () => {
  const { connection } = at("poolOpen");
  const real = earnProVenue("devnet", connection, ENV);
  /* The stand's pool as a pool nobody trades in: the same accounts, nothing in range at its price. */
  const emptied = { ...real, pools: { ...real.pools, read: async (address) => ({ ...(await real.pools.read(address)), liquidity: "0" }) } };
  const price = (await real.pools.read(addresses.pool)).price;
  const marketAt = (sol) => async (mints) => Object.fromEntries(mints.map((mint) => [mint, mint === addresses.usdc ? 1 : sol]));
  const open = { action: "open", owner: who.person, pool: addresses.pool, goal: "near", style: "balanced", lamports: "1000000000" };

  const held = await reviewEarnPro(open, { env: ENV, connection, venue: emptied, market: marketAt(price * 1.048), now: () => 5_000_000 });
  assert.deepEqual([held.ok, held.status, held.code], [false, 409, "PIER_NOT_OPEN"], JSON.stringify(held));
  assert.match(held.reason, /4\.58 % below the market's and nothing is in it/u);
  const dearer = await reviewEarnPro(open, { env: ENV, connection, venue: emptied, market: marketAt(price * 0.95), now: () => 5_000_000 });
  assert.match(dearer.ok ? "" : dearer.reason, /above the market's/u);

  const liquid = await reviewEarnPro(open, { env: ENV, connection, market: marketAt(price * 1.048), now: () => 5_000_000 });
  assert.equal(liquid.ok, true, `liquidity at the price: the line is the ticket's, the opening stands — ${JSON.stringify(liquid)}`);
  const fresh = await reviewEarnPro(open, { env: ENV, connection, venue: emptied, market: marketAt(price), now: () => 5_000_000 });
  assert.equal(fresh.ok, true, `nothing at a price that is the market's: nothing to hold back — ${JSON.stringify(fresh)}`);
  const unread = await reviewEarnPro(open, { env: ENV, connection, venue: emptied, now: () => 5_000_000 });
  assert.equal(unread.ok, true, "no market to ask (devnet): the old way stands");

  /* Taking out never asks the market: a leave in the same stale pool is built as ever. */
  let asked = 0;
  const counting = async (mints) => ((asked += 1), marketAt(price * 1.5)(mints));
  const { connection: caring } = at("caring");
  const leave = await reviewEarnPro({ action: "leave", owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition }, { env: ENV, connection: caring, market: counting });
  assert.deepEqual([leave.ok, asked], [true, 0], JSON.stringify(leave.ok ? "built" : leave));
});

test("an opening into a pier with nothing at its price and no market's price to set it against is refused — and says what to do; before it, it went in", async () => {
  const { connection } = at("poolOpen");
  const real = earnProVenue("devnet", connection, ENV);
  const emptied = { ...real, pools: { ...real.pools, read: async (address) => ({ ...(await real.pools.read(address)), liquidity: "0" }) } };
  const price = (await real.pools.read(addresses.pool)).price;
  const open = { action: "open", owner: who.person, pool: addresses.pool, goal: "near", style: "balanced", lamports: "1000000000" };
  /* The market was asked and priced nothing — Jupiter silent: no deposit, «try again in a moment». */
  const silent = await reviewEarnPro(open, { env: ENV, connection, venue: emptied, market: async () => { throw new Error("down"); }, now: () => 5_000_000 });
  assert.deepEqual([silent.ok, silent.status, silent.code], [false, 503, "UNAVAILABLE"], JSON.stringify(silent));
  assert.match(silent.reason, /try again in a moment/u);
  const nothing = await reviewEarnPro(open, { env: ENV, connection, venue: emptied, market: async () => ({}), now: () => 5_000_000 });
  assert.equal(nothing.code, "UNAVAILABLE", "an answer that priced neither coin is no price either");
  /* The market answered for SOL and not for the other coin: nobody prices it — pick a pool with liquidity. */
  const unpriced = await reviewEarnPro(open, { env: ENV, connection, venue: emptied, market: async (mints) => Object.fromEntries(mints.filter((mint) => mint !== addresses.usdc).map((mint) => [mint, price])), now: () => 5_000_000 });
  assert.deepEqual([unpriced.ok, unpriced.status, unpriced.code], [false, 409, "PIER_NOT_OPEN"], JSON.stringify(unpriced));
  assert.match(unpriced.reason, /Pick a pool with liquidity/u);
  /* Liquidity at its price: the market's silence holds nothing — the opening's own swap is held to its jump. */
  const liquid = await reviewEarnPro(open, { env: ENV, connection, market: async () => { throw new Error("down"); }, now: () => 5_000_000 });
  assert.equal(liquid.ok, true, JSON.stringify(liquid.ok ? "built" : liquid));
  /* No market to ask (devnet's coins, no market handed): as before. */
  assert.equal((await reviewEarnPro(open, { env: ENV, connection, venue: emptied, now: () => 5_000_000 })).ok, true);
});

test("with nothing at the price, an opening whose own swap would move the price beyond the bound is refused", async () => {
  const { connection } = at("poolOpen");
  const real = earnProVenue("devnet", connection, ENV);
  const price = (await real.pools.read(addresses.pool)).price;
  const market = async (mints) => Object.fromEntries(mints.map((mint) => [mint, mint === addresses.usdc ? 1 : price]));
  const jumping = (factor, liquidity) => ({
    ...real,
    pools: { ...real.pools, read: async (address) => ({ ...(await real.pools.read(address)), ...(liquidity === undefined ? {} : { liquidity }) }) },
    earn: { ...real.earn, open: async (request) => { const built = await real.earn.open(request); return { ...built, swap: { ...built.swap, priceAfter: built.swap.priceBefore * factor } }; } },
  });
  const open = { action: "open", owner: who.person, pool: addresses.pool, goal: "near", style: "balanced", lamports: "1000000000" };
  const jumped = await reviewEarnPro(open, { env: ENV, connection, venue: jumping(1.3, "0"), market, now: () => 5_000_000 });
  assert.deepEqual([jumped.ok, jumped.code], [false, "PIER_NOT_OPEN"], JSON.stringify(jumped));
  assert.match(jumped.reason, /own swap would move it 30 %,/u);
  assert.equal((await reviewEarnPro(open, { env: ENV, connection, venue: jumping(1.005, "0"), market, now: () => 5_000_000 })).ok, true, "a half-per-cent move stands");
  /* A crumb of liquidity at the price is no liquidity: the jump is held whatever the pool holds (the review of 24.11). */
  const crumb = await reviewEarnPro(open, { env: ENV, connection, venue: jumping(0.7, "1"), market, now: () => 5_000_000 });
  assert.deepEqual([crumb.ok, crumb.code], [false, "PIER_NOT_OPEN"], JSON.stringify(crumb));
  assert.match(crumb.reason, /move it 30 %,/u);
  assert.equal((await reviewEarnPro(open, { env: ENV, connection, venue: jumping(1.3), market, now: () => 5_000_000 })).ok, false, "with liquidity at the price a 30 % move is held too");
  assert.equal((await reviewEarnPro(open, { env: ENV, connection, market, now: () => 5_000_000 })).ok, true, "the stand's deep pool: the opening's own swap moves it a hair");
});

/* ------------------------------------------------------------------ The opening in one transaction, through Meteora's Zap */

test("with RYNTRA_EARN_PRO_ZAP open an «Even» opening from SOL is ONE transaction — the venue's own swap with Ryntra's referral, the Zap's ledger and zap_in_dlmm_pro; a goal of more ranges, over a message without a lookup table, is the two it always was", async () => {
  const { connection } = at("poolOpen");
  const fresh = keyOf("a-fresh-zap-nft");
  const input = { action: "open", owner: who.person, pool: addresses.pool, goal: "even", style: "balanced", lamports: "2000000000", zap: true };
  /*
   * The fourth review: only a client that asks the Zap (`zap: true`) gets it — the city's card and any other client read
   * `goesIn` alone and would not say what may stay in the wallet. Not asked — the two transactions, as before, open or not.
   */
  const { zap: _asked, ...unasked } = input;
  const plain = await reviewEarnPro(unasked, { env: { ...ENV, RYNTRA_EARN_PRO_ZAP: "open" }, connection, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(plain.ok && plain.value.transactions.length, 2, JSON.stringify(plain));
  assert.equal(plain.value.summary.leastIn, undefined);
  assert.equal(plain.value.summary.staysUpToLamports, undefined);
  assert.deepEqual(parseEarnProReview(input), input, "the request's `zap` is read");
  assert.deepEqual(parseEarnProReview(unasked), unasked);
  for (const zap of [false, "true", 1, null]) assert.equal(parseEarnProReview({ ...unasked, zap }), null, `zap: ${JSON.stringify(zap)}`);
  const zapped = await reviewEarnPro(input, { env: { ...ENV, RYNTRA_EARN_PRO_ZAP: "open" }, connection, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(zapped.ok, true, JSON.stringify(zapped));
  assert.equal(zapped.value.transactions.length, 1);
  /* Built with no compute limit to fit a message: the ticket says so, and the wallet may add no Compute Budget instruction to it. */
  const sealed = readEarnProTicket(zapped.value.ticket, { ...ENV, RYNTRA_EARN_PRO_ZAP: "open" }, 5_000_000);
  assert.deepEqual(sealed.ok && sealed.ticket.bare, [0]);
  assert.equal(EarnProSummarySchema.safeParse(zapped.value.summary).success, true, JSON.stringify(EarnProSummarySchema.safeParse(zapped.value.summary).error?.issues));
  const tx = VersionedTransaction.deserialize(Buffer.from(zapped.value.transactions[0], "base64"));
  const programs = tx.message.compiledInstructions.map((ix) => tx.message.staticAccountKeys[ix.programIdIndex].toBase58());
  assert.ok(programs.includes(ZAP_PROGRAM_ID.toBase58()), programs.join(" "));
  assert.ok(programs.includes(DLMM_PRO_PROGRAM), "the swap is the pool's own");
  assert.deepEqual(tx.message.staticAccountKeys.slice(0, tx.message.header.numRequiredSignatures).map((key) => key.toBase58()).sort(), [who.person, fresh.publicKey.toBase58()].sort(), "the wallet and the fresh NFT key sign; nobody else");
  const summary = zapped.value.summary;
  assert.equal(summary.swap.referral, true, "Ryntra's referral rides the swap inside the Zap as in the two-transaction opening");
  assert.equal(summary.nftMint, fresh.publicKey.toBase58());
  assert.ok(summary.lowerPrice < 150 && summary.upperPrice > 150);
  const named = 2_000_000_000n;
  assert.ok(BigInt(summary.goesIn.lamports) + BigInt(summary.staysLamports) <= named, JSON.stringify(summary));
  /* Two figures before the signature: what goes in with the price where the Review built it, and the least anywhere in the band — never more than the first. */
  assert.ok(summary.leastIn, "a Zap opening says its least");
  assert.ok(BigInt(summary.leastIn.xRaw) <= BigInt(summary.goesIn.xRaw) && BigInt(summary.leastIn.yRaw) <= BigInt(summary.goesIn.yRaw) && BigInt(summary.leastIn.lamports) < BigInt(summary.goesIn.lamports), JSON.stringify([summary.goesIn, summary.leastIn]));
  assert.ok(BigInt(summary.leastIn.lamports) > 0n);
  /*
   * The review's review: the Zap lands anywhere in its band, down to `leastIn`, and what does not go in stays in the
   * wallet — in SOL or the coin the swap bought. The most that may stay is said before the signature: what is named
   * less the least that goes in and the swap's fee, never less than what stays at the Review's price.
   */
  const upTo = BigInt(summary.staysUpToLamports ?? "-1");
  const swapFee = (BigInt(summary.swap.lamports) * BigInt(Math.round(summary.swap.feeBps * 100))) / 1_000_000n;
  assert.equal(upTo, named - BigInt(summary.leastIn.lamports) - swapFee, JSON.stringify(summary));
  assert.ok(upTo >= BigInt(summary.staysLamports) && upTo > 0n, JSON.stringify(summary));

  /* Closed — the opening is the two transactions it always was; and where the Zap answers that it does not fit, the same. */
  const closed = await reviewEarnPro(input, { env: { ...ENV, RYNTRA_EARN_PRO_ZAP: "closed" }, connection, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(closed.ok && closed.value.transactions.length, 2);
  assert.equal(closed.value.summary.leastIn, undefined, "the two-transaction opening tells one figure, as before");
  assert.equal(closed.value.summary.staysUpToLamports, undefined, "and what stays as before");
  /* The Zap's band is three quarters of the way to the range's edge, never past the band the opening asks: wider than the two-transaction opening's quarter for «Even» — and the ticket's line says it before the signature. */
  assert.ok(summary.bandBps > closed.value.summary.bandBps && summary.bandBps <= 100, `${summary.bandBps} · ${closed.value.summary.bandBps}`);
  const venue = earnProVenue("devnet", connection);
  const unfit = await reviewEarnPro(input, { env: { ...ENV, RYNTRA_EARN_PRO_ZAP: "open" }, connection, venue: { ...venue, zap: { open: async () => null } }, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(unfit.ok && unfit.value.transactions.length, 2);
  assert.equal(earnProZapOpen({ RYNTRA_EARN_PRO_ZAP: "open" }), true);
  for (const value of [undefined, "", "OPEN", "1", "true"]) assert.equal(earnProZapOpen({ RYNTRA_EARN_PRO_ZAP: value }), true, String(value));
  for (const value of ["closed", " Closed "]) assert.equal(earnProZapOpen({ RYNTRA_EARN_PRO_ZAP: value }), false, value);
  /* «Near price» stands on several ranges: one transaction would be over the network's message, so it is the two. */
  const near = await reviewEarnPro({ ...input, goal: "near" }, { env: { ...ENV, RYNTRA_EARN_PRO_ZAP: "open" }, connection, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(near.ok && near.value.transactions.length, 2);
});


test("a transaction built with no compute limit takes no Compute Budget instruction from the wallet — elsewhere a wallet's priority fee under the ceiling still passes", async () => {
  const { ComputeBudgetProgram, SystemProgram, TransactionMessage } = await import("@solana/web3.js");
  const owner = keyOf("a-bare-owner");
  const blockhash = "11111111111111111111111111111111";
  const pay = SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: keyOf("a-bare-receiver").publicKey, lamports: 1 });
  const wireOf = (instructions) => Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: owner.publicKey, recentBlockhash: blockhash, instructions }).compileToV0Message()).serialize()).toString("base64");
  const built = wireOf([pay]);
  const withFee = wireOf([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }), pay]);
  const ticketOf = (bare) => {
    const issued = issueEarnProTicket({ network: "devnet", owner: owner.publicKey.toBase58(), action: "open", pool: addresses.pool, nftMint: addresses.personPosition, messages: [digestOf(built)], cosign: null, stopBelow: null, ...(bare ? { bare } : {}) }, ENV, 1_000_000);
    const read = readEarnProTicket(issued, ENV, 1_000_500);
    assert.equal(read.ok, true);
    return read.ticket;
  };
  assert.equal(withoutComputeBudget(built), true);
  assert.equal(withoutComputeBudget(withFee), false);
  /* Built bare: the bytes as built pass; the same with a wallet's priority price is refused. */
  assert.equal(checkEarnProSigned(ticketOf([0]), [signedBy(built, owner)], []).ok, true);
  assert.deepEqual(checkEarnProSigned(ticketOf([0]), [signedBy(withFee, owner)], []), { ok: false, code: "SIGNED_MISMATCH", index: 0 });
  /* A ticket that names none bare keeps the old rule: a priority price under the ceiling is the wallet's to add. */
  assert.equal(checkEarnProSigned(ticketOf(null), [signedBy(withFee, owner)], []).ok, true);
  /* A place outside the ticket's messages is no ticket of this server's. */
  const broken = issueEarnProTicket({ network: "devnet", owner: owner.publicKey.toBase58(), action: "open", pool: addresses.pool, nftMint: addresses.personPosition, messages: [digestOf(built)], cosign: null, stopBelow: null, bare: [1] }, ENV, 1_000_000);
  assert.deepEqual(readEarnProTicket(broken, ENV, 1_000_500), { ok: false, code: "TICKET_INVALID" });
});

test("a Zap build that throws — a node that did not answer — leaves the opening to the two transactions", async () => {
  const { connection } = at("poolOpen");
  const fresh = keyOf("a-fresh-zap-nft-2");
  const input = { action: "open", owner: who.person, pool: addresses.pool, goal: "even", style: "balanced", lamports: "2000000000", zap: true };
  const venue = earnProVenue("devnet", connection);
  const thrown = await reviewEarnPro(input, { env: { ...ENV, RYNTRA_EARN_PRO_ZAP: "open" }, connection, venue: { ...venue, zap: { open: async () => { throw new Error("rpc down"); } } }, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(thrown.ok && thrown.value.transactions.length, 2, JSON.stringify(thrown));
});

test("the Zap is open for every wallet until `closed` — a list of wallets is no state it is left in", async () => {
  const a = who.person;
  const b = keyOf("another-zap-wallet").publicKey.toBase58();
  assert.equal(earnProZapOpen({}, a), true, "a missing variable means open");
  assert.equal(earnProZapOpen({ RYNTRA_EARN_PRO_ZAP: `wallets:${b}` }, a), true, "an old list narrows nothing");
  assert.equal(earnProZapOpen({ RYNTRA_EARN_PRO_ZAP: "closed" }, a), false, "the emergency switch");

  /* The Review itself: any wallet gets one transaction; closed, the two. */
  const { connection } = at("poolOpen");
  const input = { action: "open", owner: who.person, pool: addresses.pool, goal: "even", style: "balanced", lamports: "2000000000", zap: true };
  const open = await reviewEarnPro(input, { env: ENV, connection, now: () => 5_000_000, freshKey: () => keyOf("zap-nft-named") });
  assert.equal(open.ok && open.value.transactions.length, 1, JSON.stringify(open));
  const closed = await reviewEarnPro(input, { env: { ...ENV, RYNTRA_EARN_PRO_ZAP: "closed" }, connection, now: () => 5_000_000, freshKey: () => keyOf("zap-nft-other") });
  assert.equal(closed.ok && closed.value.transactions.length, 2);
});

test("the stop's price as the market outside the pool says it — the same coin in the same unit — and how far apart the two may stand", () => {
  const solX = { solIsX: true, x: { mint: "SOL" }, y: { mint: "USD" } };
  const solY = { solIsX: false, x: { mint: "JUP" }, y: { mint: "SOL" } };
  assert.equal(outsideWatchOf(solX, "dollar", { SOL: 150, USD: 1 }), 150, "SOL in dollars");
  assert.equal(outsideWatchOf(solY, "other", { SOL: 150, JUP: 0.75 }), 0.005, "the coin in SOL");
  assert.equal(outsideWatchOf(solX, "dollar", { SOL: 150 }), null, "a coin the market does not price");
  assert.equal(outsideWatchOf(solX, "dollar", { SOL: 150, USD: 0 }), null);
  assert.equal(STOP_OUTSIDE_BOUND_PCT, 5);
  assert.equal(stopConfirmed(100, 104), true, "within the bound: the market agrees, the stop stands");
  assert.equal(stopConfirmed(100, 120), false, "the market 20 % above: the pool alone was pushed under — wait for the next pass");
  assert.equal(stopConfirmed(100, 80), true, "the market lower still: the fall is the market's, the stop stands");
  assert.equal(stopConfirmed(100, null), true, "the market prices it not: the person's stop stands on the pool's price");
  assert.equal(stopConfirmed(Number.NaN, 100), false);
});

test("before the agent takes everything out at the stop, the pool's price is set against the market's — apart beyond the bound, it waits; the market silent, the stop stands; the person's own Withdraw is never held", async () => {
  const { connection, venue } = at("caring");
  const store = createMemoryGuardStore();
  const key = envKey(ENV.RYNTRA_AGENT_MANDATE_KEY).signer;
  const read = await readPier("devnet", addresses.pool, { env: ENV, connection, venue });
  const { pier } = read;
  const sol = pier.solIsX ? pier.x.mint : pier.y.mint;
  const coin = pier.solIsX ? pier.y.mint : pier.x.mint;
  const kind = coinKindOf("devnet", coin, ENV);
  const watch = watchOf(pier, kind);
  assert.ok(watch.value > 0 && watch.value < 400, `the pool's price ${watch.value} is under the stop`);
  /* The market's dollars that price the watched coin at `times` the pool's price — SOL in dollars, or the coin in SOL. */
  const marketAt = (times) => (kind === "dollar" ? { [sol]: watch.value * times, [coin]: 1 } : { [sol]: 1, [coin]: watch.value * times });
  assert.ok(Math.abs(outsideWatchOf(pier, kind, marketAt(1.2)) / watch.value - 1.2) < 1e-9);
  const row = { v: 1, kind: "dlmm-pro", key: proCareKey("devnet", who.person, addresses.personPosition), network: "devnet", owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition, agent: who.agent, stopBelow: 400, status: "working", stoppedBy: null, confirmed: true, lastClaimAt: null, events: [], createdAt: 0, updatedAt: 0 };
  let sent = 0;
  const act = async () => ({ status: "landed", signature: `s${(sent += 1)}` });
  const step = (market) => proCareStep(row, { env: ENV, network: "devnet", connection, venue, store, key, now: () => 60_000_000, act, market });
  /* The market prices the watched coin 20 % above this pool: one sale in a thin pool, not the market — nothing goes out. */
  let asked = null;
  const apart = await step(async (mints) => ((asked = mints), marketAt(1.2)));
  assert.equal(apart, row, "the row as it was: read again next pass");
  assert.equal(sent, 0);
  assert.deepEqual(asked, [pier.x.mint, pier.y.mint]);
  /* The market agrees within the bound: the stop is the market's, everything goes out. */
  const agreed = await step(async () => marketAt(1.02));
  assert.equal(agreed.events.at(-1)?.kind, "exit");
  assert.ok(sent >= 1);
  /* The market lower still, prices a coin not, or did not answer: the person's stop stands on the pool's own price. */
  for (const silent of [async () => marketAt(0.8), async () => ({}), async () => { throw new Error("down"); }]) {
    sent = 0;
    const out = await step(silent);
    assert.equal(out.events.at(-1)?.kind, "exit");
    assert.ok(sent >= 1);
  }
  /* The person's own Withdraw goes through their own Review: no market is asked there. */
  const own = readFileSync(new URL("./actions.server.ts", import.meta.url), "utf8");
  assert.doesNotMatch(own, /stopConfirmed|outsideWatchOf/);
  const care = readFileSync(new URL("./care.server.ts", import.meta.url), "utf8");
  assert.match(care, /const market = context\.market === undefined \? \(context\.network === "mainnet" \? jupiterUsd : null\) : context\.market;/, "on mainnet Jupiter is asked by default");
});
