/**
 * The gate a Sunrise `rfq-fill` transaction passes before it reaches the person's wallet: the same four
 * promises the swap's gate keeps (`lib/core/solana-swap/guard.ts`, read as the model, never changed), held here on
 * Sunrise's own shape of transaction:
 *
 * 1. **the payer and the receiver are the person** — the fee payer is the person's wallet; every coin that comes back,
 *    comes back to the person's own token accounts (nobody else's balance of the person's coins is touched);
 * 2. **what goes in is not more than was typed** — the quote spends at most the amount asked (a buy may round down to
 *    a size the solver can deliver, never up), and the simulation of these exact bytes takes no more of the input coin
 *    from the person than the quote says;
 * 3. **what comes out is not less than the minimum** — where the fill lands in the same transaction (a sell, as the
 *    docs say), the simulated output is at least the quote's `toAmount`; where it lands later (a buy: the order holds the
 *    USDC until a solver fills it), the fill is read back from Sunrise and held to the same figure
 *    (`fillShortfallOf`);
 * 4. **the fee is not more than was shown** — the quote echoes exactly the rate and the wallet Ryntra asked for, and
 *    nothing else of the person's leaves: no other coin, no approval to anyone, no change of an account's owner, and
 *    no more SOL than the network fee and the rent of the accounts the order opens.
 *
 * Why a simulation and not only the bytes: Sunrise's order program is not named in its docs, and any program the
 * person signs for can move her coins by a cross-program call. So the bytes are read for what they can say (the
 * version, the payer, the signers, the direct token and system calls, the priority fee), and the effects — every
 * static account before and after, read from the chain and from the simulation of these very bytes — say the rest.
 * A deployment that knows the program pins it (`RYNTRA_SUNRISE_PROGRAMS`): then any other program is refused too.
 *
 * Pure: no I/O, no clock. The reads are `./gate.server.ts`.
 */

import { decodeSwapWire, decodeCanonicalWireBase64, type DecodedSwapWire } from "../../../solana/swap-wire.ts";
import { SUNRISE_RFQ_ROUTE, type SunriseQuote } from "./types.ts";

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const MEMO_V1_PROGRAM = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";

/** The most a Sunrise transaction may ask the person to pay in priority, lamports — the swap lanes' own ceiling. */
export const SUNRISE_PRIORITY_CEILING_LAMPORTS = 300_000n;
/** Lamports per signature: Solana's base fee. */
export const SIGNATURE_FEE_LAMPORTS = 5_000n;
/**
 * The most SOL the person may put into the accounts the order opens (rent), lamports. An order account and two token
 * accounts at Solana's rent cost well under this; the docs: «a small one-time SOL rent cost», refunded when the order
 * closes. Anything above is not an order's rent.
 */
export const SUNRISE_RENT_CEILING_LAMPORTS = 20_000_000n;

const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);
const KNOWN_PROGRAMS = new Set([SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM, MEMO_V1_PROGRAM]);

/* SPL Token (and Token-2022 — the same tags) instructions by their first byte. */
const TOKEN_TRANSFER = 3;
const TOKEN_APPROVE = 4;
const TOKEN_REVOKE = 5;
const TOKEN_SET_AUTHORITY = 6;
const TOKEN_BURN = 8;
const TOKEN_CLOSE = 9;
const TOKEN_FREEZE = 10;
const TOKEN_TRANSFER_CHECKED = 12;
const TOKEN_APPROVE_CHECKED = 13;
const TOKEN_BURN_CHECKED = 15;

/** What Ryntra asked Sunrise for, and what it showed the person. */
export type SunriseAsk = Readonly<{
  person: string;
  inputMint: string;
  outputMint: string;
  /** What the person typed, raw units of the input coin. */
  fromAmountRaw: string;
  /** The fee Ryntra asked for: its rate and wallet; bps 0 — none. */
  fee: Readonly<{ bps: number; recipient: string | null }>;
  /** Programs a deployment pins as Sunrise's own; empty — none pinned (the simulation alone judges them). */
  pinnedPrograms?: readonly string[];
}>;

export type SunriseGateCode =
  | "NOT_RFQ"
  | "QUOTE_MISMATCH"
  | "AMOUNT_OVER_ASK"
  | "FEE_MISMATCH"
  | "NO_TRANSACTION"
  | "UNREADABLE"
  | "NOT_V1"
  | "PAYER_NOT_PERSON"
  | "PERSON_NOT_SIGNER"
  | "LOOKUP_TABLE"
  | "PRIORITY_OVER_CEILING"
  | "TOKEN_CALL"
  | "SYSTEM_CALL"
  | "PROGRAM_NOT_PINNED";

export type SunriseBytesVerdict =
  | Readonly<{
      ok: true;
      wire: DecodedSwapWire;
      /** The message's own bytes: what the person signs and the execute door holds the signed bytes to. */
      messageBytes: Uint8Array;
      /** Every static account — the simulation reads each before and after. */
      accounts: readonly string[];
      /** Programs the transaction calls that Ryntra does not know by name — Sunrise's order program among them. */
      foreignPrograms: readonly string[];
      /** The network fee the person pays at most: signatures and priority, lamports. */
      networkFeeLamports: bigint;
    }>
  | Readonly<{ ok: false; code: SunriseGateCode; reason: string }>;

const refuse = (code: SunriseGateCode, reason: string) => ({ ok: false as const, code, reason });
const RAW = /^[1-9]\d{0,38}$/;

/** The quote as Ryntra asked it: the route, the coins, the amount, the fee. Bytes come after. */
export function quoteRefusal(quote: Pick<SunriseQuote, "routeName" | "fromToken" | "toToken" | "fromAmount" | "toAmount" | "integratorFee">, ask: SunriseAsk): Readonly<{ code: SunriseGateCode; reason: string }> | null {
  if (quote.routeName !== SUNRISE_RFQ_ROUTE) return { code: "NOT_RFQ", reason: "Only the rfq-fill route is taken from Sunrise." };
  if (quote.fromToken !== ask.inputMint || quote.toToken !== ask.outputMint) return { code: "QUOTE_MISMATCH", reason: "The quote is for other coins." };
  if (!RAW.test(quote.fromAmount) || !RAW.test(quote.toAmount) || !RAW.test(ask.fromAmountRaw)) return { code: "QUOTE_MISMATCH", reason: "The quote's amounts are not whole positive numbers." };
  if (BigInt(quote.fromAmount) > BigInt(ask.fromAmountRaw)) return { code: "AMOUNT_OVER_ASK", reason: "The quote spends more than was typed." };
  const fee = quote.integratorFee;
  const echoed = fee ? fee.bps : 0;
  if (echoed !== ask.fee.bps) return { code: "FEE_MISMATCH", reason: "The quote's fee rate is not the one shown." };
  if (ask.fee.bps > 0 && fee?.recipient !== ask.fee.recipient) return { code: "FEE_MISMATCH", reason: "The quote's fee goes to another wallet." };
  return null;
}

const u64At = (data: Uint8Array, offset: number): bigint | null => {
  if (data.length < offset + 8) return null;
  let value = 0n;
  for (let index = 7; index >= 0; index -= 1) value = (value << 8n) | BigInt(data[offset + index]!);
  return value;
};

/**
 * The bytes of a Sunrise transaction, read for what they can say before any simulation. `quote` is checked first
 * (`quoteRefusal`); the bytes are the quote's `unsignedTransaction`, base64.
 */
export function sunriseBytesVerdict(wireBase64: string | undefined, ask: SunriseAsk): SunriseBytesVerdict {
  if (!wireBase64) return refuse("NO_TRANSACTION", "Sunrise gave no transaction to sign.");
  const bytes = decodeCanonicalWireBase64(wireBase64);
  if (!bytes) return refuse("UNREADABLE", "The transaction is not canonical base64.");
  const decoded = decodeSwapWire(bytes);
  if (!decoded.ok) return refuse(decoded.kind === "VERSION_UNSUPPORTED" ? "NOT_V1" : "UNREADABLE", decoded.reason);
  const wire = decoded.wire;
  /* The docs: «The quote's transaction is a Solana v1 transaction» — and no other shape is taken. */
  if (wire.version !== 1) return refuse("NOT_V1", "A Sunrise order is a version-1 transaction; this one is not.");
  if (wire.addressTableLookups.length > 0) return refuse("LOOKUP_TABLE", "The transaction reads a lookup table.");
  const accounts = wire.staticAccounts;
  if (accounts[0] !== ask.person) return refuse("PAYER_NOT_PERSON", "The person's wallet does not pay this transaction.");
  const signers = accounts.slice(0, wire.header.numSignerAccounts);
  if (!signers.includes(ask.person)) return refuse("PERSON_NOT_SIGNER", "The person's wallet does not sign this transaction.");

  const priority = wire.v1Config?.priorityFeeLamports ?? 0n;
  let budgetPriority = 0n;
  let budgetUnits: bigint | null = null;
  let systemLamports = 0n;
  const foreign = new Set<string>();
  for (const instruction of wire.instructions) {
    const program = accounts[instruction.programAddressIndex];
    if (!program) return refuse("UNREADABLE", "An instruction names a program the message does not hold.");
    const keys = instruction.accountIndices.map((index) => accounts[index]);
    const data = instruction.data;
    if (program === COMPUTE_BUDGET_PROGRAM) {
      /* A v1 message carries its limits in its config; a compute-budget call beside it is read the same way. */
      if (data[0] === 2 && data.length >= 5) budgetUnits = BigInt(new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, true));
      else if (data[0] === 3) budgetPriority = u64At(data, 1) ?? 0n;
      continue;
    }
    if (TOKEN_PROGRAMS.has(program)) {
      const tag = data[0];
      /* Where the person is the authority of a token call, only a transfer of the input coin and a close back to her own wallet pass. */
      const authorityAt =
        tag === TOKEN_TRANSFER ? 2 : tag === TOKEN_TRANSFER_CHECKED ? 3 : tag === TOKEN_APPROVE ? 2 : tag === TOKEN_APPROVE_CHECKED ? 3 : tag === TOKEN_REVOKE ? 1 : tag === TOKEN_SET_AUTHORITY ? 1 : tag === TOKEN_BURN ? 2 : tag === TOKEN_BURN_CHECKED ? 2 : tag === TOKEN_CLOSE ? 2 : tag === TOKEN_FREEZE ? 2 : -1;
      if (authorityAt < 0 || keys[authorityAt] !== ask.person) continue;
      if (tag === TOKEN_APPROVE || tag === TOKEN_APPROVE_CHECKED) return refuse("TOKEN_CALL", "The transaction approves someone to spend the person's coins.");
      if (tag === TOKEN_SET_AUTHORITY) return refuse("TOKEN_CALL", "The transaction hands an account of the person's to someone else.");
      if (tag === TOKEN_BURN || tag === TOKEN_BURN_CHECKED || tag === TOKEN_FREEZE) return refuse("TOKEN_CALL", "The transaction burns or freezes the person's coins.");
      if (tag === TOKEN_CLOSE && keys[1] !== ask.person) return refuse("TOKEN_CALL", "The transaction closes an account of the person's to someone else.");
      if (tag === TOKEN_TRANSFER_CHECKED && keys[1] !== ask.inputMint) return refuse("TOKEN_CALL", "The transaction moves a coin of the person's that is not the one she pays with.");
      continue;
    }
    if (program === SYSTEM_PROGRAM) {
      if (keys[0] !== ask.person) continue;
      const tag = data.length >= 4 ? data[0]! | (data[1]! << 8) | (data[2]! << 16) | (data[3]! << 24) : -1;
      /* From the person's wallet: only an account opened (its rent) or SOL moved, and only as much as an order's rent. */
      if (tag !== 0 && tag !== 2) return refuse("SYSTEM_CALL", "The transaction changes the person's wallet account.");
      systemLamports += u64At(data, 4) ?? SUNRISE_RENT_CEILING_LAMPORTS + 1n;
      if (systemLamports > SUNRISE_RENT_CEILING_LAMPORTS) return refuse("SYSTEM_CALL", "The transaction moves more SOL than an order's rent.");
      continue;
    }
    if (KNOWN_PROGRAMS.has(program)) continue;
    foreign.add(program);
  }
  const pinned = ask.pinnedPrograms ?? [];
  if (pinned.length > 0) {
    const stranger = [...foreign].find((program) => !pinned.includes(program));
    if (stranger) return refuse("PROGRAM_NOT_PINNED", "The transaction calls a program that is not Sunrise's.");
  }
  const units = wire.v1Config?.computeUnitLimit !== null && wire.v1Config?.computeUnitLimit !== undefined ? BigInt(wire.v1Config.computeUnitLimit) : budgetUnits;
  const budgetFee = units !== null ? (units * budgetPriority) / 1_000_000n : 0n;
  const priorityLamports = priority + budgetFee;
  if (priorityLamports > SUNRISE_PRIORITY_CEILING_LAMPORTS) return refuse("PRIORITY_OVER_CEILING", "The transaction's priority fee is above the ceiling.");
  return {
    ok: true,
    wire,
    messageBytes: wire.messageBytes,
    accounts,
    foreignPrograms: [...foreign],
    networkFeeLamports: SIGNATURE_FEE_LAMPORTS * BigInt(Math.max(1, wire.header.numSignerAccounts)) + priorityLamports,
  };
}

/* ------------------------------------------------------------------ effects: every static account, before and after */

/** An account as the chain holds it now (`pre`) and as the simulation of these bytes leaves it (`post`); null — none. */
export type AccountState = Readonly<{ owner: string; lamports: bigint; data: Uint8Array }> | null;
export type AccountBeforeAfter = Readonly<{ address: string; pre: AccountState; post: AccountState }>;

export type TokenAccountView = Readonly<{ mint: string; owner: string; amount: bigint; delegate: string | null }>;

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Of(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let out = "";
  while (value > 0n) {
    out = BASE58[Number(value % 58n)] + out;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = `1${out}`;
  }
  return out;
}

/** A token account of either program as it lies: its mint, owner, amount and delegate. Null — not a token account. */
export function tokenAccountOf(state: AccountState): TokenAccountView | null {
  if (!state || !TOKEN_PROGRAMS.has(state.owner) || state.data.length < 165) return null;
  const data = state.data;
  /* Token-2022 marks an account at byte 165 (2); a mint is 82 bytes or carries 1 there. */
  if (state.owner === TOKEN_2022_PROGRAM && data.length > 165 && data[165] !== 2) return null;
  const delegateSet = data[72] === 1 && data[73] === 0 && data[74] === 0 && data[75] === 0;
  return {
    mint: base58Of(data.subarray(0, 32)),
    owner: base58Of(data.subarray(32, 64)),
    amount: u64At(data, 64) ?? 0n,
    delegate: delegateSet ? base58Of(data.subarray(76, 108)) : null,
  };
}

export type SunriseEffects = Readonly<{
  /** The person's change in each coin, raw: negative — out of her accounts. */
  deltas: Readonly<Record<string, string>>;
  lamportDelta: string;
}>;

export type SunriseEffectsVerdict =
  | Readonly<{ ok: true; effects: SunriseEffects; filledNow: boolean }>
  | Readonly<{ ok: false; code: "INPUT_OVER_QUOTE" | "OTHER_COIN_OUT" | "OUTPUT_SHORT" | "APPROVAL" | "OWNER_CHANGED" | "SOL_OVER_CEILING" | "ACCOUNT_UNREAD"; reason: string }>;

/**
 * The effects of the simulated bytes on the person: what left her accounts and what came in, held to the quote.
 * `accounts` — every static account the message holds, before (the chain) and after (the simulation).
 */
export function sunriseEffectsVerdict(
  accounts: readonly AccountBeforeAfter[],
  ask: SunriseAsk,
  quote: Pick<SunriseQuote, "fromAmount" | "toAmount">,
  networkFeeLamports: bigint,
): SunriseEffectsVerdict {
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
        /* Closed in the transaction: its whole balance left. Its rent goes wherever the close said — the bytes allowed only her wallet. */
        deltas.set(before.mint, (deltas.get(before.mint) ?? 0n) - before.amount);
        continue;
      }
      if (after.owner !== ask.person) return { ok: false, code: "OWNER_CHANGED", reason: "An account of the person's changes hands." };
      if (after.delegate !== null && after.delegate !== before.delegate) return { ok: false, code: "APPROVAL", reason: "Someone is approved to spend the person's coins." };
      deltas.set(before.mint, (deltas.get(before.mint) ?? 0n) + after.amount - before.amount);
      continue;
    }
    if (!before && after && after.owner === ask.person) {
      if (after.delegate !== null) return { ok: false, code: "APPROVAL", reason: "Someone is approved to spend the person's coins." };
      deltas.set(after.mint, (deltas.get(after.mint) ?? 0n) + after.amount);
    }
  }
  const spent = -(deltas.get(ask.inputMint) ?? 0n);
  if (spent > BigInt(quote.fromAmount)) return { ok: false, code: "INPUT_OVER_QUOTE", reason: "More of the coin she pays with leaves than the quote says." };
  for (const [mint, delta] of deltas) {
    if (mint !== ask.inputMint && delta < 0n) return { ok: false, code: "OTHER_COIN_OUT", reason: "A coin of the person's other than the one she pays with leaves." };
  }
  const got = deltas.get(ask.outputMint) ?? 0n;
  /* A fill in the same transaction (a sell, as the docs say) is held to the quote now; a buy is filled later and held then. */
  const filledNow = got > 0n;
  if (filledNow && got < BigInt(quote.toAmount)) return { ok: false, code: "OUTPUT_SHORT", reason: "She would get less than the quote says." };
  if (-lamportDelta > networkFeeLamports + SUNRISE_RENT_CEILING_LAMPORTS) return { ok: false, code: "SOL_OVER_CEILING", reason: "More SOL leaves than the network fee and an order's rent." };
  return {
    ok: true,
    filledNow,
    effects: { deltas: Object.fromEntries([...deltas].map(([mint, delta]) => [mint, delta.toString()])), lamportDelta: lamportDelta.toString() },
  };
}

/**
 * A fill read back from Sunrise, held to what the person was shown: what it delivered (and what it returned of a part
 * that did not fill) against the quote's `toAmount` for the part that did. Null — whole; otherwise the shortfall, raw.
 */
export function fillShortfallOf(
  quote: Pick<SunriseQuote, "fromAmount" | "toAmount">,
  fill: Readonly<{ deliveredAmountRaw?: string; returnedAmountRaw?: string }>,
): bigint | null {
  const delivered = /^\d+$/.test(fill.deliveredAmountRaw ?? "") ? BigInt(fill.deliveredAmountRaw!) : null;
  if (delivered === null) return null;
  const from = BigInt(quote.fromAmount);
  const returned = /^\d+$/.test(fill.returnedAmountRaw ?? "") ? BigInt(fill.returnedAmountRaw!) : 0n;
  const filled = from > returned ? from - returned : 0n;
  /* The part that filled is owed the quote's price for that part, rounded down. */
  const owed = from > 0n ? (BigInt(quote.toAmount) * filled) / from : 0n;
  return delivered >= owed ? null : owed - delivered;
}
