/**
 * The byte check of a Jupiter prediction transaction, before any wallet sees it.
 *
 * Jupiter's bytes are untrusted until read here, and so is everything else its answer says: the check takes only the
 * bytes, and holds them to what the person asked — the wallet, the market, the side, the amount and the price bound.
 * Every account of the order is worked out here from those, or — the holding a sell is of — read by the server itself
 * for that wallet; none is taken from the answer. A transaction passes only when it does exactly what the person asked:
 *
 * - a v0 transaction whose fee payer is the person; the person signs, and besides the person only Jupiter's
 *   co-signer, read-only (an order) or nobody (a claim);
 * - at its top level only the compute budget (its priority under Ryntra's ceiling), an idempotent token account of the
 *   person's own, opened and paid by the person, and one instruction of Jupiter's prediction program, named by a key
 *   of the message itself (a lookup table never brings a program in);
 * - an order (`CreateOrder2`): the person twice as the owner and payer, Jupiter's vault; the market the person chose
 *   — its hash, written in the instruction, is the one that market's id gives, and the market's result account is the
 *   one that hash gives; the person's own position of that market and side; the order account of the id the instruction
 *   names; the pay coin leaving the person's own token account of that coin for the order's own escrow (the token
 *   account the order address owns); and, written in the instruction itself, the side, buy or sell, the amount, the
 *   price bound the person accepted and — for a buy — no fewer contracts than the deposit pays for at that bound;
 * - a claim (`ClaimPayout2`): the person, Jupiter's vault, the position named, and the payout landing in the person's
 *   own token account of a pay coin.
 *
 * What the bytes then do to the person's accounts is the simulation's to prove (`provider.server.ts`). Pure.
 */

import { createHash } from "node:crypto";

import { PublicKey, VersionedTransaction } from "@solana/web3.js";

import {
  ALLOWED_PROGRAMS,
  ASSOCIATED_TOKEN_PROGRAM,
  CLAIM_PAYOUT_TAG,
  COMPUTE_BUDGET_PROGRAM,
  CREATE_ORDER_TAG,
  FEE_CEILING_BPS,
  JUPITER_PREDICTION_COSIGNER,
  JUPITER_PREDICTION_PROGRAM,
  JUPITER_PREDICTION_VAULT,
  MIN_OUT_TOLERANCE_BPS,
  PAY_MINTS,
  PRIORITY_CEILING_LAMPORTS,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
} from "./constants.ts";

export type Loaded = Readonly<{ writable: readonly string[]; readonly: readonly string[] }>;

export type OrderExpect = Readonly<{
  kind: "order";
  owner: string;
  /** The market the person chose, by the provider's own id (`POLY-…`): the bytes must name this market. */
  marketId: string;
  isBuy: boolean;
  isYes: boolean;
  payMint: string;
  /** A buy: exactly what the person pays, raw units. A sell: 0. */
  depositRaw: bigint;
  /** A sell: exactly the contracts of the position, micro-contracts. A buy: null (the deposit and the price decide). */
  contractsMicro: bigint | null;
  /** A buy: the most a contract may cost, micro-USD. A sell: the least a contract may fetch. */
  priceBound: bigint;
  /** A buy: the provider's fee as the ticket shows it to the person, micro-USD. A sell: 0. */
  feeMicroUsd: bigint;
  /**
   * A sell: the holding being sold, as the server itself read it from the provider for this wallet — its account, and
   * its market's hash. A sell is held to these, so a person's way out never hangs on a hash worked out here. Never
   * read for a buy: a buy's market is the one the person chose, by its id.
   */
  held?: Readonly<{ position: string; marketHash: string }> | null;
}>;

export type ClaimExpect = Readonly<{ kind: "claim"; owner: string; position: string }>;

export type Expect = OrderExpect | ClaimExpect;

export type CheckReason =
  | "UNREADABLE"
  | "LEGACY"
  | "PAYER"
  | "SIGNERS"
  | "PROGRAM"
  | "INSTRUCTION"
  | "ACCOUNTS"
  | "MARKET"
  | "SIDE"
  | "AMOUNT"
  | "PRICE"
  | "FEE"
  | "PRIORITY"
  | "MINT";

export type Decoded = Readonly<{
  contractsMicro: bigint;
  limitMicroUsd: bigint;
  depositRaw: bigint;
  /** The compute limit the bytes ask for, and the priority they ask the person to pay, lamports. */
  units: number;
  priorityLamports: bigint;
  /** The pay coin a claim pays out in. */
  payMint: string | null;
  /** An order: the position it trades, the order account it opens and that account's escrow — read from the bytes. */
  position: string | null;
  order: string | null;
  escrow: string | null;
}>;

export type CheckResult = Readonly<{ ok: true; decoded: Decoded }> | Readonly<{ ok: false; reason: CheckReason; detail?: string }>;

const refuse = (reason: CheckReason, detail?: string): CheckResult => ({ ok: false, reason, ...(detail ? { detail } : {}) });

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** The person's own token account of a mint: where a payout lands and where a buy is paid from. */
export function ownTokenAccount(owner: string, mint: string): string {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), new PublicKey(TOKEN_PROGRAM).toBuffer(), new PublicKey(mint).toBuffer()],
    new PublicKey(ASSOCIATED_TOKEN_PROGRAM),
  )[0].toBase58();
}

/*
 * How the program names a market and its accounts — read from mainnet and from Jupiter's own answers, and held by the
 * tests on recorded transactions and positions:
 *
 * - a market's hash is the first 16 bytes of sha256("market:" + its id), as 32 hex characters;
 * - the market's result account is the program's address of ["market_result", hash];
 * - a person's position is the program's address of ["position", hash, the person, 1 for «Yes» or 0 for «No»];
 * - an order is the program's address of ["order", the person, the order's id].
 *
 * So the market a transaction trades is read from its bytes alone, and compared with the market the person chose.
 */

/** The hash the program knows a market by, from the market's own id. */
export function marketHashOf(marketId: string): string {
  return createHash("sha256").update(`market:${marketId}`).digest("hex").slice(0, 32);
}

const programAddress = (seeds: readonly Uint8Array[]): string => PublicKey.findProgramAddressSync([...seeds], new PublicKey(JUPITER_PREDICTION_PROGRAM))[0].toBase58();

/** The account that holds a market's result, by the market's hash. */
export function marketResultAccount(marketHash: string): string {
  return programAddress([Buffer.from("market_result"), Buffer.from(marketHash)]);
}

/** A person's position on one side of a market. */
export function positionAccount(marketHash: string, owner: string, isYes: boolean): string {
  return programAddress([Buffer.from("position"), Buffer.from(marketHash), new PublicKey(owner).toBuffer(), Buffer.from([isYes ? 1 : 0])]);
}

/** The account of one order of a person, by the order's id. */
export function orderAccount(owner: string, orderId: string): string {
  return programAddress([Buffer.from("order"), new PublicKey(owner).toBuffer(), Buffer.from(orderId)]);
}

type CreateOrder = Readonly<{ orderId: string; marketHash: string; isYes: boolean; isBuy: boolean; contracts: bigint; price: bigint; deposit: bigint }>;

/** `CreateOrder2`'s data: tag, the order's id and the market's hash as strings, side, direction, contracts, price, deposit. */
export function decodeCreateOrder(data: Uint8Array): CreateOrder | null {
  const bytes = Buffer.from(data);
  if (bytes.length < 8 || hex(bytes.subarray(0, 8)) !== CREATE_ORDER_TAG) return null;
  let at = 8;
  const text = (): string | null => {
    if (at + 4 > bytes.length) return null;
    const size = bytes.readUInt32LE(at);
    if (size > 64 || at + 4 + size > bytes.length) return null;
    const value = bytes.subarray(at + 4, at + 4 + size).toString("utf8");
    at += 4 + size;
    return value;
  };
  const orderId = text();
  const marketHash = text();
  if (orderId === null || marketHash === null) return null;
  // Two flags, three amounts, and the program's three trailing bytes — nothing more.
  if (bytes.length !== at + 2 + 24 + 3) return null;
  const flag = (value: number) => (value === 0 ? false : value === 1 ? true : null);
  const isYes = flag(bytes[at]!);
  const isBuy = flag(bytes[at + 1]!);
  if (isYes === null || isBuy === null) return null;
  return {
    orderId,
    marketHash,
    isYes,
    isBuy,
    contracts: bytes.readBigUInt64LE(at + 2),
    price: bytes.readBigUInt64LE(at + 10),
    deposit: bytes.readBigUInt64LE(at + 18),
  };
}

/** The compute limit and price the budget instructions ask for; a budget instruction of another kind refuses. */
function budgetOf(instructions: readonly Readonly<{ data: Uint8Array }>[]): Readonly<{ units: number; microLamports: bigint }> | null {
  let units: number | null = null;
  let microLamports = 0n;
  for (const ix of instructions) {
    const data = Buffer.from(ix.data);
    if (data[0] === 2 && data.length === 5) units = data.readUInt32LE(1);
    else if (data[0] === 3 && data.length === 9) microLamports = data.readBigUInt64LE(1);
    else return null;
  }
  return { units: units ?? 200_000, microLamports };
}

/**
 * What a buy must give for its deposit, at the least.
 *
 * The order's `contracts` is what the keepers fill it with and its `price` the most a contract may cost: real fills
 * on mainnet gave those contracts to within 0.1 %, more at a better price, and what a fill did not spend came back when
 * the order closed. Jupiter sizes the contracts so that, at the limit price, they and the fee use up the deposit:
 * contracts × limit + fee = deposit, short only by the rounding down to 0.01 of a contract. So:
 *
 * - the fee the ticket shows is at most `FEE_CEILING_BPS` of the deposit — an answer cannot hide a missing purchase
 *   behind a fee no market charges;
 * - contracts × limit + that fee covers the deposit, short by at most `MIN_OUT_TOLERANCE_BPS` of it.
 *
 * With the limit itself held to the price the person saw plus their slippage, the contracts in the bytes are no fewer
 * than the deposit buys at the worst price the person accepted, after the fee they were shown.
 */
function buyGivesTooLittle(order: CreateOrder, feeMicroUsd: bigint): "FEE" | "AMOUNT" | null {
  if (feeMicroUsd < 0n || feeMicroUsd * 10_000n > order.deposit * FEE_CEILING_BPS) return "FEE";
  const atLimit = (order.contracts * order.price) / 1_000_000n;
  // A buy cannot cost more than it deposits: contracts at the limit price fit in the deposit.
  if (atLimit > order.deposit) return "AMOUNT";
  return (atLimit + feeMicroUsd) * 10_000n < order.deposit * (10_000n - MIN_OUT_TOLERANCE_BPS) ? "AMOUNT" : null;
}

/**
 * Checks the bytes against what the person asked. `loaded` — the lookup tables' addresses as the chain holds them
 * (read by the server, never taken from the provider's answer). A buy's market is the one the person chose: its hash
 * is worked out here from the market's id. A sell is of a holding the server read for this wallet: its market's hash
 * and its account are that holding's.
 */
export function checkPredictionTransaction(wireBase64: string, loaded: Loaded, expect: Expect): CheckResult {
  if (expect.kind !== "order") return checkBytes(wireBase64, loaded, expect, null, null);
  const held = expect.isBuy ? null : (expect.held ?? null);
  return checkBytes(wireBase64, loaded, expect, held?.marketHash ?? marketHashOf(expect.marketId), held?.position ?? null);
}

/** An order as the chain's own history names it: its market known only by the hash, not by an id. */
export type RecordedOrderExpect = Omit<OrderExpect, "marketId"> & Readonly<{ marketHash: string }>;

/**
 * The same check for a transaction read back from the chain's history, whose market is known only by its hash: for
 * replays and for the tests on recorded transactions. Never the path of a ticket — a ticket's market is the person's.
 */
export function checkRecordedTransaction(wireBase64: string, loaded: Loaded, expect: RecordedOrderExpect | ClaimExpect): CheckResult {
  return expect.kind === "order" ? checkBytes(wireBase64, loaded, { ...expect, marketId: "" }, expect.marketHash, null) : checkBytes(wireBase64, loaded, expect, null, null);
}

/** `marketHash` — the hash the order's market must have; `heldPosition` — a sell's own holding, where the server read it. */
function checkBytes(wireBase64: string, loaded: Loaded, expect: Expect, marketHash: string | null, heldPosition: string | null): CheckResult {
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Buffer.from(wireBase64, "base64"));
  } catch {
    return refuse("UNREADABLE");
  }
  const message = tx.message;
  if (message.version !== 0) return refuse("LEGACY");
  const statics = message.staticAccountKeys.map((key) => key.toBase58());
  const keys = [...statics, ...loaded.writable, ...loaded.readonly];
  const lookups = message.addressTableLookups.reduce((sum, table) => sum + table.writableIndexes.length + table.readonlyIndexes.length, 0);
  if (keys.length !== statics.length + lookups) return refuse("UNREADABLE", "lookup tables");

  // The person pays and signs; besides the person, only Jupiter's co-signer, read-only, on an order.
  if (statics[0] !== expect.owner) return refuse("PAYER");
  const signers = statics.slice(0, message.header.numRequiredSignatures);
  const want = expect.kind === "order" ? [expect.owner, JUPITER_PREDICTION_COSIGNER] : [expect.owner];
  if (signers.length !== want.length || signers.some((key, i) => key !== want[i])) return refuse("SIGNERS");
  if (expect.kind === "order" && message.isAccountWritable(1)) return refuse("SIGNERS", "co-signer writable");

  const instructions = message.compiledInstructions;
  const program = (index: number) => (index < statics.length ? statics[index]! : null);
  const budget: { data: Uint8Array }[] = [];
  let main: Readonly<{ data: Uint8Array; accounts: readonly number[] }> | null = null;
  for (const ix of instructions) {
    const id = program(ix.programIdIndex);
    if (!id || !ALLOWED_PROGRAMS.has(id)) return refuse("PROGRAM", id ?? "from a lookup table");
    if (id === COMPUTE_BUDGET_PROGRAM) budget.push({ data: ix.data });
    else if (id === ASSOCIATED_TOKEN_PROGRAM) {
      // Only `CreateIdempotent` of the person's own account of a pay coin, paid by the person.
      const [payer, account, wallet, mint, system, token] = ix.accountKeyIndexes.map((i) => keys[i]);
      if (ix.data.length !== 1 || ix.data[0] !== 1) return refuse("INSTRUCTION", "token account");
      if (payer !== expect.owner || wallet !== expect.owner || system !== SYSTEM_PROGRAM || token !== TOKEN_PROGRAM) return refuse("ACCOUNTS", "token account");
      if (!mint || !PAY_MINTS[mint] || account !== ownTokenAccount(expect.owner, mint)) return refuse("MINT", "token account");
    } else {
      if (main) return refuse("INSTRUCTION", "two prediction instructions");
      main = { data: ix.data, accounts: ix.accountKeyIndexes };
    }
  }
  if (!main) return refuse("INSTRUCTION", "no prediction instruction");

  const spend = budgetOf(budget);
  if (!spend) return refuse("PRIORITY", "budget instruction");
  const priorityLamports = (BigInt(spend.units) * spend.microLamports + 999_999n) / 1_000_000n;
  if (priorityLamports > PRIORITY_CEILING_LAMPORTS) return refuse("PRIORITY");

  const at = (i: number) => keys[main!.accounts[i]!] ?? null;
  const writable = (i: number) => message.isAccountWritable(main!.accounts[i]!);

  if (expect.kind === "claim") {
    if (Buffer.from(main.data).length !== 8 || hex(main.data) !== CLAIM_PAYOUT_TAG) return refuse("INSTRUCTION", "not a claim");
    if (main.accounts.length !== 7) return refuse("ACCOUNTS");
    if (at(0) !== expect.owner || at(1) !== JUPITER_PREDICTION_VAULT || at(2) !== expect.position || at(6) !== TOKEN_PROGRAM) return refuse("ACCOUNTS");
    const destination = at(4);
    const payMint = Object.keys(PAY_MINTS).find((mint) => destination === ownTokenAccount(expect.owner, mint)) ?? null;
    if (!payMint) return refuse("MINT", "payout account");
    return { ok: true, decoded: { contractsMicro: 0n, limitMicroUsd: 0n, depositRaw: 0n, units: spend.units, priorityLamports, payMint, position: expect.position, order: null, escrow: null } };
  }

  const order = decodeCreateOrder(main.data);
  if (!order) return refuse("INSTRUCTION", "not an order");
  if (main.accounts.length !== 13) return refuse("ACCOUNTS");
  if (at(0) !== expect.owner || at(1) !== expect.owner || at(2) !== JUPITER_PREDICTION_COSIGNER || at(3) !== JUPITER_PREDICTION_VAULT) return refuse("ACCOUNTS", "owner, co-signer, vault");
  if (order.isYes !== expect.isYes || order.isBuy !== expect.isBuy) return refuse("SIDE");

  // The market: the hash in the bytes is the one the person's market gives, and its result account the one that hash gives.
  if (!/^[0-9a-f]{32}$/.test(order.marketHash)) return refuse("MARKET", "no market hash in the bytes");
  if (marketHash === null || order.marketHash !== marketHash) return refuse("MARKET", "another market");
  if (at(6) !== marketResultAccount(order.marketHash) || writable(6)) return refuse("MARKET", "market account");

  // The person's own position of that market and side — the holding itself on a sell — and the order account of the id the bytes name.
  const position = heldPosition ?? positionAccount(order.marketHash, expect.owner, expect.isYes);
  if (!/^[\x21-\x7e]{1,64}$/.test(order.orderId)) return refuse("INSTRUCTION", "order id");
  const orderAt = orderAccount(expect.owner, order.orderId);
  if (at(4) !== position || at(5) !== orderAt || !writable(4) || !writable(5)) return refuse("ACCOUNTS", "position, order");
  if (!PAY_MINTS[expect.payMint] || at(8) !== expect.payMint) return refuse("MINT");
  if (at(7) !== ownTokenAccount(expect.owner, expect.payMint)) return refuse("ACCOUNTS", "pays from another account");
  // The escrow is the token account the order owns — the money stays with the order until the keepers fill it.
  const escrow = ownTokenAccount(orderAt, expect.payMint);
  if (at(9) !== escrow) return refuse("ACCOUNTS", "escrow");
  if (at(10) !== TOKEN_PROGRAM || at(11) !== ASSOCIATED_TOKEN_PROGRAM || at(12) !== SYSTEM_PROGRAM) return refuse("ACCOUNTS", "programs");

  if (order.deposit !== expect.depositRaw) return refuse("AMOUNT", "deposit");
  if (expect.contractsMicro !== null && order.contracts !== expect.contractsMicro) return refuse("AMOUNT", "contracts");
  if (order.contracts === 0n) return refuse("AMOUNT", "no contracts");
  if (expect.isBuy ? order.price > expect.priceBound : order.price < expect.priceBound) return refuse("PRICE");
  if (expect.isBuy) {
    const short = buyGivesTooLittle(order, expect.feeMicroUsd);
    if (short) return refuse(short, short === "FEE" ? "fee beyond the ceiling" : "too few contracts for the deposit");
  }

  return {
    ok: true,
    decoded: { contractsMicro: order.contracts, limitMicroUsd: order.price, depositRaw: order.deposit, units: spend.units, priorityLamports, payMint: expect.payMint, position, order: orderAt, escrow },
  };
}

/**
 * The bound a person's slippage puts on a price, micro-USD: a buy pays at most `price × (1 + slippage)`, a sell takes at
 * least `price × (1 − slippage)`. The price is the market's own now, read by the server.
 */
export function priceBound(priceMicroUsd: number, slippageBps: number, isBuy: boolean): bigint {
  const price = BigInt(Math.round(priceMicroUsd));
  const bps = BigInt(Math.max(0, Math.min(10_000, Math.round(slippageBps))));
  return isBuy ? (price * (10_000n + bps) + 9_999n) / 10_000n : (price * (10_000n - bps)) / 10_000n;
}
