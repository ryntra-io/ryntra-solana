import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import test from "node:test";

/**
 * Contract guards for `/api/leagues/**`:
 * - Public GET board is wallet-optional, rate-limited, validates league/division/wallet/season,
 *   and never edge-caches personalized or partial responses.
 * - POST /api/leagues/join enforces `requireWalletProof(request, "mutation")`, strict Zod body,
 *   per-wallet rate limit, `private, no-store`, and never touches private keys or submits transactions.
 * - GET /api/leagues/me supports public `?wallet=` or proven session cookie (`requireWalletProof(request, "read")`).
 * - No route touches the frozen rewards/points/growth stores.
 */

const boardSrc = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
const joinSrc = readFileSync(new URL("./join/route.ts", import.meta.url), "utf8");
const meSrc = readFileSync(new URL("./me/route.ts", import.meta.url), "utf8");

test("only the three expected route handlers live under /api/leagues", () => {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(new URL(dir, import.meta.url))) {
      const rel = `${dir}${name}`;
      if (statSync(new URL(rel, import.meta.url)).isDirectory()) walk(`${rel}/`);
      else if (name === "route.ts") found.push(rel.slice(2));
    }
  };
  walk("./");
  assert.deepEqual(found.sort(), ["join/route.ts", "me/route.ts", "route.ts"]);
});

test("every league route runs on nodejs with force-dynamic and no rewards/growth imports", () => {
  for (const src of [boardSrc, joinSrc, meSrc]) {
    assert.match(src, /export const runtime = "nodejs";/);
    assert.match(src, /export const dynamic = "force-dynamic";/);
    assert.doesNotMatch(src, /lib\/rewards|lib\/growth|lib\/points/);
    assert.doesNotMatch(src, /Keypair|sendRawTransaction|PRIVATE_KEY/);
  }
});

test("GET /api/leagues rate-limits before reading, validates inputs, and only caches unpersonalized complete boards", () => {
  const handlers = [...boardSrc.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual(handlers, ["GET"]);
  const consumeIdx = boardSrc.indexOf("readLimiter.consume(");
  const readIdx = boardSrc.indexOf("await getLeagueBoard(");
  assert.ok(consumeIdx > 0 && consumeIdx < readIdx);
  assert.match(boardSrc, /isLeagueKind\(rawLeague\)/);
  assert.match(boardSrc, /isDivisionId\(rawDivision\)/);
  assert.match(boardSrc, /isSolanaWallet\(rawWallet\)/);
  assert.match(boardSrc, /rawWallet !== null \|\| hasPartial \|\| fundUnread/);
  assert.match(boardSrc, /privateNoStoreHeaders\(\)/);
  assert.match(boardSrc, /publicCacheHeaders\(30, 120\)/);
});

test("POST /api/leagues/join requires IP rate-limit and mutation wallet proof before body parsing or enrollment", () => {
  const handlers = [...joinSrc.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual(handlers, ["POST"]);
  const ipIdx = joinSrc.indexOf("ipLimiter.consume(");
  const proofIdx = joinSrc.indexOf('requireWalletProof(request, "mutation")');
  const rateIdx = joinSrc.indexOf("walletLimiter.consume(proof.address)");
  const bodyIdx = joinSrc.indexOf("readApiBody(request, JoinSchema");
  const joinIdx = joinSrc.indexOf("joinLeague(body.body.league, proof.address)");
  assert.ok(ipIdx > 0 && ipIdx < proofIdx && proofIdx < rateIdx && rateIdx < bodyIdx && bodyIdx < joinIdx);
  assert.match(joinSrc, /\.strict\(\)/);
  assert.match(joinSrc, /privateNoStoreHeaders\(\)/);
});

test("GET /api/leagues/me validates explicit wallet or requires read wallet proof and stays private", () => {
  const handlers = [...meSrc.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual(handlers, ["GET"]);
  assert.match(meSrc, /isSolanaWallet\(rawWallet\)/);
  assert.match(meSrc, /requireWalletProof\(request, "read"\)/);
  assert.match(meSrc, /privateNoStoreHeaders\(\)/);
});
