/**
 * What a prediction transaction did to the person's own accounts in the mainnet simulation, judged: the bytes passed
 * the byte check, and here the chain says what they move.
 *
 * - a buy takes exactly the amount the person typed from the person's account of the pay coin, and the same amount
 *   reaches the order's escrow;
 * - a sell and a claim take nothing of the pay coin (a claim pays into the person's account);
 * - the person's account of the pay coin is still the person's afterwards: the person is its owner, and nobody has
 *   gained leave to spend from it;
 * - SOL leaves the person's wallet only for the network fee, the priority under Ryntra's ceiling and the rent of the
 *   accounts the trade opens, which comes back when they close.
 *
 * Pure: balances in, a verdict out.
 */

/** Who holds a token account: its owner, and whoever has leave to spend from it and how much (32-byte keys as hex). */
export type Holder = Readonly<{ owner: string; delegate: string | null; delegated: bigint }>;

export type Balances = Readonly<{
  pay: bigint | null;
  escrow: bigint | null;
  sol: bigint | null;
  /** The holder of the person's account of the pay coin; null where the account is not there. */
  holder: Holder | null;
}>;

export type EffectsExpect = Readonly<{
  action: "buy" | "sell" | "claim";
  /** The person, 32 bytes as hex: the owner the pay account must keep. */
  owner: string;
  /** A buy: exactly what leaves the person's account, raw units. */
  depositRaw: bigint;
  /** The most SOL the trade may take, lamports: fee, priority and rent together. */
  solCeiling: bigint;
}>;

export type EffectsVerdict =
  | Readonly<{ ok: true; payDelta: bigint; solDelta: bigint }>
  | Readonly<{ ok: false; reason: "PAY" | "ESCROW" | "SOL" | "HOLDER" | "UNREAD" }>;

/** A token account's amount from its raw data: bytes 64…72, little-endian. */
export function tokenAmountOf(data: Uint8Array | null): bigint | null {
  if (!data || data.length < 72) return null;
  return Buffer.from(data).readBigUInt64LE(64);
}

/**
 * A token account's holder from its raw data: the owner is bytes 32…64; a delegate is set when the four bytes at 72
 * say so, its key is bytes 76…108, and what it may still spend is bytes 121…129.
 */
export function tokenHolderOf(data: Uint8Array | null): Holder | null {
  if (!data || data.length < 165) return null;
  const bytes = Buffer.from(data);
  const set = bytes.readUInt32LE(72) !== 0;
  return { owner: bytes.subarray(32, 64).toString("hex"), delegate: set ? bytes.subarray(76, 108).toString("hex") : null, delegated: set ? bytes.readBigUInt64LE(121) : 0n };
}

/** Whether the account is the person's own after the trade, with no leave to spend that was not there before it. */
function stillOwn(before: Holder | null, after: Holder, owner: string): boolean {
  if (after.owner !== owner) return false;
  if (after.delegate === null) return true;
  return before !== null && before.delegate === after.delegate && after.delegated <= before.delegated;
}

export function judgeEffects(before: Balances, after: Balances, expect: EffectsExpect): EffectsVerdict {
  if (after.sol === null || before.sol === null) return { ok: false, reason: "UNREAD" };
  const solDelta = after.sol - before.sol;
  if (-solDelta > expect.solCeiling) return { ok: false, reason: "SOL" };
  const payBefore = before.pay ?? 0n;
  const payAfter = after.pay ?? 0n;
  const payDelta = payAfter - payBefore;
  if (expect.action === "buy") {
    if (payDelta !== -expect.depositRaw) return { ok: false, reason: "PAY" };
    if ((after.escrow ?? 0n) - (before.escrow ?? 0n) !== expect.depositRaw) return { ok: false, reason: "ESCROW" };
  } else if (payDelta < 0n) return { ok: false, reason: "PAY" };
  // The account the money sits in: read where it holds anything or was paid from, and still the person's own.
  if (!after.holder && (after.pay !== null || expect.action === "buy")) return { ok: false, reason: "UNREAD" };
  if (after.holder && !stillOwn(before.holder, after.holder, expect.owner)) return { ok: false, reason: "HOLDER" };
  return { ok: true, payDelta, solDelta };
}
