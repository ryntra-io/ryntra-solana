/**
 * What the futures agent's flows ask of the world, as small ports: Phoenix (its API and its SDK's builders) and the chain
 * (reads, simulation, sending). The real ones are `./ports.server.ts`; the tests hand their own. Nothing here holds a key.
 */

import type { PublicKey, TransactionInstruction } from "@solana/web3.js";

import type { PerpUnits } from "../phoenix/orders-model.ts";
import type { PlanStep } from "../phoenix/orders.ts";

export type MarketInfo = Readonly<{
  symbol: string;
  assetId: number;
  orderbook: string;
  spline: string;
  units: PerpUnits;
  markUsd: number;
  prevDayMarkUsd: number | null;
  /** The market's most leverage (its first tier's); null when Phoenix sent none. */
  maxLeverage: number | null;
  active: boolean;
}>;

export type PhoenixPort = Readonly<{
  market(symbol: string): Promise<MarketInfo | null>;
  /** Phoenix's root authority: the permission Flight's proxy carries after a delegate's order through the builder. */
  flightRoot(): Promise<string | null>;
  /** Ryntra's builder on Flight, or null — orders straight to Phoenix. */
  builder(): string | null;
  /** `build-register-ixs` for the vault, her wallet paying: Phoenix's answer as it came, or null when it did not answer. */
  buildRegister(payer: string, vault: string): Promise<unknown | null>;
  /** `send-register-ixs`: Phoenix adds its onboarder's signature and sends. */
  sendRegister(body: Readonly<Record<string, unknown>>): Promise<Readonly<{ ok: boolean; status: number }>>;
  deposit(vault: string, amountMicro: bigint): Promise<readonly TransactionInstruction[]>;
  withdraw(vault: string, amountMicro: bigint): Promise<readonly TransactionInstruction[]>;
  createConditional(vault: string, payer: string): Promise<TransactionInstruction>;
  /** A plan's steps for the vault's trader account: signed by `signer` (the agent) as delegate, or by the vault itself (null). */
  steps(input: Readonly<{ vault: string; signer: string | null; symbol: string; steps: readonly PlanStep[]; routed: boolean }>): Promise<readonly TransactionInstruction[]>;
}>;

export type AccountRead = Readonly<{ owner: PublicKey; data: Uint8Array; lamports: number }> | null;

export type Simulated = Readonly<{ err: unknown; units: number | null; loaded: number | null; logs: readonly string[] }>;

export type ChainPort = Readonly<{
  /** Each account, null where there is none; the whole call null when the chain did not answer. */
  accounts(addresses: readonly PublicKey[]): Promise<readonly AccountRead[] | null>;
  blockhash(): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: number }> | null>;
  seconds(): Promise<bigint | null>;
  simulate(wireBase64: string): Promise<Simulated | null>;
  send(bytes: Uint8Array): Promise<string>;
  /** «landed», «failed», or «unknown» when the chain had not said within the wait. */
  confirm(signature: string): Promise<"landed" | "failed" | "unknown">;
  /** Single-shot non-blocking signature status check with transaction history search for reconciliation. */
  status?(signature: string): Promise<"landed" | "failed" | "unknown">;
}>;
