import { NextResponse } from "next/server";

import { getGuardRuntime } from "@/lib/guard/runtime";
import { FixedWindowLimiter, clientIp } from "@/lib/http-control";
import { relayGate } from "@/lib/privacy/gate/sources.server";
import { PAY_MINUTE_LIMIT, countPay } from "@/lib/privacy/invoices/pay-count.server";
import { depositInput, payGet, payPost, type PayDeps } from "@/lib/privacy/invoices/solana-pay.server";
import { strictRelay } from "@/lib/privacy/relay";
import { logBudget, relayBudget } from "@/lib/privacy/relay-budget.server";
import { openNetwork, relayKey } from "@/lib/privacy/relay-key.server";
import { serverPrivate, wireBase64 } from "@/lib/privacy/sdk.server";
import { networkOf } from "@/lib/vault/identity";

/**
 * The Solana Pay transaction request of a private invoice: GET — who asks to be paid; POST `{ account }` —
 * the ring's deposit from the payer's wallet into the seller's private balance, unsigned, for the payer's wallet to sign.
 * Nothing is signed or sent here; the private balance's network only, open unless `closed`
 * (`lib/privacy/invoices/solana-pay.server.ts`). A POST asks Helius on the privacy key with no sign-in, so it is counted
 * as the relay counts such a call — the caller's minute, then the network's day and cycle (`pay-count.server.ts`).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/* Per address, per warm instance: a cheap floor in front of the shared count, so one hot loop never reaches the store. */
const limiter = new FixedWindowLimiter({ limit: PAY_MINUTE_LIMIT, windowMs: 60_000, maxKeys: 10_000 });

function deps(request: Request): PayDeps {
  const origin = new URL(request.url).origin;
  return {
    network: () => openNetwork(),
    count: async (network) => {
      // As the relay counts its caller: an IPv6 address by its /64 where the key is a paid one.
      const ip = clientIp(request.headers);
      const address = strictRelay(network) ? networkOf(ip) : ip;
      const local = limiter.consume(address);
      if (!local.allowed) return { kind: "spent", retryAfterSeconds: local.retryAfterSeconds };
      return countPay(getGuardRuntime().store, { network, address, nowMs: Date.now(), budget: relayBudget(), signal: logBudget });
    },
    gate: (addresses, network) => relayGate(addresses, network),
    registered: async (network, address) => {
      const ctx = await serverPrivate(network, relayKey(network));
      const { records } = await ctx.client.getUserRecords([address]);
      return Boolean(records[0]);
    },
    deposit: async (network, { payer, invoice }) => {
      const ctx = await serverPrivate(network, relayKey(network));
      const tx = await ctx.sdk.buildDepositTransaction({ client: ctx.client, ...depositInput(payer, invoice) });
      return wireBase64(ctx, tx);
    },
    now: () => Date.now(),
    label: "Ryntra",
    icon: `${origin}/apple-icon.png`,
  };
}

export function GET(request: Request): Response {
  return payGet(deps(request));
}

export function POST(request: Request): Promise<Response> {
  return payPost(request, deps(request));
}

export function OPTIONS(): Response {
  return new NextResponse(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" } });
}
