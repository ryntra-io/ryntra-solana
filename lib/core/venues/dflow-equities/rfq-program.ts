/**
 * DFlow's RFQ order program as its docs state it — the ids, the instructions, the events and the order account, read
 * byte by byte. Sources, by DFlow's page names: «Parse Equity Onchain Fills» (the program ids, the event format and
 * layouts, the fill's pricing table), «Maker Sync Fills» (the fill instruction's data and its accounts on a fill in the
 * opening transaction) and «Maker Async Fills» (the discriminators, the order account's layout, the fill's eighteen
 * accounts, the deadline). The developer host's answer of 2026-12-02 (`./fixtures/dev-host-2026-12-02.json`,
 * `syncSell`) carries exactly these: `open_rfq_order` then `fill_rfq_order` on the second id below.
 *
 * Pure: bytes in, facts out.
 */

import { getBase58Decoder } from "@solana/kit";

/**
 * The RFQ order program. «Both sync and async equity orders settle on the RFQ order program: 8dyb… DFlow will move the
 * RFQ order program to DF1owRfq…» — both are the documented program; the developer host answered on the second.
 */
export const RFQ_ORDER_PROGRAMS: readonly string[] = ["8dybMBo3dhQR49ACuWzZej9WiRzPpNkmpdjH7iBk6ip3", "DF1owRfqRoL3MrMETrzP7dxFKcQUwB15NGZ2HAggQFfA"];

/** «An instruction or account discriminator is the first 8 bytes of the SHA-256 of its Anchor name.» */
export const OPEN_RFQ_ORDER = Uint8Array.from([181, 125, 33, 230, 205, 63, 67, 108]);
export const FILL_RFQ_ORDER = Uint8Array.from([50, 203, 135, 122, 42, 118, 61, 47]);
export const CLOSE_RFQ_ORDER = Uint8Array.from([136, 239, 94, 148, 191, 126, 236, 96]);
export const RFQ_ORDER_ACCOUNT = Uint8Array.from([54, 87, 220, 57, 114, 186, 87, 151]);

/** «Event Format»: the Anchor event instruction tag, then the event's own discriminator, then its fields. */
export const EVENT_TAG = Uint8Array.from([228, 69, 165, 46, 81, 203, 154, 29]);
export const RFQ_ORDER_EVENT = Uint8Array.from([66, 127, 128, 23, 148, 246, 251, 41]);
export const FEE_EVENT = Uint8Array.from([73, 79, 78, 127, 184, 213, 13, 220]);

/** Positions in `fill_rfq_order`'s accounts («Fill Instruction Accounts»); the fee recipient is the first after the eighteen. */
export const FILL_ACCOUNT = Object.freeze({
  maker: 0,
  order: 1,
  orderVault: 2,
  inputMint: 3,
  outputMint: 4,
  destinationAta: 7,
  destinationWallet: 8,
  refundAta: 9,
  refundWallet: 10,
  rentRecipient: 11,
  program: 17,
  feeRecipient: 18,
});
export const FILL_FIXED_ACCOUNTS = 18;

export const startsWith = (data: Uint8Array, prefix: Uint8Array, at = 0): boolean => data.length >= at + prefix.length && prefix.every((byte, index) => data[at + index] === byte);

const base58 = getBase58Decoder();
const pubkeyAt = (data: Uint8Array, offset: number): string => base58.decode(data.subarray(offset, offset + 32));
const u64At = (data: Uint8Array, offset: number): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);
const u32At = (data: Uint8Array, offset: number): number => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset, true);
const u16At = (data: Uint8Array, offset: number): number => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(offset, true);

/** «Fill Instruction Data»: 24 bytes — the discriminator, `quoted_in`, `quoted_out`. Null — not that instruction. */
export function readFillData(data: Uint8Array): Readonly<{ quotedIn: bigint; quotedOut: bigint }> | null {
  if (data.length !== 24 || !startsWith(data, FILL_RFQ_ORDER)) return null;
  return { quotedIn: u64At(data, 8), quotedOut: u64At(data, 16) };
}

/** «Order Event Types»: each transition of an order emits exactly one event. */
export const ORDER_EVENT_TYPES = Object.freeze({ open: 1, fill: 2, cancel: 3, expire: 4 });

export type RfqOrderEvent = Readonly<{
  eventType: number;
  builderCode: number;
  order: string;
  maker: string;
  refundWallet: string;
  destinationWallet: string;
  inputMint: string;
  inputAmount: bigint;
  outputMint: string;
  outputAmount: bigint;
  feeMint: string;
  feeAmount: bigint;
  refundAmount: bigint;
  quotedIn: bigint;
  quotedOut: bigint;
  platformFeeUbps: number;
}>;

const ORDER_EVENT_FIELDS = 279;
const FEE_EVENT_FIELDS = 72;

/** «Order Event Byte Layout»: the fields after the 16-byte prefix, 279 bytes. Null — not an order event. */
export function readOrderEvent(data: Uint8Array): RfqOrderEvent | null {
  if (data.length < 16 + ORDER_EVENT_FIELDS || !startsWith(data, EVENT_TAG) || !startsWith(data, RFQ_ORDER_EVENT, 8)) return null;
  const fields = data.subarray(16);
  return {
    eventType: fields[0]!,
    builderCode: u16At(fields, 1),
    order: pubkeyAt(fields, 3),
    maker: pubkeyAt(fields, 35),
    refundWallet: pubkeyAt(fields, 67),
    destinationWallet: pubkeyAt(fields, 99),
    inputMint: pubkeyAt(fields, 131),
    inputAmount: u64At(fields, 163),
    outputMint: pubkeyAt(fields, 171),
    outputAmount: u64At(fields, 203),
    feeMint: pubkeyAt(fields, 211),
    feeAmount: u64At(fields, 243),
    refundAmount: u64At(fields, 251),
    quotedIn: u64At(fields, 259),
    quotedOut: u64At(fields, 267),
    platformFeeUbps: u32At(fields, 275),
  };
}

export type RfqFeeEvent = Readonly<{ account: string; mint: string; amount: bigint }>;

/** «Relevant IDL Fields», `FeeEvent`: the account paid, its mint, the amount. Null — not a fee event. */
export function readFeeEvent(data: Uint8Array): RfqFeeEvent | null {
  if (data.length < 16 + FEE_EVENT_FIELDS || !startsWith(data, EVENT_TAG) || !startsWith(data, FEE_EVENT, 8)) return null;
  const fields = data.subarray(16);
  return { account: pubkeyAt(fields, 0), mint: pubkeyAt(fields, 32), amount: u64At(fields, 64) };
}

/** An inner instruction as a node reports it: the program it ran and its data. */
export type InnerInstruction = Readonly<{ program: string; data: Uint8Array }>;

/**
 * The program's events among a transaction's inner instructions («the program emits events with Anchor's `emit_cpi!`:
 * it invokes itself, and the event is the data of that inner instruction»): only instructions whose program is the RFQ
 * order program count — anybody can write the same bytes as the data of another program's call.
 */
export function rfqEventsOf(inner: readonly InnerInstruction[], programs: readonly string[] = RFQ_ORDER_PROGRAMS): Readonly<{ orders: readonly RfqOrderEvent[]; fees: readonly RfqFeeEvent[] }> {
  const orders: RfqOrderEvent[] = [];
  const fees: RfqFeeEvent[] = [];
  for (const instruction of inner) {
    if (!programs.includes(instruction.program)) continue;
    const order = readOrderEvent(instruction.data);
    if (order) orders.push(order);
    const fee = readFeeEvent(instruction.data);
    if (fee) fees.push(fee);
  }
  return { orders, fees };
}

export type RfqOrderAccount = Readonly<{
  refundWallet: string;
  destinationWallet: string;
  rentRecipient: string;
  maker: string;
  inputMint: string;
  outputMint: string;
  feeAccount: string;
  quotedIn: bigint;
  quotedOut: bigint;
  lastFillableSlot: bigint;
  platformFeeUbps: number;
  /** Bit 0 — the fee on the input instead of the output; bit 1 — the fill must be in the opening transaction. */
  flags: number;
}>;

/** «Order Account Layout»: 312 bytes without a maker fee, 344 with one; the offsets start after the discriminator. Null — not an order. */
export function readOrderAccount(data: Uint8Array): RfqOrderAccount | null {
  if (data.length < 312 || !startsWith(data, RFQ_ORDER_ACCOUNT)) return null;
  const body = data.subarray(8);
  return {
    refundWallet: pubkeyAt(body, 0),
    destinationWallet: pubkeyAt(body, 32),
    rentRecipient: pubkeyAt(body, 64),
    maker: pubkeyAt(body, 128),
    inputMint: pubkeyAt(body, 160),
    outputMint: pubkeyAt(body, 192),
    feeAccount: pubkeyAt(body, 224),
    quotedIn: u64At(body, 264),
    quotedOut: u64At(body, 272),
    lastFillableSlot: u64At(body, 280),
    platformFeeUbps: u32At(body, 288),
    flags: body[296]!,
  };
}

const MILLION = 1_000_000n;

export type FillOutcome = Readonly<{ taken: bigint; makerReceives: bigint; fee: bigint; personReceives: bigint; returned: bigint }>;

/**
 * What a whole fill of an escrow gives, by «Fill Pricing»'s table: the input taken, what the maker receives, the
 * platform fee, what the person receives and what returns. `feeOnInput` — the order's flag bit 0.
 */
export function fillOutcomeOf(order: Readonly<{ escrow: bigint; quotedIn: bigint; quotedOut: bigint; platformFeeUbps: number; feeOnInput: boolean }>): FillOutcome | null {
  const ubps = BigInt(order.platformFeeUbps);
  if (order.quotedIn <= 0n || order.escrow <= 0n || ubps < 0n || ubps >= MILLION) return null;
  if (order.feeOnInput) {
    const ceiling = (order.quotedIn * MILLION) / (MILLION - ubps);
    const taken = order.escrow < ceiling ? order.escrow : ceiling;
    const fee = (taken * ubps) / MILLION;
    const makerReceives = taken - fee;
    return { taken, makerReceives, fee, personReceives: (makerReceives * order.quotedOut) / order.quotedIn, returned: order.escrow - taken };
  }
  const taken = order.escrow < order.quotedIn ? order.escrow : order.quotedIn;
  const out = (taken * order.quotedOut) / order.quotedIn;
  const fee = (out * ubps) / MILLION;
  return { taken, makerReceives: taken, fee, personReceives: out - fee, returned: order.escrow - taken };
}
