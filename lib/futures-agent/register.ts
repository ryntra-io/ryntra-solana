/**
 * Phoenix's registration of the futures vault's trader account. Phoenix's builder onboarding opens it as it opens a
 * wallet's (`../phoenix/onboard.ts`): `build-register-ixs` with the vault as the trader's authority and her wallet as the
 * fee payer; she signs as the payer, Phoenix adds its onboarder's signature after its own simulation and sends
 * (`send-register-ixs`). The vault signs nothing here: Phoenix only names the trader's authority in `register_trader` —
 * checked on mainnet by simulation.
 *
 * Held to exactly that, as the wallet's onboarding holds its own, with the payer and the trader's authority apart: her wallet pays
 * and is the only signer of ours, the vault is named and never signs, PDA 0 with 32 positions, no preference bits of
 * ours (Phoenix's registration sets the swap lock itself, and the enable sets it again), and the onboarder switching on
 * the six capabilities a trader needs. Anything else is refused before her wallet is asked.
 */

import { PublicKey } from "@solana/web3.js";

import { PHOENIX_PROGRAM, traderAccountOf } from "../phoenix/collateral.ts";
import { CAPABILITIES_DISCRIMINATOR, PHOENIX_GLOBAL_CONFIG, PHOENIX_LOG_AUTHORITY, REGISTER_DISCRIMINATOR, REGISTER_MAX_POSITIONS, type RegisterIxs } from "../phoenix/onboard.ts";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TRADER_CAPABILITIES = 6;
const MAX_CAPABILITIES = 16;

type Key = Readonly<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
type BuiltIx = Readonly<{ data: readonly number[]; keys: readonly Key[]; programId: string }>;

const isKey = (value: unknown): value is Key => Boolean(value) && typeof (value as Key).pubkey === "string" && typeof (value as Key).isSigner === "boolean" && typeof (value as Key).isWritable === "boolean";
const isBytes = (value: unknown): value is readonly number[] => Array.isArray(value) && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255);
const startsWith = (data: readonly number[], prefix: readonly number[]) => prefix.every((byte, at) => data[at] === byte);
const u32 = (data: readonly number[], at: number) => (data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16)) + data[at + 3]! * 0x1000000;
const key = (entry: Key | undefined, pubkey: string, signer: boolean, writable: boolean) => entry !== undefined && entry.pubkey === pubkey && entry.isSigner === signer && entry.isWritable === writable;
function validKey(value: string): boolean {
  try {
    new PublicKey(value);
    return true;
  } catch {
    return false;
  }
}
const plain = (entry: Key | undefined, writable: boolean) => entry !== undefined && !entry.isSigner && entry.isWritable === writable && validKey(entry.pubkey);

/** `register_trader` of the vault's PDA 0, 32 positions, her wallet paying: nothing else in its bytes or accounts. */
function registersVault(ix: BuiltIx, payer: string, vault: string): boolean {
  const { data, keys } = ix;
  if (data.length !== 18 || !startsWith(data, REGISTER_DISCRIMINATOR)) return false;
  if (u32(data, 8) !== REGISTER_MAX_POSITIONS || u32(data, 12) !== 0 || data[16] !== 0 || data[17] !== 0) return false;
  return (
    keys.length === 7 &&
    key(keys[0], PHOENIX_PROGRAM, false, false) &&
    key(keys[1], PHOENIX_LOG_AUTHORITY, false, false) &&
    key(keys[2], PHOENIX_GLOBAL_CONFIG, false, false) &&
    key(keys[3], payer, true, true) &&
    key(keys[4], vault, false, false) &&
    key(keys[5], traderAccountOf(vault), false, true) &&
    key(keys[6], SYSTEM_PROGRAM, false, false)
  );
}

/** The onboarder switching the vault's account on: all six a trader needs, none twice, none off; nothing of hers or the vault's. */
function switchesOn(ix: BuiltIx, payer: string, vault: string, onboarder: string): boolean {
  const { data, keys } = ix;
  if (data.length < 12 || !startsWith(data, CAPABILITIES_DISCRIMINATOR)) return false;
  const count = u32(data, 8);
  if (count < TRADER_CAPABILITIES || count > MAX_CAPABILITIES || data.length !== 12 + 2 * count) return false;
  const named = new Set<number>();
  for (let at = 12; at < data.length; at += 2) {
    if (data[at + 1] !== 1 || named.has(data[at]!)) return false;
    named.add(data[at]!);
  }
  for (let capability = 0; capability < TRADER_CAPABILITIES; capability += 1) if (!named.has(capability)) return false;
  return (
    keys.length >= 8 &&
    key(keys[0], PHOENIX_PROGRAM, false, false) &&
    key(keys[1], PHOENIX_LOG_AUTHORITY, false, false) &&
    key(keys[2], PHOENIX_GLOBAL_CONFIG, false, false) &&
    key(keys[3], onboarder, true, false) &&
    plain(keys[4], true) &&
    key(keys[5], traderAccountOf(vault), false, true) &&
    keys.slice(6).every((entry) => plain(entry, true)) &&
    keys.every((entry) => entry.pubkey !== payer && entry.pubkey !== vault)
  );
}

export type VaultRegisterCheck = Readonly<{ ok: true; registers: boolean; onboarder: string }> | Readonly<{ ok: false; reason: string }>;

/** Whether what Phoenix built is exactly the opening of this vault's account, her wallet paying. */
export function checkVaultRegister(built: unknown, payer: string, vault: string): VaultRegisterCheck {
  if (!built || typeof built !== "object") return { ok: false, reason: "no answer" };
  const answer = built as RegisterIxs;
  if (payer === vault) return { ok: false, reason: "the payer is the vault" };
  if (answer.txFeePayer !== payer) return { ok: false, reason: "fee payer" };
  if (answer.traderPda !== traderAccountOf(vault)) return { ok: false, reason: "trader account" };
  if (typeof answer.traderOnboarder !== "string" || answer.traderOnboarder === payer || answer.traderOnboarder === vault || !validKey(answer.traderOnboarder)) return { ok: false, reason: "onboarder" };
  if (answer.maxPositions !== REGISTER_MAX_POSITIONS) return { ok: false, reason: "positions" };
  const instructions = Array.isArray(answer.instructions) ? answer.instructions : [];
  const registers = answer.includeRegisterTrader === true;
  if (instructions.length !== (registers ? 2 : 1)) return { ok: false, reason: "instructions" };
  for (const ix of instructions) {
    if (!ix || ix.programId !== PHOENIX_PROGRAM || !Array.isArray(ix.keys) || !ix.keys.every(isKey) || !isBytes(ix.data)) return { ok: false, reason: "program" };
  }
  if (registers && !registersVault(instructions[0]!, payer, vault)) return { ok: false, reason: "registration" };
  if (!switchesOn(instructions[registers ? 1 : 0]!, payer, vault, answer.traderOnboarder)) return { ok: false, reason: "capabilities" };
  return { ok: true, registers, onboarder: answer.traderOnboarder };
}

/** What `build-register-ixs` is asked: the vault as the trader's authority, her wallet paying. */
export const registerRequest = (payer: string, vault: string) => ({ traderAuthority: vault, txFeePayer: payer, maxPositions: REGISTER_MAX_POSITIONS });

/** The body for `send-register-ixs`: her signed transaction, the onboarder's place left for Phoenix. */
export const registerSendBody = (wire: string, payer: string, vault: string) => ({ transaction: wire, traderAuthority: vault, txFeePayer: payer, maxPositions: REGISTER_MAX_POSITIONS, traderPdaIndex: 0, traderSubaccountIndex: 0 });
