/* A budget whose agent finds its coins by itself (the Scout with money): one signature of hers, then the agent buys any coin
   into its own vault and sells any coin of that vault back into her own account of the budget's token. The chain's rules as
   the judge reads them, the agent's signer, her enable and her stop — each refusal with its test. The routes are Jupiter's own
   bytes (`/build`'s sale of a coin of Token-2022 into wSOL) and, for a buy, the same route turned round. No network, no key of hers.

   What the program does beyond the rules — its count of each vault account before and after (`account_tracking.rs` of the
   smart account program at `0e51082`) — is modelled by `tracked`: the open sale names no limit, so nothing is counted under
   it, and the rules themselves must keep the budget out of every sale. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, TransactionMessage } from "@solana/web3.js";

import { envKey } from "../launch/signer/env.server.ts";

import { agentTradeInstructions, apiInstruction } from "./agent.ts";
import { AGENT_FEE_CEILING_BPS, agentFeeAccount, pairFeeBps, uncataloguedFacts } from "./fee.ts";
import { fits, planEnable, planStop, planWithdraw, planWithdrawHeld, tokenAccountOf } from "./human.ts";
import { instructionRefusal } from "./judge.ts";
import { OPEN_SCREEN } from "./ryntra-coins.server.ts";
import { mandateSigner, screenRefusal, tradeRefusal, tradeSides } from "./signer.server.ts";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, readPolicyExecute, ssaAddress } from "./ssa.ts";
import { LAYOUT, SCOUT_VAULT_INDEX, heldAccountOf, mandatePolicy, openSalePolicyOf, termsRefusal, vaultIndexOf } from "./terms.ts";
import { TOKEN_2022_PROGRAM_ID, USDC_MINTS } from "./token-2022.ts";

const K = (text) => new PublicKey(text);
const seeded = (name) => Keypair.fromSeed(createHash("sha256").update(`open-coins ${name}`).digest()).publicKey;
const NOW_S = BigInt(Math.floor(Date.now() / 1000));
const RATE = AGENT_FEE_CEILING_BPS;
const body = withPlatformFee(JSON.parse(readFileSync(new URL("./fixtures/route-sell-btc.json", import.meta.url), "utf8")), RATE);
function withPlatformFee(answer, bps) {
  const data = Buffer.from(answer.swapInstruction.data, "base64");
  data.writeUInt16LE(bps, 26);
  return { ...answer, swapInstruction: { ...answer.swapInstruction, data: data.toString("base64") } };
}
const fork = JSON.parse(readFileSync(new URL("./fixtures/fork-pass-2022.json", import.meta.url), "utf8"));
const REAL = JSON.parse(readFileSync(new URL("./fixtures/token-2022-mints.json", import.meta.url), "utf8"));

/* The route's coin (Token-2022, on the agent's list) is one the Scout found after she signed: no term names it. */
const FOUND = K(body.inputMint);
const human = K(fork.human);
const vault = K(fork.vault);
const agent = K(fork.agent);
const attacker = seeded("attacker");
const USDC = USDC_MINTS[0];
const settings = ssaAddress.settings(88n);
const buyPolicy = ssaAddress.policy(settings, 1n);
const openSale = ssaAddress.policy(settings, 2n);
const budgetAccount = tokenAccountOf(vault, NATIVE_MINT);
const herWsol = tokenAccountOf(human, NATIVE_MINT);
const EPOCH = BigInt(fork.epoch);
const coinB = seeded("coin b");

const terms = { human, agent, budgetMint: NATIVE_MINT, perTrade: 20_000_000n, perDay: 100_000_000n, slippageBps: 100, expiresAt: NOW_S + 7n * 86_400n, venue: { kind: "jupiter" }, openCoins: { vaultIndex: SCOUT_VAULT_INDEX } };
const mandate = { cluster: "mainnet", terms, settings, vault, policy: buyPolicy, policySeed: 1n, budgetAccount, openSalePolicy: openSale };
const accounts = { vault, budgetAccount };
const buy = mandatePolicy(terms, accounts);
const sale = openSalePolicyOf(terms, accounts);
const vaultFound = heldAccountOf(vault, { mint: FOUND, program: TOKEN_2022_PROGRAM_ID });
const vaultB = heldAccountOf(vault, { mint: coinB, program: TOKEN_PROGRAM_ID });

const u64 = (n) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return [...out];
};
const tokenData = (mint, owner, amount = 0n) => Uint8Array.from([...mint.toBytes(), ...owner.toBytes(), ...u64(amount), ...new Array(93).fill(0)]);
const inner = (ix) => ({ programId: ix.programId, accounts: ix.keys.map((k) => k.pubkey), data: ix.data });
const setKey = (index, pubkey) => (ix) => (ix.keys[index] = { ...ix.keys[index], pubkey });
/* Another token account the vault owns, of the coin, that is not the vault's own address of it. */
const sideAccount = seeded("side account");
/* The same coin in a vault of another agent of hers (vault 0): out of the Scout's reach. */
const otherVault = ssaAddress.vault(settings, 0);
const otherVaultFound = heldAccountOf(otherVault, { mint: FOUND, program: TOKEN_2022_PROGRAM_ID });
const facts = new Map([
  [budgetAccount.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(NATIVE_MINT, vault, 80_000_000n) }], // BUDGET_HELD
  [herWsol.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(NATIVE_MINT, human, 5_000n) }],
  [vaultFound.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: tokenData(FOUND, vault, BigInt(body.inAmount)) }],
  [vaultB.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(coinB, vault, 0n) }],
  [sideAccount.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: tokenData(FOUND, vault, 10n) }],
  [otherVaultFound.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: tokenData(FOUND, otherVault, 10n) }],
  [tokenAccountOf(human, coinB).toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(coinB, human, 0n) }],
  [tokenAccountOf(attacker, coinB).toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(coinB, attacker, 0n) }],
  [FOUND.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: Buffer.from(REAL.mints.BTC_PUMP.data, "base64") }],
]);

const saleRoute = (mutate = () => {}) => {
  const ix = apiInstruction(body.swapInstruction);
  mutate(ix);
  return ix;
};
const SALE_SIDES = { input: uncataloguedFacts(FOUND.toBase58()), output: uncataloguedFacts(NATIVE_MINT.toBase58()), nowMs: Date.now() };
const BUY_SIDES = { input: uncataloguedFacts(NATIVE_MINT.toBase58()), output: uncataloguedFacts(coinB.toBase58()), nowMs: Date.now() };
const BUY_BPS = pairFeeBps(NATIVE_MINT.toBase58(), coinB.toBase58(), BUY_SIDES);
const BUY_QUOTE = 4_000_000n;
/** The route turned round: her budget in, coin B (found today) out into the vault's own account of it. */
const buyRoute = (mutate = () => {}) =>
  saleRoute((ix) => {
    setKey(LAYOUT.routeV2.source, budgetAccount)(ix);
    setKey(LAYOUT.routeV2.own, vaultB)(ix);
    setKey(LAYOUT.routeV2.inputMint, NATIVE_MINT)(ix);
    setKey(LAYOUT.routeV2.outputMint, coinB)(ix);
    setKey(LAYOUT.routeV2.receiver, vaultB)(ix);
    ix.data.writeBigUInt64LE(terms.perTrade, LAYOUT.routeV2.inAmount);
    ix.data.writeBigUInt64LE(BUY_QUOTE, LAYOUT.routeV2.quotedOut);
    ix.data.writeUInt16LE(BUY_BPS, LAYOUT.routeV2.platformFee);
    mutate(ix);
  });
const messageAs = (payerKey, instructions) => new TransactionMessage({ payerKey, recentBlockhash: "11111111111111111111111111111111", instructions: [...instructions] }).compileToV0Message().serialize();
const messageOf = (instructions) => messageAs(agent, instructions);
const BUDGET_HELD = 80_000_000n;
const saleMessage = (venueInstruction = saleRoute(), extra = {}) => messageOf(agentTradeInstructions({ mandate: extra.mandate ?? mandate, venueInstruction, holding: 5_000n, side: "sell", budgetHolding: BUDGET_HELD, ...extra }));
const buyMessage = (venueInstruction = buyRoute(), extra = {}) => messageOf(agentTradeInstructions({ mandate: extra.mandate ?? mandate, venueInstruction, holding: 0n, side: "buy", ...extra }));
const saleRequest = (over = {}) => ({ facts, promisedOut: BigInt(body.outAmount), feeSides: SALE_SIDES, epoch: EPOCH, ...over });
const buyRequest = (over = {}) => ({ facts, promisedOut: BUY_QUOTE, feeSides: BUY_SIDES, epoch: EPOCH, ...over });

/** The program's count of the vault's accounts (`account_tracking.rs` at `0e51082`): only under a policy with limits. */
function tracked(policy, moves) {
  if (!policy.spendingLimits.length) return null;
  for (const { mint, fell } of moves) {
    if (fell <= 0n) continue;
    const limit = policy.spendingLimits.find((entry) => entry.mint.equals(mint));
    if (!limit) return "ProgramInteractionModifiedIllegalBalance";
    if (fell > limit.maxPerPeriod) return "ProgramInteractionInsufficientTokenAllowance";
  }
  return null;
}

/* ------------------------------------------------------------------ the terms */

test("the terms: her numbers, any of them; Jupiter; the Scout's own vault; no coin named in advance", () => {
  assert.equal(SCOUT_VAULT_INDEX, 2);
  assert.equal(vaultIndexOf(terms), 2);
  assert.equal(vaultIndexOf({}), 0, "every other mandate keeps the budget's vault");
  assert.equal(termsRefusal(terms, NOW_S), null);
  /* No ceiling of ours: a large day, a large trade, a long term, a USDC budget — all hers. */
  assert.equal(termsRefusal({ ...terms, perTrade: 50_000_000_000_000n, perDay: 50_000_000_000_000n, expiresAt: NOW_S + 365n * 86_400n }, NOW_S), null);
  assert.equal(termsRefusal({ ...terms, budgetMint: USDC }, NOW_S), null);
  const cases = [
    [{ heldCoin: { mint: coinB, program: TOKEN_PROGRAM_ID, dailyMax: 1n } }, /names none in advance/],
    [{ copyCoins: [{ mint: coinB, program: TOKEN_PROGRAM_ID, dailyMax: 1n }] }, /names none in advance/],
    [{ fixedBuy: { amountIn: 1n, outputMint: coinB, minOut: 1n } }, /names none in advance/],
    [{ openCoins: { vaultIndex: 0 } }, /the Scout's own vault/],
    [{ venue: { kind: "dlmm", pool: seeded("pool") } }, /through Jupiter/],
    [{ budgetMint: coinB }, /SOL or USDC/],
    [{ agent: human }, /not the person's wallet/],
    [{ perTrade: 0n }, /above zero/],
    [{ perTrade: terms.perDay + 1n }, /at most the day's cap/],
    [{ slippageBps: 10_000 }, /under the whole trade/],
    [{ expiresAt: NOW_S - 1n }, /in the future/],
  ];
  for (const [over, reason] of cases) assert.match(termsRefusal({ ...terms, ...over }, NOW_S) ?? "written", reason, JSON.stringify(Object.keys(over)));
});

/* ------------------------------------------------------------------ the policies as the chain holds them */

test("the buy's policy: the Scout's vault, her day's cap the one limit, a coin only into a token account of its vault", () => {
  assert.equal(buy.accountIndex, SCOUT_VAULT_INDEX);
  assert.deepEqual(buy.spendingLimits.map((l) => [l.mint.toBase58(), l.maxPerPeriod, l.period]), [[NATIVE_MINT.toBase58(), terms.perDay, "daily"]]);
  assert.equal(instructionRefusal(inner(buyRoute()), buy.constraints[0], facts), null);
  assert.match(instructionRefusal(inner(buyRoute(setKey(LAYOUT.routeV2.receiver, tokenAccountOf(attacker, coinB)))), buy.constraints[0], facts), /account 7/);
  assert.match(instructionRefusal(inner(buyRoute((ix) => ix.data.writeBigUInt64LE(terms.perTrade + 1n, LAYOUT.routeV2.inAmount))), buy.constraints[0], facts), /breaks lessThanOrEqualTo/);
  assert.equal(tracked(buy, [{ mint: NATIVE_MINT, fell: terms.perDay + 1n }]), "ProgramInteractionInsufficientTokenAllowance", "her day is the chain's");
});

test("the open sale's policy names no limit — the program counts nothing under it — and holds the sale by its own rules", () => {
  assert.equal(sale.accountIndex, SCOUT_VAULT_INDEX);
  assert.deepEqual(sale.spendingLimits, []);
  assert.equal(tracked(sale, [{ mint: FOUND, fell: BigInt(body.inAmount) }]), null, "a coin found today may leave the vault");
  const source = sale.constraints[0].accounts.find((a) => a.index === LAYOUT.routeV2.source);
  assert.equal(source.rule.kind, "data");
  assert.deepEqual(source.rule.constraints.map((c) => [c.offset, c.operator]), [[32, "equals"], [0, "notEquals"]]);
  assert.deepEqual([...source.rule.constraints[0].value.value], [...vault.toBytes()], "the account sold from is the vault's");
  assert.deepEqual([...source.rule.constraints[1].value.value], [...NATIVE_MINT.toBytes()], "and never of the budget's coin");
  assert.throws(() => openSalePolicyOf({ ...terms, openCoins: undefined }, accounts), /does not find its coins/);
});

test("Jupiter's real sale route of a coin found today meets the open sale's rules; every other sale is refused on chain", () => {
  assert.equal(instructionRefusal(inner(saleRoute()), sale.constraints[0], facts), null);
  const cases = [
    ["the budget sold", saleRoute(setKey(LAYOUT.routeV2.source, budgetAccount)), /account 1: the bytes at 0 are the forbidden ones|account 1/],
    ["a coin of another of her vaults", saleRoute(setKey(LAYOUT.routeV2.source, otherVaultFound)), /account 1/],
    ["a stranger receives the money", saleRoute(setKey(LAYOUT.routeV2.receiver, tokenAccountOf(attacker, NATIVE_MINT))), /account 7 is not a pinned one/],
    ["the money stays in the vault", saleRoute(setKey(LAYOUT.routeV2.receiver, budgetAccount)), /account 7 is not a pinned one/],
    ["another output mint", saleRoute(setKey(LAYOUT.routeV2.outputMint, USDC)), /account 4 is not a pinned one/],
    ["Jupiter's own leg a stranger's", saleRoute(setKey(LAYOUT.routeV2.own, tokenAccountOf(attacker, NATIVE_MINT))), /account 2 is not a pinned one/],
    ["someone other than the vault signs", saleRoute(setKey(LAYOUT.routeV2.authority, attacker)), /account 0 is not a pinned one/],
    ["the fee to a stranger", saleRoute(setKey(LAYOUT.routeV2.feeAccount, tokenAccountOf(attacker, NATIVE_MINT))), /account 10 is not a pinned one/],
    ["slippage over hers", saleRoute((ix) => ix.data.writeUInt16LE(101, LAYOUT.routeV2.slippage)), /number at 24 .* breaks lessThanOrEqualTo 100/],
    ["a share of positive slippage", saleRoute((ix) => ix.data.writeUInt16LE(10_000, LAYOUT.routeV2.positiveSlippage)), /number at 28 \(10000\) breaks equals 0/],
  ];
  for (const [name, ix, reason] of cases) assert.match(instructionRefusal(inner(ix), sale.constraints[0], facts) ?? "kept", reason, name);
  /* A buy through the sale's rules, and a sale through the buy's: each refused. */
  assert.match(instructionRefusal(inner(buyRoute()), sale.constraints[0], facts), /account 1|account 2/);
  assert.match(instructionRefusal(inner(saleRoute()), buy.constraints[0], facts), /account 1 is not a pinned one/);
});

test("the shared route of the open sale is held the same: a coin of the vault, never the budget, her account, Ryntra's fee", () => {
  const at = LAYOUT.sharedRouteV2;
  const shared = (over = {}) => {
    const keys = Array.from({ length: 16 }, (_, i) => seeded(`shared ${i}`));
    keys[at.authority] = over.authority ?? vault;
    keys[at.source] = over.source ?? vaultFound;
    keys[at.receiver] = over.receiver ?? herWsol;
    keys[at.feeAccount] = over.fee ?? agentFeeAccount(NATIVE_MINT);
    const data = Buffer.alloc(32);
    Buffer.from([209, 152, 83, 147, 124, 254, 216, 233]).copy(data, 0);
    data.writeUInt16LE(100, at.slippage);
    data.writeUInt16LE(RATE, at.platformFee);
    data.writeUInt16LE(over.positive ?? 0, at.positiveSlippage);
    return { programId: K("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"), accounts: keys, data };
  };
  assert.equal(instructionRefusal(shared(), sale.constraints[1], facts), null);
  assert.match(instructionRefusal(shared({ source: budgetAccount }), sale.constraints[1], facts), /account 2/);
  assert.match(instructionRefusal(shared({ receiver: tokenAccountOf(attacker, NATIVE_MINT) }), sale.constraints[1], facts), /account 5/);
  assert.match(instructionRefusal(shared({ authority: attacker }), sale.constraints[1], facts), /account 1/);
  assert.match(instructionRefusal(shared({ fee: tokenAccountOf(attacker, NATIVE_MINT) }), sale.constraints[1], facts), /account 12/);
  assert.match(instructionRefusal(shared({ positive: 1 }), sale.constraints[1], facts), /breaks equals 0/);
});

/* ------------------------------------------------------------------ the agent's signer */

test("the signer signs the honest buy of a coin found today and the honest sale of it — on the Scout's vault", () => {
  assert.equal(tradeRefusal(buyMessage(), mandate, buy, buyRequest()), null);
  assert.equal(tradeRefusal(saleMessage(), mandate, buy, saleRequest()), null);
  assert.equal(tradeSides(saleMessage(), mandate, saleRequest())?.bought.toBase58(), NATIVE_MINT.toBase58());
  /* The execution runs on vault 2: read as vault 0 it is no execution of this mandate. */
  const built = agentTradeInstructions({ mandate, venueInstruction: saleRoute(), holding: 5_000n, side: "sell", budgetHolding: BUDGET_HELD });
  assert.equal(built.at(-1).keys[0].pubkey.toBase58(), budgetAccount.toBase58(), "the last rule: the budget no smaller after the sale");
  assert.throws(() => agentTradeInstructions({ mandate, venueInstruction: saleRoute(), holding: 5_000n, side: "sell" }), /names what the budget holds/);
  const execution = built.find((ix) => ix.programId.toBase58().startsWith("SMRT"));
  assert.equal(readPolicyExecute({ programId: execution.programId, keys: execution.keys.map((k) => k.pubkey), data: execution.data }, SCOUT_VAULT_INDEX).policy.toBase58(), openSale.toBase58());
  assert.throws(() => readPolicyExecute({ programId: execution.programId, keys: execution.keys.map((k) => k.pubkey), data: execution.data }, 0), /vault's account index/);
});

test("the signer refuses every buy that is not a coin into the Scout vault's own account of it", () => {
  const usdcVault = heldAccountOf(vault, { mint: USDC, program: TOKEN_PROGRAM_ID });
  const usdcFacts = new Map([...facts, [usdcVault.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(USDC, vault) }]]);
  const sideB = seeded("side b");
  const sideFacts = new Map([...facts, [sideB.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(coinB, vault) }]]);
  const cases = [
    ["SOL into USDC — not a coin", buyMessage(buyRoute((ix) => (setKey(LAYOUT.routeV2.outputMint, USDC)(ix), setKey(LAYOUT.routeV2.own, usdcVault)(ix), setKey(LAYOUT.routeV2.receiver, usdcVault)(ix)))), buyRequest({ facts: usdcFacts, feeSides: { ...BUY_SIDES, output: uncataloguedFacts(USDC.toBase58()) } }), /buys a coin, not SOL or USDC|table names no router fee/],
    ["into another account the vault owns", buyMessage(buyRoute((ix) => (setKey(LAYOUT.routeV2.own, sideB)(ix), setKey(LAYOUT.routeV2.receiver, sideB)(ix)))), buyRequest({ facts: sideFacts }), /does not land in the vault's own account of the coin/],
    ["into her wallet", buyMessage(buyRoute(setKey(LAYOUT.routeV2.receiver, tokenAccountOf(human, coinB)))), buyRequest(), /account 7/],
    ["into a stranger's account", buyMessage(buyRoute(setKey(LAYOUT.routeV2.receiver, tokenAccountOf(attacker, coinB)))), buyRequest(), /account 7/],
    ["over her trade", buyMessage(buyRoute((ix) => ix.data.writeBigUInt64LE(terms.perTrade + 1n, LAYOUT.routeV2.inAmount))), buyRequest(), /breaks lessThanOrEqualTo|over/],
  ];
  for (const [name, message, request, reason] of cases) assert.match(tradeRefusal(message, mandate, buy, request) ?? "signed", reason, name);
});

test("the signer refuses every sale that is not a coin of the Scout's vault, from its own account of it, into her account", () => {
  /* The rule that keeps the budget whole: dropped, or asking less than the budget holds now. */
  const withoutRule = messageOf(agentTradeInstructions({ mandate, venueInstruction: saleRoute(), holding: 5_000n, side: "sell", budgetHolding: BUDGET_HELD }).filter((ix, i, all) => !(i === all.length - 1 && ix.keys[0]?.pubkey.equals(budgetAccount))));
  const cases = [
    ["the budget sold", saleMessage(saleRoute(setKey(LAYOUT.routeV2.source, budgetAccount))), /account 1|never the budget/],
    ["from another account the vault owns", saleMessage(saleRoute(setKey(LAYOUT.routeV2.source, sideAccount))), /from the vault's own account of it/],
    ["a coin of another of her vaults", saleMessage(saleRoute(setKey(LAYOUT.routeV2.source, otherVaultFound))), /account 1|own vault/],
    ["a stranger receives the money", saleMessage(saleRoute(setKey(LAYOUT.routeV2.receiver, tokenAccountOf(attacker, NATIVE_MINT)))), /account 7 is not a pinned one/],
    ["no rule keeps the budget whole", withoutRule, /without the rule that keeps the budget whole/],
    ["the rule asks less than the budget holds", saleMessage(saleRoute(), { budgetHolding: BUDGET_HELD - 1n }), /asks less than it holds now/],
    ["the coin sold under the buy's policy", messageOf(agentTradeInstructions({ mandate, venueInstruction: saleRoute(), holding: 5_000n, side: "buy" })), /account 1 is not a pinned one/],
    ["a policy that is not hers", saleMessage(saleRoute(), { salePolicy: ssaAddress.policy(settings, 9n) }), /an execution under another policy/],
  ];
  for (const [name, message, reason] of cases) assert.match(tradeRefusal(message, mandate, buy, saleRequest()) ?? "signed", reason, name);
  /* A mandate whose agent does not find its coins has no open sale, whatever policy the message names. */
  const plain = { ...mandate, terms: { ...terms, openCoins: undefined }, openSalePolicy: undefined };
  assert.match(tradeRefusal(saleMessage(saleRoute(), { mandate: { ...mandate, terms: plain.terms }, salePolicy: openSale }), plain, mandatePolicy(plain.terms, accounts), saleRequest()) ?? "signed", /another policy|account index|not the vault/);
});

test("Token-2022: a coin with a feature off the agent's list is neither bought nor sold", () => {
  const hooked = new Map([...facts, [FOUND.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: Buffer.from(REAL.mints.PUMP.data, "base64") }]]);
  assert.match(tradeRefusal(saleMessage(), mandate, buy, saleRequest({ facts: hooked })), /the agent does not trade this coin/);
});

test("the first buy of a coin it found: the agent opens the vault's own account of it in the same message, and its signer signs", async () => {
  const noVaultB = new Map([...facts].filter(([address]) => address !== vaultB.toBase58()));
  const open = (payer, account = vaultB, owner = vault, mint = coinB) => createAssociatedTokenAccountIdempotentInstruction(payer, account, owner, mint, TOKEN_PROGRAM_ID);
  const first = buyMessage(buyRoute(), { setup: [open(agent)] });
  const asked = buyRequest({ facts: noVaultB });
  assert.equal(tradeRefusal(first, mandate, buy, asked), null);
  assert.equal(tradeSides(first, mandate, asked)?.bought.toBase58(), coinB.toBase58());
  assert.equal(await screenRefusal(first, mandate, asked, OPEN_SCREEN), null);
  assert.equal(tradeSides(buyMessage(buyRoute(), { setup: [open(attacker)] }), mandate, asked), null, "opened by someone else");
  assert.equal(tradeSides(buyMessage(buyRoute(), { setup: [open(agent, vaultB, vault, seeded("other coin"))] }), mandate, asked), null, "of another coin");
});

test("end to end, with a key of its own: the buy and the sale signed and journalled; a stranger's receiver refused before the key", async () => {
  const pair = Keypair.generate();
  const own = { ...mandate, terms: { ...terms, agent: pair.publicKey } };
  const rows = [];
  const signer = mandateSigner(envKey(JSON.stringify([...pair.secretKey])).signer, { mandate: own, policy: mandatePolicy(own.terms, accounts), journal: async (row) => void rows.push(row), screen: OPEN_SCREEN });
  const buyIx = messageAs(pair.publicKey, agentTradeInstructions({ mandate: own, venueInstruction: buyRoute(), holding: 0n, side: "buy" }));
  const saleIx = messageAs(pair.publicKey, agentTradeInstructions({ mandate: own, venueInstruction: saleRoute(), holding: 5_000n, side: "sell", budgetHolding: BUDGET_HELD }));
  assert.equal((await signer.signMessage(buyIx, buyRequest())).length, 64);
  assert.equal((await signer.signMessage(saleIx, saleRequest())).length, 64);
  const theirs = messageAs(pair.publicKey, agentTradeInstructions({ mandate: own, venueInstruction: saleRoute(setKey(LAYOUT.routeV2.receiver, tokenAccountOf(attacker, NATIVE_MINT))), holding: 0n, side: "sell", budgetHolding: BUDGET_HELD }));
  await assert.rejects(signer.signMessage(theirs, saleRequest()), /account 7 is not a pinned one/);
  assert.deepEqual(rows.map((row) => row.outcome), ["SIGNED", "SIGNED", "REFUSED"]);
});

/* ------------------------------------------------------------------ enable, stop, withdraw */

const config = { smartAccountIndex: 87n, creationFee: 0n, treasury: seeded("treasury") };

test("enable: her budget into the Scout's own vault, the buy's policy and the open sale's at the next seed — one approval", () => {
  const plan = planEnable({ cluster: "mainnet", terms, account: { kind: "absent", config }, fund: 100_000_000n, nowSeconds: NOW_S, agentFeeLamports: 5_000_000n });
  const { mandate: written } = plan;
  assert.equal(written.vault.toBase58(), ssaAddress.vault(written.settings, SCOUT_VAULT_INDEX).toBase58());
  assert.equal(written.budgetAccount.toBase58(), tokenAccountOf(written.vault, NATIVE_MINT).toBase58());
  assert.equal(written.openSalePolicy.toBase58(), ssaAddress.policy(written.settings, written.policySeed + 1n).toBase58());
  assert.equal(written.salePolicy, undefined);
  assert.equal(written.salePolicies, undefined);
  assert.ok(plan.transactions.length >= 2 && plan.transactions.length <= 3);
  for (const transaction of plan.transactions) assert.ok(fits(human, transaction));
  /* Her money goes only into the Scout's vault: no transfer to anyone but the vault's budget account and the agent's fee SOL. */
  const transfers = plan.transactions.flat().filter((ix) => ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 2);
  for (const ix of transfers) assert.ok([written.budgetAccount.toBase58(), agent.toBase58()].includes(ix.keys[1].pubkey.toBase58()), ix.keys[1].pubkey.toBase58());
  /* Her widest numbers fit as well — a USDC budget, a year. */
  const wide = planEnable({ cluster: "mainnet", terms: { ...terms, budgetMint: USDC, expiresAt: NOW_S + 365n * 86_400n }, account: { kind: "absent", config }, fund: 1n, nowSeconds: NOW_S, agentFeeLamports: 1n });
  for (const transaction of wide.transactions) assert.ok(fits(human, transaction));
});

test("stop: both policies off in one instruction; the budget and each coin come home from the Scout's vault, to her", () => {
  const [stop] = planStop(mandate);
  const named = stop.keys.map((k) => k.pubkey.toBase58());
  assert.ok(named.includes(buyPolicy.toBase58()) && named.includes(openSale.toBase58()));
  const home = planWithdraw(mandate, 1_000n);
  const coin = planWithdrawHeld(mandate, { mint: FOUND, program: TOKEN_2022_PROGRAM_ID, decimals: 6, balance: 77n });
  for (const ix of [home.at(-1), coin.at(-1)]) assert.equal(ix.data[8], SCOUT_VAULT_INDEX, "the owner's execution acts for the Scout's vault");
  assert.ok(coin.at(-1).keys.some((k) => k.pubkey.equals(vaultFound)));
  assert.ok(coin[0].keys.some((k) => k.pubkey.equals(tokenAccountOf(human, FOUND, TOKEN_2022_PROGRAM_ID))), "the coin lands in her own account of it");
});
