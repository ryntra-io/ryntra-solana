// Builders the lane's tests share: version-1 transactions shaped as DFlow's RFQ order program states them, the
// program's events and order account byte by byte (`./rfq-program.ts` names the pages), and token accounts as the
// chain holds them. Nothing here reaches a network or holds a key that owns anything.
import { generateKeyPairSync, sign as ed25519Sign } from "node:crypto";

import { getBase58Decoder, getBase58Encoder } from "@solana/kit";

import { buildV1Wire, withV1Signature } from "../../../solana/v1-tx.ts";
import { ATA_PROGRAM, MEMO_PROGRAM } from "./gate.ts";
import { EVENT_TAG, FEE_EVENT, FILL_RFQ_ORDER, OPEN_RFQ_ORDER, RFQ_ORDER_ACCOUNT, RFQ_ORDER_EVENT, RFQ_ORDER_PROGRAMS } from "./rfq-program.ts";

export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const PROGRAM = RFQ_ORDER_PROGRAMS[1];
const BLOCKHASH = "9xf5Q3bD9Gg35xqVzeBSKNQpPJdeBxBj1hmtogPTL7M8";

const encoder = getBase58Encoder();
const decoder = getBase58Decoder();
export const bytesOf = (address) => Uint8Array.from(encoder.encode(address));

export function signer() {
  const pair = generateKeyPairSync("ed25519");
  const spki = pair.publicKey.export({ format: "der", type: "spki" });
  return { pubkey: decoder.decode(new Uint8Array(spki.subarray(spki.length - 32))), privateKey: pair.privateKey };
}
export const fresh = () => signer().pubkey;

const u64 = (value) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);
  return out;
};
const u32 = (value) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
};
const join = (...parts) => Uint8Array.from(parts.flatMap((part) => [...part]));

const READONLY = 0;
const WRITABLE = 1;
const READONLY_SIGNER = 2;
const WRITABLE_SIGNER = 3;
const meta = (address, role = READONLY) => ({ address, role });

/** A cast for one trade: the person, a market maker, the stock, and every account an order of theirs touches. */
export function cast(overrides = {}) {
  const person = signer();
  return {
    person,
    maker: fresh(),
    stock: fresh(),
    order: fresh(),
    vault: fresh(),
    personUsdc: fresh(),
    personStock: fresh(),
    makerReceive: fresh(),
    makerSource: fresh(),
    feeWallet: fresh(),
    feeAccount: fresh(),
    eventAuthority: fresh(),
    program: PROGRAM,
    ...overrides,
  };
}

/**
 * The instructions of an order. `side` — `sell` (the stock for USDC) or `buy`; `fill` — with the maker's fill in the
 * same transaction; every field can be bent by `bend` to make the tampered ones.
 */
export function orderInstructions(c, { side = "sell", fill = true, amount = 50_000_000n, quotedIn = amount, quotedOut = 17_510_237_444n, fee = true, bend = {} } = {}) {
  const inputMint = bend.inputMint ?? (side === "sell" ? c.stock : USDC);
  const outputMint = bend.outputMint ?? (side === "sell" ? USDC : c.stock);
  const source = side === "sell" ? c.personStock : c.personUsdc;
  const destination = side === "sell" ? c.personUsdc : c.personStock;
  const person = c.person.pubkey;
  const open = {
    programAddress: c.program,
    accounts: [meta(person, WRITABLE_SIGNER), meta(source, WRITABLE), meta(inputMint), meta(c.order, WRITABLE), meta(c.vault, WRITABLE), meta(outputMint), meta(c.feeAccount, WRITABLE), meta(SYSTEM_PROGRAM), meta(c.eventAuthority), meta(c.program)],
    data: join(bend.openDiscriminator ?? OPEN_RFQ_ORDER, u64(7), u64(amount), bytesOf(c.maker), u64(quotedIn), u64(quotedOut), u64(476_372_550), u32(1000), [fill ? 2 : 0, 0, 0]),
  };
  const createAccount = {
    programAddress: ATA_PROGRAM,
    accounts: [meta(bend.ataPayer ?? person, WRITABLE_SIGNER), meta(destination, WRITABLE), meta(bend.ataWallet ?? person), meta(outputMint), meta(SYSTEM_PROGRAM), meta(TOKEN_PROGRAM)],
    data: Uint8Array.from([1]),
  };
  const instructions = [createAccount, open];
  if (fill) {
    const accounts = [
      meta(c.maker, bend.makerWritable ? WRITABLE_SIGNER : READONLY_SIGNER),
      meta(bend.fillOrder ?? c.order, WRITABLE),
      meta(c.vault, WRITABLE),
      meta(inputMint, WRITABLE),
      meta(outputMint),
      meta(TOKEN_2022_PROGRAM),
      meta(TOKEN_PROGRAM),
      meta(destination, WRITABLE),
      meta(bend.destinationWallet ?? person),
      meta(source, WRITABLE),
      meta(bend.refundWallet ?? person),
      meta(bend.rentRecipient ?? person, WRITABLE_SIGNER),
      meta(c.makerReceive, WRITABLE),
      meta(c.makerSource, WRITABLE),
      meta(ATA_PROGRAM),
      meta(SYSTEM_PROGRAM),
      meta(c.eventAuthority),
      meta(c.program),
    ];
    if (fee) accounts.push(meta(bend.feeRecipient ?? c.feeAccount, WRITABLE));
    instructions.push({ programAddress: c.program, accounts, data: join(FILL_RFQ_ORDER, u64(bend.fillQuotedIn ?? quotedIn), u64(bend.fillQuotedOut ?? quotedOut)) });
  }
  if (bend.extra) instructions.push(...bend.extra);
  instructions.push({ programAddress: MEMO_PROGRAM, accounts: [], data: new TextEncoder().encode("ryntra") });
  return { instructions, inputMint, outputMint, source, destination };
}

export function wireOf(c, instructions, priorityFeeLamports = 1_347n) {
  return buildV1Wire({ owner: c.person.pubkey, instructions, blockhash: BLOCKHASH, lastValidBlockHeight: 454_384_160, limits: { computeUnitLimit: 200_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024, priorityFeeLamports } });
}

/** A call no order carries: another signer's token transfer, a system transfer, a foreign program. */
export const extraSigner = (address) => ({ programAddress: MEMO_PROGRAM, accounts: [meta(address, READONLY_SIGNER)], data: new TextEncoder().encode("x") });
export const foreignCall = (program, person) => ({ programAddress: program, accounts: [meta(person, WRITABLE_SIGNER)], data: Uint8Array.from([1, 2, 3]) });
export const approveCall = (account, delegate, person) => ({ programAddress: TOKEN_PROGRAM, accounts: [meta(account, WRITABLE), meta(delegate), meta(person, READONLY_SIGNER)], data: join([4], u64(1_000_000)) });

/** The person's signature on a wire, as her wallet leaves it. */
export function signedBy(wireBase64, who) {
  const bytes = Uint8Array.from(Buffer.from(wireBase64, "base64"));
  /* The message is everything before the signatures at the tail of a version-1 wire. */
  return import("../../../solana/swap-wire.ts").then(({ decodeSwapWire }) => {
    const decoded = decodeSwapWire(bytes);
    const signature = new Uint8Array(ed25519Sign(null, Buffer.from(decoded.wire.messageBytes), who.privateKey));
    return Buffer.from(withV1Signature(bytes, who.pubkey, signature)).toString("base64");
  });
}

/* ------------------------------------------------------------------ the chain's side */

/** A token account of either program as the chain holds it. */
export function tokenAccount({ mint, owner, amount, program = TOKEN_PROGRAM, delegate = null, closeAuthority = null, frozen = false }) {
  const data = new Uint8Array(165);
  data.set(bytesOf(mint), 0);
  data.set(bytesOf(owner), 32);
  data.set(u64(amount), 64);
  if (delegate) {
    data.set(u32(1), 72);
    data.set(bytesOf(delegate), 76);
  }
  data[108] = frozen ? 2 : 1;
  if (closeAuthority) {
    data.set(u32(1), 129);
    data.set(bytesOf(closeAuthority), 133);
  }
  return { owner: program, lamports: 2_039_280n, data };
}

export const wallet = (lamports) => ({ owner: SYSTEM_PROGRAM, lamports: BigInt(lamports), data: new Uint8Array(0) });

/** An `RfqOrderEvent` as the program emits it: the 16-byte prefix and the 279 bytes of «Order Event Byte Layout». */
export function orderEvent(fields) {
  const body = new Uint8Array(279);
  body[0] = fields.eventType;
  body.set(bytesOf(fields.order), 3);
  body.set(bytesOf(fields.maker), 35);
  body.set(bytesOf(fields.refundWallet), 67);
  body.set(bytesOf(fields.destinationWallet), 99);
  body.set(bytesOf(fields.inputMint), 131);
  body.set(u64(fields.inputAmount ?? 0), 163);
  body.set(bytesOf(fields.outputMint), 171);
  body.set(u64(fields.outputAmount ?? 0), 203);
  body.set(bytesOf(fields.feeMint ?? SYSTEM_PROGRAM), 211);
  body.set(u64(fields.feeAmount ?? 0), 243);
  body.set(u64(fields.refundAmount ?? 0), 251);
  body.set(u64(fields.quotedIn ?? 0), 259);
  body.set(u64(fields.quotedOut ?? 0), 267);
  body.set(u32(fields.platformFeeUbps ?? 0), 275);
  return join(EVENT_TAG, RFQ_ORDER_EVENT, body);
}

export const feeEvent = ({ account, mint, amount }) => join(EVENT_TAG, FEE_EVENT, bytesOf(account), bytesOf(mint), u64(amount));

/** An order's account by «Order Account Layout»: 312 bytes, without a maker fee. */
export function orderAccount(fields, program = PROGRAM) {
  const body = new Uint8Array(304);
  body.set(bytesOf(fields.refundWallet), 0);
  body.set(bytesOf(fields.destinationWallet), 32);
  body.set(bytesOf(fields.rentRecipient ?? fields.refundWallet), 64);
  body.set(bytesOf(fields.tokenAuthority ?? fields.refundWallet), 96);
  body.set(bytesOf(fields.maker), 128);
  body.set(bytesOf(fields.inputMint), 160);
  body.set(bytesOf(fields.outputMint), 192);
  body.set(bytesOf(fields.feeAccount ?? SYSTEM_PROGRAM), 224);
  body.set(u64(fields.quotedIn), 264);
  body.set(u64(fields.quotedOut), 272);
  body.set(u64(fields.lastFillableSlot ?? 476_372_550), 280);
  body.set(u32(fields.platformFeeUbps ?? 0), 288);
  body[296] = fields.flags ?? 0;
  return { owner: program, lamports: 3_062_400n, data: join(RFQ_ORDER_ACCOUNT, body) };
}
