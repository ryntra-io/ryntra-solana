/**
 * The rent figures a screen quotes before the chain is asked — pure and client-safe.
 *
 * Mainnet's Rent sysvar has read 5 080 lamports per byte-year at threshold 1 since September 2026, down from 3 480 at
 * threshold 2 (read again 2026-11-28 on Agave 4.4.2: unchanged). A server that can ask the chain reads the live sysvar
 * through `lib/solana/rent.ts`; `rent.test.mjs` holds the figures here to `rentExemptMinimumLamports` under those
 * parameters, so the two cannot drift apart silently.
 *
 * A figure here is a price, not a reserve. Where a figure bounds what a transaction may take — the swap firewall's
 * ceiling, the SOL a «max» keeps back — it stays at the old 2 039 280, which covers a Token-2022 account up to 273
 * bytes at today's rent; lowering one of those to the figure below would refuse a tokenized stock's 179-byte account.
 */

/** Mainnet's lamports per byte-year since September 2026, at exemption threshold 1. */
export const MAINNET_LAMPORTS_PER_BYTE_YEAR = 5_080n;

/** Bytes the runtime counts on top of an account's data. */
const ACCOUNT_STORAGE_OVERHEAD_BYTES = 128n;

/** A classic SPL token account, 165 bytes: 1 488 440 lamports — exact for USDC and USDT, a floor for Token-2022. */
export const TOKEN_ACCOUNT_RENT_LAMPORTS = (ACCOUNT_STORAGE_OVERHEAD_BYTES + 165n) * MAINNET_LAMPORTS_PER_BYTE_YEAR;
