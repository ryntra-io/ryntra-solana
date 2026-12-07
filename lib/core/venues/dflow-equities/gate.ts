/**
 * The gate a DFlow equity order passes before it reaches the person's wallet — the swap's byte check
 * (`lib/solana/swap-transaction-check.ts`) for a shape that check refuses by design: a transaction the person signs
 * first and a market maker co-signs after («Maker Sync Fills»), or one that opens an escrow a maker fills later
 * («Maker Async Fills»). Two readings, in this order:
 *
 * **1. The bytes** (`equityBytesVerdict`) — what the message itself says:
 * - a version-1 message the person pays for; its signers are exactly the person and, on a fill in the same
 *   transaction, the one market maker that fill names — read-only, so no instruction can take its SOL, as the docs
 *   say of a maker («The maker's wallet is read-only in the whole transaction»). Any other signer is a refusal;
 * - its programs are DFlow's RFQ order program (`./rfq-program.ts`), the associated-token program opening an account
 *   of the person's that she pays for, and a memo. Any other program is a refusal — a direct token or system call
 *   among them: an order needs none;
 * - one `open_rfq_order`; with a fill, `fill_rfq_order` right after it, whose accounts the program pins to the order
 *   («The program pins each one to the order»): the wallet that receives, the wallet that is refunded and the one the
 *   order's rent returns to are all the person; the mints are the ticket's; the account after the eighteen is Ryntra's
 *   fee account; and the price in its data gives her at least the ticket's minimum.
 *
 * **2. The effects** (`equityEffectsVerdict`) — every account of the message before and after the simulation of these
 * exact bytes, and the program's own events in it:
 * - no more of the coin she pays with leaves than the ticket says; no other coin of hers leaves; nobody is approved
 *   to spend from her accounts, none changes its owner or its close authority; no more SOL leaves than the network
 *   fee and an order's rent;
 * - the order's `Open` event names her as the wallet that is refunded and the wallet that receives, carries the
 *   ticket's mints, escrows exactly what left her account, and states Ryntra's rate;
 * - a fill in the same transaction credits her at least the ticket's minimum and pays Ryntra's fee account the rate
 *   of the table — every fee event names that account and no other;
 * - an escrow order: the order account the simulation leaves holds the same facts — refunded to her, delivered to
 *   her, Ryntra's fee account and rate, a fill that may come later — and its price gives her at least the minimum.
 *
 * What neither can prove is said where the lane uses them (`./lane.server.ts`): that the maker will sign, and that the
 * maker will fill an escrow.
 *
 * Pure: no I/O, no clock. The reads are `./gate.server.ts`.
 */

import { decodeCanonicalWireBase64, decodeSwapWire, SWAP_MAX_COMPUTE_UNITS, type DecodedSwapWire } from "../../../solana/swap-wire.ts";
import { tokenAccountOf, type AccountBeforeAfter, type AccountState } from "../sunrise/gate.ts";
import {
  CLOSE_RFQ_ORDER,
  FILL_ACCOUNT,
  FILL_FIXED_ACCOUNTS,
  FILL_RFQ_ORDER,
  OPEN_RFQ_ORDER,
  ORDER_EVENT_TYPES,
  RFQ_ORDER_PROGRAMS,
  fillOutcomeOf,
  readFillData,
  readOrderAccount,
  rfqEventsOf,
  startsWith,
  type InnerInstruction,
} from "./rfq-program.ts";

export type { AccountBeforeAfter, AccountState, InnerInstruction };

export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

/** The most an order may ask the person to pay in priority, lamports — the swap lanes' own ceiling. */
export const EQUITY_PRIORITY_CEILING_LAMPORTS = 300_000n;
/** Lamports per signature: Solana's base fee. */
export const SIGNATURE_FEE_LAMPORTS = 5_000n;
/**
 * The most SOL the person may put into the accounts an order opens, lamports: the order, its vault and a token account
 * of her own cost well under this at Solana's rent, and the order's rent returns to her when it closes.
 */
export const EQUITY_RENT_CEILING_LAMPORTS = 20_000_000n;

/** What the person asked for, and the fee the table charges her. */
export type EquityAsk = Readonly<{
  person: string;
  inputMint: string;
  outputMint: string;
  /** What she typed, raw units of the input coin. */
  amountRaw: string;
  /** Ryntra's fee: its rate, the token account it is paid into, that account's owner and coin. `bps` 0 — none. */
  fee: Readonly<{ bps: number; account: string | null; owner: string | null; mint: string | null }>;
}>;

/** DFlow's answer as the ticket shows it: what she pays at most, the least she gets, and the fee it echoes. */
export type EquityTicket = Readonly<{
  kind: "rfq-sync" | "rfq-async";
  inAmountRaw: string;
  minOutRaw: string;
  feeMode: "inputMint" | "outputMint" | null;
}>;

export type EquityBytesCode =
  | "NO_TRANSACTION"
  | "UNREADABLE"
  | "NOT_V1"
  | "LOOKUP_TABLE"
  | "PAYER_NOT_PERSON"
  | "SIGNERS"
  | "CONFIG"
  | "PRIORITY_OVER_CEILING"
  | "PROGRAM_UNKNOWN"
  | "ACCOUNT_CALL"
  | "ORDER_CALL"
  | "MODE_MISMATCH"
  | "MAKER"
  | "RECEIVER_NOT_PERSON"
  | "REFUND_NOT_PERSON"
  | "MINT_MISMATCH"
  | "FEE_MISSING"
  | "FEE_ELSEWHERE"
  | "OUTPUT_SHORT";

export type EquityBytesVerdict =
  | Readonly<{
      ok: true;
      wire: DecodedSwapWire;
      /** The message's own bytes: what the person signs and what the send holds the signed bytes to. */
      messageBytes: Uint8Array;
      /** Every account of the message — the simulation reads each before and after. */
      accounts: readonly string[];
      mode: "sync" | "async";
      program: string;
      /** The market maker that co-signs a fill in the same transaction; null on an escrow order. */
      maker: string | null;
      /** The order's address as the fill names it; null on an escrow order (its `Open` event names it). */
      order: string | null;
      blockhash: string;
      /** The network fee the person pays at most: every signature and the priority, lamports. */
      networkFeeLamports: bigint;
      /** A fill at once: what the person gets at the fill's own price, raw; null on an escrow order (its price is read on the chain). */
      wholeFillRaw: string | null;
    }>
  | Readonly<{ ok: false; code: EquityBytesCode; reason: string }>;

const refuse = (code: EquityBytesCode, reason: string) => ({ ok: false as const, code, reason });

/** The bytes of an order, read for everything the message itself says. */
export function equityBytesVerdict(wireBase64: string | null | undefined, ask: EquityAsk, ticket: EquityTicket): EquityBytesVerdict {
  if (!wireBase64) return refuse("NO_TRANSACTION", "There is no transaction to sign.");
  const bytes = decodeCanonicalWireBase64(wireBase64);
  if (!bytes) return refuse("UNREADABLE", "The transaction is not canonical base64.");
  const decoded = decodeSwapWire(bytes);
  if (!decoded.ok) return refuse(decoded.kind === "VERSION_UNSUPPORTED" ? "NOT_V1" : "UNREADABLE", decoded.reason);
  const wire = decoded.wire;
  if (wire.version !== 1) return refuse("NOT_V1", "The order was asked as a version-1 transaction; this one is not.");
  if (wire.addressTableLookups.length > 0) return refuse("LOOKUP_TABLE", "The transaction reads a lookup table.");
  const accounts = wire.staticAccounts;
  if (accounts[0] !== ask.person) return refuse("PAYER_NOT_PERSON", "The person's wallet does not pay this transaction.");
  const signerCount = wire.header.numSignerAccounts;
  const signers = accounts.slice(0, signerCount);
  const readonlyFrom = signerCount - wire.header.numReadonlySignerAccounts;

  const config = wire.v1Config;
  if (!config || config.heapSize !== null || (config.computeUnitLimit !== null && (config.computeUnitLimit <= 0 || config.computeUnitLimit > SWAP_MAX_COMPUTE_UNITS))) {
    return refuse("CONFIG", "The message's limits are outside the bounds a swap is reviewed in.");
  }
  const priority = config.priorityFeeLamports ?? 0n;
  if (priority > EQUITY_PRIORITY_CEILING_LAMPORTS) return refuse("PRIORITY_OVER_CEILING", "The transaction's priority fee is above the ceiling.");

  let program: string | null = null;
  const opens: number[] = [];
  const fills: number[] = [];
  for (const [index, instruction] of wire.instructions.entries()) {
    const called = accounts[instruction.programAddressIndex];
    if (!called) return refuse("UNREADABLE", "An instruction names a program the message does not hold.");
    const keys = instruction.accountIndices.map((at) => accounts[at]);
    if (keys.some((key) => key === undefined)) return refuse("UNREADABLE", "An instruction names an account the message does not hold.");
    const data = instruction.data;
    if (called === ATA_PROGRAM) {
      /* `Create` carries no data, `CreateIdempotent` a single 1: an account of the person's own, paid by her. */
      const create = data.length === 0 || (data.length === 1 && (data[0] === 0 || data[0] === 1));
      if (!create || keys[0] !== ask.person || keys[2] !== ask.person) return refuse("ACCOUNT_CALL", "A token account is opened that is not the person's own, paid by her.");
      continue;
    }
    if (called === MEMO_PROGRAM) {
      if (keys.some((key) => key !== ask.person)) return refuse("ACCOUNT_CALL", "A memo names an account that is not the person's.");
      continue;
    }
    if (!RFQ_ORDER_PROGRAMS.includes(called)) return refuse("PROGRAM_UNKNOWN", "The transaction calls a program that is not the order program.");
    if (program !== null && program !== called) return refuse("PROGRAM_UNKNOWN", "The transaction calls two order programs.");
    program = called;
    if (startsWith(data, OPEN_RFQ_ORDER)) opens.push(index);
    else if (startsWith(data, FILL_RFQ_ORDER)) fills.push(index);
    else return refuse("ORDER_CALL", startsWith(data, CLOSE_RFQ_ORDER) ? "The transaction closes an order." : "The transaction calls the order program for something that is neither an open nor a fill.");
  }
  if (program === null || opens.length !== 1) return refuse("ORDER_CALL", "The transaction does not open exactly one order.");
  const open = wire.instructions[opens[0]!]!;
  if (!open.accountIndices.includes(0)) return refuse("ORDER_CALL", "The order is not opened by the person.");
  const networkFeeLamports = SIGNATURE_FEE_LAMPORTS * BigInt(signerCount) + priority;
  const passed = { ok: true as const, wire, messageBytes: wire.messageBytes, accounts, program, blockhash: wire.lifetimeToken, networkFeeLamports };

  if (fills.length === 0) {
    if (ticket.kind !== "rfq-async") return refuse("MODE_MISMATCH", "The answer says the order fills at once; its transaction only opens it.");
    /* «The transaction of an `async` response is complete once the user signs it.» */
    if (signers.length !== 1) return refuse("SIGNERS", "An order that fills later is signed by the person alone; this one names another signer.");
    return { ...passed, mode: "async", maker: null, order: null, wholeFillRaw: null };
  }

  if (ticket.kind !== "rfq-sync") return refuse("MODE_MISMATCH", "The answer says the order fills later; its transaction fills it.");
  if (fills.length !== 1 || fills[0] !== opens[0]! + 1) return refuse("ORDER_CALL", "The fill does not stand right after the order it fills.");
  const fill = wire.instructions[fills[0]!]!;
  const at = (position: number): string | undefined => accounts[fill.accountIndices[position] ?? -1];
  if (fill.accountIndices.length < FILL_FIXED_ACCOUNTS || at(FILL_ACCOUNT.program) !== program) return refuse("ORDER_CALL", "The fill does not carry the accounts the order program states.");
  const maker = at(FILL_ACCOUNT.maker)!;
  const makerIndex = fill.accountIndices[FILL_ACCOUNT.maker]!;
  /* The person and the fill's maker, and nobody else; the maker read-only in the whole message. */
  if (signers.length !== 2 || signers[1] !== maker || maker === ask.person) return refuse("SIGNERS", "The transaction's signers are not the person and the market maker its fill names.");
  if (makerIndex < readonlyFrom) return refuse("MAKER", "The market maker's wallet is writable in this transaction.");
  if (at(FILL_ACCOUNT.destinationWallet) !== ask.person) return refuse("RECEIVER_NOT_PERSON", "The fill pays somebody other than the person.");
  if (at(FILL_ACCOUNT.refundWallet) !== ask.person || at(FILL_ACCOUNT.rentRecipient) !== ask.person) return refuse("REFUND_NOT_PERSON", "What the fill does not take returns to somebody other than the person.");
  if (at(FILL_ACCOUNT.inputMint) !== ask.inputMint || at(FILL_ACCOUNT.outputMint) !== ask.outputMint) return refuse("MINT_MISMATCH", "The fill trades other coins than the ticket's.");
  const order = at(FILL_ACCOUNT.order)!;
  if (!open.accountIndices.includes(fill.accountIndices[FILL_ACCOUNT.order]!)) return refuse("ORDER_CALL", "The fill names another order than the one opened.");
  if (ask.fee.bps > 0) {
    const recipient = at(FILL_ACCOUNT.feeRecipient);
    if (recipient === undefined) return refuse("FEE_MISSING", "The fill names no fee account.");
    if (recipient !== ask.fee.account) return refuse("FEE_ELSEWHERE", "The fill's fee goes to another account than Ryntra's.");
  }
  const price = readFillData(fill.data);
  if (!price || price.quotedIn <= 0n || price.quotedOut <= 0n) return refuse("ORDER_CALL", "The fill states no price.");
  const whole = fillOutcomeOf({ escrow: BigInt(ticket.inAmountRaw), quotedIn: price.quotedIn, quotedOut: price.quotedOut, platformFeeUbps: ask.fee.bps * 100, feeOnInput: ticket.feeMode === "inputMint" });
  if (!whole || whole.personReceives < BigInt(ticket.minOutRaw)) return refuse("OUTPUT_SHORT", "At the fill's price the person gets less than the ticket's minimum.");
  return { ...passed, mode: "sync", maker, order, wholeFillRaw: whole.personReceives.toString() };
}

/* ------------------------------------------------------------------ effects */

export type EquityEffectsCode =
  | "INPUT_OVER_TICKET"
  | "NOTHING_SPENT"
  | "OTHER_COIN_OUT"
  | "OUTPUT_SHORT"
  | "APPROVAL"
  | "OWNER_CHANGED"
  | "CLOSE_AUTHORITY"
  | "SOL_OVER_CEILING"
  | "EVENTS_UNREAD"
  | "NO_OPEN"
  | "REFUND_NOT_PERSON"
  | "RECEIVER_NOT_PERSON"
  | "MINT_MISMATCH"
  | "ESCROW_MISMATCH"
  | "MAKER"
  | "FEE_RATE"
  | "FEE_MISSING"
  | "FEE_ELSEWHERE"
  | "FEE_ACCOUNT"
  | "ORDER_UNREAD"
  | "ORDER_MISMATCH";

export type EquityEffects = Readonly<{
  mode: "sync" | "async";
  /** What left the person's accounts of the coin she pays with, and what arrived of the coin she buys, raw. */
  spentRaw: string;
  gotRaw: string;
  /** What Ryntra's fee account gained in this transaction, raw; a fee on an escrow order is paid when it fills. */
  feeRaw: string;
  order: string;
  maker: string;
  /** An escrow order: the last slot a maker may fill it at, and what a whole fill gives her at its price. */
  lastFillableSlot: string | null;
  wholeFillRaw: string | null;
}>;

export type EquityEffectsVerdict = Readonly<{ ok: true; effects: EquityEffects }> | Readonly<{ ok: false; code: EquityEffectsCode; reason: string }>;

const no = (code: EquityEffectsCode, reason: string) => ({ ok: false as const, code, reason });

/** A token account's close authority, where one is set: the 36 bytes at 129 of either token program's account. */
function closeAuthorityOf(state: AccountState): string | null {
  if (!state || state.data.length < 165) return null;
  const data = state.data;
  if (!(data[129] === 1 && data[130] === 0 && data[131] === 0 && data[132] === 0)) return null;
  return Buffer.from(data.subarray(133, 165)).toString("hex");
}

/** Whether a token account is frozen: its state byte at 108 is 2. */
const frozen = (state: AccountState): boolean => Boolean(state && state.data.length >= 165 && state.data[108] === 2);

/**
 * The effects of the simulated bytes, held to the ticket. `accounts` — every account of the message before (the chain)
 * and after (the simulation); `inner` — the simulation's inner instructions, where the order program's events are;
 * null — the node gave none, which refuses.
 */
export function equityEffectsVerdict(
  input: Readonly<{
    accounts: readonly AccountBeforeAfter[];
    inner: readonly InnerInstruction[] | null;
    ask: EquityAsk;
    ticket: EquityTicket;
    bytes: Readonly<{ mode: "sync" | "async"; program: string; maker: string | null; order: string | null; networkFeeLamports: bigint }>;
  }>,
): EquityEffectsVerdict {
  const { accounts, inner, ask, ticket, bytes } = input;
  const deltas = new Map<string, bigint>();
  let lamportDelta = 0n;
  for (const { address, pre, post } of accounts) {
    if (address === ask.person) {
      lamportDelta = (post?.lamports ?? 0n) - (pre?.lamports ?? 0n);
      continue;
    }
    const before = tokenAccountOf(pre);
    const after = tokenAccountOf(post);
    if (before && before.owner === ask.person) {
      if (!after) {
        deltas.set(before.mint, (deltas.get(before.mint) ?? 0n) - before.amount);
        continue;
      }
      if (after.owner !== ask.person) return no("OWNER_CHANGED", "An account of the person's changes hands.");
      if (after.delegate !== null && after.delegate !== before.delegate) return no("APPROVAL", "Someone is approved to spend the person's coins.");
      if (closeAuthorityOf(post) !== closeAuthorityOf(pre)) return no("CLOSE_AUTHORITY", "Someone is given the right to close an account of the person's.");
      deltas.set(before.mint, (deltas.get(before.mint) ?? 0n) + after.amount - before.amount);
      continue;
    }
    if (!before && after && after.owner === ask.person) {
      if (after.delegate !== null) return no("APPROVAL", "Someone is approved to spend the person's coins.");
      if (closeAuthorityOf(post) !== null) return no("CLOSE_AUTHORITY", "Someone is given the right to close an account of the person's.");
      deltas.set(after.mint, (deltas.get(after.mint) ?? 0n) + after.amount);
    }
  }
  const spent = -(deltas.get(ask.inputMint) ?? 0n);
  if (spent > BigInt(ticket.inAmountRaw) || spent > BigInt(ask.amountRaw)) return no("INPUT_OVER_TICKET", "More of the coin she pays with leaves than the ticket says.");
  if (spent <= 0n) return no("NOTHING_SPENT", "Nothing of the coin she pays with leaves her account.");
  for (const [mint, delta] of deltas) {
    if (mint !== ask.inputMint && delta < 0n) return no("OTHER_COIN_OUT", "A coin of the person's other than the one she pays with leaves.");
  }
  if (-lamportDelta > bytes.networkFeeLamports + EQUITY_RENT_CEILING_LAMPORTS) return no("SOL_OVER_CEILING", "More SOL leaves than the network fee and an order's rent.");
  const got = deltas.get(ask.outputMint) ?? 0n;

  if (inner === null) return no("EVENTS_UNREAD", "The node did not give the order program's events.");
  const events = rfqEventsOf(inner, [bytes.program]);
  const opened = events.orders.filter((event) => event.eventType === ORDER_EVENT_TYPES.open);
  if (opened.length !== 1) return no("NO_OPEN", "The transaction does not open exactly one order.");
  const open = opened[0]!;
  if (open.refundWallet !== ask.person) return no("REFUND_NOT_PERSON", "The order would give unfilled money back to somebody other than the person.");
  if (open.destinationWallet !== ask.person) return no("RECEIVER_NOT_PERSON", "The order would deliver to somebody other than the person.");
  if (open.inputMint !== ask.inputMint || open.outputMint !== ask.outputMint) return no("MINT_MISMATCH", "The order trades other coins than the ticket's.");
  if (open.inputAmount !== spent) return no("ESCROW_MISMATCH", "The order does not hold exactly what left the person's account.");
  if (open.platformFeeUbps !== ask.fee.bps * 100) return no("FEE_RATE", "The order's fee rate is not the table's.");
  if (bytes.order !== null && open.order !== bytes.order) return no("ORDER_MISMATCH", "The order opened is not the one the fill names.");
  if (bytes.maker !== null && open.maker !== bytes.maker) return no("MAKER", "The order names another market maker than the one that signs.");
  /* Every fee the program pays in this transaction goes to Ryntra's account, and none where no fee was asked. */
  for (const fee of events.fees) {
    if (ask.fee.bps <= 0 || fee.account !== ask.fee.account) return no("FEE_ELSEWHERE", "A fee is paid to another account than Ryntra's.");
  }

  const feeEntry = ask.fee.account ? accounts.find((entry) => entry.address === ask.fee.account) : undefined;
  const feeBefore = feeEntry ? tokenAccountOf(feeEntry.pre) : null;
  if (ask.fee.bps > 0 && feeEntry && (!feeBefore || feeBefore.mint !== ask.fee.mint || feeBefore.owner !== ask.fee.owner || frozen(feeEntry.pre))) {
    return no("FEE_ACCOUNT", "Ryntra's fee account is not a live account of the fee's coin.");
  }
  const feeGain = feeEntry && feeBefore ? (tokenAccountOf(feeEntry.post)?.amount ?? 0n) - feeBefore.amount : 0n;

  if (bytes.mode === "sync") {
    if (got < BigInt(ticket.minOutRaw)) return no("OUTPUT_SHORT", "She would get less than the ticket's minimum.");
    if (events.orders.filter((event) => event.eventType === ORDER_EVENT_TYPES.fill && event.order === open.order).length !== 1) return no("NO_OPEN", "The order is not filled in the transaction that opens it.");
    if (ask.fee.bps > 0) {
      if (!feeEntry || feeGain <= 0n) return no("FEE_MISSING", "Ryntra's fee is not paid.");
      /* The rate of the table on the fee's side: the input she pays, or the output before the fee leaves it. */
      const base = ticket.feeMode === "inputMint" ? spent : got + feeGain;
      const due = (base * BigInt(ask.fee.bps)) / 10_000n;
      if (feeGain > due + 1n || feeGain + 1n < due) return no("FEE_RATE", "The fee paid is not the table's rate.");
    }
    return { ok: true, effects: { mode: "sync", spentRaw: spent.toString(), gotRaw: got.toString(), feeRaw: feeGain.toString(), order: open.order, maker: open.maker, lastFillableSlot: null, wholeFillRaw: null } };
  }

  const held = accounts.find((entry) => entry.address === open.order);
  const account = held?.post && held.post.owner === bytes.program ? readOrderAccount(held.post.data) : null;
  if (!account) return no("ORDER_UNREAD", "The order's account cannot be read after the simulation.");
  /* What is not filled, and the order account's rent when it closes, go back to her — the same rule as a fill at once. */
  if (account.refundWallet !== ask.person || account.rentRecipient !== ask.person) return no("REFUND_NOT_PERSON", "The order would give unfilled money or its rent back to somebody other than the person.");
  if (account.destinationWallet !== ask.person) return no("RECEIVER_NOT_PERSON", "The order would deliver to somebody other than the person.");
  if (account.inputMint !== ask.inputMint || account.outputMint !== ask.outputMint) return no("MINT_MISMATCH", "The order trades other coins than the ticket's.");
  if (account.maker !== open.maker || account.quotedIn !== open.quotedIn || account.quotedOut !== open.quotedOut) return no("ORDER_MISMATCH", "The order's account and its event disagree.");
  /* Flag bit 1 «requires the fill in the same transaction as the open»: an order that can never fill later. */
  if ((account.flags & 2) !== 0) return no("ORDER_MISMATCH", "The order can only fill in the transaction that opens it, and this one does not.");
  if (account.platformFeeUbps !== ask.fee.bps * 100) return no("FEE_RATE", "The order's fee rate is not the table's.");
  if (ask.fee.bps > 0 && account.feeAccount !== ask.fee.account) return no("FEE_ELSEWHERE", "The order's fee goes to another account than Ryntra's.");
  const whole = fillOutcomeOf({ escrow: spent, quotedIn: account.quotedIn, quotedOut: account.quotedOut, platformFeeUbps: account.platformFeeUbps, feeOnInput: (account.flags & 1) !== 0 });
  if (!whole || whole.personReceives < BigInt(ticket.minOutRaw)) return no("OUTPUT_SHORT", "At the order's price she would get less than the ticket's minimum.");
  return {
    ok: true,
    effects: {
      mode: "async",
      spentRaw: spent.toString(),
      gotRaw: got.toString(),
      feeRaw: feeGain.toString(),
      order: open.order,
      maker: open.maker,
      lastFillableSlot: account.lastFillableSlot.toString(),
      wholeFillRaw: whole.personReceives.toString(),
    },
  };
}
