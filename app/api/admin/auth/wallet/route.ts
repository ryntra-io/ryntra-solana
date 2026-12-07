import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "@solana/kit";
import { z } from "zod";

import { accountByWallet, accountWalletLink, adminOperatorByAccount, sessionRevoke } from "@/lib/account/rpc";
import { openWalletAdminSession } from "@/lib/admin/auth";
import { appendAdminAudit } from "@/lib/admin/store";
import { ADMIN_WALLET_LOGIN_TTL_MS, ADMIN_WALLET_NONCE_CONTEXT, adminLoginMemo, buildAdminLoginTransaction, verifyAdminLoginTransaction } from "@/lib/admin/wallet-login";
import { cookieBase, recordSessionLogin } from "@/lib/auth/account-session";
import { issueWalletNonce, walletNonceIssuedHere } from "@/lib/auth/wallet-nonce";
import { consumeLoginNonce } from "@/lib/beta/rpc";
import { verifySession } from "@/lib/beta/token";
import { FixedWindowLimiter, clientIp, privateNoStoreHeaders, rateLimitHeaders } from "@/lib/http-control";
import { latestBlockhash } from "@/lib/predictions/pm-amm/chain.server";
import { mutationOriginAllowed } from "@/lib/security";
import { getAdminSessionDetail, getBotAdminBootstrap } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The admin's door: the operator's wallet.
 *
 *   GET  ?address=…  the unsigned sign-in transaction for that address — one
 *                    memo with this site, a server-issued nonce and an expiry;
 *                    built here, never by the browser, and never sent
 *   POST             the signed transaction back: verified (`wallet-login.ts`),
 *                    the nonce checked as ours and spent once, then the wallet
 *                    must belong to an active operator's account — and the
 *                    privileged session opens (`rta`), stamped verified
 *
 * The first time, the operator's wallet is not yet on the operator's account.
 * It is bound then, once, if this browser holds a live operator session — the
 * old bot-link cookie or a wallet session already open — and the binding is
 * audited. A wallet nobody vouched for opens nothing.
 */

const LIMITER = new FixedWindowLimiter({ windowMs: 60_000, limit: 20, maxKeys: 5_000 });
const MAX_BODY_BYTES = 8_192;

const BodySchema = z.object({
  address: z.string().min(32).max(44),
  transaction: z.string().min(100).max(4_096),
});

function json(body: Record<string, unknown>, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...privateNoStoreHeaders(), ...headers } });
}

function limited(req: NextRequest) {
  const decision = LIMITER.consume(`admin-wallet:${clientIp(req.headers)}`);
  return decision.allowed ? null : json({ status: "rate_limited" }, 429, rateLimitHeaders(decision));
}

export async function GET(req: NextRequest) {
  const capped = limited(req);
  if (capped) return capped;
  const url = new URL(req.url);
  const address = url.searchParams.get("address") ?? "";
  if (!isAddress(address)) return json({ status: "bad_address" }, 400);
  const nonce = issueWalletNonce(ADMIN_WALLET_NONCE_CONTEXT);
  if (!nonce) return json({ status: "unavailable" }, 503);
  let blockhash: string;
  try {
    blockhash = (await latestBlockhash()).blockhash;
  } catch {
    return json({ status: "unavailable" }, 503);
  }
  const expiresAt = Date.now() + ADMIN_WALLET_LOGIN_TTL_MS;
  const memo = adminLoginMemo({ domain: url.host, nonce, expiresAt });
  return json({ status: "sign", transaction: buildAdminLoginTransaction({ address, memo, blockhash }), expiresAt });
}

export async function POST(req: NextRequest) {
  if (!mutationOriginAllowed(req.url, req.headers.get("origin"), req.headers.get("sec-fetch-site"))) return json({ status: "forbidden" }, 403);
  const capped = limited(req);
  if (capped) return capped;

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json({ status: "bad_request" }, 413);
  let body: z.infer<typeof BodySchema>;
  try {
    const parsed = BodySchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return json({ status: "bad_request" }, 400);
    body = parsed.data;
  } catch {
    return json({ status: "bad_request" }, 400);
  }
  if (!isAddress(body.address)) return json({ status: "bad_address" }, 400);

  const url = new URL(req.url);
  const proof = await verifyAdminLoginTransaction({ signedWireBase64: body.transaction, expected: { address: body.address, domain: url.host }, now: Date.now() });
  /* The specific reason stays server-side. */
  if (!proof.ok) return json({ status: "invalid" }, 401);
  if (!walletNonceIssuedHere(proof.nonce, ADMIN_WALLET_NONCE_CONTEXT)) return json({ status: "invalid" }, 401);
  if (!(await consumeLoginNonce(proof.nonce, proof.expiresAt))) return json({ status: "invalid" }, 401);

  const address = proof.address;
  let accountId = await accountByWallet("solana", address);
  if (accountId === undefined) return json({ status: "unavailable" }, 503);

  if (accountId === null) {
    /* First sign-in with this wallet: bind it to the operator who is already
       here — the old bot-link cookie, or a wallet session open in this browser. */
    const current = await getAdminSessionDetail();
    const bot = current ? null : await getBotAdminBootstrap();
    const voucher = current ? { telegramId: current.telegramId, accountId: current.accountId } : bot;
    if (!voucher?.accountId) return json({ status: "not_linked" }, 403);
    const linked = await accountWalletLink(voucher.accountId, "solana", address);
    await appendAdminAudit({ actorTelegramId: voucher.telegramId, action: "admin_identity_attach", outcome: linked.ok ? "ok" : "rejected", reason: linked.ok ? "solana_wallet" : linked.error, payload: { wallet: address } });
    if (!linked.ok) return json({ status: linked.error === "unavailable" ? "unavailable" : "not_linked" }, linked.error === "unavailable" ? 503 : 409);
    accountId = voucher.accountId;
  }

  const operator = await adminOperatorByAccount(accountId);
  if (operator === undefined) return json({ status: "unavailable" }, 503);
  if (!operator || !operator.active) return json({ status: "not_operator" }, 403);

  const opened = await openWalletAdminSession({ accountId, address });
  if (!opened) return json({ status: "unavailable" }, 503);

  /* The admin cookie this browser held before is replaced; a recorded row is
     closed so it cannot outlive the replacement. */
  const previousToken = req.cookies.get("rta")?.value ?? "";
  const previous = verifySession(previousToken);
  /* A bot link set the same token as the product cookie too; that one is left
     to end on its own rather than signing the person out of the product. */
  const sharedWithProduct = previousToken !== "" && previousToken === req.cookies.get("rt")?.value;
  if (!sharedWithProduct && previous?.admin && previous.subject.kind === "session" && previous.subject.sessionId !== opened.sessionId) {
    await sessionRevoke(previous.subject.sessionId, "replaced");
  }

  await recordSessionLogin({ accountId, sessionId: opened.sessionId, method: "solana_siws", admin: true, next: "/admin" });
  await appendAdminAudit({ actorTelegramId: operator.telegramId, action: "admin_login", outcome: "ok", reason: "solana_siws", payload: { wallet: address } });
  const res = json({ status: "opened", next: "/admin" });
  res.cookies.set("rta", opened.token, { ...cookieBase(req.url), maxAge: opened.maxAge });
  return res;
}
