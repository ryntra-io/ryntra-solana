import { z } from "zod";

import {
  SPL_TRANSFER_ACTION_REF,
  type SplTransferInput,
} from "@/lib/agent-control/adapters/solana-token-2022";
import { consumeSolanaReadRequest, readAgentControlJson } from "@/lib/agent-control/http";
import { privateNoStoreHeaders, rateLimitHeaders, type RateLimitDecision } from "@/lib/http-control";
import { SolanaOwnerPolicySchema } from "@/lib/solana/contracts";
import { readMintAccount, type MintReadSuccess } from "@/lib/solana/mint";
import { buildPassport } from "@/lib/solana/passport";
import { evaluateOwnerPolicy } from "@/lib/solana/policy";
import { buildTransferPreflight } from "@/lib/solana/preflight";
import { resolveJupiterSwapEndpoint } from "@/lib/solana/quotes";
import { jupiterBudget } from "@/lib/solana/jupiter-budget";
import { eventStateAt } from "@/lib/stocks/instrument";
import { lifecycleEventFor } from "@/lib/stocks/lifecycle-events";
import { isRetiredMint, RETIRED_REASON } from "@/lib/stocks/retired";
import { NEVER_STOCKS } from "@/lib/stocks/pool-facts";
import { stockBuyRefusal } from "@/lib/stocks/swap-guard";
import { findStockRow } from "@/lib/stocks/universe.server";
import { resolveServiceFeeConfig } from "@/lib/swap/service-fee.server";
import { createSolanaRpcHandle } from "@/lib/solana/rpc";
import { serverSendPolicy } from "@/lib/solana/send-safety";
import { riskFactsPending } from "@/lib/solana/risk-facts";
import { readRiskFactsShared, settledNow } from "@/lib/solana/risk-facts-shared.server";
import { buildSwapQuoteReview } from "@/lib/solana/swap-review";
import { swapTradeRisk } from "@/lib/solana/trade-risk.server";
import type { SolanaAssetPassport } from "@/lib/solana/types";
import { awaitCheckContext, readCheckContext, swapCheckOf } from "@/lib/stocks/check.server";
import { chooseQuote } from "@/lib/core/solana-swap/fee-route.server";
import { serverTimingOf } from "@/lib/core/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** A read, but a read over the network; it says how long it may take, like its siblings. */
export const maxDuration = 30;

/**
 * Live quote for the swap card — read-only, wallet-free.
 *
 * The Trade page used to answer only through a full page navigation, which is
 * why its numbers arrived as a document rather than as a swap. This route
 * gives the card the same server-built truth on every keystroke-settled
 * amount: fee policy v2's lane choice (`chooseQuote`, the same for the web and
 * the phone), both Asset Passports read live,
 * and the review policy's verdict over the output mint. It builds no
 * transaction, asks for no wallet and cannot sign — the executable path stays
 * `../order` and `../execute`.
 *
 * Since 1.85.0 it also carries the risk verdict over the trade itself — the
 * four words over thirteen named facts, each with its source and its time.
 * The token's chain facts for it are asked for the moment the mint is known,
 * beside the quote rather than after it; a gateway that cannot serve them
 * makes the verdict `INCOMPLETE` saying which facts are missing, which is the
 * one thing it must never do quietly.
 *
 * The price no longer waits for those facts. They come from the one
 * copy every instance shares (`readRiskFactsShared`, kept minutes and read
 * again behind it); a copy in hand when the price is ready goes into this
 * verdict, and a read still under way leaves it `INCOMPLETE` with that reason
 * (`riskFactsPending`) while it runs on and fills the copy. The verdict a
 * person signs on is the order's (`../order`): it waits for the facts, and no
 * wallet opens on an order without it.
 */

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** How long past the price the quote waits for «Перевірка»'s reads (the order waits its own `CHECK_WAIT_MS`). */
const QUOTE_CHECK_WAIT_MS = 250;
/* The verdict is about the asset, not about a person: it asks what receiving
   the output subjects ANY holder to. These two stand-ins keep the preflight
   exact without inventing a wallet, exactly as the server page does. */
const ANY_HOLDER = "11111111111111111111111111111111";
const ANY_RECIPIENT = "SysvarRent111111111111111111111111111111111";

const RequestSchema = z
  .object({
    inputMint: z.string().regex(BASE58),
    outputMint: z.string().regex(BASE58),
    amountRaw: z.string().regex(/^[1-9][0-9]{0,19}$/),
    access: z.enum(["production", "degraded"]).default("production"),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.inputMint === value.outputMint) {
      context.addIssue({ code: "custom", path: ["outputMint"], message: "The two sides are the same mint." });
    }
  });

function responseHeaders(rate: RateLimitDecision) {
  return { ...privateNoStoreHeaders(), ...rateLimitHeaders(rate) };
}

/** How long until Jupiter frees a slot of the shared window: its own pause when it named one, else the reset it last stated. */
function windowWaitMs(result: object): number | null {
  const named = "retryWaitMs" in result && typeof result.retryWaitMs === "number" ? result.retryWaitMs : null;
  if (named !== null) return named;
  /* This instance's own last reading of the window, only while it still describes the future: else no hint. */
  const { resetAt, observedAt } = jupiterBudget("shared");
  const now = Date.now();
  if (resetAt === null || observedAt === null || resetAt <= now || now - observedAt > 15_000) return null;
  return resetAt - now;
}

function failure(status: number, code: string, message: string, rate: RateLimitDecision, extra: object = {}) {
  return Response.json({ error: { code, message, ...extra } }, { status, headers: responseHeaders(rate) });
}

export async function POST(request: Request) {
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many requests.", rate);
  const body = await readAgentControlJson(request);
  if (!body.ok) return failure(body.status, body.code, "The request body was not accepted.", rate);
  const parsed = RequestSchema.safeParse(body.value);
  if (!parsed.success) {
    return failure(400, "VALIDATION_ERROR", "The quote request did not match its schema.", rate);
  }
  const input = parsed.data;

  /* A token its issuer no longer offers for purchase — redemption open, the
     window closed — is not quoted as a buy, whatever a pool still routes. The
     registry is a map lookup; a chain pause is caught below by the preflight,
     as it always was. */
  const lifecycle = lifecycleEventFor(input.outputMint);
  /* Read with the clock (`eventStateAt`): a conversion window past its cut-off is closed, whatever the registry still says. */
  const lifecycleState = lifecycle ? eventStateAt(lifecycle, Date.now()) : null;
  if (lifecycle && lifecycleState !== "conversion-open") {
    return failure(409, "ASSET_NOT_OFFERED", lifecycle.note, rate, { lifecycle: { state: lifecycleState, url: lifecycle.url } });
  }
  /* A token Ryntra no longer supports is quoted on neither side: no purchase, and no sale here — its holder sells in their own wallet. */
  if (isRetiredMint(input.inputMint) || isRetiredMint(input.outputMint)) {
    return failure(409, "ASSET_NOT_OFFERED", RETIRED_REASON, rate);
  }

  const selection = resolveJupiterSwapEndpoint({ access: input.access });
  if (!selection.ok) {
    return failure(503, "PROVIDER_KEY_MISSING", selection.reason, rate);
  }

  /* «Перевірка» (1.20.0): the company's row and SOL's price, read beside the venue's quote so they cost no time of their own. Never throws. */
  const checkContext = readCheckContext(input.inputMint, input.outputMint);
  const handle = createSolanaRpcHandle({ network: "mainnet" });
  const sides: Record<string, SolanaAssetPassport> = {};
  const reads: Record<string, MintReadSuccess> = {};
  const decimals: Record<string, number> = {};
  const config = resolveServiceFeeConfig();
  /* Both mints and the venue's price are asked at once. Fee policy v2 prices the lane the
     Review will be built on, for the web and the phone alike (the phone reads 1.24.0 since M30): one product, one fee for
     the same purchase. The price is used only once both passports pass; a refused mint answers with its own words. */
  const startedAt = performance.now();
  const priced = chooseQuote({ inputMint: input.inputMint, outputMint: input.outputMint, amountRaw: input.amountRaw, selection, handle, config }).then(
    (choice) => (choice.ok ? ({ ok: true, order: choice.order } as const) : choice.failure),
    (cause: unknown) => ({ ok: "THREW", cause }) as const,
  );
  const mints = [input.inputMint, input.outputMint];
  /* Start cached stock-row check in parallel with live mint reads (bounded, cleared timer) so hot swaps pay 0ms extra. */
  const stockAsk = NEVER_STOCKS.has(input.outputMint)
    ? Promise.resolve(null)
    : (() => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        return Promise.race([
          findStockRow(input.outputMint).then((res) => (res.ok ? res.row : null)).catch(() => null),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), 300);
            timer.unref?.();
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
      })();
  const [mintReads, stockCheck] = await Promise.all([
    Promise.all(mints.map((mint) => readMintAccount(handle, mint))),
    stockAsk,
  ]);
  const passportsMs = performance.now() - startedAt;
  for (const [index, mint] of mints.entries()) {
    const read = mintReads[index];
    if (!read.ok) {
      return failure(422, "MINT_UNREADABLE", `The mint ${mint} could not be read live: ${read.reason}`, rate);
    }
    const passport = buildPassport(read.raw);
    if (!passport.ok) {
      return failure(422, "PASSPORT_REFUSED", `The mint ${mint} passport was refused: ${passport.reason}`, rate);
    }
    sides[mint] = passport.passport;
    reads[mint] = read;
    decimals[mint] = passport.passport.identity.decimals.value;
  }
  /* Buy-side stock & Token-2022 pause/halt/activation guard (selling is never blocked here). */
  const buyRefusal = stockBuyRefusal({ outputMintRead: reads[input.outputMint], stockRow: stockCheck });
  if (buyRefusal) {
    return failure(409, buyRefusal.code, buyRefusal.message, rate);
  }
  /* The token's chain facts, asked for once both mints are real — from the copy every instance shares, read behind it
     when it ages. Never throws. The price does not wait for them (below). */
  const riskFacts = readRiskFactsShared(input.outputMint);
  const facts = { ms: null as number | null };
  void riskFacts.then(() => (facts.ms = performance.now() - startedAt));

  const settled = await priced;
  if (settled.ok === "THREW") throw settled.cause;
  const result = settled;
  const pricedMs = performance.now() - startedAt;
  if (!result.ok) {
    const status = result.code === "NO_ROUTE" ? 409 : result.code === "RATE_LIMITED" ? 429 : 502;
    return failure(status, `QUOTE_${result.code}`, result.reason, rate, {
      provider: { errorCode: result.errorCode ?? null },
      /* A full window: when the venue frees a slot, so the card asks again then — once — and not into the same window. */
      ...(result.code === "RATE_LIMITED" ? { retryAfterMs: windowWaitMs(result) } : {}),
    });
  }
  const order = result.order;

  /* The same review policy the page has always rendered, judged over what
     receiving the output would subject any holder to. No wallet enters it:
     the card quotes before anyone connects, exactly as the page did. */
  const policy = SolanaOwnerPolicySchema.parse(serverSendPolicy("mainnet"));
  const transferInput: SplTransferInput = {
    schemaVersion: "1.0.0",
    actionRef: SPL_TRANSFER_ACTION_REF,
    network: "mainnet",
    mint: input.outputMint,
    sender: ANY_HOLDER,
    recipient: ANY_RECIPIENT,
    amountRaw: order.outAmountRaw,
  };
  const preflight = buildTransferPreflight({
    read: reads[input.outputMint],
    passport: sides[input.outputMint],
    input: transferInput,
  });
  if (!preflight.ok) {
    return failure(422, "PREFLIGHT_REFUSED", `The output review could not be built: ${preflight.reason}`, rate);
  }
  const verdict = evaluateOwnerPolicy({
    policy,
    input: transferInput,
    passport: sides[input.outputMint],
    preflight: preflight.preflight,
  });
  const review = buildSwapQuoteReview(order);
  /* The risk verdict over the trade: the terms of this quote, the chain facts
     asked for above, and the review over the output mint folded in. The facts as they stand now — the copy, if
     it answered by the time the price did; a read still under way waits for nobody here and says so in the verdict. */
  const chain = (await settledNow(riskFacts)) ?? riskFactsPending(input.outputMint, new Date().toISOString());
  const risk = await swapTradeRisk({ order, assetReview: verdict, chain });
  /* The four lines on this quote, as the server counts them for every client — no reserve before the order proves one.
     Read beside the price, and waited for only a moment past it — a company's row or SOL's price that is not in
     hand yet leaves the quote without its lines, and the order, which waits for them, carries them. */
  const context = await awaitCheckContext(checkContext, QUOTE_CHECK_WAIT_MS);
  const check = swapCheckOf({ context, basis: "quote", order, decimals, mintRead: context ? (reads[context.stockMint] ?? null) : null, nowMs: Date.now() });

  return Response.json(
    {
      order,
      review,
      verdict,
      decimals,
      outputFee: {
        basisPoints: preflight.preflight.transferFee.basisPoints,
        feeRaw: preflight.preflight.transferFee.feeRaw,
        capApplied: preflight.preflight.transferFee.capApplied,
      },
      passports: sides,
      expiresAt: order.reviewExpiresAt,
      check,
      risk,
    },
    /* The estimate's wait, measured on production. */
    {
      headers: {
        ...responseHeaders(rate),
        "server-timing": serverTimingOf([
          { name: "passports", ms: passportsMs },
          { name: "price", ms: pricedMs },
          /* When the token's facts were in hand; absent — still being read behind the answer. */
          ...(facts.ms !== null && chain.state === "READ" ? [{ name: "facts", ms: facts.ms }] : []),
          { name: "total", ms: performance.now() - startedAt },
        ]),
      },
    },
  );
}
