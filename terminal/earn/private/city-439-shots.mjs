// DLMM Pro and a grid's «Stop» with the private balance, for the eyes: 1440×900 on a desk, 390×844 and
// 360×800 on a phone, Ukrainian and English → <out>/<state>-<size>-<lang>.jpg, with a report of each screen.
//   - pro: a pool of DLMM Pro in the private mode — its ticket with the band «what others see», its one line and «i»,
//     the private balance's figure in the amount, the one amber button;
//   - pro-info: the same with the «i» opened;
//   - grid: «By itself» on the Grid — a grid stopped, and under its card where what the stop brought went: into the
//     private balance, and a coin left on the wallet with «Back to private balance»;
//   - take: «Launch → My coins» — a coin with fees to take: one quiet «Take» with the engine's figure on its row; a coin
//     with none: no button (the creator's wallet is a live launcher's, read-only; the claim's Review is a fixture).
//   node terminal/earn/private/city-439-shots.mjs [out] [baseUrl] [source]          SIZES=1440,390,360  LANGS=uk,en
// The stand: `next dev` with NEXT_PUBLIC_RYNTRA_TERMINAL=stand NEXT_PUBLIC_RYNTRA_PRIVATE=devnet
// NEXT_PUBLIC_RYNTRA_CITY_EARN_PRO=open NEXT_PUBLIC_RYNTRA_GRID_AUTO=devnet. The pools, prices and logos come from
// `source` (ryntra.io); the pier list is told it runs on the private balance's network; the grid's engine answers from
// fixtures; the flow's end on the grid card is the store's, set through its dev hook. A stub wallet connects and never
// signs — nothing is built, signed or sent.
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-439");
const base = process.argv[3] ?? "http://localhost:3439";
const source = process.argv[4] ?? "https://ryntra.io";
mkdirSync(out, { recursive: true });

const MET = "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL";
const OWNER = "4EeXQa4MKrBSwDj9pHEoZXjiiUaZmWzveGq5X9dUKPGW";
const MARKET = { ...JSON.parse(readFileSync("docs/shots/grid-dlmm-pro/market-met-mainnet.json", "utf8")).answer.value, network: "devnet" };
const SETTINGS = "7Xu4WsKYsHWbJyfAZrmFCmTyn1Nj3oCSkw9BLMm2YwcP";
/* A pool of DLMM Pro the live list serves: SOL–USDC by default (`PRO_POOL` — another). */
const PRO_POOL = process.env.PRO_POOL ?? "AdmoAEv4VKu2nUwYt8Ps59SoPnF53yFxQgZD6sFwMZF5";
const KEY = "g:devnet:stand:203";
const GRIDS = [{ key: KEY, pool: MARKET.pool, coin: MET, settings: SETTINGS, vaultIndex: 203, status: "stopped", policies: false, left: false, orders: 0, vault: { coinRaw: "0", quoteRaw: "0", lamports: "0" }, expiresAt: null, shape: { lower: 0.3, upper: 0.42, levels: 8 }, amount: 50 }];
/* What the stop brought: SOL into the private balance with no new signature, MET — its deposit did not fit, it waits on the wallet. */
/* A live launcher's address to read «My coins» from (`CREATOR`, read only; no default — the «take» shots are skipped
   without it) and a Review that counts 2.45 USDC to take on its first coin. */
const CREATOR = process.env.CREATOR ?? null;
const USDC = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6, dollar: true };
let TAKE = null;
const review = (token, wallet, fees) => ({ network: "solana:mainnet", token, wallet, pair: USDC, shared: false, claimsV2: true, pockets: [], blockedBy: null, transactions: fees ? [{ index: 1, sources: [], payout: false }] : [], expectedRaw: fees ? "2450000" : "0", networkCostLamports: fees ? "5000" : null, surplus: null, position: null });
const END = { kind: "wallet", flow: "exit", out: null, pool: [], floor: { sol: "0", tokens: {} }, mints: [MET], hidden: [{ mint: "SOL", amount: "412000000", signature: "a" }], onWallet: [{ mint: MET, amount: "118500000" }], stays: [] };

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });
const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
  { name: "360", width: 360, height: 800, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const report = [];

async function fromSource(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() !== "GET") return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  try {
    const answer = await fetch(`${source}${url.pathname}${url.search}`, { headers: { accept: request.headers().accept ?? "*/*", origin: source, referer: `${source}/earn` } });
    let body = Buffer.from(await answer.arrayBuffer());
    /* The piers are told they run where the stand's private balance runs: the add's own plan, not «another network». */
    if (url.pathname === "/api/v1/earn/pro/piers" && answer.ok) body = Buffer.from(JSON.stringify({ ...JSON.parse(body.toString("utf8")), network: "devnet" }));
    return route.fulfill({ status: answer.status, contentType: answer.headers.get("content-type") ?? "application/json", body });
  } catch {
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  }
}
/** Until React owns the element: a press before that does nothing. */
const hydrated = (page, selector) =>
  page.waitForFunction((sel) => [...document.querySelectorAll(sel)].some((el) => Object.keys(el).some((key) => key.startsWith("__reactProps"))), selector, { timeout: 240_000 }).catch(() => {});
/** The development build's own badge is not the product: hidden on the frames. */
const NO_DEV_BADGE = () => {
  const style = document.createElement("style");
  style.textContent = "nextjs-portal{display:none!important}";
  document.addEventListener("DOMContentLoaded", () => document.head.append(style));
};
const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** A fresh context and page: the stand's routes, the stub wallet, the private mode on. `proxy` — the rest of the routes from `source`. */
async function fresh(size, lang, proxy = true) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, colorScheme: "dark", locale: lang === "uk" ? "uk-UA" : "en-US", timezoneId: "Europe/Kyiv" });
  await context.addInitScript(() => localStorage.setItem("ryntra.private.mode.v2", "private"));
  await context.addInitScript(NO_DEV_BADGE);
  if (proxy) await context.route("**/api/**", fromSource);
  await context.route("**/api/v1/privacy**", (route) => json(route, { error: { code: "UNAVAILABLE", message: "" } }, 503));
  await context.route("**/api/v1/ladders/market*", (route) => json(route, { market: new URL(route.request().url()).searchParams.get("mint") === MET ? MARKET : null }));
  await context.route("**/api/v1/ladders/orders*", (route) => json(route, { orders: [] }));
  await context.route("**/api/solana/holdings*", (route) => json(route, {}, 503));
  await context.route("**/api/auth/solana/session*", (route) => json(route, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
  await context.route("**/api/bots/grid-auto", (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "status") return json(route, { ok: true, network: "devnet", grids: GRIDS });
    return json(route, { error: { code: "UNAVAILABLE", message: "" } }, 503);
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.addInitScript(({ owner }) => {
    const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
    const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet", "solana:devnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
    const wallet = {
      version: "1.0.0",
      name: "Phantom",
      icon,
      chains: ["solana:mainnet", "solana:devnet"],
      accounts: [],
      features: {
        "standard:connect": { version: "1.0.0", connect: async (input) => (input?.silent ? { accounts: [] } : ((wallet.accounts = [account]), { accounts: [account] })) },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => void (wallet.accounts = []) },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: () => new Promise(() => {}) },
        "solana:signMessage": { version: "1.0.0", signMessage: () => new Promise(() => {}) },
      },
    };
    window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
  }, { owner: OWNER });
  const tap = async (locator) => (size.mobile ? locator.tap() : locator.click());
  const shot = async (state, what) => {
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(out, `${state}-${size.name}-${lang}.jpg`), quality: 86, type: "jpeg" });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const said = await page.locator(what).first().innerText({ timeout: 2_000 }).catch(() => "—");
    report.push(`${state}-${size.name}-${lang}: «${said.replace(/\s+/g, " ").trim().slice(0, 220)}» · sideways ${overflow} px`);
  };
  const ready = () => page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait"), null, { timeout: 60_000 }).catch(() => {});
  return { context, page, errors, tap, shot, ready };
}

for (const size of SIZES) {
  for (const lang of LANGS) {
    {
      const { context, page, errors, tap, shot, ready } = await fresh(size, lang);
      try {
        /* ---- a pool of DLMM Pro ---- */
        await page.goto(`${base}/pool/${PRO_POOL}?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 400_000 });
        await ready();
        const part = page.locator("[data-private-earn=add]").first();
        const found = await part.waitFor({ timeout: 240_000 }).then(() => true).catch(() => false);
        if (found) {
          await page.waitForTimeout(1_500);
          await part.evaluate((el) => el.scrollIntoView({ block: "center" }));
          await shot("pro", "[data-private-earn=add]");
          await tap(part.getByRole("button").last()).catch(() => {});
          await page.waitForTimeout(600);
          await shot("pro-info", "[data-private-earn=add]");
          await page.keyboard.press("Escape").catch(() => {});
        } else report.push(`pro-${size.name}-${lang}: the private part did not show`);

      } catch (error) {
        report.push(`pro-${size.name}-${lang}: ${String(error).split("\n")[0]}`);
      }
      if (errors.length) report.push(`  page errors: ${errors.slice(0, 3).join(" | ")}`);
      await context.close();
    }
    {
      const { context, page, errors, tap, shot, ready } = await fresh(size, lang, false);
      try {
        /* ---- the grid's «Stop» ---- */
        await page.goto(`${base}/bots/grid?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 400_000 });
        await page.waitForSelector("[data-bot='grid']", { timeout: 300_000 });
        await ready();
        await hydrated(page, "[data-grid-connect]");
        const connect = page.locator("[data-grid-connect]");
        if (await connect.count()) {
          await tap(connect.first());
          await page.waitForTimeout(900);
          const scope = size.mobile ? page.getByRole("dialog").last() : page;
          const pick = scope.getByRole("button", { name: "Phantom" });
          if (await pick.count()) await tap(pick.first()).catch(() => pick.first().click({ force: true }));
          await page.waitForTimeout(3_000);
          if (size.mobile) await page.keyboard.press("Escape").catch(() => {});
        }
        await page.evaluate(({ owner, key, end }) => {
          const big = (c) => ({ ...c, amount: BigInt(c.amount) });
          const shown = { ...end, floor: { sol: 0n, tokens: {} }, hidden: end.hidden.map(big), onWallet: end.onWallet.map(big) };
          window.__privateEarn?.setState({ owner, on: key, flow: "exit", step: null, end: shown });
        }, { owner: OWNER, key: KEY, end: END });
        const card = page.locator(`[data-grid-auto-row]`).first();
        const shown = await card.waitFor({ timeout: 60_000 }).then(() => true).catch(() => false);
        if (shown) {
          await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
          await shot("grid", "[data-grid-auto-row]");
        } else report.push(`grid-${size.name}-${lang}: the card did not show · ${JSON.stringify(await page.evaluate(() => ({ grids: window.__gridAuto?.getState().grids?.length ?? null, on: window.__privateEarn?.getState().on ?? null, owner: window.__privateEarn?.getState().owner ?? null, auto: Boolean(document.querySelector("[data-grid-auto]")), connect: document.querySelectorAll("[data-grid-connect]").length })))}`);
      } catch (error) {
        report.push(`grid-${size.name}-${lang}: ${String(error).split("\n")[0]}`);
      }
      if (errors.length) report.push(`  page errors: ${errors.slice(0, 3).join(" | ")}`);
      await context.close();
    }
    /* ---- «Launch → My coins» ---- */
    await takeShot(size, lang);
  }
}
/** «Launch → My coins» as the live launcher's wallet sees it: the coin with fees has its «Take», the rest none. */
async function takeShot(size, lang) {
  if (!CREATOR) {
    report.push(`take-${size.name}-${lang}: skipped — set CREATOR to a live launcher's address`);
    return;
  }
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, colorScheme: "dark", locale: lang === "uk" ? "uk-UA" : "en-US", timezoneId: "Europe/Kyiv" });
  await context.addInitScript(() => localStorage.setItem("ryntra.private.mode.v2", "private"));
  await context.addInitScript(NO_DEV_BADGE);
  await context.route("**/api/**", fromSource);
  await context.route("**/api/v1/privacy**", (route) => json(route, { error: { code: "UNAVAILABLE", message: "" } }, 503));
  await context.route("**/api/auth/solana/session*", (route) => json(route, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
  await context.route("**/api/v1/launch/*/claim/review*", (route) => {
    const url = new URL(route.request().url());
    const token = url.pathname.split("/")[4];
    TAKE ??= token;
    return json(route, review(token, url.searchParams.get("wallet"), token === TAKE));
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.addInitScript(({ owner }) => {
    const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
    const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet", "solana:devnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
    const wallet = { version: "1.0.0", name: "Phantom", icon, chains: ["solana:mainnet", "solana:devnet"], accounts: [], features: {
      "standard:connect": { version: "1.0.0", connect: async (input) => (input?.silent ? { accounts: [] } : ((wallet.accounts = [account]), { accounts: [account] })) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => void (wallet.accounts = []) },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: () => new Promise(() => {}) },
      "solana:signMessage": { version: "1.0.0", signMessage: () => new Promise(() => {}) },
    } };
    window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
  }, { owner: CREATOR });
  const tap = async (locator) => (size.mobile ? locator.tap() : locator.click());
  try {
    await page.goto(`${base}/launch?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 400_000 });
    await page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait"), null, { timeout: 60_000 }).catch(() => {});
    await hydrated(page, "[role=tablist] [role=tab]");
    await page.waitForTimeout(1_500);
    const tab = page.locator("[role=tablist] [role=tab]:nth-child(2)").filter({ visible: true }).first();
    await tap(tab).catch(() => {});
    await page.waitForTimeout(1_200);
    /* The blank state's own «Connect», then the stub wallet. */
    const connect = page.locator("[data-launch-blank] button").filter({ visible: true }).first();
    if (await connect.count()) {
      await tap(connect).catch(() => {});
      await page.waitForTimeout(900);
      const pick = page.getByRole("button", { name: "Phantom" }).filter({ visible: true });
      if (await pick.count()) await tap(pick.first()).catch(() => pick.first().click({ force: true }));
      await page.waitForTimeout(3_000);
    }
    const take = page.locator("[data-launch-take]").filter({ visible: true }).first();
    const found = await take.waitFor({ timeout: 90_000 }).then(() => true).catch(() => false);
    if (found) await take.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(1_200);
    await page.screenshot({ path: path.join(out, `take-${size.name}-${lang}.jpg`), quality: 86, type: "jpeg" });
    const buttons = await page.locator("[data-launch-take]").filter({ visible: true }).allInnerTexts();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    report.push(`take-${size.name}-${lang}: buttons ${JSON.stringify(buttons)} · sideways ${overflow} px`);
  } catch (error) {
    report.push(`take-${size.name}-${lang}: ${String(error).split("\n")[0]}`);
  }
  if (errors.length) report.push(`  page errors: ${errors.slice(0, 3).join(" | ")}`);
  await context.close();
}

await browser.close();
console.log(report.join("\n"));
