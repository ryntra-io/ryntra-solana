// Solflare through the header's wallet, for the eyes and the record → <out>/solflare-<state>-<size>-<lang>.jpg and
// <out>/solflare-report.txt.
//   node terminal/shell/solflare-pass.mjs [out] [baseUrl]
// A stand with the terminal on (`NEXT_PUBLIC_RYNTRA_TERMINAL=stand`). The wallet is the twin of Solflare's own
// (`./stand-solflare.mjs`): it never holds a key, and every question the page asks it is written down. The sign-in's
// server is answered here; nothing reaches a network that moves money.
// The walk, in each language:
//   1. alone in the browser, Solflare is asked straight from the header; beside another wallet, the list holds it among
//      the installed ones;
//   2. a closed connection window, or one answered with Solflare's wordless object, is the person's «no»: one calm
//      line, never the error's red, never «[object Object]»;
//   3. a window still open past the prompt's patience: the calm line, on all six screens; the late «yes» is taken;
//   4. a page loaded with Solflare remembered: its silent restore opens a window (Solflare ignores `silent`) — closed,
//      it is asked once, and never again on the tab's return;
//   5. the sign-in refused with Solflare's wordless object: «nothing was signed», never «[object Object]».
// SIZES=phone,1440 and LANGS=uk,en narrow a run.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { LINE } from "../../city/lib/trade/words.ts";
import { ACCOUNT_WORDS } from "../../city/lib/quarter/words.ts";
import { WALLET } from "./words.ts";
import { sizesAsked } from "../futures/shot-sizes.mjs";
import { solflareTwin } from "./stand-solflare.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const sharp = require("sharp");

const out = path.resolve(process.argv[2] ?? "docs/shots/solflare");
const base = process.argv[3] ?? "http://localhost:3542";
mkdirSync(out, { recursive: true });

const SYSTEM_CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const chrome = process.env.PRESS_CHROME || (existsSync(SYSTEM_CHROME) ? SYSTEM_CHROME : null);
const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});
const SIZES = sizesAsked();
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const OWNER = "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N";
const HINT = "ryntra.solana.wallet-hint.v1";
const report = [];
const faults = [];
const check = (where, ok, what) => {
  report.push(`${ok ? "ok  " : "FAIL"} ${where}: ${what}`);
  if (!ok) faults.push(`${where}: ${what}`);
};

const desk = SIZES.find((size) => size.name === "1440") ?? SIZES.find((size) => !size.mobile) ?? SIZES[0];
const phone = SIZES.find((size) => size.mobile) ?? null;

for (const lang of LANGS) {
  const words = { line: LINE[lang], account: ACCOUNT_WORDS[lang], wallet: WALLET[lang] };
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  /** One browser window at a size, with the twin set as asked and the stand's answers in place. */
  const windowAt = async (size, twin, { others = false } = {}) => {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === "uk" ? "uk-UA" : "en-US", timezoneId: "Europe/Kyiv" });
    // Every engine read is answered here, at once: the shell's header is what is looked at, not the page under it.
    await context.route((url) => url.pathname.startsWith("/api/"), (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/auth/solana/session") return json(route, { signedIn: false, walletAddress: null, proof: null, at: Date.now() });
      if (url.pathname === "/api/auth/solana" && route.request().method() === "GET") {
        const address = url.searchParams.get("address");
        const input = { domain: "ryntra.io", address, statement: "Sign in to Ryntra.", uri: "https://ryntra.io", version: "1", chainId: "mainnet", nonce: "stand0nce", issuedAt: new Date().toISOString(), expirationTime: new Date(Date.now() + 600_000).toISOString() };
        return json(route, { input, message: `ryntra.io wants you to sign in with your Solana account:\n${address}\n\nSign in to Ryntra.` });
      }
      if (url.pathname === "/api/auth/solana") return json(route, { ok: true, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
      if (url.pathname.startsWith("/api/predictions/pari")) return json(route, { pari: [], next: null });
      return json(route, { error: { code: "PROVIDER_UNAVAILABLE", reason: "stand" } }, 503);
    });
    const page = await context.newPage();
    await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "nextjs-portal { display: none !important; }" }))));
    await page.addInitScript(solflareTwin, { address: OWNER, base: true, wrap: "Stand", ...twin });
    // A second wallet, so the header lists the wallets instead of going straight to the only one. It never answers.
    if (others) {
      await page.addInitScript(() => {
        const wallet = {
          version: "1.0.0",
          name: "Phantom",
          icon: `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`,
          chains: ["solana:mainnet"],
          accounts: [],
          features: {
            "standard:connect": { version: "1.0.0", connect: () => new Promise(() => {}) },
            "standard:events": { version: "1.0.0", on: () => () => {} },
            "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: () => new Promise(() => {}) },
          },
        };
        window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
        window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
      });
    }
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
    return { context, page, errors };
  };
  const open = async (page, { remembered }) => {
    await page.goto(`${base}/predictions/pari?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 240_000 });
    await page.evaluate(({ remembered, HINT }) => (remembered ? localStorage.setItem(HINT, "Solflare") : localStorage.removeItem(HINT)), { remembered, HINT });
    await page.goto(`${base}/predictions/pari?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 240_000 });
    await page.waitForSelector('[data-terminal="wallet"]', { timeout: 240_000 });
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-terminal="wallet"]');
      return !!el && Object.keys(el).some((k) => k.startsWith("__reactFiber"));
    }, null, { timeout: 240_000 });
    await page.waitForFunction(() => document.fonts.status === "loaded", null, { timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(1_200);
  };
  const seen = (page) => page.evaluate(() => window.__solflare.seen.map((entry) => ({ ...entry })));
  const lineOf = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll("p")]
        .filter((p) => /popLine|popError/.test(p.className) && p.offsetParent !== null)
        .map((p) => ({ text: p.textContent, calm: /popLine/.test(p.className), red: /popError/.test(p.className), color: getComputedStyle(p).color })),
    );
  const shot = async (page, size, name) => {
    await page.waitForTimeout(500);
    const bytes = await page.screenshot({ type: "jpeg", quality: 90 });
    const meta = await sharp(bytes).metadata();
    const image = meta.width > 1920 ? sharp(bytes).resize({ width: 1920 }) : sharp(bytes);
    await image.jpeg({ quality: 70, mozjpeg: true }).toFile(path.join(out, `solflare-${name}-${size.name}-${lang}.jpg`));
    const spill = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (spill > 1) faults.push(`${size.name}/${lang} ${name}: the page is ${spill}px wider than the window`);
  };
  const header = (page) => page.locator('[data-terminal="wallet"]').first();
  /** The header's «Connect wallet»: straight to Solflare when it is the only wallet, else its row in the list. */
  const chooseSolflare = async (page) => {
    await header(page).click();
    const row = page.locator('[data-wallet="Solflare"]').first();
    if (await row.waitFor({ timeout: 2_500 }).then(() => true, () => false)) await row.click();
  };

  // 1 · the list of wallets, beside another one.
  for (const size of [desk, phone].filter(Boolean)) {
    const { context, page, errors } = await windowAt(size, { connect: "close" }, { others: true });
    await open(page, { remembered: false });
    await header(page).click();
    const row = page.locator('[data-wallet="Solflare"]').first();
    const listed = await row.waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const installed = listed && (await row.evaluate((el) => el.closest('[role="group"]')?.getAttribute("aria-label") ?? ""));
    check(`${size.name}/${lang} list`, listed && installed === words.wallet.installed, `Solflare listed among «${installed || "—"}»`);
    await shot(page, size, "list");
    if (errors.length) faults.push(`${size.name}/${lang}: page errors ${JSON.stringify(errors)}`);
    await context.close();
  }

  // 2 · alone in the browser: straight to Solflare from the header; its window closed, or answered with the object
  //     Solflare passes on as text, is one calm line.
  for (const [connect, state] of [["close", "closed"], ["refuse", "connect-refused"]]) {
    for (const size of [desk, phone].filter(Boolean)) {
      const { context, page, errors } = await windowAt(size, { connect });
      await open(page, { remembered: false });
      await chooseSolflare(page);
      await page.waitForTimeout(1_500);
      const lines = await lineOf(page);
      const said = lines.find((line) => line.text === words.account.noWallet);
      check(`${size.name}/${lang} ${state}`, Boolean(said?.calm) && !lines.some((line) => line.red || line.text.includes("[object")), `after the window's answer: ${JSON.stringify(lines)}`);
      const asked = (await seen(page)).filter((entry) => entry.ask === "connect").length;
      check(`${size.name}/${lang} ${state} asks`, asked === 1, `Solflare asked ${asked} time(s)`);
      await shot(page, size, state);
      if (errors.length) faults.push(`${size.name}/${lang}: page errors ${JSON.stringify(errors)}`);
      await context.close();
    }
  }

  // 3 · a window still open past the patience: the calm line on six screens, then the late «yes».
  {
    const first = SIZES[0];
    const { context, page, errors } = await windowAt(first, { connect: "hang" });
    await open(page, { remembered: false });
    await chooseSolflare(page);
    await page.waitForFunction((text) => [...document.querySelectorAll("p")].some((p) => p.textContent === text && p.offsetParent !== null), words.line.walletWaiting, { timeout: 40_000 }).catch(() => {});
    const lines = await lineOf(page);
    const waiting = lines.find((line) => line.text === words.line.walletWaiting);
    check(`${lang} waiting`, Boolean(waiting?.calm) && !waiting?.red, `past the patience: ${JSON.stringify(lines)}`);
    for (const size of SIZES) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.waitForTimeout(700);
      // The panel stays open across the window's new size; on the phone it is the sheet from the bottom.
      await shot(page, size, "waiting");
    }
    await page.setViewportSize({ width: desk.width, height: desk.height });
    await page.evaluate(() => window.__solflare.approveLate());
    const taken = await page.waitForFunction(() => !document.querySelector('[data-terminal="wallet"][data-connect]'), null, { timeout: 15_000 }).then(() => true, () => false);
    const asked = (await seen(page)).filter((entry) => entry.ask === "connect").length;
    check(`${lang} late yes`, taken && asked === 1, `the late «yes» ${taken ? "connected" : "was lost"}; Solflare asked ${asked} time(s)`);
    await page.waitForTimeout(1_500);
    await shot(page, desk, "late-yes");
    if (errors.length) faults.push(`${lang} waiting: page errors ${JSON.stringify(errors)}`);
    await context.close();
  }

  // 4 · a page loaded with Solflare remembered, its window closed: asked once, never again.
  for (const size of [desk, phone].filter(Boolean)) {
    const { context, page, errors } = await windowAt(size, { connect: "close" });
    await open(page, { remembered: true });
    await page.waitForTimeout(30_000);
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("pageshow"));
    });
    await page.waitForTimeout(4_000);
    const asks = (await seen(page)).filter((entry) => entry.ask === "connect");
    const lines = await lineOf(page);
    check(`${size.name}/${lang} restore closed`, asks.length === 1 && !lines.some((line) => line.red), `Solflare asked ${asks.length} time(s) over 34 s and a return to the tab (argument ${JSON.stringify(asks[0]?.argument ?? null)}); lines ${JSON.stringify(lines.map((l) => l.text))}`);
    await shot(page, size, "restore-closed");
    if (errors.length) faults.push(`${size.name}/${lang} restore: page errors ${JSON.stringify(errors)}`);
    await context.close();
    // The same page with the window answered «yes»: connected without a click.
    const again = await windowAt(size, { connect: "approve" });
    await open(again.page, { remembered: true });
    const restored = await again.page.waitForFunction(() => !document.querySelector('[data-terminal="wallet"][data-connect]'), null, { timeout: 20_000 }).then(() => true, () => false);
    const asked = (await seen(again.page)).filter((entry) => entry.ask === "connect").length;
    check(`${size.name}/${lang} restore yes`, restored && asked === 1, `remembered Solflare ${restored ? "came back" : "did not come back"}; asked ${asked} time(s)`);
    await again.context.close();
  }

  // 5 · the sign-in refused with Solflare's wordless object.
  for (const size of [desk, phone].filter(Boolean)) {
    const { context, page, errors } = await windowAt(size, { connect: "approve", message: "refuse" });
    await open(page, { remembered: false });
    await chooseSolflare(page);
    await page.waitForFunction((text) => [...document.querySelectorAll("p")].some((p) => p.textContent === text && p.offsetParent !== null), words.account.declined, { timeout: 30_000 }).catch(() => {});
    const lines = await lineOf(page);
    const text = await page.evaluate(() => document.body.innerText);
    const said = lines.find((line) => line.text === words.account.declined);
    check(`${size.name}/${lang} sign-in refused`, Boolean(said?.calm) && !/\[object/.test(text), `after a wordless refusal: ${JSON.stringify(lines)}`);
    const asks = await seen(page);
    check(`${size.name}/${lang} sign-in asked`, asks.some((entry) => entry.ask === "signMessage"), `Solflare asked: ${asks.map((entry) => entry.ask).join(", ")}`);
    await shot(page, size, "signin-refused");
    if (errors.length) faults.push(`${size.name}/${lang} sign-in: page errors ${JSON.stringify(errors)}`);
    await context.close();
  }
}

await browser.close();
writeFileSync(path.join(out, "solflare-report.txt"), [...report, "", faults.length ? `faults (${faults.length}):` : "faults: none", ...faults].join("\n") + "\n");
console.log([...report, faults.length ? `faults: ${faults.length}` : "faults: none", ...faults].join("\n"));
process.exitCode = faults.length ? 1 : 0;
