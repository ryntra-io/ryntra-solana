/**
 * Stock & Token-2022 buy-side safety guard shared by `/api/solana/swap/quote` and `/api/solana/swap/order`.
 *
 * Blocks **buying** (`outputMint`) when:
 * 1. The Token-2022 mint has the `Pausable` extension set to `paused: true` on chain (`ASSET_PAUSED`).
 * 2. The Token-2022 mint has a `ScaledUiAmount` corporate multiplier adjustment activating within ±15 minutes
 *    (`ACTIVATION_WINDOW_MS`), during which unit math can shift under an in-flight quote (`ASSET_ACTIVATION_WINDOW`).
 * 3. The tokenized stock issuer currently reports `tradingHalted: true` (`ASSET_HALTED`).
 *
 * **Selling** (`inputMint`) is never blocked here: holders may always attempt to exit unless the chain itself rejects.
 * Pure — consumes the mint read and cached stock row already fetched by the route, adding zero extra RPC calls.
 */

import type { MintReadResult } from "../solana/mint.ts";
import { shapeOnchainMint } from "./asset.server.ts";
import type { StockRow } from "./universe.server.ts";
import { ACTIVATION_WINDOW_MS } from "./units.ts";

export type StockBuyRefusalCode = "ASSET_PAUSED" | "ASSET_HALTED" | "ASSET_ACTIVATION_WINDOW";

export type StockBuyRefusal = Readonly<{
  code: StockBuyRefusalCode;
  message: string;
}>;

export function stockBuyRefusal(input: Readonly<{
  outputMintRead: MintReadResult | null;
  stockRow?: Pick<StockRow, "representation"> | null;
  nowMs?: number;
}>): StockBuyRefusal | null {
  const nowMs = input.nowMs ?? Date.now();
  if (input.outputMintRead) {
    const onchain = shapeOnchainMint(input.outputMintRead);
    if (!("error" in onchain)) {
      if (onchain.pausable?.paused === true) {
        return {
          code: "ASSET_PAUSED",
          message: "Transfers of this token are paused by its issuer right now.",
        };
      }
      if (onchain.scaledUi?.newMultiplierEffectiveAt) {
        const { multiplier, newMultiplier, newMultiplierEffectiveAt } = onchain.scaledUi;
        const effectiveMs = Date.parse(newMultiplierEffectiveAt);
        if (
          multiplier > 0 &&
          newMultiplier > 0 &&
          multiplier !== newMultiplier &&
          Number.isFinite(effectiveMs) &&
          Math.abs(effectiveMs - nowMs) <= ACTIVATION_WINDOW_MS
        ) {
          return {
            code: "ASSET_ACTIVATION_WINDOW",
            message: "A corporate adjustment is taking effect on this token; buying pauses for 15 minutes around it.",
          };
        }
      }
    }
  }
  if (input.stockRow?.representation.tradingHalted === true) {
    return {
      code: "ASSET_HALTED",
      message: "Trading of this tokenized stock is halted by its issuer right now.",
    };
  }
  return null;
}
