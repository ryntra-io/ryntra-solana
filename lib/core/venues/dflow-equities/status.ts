/**
 * Where an equity order stands, as the lane's door tells the ticket — the same shape the ticket already follows a
 * stock's order in (`city/lib/trade/sunrise.ts`, `standOf`): a status, whether it is over, and the order with what it
 * delivered and what it gave back.
 *
 * Two sources, each read where it is the truth. An order that fills later is DFlow's to report («Get Order Status»:
 * `pending` → `open` → `pendingClose` → `closed`, or `failed`, or `expired`); an order filled in the transaction that
 * opens it has no status at DFlow («a `sync` response has nothing to track») and is read from the chain — the
 * signature's fate and the order program's `Fill` event in it («Parse Equity Onchain Fills»).
 *
 * Pure.
 */

import type { DFlowOrderStatus } from "../../../solana/dflow.ts";
import { ORDER_EVENT_TYPES, type RfqOrderEvent } from "./rfq-program.ts";

/** One order as the ticket reads it: `OPEN` — placed, waiting for its fill; then how it ended. */
export type EquityOrderLine = Readonly<{
  orderId: string;
  type: "fill" | "escrow";
  status: "OPEN" | "FILLED" | "PARTIALLY_FILLED" | "REFUNDED";
  details: Readonly<{ openTxHash?: string; fillTxHash?: string; refundTxHash?: string; deliveredAmountRaw?: string; returnedAmountRaw?: string }>;
}>;

/** `SUBMITTED` — on its way; `CONFIRMED` — on the chain; `UNKNOWN` — nobody could say this time. */
export type EquityStand = Readonly<{ status: "SUBMITTED" | "CONFIRMED" | "UNKNOWN"; done: boolean; orders: readonly EquityOrderLine[] }>;

/** An end with no trade: the transaction landed and failed, or never landed and no longer can. */
export type EquityEnd = Readonly<{ end: "TRANSACTION_FAILED" | "TRANSACTION_EXPIRED" }>;

const sum = (values: readonly string[]): bigint => values.reduce((total, value) => total + BigInt(value), 0n);

/**
 * An order that fills later, by DFlow's own word of it. `closed` reports what happened to the input in `fills` and
 * `reverts`: filled, filled with input returned, or not filled and the input returned.
 */
export function escrowStandOf(status: DFlowOrderStatus, order: Readonly<{ id: string; openSignature: string; inputMint: string }>): EquityStand | EquityEnd {
  const line = (state: EquityOrderLine["status"], details: EquityOrderLine["details"] = {}): EquityOrderLine => ({ orderId: order.id, type: "escrow", status: state, details: { openTxHash: order.openSignature, ...details } });
  switch (status.status) {
    case "pending":
      return { status: "SUBMITTED", done: false, orders: [] };
    case "failed":
      return { end: "TRANSACTION_FAILED" };
    case "expired":
      return { end: "TRANSACTION_EXPIRED" };
    case "open":
    case "pendingClose":
      /* `pendingClose`: nothing more can fill, and the input is not back yet — still hers, still shown as placed. */
      return { status: "CONFIRMED", done: false, orders: [line("OPEN")] };
    case "closed": {
      const returned = sum(status.reverts.filter((revert) => revert.mint === order.inputMint).map((revert) => revert.amountRaw));
      const back = returned > 0n ? { returnedAmountRaw: returned.toString(), refundTxHash: status.reverts[0]?.signature } : {};
      if (status.fills.length === 0) return { status: "CONFIRMED", done: true, orders: [line("REFUNDED", back)] };
      const delivered = sum(status.fills.map((fill) => fill.outAmountRaw));
      return { status: "CONFIRMED", done: true, orders: [line(returned > 0n ? "PARTIALLY_FILLED" : "FILLED", { fillTxHash: status.fills[0]!.signature, deliveredAmountRaw: delivered.toString(), ...back })] };
    }
  }
}

/** The `Fill` event of an order among a landed transaction's events, when it paid this person. */
export function fillEventOf(events: readonly RfqOrderEvent[], order: Readonly<{ id: string | null; person: string }>): RfqOrderEvent | null {
  return events.find((event) => event.eventType === ORDER_EVENT_TYPES.fill && event.destinationWallet === order.person && (order.id === null || event.order === order.id)) ?? null;
}

/**
 * An order that fills later and whose account the chain no longer holds — read from the transactions that closed it,
 * when DFlow does not say: what its `Fill` events delivered to the person, and what its `Fill`, `Cancel` and `Expire`
 * events gave back. No such event read — over all the same: the account is gone, so nothing of hers is in it.
 */
export function closedStandOf(closing: readonly Readonly<{ signature: string; events: readonly RfqOrderEvent[] }>[], order: Readonly<{ id: string; openSignature: string; person: string }>): EquityStand {
  let delivered = 0n;
  let returned = 0n;
  let fillTxHash: string | undefined;
  let refundTxHash: string | undefined;
  for (const { signature, events } of closing) {
    for (const event of events) {
      if (event.order !== order.id) continue;
      if (event.eventType === ORDER_EVENT_TYPES.fill && event.destinationWallet === order.person) {
        delivered += event.outputAmount;
        fillTxHash ??= signature;
      }
      if ((event.eventType === ORDER_EVENT_TYPES.fill || event.eventType === ORDER_EVENT_TYPES.cancel || event.eventType === ORDER_EVENT_TYPES.expire) && event.refundAmount > 0n && event.refundWallet === order.person) {
        returned += event.refundAmount;
        refundTxHash ??= signature;
      }
    }
  }
  const back = returned > 0n ? { returnedAmountRaw: returned.toString(), refundTxHash } : {};
  const line = (state: EquityOrderLine["status"], details: EquityOrderLine["details"]): EquityOrderLine => ({ orderId: order.id, type: "escrow", status: state, details: { openTxHash: order.openSignature, ...details } });
  if (fillTxHash) return { status: "CONFIRMED", done: true, orders: [line(returned > 0n ? "PARTIALLY_FILLED" : "FILLED", { fillTxHash, deliveredAmountRaw: delivered.toString(), ...back })] };
  if (refundTxHash) return { status: "CONFIRMED", done: true, orders: [line("REFUNDED", back)] };
  return { status: "CONFIRMED", done: true, orders: [] };
}

/**
 * An order filled in the transaction that opens it: landed — filled, with what the `Fill` event says it delivered and
 * returned («A trade can fill in full or in part under either mode») where the node gave the events; landed and failed
 * — only the network fee moved; not seen — on its way while its blockhash lives, over once it does not.
 */
export function fillStandOf(
  read: Readonly<{ fate: "landed" | "failed" | "unseen"; blockhashAlive: boolean; relayed: boolean; fill: RfqOrderEvent | null }>,
  order: Readonly<{ id: string; signature: string }>,
): EquityStand | EquityEnd {
  if (read.fate === "failed") return { end: "TRANSACTION_FAILED" };
  if (read.fate === "unseen") return read.blockhashAlive ? { status: read.relayed ? "SUBMITTED" : "UNKNOWN", done: false, orders: [] } : { end: "TRANSACTION_EXPIRED" };
  const fill = read.fill;
  const details = fill
    ? { fillTxHash: order.signature, deliveredAmountRaw: fill.outputAmount.toString(), ...(fill.refundAmount > 0n ? { returnedAmountRaw: fill.refundAmount.toString() } : {}) }
    : { fillTxHash: order.signature };
  return { status: "CONFIRMED", done: true, orders: [{ orderId: order.id, type: "fill", status: fill && fill.refundAmount > 0n ? "PARTIALLY_FILLED" : "FILLED", details }] };
}

/**
 * What a fill owed the person and did not deliver, raw; null — whole, or not known. The part that filled is owed the
 * ticket's price for that part, rounded down — the same hold the other exchange lane keeps (`fillShortfallOf`).
 */
export function shortfallOf(ticket: Readonly<{ paidRaw: string; leastRaw: string }>, line: EquityOrderLine | undefined): string | null {
  const delivered = line?.details.deliveredAmountRaw;
  if (!line || delivered === undefined) return null;
  const paid = BigInt(ticket.paidRaw);
  const returned = BigInt(line.details.returnedAmountRaw ?? "0");
  const filled = paid > returned ? paid - returned : 0n;
  const owed = paid > 0n ? (BigInt(ticket.leastRaw) * filled) / paid : 0n;
  return BigInt(delivered) >= owed ? null : (owed - BigInt(delivered)).toString();
}
