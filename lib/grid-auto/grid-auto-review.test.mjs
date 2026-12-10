// The independent review of #2091 — each finding held by a test: an approval that lands in part is told and
// finished, never written over; the state after a stop and the stop itself come from the chain; the person's missing
// token account is made before a collect pays it; a coin's withheld transfer fee is harvested before its account
// closes; the cost of the one approval is told to the lamport; the agent's key is never among the accounts it passes on;
// a transport that failed is not a refusal; a stop cancelled in the wallet lets the grid work on; a grid past its end
// is told so; and with the switch closed the way back stays open.
//
// The second review of #2091: a policy counts as the grid's only when its bytes carry the grid's own rules — a care's at
// the very address a grid once named is never worked, never signed for, never revoked; a vault's index stays taken while
// its approval may still land; one grid's failure never hides the others; and a relay the chain was not read after is
// «checking», never «nothing moved» and never «working».
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

const { DLMM_PRO_PROGRAM_ID, GRID_DISC, GRID_LAYOUT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, gridPolicies, vaultAccountOf } = await import("./terms.ts");
const { ownAccount, planGridEnable, planGridResume, planGridStop } = await import("./enable.ts");
const { entryStateOf, gridLanded, gridLeft, gridPolicyCarries, policyStateHead, readGridOnChain } = await import("./chain.server.ts");
const { GridSignerRefused, gridAutoSigner } = await import("./signer.server.ts");
const { carePolicies } = await import("../care/terms.ts");
const { careVaultOf } = await import("../care/ssa-care.ts");
const { GRID_ENTRY_ESTIMATE, GRID_AGENT_FEE_LAMPORTS, GRID_POLICIES_RENT_LAMPORTS, GRID_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS, gridEntryCost } = await import("./costs.ts");
const { gridAutoRefusal } = await import("./judge.ts");
const { GridSendRefused } = await import("./cycle.ts");
const service = await import("./service.server.ts");
const { carePolicyExecuteInstruction } = await import("../care/ssa-care.ts");
const { createMemoryGuardStore } = await import("../guard/store.ts");
const { unsignedTransaction } = await import("../mandate/human.ts");
const { ssaAddress } = await import("../mandate/ssa.ts");

const key = (seed) => Keypair.fromSeed(Buffer.alloc(32, seed)).publicKey;
const HUMAN = key(11);
const AGENT = key(12);
const POOL = key(13);
const MINT_X = key(14);
const MINT_Y = key(15);
const THIEF = key(18);
const NOW_S = 1_800_000_000n;
const NOW_MS = Number(NOW_S) * 1000;
const ENV = { RYNTRA_GRID_AUTO: "devnet", RYNTRA_GRID_AUTO_AGENT: AGENT.toBase58() };
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const BLOCKHASH = "11111111111111111111111111111111";

const pool = { address: POOL, mintX: MINT_X, mintY: MINT_Y, programX: TOKEN_PROGRAM, programY: TOKEN_PROGRAM };
/* No cap on any sum and no end date. */
const terms = { human: HUMAN, agent: AGENT, pool, referral: null, caps: null, levels: [-600, -300, 0, 300, 600], expiresAt: null };
/* A grid approved before 27.11: its policy bounds an order and a day and ends — read and recognised as it was written. */
const LEGACY_TERMS = { ...terms, caps: { perOrder: { x: 1_000n, y: 2_000n }, daily: { x: 4_000n, y: 8_000n }, rentDaily: 100_000_000n }, expiresAt: NOW_S + 10n * 86_400n };
const config = { smartAccountIndex: 7n, creationFee: 0n, treasury: key(19) };
const plan = planGridEnable({ cluster: "devnet", terms, account: { kind: "absent", config }, fund: { x: 900n, y: 1_800n }, decimals: { x: 6, y: 6 }, nowSeconds: NOW_S });
const GRID = plan.grid;
const VAULT_X = vaultAccountOf(GRID.vault, MINT_X, TOKEN_PROGRAM);
const VAULT_Y = vaultAccountOf(GRID.vault, MINT_Y, TOKEN_PROGRAM);
const SETTINGS_STATE = { signers: [{ key: HUMAN, permissions: 7 }], threshold: 1, timeLock: 0, policySeed: 0n };

/* ------------------------------------------------------------------ a chain of this file's own */

const tokenAccount = (mint, owner, amount) => {
  const data = Buffer.alloc(165);
  mint.toBuffer().copy(data, 0);
  owner.toBuffer().copy(data, 32);
  data.writeBigUInt64LE(amount, 64);
  data[108] = 1;
  return { owner: TOKEN_PROGRAM, lamports: 2_039_280, executable: false, data, rentEpoch: 0 };
};
const plain = (lamports = 1_000_000) => ({ owner: new PublicKey("11111111111111111111111111111111"), lamports, executable: false, data: Buffer.alloc(0), rentEpoch: 0 });
const settingsAccount = () => {
  /* Enough of a settings account for `readSettings`: its discriminator, a signer, threshold 1, the policy seed. */
  const data = Buffer.alloc(8 + 16 + 32 + 2 + 4 + 8 + 8 + 1 + 8 + 1 + 4 + 33 + 1 + 9);
  Buffer.from([223, 179, 163, 190, 177, 224, 67, 173]).copy(data, 0);
  let at = 8 + 16 + 32;
  data.writeUInt16LE(1, at);
  at += 2 + 4 + 8 + 8;
  data[at] = 0;
  at += 1 + 8 + 1;
  data.writeUInt32LE(1, at);
  at += 4;
  HUMAN.toBuffer().copy(data, at);
  data[at + 32] = 7;
  at += 33 + 1;
  data[at] = 1;
  data.writeBigUInt64LE(5n, at + 1);
  return { owner: new PublicKey("SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG"), lamports: 3_000_000, executable: false, data, rentEpoch: 0 };
};

function chainOf(accounts = new Map()) {
  const sent = [];
  const state = { failAt: null, transport: false, onLand: () => {}, height: 100, readFails: false };
  const connection = {
    getGenesisHash: async () => DEVNET_GENESIS,
    getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 1 }),
    getBlockHeight: async () => state.height,
    confirmTransaction: async () => ({ value: { err: null } }),
    getAccountInfo: async (address) => accounts.get(address.toBase58()) ?? null,
    getMultipleAccountsInfo: async (keys) => {
      if (state.readFails) throw new TypeError("fetch failed");
      return keys.map((address) => accounts.get(address.toBase58()) ?? null);
    },
    getTokenAccountsByOwner: async () => ({ value: [] }),
    getBalance: async (address) => accounts.get(address.toBase58())?.lamports ?? 0,
    sendRawTransaction: async (bytes) => {
      const at = sent.length;
      sent.push(bytes);
      if (state.transport) throw new TypeError("fetch failed");
      if (state.failAt === at) throw Object.assign(new Error("Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1"), { logs: ["Program log: refused"] });
      state.onLand(at);
      return `sig-${at}`;
    },
  };
  return { connection, accounts, sent, state };
}
const wireOf = (instructions) => Buffer.from(unsignedTransaction(HUMAN, instructions, BLOCKHASH, []).serialize()).toString("base64");
const hashOf = (instructions) => service.__forTests.sha(unsignedTransaction(HUMAN, instructions, BLOCKHASH, []).message.serialize());

async function bookWith(status, extra = {}) {
  const store = createMemoryGuardStore();
  const entry = { v: 1, key: `g:devnet:${HUMAN.toBase58()}:200`, grid: service.gridToJson(GRID), status, messages: plan.transactions.map(hashOf), shape: { lower: 0.9, upper: 1.1, levels: 5 }, amount: 20, perLevel: { x: "300", y: "900" }, decimals: { x: 6, y: 6 }, events: [], createdAt: NOW_MS, updatedAt: NOW_MS, ...extra };
  await store.collection("gridAuto").set(entry.key, entry);
  return { store, entry };
}

/* ------------------------------------------------------------------ MAJOR 1 · an approval that lands in part */

test("MAJOR 1: the chain tells an entry's state — both policies working, the vault's money without them partial, nothing signing", () => {
  const none = { exists: false, amount: 0n, withheld: 0n };
  const base = { settings: true, place: false, tend: false, lamports: 0n, x: none, y: none, orders: [], own: { x: true, y: true }, feeCoins: { x: false, y: false } };
  assert.equal(entryStateOf(base), "signing", "a smart account alone may be another grid's");
  assert.equal(entryStateOf({ ...base, lamports: 110_000_000n }), "partial");
  assert.equal(entryStateOf({ ...base, place: true, lamports: 1n }), "partial");
  assert.equal(entryStateOf({ ...base, place: true, tend: true }), "working");
  assert.equal(gridLanded(base), false);
  assert.equal(gridLeft({ ...base, x: { exists: true, amount: 0n, withheld: 0n } }), true);
});

test("MAJOR 1: submit reads the chain after a relay that stopped half-way — the grid is «partial», told what landed, never «nothing moved»", async () => {
  const { store, entry } = await bookWith("signing");
  const chain = chainOf();
  chain.state.failAt = 1;
  chain.state.onLand = (at) => {
    if (at !== 0) return;
    chain.accounts.set(GRID.settings.toBase58(), settingsAccount());
    chain.accounts.set(GRID.vault.toBase58(), plain(110_000_000));
    chain.accounts.set(VAULT_X.toBase58(), tokenAccount(MINT_X, GRID.vault, 900n));
    chain.accounts.set(VAULT_Y.toBase58(), tokenAccount(MINT_Y, GRID.vault, 1_800n));
  };
  const answer = await service.submitGrid({ owner: HUMAN.toBase58(), key: entry.key, signed: plan.transactions.map(wireOf) }, { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "GRID_PARTIAL");
  assert.match(answer.reason, /1 of 3 landed/);
  assert.equal((await store.collection("gridAuto").get(entry.key)).status, "partial");
});

test("MAJOR 1: the rest of a partial approval is built with the seeds the account counts now, for the same vault; an ended grid is not resumed", () => {
  const state = { ...SETTINGS_STATE, policySeed: 4n };
  const resumed = planGridResume(GRID, state, { place: false, tend: false }, NOW_S);
  assert.equal(resumed.transactions.length, 2);
  assert.equal(resumed.grid.placeSeed, 5n);
  assert.equal(resumed.grid.tendSeed, 6n);
  assert.ok(resumed.grid.vault.equals(GRID.vault));
  assert.ok(resumed.grid.placePolicy.equals(ssaAddress.policy(GRID.settings, 5n)));
  const halfway = planGridResume(GRID, state, { place: true, tend: false }, NOW_S);
  assert.equal(halfway.transactions.length, 1);
  assert.equal(halfway.grid.placeSeed, GRID.placeSeed);
  assert.equal(halfway.grid.tendSeed, 5n);
  /* No end date: a resume is never too late. A grid approved before 27.11 with an end is not resumed past it. */
  assert.equal(planGridResume(GRID, state, { place: false, tend: false }, NOW_S + 400n * 86_400n).transactions.length, 2);
  const legacy = { ...GRID, terms: LEGACY_TERMS };
  assert.throws(() => planGridResume(legacy, state, { place: false, tend: false }, LEGACY_TERMS.expiresAt + 1n), /not resumed/);
});

test("MAJOR 1: a new grid never takes a vault the chain holds money in — a partial or unread entry keeps its index", () => {
  const rows = (entries) => entries.map(([vaultIndex, status, landed]) => ({ entry: { grid: { vaultIndex }, status, lastValidBlockHeight: 50, updatedAt: NOW_MS }, chain: landed === null ? null : { place: false, tend: false, lamports: landed ? 1n : 0n, x: { exists: false }, y: { exists: false } } }));
  const vaultIndexOf = (entries) => service.__forTests.vaultIndexOf(rows(entries), 100, NOW_MS);
  assert.equal(vaultIndexOf([]), 200);
  assert.equal(vaultIndexOf([[200, "signing", false]]), 200, "nothing landed and nothing can: the index is free again");
  assert.equal(vaultIndexOf([[200, "signing", true]]), 201, "money in it: never again");
  assert.equal(vaultIndexOf([[200, "partial", true]]), 201);
  assert.equal(vaultIndexOf([[200, "signing", null]]), 201, "unread: kept");
  assert.equal(vaultIndexOf([[200, "stopped", false], [203, "working", true]]), 204);
});

/* ------------------------------------------------------------------ MAJOR 2 · the state after a stop, from the chain */

test("MAJOR 2: a stop that landed — no policy, nothing left: the grid is stopped, its round cleared, and the status says nothing is left", async () => {
  const groups = [[...plan.transactions[1]]];
  const { store, entry } = await bookWith("stopping", { stoppingAt: NOW_MS, stoppedFrom: "working" });
  await store.collection("gridAuto").set(`s:${entry.key}`, { v: 1, messages: groups.map(hashOf), at: NOW_MS });
  await service.gridBookOf(store).write(entry.key, { v: 1, orders: [{ nftMint: key(30).toBase58(), side: "bid" }], queue: { ask: {}, bid: {} }, pending: null });
  const chain = chainOf();
  const relayed = await service.relayGridStop({ owner: HUMAN.toBase58(), key: entry.key, signed: groups.map(wireOf) }, { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(relayed.ok, true);
  assert.equal(relayed.revoked, true);
  assert.equal(relayed.left, false);
  assert.equal((await store.collection("gridAuto").get(entry.key)).status, "stopped");
  assert.deepEqual((await service.gridBookOf(store).read(entry.key)).orders, []);
  const status = await service.gridStatus(HUMAN.toBase58(), { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(status.grids[0].orders, 0);
  assert.equal(status.grids[0].left, false);
});

test("MAJOR 2: a grid «stopping» whose stop the chain shows done — no policy, nothing left — reads as stopped", async () => {
  const { store, entry } = await bookWith("stopping", { stoppingAt: NOW_MS, stoppedFrom: "working" });
  const status = await service.gridStatus(HUMAN.toBase58(), { env: ENV, store, connection: chainOf().connection, now: () => NOW_MS });
  assert.equal(status.grids[0].status, "stopped");
  assert.equal((await store.collection("gridAuto").get(entry.key)).status, "stopped");
});

test("MAJOR 2: «Take it back» over an emptied vault builds nothing — no close of an account that is gone, no account made for nothing", () => {
  const gone = { x: { exists: false, amount: 0n }, y: { exists: false, amount: 0n }, lamports: 0n };
  assert.equal(planGridStop(GRID, [], gone, { x: 6, y: 6 }, { policies: [] }).length, 0);
  /* The person's wrapped-SOL account closed by the last stop's unwrap: nothing is paid into it, so it is not made again. */
  assert.equal(planGridStop(GRID, [], gone, { x: 6, y: 6 }, { policies: [], ensureOwn: [{ mint: MINT_Y, program: TOKEN_PROGRAM }] }).length, 0);
  const half = planGridStop(GRID, [], { ...gone, y: { exists: true, amount: 0n } }, { x: 6, y: 6 }, { policies: [] });
  assert.equal(half.length, 1);
});

/* ------------------------------------------------------------------ MAJOR 3 · the person's missing token account */

test("MAJOR 3: the stop makes the person's missing token account before any collect pays into it, and unwraps wrapped SOL after", () => {
  const SOL = new PublicKey("So11111111111111111111111111111111111111112");
  const solGrid = { ...GRID, terms: { ...GRID.terms, pool: { ...pool, mintY: SOL } } };
  const order = { calls: [new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, keys: [], data: Buffer.from(GRID_DISC.cancel) })] };
  const stop = planGridStop(solGrid, [order], { x: { exists: true, amount: 0n }, y: { exists: true, amount: 0n }, lamports: 5n }, { x: 6, y: 9 }, { policies: [], ensureOwn: [{ mint: SOL, program: TOKEN_PROGRAM }] });
  const first = stop[0];
  assert.ok(first[0].programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && first[0].data[0] === 1, "an idempotent create first");
  assert.ok(first[0].keys[1].pubkey.equals(ownAccount(HUMAN, SOL, TOKEN_PROGRAM)) && first[0].keys[2].pubkey.equals(HUMAN));
  const last = stop.at(-1).at(-1);
  assert.ok(last.programId.equals(TOKEN_PROGRAM) && last.data[0] === 9 && last.keys[0].pubkey.equals(ownAccount(HUMAN, SOL, TOKEN_PROGRAM)), "the person's wrapped SOL closed to them");
});

/* ------------------------------------------------------------------ MAJOR 4 · the cost told before the signature */

test("MAJOR 4: the approval's SOL is told whole — the vault's rent, the agent's fees, the policies, the accounts, a new smart account — and what comes back", () => {
  const cost = gridEntryCost({ vaultAccounts: [TOKEN_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS], ownAccounts: [TOKEN_ACCOUNT_RENT_LAMPORTS], smartAccountFee: 1_000_000n });
  assert.equal(cost.parts.vaultRent, GRID_RENT_LAMPORTS);
  assert.equal(cost.parts.agentFees, GRID_AGENT_FEE_LAMPORTS);
  assert.equal(cost.parts.policies, GRID_POLICIES_RENT_LAMPORTS);
  assert.equal(cost.parts.accounts, TOKEN_ACCOUNT_RENT_LAMPORTS * 3n);
  assert.ok(cost.parts.smartAccount > 1_000_000n);
  assert.equal(cost.totalLamports, Object.values(cost.parts).reduce((sum, part) => sum + part, 0n));
  assert.equal(cost.backLamports, GRID_RENT_LAMPORTS + GRID_POLICIES_RENT_LAMPORTS + TOKEN_ACCOUNT_RENT_LAMPORTS * 2n, "the agent's fees, the person's own accounts and the smart account do not come back");
  assert.ok(GRID_ENTRY_ESTIMATE.totalLamports > GRID_RENT_LAMPORTS + GRID_AGENT_FEE_LAMPORTS);
  const grid = readFileSync(new URL("../../terminal/bots/Grid.tsx", import.meta.url), "utf8");
  assert.match(grid, /auto \? \[aw\.costTotal\(/, "«By itself» shows its own cost, not the manual orders'");
});

/* ------------------------------------------------------------------ MAJOR 5 · a coin's withheld transfer fee */

test("MAJOR 5: a vault account of a coin with a transfer fee is harvested to its mint before it closes, in the same transaction", () => {
  const feeGrid = { ...GRID, terms: { ...GRID.terms, pool: { ...pool, programX: TOKEN_2022_PROGRAM } } };
  const stop = planGridStop(feeGrid, [], { x: { exists: true, amount: 50n }, y: { exists: true, amount: 0n }, lamports: 0n }, { x: 6, y: 6 }, { policies: [], harvest: [{ mint: MINT_X, program: TOKEN_2022_PROGRAM }] });
  assert.equal(stop.length, 1);
  const [harvest, execute] = stop[0];
  assert.ok(harvest.programId.equals(TOKEN_2022_PROGRAM_ID) && harvest.data[0] === 26 && harvest.data[1] === 4, "HarvestWithheldTokensToMint");
  assert.ok(harvest.keys[0].pubkey.equals(MINT_X) && harvest.keys[1].pubkey.equals(vaultAccountOf(GRID.vault, MINT_X, TOKEN_2022_PROGRAM)));
  assert.ok(execute.programId.equals(new PublicKey("SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG")), "then the owner's execution that closes it");
});

/* ------------------------------------------------------------------ the rest of the review */

test("the judge refuses the agent's key among the accounts an execution passes on", () => {
  const inner = new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, keys: Array.from({ length: GRID_LAYOUT.cancel.accounts }, (_, index) => ({ pubkey: index === GRID_LAYOUT.cancel.signer ? GRID.vault : index === 15 ? AGENT : key(40 + index), isSigner: false, isWritable: true })), data: Buffer.concat([Buffer.from(GRID_DISC.cancel), Buffer.alloc(24)]) });
  const execute = carePolicyExecuteInstruction({ policy: GRID.tendPolicy, signer: AGENT, instructions: [inner], constraintIndices: [0], accountIndex: GRID.vaultIndex });
  const message = new TransactionMessage({ payerKey: AGENT, recentBlockhash: BLOCKHASH, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }), execute] }).compileToV0Message().serialize();
  assert.match(gridAutoRefusal(message, GRID, { tickCurrent: 0 }), /agent's key stands among/);
});

test("a transport that failed is not a refusal: the round keeps its send pending; a simulation the chain failed is", async () => {
  const signer = { publicKey: AGENT, signMessage: async () => new Uint8Array(64) };
  const chain = chainOf();
  chain.state.transport = true;
  await assert.rejects(service.agentSend(chain.connection, signer)([], []), (error) => !(error instanceof GridSendRefused) && /fetch failed/.test(error.message));
  const refusing = chainOf();
  refusing.state.failAt = 0;
  await assert.rejects(service.agentSend(refusing.connection, signer)([], []), (error) => error instanceof GridSendRefused);
});

test("a stop cancelled in the wallet lets the grid work on; one never sent lets it work on after the hold", async () => {
  const { store, entry } = await bookWith("stopping", { stoppingAt: NOW_MS, stoppedFrom: "working" });
  const answer = await service.relayGridStop({ owner: HUMAN.toBase58(), key: entry.key, signed: [], cancelled: true }, { env: ENV, store, connection: chainOf().connection, now: () => NOW_MS });
  assert.equal(answer.ok, true);
  assert.equal((await store.collection("gridAuto").get(entry.key)).status, "working");
  const held = { status: "stopping", stoppingAt: NOW_MS, stoppedFrom: "working", grid: { expiresAt: null } };
  assert.equal(service.standingOf(held, NOW_MS + 60_000), "stopping");
  assert.equal(service.standingOf(held, NOW_MS + service.GRID_STOP_HOLD_MS + 1), "working");
});

test("a grid with no end date works on; one approved before 27.11 past its end is told «expired» and the agent leaves it", () => {
  const open = { status: "working", grid: { expiresAt: null } };
  assert.equal(service.standingOf(open, NOW_MS + 10 * 365 * 86_400_000), "working", "no end date: never «expired»");
  assert.equal(service.standingOf({ status: "working", grid: {} }, NOW_MS + 10 * 365 * 86_400_000), "working", "absent is none");
  const entry = { status: "working", grid: { expiresAt: LEGACY_TERMS.expiresAt.toString() } };
  assert.equal(service.standingOf(entry, NOW_MS), "working");
  assert.equal(service.standingOf(entry, Number(LEGACY_TERMS.expiresAt) * 1000), "expired");
});

test("the book: a new grid keeps no cap and no end date; one approved before 27.11 keeps its caps and its end, from the very JSON it was written in", () => {
  const json = service.gridToJson(GRID);
  assert.equal(json.perOrder, undefined);
  assert.equal(json.daily, undefined);
  assert.equal(json.rentDaily, undefined);
  assert.equal(json.expiresAt, null);
  const back = service.gridFromJson(json);
  assert.equal(back.terms.caps, null);
  assert.equal(back.terms.expiresAt, null);
  /* The row an approval of 26–27.11 wrote: flat bounds and an end. */
  const old = { ...json, perOrder: { x: "1000", y: "2000" }, daily: { x: "4000", y: "8000" }, rentDaily: "100000000", expiresAt: LEGACY_TERMS.expiresAt.toString() };
  const read = service.gridFromJson(old);
  assert.deepEqual(read.terms.caps, LEGACY_TERMS.caps);
  assert.equal(read.terms.expiresAt, LEGACY_TERMS.expiresAt);
  assert.deepEqual(service.gridToJson(read), old, "written back to the byte");
  /* A row with only part of the old bounds is broken: never read as a new grid, whose policy bytes would not match. */
  assert.throws(() => service.gridFromJson({ ...old, daily: undefined }), /part of its bounds/);
});

test("with the switch closed the way back stays open: no grid starts, but status, stop and relay answer", async () => {
  const route = readFileSync(new URL("../../app/api/bots/grid-auto/route.ts", import.meta.url), "utf8");
  assert.match(route, /open \? actions : \{ \.\.\.actions, review: closed, submit: closed \}/);
  assert.doesNotMatch(route, /if \(!gridAutoGate\(process\.env\)\.open\) return Response/);
  const { store } = await bookWith("working");
  /* «closed» is said — a switch that says nothing is open on mainnet. */
  const CLOSED = { RYNTRA_GRID_AUTO: "closed" };
  const status = await service.gridStatus(HUMAN.toBase58(), { env: CLOSED, store, connection: chainOf().connection, now: () => NOW_MS });
  assert.equal(status.ok, true);
  assert.equal(status.grids.length, 1, "a devnet grid read with the switch closed");
  const review = await service.reviewGrid({ owner: HUMAN.toBase58(), pool: POOL.toBase58(), lower: 0.9, upper: 1.1, levels: 5, amount: 20 }, { env: CLOSED, store, connection: chainOf().connection });
  assert.equal(review.code, "GRID_AUTO_CLOSED");
  void THIEF;
});

/* ------------------------------------------------------------------ Open by default, only where the rounds can run */

test("with the switch saying nothing, a deployment that holds no agent key takes no grid on — one whose rounds nothing would run; the way back still answers", async () => {
  const { store } = await bookWith("working");
  /* Nothing said, no key of the agent's here (a preview, a stand): the review is refused before anything is read. */
  const review = await service.reviewGrid({ owner: HUMAN.toBase58(), pool: POOL.toBase58(), lower: 0.9, upper: 1.1, levels: 5, amount: 20 }, { env: {}, store, connection: chainOf().connection });
  assert.equal(review.ok, false);
  assert.equal(review.code, "GRID_AUTO_CLOSED");
  /* Her grids are read all the same. */
  const status = await service.gridStatus(HUMAN.toBase58(), { env: {}, store, connection: chainOf().connection, now: () => NOW_MS });
  assert.equal(status.ok, true);
});

/* ------------------------------------------------------------------ Her stop */

test("her stop is kept with the grid she signed for and drawn in her list; a grid it ended is left alone by the agent, and stays hers to take back", async () => {
  const { store, entry } = await bookWith("working", { stop: { pct: 10, price: 0.81, belowTick: -2_200 } });
  const chain = chainOf();
  const read = async () => (await service.gridStatus(HUMAN.toBase58(), { env: ENV, store, connection: chain.connection, now: () => NOW_MS })).grids[0];
  assert.deepEqual([(await read()).stop, (await read()).halted], [{ pct: 10, price: 0.81 }, false]);
  await store.collection("gridAuto").set(entry.key, { ...entry, halted: { at: NOW_MS } });
  const halted = await read();
  assert.deepEqual([halted.halted, halted.status], [true, "working"], "the way back is the same «Stop»: its rules still stand on the chain");
  /* A grid without a stop says none. */
  const plain = await bookWith("working");
  const view = (await service.gridStatus(HUMAN.toBase58(), { env: ENV, store: plain.store, connection: chain.connection, now: () => NOW_MS })).grids[0];
  assert.deepEqual([view.stop, view.halted], [null, false]);
  /* The agent's minute: a halted grid gets no round; a grid with a stop hands it to the round; the round's «halted» marks the grid. */
  const source = readFileSync(new URL("./service.server.ts", import.meta.url), "utf8");
  assert.match(source, /if \(standing === "working" && !row\.halted\) rows\.push\(row\);/);
  assert.match(source, /\.\.\.\(row\.stop \? \{ stop: \{ belowTick: row\.stop\.belowTick \} \} : \{\}\)/);
  assert.match(source, /const halted = round\.some\(\(line\) => line\.did === "halted"\);/);
  /* The review: a stop outside its bounds, or not under the lowest level, is refused — never rounded into another. */
  assert.deepEqual(service.GRID_STOP_PCT, { min: 0.5, max: 90 });
  assert.match(source, /belowTick >= Math\.min\(\.\.\.levels\)\) return fail\("GRID_STOP"/);
  /* The door passes her stop on only when she picked one. */
  assert.match(source, /body\.stopPct === undefined \|\| body\.stopPct === null \? \{\} : \{ stopPct: number\(body\.stopPct\) \}/);
});

test("the screen's switch reads as the server's — open on mainnet unless it says otherwise; the ticket's stops and both languages' words", async () => {
  const { gridAutoMode, gridAutoFor, GRID_STOPS } = await import("../../city/lib/bots/grid-auto.ts");
  assert.deepEqual([undefined, "", "mainnet", "devnet", "closed", "off", "on"].map(gridAutoMode), ["mainnet", "mainnet", "mainnet", "devnet", "closed", "closed", "closed"]);
  assert.equal(gridAutoFor("mainnet", gridAutoMode(undefined)), true);
  assert.equal(gridAutoFor("devnet", gridAutoMode(undefined)), false);
  assert.equal(gridAutoFor("mainnet", gridAutoMode("closed")), false);
  assert.deepEqual([...GRID_STOPS], [0, 5, 10, 20]);
  /* Her own figure, as typed — the chips only fill the field; the bounds are the engine's own. */
  const { gridStopTyped, GRID_STOP_BOUNDS } = await import("../../city/lib/bots/grid-auto.ts");
  assert.deepEqual(GRID_STOP_BOUNDS, service.GRID_STOP_PCT);
  assert.deepEqual(["", "0", "0,0", "7", "7,5", "12.5", "90", "0.5%"].map(gridStopTyped), [0, 0, 0, 7, 7.5, 12.5, 90, 0.5]);
  assert.deepEqual(["0.4", "91", "abc", "7.55", "-3"].map(gridStopTyped), [null, null, null, null, null]);
  const { GRID_AUTO } = await import("../../terminal/bots/grid-auto-words.ts");
  for (const lang of ["en", "uk"]) {
    for (const key of ["stopRule", "stopOff", "stopHow", "halted", "haltedLine"]) assert.ok(GRID_AUTO[lang][key], `${lang}.${key}`);
    assert.match(GRID_AUTO[lang].stopLine("0.81"), /0\.81/);
  }
  /* The line says what the stop does not do: it does not sell. */
  assert.match(GRID_AUTO.en.stopLine("1"), /not sold/);
  assert.match(GRID_AUTO.uk.stopLine("1"), /не продана/);
  const screen = readFileSync(new URL("../../terminal/bots/Grid.tsx", import.meta.url), "utf8");
  assert.match(screen, /\.\.\.\(autoStop > 0 \? \{ stopPct: autoStop \} : \{\}\)/);
  assert.match(screen, /data-grid-auto-stop-line=""/);
  const client = readFileSync(new URL("../../city/lib/bots/grid-auto.ts", import.meta.url), "utf8");
  assert.match(client, /typeof review\.stopPct === 'number' && built\.stop\?\.pct !== review\.stopPct/, "another stop than her ticket's asks the wallet nothing");
});

/* ------------------------------------------------------------------ second review · a care's policies at the grid's addresses */

const SSA_PROGRAM = new PublicKey("SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG");
/** A smart account policy as the program keeps it: its head, one signer at threshold 1, a state, its limits' count. */
function policyAccountOf({ settings, seed, signer, state, limits }) {
  const head = Buffer.alloc(8 + 32 + 8 + 1 + 8 + 8);
  Buffer.from([222, 135, 7, 163, 235, 177, 33, 68]).copy(head, 0);
  settings.toBuffer().copy(head, 8);
  head.writeBigUInt64LE(seed, 40);
  const signers = Buffer.alloc(4);
  signers.writeUInt32LE(1);
  const tail = Buffer.alloc(2 + 4);
  tail.writeUInt16LE(1, 0);
  const count = Buffer.alloc(4);
  count.writeUInt32LE(limits);
  return { owner: SSA_PROGRAM, lamports: 6_304_280, executable: false, data: Buffer.concat([head, signers, signer.toBuffer(), Buffer.of(7), tail, state, count, Buffer.alloc(96)]), rentEpoch: 0 };
}
const gridPolicyAccount = (grid, which, overrides = {}) => {
  const policy = gridPolicies(grid.terms, grid.vault, grid.vaultIndex)[which];
  return policyAccountOf({ settings: grid.settings, seed: which === "place" ? grid.placeSeed : grid.tendSeed, signer: grid.terms.agent, state: policyStateHead(policy), limits: policy.spendingLimits.length, ...overrides });
};

/* The person has a care (seeds 1, 2); a grid's approval named the next two, P3 and P4 — and was cancelled in the wallet. */
const GRID34 = planGridEnable({ cluster: "devnet", terms, account: { kind: "present", settings: GRID.settings, state: { ...SETTINGS_STATE, policySeed: 2n } }, fund: { x: 900n, y: 1_800n }, decimals: { x: 6, y: 6 }, nowSeconds: NOW_S }).grid;
/* A second care then takes P3 and P4: its own policies, the same agent, its own vault. */
const CARE_TERMS = { human: HUMAN, agent: AGENT, pool: { kind: "dlmm", address: key(40), mintX: MINT_X, mintY: MINT_Y, programX: TOKEN_PROGRAM, programY: TOKEN_PROGRAM }, fees: "wallet", rebalance: false, stopBelow: null, expiresAt: NOW_S + 10n * 86_400n };
const CARE = carePolicies(CARE_TERMS, careVaultOf(GRID.settings, 2), 2);
const carePolicyAccount = (seed, policy) => policyAccountOf({ settings: GRID.settings, seed, signer: AGENT, state: policyStateHead(policy), limits: policy.spendingLimits.length });

function careOnGridAddresses() {
  const chain = chainOf();
  chain.accounts.set(GRID.settings.toBase58(), settingsAccount());
  chain.accounts.set(GRID34.placePolicy.toBase58(), carePolicyAccount(3n, CARE.exit));
  chain.accounts.set(GRID34.tendPolicy.toBase58(), carePolicyAccount(4n, CARE.tend));
  return chain;
}
async function bookWith34(status, extra = {}) {
  const store = createMemoryGuardStore();
  const entry = { v: 1, key: `g:devnet:${HUMAN.toBase58()}:200`, grid: service.gridToJson(GRID34), status, messages: [], shape: { lower: 0.9, upper: 1.1, levels: 5 }, amount: 20, perLevel: { x: "300", y: "900" }, decimals: { x: 6, y: 6 }, events: [], createdAt: NOW_MS, updatedAt: NOW_MS, ...extra };
  await store.collection("gridAuto").set(entry.key, entry);
  return { store, entry };
}

const LEGACY34 = { ...GRID34, terms: LEGACY_TERMS };

test("no cap (27.11): a new grid's policies are told its own by their bytes with no limit; a grid approved before keeps being told its own by its limits — never the one for the other", async () => {
  assert.equal(gridPolicies(GRID34.terms, GRID34.vault, GRID34.vaultIndex).place.spendingLimits.length, 0);
  assert.equal(gridPolicyCarries(gridPolicyAccount(GRID34, "place"), GRID34, "place"), true, "the new «place», no limit");
  assert.equal(gridPolicyCarries(gridPolicyAccount(GRID34, "place", { limits: 3 }), GRID34, "place"), false, "limits it does not carry");
  /* The grids already working on the chain with the old bounds: status, «Stop» and «Revoke» still find them. */
  assert.equal(gridPolicies(LEGACY34.terms, LEGACY34.vault, LEGACY34.vaultIndex).place.spendingLimits.length, 3);
  assert.equal(gridPolicyCarries(gridPolicyAccount(LEGACY34, "place"), LEGACY34, "place"), true, "the old «place», three limits");
  assert.equal(gridPolicyCarries(gridPolicyAccount(LEGACY34, "tend"), LEGACY34, "tend"), true, "the old «tend»");
  assert.equal(gridPolicyCarries(gridPolicyAccount(LEGACY34, "place", { limits: 0 }), LEGACY34, "place"), false, "the old one with no limits is not it");
  assert.equal(gridPolicyCarries(gridPolicyAccount(LEGACY34, "place"), GRID34, "place"), false, "an old policy is not a new grid's");
  assert.equal(gridPolicyCarries(gridPolicyAccount(GRID34, "place"), LEGACY34, "place"), false, "a new policy is not an old grid's");
  const chain = chainOf();
  chain.accounts.set(LEGACY34.placePolicy.toBase58(), gridPolicyAccount(LEGACY34, "place"));
  chain.accounts.set(LEGACY34.tendPolicy.toBase58(), gridPolicyAccount(LEGACY34, "tend"));
  const read = await readGridOnChain(chain.connection, service.gridFromJson(service.gridToJson(LEGACY34)));
  assert.equal(read.place && read.tend, true, "an old grid read back from its book row is still the grid's own");
});

test("NEW MAJOR: a policy is the grid's only when its bytes carry the grid's rules — the vault's index, the agent alone, the constraints, the limits", async () => {
  const chain = chainOf();
  chain.accounts.set(GRID34.placePolicy.toBase58(), gridPolicyAccount(GRID34, "place"));
  chain.accounts.set(GRID34.tendPolicy.toBase58(), gridPolicyAccount(GRID34, "tend"));
  const read = await readGridOnChain(chain.connection, GRID34);
  assert.equal(read.place && read.tend, true, "the grid's own policies");
  assert.deepEqual(read.foreign, { place: false, tend: false });
  assert.equal(gridPolicyCarries(gridPolicyAccount(GRID34, "place"), GRID34, "tend"), false, "«place» is not «tend»");
  assert.equal(gridPolicyCarries(gridPolicyAccount(GRID34, "place", { signer: THIEF }), GRID34, "place"), false, "another signer");
  assert.equal(gridPolicyCarries(gridPolicyAccount(GRID34, "place", { settings: key(41) }), GRID34, "place"), false, "another smart account");
  assert.equal(gridPolicyCarries(gridPolicyAccount(GRID34, "place", { limits: 1 }), GRID34, "place"), false, "a limit it does not carry");
  const otherVault = gridPolicies(GRID34.terms, GRID34.vault, 201).place;
  assert.equal(gridPolicyCarries(gridPolicyAccount(GRID34, "place", { state: policyStateHead(otherVault) }), GRID34, "place"), false, "another vault's index");
  assert.equal(gridPolicyCarries({ ...gridPolicyAccount(GRID34, "place"), owner: THIEF }, GRID34, "place"), false, "not the smart account program's");
  const care = await readGridOnChain(careOnGridAddresses().connection, GRID34);
  assert.equal(care.place || care.tend, false);
  assert.deepEqual(care.foreign, { place: true, tend: true });
});

test("NEW MAJOR: a care at P3 and P4 never makes a cancelled grid «working» — not on screen, not for the agent, not for a revoke", async () => {
  for (const extra of [{}, { sentAt: NOW_MS, lastValidBlockHeight: 50 }]) {
    const { store, entry } = await bookWith34("signing", extra);
    const chain = careOnGridAddresses();
    const status = await service.gridStatus(HUMAN.toBase58(), { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
    assert.deepEqual(status.grids, [], "no grid «Working» that is not there");
    assert.equal((await store.collection("gridAuto").get(entry.key)).status, "signing");
    const revoke = await service.stopGrid({ owner: HUMAN.toBase58(), key: entry.key, keep: true }, { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
    assert.equal(revoke.ok, false, "nothing of the grid's to revoke");
    assert.equal(chain.sent.length, 0);
  }
});

test("NEW MAJOR: the agent's signer refuses a grid whose policy addresses carry a care's rules — the key never signs", async () => {
  const chain = careOnGridAddresses();
  let signed = 0;
  const key = { mode: "local", keyRef: null, sign: async () => (signed += 1, new Uint8Array(64)) };
  const signer = gridAutoSigner(key, { grid: GRID34, connection: chain.connection, journal: async () => undefined, working: async () => true, readTick: async () => 0 });
  await assert.rejects(signer.signMessage(new Uint8Array(32)), (error) => error instanceof GridSignerRefused && /not the grid's/.test(error.reason));
  assert.equal(signed, 0);
});

test("NEW MAJOR: a stop removes only the grid's own policy — a care's at the grid's other address stays", async () => {
  const { store, entry } = await bookWith34("working");
  const chain = careOnGridAddresses();
  chain.accounts.set(GRID34.placePolicy.toBase58(), gridPolicyAccount(GRID34, "place"));
  const built = await service.stopGrid({ owner: HUMAN.toBase58(), key: entry.key, keep: true }, { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(built.ok, true);
  assert.equal(built.transactions.length, 1);
  const keys = VersionedTransaction.deserialize(Buffer.from(built.transactions[0], "base64")).message.staticAccountKeys.map((k) => k.toBase58());
  assert.ok(keys.includes(GRID34.placePolicy.toBase58()), "the grid's «place» is removed");
  assert.ok(!keys.includes(GRID34.tendPolicy.toBase58()), "the care's policy at P4 is never touched");
});

/* ------------------------------------------------------------------ second review · the money's other edges */

test("a vault's index stays taken while its signed approval may still land — free once its blockhash is past", () => {
  const row = (lastValidBlockHeight) => ({ entry: { grid: { vaultIndex: 200 }, status: "signing", lastValidBlockHeight, updatedAt: NOW_MS }, chain: { place: false, tend: false, lamports: 0n, x: { exists: false }, y: { exists: false } } });
  assert.equal(service.__forTests.vaultIndexOf([row(500)], 400, NOW_MS), 201, "its transactions may still land: never handed out again");
  assert.equal(service.__forTests.vaultIndexOf([row(500)], null, NOW_MS), 201, "the height unread: kept");
  assert.equal(service.__forTests.vaultIndexOf([row(500)], 501, NOW_MS), 200, "past its last block: nothing of it can land");
  assert.equal(service.__forTests.blockhashGone({ updatedAt: NOW_MS }, null, NOW_MS + service.GRID_BLOCKHASH_HOLD_MS - 1), false);
  assert.equal(service.__forTests.blockhashGone({ updatedAt: NOW_MS }, null, NOW_MS + service.GRID_BLOCKHASH_HOLD_MS + 1), true);
});

test("submit writes that the approval went out before its first transaction leaves — a function cut off after it still holds the vault", async () => {
  const { store, entry } = await bookWith("signing");
  const chain = chainOf();
  let seen = null;
  chain.state.onLand = async (at) => {
    if (at === 0) seen = store.collection("gridAuto").get(entry.key);
  };
  await service.submitGrid({ owner: HUMAN.toBase58(), key: entry.key, signed: plan.transactions.map(wireOf) }, { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal((await seen).sentAt, NOW_MS);
});

test("one grid whose start fails to read its pool never hides the others: it reads «checking», they read as they are", async () => {
  const { store, entry } = await bookWith34("partial");
  const other = planGridEnable({ cluster: "devnet", terms, account: { kind: "present", settings: GRID.settings, state: { ...SETTINGS_STATE, policySeed: 6n } }, fund: { x: 900n, y: 1_800n }, decimals: { x: 6, y: 6 }, nowSeconds: NOW_S, vaultIndex: 201 }).grid;
  const otherKey = `g:devnet:${HUMAN.toBase58()}:201`;
  await store.collection("gridAuto").set(otherKey, { ...entry, key: otherKey, grid: service.gridToJson(other), status: "working" });
  const chain = chainOf();
  chain.accounts.set(GRID34.placePolicy.toBase58(), gridPolicyAccount(GRID34, "place"));
  chain.accounts.set(GRID34.tendPolicy.toBase58(), gridPolicyAccount(GRID34, "tend"));
  chain.accounts.set(other.placePolicy.toBase58(), gridPolicyAccount(other, "place"));
  chain.accounts.set(other.tendPolicy.toBase58(), gridPolicyAccount(other, "tend"));
  /* Both policies of the half-started grid landed: it starts — and its pool is not there to read. */
  const status = await service.gridStatus(HUMAN.toBase58(), { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(status.ok, true);
  const byIndex = Object.fromEntries(status.grids.map((grid) => [grid.vaultIndex, grid.status]));
  assert.deepEqual(byIndex, { 200: "checking", 201: "working" });
  assert.equal((await store.collection("gridAuto").get(entry.key)).status, "partial", "read again next time");
});

test("the chain unread after the approval's relay — its first transaction landed — is «checking», never «nothing moved»; the next read settles it", async () => {
  const { store, entry } = await bookWith34("signing", { messages: plan.transactions.map(hashOf) });
  const chain = chainOf();
  chain.state.failAt = 1;
  chain.state.onLand = (at) => {
    if (at === 0) chain.state.readFails = true;
  };
  const answer = await service.submitGrid({ owner: HUMAN.toBase58(), key: entry.key, signed: plan.transactions.map(wireOf) }, { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(answer.code, "GRID_CHECKING");
  assert.equal((await store.collection("gridAuto").get(entry.key)).status, "checking");
  assert.equal(service.standingOf(await store.collection("gridAuto").get(entry.key), NOW_MS), "checking", "the agent waits");
  /* The chain answers again: both of the grid's policies are there. */
  chain.state.readFails = false;
  chain.accounts.set(GRID34.placePolicy.toBase58(), gridPolicyAccount(GRID34, "place"));
  chain.accounts.set(GRID34.tendPolicy.toBase58(), gridPolicyAccount(GRID34, "tend"));
  await service.gridBookOf(store).write(entry.key, { v: 1, orders: [], queue: { ask: {}, bid: {} }, pending: null });
  const status = await service.gridStatus(HUMAN.toBase58(), { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(status.grids[0].status, "working");
});

test("the chain unread after a stop's relay is «checking», never «working» again; the next read settles it — stopped", async () => {
  const groups = [[...plan.transactions[1]]];
  const { store, entry } = await bookWith34("stopping", { stoppingAt: NOW_MS, stoppedFrom: "working" });
  await store.collection("gridAuto").set(`s:${entry.key}`, { v: 1, messages: groups.map(hashOf), at: NOW_MS, lastValidBlockHeight: 500 });
  const chain = chainOf();
  chain.accounts.set(GRID34.placePolicy.toBase58(), gridPolicyAccount(GRID34, "place"));
  chain.accounts.set(GRID34.tendPolicy.toBase58(), gridPolicyAccount(GRID34, "tend"));
  chain.state.onLand = () => {
    chain.accounts.delete(GRID34.placePolicy.toBase58());
    chain.accounts.delete(GRID34.tendPolicy.toBase58());
    chain.state.readFails = true;
  };
  const answer = await service.relayGridStop({ owner: HUMAN.toBase58(), key: entry.key, signed: groups.map(wireOf) }, { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(answer.code, "GRID_CHECKING");
  const held = await store.collection("gridAuto").get(entry.key);
  assert.equal(held.status, "checking");
  assert.equal(service.standingOf(held, NOW_MS + service.GRID_STOP_HOLD_MS + 1), "checking", "the agent never works it on a stop it did not read");
  chain.state.readFails = false;
  const status = await service.gridStatus(HUMAN.toBase58(), { env: ENV, store, connection: chain.connection, now: () => NOW_MS });
  assert.equal(status.grids[0].status, "stopped");
});

test("a grid's round every minute — one round a window, a round still at work holds the grid, a done one frees it, and a grid keeps one claim", async () => {
  const store = createMemoryGuardStore();
  const KEY = "g:mainnet:someone:200";
  const T = 1_800_000_000_000;
  assert.equal(service.GRID_TICK_MS, 60_000);
  assert.equal(await service.claimGridTick(store, KEY, T), true, "the first round of the window takes the grid");
  assert.equal(await service.claimGridTick(store, KEY, T + 10_000), false, "a second instance in the same window does not");
  /* The next minute: the round before has not said it is done, and could still be sending. */
  assert.equal(await service.claimGridTick(store, KEY, T + 61_000), false, "a round still at work holds the grid into the next window");
  await service.doneGridTick(store, KEY, T);
  assert.equal(await service.claimGridTick(store, KEY, T + 62_000), true, "a round that is done frees the grid at once");
  const claims = store.collection(service.GRID_AUTO_BOOK);
  assert.equal(await claims.get(`t:${KEY}:${Math.floor(T / 60_000)}`), undefined, "the window before is dropped: one claim a grid, not one a minute for ever");
  /* A round that died without a word holds the grid no longer than any round can live. */
  assert.equal(await service.claimGridTick(store, KEY, T + 62_000 + 60_000), false);
  assert.equal(await service.claimGridTick(store, KEY, T + 62_000 + service.GRID_ROUND_HOLD_MS + 1), true);
});

test("the order of a pass — a grid in the middle of her stop, then one under her stop now, then the grid served longest ago (never served — first)", () => {
  const rows = ["a", "b", "c", "d"].map((key) => ({ key }));
  const last = new Map([["a", { at: 300 }], ["b", { at: 100 }], ["c", { at: 200, halting: true }]]);
  assert.deepEqual(service.passOrder(rows, last, new Set(["a"])).map((row) => row.key), ["c", "a", "d", "b"]);
  assert.deepEqual(service.passOrder(rows, last, new Set()).map((row) => row.key), ["c", "d", "b", "a"]);
});

const AGENT_KEY = { mode: "local", keyRef: null, sign: async () => new Uint8Array(64) };

test("a minute that runs out leaves the grid served last — the grid left out goes first the next minute, never the same grid for ever", async () => {
  const { store, entry } = await bookWith("working");
  const other = `g:devnet:${HUMAN.toBase58()}:201`;
  await store.collection("gridAuto").set(other, { ...entry, key: other });
  /* The first grid in the book was served a minute ago; the other, two. */
  await service.doneGridTick(store, entry.key, NOW_MS - 60_000);
  await service.doneGridTick(store, other, NOW_MS - 120_000);
  let clock = NOW_MS;
  const chain = chainOf();
  const read = chain.connection.getAccountInfo;
  /* A slow pool read eats the pass's minute: one grid a pass. */
  chain.connection.getAccountInfo = async (address) => {
    if (address.equals(POOL)) clock += service.GRID_PASS_BUDGET_MS + 5_000;
    return read(address);
  };
  const deps = { store, connection: chain.connection, now: () => clock, key: AGENT_KEY };
  const first = await service.gridAutoMinute(ENV, deps);
  assert.equal(first.ran, true);
  assert.deepEqual(first.lines.map((line) => line.key), [other], "the grid served longest ago goes first");
  assert.equal(first.skipped, 1);
  clock = NOW_MS + 60_000;
  const second = await service.gridAutoMinute(ENV, deps);
  assert.deepEqual(second.lines.map((line) => line.key), [entry.key], "the grid left out goes first the next minute");
  assert.equal(second.skipped, 1);
});

test("the pass's clock starts before its first read — past its minute a «checking» grid is read the next minute, not in this one", async () => {
  const { store, entry } = await bookWith("checking");
  const chain = chainOf();
  let reads = 0;
  for (const name of ["getAccountInfo", "getMultipleAccountsInfo"]) {
    const inner = chain.connection[name];
    chain.connection[name] = async (...args) => {
      reads += 1;
      return inner(...args);
    };
  }
  const answer = await service.gridAutoMinute(ENV, { store, connection: chain.connection, now: () => NOW_MS, key: AGENT_KEY, budgetMs: -1 });
  assert.equal(answer.ran, true);
  assert.equal(reads, 0, "nothing read past the pass's minute");
  assert.equal((await store.collection("gridAuto").get(entry.key)).status, "checking", "read the next minute");
});
