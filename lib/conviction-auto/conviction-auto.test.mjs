// The Conviction Pool's ladder put in by the agent: the program's layout held to the SDK's IDL, the one policy of the
// person's smart account the terms become — what it pins, the floor as the program's unsigned bytes read it, that it fits
// the person's one transaction — the judge of the agent's bytes, the approval, the gate on the Conviction Pool's own
// switch, and the service's plain parts. The chain itself is rehearsed in `scripts/launch-qa/conviction-auto-rehearsal.mjs`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BorshInstructionCoder } from "@coral-xyz/anchor";
import { DlmmProIDL, derivePosition, findNftAccount } from "@meteora-ag/dlmm-pro-sdk";
import BN from "bn.js";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage } from "@solana/web3.js";

const terms = await import("./terms.ts");
const { ADD_DATA, LADDER_RANGES, CONVICTION_DISC, CONVICTION_LAYOUT, CONVICTION_RULES, CONVICTION_VAULT_BASE, CONVICTION_VAULT_LAST, CONVICTION_WATCH_DAYS, DLMM_PRO_PROGRAM_ID, LOCK_DATA, OPEN_DATA, STATIC_POOL_DATA, convictionPolicy, convictionRuleOf, convictionTermsRefusal, floorConstraints, floorTickOf, ladderLockBound, readLockSchedule, readOpenRanges, readStaticPoolPrice } = terms;
const { GRID_VAULT_BASE, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, vaultAccountOf } = await import("../grid-auto/terms.ts");
const { fits } = await import("../mandate/human.ts");
const { instructionRefusal } = await import("../mandate/judge.ts");
const { ALL_PERMISSIONS, settingsSyncInstruction } = await import("../mandate/ssa.ts");
const { HOLD_MONTHS, HOLD_MONTHS_DEFAULT, HOLD_XS, HOLD_X_DEFAULT } = await import("../../city/lib/command/hold.ts");
const { CONVICTION_TERMS, convictionSchedule } = await import("../core/launch/conviction.ts");
const { AGENT_KEY_ENV: GATE_KEY_ENV, convictionAutoGate, launchClusterOf } = await import("./gate.ts");
const { AGENT_KEY_ENV } = await import("../mandate/agent-service.server.ts");
const { convictionOpenFor } = await import("../launch/conviction.server.ts");
const { ladderExecute } = await import("./build.server.ts");
const { convictionAutoRefusal, CLIFF_SLACK_SECONDS } = await import("./judge.ts");
const { planConvictionEnable, planConvictionStop } = await import("./enable.ts");
const { entryStateOf, ladderLine, standingOf, vaultIndexOf, LADDER_STOP_HOLD_MS, MAIN_SEEN_MS, steadyMainPrice } = await import("./service.server.ts");
const { CONVICTION_ENTRY_ESTIMATE, convictionEntryCost, TOKEN_2022_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS } = await import("./costs.ts");

const key = (seed) => Keypair.fromSeed(Buffer.alloc(32, seed)).publicKey;
const HUMAN = key(1);
const AGENT = key(2);
const POOL = key(3);
const COIN = key(4);
const USDC = key(5);
const VAULT = key(6);
const CONFIG = key(10);
const NOW = 1_800_000_000n;
const SPACING = 100;
const pool = { address: POOL, mintX: COIN, mintY: USDC, programX: TOKEN_2022_PROGRAM, programY: TOKEN_PROGRAM, kind: "static", config: CONFIG, tickSpacing: SPACING };
const FLOOR = -90_000;
const NFT = Keypair.fromSeed(Buffer.alloc(32, 20)).publicKey;
const POSITION = derivePosition(NFT, DLMM_PRO_PROGRAM_ID);
const TERMS = { human: HUMAN, agent: AGENT, coin: COIN, nftMint: NFT, pool, x: 2, lockMonths: 6, floorTick: FLOOR, expiresAt: null, lockBound: ladderLockBound(6, NOW) };

const ix = (name) => DlmmProIDL.instructions.find((entry) => entry.name === name);
const places = (name) => Object.fromEntries(ix(name).accounts.map((account, index) => [account.name, index]));
const coder = new BorshInstructionCoder(DlmmProIDL);

test("the gate is the Conviction Pool's own switch: mainnet open with the registry's agent unless RYNTRA_CONVICTION=closed; the devnet stand with its agent's key", () => {
  const agent = () => AGENT;
  const open = convictionAutoGate({}, agent);
  assert.equal(open.open && open.network, "mainnet");
  assert.ok(open.open && open.agent.equals(AGENT));
  assert.equal(convictionAutoGate({ RYNTRA_CONVICTION: "open" }, agent).open, true);
  /* The rollback switch closes the agent's ladder with the Conviction Pool itself. */
  assert.deepEqual(convictionAutoGate({ RYNTRA_CONVICTION: "closed" }, agent), { open: false });
  /* No registry agent, no agent ladder. */
  assert.deepEqual(convictionAutoGate({}, () => null), { open: false });
  /* The engine's own gate says the same. */
  assert.equal(convictionOpenFor({ cluster: "mainnet" }, {}), true);
  assert.equal(convictionOpenFor({ cluster: "mainnet" }, { RYNTRA_CONVICTION: "closed" }), false);
  /* The stand off production only, as the launch's own rule; its agent is the key it holds. */
  const stand = Keypair.generate();
  const devnet = convictionAutoGate({ RYNTRA_LAUNCH_STAND: "devnet", [GATE_KEY_ENV]: JSON.stringify([...stand.secretKey]) }, () => null);
  assert.equal(devnet.open && devnet.network, "devnet");
  assert.ok(devnet.open && devnet.agent.equals(stand.publicKey));
  assert.deepEqual(convictionAutoGate({ RYNTRA_LAUNCH_STAND: "devnet" }, agent), { open: false });
  assert.equal(launchClusterOf({ RYNTRA_LAUNCH_STAND: "devnet", VERCEL_ENV: "production" }), "mainnet");
  assert.deepEqual(convictionAutoGate({ RYNTRA_LAUNCH_STAND: "devnet", VERCEL_ENV: "production", [GATE_KEY_ENV]: JSON.stringify([...stand.secretKey]) }, () => null), { open: false });
  assert.equal(GATE_KEY_ENV, AGENT_KEY_ENV);
});

test("the discriminators and account places are the IDL's", () => {
  for (const [name, disc] of [["initialize_pool_with_static_config", CONVICTION_DISC.staticPool], ["initialize_launch_pool", CONVICTION_DISC.launchPool], ["open_position", CONVICTION_DISC.open], ["add_liquidity_by_weight", CONVICTION_DISC.add], ["lock_vesting_position", CONVICTION_DISC.lock]]) {
    assert.deepEqual(Buffer.from(ix(name).discriminator), Buffer.from(disc), name);
  }
  const check = (idlName, layout, names) => {
    const at = places(idlName);
    for (const [name, place] of names) assert.equal(at[name], layout[place], `${idlName}.${name}`);
    assert.equal(ix(idlName).accounts.length, layout.accounts, idlName);
  };
  check("initialize_pool_with_static_config", CONVICTION_LAYOUT.staticPool, [["pool", "pool"], ["token_x_mint", "mintX"], ["token_y_mint", "mintY"], ["config", "config"], ["creator", "creator"], ["payer", "payer"]]);
  check("initialize_launch_pool", CONVICTION_LAYOUT.launchPool, [["pool", "pool"], ["token_x_mint", "mintX"], ["token_y_mint", "mintY"], ["creator", "creator"], ["payer", "payer"], ["user_token_x", "userTokenX"], ["user_token_y", "userTokenY"]]);
  check("open_position", CONVICTION_LAYOUT.open, [["pool", "pool"], ["nft_mint", "nftMint"], ["nft_account", "nftAccount"], ["position", "position"], ["owner", "owner"], ["payer", "payer"]]);
  check("add_liquidity_by_weight", CONVICTION_LAYOUT.add, [["pool", "pool"], ["position", "position"], ["nft_account", "nftAccount"], ["user_token_x", "userTokenX"], ["user_token_y", "userTokenY"], ["token_x_mint", "tokenXMint"], ["token_y_mint", "tokenYMint"], ["signer", "signer"]]);
  check("lock_vesting_position", CONVICTION_LAYOUT.lock, [["pool", "pool"], ["position", "position"], ["nft_account", "nftAccount"], ["signer", "signer"]]);
});

const openData = (ranges) => coder.encode("open_position", { parameters: { tick_ranges: ranges.map(([lower, upper]) => ({ tick_lower_id: lower, tick_upper_id: upper })) } });
const addData = (maxX, maxY) => coder.encode("add_liquidity_by_weight", { parameters: { max_amount_x: new BN(maxX.toString()), max_amount_y: new BN(maxY.toString()), expected_layout_version: null, bitmap: new BN(1), multiplier: new BN(1), liquidities: Buffer.from([1]) }, remaining_account_info: { slices: [] } });
const schedule6 = convictionSchedule(6);
const lockData = (cliff, overrides = {}) =>
  coder.encode("lock_vesting_position", { parameters: { cliff_point: new BN(cliff.toString()), cliff_unlock_bps: overrides.cliffUnlockBps ?? schedule6.cliffUnlockBps, bps_per_period: overrides.bpsPerPeriod ?? schedule6.bpsPerPeriod, period_frequency: new BN(overrides.period ?? schedule6.periodSeconds), number_of_period: overrides.periods ?? schedule6.periods, bps: overrides.bps ?? 10_000, expected_layout_version: null } });

test("the byte places the policy and the judge read are where the program's own coder writes them", () => {
  const add = addData(1111111111n, 2222222222n);
  assert.equal(add.readBigUInt64LE(ADD_DATA.maxX), 1111111111n);
  assert.equal(add.readBigUInt64LE(ADD_DATA.maxY), 2222222222n);
  const lock = lockData(1_900_000_000n, { cliffUnlockBps: 2_500, bpsPerPeriod: 2_500, period: 2_592_000, periods: 3 });
  assert.equal(lock[LOCK_DATA.cliffTag], 1);
  assert.equal(lock.readBigUInt64LE(LOCK_DATA.cliff), 1900000000n);
  assert.equal(lock.readUInt16LE(LOCK_DATA.cliffUnlockBps), 2_500);
  assert.equal(lock.readUInt16LE(LOCK_DATA.bpsPerPeriod), 2_500);
  assert.equal(lock.readBigUInt64LE(LOCK_DATA.periodFrequency), 2_592_000n);
  assert.equal(lock.readUInt16LE(LOCK_DATA.numberOfPeriod), 3);
  assert.equal(lock.readUInt16LE(LOCK_DATA.bps), 10_000);
  assert.deepEqual(readLockSchedule(lock), { cliff: 1900000000n, cliffUnlockBps: 2_500, bpsPerPeriod: 2_500, periodFrequency: 2_592_000n, numberOfPeriod: 3, bps: 10_000 });
  const open = openData([[-90_000, -89_900], [-89_900, -89_000]]);
  assert.equal(open.readUInt32LE(OPEN_DATA.ranges), 2);
  assert.equal(open.readInt32LE(OPEN_DATA.firstLower), -90_000);
  assert.deepEqual(readOpenRanges(open), [{ lower: -90_000, upper: -89_900 }, { lower: -89_900, upper: -89_000 }]);
  const sqrt = (1n << 64n) * 3n + 12345n;
  const created = coder.encode("initialize_pool_with_static_config", { initial_sqrt_price: new BN(sqrt.toString()) });
  assert.equal(STATIC_POOL_DATA.sqrtPrice, 8);
  assert.equal(readStaticPoolPrice(created), sqrt);
  for (const [data, rule] of [[created, "makePool"], [open, "openInVault"], [add, "addCoinAbove"], [lock, "lockWhole"]]) assert.equal(convictionRuleOf(DLMM_PRO_PROGRAM_ID, data)?.rule, rule);
  for (const name of ["remove_liquidity", "remove_liquidity_by_bps", "lock_permanent_position", "close_position", "swap", "expand_position", "initialize_tick_bitmap_extension"]) assert.equal(convictionRuleOf(DLMM_PRO_PROGRAM_ID, Buffer.from(ix(name).discriminator)), null, `${name} is no way of the policy's`);
  assert.equal(convictionRuleOf(key(9), add), null);
});

const pinned = (constraint) => Object.fromEntries(constraint.accounts.map((account) => [account.index, account.rule.keys.map((k) => k.toBase58())]));
const describe = (constraint) => constraint.data.map((d) => [d.offset, d.value.kind, d.operator, d.value.kind === "bytes" ? Buffer.from(d.value.value).toString("hex") : String(d.value.value)]);

test("the policy pins the pool and the vault as its payer, the vault as owner, payer and signer, the floor, none of the quote coin, a bounded cliff and the whole position — and no sum", () => {
  const policy = convictionPolicy(TERMS, VAULT, CONVICTION_VAULT_BASE);
  assert.equal(policy.constraints.length, CONVICTION_RULES.length);
  const [make, open, add, lock] = policy.constraints;
  for (const constraint of policy.constraints) assert.ok(constraint.programId.equals(DLMM_PRO_PROGRAM_ID));
  /* The pool made for the person. */
  assert.deepEqual(pinned(make), { 0: [POOL.toBase58()], 11: [HUMAN.toBase58()] });
  assert.deepEqual(describe(make), [[0, "bytes", "equals", "1f89878b10ca84a5"]]);
  /* The ladder's own NFT, the vault its owner. */
  assert.deepEqual(pinned(open), { 0: [POOL.toBase58()], 2: [NFT.toBase58()], 5: [VAULT.toBase58()] });
  assert.deepEqual(describe(open), [
    [0, "bytes", "equals", "87802f4d0f98f031"],
    [OPEN_DATA.ranges, "u32", "equals", String(LADDER_RANGES.belowOne)],
    ...Array.from({ length: LADDER_RANGES.belowOne }, (_, index) => [OPEN_DATA.firstLower + index * OPEN_DATA.rangeSize, "u32", "greaterThanOrEqualTo", String(2 ** 32 + FLOOR)]),
  ]);
  /* Above a raw price of one: four ranges, each bounded both ways. */
  assert.equal(describe(convictionPolicy({ ...TERMS, floorTick: 1_000 }, VAULT, CONVICTION_VAULT_BASE).constraints[1]).length, 2 + 2 * LADDER_RANGES.aboveOne);
  /* The coins only into the ladder's own position — never into one somebody else opened and gave the vault. */
  assert.deepEqual(pinned(add), { 1: [POSITION.toBase58()], 4: [vaultAccountOf(VAULT, COIN, TOKEN_2022_PROGRAM).toBase58()], 10: [VAULT.toBase58()] });
  assert.deepEqual(describe(add), [[0, "bytes", "equals", "1c8cee63e7a21595"], [ADD_DATA.maxY, "u64", "equals", "0"]]);
  assert.deepEqual(pinned(lock), { 1: [POSITION.toBase58()], 3: [VAULT.toBase58()] });
  assert.deepEqual(describe(lock).slice(1), [
    [LOCK_DATA.cliffTag, "u8", "equals", "1"],
    [LOCK_DATA.cliff, "u64", "lessThanOrEqualTo", String(TERMS.lockBound.cliffLatest)],
    /* The person's period and parts, exactly. */
    [LOCK_DATA.periodFrequency, "u64", "equals", "2592000"],
    [LOCK_DATA.numberOfPeriod, "u16", "equals", "3"],
    [LOCK_DATA.bps, "u16", "equals", "10000"],
  ]);
  assert.deepEqual(policy.spendingLimits, []);
  /* Where the cluster has no static config: the pair's launch pool, its payer the vault. */
  const launch = convictionPolicy({ ...TERMS, pool: { ...pool, kind: "launch", config: null } }, VAULT, CONVICTION_VAULT_BASE);
  assert.deepEqual(pinned(launch.constraints[0]), { 0: [POOL.toBase58()], 10: [HUMAN.toBase58()] });
  assert.deepEqual(describe(launch.constraints[0]), [[0, "bytes", "equals", "5d0771d0cd928c56"]]);
});

test("the floor is read as the program reads it — unsigned: a negative floor lets through every tick from it to −1 and nothing else, a positive one only the ticks from it up", () => {
  const passes = (floor, tick) => {
    const data = openData([[tick, tick + SPACING]]);
    const constraint = { programId: DLMM_PRO_PROGRAM_ID, accounts: [], data: floorConstraints(OPEN_DATA.firstLower, floor) };
    return instructionRefusal({ programId: DLMM_PRO_PROGRAM_ID, accounts: [], data }, constraint, new Map()) === null;
  };
  for (const [floor, tick, ok] of [
    [-90_000, -90_000, true],
    [-90_000, -89_900, true],
    [-90_000, -100, true],
    [-90_000, -90_100, false],
    [-90_000, -400_000, false],
    /* A ladder of a coin below a raw price of one that would start above zero is not cut: it starts below zero. */
    [-90_000, 0, false],
    [-90_000, 50_000, false],
    [1_000, 1_000, true],
    [1_000, 400_000, true],
    [1_000, 900, false],
    [1_000, -1, false],
    [1_000, -400_000, false],
  ]) assert.equal(passes(floor, tick), ok, `floor ${floor}, tick ${tick}`);
  assert.throws(() => floorConstraints(OPEN_DATA.firstLower, 2 ** 31));
});

test("the policy fits the person's one transaction, as the grid's do", () => {
  for (const [kind, floorTick] of [["static", FLOOR], ["launch", FLOOR], ["static", 1_000]]) {
    const create = settingsSyncInstruction({
      settings: key(7),
      rentPayer: HUMAN,
      signers: [HUMAN],
      policyAccounts: [key(8)],
      actions: [{ kind: "policyCreate", create: { seed: 3n, policy: convictionPolicy({ ...TERMS, floorTick, pool: { ...pool, kind, config: kind === "static" ? CONFIG : null } }, VAULT, CONVICTION_VAULT_BASE), signers: [{ key: AGENT, permissions: ALL_PERMISSIONS }], threshold: 1, start: null, expiresAt: null } }],
    });
    assert.ok(fits(HUMAN, [create]), kind);
    /* With room for a wallet that adds its own compute limit and priority price before it signs. */
    assert.ok(fits(HUMAN, [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }), create]), `${kind} with a wallet's compute budget`);
  }
});

test("the terms: the engine's multiples and locks, the coin as token X, the floor on the spacing, the lock bounded by the watch and the person's cliff, a vault apart from the grids'", () => {
  assert.deepEqual([...HOLD_XS], [...CONVICTION_TERMS.x]);
  assert.deepEqual([...HOLD_MONTHS], [...CONVICTION_TERMS.lockMonths]);
  assert.equal(HOLD_X_DEFAULT, CONVICTION_TERMS.defaultX);
  assert.equal(HOLD_MONTHS_DEFAULT, CONVICTION_TERMS.defaultLockMonths);
  assert.ok(CONVICTION_VAULT_LAST < GRID_VAULT_BASE);
  assert.equal(convictionTermsRefusal(TERMS, NOW), null);
  assert.match(convictionTermsRefusal({ ...TERMS, agent: HUMAN }, NOW), /agent/);
  assert.match(convictionTermsRefusal({ ...TERMS, coin: key(9) }, NOW), /launch's coin/);
  assert.match(convictionTermsRefusal({ ...TERMS, pool: { ...pool, mintX: USDC, mintY: COIN } }, NOW), /token X/);
  assert.match(convictionTermsRefusal({ ...TERMS, x: 3 }, NOW), /multiple/);
  assert.match(convictionTermsRefusal({ ...TERMS, lockMonths: 9 }, NOW), /lock/);
  assert.match(convictionTermsRefusal({ ...TERMS, floorTick: FLOOR + 1 }, NOW), /spacing/);
  assert.match(convictionTermsRefusal({ ...TERMS, pool: { ...pool, config: null } }, NOW), /static config/);
  assert.match(convictionTermsRefusal({ ...TERMS, expiresAt: NOW }, NOW), /future/);
  assert.equal(convictionTermsRefusal({ ...TERMS, expiresAt: NOW + 86_400n }, NOW), null);
  const bound = ladderLockBound(6, NOW);
  assert.equal(bound.cliffLatest, NOW + BigInt((CONVICTION_WATCH_DAYS + 90) * 86_400));
  assert.equal(bound.periodMost, 30n * 86_400n);
  assert.equal(bound.periodsMost, 3);
  /* The floor is the engine's own start of a ladder: the first tick of the spacing strictly above ×X. */
  const raw = Math.pow(1.0001, -92_000);
  const floor = floorTickOf(raw, 2, SPACING);
  assert.ok(floor % SPACING === 0);
  assert.ok(Math.pow(1.0001, floor) >= raw * 2 && Math.pow(1.0001, floor - SPACING) < raw * 2);
});

/* ------------------------------------------------------------------ the judge */

const LADDER = { cluster: "devnet", terms: TERMS, settings: key(7), vaultIndex: CONVICTION_VAULT_BASE, vault: VAULT, policy: key(8), seed: 3n };
const keysOf = (count, set) => Array.from({ length: count }, (_, index) => ({ pubkey: set[index] ?? key(100 + index), isSigner: false, isWritable: true }));
const openIx = (ranges, overrides = {}) => {
  const layout = CONVICTION_LAYOUT.open;
  return new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, data: openData(ranges), keys: keysOf(layout.accounts, { [layout.pool]: POOL, [layout.nftMint]: NFT, [layout.nftAccount]: findNftAccount(NFT, VAULT), [layout.position]: POSITION, [layout.owner]: VAULT, [layout.payer]: VAULT, ...overrides }) });
};
const addIx = (position = POSITION, maxY = 0n) => {
  const layout = CONVICTION_LAYOUT.add;
  return new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, data: addData(1_000_000n, maxY), keys: keysOf(layout.accounts, { [layout.pool]: POOL, [layout.position]: position, [layout.userTokenX]: vaultAccountOf(VAULT, COIN, TOKEN_2022_PROGRAM), [layout.tokenXMint]: COIN, [layout.tokenYMint]: USDC, [layout.signer]: VAULT }) });
};
const POINT = 1_800_000_100n;
const lockIx = (cliff = POINT + BigInt(schedule6.cliffSeconds), overrides = {}, position = POSITION) => {
  const layout = CONVICTION_LAYOUT.lock;
  return new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, data: lockData(cliff, overrides), keys: keysOf(layout.accounts, { [layout.pool]: POOL, [layout.position]: position, [layout.signer]: VAULT }) });
};
/** The ladder's five ranges, ascending from a start. */
const ladderFrom = (start, width = 200) => Array.from({ length: 5 }, (_, index) => [start + index * width, start + (index + 1) * width]);
const RANGES = ladderFrom(-89_900);
const MAIN = 1n << 60n;
const FACTS = { floorTick: -89_900, poolTick: -91_000, nowPoint: POINT, mainSqrtPrice: MAIN, poolSqrtPrice: MAIN, positions: [] };
const message = (instructions, payer = AGENT) => new TransactionMessage({ payerKey: payer, recentBlockhash: PublicKey.default.toBase58(), instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...instructions] }).compileToV0Message().serialize();
const judged = (inner, facts = FACTS, fresh = [NFT], options = {}) => convictionAutoRefusal(message([options.execute ?? ladderExecute(LADDER, inner, fresh)], options.payer), LADDER, facts);

test("the judge signs the ladder as the person asked it: above the floor of the moment and the price, on the spacing, the deposit with its lock on her schedule", () => {
  assert.equal(judged([openIx(RANGES), addIx(), lockIx()]), null);
  assert.equal(judged([openIx(RANGES)]), null);
  /* The cliff within the slack of the person's own cliff from the moment the signer read the clock. */
  assert.equal(judged([openIx(RANGES), addIx(), lockIx(POINT + BigInt(schedule6.cliffSeconds) + CLIFF_SLACK_SECONDS)]), null);
  /* A position the vault holds open and empty, above the floor and the price: the deposit and the lock alone. */
  const held = { ...FACTS, positions: [{ position: POSITION, lowestTick: -89_900, empty: true }] };
  assert.equal(judged([addIx(), lockIx()], held, []), null);
});

test("the judge refuses what a stolen key or a lying caller would have the agent sign", () => {
  const refuses = (pattern, ...args) => assert.match(judged(...args) ?? "signed", pattern);
  refuses(/breaks the ladder's rule/, [openIx(ladderFrom(-90_100)), addIx(), lockIx()]);
  /* A range out of order below the floor: the chain's rule on every range refuses it. */
  refuses(/breaks the ladder's rule/, [openIx([...RANGES.slice(0, 4), [-95_000, -94_800]]), addIx(), lockIx()]);
  refuses(/breaks the ladder's rule/, [openIx(RANGES.slice(0, 3)), addIx(), lockIx()]);
  /* The floor of the moment rises with the main pool: a ladder at the terms' floor is too low once the price is higher. */
  refuses(/below the person's floor/, [openIx(RANGES), addIx(), lockIx()], { ...FACTS, floorTick: -89_000 });
  refuses(/at or below the pool's price/, [openIx(RANGES), addIx(), lockIx()], { ...FACTS, poolTick: -89_900 });
  refuses(/not ascending/, [openIx([RANGES[1], RANGES[0], ...RANGES.slice(2)]), addIx(), lockIx()]);
  refuses(/spacing/, [openIx([[-89_950, -89_700], ...RANGES.slice(1)]), addIx(), lockIx()]);
  refuses(/before the pool is there/, [openIx(RANGES)], { ...FACTS, poolTick: null });
  refuses(/order the ladder does not go in/, [openIx(RANGES), addIx()]);
  refuses(/lock over another position/, [openIx(RANGES), lockIx()]);
  refuses(/breaks the ladder's rule/, [openIx(RANGES), addIx(), lockIx(undefined, { periods: 2, bpsPerPeriod: 5_000, cliffUnlockBps: 0 })]);
  /* The shares split otherwise: the chain lets it (it frees the coins no later), the judge does not — the schedule is the person's. */
  refuses(/schedule than the person's/, [openIx(RANGES), addIx(), lockIx(undefined, { bpsPerPeriod: 0, cliffUnlockBps: 10_000 })]);
  refuses(/cliff is not the person's/, [openIx(RANGES), addIx(), lockIx(POINT + BigInt(schedule6.cliffSeconds) + 3_600n)]);
  refuses(/breaks the ladder's rule/, [openIx(RANGES), addIx(), lockIx(undefined, { bps: 5_000 })]);
  refuses(/breaks the ladder's rule/, [openIx(RANGES), addIx(POSITION, 1n), lockIx()]);
  refuses(/breaks the ladder's rule/, [openIx(RANGES, { 5: key(66), 3: findNftAccount(NFT, key(66)) })]);
  refuses(/breaks the ladder's rule/, [openIx(RANGES, { 0: key(67) })]);
  /* Another NFT than the ladder's own: a second position, or one a stranger opened and gave the vault. */
  refuses(/breaks the ladder's rule/, [openIx(RANGES, { 2: key(74), 4: derivePosition(key(74), DLMM_PRO_PROGRAM_ID), 3: findNftAccount(key(74), VAULT) })], FACTS, [key(74)]);
  refuses(/breaks the ladder's rule/, [addIx(derivePosition(key(75), DLMM_PRO_PROGRAM_ID)), lockIx(undefined, {}, derivePosition(key(75), DLMM_PRO_PROGRAM_ID))], { ...FACTS, positions: [{ position: derivePosition(key(75), DLMM_PRO_PROGRAM_ID), lowestTick: -89_900, empty: true }] }, []);
  /* The DLMM Pro pool above the main pool — anyone may make it so: nothing goes in. Below it — an empty pool nobody trades — the ladder still does. */
  refuses(/above its main pool/, [openIx(RANGES), addIx(), lockIx()], { ...FACTS, poolSqrtPrice: MAIN * 2n });
  refuses(/above its main pool/, [addIx(), lockIx()], { ...FACTS, poolSqrtPrice: MAIN * 2n, positions: [{ position: POSITION, lowestTick: -89_900, empty: true }] }, []);
  assert.equal(judged([openIx(RANGES), addIx(), lockIx()], { ...FACTS, poolSqrtPrice: MAIN / 2n }), null);
  refuses(/breaks the ladder's rule/, [openIx(RANGES), addIx(key(68)), lockIx(undefined, {}, key(68))]);
  refuses(/does not hold open and empty/, [addIx(), lockIx()], FACTS, []);
  refuses(/does not stand above the floor/, [addIx(), lockIx()], { ...FACTS, positions: [{ position: POSITION, lowestTick: -95_000, empty: true }] }, []);
  /* A held position above the terms' floor but below the floor of the moment (the main pool ran up, the empty pool did not): nothing goes in. */
  refuses(/does not stand above the floor/, [addIx(), lockIx()], { ...FACTS, floorTick: -89_000, positions: [{ position: POSITION, lowestTick: -89_900, empty: true }] }, []);
  refuses(/NFT does not sign/, [openIx(RANGES)], FACTS, []);
  refuses(/does not pay/, [openIx(RANGES)], FACTS, [NFT], { payer: HUMAN });
  const transfer = SystemProgram.transfer({ fromPubkey: VAULT, toPubkey: key(69), lamports: 1 });
  assert.throws(() => ladderExecute(LADDER, [transfer]), /outside the ladder's rules/);
  assert.match(convictionAutoRefusal(message([transfer]), LADDER, FACTS), /outside the ladder/);
  assert.match(convictionAutoRefusal(message([ladderExecute({ ...LADDER, policy: key(70) }, [openIx(RANGES)], [NFT])]), LADDER, FACTS), /not this ladder's/);
  assert.match(convictionAutoRefusal(message([ladderExecute({ ...LADDER, vaultIndex: CONVICTION_VAULT_BASE + 1 }, [openIx(RANGES)], [NFT])]), LADDER, FACTS), /another vault/);
});

const poolIx = (sqrt, overrides = {}) => {
  const layout = CONVICTION_LAYOUT.staticPool;
  return new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, data: coder.encode("initialize_pool_with_static_config", { initial_sqrt_price: new BN(sqrt.toString()) }), keys: keysOf(layout.accounts, { [layout.pool]: POOL, [layout.mintX]: COIN, [layout.mintY]: USDC, [layout.config]: CONFIG, [layout.creator]: HUMAN, [layout.payer]: VAULT, ...overrides }) });
};

test("the judge makes the pool only for the person, from the ladder's config, at the main pool's price within one step — and only where it is not there", () => {
  const main = 1n << 60n;
  const noPool = { ...FACTS, poolTick: null, mainSqrtPrice: main };
  assert.equal(judged([poolIx(main)], noPool, []), null);
  assert.match(judged([poolIx(main * 2n)], noPool, []) ?? "", /from the main pool's/);
  assert.match(judged([poolIx(main)], FACTS, []) ?? "", /already there/);
  assert.match(judged([poolIx(main, { 11: key(71) })], noPool, []) ?? "", /breaks the ladder's rule/);
  assert.match(judged([poolIx(main, { 3: key(72) })], noPool, []) ?? "", /another config/);
  /* The payer is no rule of the policy's; the agent paying it — its key inside the execution — the judge refuses. */
  assert.match(judged([poolIx(main, { 12: AGENT })], noPool, []) ?? "", /agent's key stands among/);
});

/* ------------------------------------------------------------------ the approval, the stop */

test("one approval: the coins and the SOL into the vault, the policy — in as few transactions as fit; the vault's index apart from the grids'", () => {
  const config = { smartAccountIndex: 5n, treasury: key(30), creationFee: 0n };
  const plan = planConvictionEnable({ cluster: "devnet", terms: TERMS, account: { kind: "absent", config }, coins: 1_000_000n, decimals: 6, nowSeconds: NOW, poolStands: false });
  assert.ok(plan.transactions.length >= 1 && plan.transactions.length <= 2);
  assert.ok(plan.transactions.every((instructions) => fits(HUMAN, instructions)));
  assert.equal(plan.ladder.vaultIndex, CONVICTION_VAULT_BASE);
  assert.throws(() => planConvictionEnable({ cluster: "devnet", terms: TERMS, account: { kind: "absent", config }, coins: 0n, decimals: 6, nowSeconds: NOW, poolStands: false }), /Some of the coin/);
  assert.throws(() => planConvictionEnable({ cluster: "devnet", terms: TERMS, account: { kind: "absent", config }, coins: 1n, decimals: 6, nowSeconds: NOW, poolStands: false, vaultIndex: GRID_VAULT_BASE }), /vault 100 to 199/);
  /* The stop: the policy first, the NFT to the person's wallet, the vault swept. */
  const stop = planConvictionStop(plan.ladder, { policy: true, coin: { exists: true, amount: 5n }, pair: { exists: true, amount: 0n }, lamports: 1_000n, nfts: [NFT], ownCoin: true }, { coin: 6, pair: 6 });
  assert.equal(stop.length, 3);
  assert.equal(planConvictionStop(plan.ladder, { policy: false, coin: { exists: false, amount: 0n }, pair: { exists: false, amount: 0n }, lamports: 0n, nfts: [], ownCoin: true }, { coin: 6, pair: 6 }).length, 0);
});

test("the service's plain parts: the vault a new ladder takes, the line the screen says, where a ladder stands", () => {
  const row = (vaultIndex, status, landed, lastValidBlockHeight) => ({ entry: { status, ladder: { vaultIndex }, lastValidBlockHeight, updatedAt: 0 }, landed });
  assert.equal(vaultIndexOf([], null, 0), CONVICTION_VAULT_BASE);
  assert.equal(vaultIndexOf([row(100, "watching", true)], null, 0), 101);
  /* A signing row whose transactions can no longer land and left nothing gives its vault back. */
  assert.equal(vaultIndexOf([row(100, "signing", false, 10)], 11, 0), CONVICTION_VAULT_BASE);
  assert.equal(vaultIndexOf([row(100, "signing", false, 10)], 9, 0), 101);
  assert.equal(vaultIndexOf([row(100, "signing", null, 10)], 11, 0), 101);
  assert.equal(ladderLine("watching", "KITE"), "Your agent puts the ladder in when $KITE reaches its pool");
  assert.equal(ladderLine("standing", "KITE"), "Your agent put the ladder in for $KITE");
  const chain = (policy, amount, extra = {}) => ({ policy, coin: { exists: amount > 0n, amount }, pair: { exists: false, amount: 0n }, lamports: 0n, positions: [], ...extra });
  assert.equal(entryStateOf(chain(true, 5n)), "watching");
  assert.equal(entryStateOf(chain(false, 5n)), "partial");
  assert.equal(entryStateOf(chain(false, 0n)), "signing");
  assert.equal(standingOf({ status: "stopping", stoppingAt: 0, stoppedFrom: "watching" }, LADDER_STOP_HOLD_MS + 1), "watching");
  assert.equal(standingOf({ status: "stopping", stoppingAt: 0, stoppedFrom: "watching" }, 1), "stopping");
});

test("the main pool's price a ladder goes in on holds across two rounds: one round's dip moves nothing lower", () => {
  const at = 1_000_000_000;
  const seen = (sqrt, ago) => ({ sqrt: String(sqrt), at: at - ago });
  /* No read before, or one too old, or one from the future: the price is read once more first. */
  assert.equal(steadyMainPrice(100n, undefined, at), null);
  assert.equal(steadyMainPrice(100n, seen(100n, MAIN_SEEN_MS + 1), at), null);
  assert.equal(steadyMainPrice(100n, seen(100n, -1), at), null);
  /* Sold down for this round: the last round's higher price stands. */
  assert.equal(steadyMainPrice(60n, seen(100n, 4 * 60_000), at), 100n);
  /* Up since: the higher, this round's. Down for two rounds: the lower of the two rounds goes in. */
  assert.equal(steadyMainPrice(130n, seen(100n, 4 * 60_000), at), 130n);
  assert.equal(steadyMainPrice(60n, seen(61n, MAIN_SEEN_MS), at), 61n);
});

test("the agent's approval is told before the wallet: the form's estimate is the review's count for a new coin with a smart account to open", () => {
  const review = convictionEntryCost({ poolStands: false, vaultAccounts: [TOKEN_2022_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS], smartAccountFee: 0n });
  assert.deepEqual(CONVICTION_ENTRY_ESTIMATE, review);
  assert.ok(CONVICTION_ENTRY_ESTIMATE.totalLamports >= convictionEntryCost({ poolStands: true, vaultAccounts: [TOKEN_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS], smartAccountFee: null }).totalLamports, "never less than an approval with the pool standing and the account there");
  assert.ok(CONVICTION_ENTRY_ESTIMATE.backLamports < CONVICTION_ENTRY_ESTIMATE.totalLamports);
  const form = readFileSync(new URL("../../terminal/coin/conviction/HoldToggle.tsx", import.meta.url), "utf8");
  assert.match(form, /data-conviction-line="agent-cost"/, "the cost line stands under the agent's switch");
});

test("closed, the cron of ladders loads nothing of the agent's ladder; the door's way back stays open; no old interface, no key", () => {
  const route = readFileSync(new URL("../../app/api/cron/agent-ladders/route.ts", import.meta.url), "utf8");
  assert.match(route, /convictionAutoGate\(process\.env\)\.open\s*\?\s*await import\("@\/lib\/conviction-auto\/service\.server"\)/);
  assert.doesNotMatch(route, /^import .*conviction-auto\/service/m);
  const door = readFileSync(new URL("../../app/api/bots/conviction-auto/route.ts", import.meta.url), "utf8");
  assert.match(door, /open \? actions : \{ \.\.\.actions, review: closed, submit: closed \}/);
  for (const file of ["terms.ts", "enable.ts", "judge.ts", "build.server.ts", "chain.server.ts", "signer.server.ts", "service.server.ts", "gate.ts", "costs.ts"]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /from ["'](?:@\/|\.\.\/\.\.\/)?(?:components|app\/app|app\/solana\/workspace)\//, file);
    assert.doesNotMatch(source, /secretKey|fromSecretKey/, file);
  }
  assert.doesNotMatch(readFileSync(new URL("./terms.ts", import.meta.url), "utf8"), /from ["'][^"']*(?:\.server|node:)/);
});

test("the launch form asks the agent's one approval once the coin is out, and keeps the person's own way when it is not taken", () => {
  const toggle = readFileSync(new URL("../../terminal/coin/conviction/HoldToggle.tsx", import.meta.url), "utf8");
  for (const part of ["hold.on && hold.agent && connection", ".ask(connection, { coin: landed, fill: { x: hold.x, lockMonths: hold.months, amount: null } })", "if (said !== 'done' && said !== 'partial' && said !== 'checking') useIntent.getState().remember(landed, hold)", "if (taken?.byAgent) useIntent.getState().setForm({ agent: true })"]) assert.ok(toggle.includes(part), part);
});
