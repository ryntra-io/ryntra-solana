// Run from repo root: node --test lib/predictions/pm-amm/bet/bet-action.test.mjs
//
// A pari's tickets and signed bytes, end to end, against a chain held in memory. The fake runs the program's rules for
// the eight instructions as the program's source states them (stakes, launch, result, settlement, claims, refunds,
// void) on the bytes the server built — it reads what is in the transaction, never the plan — so every ticket's check,
// simulation and judgement runs as it does on mainnet. A lying chain (`tamper`) shows that the judges refuse a run that
// does anything but what the ticket says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { signAsync } from "@noble/ed25519";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { base58 } from "../base58.ts";
import { budgetFor, seal } from "../build.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID, SYSTEM_PROGRAM_ID, USDC_MINT } from "../constants.ts";
import { readComputeBudget } from "../ix.ts";
import { ata, marketAddress, marketKeys } from "../market.ts";
import { graduatedRule, judgeReads, pariMemo, priceRule, readRule, ruleName } from "../../rule/rule.ts";
import { ruleHash, ruleOnChain } from "../../rule/hash.ts";
import { acceptPari, defaultGrace, END_BEFORE_MINUTE_SECONDS, judgeAddress, LANDING_SECONDS, pariRefusal, pariTicket } from "./action.server.ts";
import { planInstructions } from "./build.ts";
import {
  DEFAULT_VOID_GRACE_SECONDS,
  LAUNCH_PREPAY_LAMPORTS,
  LAUNCH_RENT_LAMPORTS,
  OPEN_RENT_LAMPORTS,
  POSITION_RENT_LAMPORTS,
} from "./constants.ts";
import { betActionOf, readBetCommit, readInitializeBetVault, readLaunchBetVault, readResolveBetVault } from "./ix.ts";
import { betPayout, launchBlock, launchSplit, payoutBasis, refundOpen } from "./math.ts";
import { comparePlaces, cursorOf, PARI_PAGE, pariList, pariOne, placeOf, readCursor } from "./read.server.ts";
import { pariRequestOf } from "./request.ts";
import { forGood, keep, originIn, UNTOLD_DOWN_MS, UNTOLD_OLD_MS, UNTOLD_YOUNG_MS } from "./chain.server.ts";
import { exitShare, pariAllowed, pariJudgeAnswer, pariListAnswer, pariOneAnswer, pariOpen, pariSendAnswer, pariTicketAnswer, pariWalletRead, PARI_WALLET_READS_A_MINUTE, spentSeals } from "./routes.server.ts";
import { betPositionAddress, betVaultAddress, decodeBetPosition, decodeBetVault, NO_KEY, vaultCollateralAddress } from "./vault.ts";
import { judgeOf, NO_ORIGIN } from "./view.ts";

const IDL = JSON.parse(readFileSync(new URL("../fixtures/bet-vault-idl.json", import.meta.url), "utf8"));

const keypair = (seed) => Keypair.fromSeed(new Uint8Array(32).fill(seed));
const ALICE = keypair(11);
const BOB = keypair(12);
const CAROL = keypair(13);
const JUDGE = keypair(14);
const STRANGER = keypair(15);
const addr = (k) => k.publicKey.toBase58();
const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const USDC = (n) => BigInt(Math.round(n * 1_000_000));
const SOL = (n) => Math.round(n * 1e9);
const TOKEN_RENT = 1_488_440;
const T0 = Date.UTC(2026, 11, 8, 12) / 1000;

/* ------------------------------------------------------------------ the IDL's layout, for the fake's accounts */

const fieldsOf = (name) => IDL.types.find((t) => t.name === name).type.fields;
const sizeOf = (type) =>
  type === "pubkey" ? 32 : type === "u64" || type === "i64" ? 8 : type === "u32" ? 4 : type === "u16" ? 2 : type === "u8" || type === "bool" ? 1 : type.array ? sizeOf(type.array[0]) * type.array[1] : Number.NaN;
function put(data, at, type, value) {
  if (type === "pubkey") new PublicKey(value).toBuffer().copy(data, at);
  else if (type === "u64") data.writeBigUInt64LE(BigInt(value), at);
  else if (type === "i64") data.writeBigInt64LE(BigInt(value), at);
  else if (type === "u32") data.writeUInt32LE(value, at);
  else if (type === "u16") data.writeUInt16LE(value, at);
  else if (type === "u8") data.writeUInt8(value, at);
  else if (type === "bool") data.writeUInt8(value ? 1 : 0, at);
  else if (type.array) for (let i = 0; i < Math.min(type.array[1], value.length); i += 1) put(data, at + sizeOf(type.array[0]) * i, type.array[0], value[i]);
}
function encodeAccount(name, values) {
  const fields = fieldsOf(name);
  const data = Buffer.alloc(8 + fields.reduce((n, f) => n + sizeOf(f.type), 0));
  Buffer.from(IDL.accounts.find((a) => a.name === name).discriminator).copy(data, 0);
  let at = 8;
  for (const f of fields) {
    if (values[f.name] !== undefined) put(data, at, f.type, values[f.name]);
    at += sizeOf(f.type);
  }
  return data;
}
function tokenData(t) {
  const data = Buffer.alloc(165);
  new PublicKey(t.mint).toBuffer().copy(data, 0);
  new PublicKey(t.owner).toBuffer().copy(data, 32);
  data.writeBigUInt64LE(t.amount, 64);
  data[108] = 1;
  return data;
}

/* ------------------------------------------------------------------ a chain in memory that runs the program's rules */

class Refused extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const decoded = (address, v) => decodeBetVault(address, encodeAccount("BetVault", v));

class FakeChain {
  constructor({ now = T0, judge = addr(JUDGE) } = {}) {
    this.now = now;
    this.judgeKey = judge;
    this.closed = false;
    this.ids = [];
    this.tamper = null;
    /** Another transaction that lands between a ticket's reads and its run, once. */
    this.between = null;
    /** The tickers Phoenix quotes; null — Phoenix cannot be asked. */
    this.quoted = null;
    /** DBC curves by mint: `{ curve, baseMint, migrated, finished }` or `"down"` for RPC failure. */
    this.curves = new Map();
    this.sent = [];
    this.state = { lamports: new Map(), tokens: new Map(), vaults: new Map(), positions: new Map(), markets: new Map() };
  }

  fund(owner, { sol = 1, usdc = 0 } = {}) {
    this.state.lamports.set(owner, SOL(sol));
    if (usdc > 0) this.state.tokens.set(ata(USDC_MINT, owner), { mint: USDC_MINT, owner, amount: USDC(usdc) });
    return this;
  }

  usdc(owner) {
    return this.state.tokens.get(ata(USDC_MINT, owner))?.amount ?? 0n;
  }

  /* BetChain */
  open() {
    return !this.closed;
  }
  judge() {
    return this.judgeKey;
  }
  async dbcCurve(mint, hint = null) {
    const entry = this.curves.get(mint);
    if (entry === "down") return { ok: false };
    if (!entry) return { ok: true, value: null };
    if (hint && hint !== entry.curve) return { ok: true, value: null };
    return { ok: true, value: entry };
  }
  async vault(address) {
    const v = this.state.vaults.get(address);
    return v ? decoded(address, v) : null;
  }
  async position(vault, owner) {
    const address = betPositionAddress(vault, owner);
    const p = this.state.positions.get(address);
    return p ? decodeBetPosition(address, encodeAccount("BetPosition", p)) : null;
  }
  async market(address) {
    const m = this.state.markets.get(address);
    if (!m) return null;
    const keys = marketKeys(address);
    return {
      address,
      authority: m.authority,
      marketId: m.id,
      collateralMint: m.mint,
      yesMint: keys.yesMint,
      noMint: keys.noMint,
      vault: keys.vault,
      startTs: 0,
      endTs: m.endTs,
      lZero: 0n,
      reserveYes: 0n,
      reserveNo: 0n,
      lastAccrualTs: 0,
      cumYesPerShare: 0n,
      cumNoPerShare: 0n,
      totalLpShares: 0n,
      resolved: m.resolved,
      winningSide: m.winningSide,
      name: "",
      initialPriceBps: 0,
      group: null,
      releasedYes: 0n,
      releasedNo: 0n,
      unclaimedExcessYes: 0n,
      unclaimedExcessNo: 0n,
    };
  }
  async exist(addresses) {
    const s = this.state;
    return addresses.map((a) => s.tokens.has(a) || s.vaults.has(a) || s.positions.has(a) || s.markets.has(a) || (s.lamports.get(a) ?? 0) > 0);
  }
  async balances(addresses) {
    return addresses.map((a) => this.state.tokens.get(a)?.amount ?? null);
  }
  async lamports(address) {
    return this.state.lamports.get(address) ?? 0;
  }
  async mint() {
    return { decimals: 6, supply: 10n ** 15n };
  }
  async blockhash() {
    return { blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 };
  }
  randomId() {
    return this.ids.shift() ?? 999n;
  }
  async priceKnown(asset) {
    return this.quoted === null ? null : this.quoted.has(asset);
  }
  async simulate(bytes, watch) {
    if (this.between) {
      const landing = this.between;
      this.between = null;
      await landing();
    }
    const state = structuredClone(this.state);
    const run = this.run(state, bytes);
    if (run.ok && this.tamper) this.tamper(state);
    return {
      ok: run.ok,
      error: run.ok ? null : JSON.stringify({ InstructionError: [0, { Custom: 6000 }] }),
      logs: run.logs,
      unitsConsumed: run.ok ? 90_000 : null,
      data: watch.map((a) => this.dataOf(state, a)),
      lamports: watch.map((a) => state.lamports.get(a) ?? 0),
    };
  }

  /** Sends signed bytes: they land as they are, or not at all. */
  async send(wire) {
    const tx = VersionedTransaction.deserialize(wire);
    const run = this.run(this.state, tx.message.serialize(), tx);
    if (!run.ok) throw new Error(`simulation failed: ${run.logs.join(" ")}`);
    this.sent.push(wire);
    return base58(tx.signatures[0]);
  }

  dataOf(state, a) {
    const t = state.tokens.get(a);
    if (t) return tokenData(t);
    const v = state.vaults.get(a);
    if (v) return encodeAccount("BetVault", v);
    const p = state.positions.get(a);
    if (p) return encodeAccount("BetPosition", p);
    return (state.lamports.get(a) ?? 0) > 0 ? new Uint8Array(0) : null;
  }

  /** Runs a message (unsigned bytes, or a signed transaction's) on `state`; all or nothing. */
  run(state, bytes, signed = null) {
    const work = structuredClone(state);
    try {
      const message = signed ? signed.message : VersionedTransaction.deserialize(bytes).message;
      const keys = message.staticAccountKeys.map((k) => k.toBase58());
      let limit = 200_000;
      let price = 0n;
      for (const ix of message.compiledInstructions) {
        if (keys[ix.programIdIndex] !== COMPUTE_BUDGET_PROGRAM_ID) continue;
        const read = readComputeBudget(ix.data);
        if (read?.kind === "limit") limit = read.units;
        if (read?.kind === "price") price = read.microLamports;
      }
      this.debit(work, keys[0], 5_000 + Number((BigInt(limit) * price + 999_999n) / 1_000_000n));
      for (const ix of message.compiledInstructions) {
        const program = keys[ix.programIdIndex];
        const accounts = ix.accountKeyIndexes.map((i) => keys[i]);
        const data = Uint8Array.from(ix.data);
        if (program === COMPUTE_BUDGET_PROGRAM_ID || program === MEMO_PROGRAM_ID) continue;
        if (program === SYSTEM_PROGRAM_ID) {
          const view = Buffer.from(data);
          if (view.readUInt32LE(0) !== 2) throw new Refused("SystemInstruction");
          const lamports = Number(view.readBigUInt64LE(4));
          this.debit(work, accounts[0], lamports);
          work.lamports.set(accounts[1], (work.lamports.get(accounts[1]) ?? 0) + lamports);
        } else if (program === ASSOCIATED_TOKEN_PROGRAM_ID) {
          const [payer, account, owner, mint] = accounts;
          if (account !== ata(mint, owner)) throw new Refused("InvalidSeeds");
          if (!work.tokens.has(account)) {
            work.tokens.set(account, { mint, owner, amount: 0n });
            this.debit(work, payer, TOKEN_RENT);
          }
        } else if (program === PM_AMM_PROGRAM_ID) {
          this.bet(work, accounts, data);
        } else throw new Refused("UnknownProgram");
      }
      for (const [k, v] of Object.entries(work)) state[k] = v;
      return { ok: true, logs: ["Program log: ok"] };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return { ok: false, logs: [`Program log: AnchorError occurred. Error Code: ${error.code}. Error Number: 6000.`] };
    }
  }

  debit(state, who, lamports) {
    const have = state.lamports.get(who) ?? 0;
    if (have < lamports) throw new Refused("InsufficientFunds");
    state.lamports.set(who, have - lamports);
  }

  move(state, from, to, amount) {
    const a = state.tokens.get(from);
    const b = state.tokens.get(to);
    if (!a || !b || a.mint !== b.mint) throw new Refused("AccountNotInitialized");
    if (a.amount < amount) throw new Refused("InsufficientFunds");
    a.amount -= amount;
    b.amount += amount;
  }

  bet(state, accounts, data) {
    const now = this.now;
    const action = betActionOf(data);
    const vaultAddress = accounts[1];
    const v = state.vaults.get(vaultAddress);
    if (action !== "initializeBetVault" && !v) throw new Refused("AccountNotInitialized");
    const bank = v ? vaultCollateralAddress(vaultAddress, v.collateral_mint) : null;
    switch (action) {
      case "initializeBetVault": {
        const [authority, betVault, mint, vaultCollateral] = accounts;
        const a = readInitializeBetVault(data);
        if (!a || betVaultAddress(a.vaultId) !== betVault) throw new Refused("ConstraintSeeds");
        if (state.vaults.has(betVault)) throw new Refused("AccountAlreadyInUse");
        if (a.commitSeconds < 60 || a.commitSeconds > 604_800) throw new Refused("InvalidCommitDuration");
        if (a.marketSeconds < 300 || a.marketSeconds > 2_592_000) throw new Refused("InvalidMarketDuration");
        if (a.voidGraceSeconds !== 0 && (a.voidGraceSeconds < 300 || a.voidGraceSeconds > 2_592_000)) throw new Refused("InvalidVoidGrace");
        if (a.lpBps > 10_000) throw new Refused("InvalidLpBps");
        if (vaultCollateral !== vaultCollateralAddress(betVault, mint)) throw new Refused("ConstraintAssociated");
        const commitEnd = now + a.commitSeconds;
        state.vaults.set(betVault, {
          authority,
          resolver: a.resolver === NO_KEY ? authority : a.resolver,
          vault_id: a.vaultId,
          collateral_mint: mint,
          name: [...Buffer.from(a.name, "utf8")],
          commit_end_ts: commitEnd,
          market_end_ts: commitEnd + a.marketSeconds,
          yes_total: 0n,
          no_total: 0n,
          commit_count: 0,
          min_total: a.minTotal,
          lp_bps: a.lpBps,
          effective_lp_bps: 0,
          allowlist_len: a.allowlist.length,
          allowlist: a.allowlist,
          launched: false,
          price_bps: 0,
          market: NO_KEY,
          winning_side: 0,
          settled: false,
          payout_pool: 0n,
          claimed_stake: 0n,
          paid_out: 0n,
          refunding: false,
          void_grace_secs: a.voidGraceSeconds === 0 ? 604_800 : a.voidGraceSeconds,
          voided: false,
          bump: 255,
        });
        state.tokens.set(vaultCollateral, { mint, owner: betVault, amount: 0n });
        this.debit(state, authority, OPEN_RENT_LAMPORTS);
        state.lamports.set(betVault, OPEN_RENT_LAMPORTS);
        return;
      }
      case "betCommit": {
        const [signer, , vaultCollateral, userCollateral, position] = accounts;
        const c = readBetCommit(data);
        if (v.launched) throw new Refused("VaultAlreadyLaunched");
        if (v.refunding || now >= v.commit_end_ts) throw new Refused("CommitPhaseClosed");
        if (c.amount < 1_000_000n) throw new Refused("CommitTooSmall");
        if (v.allowlist_len > 0 && !v.allowlist.slice(0, v.allowlist_len).includes(signer)) throw new Refused("NotOnAllowlist");
        if (vaultCollateral !== bank || position !== betPositionAddress(vaultAddress, signer)) throw new Refused("ConstraintSeeds");
        if (state.tokens.get(userCollateral)?.owner !== signer) throw new Refused("ConstraintTokenOwner");
        this.move(state, userCollateral, bank, c.amount);
        if (!state.positions.has(position)) {
          state.positions.set(position, { vault: vaultAddress, owner: signer, yes_amount: 0n, no_amount: 0n, bump: 255 });
          this.debit(state, signer, POSITION_RENT_LAMPORTS);
        }
        const p = state.positions.get(position);
        if (c.side === "yes") {
          p.yes_amount += c.amount;
          v.yes_total += c.amount;
        } else {
          p.no_amount += c.amount;
          v.no_total += c.amount;
        }
        v.commit_count += 1;
        return;
      }
      case "launchBetVault": {
        const [payer, , market, , , , marketVault, vaultCollateral] = accounts;
        const id = readLaunchBetVault(data);
        if (payer !== v.authority && payer !== v.resolver) throw new Refused("Unauthorized");
        const block = launchBlock(decoded(vaultAddress, v), now);
        const codes = { COMMITTING: "CommitPhaseNotEnded", LAUNCHED: "VaultAlreadyLaunched", REFUNDING: "VaultBelowMinTotal", BELOW_MIN: "VaultBelowMinTotal", ODDS: "BetVaultInvalidOdds", LATE: "MarketExpired" };
        if (block) throw new Refused(codes[block]);
        if (market !== marketAddress(id) || state.markets.has(market)) throw new Refused("ConstraintSeeds");
        if (vaultCollateral !== bank || marketVault !== marketKeys(market).vault) throw new Refused("ConstraintSeeds");
        const split = launchSplit(v.yes_total, v.no_total, v.lp_bps);
        state.markets.set(market, { id, endTs: v.market_end_ts, resolved: false, winningSide: 0, authority: vaultAddress, mint: v.collateral_mint, outsideWinning: 0n });
        state.tokens.set(marketVault, { mint: v.collateral_mint, owner: market, amount: 0n });
        this.move(state, bank, marketVault, split.liquidity);
        Object.assign(v, { launched: true, price_bps: split.priceBps, effective_lp_bps: split.effectiveLpBps, market });
        this.debit(state, payer, LAUNCH_RENT_LAMPORTS);
        return;
      }
      case "resolveBetVault": {
        const [resolver, , market] = accounts;
        const side = readResolveBetVault(data);
        if (resolver !== v.resolver) throw new Refused("Unauthorized");
        const m = state.markets.get(market);
        if (!m || market !== v.market) throw new Refused("ConstraintSeeds");
        if (m.resolved) throw new Refused("MarketAlreadyResolved");
        if (now < m.endTs) throw new Refused("MarketNotExpired");
        Object.assign(m, { resolved: true, winningSide: side === "yes" ? 1 : 2 });
        return;
      }
      case "settleBetVault":
      case "voidBetVault": {
        const [, , market, marketVault, vaultCollateral] = accounts;
        if (!v.launched) throw new Refused("VaultNotLaunched");
        if (v.settled) throw new Refused("BetVaultAlreadySettled");
        const m = state.markets.get(market);
        if (!m || market !== v.market || marketVault !== marketKeys(market).vault || vaultCollateral !== bank) throw new Refused("ConstraintSeeds");
        if (action === "settleBetVault" && !m.resolved) throw new Refused("MarketNotResolved");
        if (action === "voidBetVault") {
          if (m.resolved) throw new Refused("MarketAlreadyResolved");
          if (now < v.market_end_ts + v.void_grace_secs) throw new Refused("VoidTooEarly");
        }
        this.move(state, marketVault, bank, state.tokens.get(marketVault).amount - m.outsideWinning);
        if (action === "settleBetVault") v.winning_side = m.winningSide;
        else v.voided = true;
        v.payout_pool = state.tokens.get(bank).amount;
        v.settled = true;
        return;
      }
      case "claimBet":
      case "refundBet": {
        const [signer, , vaultCollateral, userCollateral, position] = accounts;
        if (vaultCollateral !== bank || position !== betPositionAddress(vaultAddress, signer)) throw new Refused("ConstraintSeeds");
        if (state.tokens.get(userCollateral)?.owner !== signer) throw new Refused("ConstraintTokenOwner");
        const p = state.positions.get(position);
        if (!p) throw new Refused("NoCommitFunds");
        let paid;
        if (action === "claimBet") {
          if (!v.settled) throw new Refused("BetVaultNotSettled");
          const { stake, basis } = payoutBasis(decoded(vaultAddress, v), { yesAmount: p.yes_amount, noAmount: p.no_amount });
          paid = betPayout(v.payout_pool, stake, basis, v.claimed_stake, v.paid_out);
          v.claimed_stake += stake;
          v.paid_out += paid;
        } else {
          if (!refundOpen(decoded(vaultAddress, v), now)) throw new Refused("RefundNotAvailable");
          v.refunding = true;
          v.yes_total -= p.yes_amount;
          v.no_total -= p.no_amount;
          paid = p.yes_amount + p.no_amount;
        }
        if (paid > 0n) this.move(state, bank, userCollateral, paid);
        state.positions.delete(position);
        state.lamports.set(signer, (state.lamports.get(signer) ?? 0) + POSITION_RENT_LAMPORTS);
        return;
      }
      default:
        throw new Refused("InstructionFallbackNotFound");
    }
  }
}

/* ------------------------------------------------------------------ a person at the form: ask, sign, send */

const signedB64 = (ticket, signer) => {
  const tx = VersionedTransaction.deserialize(Buffer.from(ticket.transaction, "base64"));
  tx.sign([signer]);
  return Buffer.from(tx.serialize()).toString("base64");
};

async function act(chain, signer, request) {
  const ticket = await pariTicket({ owner: addr(signer), ...request }, chain, chain.now);
  assert.equal(ticket.ok, true, `${request.kind}: ${JSON.stringify(ticket)}`);
  const terms = JSON.parse(JSON.stringify(ticket.value.terms));
  const accepted = await acceptPari(terms, signedB64(ticket.value, signer), chain, chain.now);
  assert.equal(accepted.ok, true, `${request.kind}: ${JSON.stringify(accepted)}`);
  const signature = await chain.send(accepted.value.wire);
  assert.equal(signature, accepted.value.signature);
  return ticket.value;
}

/** Another wallet's transaction, ticketed, signed and checked — to land whenever the test says. */
async function signedWire(chain, signer, request) {
  const ticket = await pariTicket({ owner: addr(signer), ...request }, chain, chain.now);
  assert.equal(ticket.ok, true, `${request.kind}: ${JSON.stringify(ticket)}`);
  const accepted = await acceptPari(JSON.parse(JSON.stringify(ticket.value.terms)), signedB64(ticket.value, signer), chain, chain.now);
  assert.equal(accepted.ok, true, `${request.kind}: ${JSON.stringify(accepted)}`);
  return accepted.value.wire;
}

const priceOpen = (over = {}) => ({
  kind: "open",
  template: { type: "price", asset: "SOL", kind: "price_above", threshold: "75.00", at: T0 + 86_400 },
  side: "yes",
  amount: USDC(70),
  commitEnd: T0 + 3_600,
  collateral: null,
  resolver: null,
  launchBy: null,
  minTotal: null,
  lpBps: null,
  allowlist: [],
  voidGraceSeconds: null,
  ...over,
});

const setup = () => {
  const chain = new FakeChain();
  chain.fund(addr(ALICE), { sol: 1, usdc: 100 }).fund(addr(BOB), { sol: 0.1, usdc: 50 }).fund(addr(CAROL), { sol: 0.1, usdc: 50 }).fund(addr(JUDGE), { sol: 0.01 });
  chain.ids = [7n, 42n];
  return chain;
};

/* ------------------------------------------------------------------ the three branches */

test("payout: Ryntra's judge launches on the creator's rent, names the result, and the winners empty the bank", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  const open = await act(chain, ALICE, priceOpen());
  assert.equal(open.vault, vault);
  assert.equal(open.facts.resolver, addr(JUDGE));
  assert.equal(open.facts.launchBy, "ryntra");
  assert.equal(open.facts.name, "SOL > 75.00 USD @ 09 Dec 12:00 UTC");
  const rule = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.00", at: T0 + 86_400 });
  assert.equal(open.facts.memo, pariMemo(ruleHash(rule)), "the memo's hash covers the rule with its minute");
  const written = JSON.parse(open.facts.rule);
  assert.equal(written.pick, "close_at", "the engine never writes the old pick for a new pari");
  assert.equal(written.at, T0 + 86_400, "the minute that decides is in the rule itself");
  assert.deepEqual(readRule(written), rule);
  assert.equal(open.changes.collateral, String(-USDC(70)));
  assert.equal(open.changes.bank, String(USDC(70)));
  assert.equal(open.changes.prepaidLamports, String(LAUNCH_PREPAY_LAMPORTS));
  assert.equal(Number(open.changes.rentLamports), OPEN_RENT_LAMPORTS + POSITION_RENT_LAMPORTS, "the vault, its bank and the position");
  assert.equal(await chain.lamports(addr(JUDGE)), SOL(0.01) + LAUNCH_PREPAY_LAMPORTS);
  const made = await chain.vault(vault);
  assert.equal(made.marketEndTs, T0 + 86_400 - 180, "the market ends three minutes before the minute whose bar decides");
  assert.equal(open.facts.decidesAt, T0 + 86_400);
  assert.equal(open.terms.decidesAt, T0 + 86_400);
  assert.equal(open.terms.blockhash, BLOCKHASH);
  assert.equal(made.voidGraceSecs, defaultGrace(made.marketEndTs - made.commitEndTs));

  const stake = await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  assert.equal(stake.facts.chanceBps, 7_000);
  assert.equal(stake.facts.firstStake, true);

  chain.now = T0 + 3_600;
  const launch = await act(chain, JUDGE, { kind: "launch", vault });
  assert.equal(launch.facts.priceBps, 7_000);
  assert.equal(launch.facts.liquidity, String(USDC(50)));
  assert.equal(launch.changes.bank, String(USDC(50)));
  assert.ok((await chain.lamports(addr(JUDGE))) >= SOL(0.01), "the launch is paid by what the creator put aside");

  chain.now = T0 + 86_400;
  const resolve = await act(chain, JUDGE, { kind: "resolve", vault, side: "no" });
  assert.equal(resolve.facts.payoutPool, String(USDC(100)));

  const bob = await act(chain, BOB, { kind: "claim", vault });
  assert.equal(bob.changes.collateral, String(USDC(100)));
  assert.equal(bob.facts.winning, "no");
  const alice = await act(chain, ALICE, { kind: "claim", vault });
  assert.equal(alice.changes.collateral, "0", "the losing side closes its position for its rent only");
  assert.equal(chain.usdc(addr(BOB)), USDC(120));
  assert.equal(chain.usdc(addr(ALICE)), USDC(30));
  assert.equal((await chain.balances([vaultCollateralAddress(vault, USDC_MINT)]))[0], 0n, "the bank is empty");
  assert.equal((await chain.vault(vault)).paidOut, USDC(100));
});

test("refund: a pari below its minimum never starts, and every stake comes back 1:1", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  await act(chain, ALICE, priceOpen({ minTotal: USDC(200) }));
  await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  const early = await pariTicket({ kind: "refund", owner: addr(BOB), vault }, chain, chain.now);
  assert.deepEqual([early.code, early.message], ["ORDER_REFUSED", "Stakes are still open on this pari."]);
  chain.now = T0 + 3_600;
  const launch = await pariTicket({ kind: "launch", owner: addr(JUDGE), vault }, chain, chain.now);
  assert.equal(launch.code, "ORDER_REFUSED", "below the minimum — no launch");
  const bob = await act(chain, BOB, { kind: "refund", vault });
  assert.equal(bob.changes.collateral, String(USDC(30)));
  assert.equal(Number(bob.changes.rentLamports), -POSITION_RENT_LAMPORTS, "the position's rent comes back");
  const alice = await act(chain, ALICE, { kind: "refund", vault });
  assert.equal(alice.changes.collateral, String(USDC(70)));
  assert.equal(chain.usdc(addr(BOB)), USDC(50));
  assert.equal(chain.usdc(addr(ALICE)), USDC(100));
  assert.equal((await chain.balances([vaultCollateralAddress(vault, USDC_MINT)]))[0], 0n);
  const again = await pariTicket({ kind: "refund", owner: addr(BOB), vault }, chain, chain.now);
  assert.equal(again.message, "This wallet has no stake in this pari.");
});

test("void: a judge silent past the grace — anyone with a stake voids, and everyone gets their share of the whole bank", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  await act(chain, ALICE, priceOpen());
  await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  chain.now = T0 + 3_600;
  await act(chain, JUDGE, { kind: "launch", vault });
  const v = await chain.vault(vault);
  chain.now = v.marketEndTs + v.voidGraceSecs - 1;
  const early = await pariTicket({ kind: "void", owner: addr(BOB), vault }, chain, chain.now);
  assert.deepEqual([early.code, early.message], ["ORDER_REFUSED", "The judge still has time to name the result."]);
  chain.now += 1;
  const bob = await act(chain, BOB, { kind: "void", vault });
  assert.equal(bob.changes.collateral, String(USDC(30)));
  assert.equal(bob.facts.payoutPool, String(USDC(100)));
  const alice = await act(chain, ALICE, { kind: "claim", vault });
  assert.equal(alice.facts.voided, true);
  assert.equal(alice.changes.collateral, String(USDC(70)));
  assert.equal((await chain.balances([vaultCollateralAddress(vault, USDC_MINT)]))[0], 0n);
  const late = await pariTicket({ kind: "resolve", owner: addr(JUDGE), vault, side: "yes" }, chain, chain.now);
  assert.equal(late.code, "ORDER_REFUSED", "no result after a void");
});

test("a pari on the creator's own event: the creator judges, launches it, names the result from the page", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  const open = await act(chain, ALICE, { kind: "open", template: { type: "event", question: "  Will it snow in Kyiv on Friday?  ", marketEnd: T0 + 7_200 }, side: "yes", amount: USDC(5), commitEnd: T0 + 600, collateral: null, resolver: null, launchBy: null, minTotal: null, lpBps: null, allowlist: [addr(BOB)], voidGraceSeconds: null });
  assert.equal(open.facts.resolver, addr(ALICE));
  assert.equal(open.facts.launchBy, "self");
  assert.equal(open.facts.memo, null);
  assert.equal(open.changes.prepaidLamports, "0");
  const made = await chain.vault(vault);
  assert.equal(made.name, "Will it snow in Kyiv on Friday?");
  assert.deepEqual(made.allowlist, [addr(ALICE), addr(BOB)], "the creator is invited to their own pari");
  const stranger = await pariTicket({ kind: "commit", owner: addr(CAROL), vault, side: "no", amount: USDC(5) }, chain, chain.now);
  assert.equal(stranger.code, "FORBIDDEN");
  await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(10) });
  chain.now = T0 + 600;
  const notTheirs = await pariTicket({ kind: "launch", owner: addr(BOB), vault }, chain, chain.now);
  assert.equal(notTheirs.code, "FORBIDDEN");
  await act(chain, ALICE, { kind: "launch", vault });
  const tooSoon = await pariTicket({ kind: "resolve", owner: addr(ALICE), vault, side: "yes" }, chain, chain.now);
  assert.equal(tooSoon.message, "The pari's market has not ended yet.");
  chain.now = T0 + 7_200;
  const byBob = await pariTicket({ kind: "resolve", owner: addr(BOB), vault, side: "no" }, chain, chain.now);
  assert.equal(byBob.code, "FORBIDDEN");
  await act(chain, ALICE, { kind: "resolve", vault, side: "yes" });
  const alice = await act(chain, ALICE, { kind: "claim", vault });
  assert.equal(alice.changes.collateral, String(USDC(15)));
});

test("a claim on a market whose result no one has collected yet collects it first, and opens the wallet's account when it is gone", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  await act(chain, ALICE, priceOpen());
  await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  chain.now = T0 + 3_600;
  await act(chain, JUDGE, { kind: "launch", vault });
  chain.now = T0 + 86_400;
  const v = await chain.vault(vault);
  chain.state.markets.get(v.market).resolved = true;
  chain.state.markets.get(v.market).winningSide = 1;
  chain.state.tokens.delete(ata(USDC_MINT, addr(ALICE)));
  const alice = await act(chain, ALICE, { kind: "claim", vault });
  assert.equal(alice.facts.settles, true);
  assert.equal(alice.changes.collateral, String(USDC(100)));
  assert.equal(alice.terms.settle, true);
  assert.equal(chain.usdc(addr(ALICE)), USDC(100));
});

/* ------------------------------------------------------------------ refusals before anything is built */

test("an opening is refused, in the person's words, when it cannot be what was asked", async () => {
  const chain = setup();
  const ask = (over, owner = ALICE) => pariTicket({ owner: addr(owner), ...priceOpen(over) }, chain, chain.now);
  assert.equal((await ask({ template: { type: "price", asset: "SOL", kind: "price_above", threshold: "75.00", at: T0 + 86_401 } })).message, "A price is read at a round minute.");
  assert.equal((await ask({ template: { type: "price", asset: "sol", kind: "price_above", threshold: "75.00", at: T0 + 86_400 } })).code, "VALIDATION_ERROR");
  assert.equal((await ask({ amount: 999_999n })).code, "VALIDATION_ERROR");
  assert.equal((await ask({ commitEnd: T0 + 59 })).code, "VALIDATION_ERROR");
  assert.equal((await ask({ commitEnd: T0 + 86_400 - 180 - 299 })).code, "VALIDATION_ERROR", "a market under five minutes");
  assert.equal((await ask({ voidGraceSeconds: 60 })).code, "VALIDATION_ERROR");
  assert.equal((await ask({ allowlist: Array.from({ length: 8 }, (_, i) => addr(keypair(70 + i))) })).code, "VALIDATION_ERROR", "eight invited and the creator make nine");
  assert.equal((await ask({ launchBy: "ryntra", resolver: addr(ALICE) })).message, "Ryntra launches only a pari Ryntra's judge decides.");
  assert.equal((await ask({ amount: USDC(101) })).message, "Not enough USDC: the stake is 101 USDC.");
  chain.fund(addr(STRANGER), { sol: 0.01, usdc: 50 });
  assert.match((await ask({ amount: USDC(5) }, STRANGER)).message, /^Not enough SOL/, "the vault's rent, the position's and the launch's put aside");
  const event = await ask({ template: { type: "event", question: "x".repeat(65), marketEnd: T0 + 7_200 } });
  assert.match(event.message, /takes 65 bytes/);
  assert.equal((await ask({ template: { type: "event", question: "Who wins?‮", marketEnd: T0 + 7_200 } })).code, "VALIDATION_ERROR");

  const noJudge = new FakeChain({ judge: null }).fund(addr(ALICE), { sol: 1, usdc: 100 });
  noJudge.ids = [7n];
  assert.match((await pariTicket({ owner: addr(ALICE), ...priceOpen() }, noJudge, noJudge.now)).message, /judge is not set up/);
  const named = await pariTicket({ owner: addr(ALICE), ...priceOpen({ resolver: addr(CAROL) }) }, noJudge, noJudge.now);
  assert.equal(named.ok, true, "with a judge named, a price pari opens without Ryntra's");
  assert.equal(named.value.changes.prepaidLamports, "0");

  chain.closed = true;
  assert.equal((await ask({})).code, "UNAVAILABLE", "the stop holds a new pari");
  const taken = setup();
  await act(taken, ALICE, priceOpen());
  taken.ids = [7n, 7n, 7n];
  assert.equal((await pariTicket({ owner: addr(BOB), ...priceOpen({ amount: USDC(5) }) }, taken, taken.now)).code, "PROVIDER_UNAVAILABLE", "no free id");
});

test("the stop holds new risk only: with it on, the way out stays open", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  await act(chain, ALICE, priceOpen({ minTotal: USDC(500) }));
  chain.closed = true;
  assert.equal((await pariTicket({ kind: "commit", owner: addr(BOB), vault, side: "no", amount: USDC(5) }, chain, chain.now)).code, "UNAVAILABLE");
  chain.now = T0 + 3_600;
  await act(chain, ALICE, { kind: "refund", vault });
  assert.equal(chain.usdc(addr(ALICE)), USDC(100));
});

test("each ticket refuses what the program would", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  assert.equal((await pariTicket({ kind: "commit", owner: addr(BOB), vault, side: "no", amount: USDC(5) }, chain, chain.now)).code, "NOT_FOUND");
  await act(chain, ALICE, priceOpen());
  assert.equal((await pariTicket({ kind: "commit", owner: addr(BOB), vault, side: "no", amount: 999n }, chain, chain.now)).code, "VALIDATION_ERROR");
  assert.equal((await pariTicket({ kind: "commit", owner: addr(BOB), vault, side: "no", amount: USDC(51) }, chain, chain.now)).code, "ORDER_REFUSED");
  assert.equal((await pariTicket({ kind: "claim", owner: addr(BOB), vault }, chain, chain.now)).message, "This wallet has no stake in this pari.");
  assert.equal((await pariTicket({ kind: "claim", owner: addr(ALICE), vault }, chain, chain.now)).message, "The pari has no result yet.");
  assert.equal((await pariTicket({ kind: "void", owner: addr(ALICE), vault }, chain, chain.now)).message, "The pari has not started: its stakes come back by refund.");
  assert.equal((await pariTicket({ kind: "launch", owner: addr(ALICE), vault }, chain, chain.now)).message, "Stakes are still open on this pari.");
  chain.now = T0 + 3_600;
  assert.equal((await pariTicket({ kind: "commit", owner: addr(BOB), vault, side: "no", amount: USDC(5) }, chain, chain.now)).message, "Stakes are closed on this pari.");
  assert.equal((await pariTicket({ kind: "launch", owner: addr(ALICE), vault }, chain, chain.now)).message, "This pari can no longer start: every stake comes back.", "one side only");
  assert.equal((await pariTicket({ kind: "resolve", owner: addr(JUDGE), vault, side: "yes" }, chain, chain.now)).message, "The pari has not started yet.");
  assert.equal((await pariTicket({ kind: "claim", owner: "not-a-wallet", vault }, chain, chain.now)).code, "VALIDATION_ERROR");
});

test("the program's refusals reach the person in their words", () => {
  const log = (code) => [`Program log: AnchorError occurred. Error Code: ${code}. Error Number: 6031.`];
  assert.deepEqual([pariRefusal(log("NotOnAllowlist"), "x").code, pariRefusal(log("NotOnAllowlist"), "x").message], ["FORBIDDEN", "This pari takes stakes from invited wallets only."]);
  assert.equal(pariRefusal(log("VaultAlreadyLaunched"), "x").code, "QUOTE_EXPIRED");
  assert.equal(pariRefusal(log("VoidTooEarly"), "x").message, "The judge still has time to name the result.");
  assert.equal(pariRefusal(log("MarketAlreadyResolved"), "x").code, "QUOTE_EXPIRED", "the market's own codes fall through to its words");
  const codes = new Set(IDL.errors.map((e) => e.name));
  for (const code of ["VaultAlreadyLaunched", "VaultNotLaunched", "CommitPhaseClosed", "CommitPhaseNotEnded", "CommitTooSmall", "VaultBelowMinTotal", "BetVaultInvalidOdds", "RefundNotAvailable", "NoCommitFunds", "NotOnAllowlist", "BetVaultNotSettled", "BetVaultAlreadySettled", "VoidTooEarly", "InvalidCommitDuration", "InvalidMarketDuration", "InvalidVoidGrace", "AllowlistTooLong", "InvalidLpBps"]) {
    assert.ok(codes.has(code), `${code} is one of the program's errors`);
  }
  assert.equal(judgeAddress({ RYNTRA_PARI_JUDGE: addr(JUDGE) }), addr(JUDGE));
  assert.equal(judgeAddress({ RYNTRA_PARI_JUDGE: "nope" }), null);
  assert.equal(judgeAddress({}), null);
});

/* ------------------------------------------------------------------ a lying chain */

test("a run that does anything but the ticket is refused: the stake elsewhere, a short payout, a position left open, the rent elsewhere", async () => {
  const lie = async (prepare, signer, request, tamper, at = null) => {
    const chain = setup();
    await prepare(chain);
    if (at !== null) chain.now = at;
    chain.tamper = tamper;
    const ticket = await pariTicket({ owner: addr(signer), ...request }, chain, chain.now);
    assert.equal(ticket.code, "ORDER_REFUSED", JSON.stringify(ticket));
    assert.match(ticket.message, /^The simulation disagrees with the ticket/);
    return ticket.message;
  };
  const vault = betVaultAddress(7n);
  const bank = vaultCollateralAddress(vault, USDC_MINT);
  const opened = async (chain) => {
    await act(chain, ALICE, priceOpen());
  };
  const staked = async (chain) => {
    await opened(chain);
    await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  };
  const launched = async (chain) => {
    await staked(chain);
    chain.now = T0 + 3_600;
    await act(chain, JUDGE, { kind: "launch", vault });
  };
  const settled = async (chain) => {
    await launched(chain);
    chain.now = T0 + 86_400;
    await act(chain, JUDGE, { kind: "resolve", vault, side: "no" });
  };
  const steal = (amount) => (state) => {
    state.tokens.get(bank).amount -= amount;
  };

  assert.match(await lie(async () => {}, ALICE, priceOpen(), (s) => s.tokens.set(bank, { ...s.tokens.get(bank), amount: 0n })), /bank does not take the stake/);
  assert.match(await lie(async () => {}, ALICE, priceOpen(), (s) => (s.vaults.get(vault).void_grace_secs = 300)), /grace is not the one asked for/);
  assert.match(await lie(async () => {}, ALICE, priceOpen(), (s) => (s.vaults.get(vault).market_end_ts += 61)), /could end after its deciding minute/);
  assert.match(await lie(async () => {}, ALICE, priceOpen(), (s) => s.lamports.set(addr(JUDGE), SOL(0.01) + 1)), /rent does not reach the judge/);
  assert.match(await lie(opened, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) }, steal(USDC(30))), /bank does not take the stake/);
  assert.match(await lie(staked, JUDGE, { kind: "launch", vault }, steal(1n), T0 + 3_600), /does not take the liquidity from the bank/);
  assert.match(await lie(launched, JUDGE, { kind: "resolve", vault, side: "no" }, (s) => (s.vaults.get(vault).winning_side = 1), T0 + 86_400), /does not settle on the side named/);
  assert.match(await lie(settled, BOB, { kind: "claim", vault }, (s) => (s.tokens.get(ata(USDC_MINT, addr(BOB))).amount -= 1n)), /pays out more than reaches the wallet/, "the vault counts a payout the wallet did not get");
  assert.match(await lie(settled, BOB, { kind: "claim", vault }, (s) => (s.vaults.get(vault).payout_pool -= 1n)), /payout does not reach the wallet as the program counts it/);
  assert.match(
    await lie(settled, BOB, { kind: "claim", vault }, (s) => s.positions.set(betPositionAddress(vault, addr(BOB)), { vault, owner: addr(BOB), yes_amount: 0n, no_amount: USDC(30), bump: 255 })),
    /position does not close/,
  );
  assert.match(await lie(settled, BOB, { kind: "claim", vault }, (s) => (s.vaults.get(vault).paid_out += 1n)), /pays out more than reaches the wallet/);
  assert.match(await lie(settled, BOB, { kind: "claim", vault }, (s) => (s.vaults.get(vault).claimed_stake = 0n)), /pays out more than reaches the wallet/);
});

/* ------------------------------------------------------------------ the signed bytes */

test("the signed bytes: the wallet's own signature over exactly the ticket, against the vault as it is now", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  await act(chain, ALICE, priceOpen());
  const ticket = (await pariTicket({ kind: "commit", owner: addr(BOB), vault, side: "no", amount: USDC(30) }, chain, chain.now)).value;
  const terms = ticket.terms;

  const byStranger = VersionedTransaction.deserialize(Buffer.from(ticket.transaction, "base64"));
  byStranger.signatures[0] = await signAsync(byStranger.message.serialize(), STRANGER.secretKey.slice(0, 32));
  assert.equal((await acceptPari(terms, Buffer.from(byStranger.serialize()).toString("base64"), chain, chain.now)).message, "signed:SIGNATURE", "another key's signature");
  const unsigned = Buffer.from(ticket.transaction, "base64").toString("base64");
  assert.equal((await acceptPari(terms, unsigned, chain, chain.now)).message, "signed:SIGNATURE");
  assert.equal((await acceptPari(terms, "AAAA", chain, chain.now)).message, "signed:UNREADABLE");

  const OTHER_HASH = "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM";
  const elsewhen = seal(addr(BOB), OTHER_HASH, budgetFor(ticket.units), planInstructions({ kind: "commit", owner: addr(BOB), vault: await chain.vault(vault), side: "no", amount: USDC(30) }));
  assert.equal((await acceptPari(terms, signedB64({ ...ticket, transaction: Buffer.from(elsewhen).toString("base64") }, BOB), chain, chain.now)).message, "signed:BLOCKHASH", "the same plan on another blockhash is another transaction");
  assert.equal((await acceptPari({ ...terms, blockhash: OTHER_HASH }, signedB64(ticket, BOB), chain, chain.now)).message, "signed:BLOCKHASH");
  const blind = Object.assign(Object.create(chain), { vault: async () => { throw new Error("no reads before the signature"); } });
  assert.equal((await acceptPari(terms, Buffer.from(byStranger.serialize()).toString("base64"), blind, chain.now)).message, "signed:SIGNATURE", "the signature is checked before anything is read of the chain");

  const more = seal(addr(BOB), BLOCKHASH, budgetFor(ticket.units), planInstructions({ kind: "commit", owner: addr(BOB), vault: await chain.vault(vault), side: "no", amount: USDC(31) }));
  const moreTicket = { ...ticket, transaction: Buffer.from(more).toString("base64") };
  assert.equal((await acceptPari(terms, signedB64(moreTicket, BOB), chain, chain.now)).message, "signed:TERMS", "the wallet's own signature over other bytes");

  const lighthouse = new TransactionInstruction({ programId: new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"), keys: [{ pubkey: BOB.publicKey, isSigner: false, isWritable: false }], data: Buffer.from("0604030053969c00000000000403000001000000000000000000", "hex") });
  const walletSigns = (add) => {
    const message = TransactionMessage.decompile(VersionedTransaction.deserialize(Buffer.from(ticket.transaction, "base64")).message);
    message.instructions.push(...add);
    const tx = new VersionedTransaction(message.compileToV0Message());
    tx.sign([BOB]);
    return Buffer.from(tx.serialize()).toString("base64");
  };
  assert.equal((await acceptPari(terms, walletSigns([lighthouse]), chain, chain.now)).ok, true, "the wallet's own read-only guard is its right");
  const drained = await acceptPari(terms, walletSigns([lighthouse, SystemProgram.transfer({ fromPubkey: BOB.publicKey, toPubkey: STRANGER.publicKey, lamports: 1 })]), chain, chain.now);
  assert.equal(drained.ok, false, "a guard does not carry a transfer past the check");

  chain.now = T0 + 3_600;
  assert.equal((await acceptPari(terms, signedB64(ticket, BOB), chain, chain.now)).code, "QUOTE_EXPIRED", "stakes closed since the ticket");
  chain.now = T0;
  chain.closed = true;
  assert.equal((await acceptPari(terms, signedB64(ticket, BOB), chain, chain.now)).code, "UNAVAILABLE");
  chain.closed = false;
  assert.equal((await acceptPari({ ...terms, vault: betVaultAddress(8n) }, signedB64(ticket, BOB), chain, chain.now)).code, "NOT_FOUND");

  const again = setup();
  const openTicket = (await pariTicket({ owner: addr(ALICE), ...priceOpen() }, again, again.now)).value;
  again.judgeKey = addr(CAROL);
  assert.equal((await acceptPari(openTicket.terms, signedB64(openTicket, ALICE), again, again.now)).message, "signed:TERMS", "the rent goes only to the judge Ryntra names now");
  again.judgeKey = addr(JUDGE);
  again.state.lamports.set(betVaultAddress(7n), 1);
  assert.equal((await acceptPari(openTicket.terms, signedB64(openTicket, ALICE), again, again.now)).code, "QUOTE_EXPIRED", "the vault's address was taken");
});

/* ------------------------------------------------------------------ the routes */

const json = (body) => new Request("https://ryntra.io/api/predictions/pari/action", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" } });
const ENV = { BETA_TOKEN_SECRET: "test-key" };

test("the request is read strictly", () => {
  const vault = betVaultAddress(7n);
  assert.deepEqual(pariRequestOf({ kind: "commit", owner: addr(BOB), vault, side: "no", amountRaw: "30000000" }), { kind: "commit", owner: addr(BOB), vault, side: "no", amount: USDC(30) });
  assert.equal(pariRequestOf({ kind: "commit", owner: addr(BOB), vault, side: "no", amountRaw: 30_000_000 }), null);
  assert.equal(pariRequestOf({ kind: "resolve", owner: addr(JUDGE), vault, side: "maybe" }), null);
  const open = pariRequestOf({
    kind: "open",
    owner: addr(ALICE),
    template: { type: "price", asset: "SOL", kind: "price_above", threshold: "75.00", at: T0 + 86_400 },
    side: "yes",
    amountRaw: "70000000",
    commitEnd: T0 + 3_600,
    allowlist: [addr(BOB), addr(BOB)],
  });
  assert.deepEqual(open.allowlist, [addr(BOB)]);
  assert.equal(open.resolver, null);
  assert.equal(open.launchBy, null);
  assert.equal(pariRequestOf({ ...open, amountRaw: "70000000", template: { type: "price", asset: "SOL", kind: "price_above", threshold: "75.00", at: T0 + 86_400 }, resolver: "nope" }), null);
  assert.equal(pariRequestOf({ kind: "open", owner: addr(ALICE), template: { type: "event", question: "x", marketEnd: T0 }, side: "yes", amountRaw: "1000000", commitEnd: T0, lpBps: 10_001 }), null);
  assert.equal(pariRequestOf({ kind: "swap", owner: addr(ALICE) }), null);
});

test("the ticket route seals what it built; the send route sends the signed bytes once", async () => {
  const chain = setup();
  const deps = {
    env: ENV,
    allowed: () => true,
    ticket: (request) => pariTicket(request, chain, chain.now),
    accept: (terms, signed) => acceptPari(terms, signed, chain, chain.now),
    send: (wire) => chain.send(wire),
    spent: spentSeals(),
    now: () => 1_000_000,
  };
  const body = { kind: "open", owner: addr(ALICE), template: { type: "price", asset: "SOL", kind: "price_above", threshold: "75.00", at: T0 + 86_400 }, side: "yes", amountRaw: "70000000", commitEnd: T0 + 3_600 };
  const answer = await pariTicketAnswer(json(body), deps);
  assert.equal(answer.status, 200);
  const { ticket, seal: sealed, at, signableMs } = await answer.json();
  assert.equal(at, 1_000_000);
  assert.equal(signableMs, 45_000);
  assert.equal(ticket.kind, "open");

  assert.equal((await pariTicketAnswer(json({ kind: "open" }), deps)).status, 400);
  assert.equal((await pariTicketAnswer(json(body), { ...deps, allowed: () => false })).status, 429);
  assert.equal((await pariTicketAnswer(json(body), { ...deps, env: { ...ENV, RYNTRA_PMAMM: "closed" } })).status, 503);
  assert.equal((await pariTicketAnswer(json(body), { ...deps, env: {} })).status, 503, "no key, no seal, no ticket");

  const signed = signedB64(ticket, ALICE);
  const aged = await pariSendAnswer(json({ seal: sealed, signed }), { ...deps, now: () => 1_000_000 + 45_001 });
  assert.equal((await aged.json()).error.code, "QUOTE_EXPIRED");
  const forged = await pariSendAnswer(json({ seal: `${sealed}x`, signed }), deps);
  assert.equal((await forged.json()).error.reason, "signed:SEAL");
  const sent = await pariSendAnswer(json({ seal: sealed, signed }), deps);
  assert.equal(sent.status, 200);
  const { signature } = await sent.json();
  assert.equal(signature, base58(VersionedTransaction.deserialize(Buffer.from(signed, "base64")).signatures[0]));
  assert.equal(chain.sent.length, 1);
  assert.ok(await chain.vault(betVaultAddress(7n)));

  const twice = await pariSendAnswer(json({ seal: sealed, signed }), deps);
  assert.deepEqual(await twice.json(), { signature, unclear: true }, "a seal sent once: the same bytes are answered by their signature");
  assert.equal(chain.sent.length, 1, "and never sent again");
  const resigned = (() => {
    const message = TransactionMessage.decompile(VersionedTransaction.deserialize(Buffer.from(ticket.transaction, "base64")).message);
    message.instructions.push(new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from("again") }));
    const tx = new VersionedTransaction(message.compileToV0Message());
    tx.sign([ALICE]);
    return Buffer.from(tx.serialize()).toString("base64");
  })();
  assert.equal((await (await pariSendAnswer(json({ seal: sealed, signed: resigned }), deps)).json()).error.reason, "signed:SPENT", "other bytes under a spent seal");

  const fresh = () => ({ ...deps, spent: spentSeals(), accept: async () => ({ ok: true, value: { wire: new Uint8Array(1), signature: "sig" } }) });
  const unclear = await pariSendAnswer(json({ seal: sealed, signed }), { ...fresh(), send: async () => { throw new Error("socket hang up"); } });
  assert.deepEqual(await unclear.json(), { signature: "sig", unclear: true }, "no clear answer — read by the signature, never sent again");
  const refusedDeps = { ...fresh(), send: async () => { throw new Error("Transaction simulation failed: insufficient funds"); } };
  const refused = await pariSendAnswer(json({ seal: sealed, signed }), refusedDeps);
  assert.equal((await refused.json()).error.reason, "balance");
  assert.equal(refusedDeps.spent.get(sealed.slice(sealed.lastIndexOf(".") + 1), 1_000_000), null, "a send the network refused outright carried nothing: the seal may go again");

  assert.equal(pariOpen("open", { RYNTRA_PREDICTIONS: "closed" }), false);
  assert.equal(pariOpen("commit", { RYNTRA_PMAMM: "closed" }), false);
  for (const kind of ["launch", "resolve", "claim", "refund", "void"]) assert.equal(pariOpen(kind, { RYNTRA_PREDICTIONS: "closed", RYNTRA_PMAMM: "closed" }), true, `${kind} is a way out`);

  const spent = { consume: () => ({ allowed: false }) };
  for (const kind of ["launch", "resolve", "claim", "refund", "void"]) assert.equal(pariAllowed(json({}), kind, addr(BOB), spent), true, `no counter holds ${kind}`);
  for (const kind of ["open", "commit"]) assert.equal(pariAllowed(json({}), kind, addr(BOB), spent), false, `the counter holds ${kind}`);
});

test("a way out asked again within seconds gets the same ready ticket — a refusal is asked afresh", async () => {
  const owner = addr(keypair(91));
  const vault = betVaultAddress(7n);
  const chain = setup();
  const ready = await pariTicket(pariRequestOf({ kind: "open", owner: addr(ALICE), template: { type: "price", asset: "SOL", kind: "price_above", threshold: "75.00", at: T0 + 86_400 }, side: "yes", amountRaw: "70000000", commitEnd: T0 + 3_600 }), chain, chain.now);
  assert.equal(ready.ok, true);

  let runs = 0;
  let answer = { ok: false, code: "ORDER_REFUSED", message: "This wallet has no stake in this pari." };
  const deps = { env: ENV, allowed: () => true, now: () => 1_000_000, shared: exitShare(), ticket: async () => (runs += 1, answer) };
  const ask = (kind = "claim") => pariTicketAnswer(json({ kind, owner, vault }), deps);
  const first = await ask();
  assert.equal((await first.json()).error.reason, "This wallet has no stake in this pari.");
  assert.equal((await ask()).status, first.status);
  assert.equal(runs, 2, "a refusal is not kept: the moment it waited for may be the next ask");

  answer = ready;
  const one = await ask();
  assert.equal(one.status, 200);
  const two = await ask();
  assert.equal(two.status, 200);
  assert.equal(runs, 3, "a ready ticket is shared: one run for both asks");
  const [a, b] = [await one.json(), await two.json()];
  assert.equal(a.ticket.transaction, b.ticket.transaction, "the same bytes");
  await ask("refund");
  assert.equal(runs, 4, "another way out is another ticket");
});

test("what a creation wrote is kept for good; an untold young vault is read again within seconds, an old one in ten minutes", async () => {
  const T = 5_000_000;
  let reads = 0;
  const kept = forGood();
  const asking = (answer) => async () => (reads += 1, typeof answer === "function" ? answer() : answer);

  /* A vault made moments ago whose history does not tell yet: asked again after seconds, not minutes. */
  assert.equal(await kept("young", asking({ value: null, againMs: UNTOLD_YOUNG_MS }), T), null);
  assert.equal(await kept("young", asking({ value: null, againMs: UNTOLD_YOUNG_MS }), T + UNTOLD_YOUNG_MS - 1), null);
  assert.equal(reads, 1, "within its seconds the same answer");
  assert.equal(await kept("young", asking({ value: "told", againMs: UNTOLD_YOUNG_MS }), T + UNTOLD_YOUNG_MS), "told");
  assert.equal(reads, 2, "read again once its seconds pass — and now it tells");
  assert.equal(await kept("young", asking({ value: null, againMs: UNTOLD_OLD_MS }), T + 365 * 86_400_000), "told");
  assert.equal(reads, 2, "what was told is never read again");

  /* An old vault whose history does not tell: kept ten minutes. */
  assert.equal(await kept("old", asking({ value: null, againMs: UNTOLD_OLD_MS }), T), null);
  assert.equal(await kept("old", asking({ value: "late", againMs: UNTOLD_OLD_MS }), T + UNTOLD_OLD_MS - 1), null);
  assert.equal(reads, 3);
  assert.equal(await kept("old", asking({ value: "late", againMs: UNTOLD_OLD_MS }), T + UNTOLD_OLD_MS), "late");
  assert.equal(reads, 4);

  /* The network did not answer: half a minute. */
  assert.equal(await kept("down", asking(() => { throw new Error("rpc"); }), T), null);
  assert.equal(await kept("down", asking({ value: "up", againMs: UNTOLD_OLD_MS }), T + UNTOLD_DOWN_MS - 1), null);
  assert.equal(await kept("down", asking({ value: "up", againMs: UNTOLD_OLD_MS }), T + UNTOLD_DOWN_MS), "up");
  assert.equal(reads, 6);

  /* An answer whose keep says 0 is not kept at all; the same question in flight is asked once. */
  let runs = 0;
  const some = keep((value) => (value === "keep" ? 1_000 : 0), 10);
  await some("k", async () => (runs += 1, "drop"), T);
  await some("k", async () => (runs += 1, "keep"), T);
  await some("k", async () => (runs += 1, "keep"), T + 999);
  assert.equal(runs, 2);
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const both = [some("f", async () => (runs += 1, await slow, "keep"), T), some("f", async () => (runs += 1, "keep"), T)];
  release();
  assert.deepEqual(await Promise.all(both), ["keep", "keep"]);
  assert.equal(runs, 3, "one flight for both");
});

test("the list and one pari: the contract's shape, the wallet's own part, a public cache only without a wallet", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  await act(chain, ALICE, priceOpen());
  await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  const rule = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.00", at: T0 + 86_400 });
  const origin = { rule, ruleHash: ruleHash(rule), launchRent: { paidBy: addr(ALICE), lamports: BigInt(LAUNCH_PREPAY_LAMPORTS) } };
  const reads = {
    vaults: async () => [await chain.vault(vault)],
    vault: (a) => chain.vault(a),
    markets: async () => [],
    market: (a) => chain.market(a),
    position: (v, o) => chain.position(v, o),
    positionsOf: async (o) => [await chain.position(vault, o)].filter(Boolean),
    origin: async (v) => (v.address === vault ? origin : NO_ORIGIN),
    mint: (m) => chain.mint(m),
    judge: () => addr(JUDGE),
    now: () => chain.now,
  };
  const list = await pariList(addr(BOB), reads);
  assert.equal(list.ok, true);
  assert.equal(list.value.next, null);
  const [view] = list.value.pari;
  assert.equal(view.vault, vault);
  assert.equal(view.state, "collecting");
  assert.equal(view.judge, "ryntra");
  assert.equal(view.name, ruleName(rule));
  assert.deepEqual(view.rule, rule);
  assert.deepEqual(view.mine, { yes: "0", no: "30000000", payout: null, can: ["commit"] });
  assert.equal(view.decidesAt, T0 + 86_400);
  assert.deepEqual(view.launchRent, { paidBy: addr(ALICE), lamports: String(LAUNCH_PREPAY_LAMPORTS), due: "launch", spent: null, withJudge: String(LAUNCH_PREPAY_LAMPORTS) });

  const deps = { env: ENV, walletRead: () => true, list: (w, _given, after, mine) => pariList(w, reads, after, mine), one: (a, w) => pariOne(a, w, reads) };
  const get = (path) => new Request(`https://ryntra.io/api/predictions/pari${path}`);
  const listed = await pariListAnswer(get(""), deps);
  assert.match(listed.headers.get("cache-control") ?? "", /public/);
  const body = await listed.json();
  assert.deepEqual(Object.keys(body), ["pari", "next"]);
  assert.equal(body.pari[0].mine, null);
  const mine = await pariListAnswer(get(`?wallet=${addr(BOB)}`), deps);
  assert.doesNotMatch(mine.headers.get("cache-control") ?? "", /public/);
  assert.equal((await mine.json()).pari[0].mine.no, "30000000");
  assert.equal((await pariListAnswer(get("?wallet=nope"), deps)).status, 400);
  assert.equal((await pariListAnswer(get("?after=nope"), deps)).status, 400);

  /* «Mine»: only the wallet's own — staked in, created or judged —, and never a public page in its place. */
  assert.equal((await (await pariListAnswer(get(`?wallet=${addr(BOB)}&mine=1`), deps)).json()).pari.length, 1, "Bob staked in it");
  assert.equal((await (await pariListAnswer(get(`?wallet=${addr(ALICE)}&mine=1`), deps)).json()).pari.length, 1, "Alice created it");
  assert.equal((await (await pariListAnswer(get(`?wallet=${addr(CAROL)}&mine=1`), deps)).json()).pari.length, 0, "Carol has nothing in it");
  assert.equal((await pariListAnswer(get("?mine=1"), deps)).status, 400, "«mine» needs a wallet");
  assert.equal((await pariListAnswer(get(`?wallet=${addr(BOB)}&mine=1`), { ...deps, walletRead: () => false })).status, 429, "past the count: not read, said so");

  /* Past the generous count of wallet reads from one address: the same public page, without the wallet's marks. */
  const asked = [];
  const busy = await pariListAnswer(get(`?wallet=${addr(BOB)}`), { ...deps, walletRead: () => false, list: (w, given, after) => (asked.push(w), deps.list(w, given, after)) });
  assert.equal(busy.status, 200, "never a refusal");
  assert.match(busy.headers.get("cache-control") ?? "", /public/);
  assert.equal((await busy.json()).pari[0].mine, null);
  assert.deepEqual(asked, [null], "the wallet's positions are not read at all");
  const counter = new Map();
  const limiter = { consume: (key) => { counter.set(key, (counter.get(key) ?? 0) + 1); return { allowed: counter.get(key) <= PARI_WALLET_READS_A_MINUTE }; } };
  const from = (ip) => new Request("https://ryntra.io/api/predictions/pari", { headers: { "x-forwarded-for": ip } });
  for (let i = 0; i < PARI_WALLET_READS_A_MINUTE; i += 1) assert.equal(pariWalletRead(from("203.0.113.7"), limiter), true);
  assert.equal(pariWalletRead(from("203.0.113.7"), limiter), false, "one address past the count");
  assert.equal(pariWalletRead(from("203.0.113.8"), limiter), true, "another address reads on");

  const one = await pariOneAnswer(get(`/${vault}?wallet=${addr(ALICE)}`), vault, deps);
  assert.equal((await one.json()).mine.yes, "70000000");
  assert.equal((await pariOneAnswer(get("/nope"), "nope", deps)).status, 400);
  assert.equal((await pariOneAnswer(get(`/${betVaultAddress(8n)}`), betVaultAddress(8n), deps)).status, 404);
  const down = await pariListAnswer(get(""), { ...deps, list: () => pariList(null, { ...reads, vaults: async () => { throw new Error("rpc"); } }) });
  assert.equal(down.status, 503);
});

/* ------------------------------------------------------------------ a busy pari, a gift to the bank, the deciding minute */

test("two winners: the first claim is floored, the last takes what is left — and a claim landing between the read and the run changes nothing", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  const bank = vaultCollateralAddress(vault, USDC_MINT);
  await act(chain, ALICE, priceOpen());
  await act(chain, CAROL, { kind: "commit", vault, side: "yes", amount: USDC(20) });
  await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  chain.now = T0 + 3_600;
  await act(chain, JUDGE, { kind: "launch", vault });
  chain.now = T0 + 86_400;
  await act(chain, JUDGE, { kind: "resolve", vault, side: "yes" });
  const pool = (await chain.vault(vault)).payoutPool;
  assert.equal(pool, USDC(120));
  const carolWire = await signedWire(chain, CAROL, { kind: "claim", vault });
  chain.between = () => chain.send(carolWire);
  const alice = await act(chain, ALICE, { kind: "claim", vault });
  const carolGot = (pool * USDC(20)) / USDC(90);
  assert.equal(carolGot, 26_666_666n, "the first winner's share, floored");
  assert.equal(chain.usdc(addr(CAROL)), USDC(30) + carolGot);
  assert.equal(alice.changes.collateral, String(pool - carolGot), "the last winner takes the rest: 93.333334");
  assert.equal((await chain.balances([bank]))[0], 0n, "the bank is empty to the unit");
  assert.equal(chain.sent.length, 7);
});

test("a stake landing between the read and the run is someone else's: the ticket still holds, and still counts the wallet's own to the unit", async () => {
  const chain = setup();
  const vault = betVaultAddress(7n);
  await act(chain, ALICE, priceOpen());
  const carolWire = await signedWire(chain, CAROL, { kind: "commit", vault, side: "no", amount: USDC(20) });
  chain.between = () => chain.send(carolWire);
  const bob = await act(chain, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  assert.equal(bob.changes.collateral, String(-USDC(30)));
  assert.equal(bob.changes.bank, String(USDC(120)));
  assert.equal(bob.facts.noTotal, String(USDC(50)));
});

test("a unit someone sends to the bank stops nothing: the launch takes its liquidity, the winners get the unit, a void shares it, a refund leaves it", async () => {
  const gift = (chain, vault) => (chain.state.tokens.get(vaultCollateralAddress(vault, USDC_MINT)).amount += 1n);
  const vault = betVaultAddress(7n);
  const bankOf = async (chain) => (await chain.balances([vaultCollateralAddress(vault, USDC_MINT)]))[0];

  const won = setup();
  await act(won, ALICE, priceOpen());
  await act(won, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  gift(won, vault);
  won.now = T0 + 3_600;
  const launch = await act(won, JUDGE, { kind: "launch", vault });
  assert.equal(launch.facts.liquidity, String(USDC(50)));
  assert.equal(launch.changes.bank, String(USDC(50) + 1n), "the gift stays in the bank");
  won.now = T0 + 86_400;
  await act(won, JUDGE, { kind: "resolve", vault, side: "no" });
  const bob = await act(won, BOB, { kind: "claim", vault });
  assert.equal(bob.changes.collateral, String(USDC(100) + 1n), "the winner gets the gift");
  assert.equal(await bankOf(won), 0n);

  const voided = setup();
  await act(voided, ALICE, priceOpen());
  await act(voided, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  gift(voided, vault);
  voided.now = T0 + 3_600;
  await act(voided, JUDGE, { kind: "launch", vault });
  const v = await voided.vault(vault);
  voided.now = v.marketEndTs + v.voidGraceSecs;
  const bobVoid = await act(voided, BOB, { kind: "void", vault });
  assert.equal(bobVoid.changes.collateral, String(USDC(30)), "30 % of 100.000001, floored");
  const aliceVoid = await act(voided, ALICE, { kind: "claim", vault });
  assert.equal(aliceVoid.changes.collateral, String(USDC(70) + 1n), "the last takes the rest, the gift with it");
  assert.equal(await bankOf(voided), 0n);

  const stuck = setup();
  await act(stuck, ALICE, priceOpen({ minTotal: USDC(200) }));
  await act(stuck, BOB, { kind: "commit", vault, side: "no", amount: USDC(30) });
  gift(stuck, vault);
  stuck.now = T0 + 3_600;
  assert.equal((await act(stuck, BOB, { kind: "refund", vault })).changes.collateral, String(USDC(30)));
  assert.equal((await act(stuck, ALICE, { kind: "refund", vault })).changes.collateral, String(USDC(70)));
  assert.equal(await bankOf(stuck), 1n, "a refund pays the stake 1:1: the gift stays in the bank");
});

test("a grace of 0 is the program's own seven days, and the bytes say so", async () => {
  const chain = setup();
  const open = await act(chain, ALICE, priceOpen({ voidGraceSeconds: 0 }));
  assert.equal(open.terms.voidGraceSeconds, DEFAULT_VOID_GRACE_SECONDS);
  assert.equal(open.facts.voidGraceSeconds, DEFAULT_VOID_GRACE_SECONDS);
  const message = VersionedTransaction.deserialize(Buffer.from(open.transaction, "base64")).message;
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  const init = message.compiledInstructions.map((ix) => (keys[ix.programIdIndex] === PM_AMM_PROGRAM_ID ? readInitializeBetVault(Uint8Array.from(ix.data)) : null)).find(Boolean);
  assert.equal(init.voidGraceSeconds, DEFAULT_VOID_GRACE_SECONDS, "no 0 in the bytes");
  assert.equal((await chain.vault(betVaultAddress(7n))).voidGraceSecs, DEFAULT_VOID_GRACE_SECONDS);
});

test("Ryntra's judge reads written rules only: no event with it, no launch's rent for an event, and a ticker Phoenix does not quote is said in one line", async () => {
  const chain = setup();
  const event = (over) => pariTicket({ owner: addr(ALICE), kind: "open", template: { type: "event", question: "Will it rain?", marketEnd: T0 + 7_200 }, side: "yes", amount: USDC(5), commitEnd: T0 + 600, collateral: null, resolver: null, launchBy: null, minTotal: null, lpBps: null, allowlist: [], voidGraceSeconds: null, ...over }, chain, chain.now);
  const readsRules = "Ryntra's judge reads written rules only: judge your own event yourself, or name another wallet.";
  assert.equal((await event({ resolver: addr(JUDGE) })).message, readsRules);
  assert.equal((await event({ resolver: addr(JUDGE), launchBy: "ryntra" })).message, readsRules);
  assert.equal((await event({ launchBy: "ryntra" })).message, "Ryntra launches only a pari Ryntra's judge decides.");
  assert.equal((await event({ resolver: addr(CAROL) })).ok, true, "another wallet judges an event");

  const doge = { type: "price", asset: "DOGE", kind: "price_above", threshold: "0.20", at: T0 + 86_400 };
  const ask = (over) => pariTicket({ owner: addr(ALICE), ...priceOpen(over) }, chain, chain.now);
  assert.equal((await ask({ template: doge })).ok, true, "Phoenix cannot be asked: nothing is refused");
  chain.quoted = new Set(["SOL", "JUP"]);
  assert.equal((await ask({ template: doge })).message, "Phoenix has no DOGE price for Ryntra's judge to read: pick a coin Phoenix lists, or judge it yourself.");
  const own = await ask({ template: doge, resolver: addr(CAROL) });
  assert.equal(own.ok, true, "with its own judge, any ticker opens");
  assert.equal(own.value.facts.priced, false, "and the ticket says Phoenix has no price for it");
  assert.equal((await ask({})).value.facts.priced, true);
});

test("the deciding minute holds wherever the opening lands: the market ends by it, and the send takes bytes only while they still can", async () => {
  const at = T0 + 86_400;
  assert.ok(END_BEFORE_MINUTE_SECONDS - LANDING_SECONDS > 45, "the seal's 45 s always run out first");
  for (const sentAfter of [1, 45, END_BEFORE_MINUTE_SECONDS - LANDING_SECONDS]) {
    for (const landing of [0, LANDING_SECONDS]) {
      const chain = setup();
      const ticket = (await pariTicket({ owner: addr(ALICE), ...priceOpen() }, chain, T0)).value;
      const accepted = await acceptPari(JSON.parse(JSON.stringify(ticket.terms)), signedB64(ticket, ALICE), chain, T0 + sentAfter);
      const memo = ticket.facts.memo;
      assert.equal(accepted.ok, true, `sent ${sentAfter} s after the ticket`);
      chain.now = T0 + sentAfter + landing;
      await chain.send(accepted.value.wire);
      const made = await chain.vault(betVaultAddress(7n));
      assert.ok(made.marketEndTs <= at, `sent at +${sentAfter} s, landed ${landing} s later: the market ends by the minute`);
      const read = ruleOnChain(made.name, memo, made.marketEndTs).rule;
      assert.equal(read?.at, at, "the judge takes the minute from the rule the chain holds (name and memo), wherever the landing fell");
      assert.ok(judgeReads(read, made.marketEndTs));
    }
  }
  const late = setup();
  const ticket = (await pariTicket({ owner: addr(ALICE), ...priceOpen() }, late, T0)).value;
  const refused = await acceptPari(JSON.parse(JSON.stringify(ticket.terms)), signedB64(ticket, ALICE), late, T0 + END_BEFORE_MINUTE_SECONDS - LANDING_SECONDS + 1);
  assert.equal(refused.code, "QUOTE_EXPIRED", "a second past it the bytes could land after the minute");
  const event = setup();
  const eventTicket = (await pariTicket({ owner: addr(ALICE), kind: "open", template: { type: "event", question: "Will it rain?", marketEnd: T0 + 7_200 }, side: "yes", amount: USDC(5), commitEnd: T0 + 600, collateral: null, resolver: null, launchBy: null, minTotal: null, lpBps: null, allowlist: [], voidGraceSeconds: null }, event, T0)).value;
  assert.equal(eventTicket.terms.decidesAt, null);
  assert.equal((await acceptPari(JSON.parse(JSON.stringify(eventTicket.terms)), signedB64(eventTicket, ALICE), event, T0 + 200)).ok, true, "an event has no deciding minute to keep");
});

test("the list: staked and running first, the USDC bank largest first, empty vaults last — fifty a page, and the cursor reads on", async () => {
  const row = (id, over = {}) =>
    decoded(betVaultAddress(BigInt(id)), {
      authority: addr(ALICE),
      resolver: addr(ALICE),
      vault_id: BigInt(id),
      collateral_mint: USDC_MINT,
      name: [...Buffer.from(`Will ${id} happen?`, "utf8")],
      commit_end_ts: T0 + 3_600,
      market_end_ts: T0 + 7_200,
      yes_total: 0n,
      no_total: 0n,
      commit_count: 0,
      min_total: 1_000_000n,
      lp_bps: 5_000,
      allowlist_len: 0,
      allowlist: [],
      market: NO_KEY,
      void_grace_secs: 7_200,
      bump: 255,
      ...over,
    });
  const JUNK = addr(keypair(92));
  const real = [5, 50, 20, 1].map((n, i) => row(100 + i, { yes_total: USDC(n), no_total: USDC(n), commit_count: 2 }));
  const junk = row(200, { collateral_mint: JUNK, yes_total: 10n ** 18n, no_total: 10n ** 18n, commit_count: 2 });
  const over = row(300, { yes_total: USDC(500), no_total: USDC(500), commit_count: 2, launched: true, market: marketAddress(9n), settled: true, winning_side: 1 });
  const judged = row(400, { resolver: addr(JUDGE), yes_total: USDC(2), no_total: USDC(1), commit_count: 2, launched: true, market: marketAddress(10n), price_bps: 6_666 });
  /* Fifty-five empty vaults, collecting later than all of the above: under the order of the latest collection they would fill a page. */
  const empty = Array.from({ length: 55 }, (_, i) => row(1_000 + i, { commit_end_ts: T0 + 90_000 + i, market_end_ts: T0 + 190_000 }));
  const all = [...empty, over, junk, ...real, judged];
  let originReads = 0;
  const rent = { rule: null, ruleHash: null, launchRent: { paidBy: addr(ALICE), lamports: 35_682_160n } };
  const reads = {
    vaults: async () => all,
    markets: async () => [],
    positionsOf: async () => [],
    origin: async (v) => (originReads++, v.address === judged.address ? rent : NO_ORIGIN),
    launch: async (v) => (v.address === judged.address ? { by: addr(JUDGE), spentLamports: 35_428_846n } : null),
    mint: async () => ({ decimals: 6, supply: 10n ** 20n }),
    judge: () => addr(JUDGE),
    now: () => T0,
  };
  const first = await pariList(null, reads);
  assert.equal(first.value.pari.length, PARI_PAGE);
  assert.equal(originReads, PARI_PAGE, "only the page's own creations are read");
  const order = first.value.pari.map((v) => v.vault);
  assert.deepEqual(order.slice(0, 6), [real[1], real[2], real[0], judged, real[3], junk].map((v) => v.address), "running: the USDC bank largest first; a bank in another coin weighs nothing");
  assert.equal(order[6], over.address, "then what is over");
  assert.ok(first.value.next, "there is more");
  const second = await pariList(null, reads, readCursor(first.value.next));
  assert.equal(second.value.next, null);
  const seen = [...order, ...second.value.pari.map((v) => v.vault)];
  assert.equal(new Set(seen).size, all.length, "every vault once, across the pages");
  assert.ok(second.value.pari.every((v) => v.yesTotal === "0"), "the empty vaults come last");

  const mine = first.value.pari.find((v) => v.vault === judged.address);
  assert.deepEqual(mine.launchRent, { paidBy: addr(ALICE), lamports: "35682160", due: "back", spent: "35428846", withJudge: "253314" }, "the judge launched: what it holds of the creator's rent is what the launch left");
  assert.equal(mine.judge, "other", "the judge's address without a rule it reads is not Ryntra's pari");

  const place = placeOf(real[1], "collecting");
  assert.deepEqual(readCursor(cursorOf(place)), place);
  assert.equal(readCursor("bm9wZQ"), null);
  assert.ok(comparePlaces(placeOf(real[1], "collecting"), placeOf(real[0], "collecting")) < 0);
});

test("the judge's answer: a screen offers Ryntra's judge only while one is set up", async () => {
  const on = pariJudgeAnswer({ RYNTRA_PARI_JUDGE: addr(JUDGE) });
  assert.deepEqual(await on.json(), { ryntra: true });
  assert.match(on.headers.get("cdn-cache-control") ?? "", /s-maxage=30/);
  assert.deepEqual(await pariJudgeAnswer({ RYNTRA_PARI_JUDGE: "nope" }).json(), { ryntra: false });
  assert.equal(await pariJudgeAnswer({}).json().then((j) => j.ryntra), false);
});

test("graduated_by creator bet opens with verified DBC curve, recovers rule on chain, refuses already-graduated or non-DBC coins", async () => {
  const mint = addr(keypair(81));
  const curve = addr(keypair(82));
  const wrongCurve = addr(keypair(83));
  const at = T0 + 3 * 86_400;

  /* Request parsing: graduated template strictly validated (including optional launchTx); no coin-price template exists. */
  const launchTx = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  const parsed = pariRequestOf({
    kind: "open",
    owner: addr(ALICE),
    template: { type: "graduated", asset: "KITE", mint, launchTx, at },
    side: "yes",
    amountRaw: "10000000",
    commitEnd: T0 + 3_600,
  });
  assert.deepEqual(parsed.template, { type: "graduated", asset: "KITE", mint, launchTx, at });
  assert.equal(pariRequestOf({ kind: "open", owner: addr(ALICE), template: { type: "graduated", asset: "KITE", mint, launchTx: "bad!", at }, side: "yes", amountRaw: "10000000", commitEnd: T0 + 3_600 }), null);
  assert.equal(pariRequestOf({ kind: "open", owner: addr(ALICE), template: { type: "graduated", asset: "KITE", mint: "bad!", at }, side: "yes", amountRaw: "10000000", commitEnd: T0 + 3_600 }), null);
  assert.equal(pariRequestOf({ kind: "open", owner: addr(ALICE), template: { type: "graduated", asset: "KITE", mint, curve: "bad!", at }, side: "yes", amountRaw: "10000000", commitEnd: T0 + 3_600 }), null);
  assert.equal(pariRequestOf({ kind: "open", owner: addr(ALICE), template: { type: "coin_price", asset: "KITE", mint, at }, side: "yes", amountRaw: "10000000", commitEnd: T0 + 3_600 }), null);

  const chain = setup();
  const gradOpen = (over = {}) => ({
    kind: "open",
    template: { type: "graduated", asset: "KITE", mint, at },
    side: "yes",
    amount: USDC(10),
    commitEnd: T0 + 3_600,
    collateral: null,
    resolver: null,
    launchBy: null,
    minTotal: null,
    lpBps: null,
    allowlist: [],
    voidGraceSeconds: null,
    ...over,
  });

  /* Refuses non-DBC coin, RPC down, already-migrated, finished curve, mismatched hint, non-minute deadline. */
  assert.equal((await pariTicket({ owner: addr(ALICE), ...gradOpen() }, chain, chain.now)).code, "VALIDATION_ERROR");
  chain.curves.set(mint, "down");
  assert.equal((await pariTicket({ owner: addr(ALICE), ...gradOpen() }, chain, chain.now)).code, "PROVIDER_UNAVAILABLE");
  chain.curves.set(mint, { curve, baseMint: mint, migrated: true, finished: true });
  assert.match((await pariTicket({ owner: addr(ALICE), ...gradOpen() }, chain, chain.now)).message, /already graduated/);
  chain.curves.set(mint, { curve, baseMint: mint, migrated: false, finished: true });
  assert.match((await pariTicket({ owner: addr(ALICE), ...gradOpen() }, chain, chain.now)).message, /already graduated/);
  chain.curves.set(mint, { curve, baseMint: mint, migrated: false, finished: false });
  assert.equal((await pariTicket({ owner: addr(ALICE), ...gradOpen({ template: { type: "graduated", asset: "KITE", mint, curve: wrongCurve, at } }) }, chain, chain.now)).code, "VALIDATION_ERROR");
  assert.equal((await pariTicket({ owner: addr(ALICE), ...gradOpen({ template: { type: "graduated", asset: "KITE", mint, at: at + 30 } }) }, chain, chain.now)).code, "VALIDATION_ERROR");

  /* Happy path: opens with Ryntra judge + prepaid rent, writes full memo, recovers rule from chain tx alone. */
  const open = await act(chain, ALICE, gradOpen());
  const rule = graduatedRule({ asset: "KITE", mint, curve, at });
  assert.equal(open.facts.resolver, addr(JUDGE));
  assert.equal(open.facts.launchBy, "ryntra");
  assert.equal(open.facts.name, ruleName(rule));
  assert.equal(open.facts.memo, pariMemo(ruleHash(rule), { mint, curve }));
  assert.equal(open.facts.priced, null, "graduation bets do not query Phoenix");
  assert.equal(open.facts.decidesAt, at);
  assert.deepEqual(readRule(JSON.parse(open.facts.rule)), rule);

  /* Trustless recovery from creation message alone via originIn + judgeOf === "ryntra", even with a prepended stranger memo. */
  const vault = await chain.vault(open.vault);
  const msg = VersionedTransaction.deserialize(chain.sent[0]).message;
  const staticKeys = msg.staticAccountKeys.map((k) => k.toBase58());
  const origin = originIn({ keys: staticKeys, instructions: msg.compiledInstructions }, vault);
  assert.deepEqual(origin.rule, rule);
  assert.equal(origin.ruleHash, ruleHash(rule));
  assert.equal(origin.launchRent.paidBy, addr(ALICE));
  assert.equal(origin.launchRent.lamports, BigInt(LAUNCH_PREPAY_LAMPORTS));
  assert.equal(judgeOf(vault, addr(JUDGE), origin), "ryntra");
  const memoProgramIdx = staticKeys.indexOf("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
  const prefixed = originIn(
    {
      keys: staticKeys,
      instructions: [{ programIdIndex: memoProgramIdx, accountKeyIndexes: [], data: new TextEncoder().encode("stranger-memo") }, ...msg.compiledInstructions],
    },
    vault,
  );
  assert.deepEqual(prefixed.rule, rule);

  /* Second wallet bets No, judge launches, judge resolves Yes, creator claims entire bank. */
  await act(chain, BOB, { kind: "commit", vault: open.vault, side: "no", amount: USDC(20) });
  chain.now = T0 + 3_600;
  await act(chain, JUDGE, { kind: "launch", vault: open.vault });
  chain.now = at;
  await act(chain, JUDGE, { kind: "resolve", vault: open.vault, side: "yes" });
  const claim = await act(chain, ALICE, { kind: "claim", vault: open.vault });
  assert.equal(claim.changes.collateral, String(USDC(30)));
});
