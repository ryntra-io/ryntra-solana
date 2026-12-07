/**
 * pm-AMM's own check of the bytes a wallet hands back, as the shelf's send asks it (`ShelfProvider.accept`).
 *
 * Only the person signs a pm-AMM trade, so a wallet may add its own guards to it before signing; pm-AMM's check
 * (`../pm-amm/signed.ts`) sets those aside and holds what is left to the same byte check the unsigned bytes passed, then
 * to the person's signature. The ticket it checks against is the one the shelf sealed: who, which market, the trade,
 * the amount in and the least out. The market is read from the chain again here.
 */

import { failure } from "../failure.ts";
import { readMarket } from "../pm-amm/chain.server.ts";
import { marketKeysHold, type MarketState } from "../pm-amm/market.ts";
import { acceptSigned, type SignedVerdict } from "../pm-amm/signed.ts";
import type { AcceptedBytes, Result, Sealed } from "./types.ts";
import { walletNoteOf } from "./wallet-provider.ts";

export type PmAmmAcceptDeps = Readonly<{
  market(address: string): Promise<MarketState | null>;
  check: typeof acceptSigned;
}>;

const chain: PmAmmAcceptDeps = { market: (address) => readMarket(address), check: acceptSigned };

export async function pmAmmAccept(sealed: Sealed, unsigned: string, signed: string, deps: PmAmmAcceptDeps = chain): Promise<Result<AcceptedBytes>> {
  const note = walletNoteOf(sealed.note);
  if (!note) return failure("ORDER_REFUSED", "signed:SEAL");
  let market: MarketState | null;
  try {
    market = await deps.market(sealed.market);
  } catch {
    return failure("PROVIDER_UNAVAILABLE", "network");
  }
  if (!market || !marketKeysHold(market)) return failure("NOT_FOUND", "market");
  let verdict: SignedVerdict;
  try {
    verdict = await deps.check({ kind: sealed.action, side: note.side, market: sealed.market, owner: sealed.owner, transaction: unsigned, amountIn: note.amountIn, leastOut: note.leastOut }, signed, market);
  } catch {
    return failure("ORDER_REFUSED", "signed:UNREADABLE");
  }
  if (!verdict.ok) return failure("ORDER_REFUSED", `signed:${verdict.reason}`);
  return { ok: true, value: { wire: Uint8Array.from(Buffer.from(signed, "base64")), signature: verdict.signature } };
}
