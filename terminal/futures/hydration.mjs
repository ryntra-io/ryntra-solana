// The Futures screen loads with a wallet already connected and hydrates clean: no React hydration error (#418) in the
// console, load after load.
//   node terminal/futures/hydration.mjs [baseUrl] [source]
// A stand: `next dev` (or `next start`) with NEXT_PUBLIC_RYNTRA_TERMINAL=stand and NEXT_PUBLIC_RYNTRA_FUTURES=open.
// RUNS=10 loads of each page in PAGES=/futures,/futures/SOL, each in a fresh browser context with the wallet's name
// remembered, so the page connects it by itself as it does for a returning person. The wallet is a stub of the Wallet
// Standard that connects and never signs; market reads are the engine's on `source` (ryntra.io by default) and the
// wallet's own reads the Exchange's test fixtures — nothing is built, signed or sent. Exit code 1 on any hydration error.
import { chromium } from "playwright";

import { OWNER as FIXTURE_OWNER, account, figures } from "../../city/lib/exchange/test-fixtures.mjs";

const base = process.argv[2] ?? "http://localhost:3521";
const source = process.argv[3] ?? "https://ryntra.io";
const RUNS = Number(process.env.RUNS ?? 10);
const PAGES = (process.env.PAGES ?? "/futures,/futures/SOL").split(",");
// WALLET=<address> loads as that wallet; with LIVE=1 its reads are the engine's own on `source`, not the fixtures.
const OWNER = process.env.WALLET || FIXTURE_OWNER;
const LIVE = process.env.LIVE === "1";
// KEEP=1: every load of a page in one browser context, so loads after the first come with what the browser kept.
const KEEP = process.env.KEEP === "1";
const HYDRATION = /hydrat|#418|#423|#425|did(?:n't| not) match|server rendered/i;

const chrome = process.env.PRESS_CHROME || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : undefined);
const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});

async function fromSource(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() !== "GET") return route.fulfill({ status: 204, body: "" });
  try {
    const answer = await fetch(`${source}${url.pathname}${url.search}`, { headers: { accept: request.headers().accept ?? "*/*" } });
    return route.fulfill({ status: answer.status, contentType: answer.headers.get("content-type") ?? "application/json", body: Buffer.from(await answer.arrayBuffer()) });
  } catch {
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  }
}
const json = (body) => (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function stubbed(context) {
  await context.route("**/api/solana/holdings*", (route) => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await context.route(`**/api/solana/futures/account?wallet=${OWNER}*`, json({ ...account(), observedAt: Date.now() }));
  await context.route(`**/api/solana/futures/orders?owner=${OWNER}*`, json({ open: true, maxNotionalUsd: null, builder: true, builderBps: 2, delegate: true }));
  await context.route("**/api/solana/futures/delegate", json({ open: true, account: true, active: false, elsewhere: false, swapLocked: true, keyLamports: null, low: false, floatLamports: 10_000_000, enableLamports: 29_359_640 }));
  await context.route(`**/api/solana/futures/collateral?owner=${OWNER}*`, json({ deposit: true, withdraw: true, maxMicro: null, maxDeposit: null, walletUsdc: "250000000" }));
  await context.route(`**/api/solana/futures/ticket?wallet=${OWNER}*`, json({ ...figures(), observedAt: Date.now() }));
  await context.route(`**/api/solana/futures/history?wallet=${OWNER}*`, json({ wallet: OWNER, symbol: null, trades: [], realizedPnlUsd: 0, feesUsd: 0, observedAt: Date.now() }));
}

let failed = 0;
for (const where of PAGES) {
  let context = null;
  for (let run = 1; run <= RUNS; run += 1) {
    if (!context || !KEEP) context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: run % 2 || KEEP ? "uk-UA" : "en-US" });
    if (run === 1 || !KEEP) await context.route("**/api/**", fromSource);
    if (run === 1 || !KEEP) {
      await context.route("**/api/auth/solana/session*", json({ signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
      if (!LIVE) await stubbed(context);
    }
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error?.stack ?? error)));
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
    });
    if (run === 1 || !KEEP) await context.addInitScript(({ owner, remembered }) => {
      // A returning person: the site was granted this wallet before, so the page connects it by itself.
      if (remembered) window.localStorage.setItem("ryntra.solana.wallet-hint.v1", "Phantom");
      const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
      const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
      const wallet = {
        version: "1.0.0",
        name: "Phantom",
        icon,
        chains: ["solana:mainnet"],
        accounts: [account],
        features: {
          "standard:connect": { version: "1.0.0", connect: async () => ((wallet.accounts = [account]), { accounts: [account] }) },
          "standard:disconnect": { version: "1.0.0", disconnect: async () => void (wallet.accounts = []) },
          "standard:events": { version: "1.0.0", on: () => () => {} },
          "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0, 1], signTransaction: () => new Promise(() => {}) },
          "solana:signMessage": { version: "1.0.0", signMessage: () => new Promise(() => {}) },
        },
      };
      window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
    }, { owner: OWNER, remembered: process.env.NO_WALLET !== "1" });
    await page.goto(`${base}${where}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
    await page.waitForTimeout(Number(process.env.SETTLE_MS ?? 9_000));
    const connected = await page.evaluate((owner) => document.body.innerText.includes(owner.slice(0, 4)), OWNER).catch(() => false);
    const hydration = errors.filter((text) => HYDRATION.test(text));
    if (hydration.length) failed += 1;
    console.log(`${where} #${run}: ${hydration.length ? `HYDRATION ×${hydration.length}` : "clean"}${connected ? "" : " (wallet not seen on screen)"}`);
    if (hydration.length && (process.env.FULL || failed === 1)) console.log(hydration.map((text) => text.slice(0, 4_000)).join("\n---\n"));
    await page.close();
    if (!KEEP) await context.close();
  }
  if (KEEP) await context.close();
}
await browser.close();
console.log(failed ? `${failed} load(s) with a hydration error` : "every load hydrated clean");
process.exit(failed ? 1 : 0);
