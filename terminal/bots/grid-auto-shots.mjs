// «By itself» on the Grid for the eyes: 1440×900 on a desk and 390×844 on a phone, English and Ukrainian →
// <out>/<state>-<size>-<lang>.jpg, with a report of what each screen said and any page that scrolls sideways.
//   node terminal/bots/grid-auto-shots.mjs <out> [baseUrl] [source]          SIZES=w1440,phone  LANGS=uk,en
// The stand: the terminal's stand switch, the grid's window on mainnet and «By itself» drawn for it
// (NEXT_PUBLIC_RYNTRA_TERMINAL=stand NEXT_PUBLIC_RYNTRA_CITY_PRO_LIMITS=mainnet NEXT_PUBLIC_RYNTRA_GRID_AUTO=mainnet —
// windows only: every server gate stays closed). The market, candles and logos come from `source` (ryntra.io); MET's
// DLMM Pro market is the lane's recorded answer; the grid's engine answers from fixtures shaped like its door — one
// grid at work, one stopped with its money still in the vault. A stub wallet connects and never signs; a review
// answers 503 — nothing is built, signed or sent.
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-408");
const base = process.argv[3] ?? "http://localhost:3408";
const source = process.argv[4] ?? "https://ryntra.io";
mkdirSync(out, { recursive: true });

const MET = "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL";
const OWNER = "4EeXQa4MKrBSwDj9pHEoZXjiiUaZmWzveGq5X9dUKPGW";
const MARKET = JSON.parse(readFileSync("docs/shots/grid-dlmm-pro/market-met-mainnet.json", "utf8")).answer.value;
const expiresAt = Math.floor(Date.now() / 1000) + 29 * 86_400;
const SETTINGS = "7Xu4WsKYsHWbJyfAZrmFCmTyn1Nj3oCSkw9BLMm2YwcP";
const row = (vaultIndex, status, fields) => ({ key: `g:mainnet:stand:${vaultIndex}`, pool: MARKET.pool, coin: MET, settings: SETTINGS, vaultIndex, status, policies: false, left: true, orders: 0, vault: { coinRaw: "0", quoteRaw: "0", lamports: "0" }, expiresAt, shape: { lower: 0.3, upper: 0.42, levels: 8 }, amount: 50, ...fields });
/* At work; half-started (the money in the vault, no rule yet); past its end; stopped with money still in the vault; sent and not yet read back. */
const GRIDS = [
  /* A grid her stop under the band ended — every order off, the coin in her vault. */
  row(205, "working", { policies: true, orders: 0, vault: { coinRaw: "61000000", quoteRaw: "2100000", lamports: "88000000" }, stop: { pct: 10, price: 0.27 }, halted: true }),
  row(200, "working", { policies: true, orders: 3, vault: { coinRaw: "0", quoteRaw: "4210000", lamports: "88000000" }, shape: { lower: 0.3, upper: 0.42, levels: 12 }, amount: 200 }),
  row(201, "partial", { vault: { coinRaw: "1000000", quoteRaw: "40000000", lamports: "100000000" } }),
  row(202, "expired", { policies: true, orders: 2 }),
  row(203, "stopped", { vault: { coinRaw: "0", quoteRaw: "1500000", lamports: "90000000" } }),
  row(204, "checking", { policies: true }),
];

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });
const SIZES = [
  { name: "w1440", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const report = [];

async function fromSource(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() !== "GET") return route.fulfill({ status: 204, body: "" });
  try {
    const answer = await fetch(`${source}${url.pathname}${url.search}`, { headers: { accept: request.headers().accept ?? "*/*", origin: source, referer: `${source}/bots/grid` } });
    return route.fulfill({ status: answer.status, contentType: answer.headers.get("content-type") ?? "application/json", body: Buffer.from(await answer.arrayBuffer()) });
  } catch {
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  }
}
const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

for (const size of SIZES) {
  for (const lang of LANGS) {
    const T = lang === "uk" ? { self: "Сам", how: "Як це працює", cost: "Скільки коштує", where: "Де вона живе" } : { self: "By itself", how: "How it runs", cost: "What it costs", where: "Where it lives" };
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === "uk" ? "uk-UA" : "en-US" });
    await context.route("**/api/**", fromSource);
    await context.route("**/api/v1/ladders/market*", (route) => json(route, { market: new URL(route.request().url()).searchParams.get("mint") === MET ? MARKET : null }));
    await context.route("**/api/v1/ladders/orders*", (route) => json(route, { orders: [] }));
    await context.route("**/api/v1/ladders/review", (route) => json(route, { error: { code: "UNAVAILABLE", message: "" } }, 503));
    await context.route("**/api/solana/holdings*", (route) => json(route, {}, 503));
    await context.route("**/api/auth/solana/session*", (route) => json(route, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
    await context.route("**/api/growth/cards?*", (route) => json(route, { error: "proof required", proof: false }, 401));
    const asked = [];
    await context.route("**/api/bots/grid-auto", (route) => {
      const body = route.request().postDataJSON();
      asked.push(body.action);
      if (body.action === "status") return json(route, { ok: true, network: "mainnet", grids: GRIDS });
      return json(route, { error: { code: "UNAVAILABLE", message: "" } }, 503);
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.addInitScript(({ owner }) => {
      const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
      const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
      const wallet = {
        version: "1.0.0",
        name: "Phantom",
        icon,
        chains: ["solana:mainnet"],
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
    const shot = async (state) => {
      await page.waitForTimeout(900);
      await page.screenshot({ path: path.join(out, `${state}-${size.name}-${lang}.jpg`), quality: 86, type: "jpeg" });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      const said = await page.locator("[data-grid-place], [data-grid-connect]").first().textContent({ timeout: 2_000 }).catch(() => "—");
      const line = await page.locator("[data-grid-auto-line]").first().textContent({ timeout: 1_000 }).catch(() => "");
      /* No cap on any sum is drawn anywhere: no «≤», no «a day», no per-order bound. */
      const caps = await page.evaluate(() => /≤|per order|a day ≤|day ≤|на ордер|день ≤/i.test(document.body.innerText));
      const place = await page.locator("[data-grid-place], [data-grid-connect]").first().boundingBox().catch(() => null);
      report.push(`${state}-${size.name}-${lang}: action «${said?.trim()}» at y ${place ? Math.round(place.y) : "—"} · line «${line?.trim()}» · caps on screen ${caps} · sideways ${overflow} px`);
    };
    const tap = async (locator) => (size.mobile ? locator.tap() : locator.click());
    try {
      await page.goto(`${base}/bots/grid?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
      await page.waitForSelector("[data-bot='grid']", { timeout: 300_000 });
      await page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait"), null, { timeout: 60_000 }).catch(() => {});
      await page.waitForSelector("[data-grid-auto]", { timeout: 120_000 });
      await page.waitForTimeout(2_500);
      const connect = page.locator("[data-grid-connect]");
      if (await connect.count()) {
        await tap(connect.first());
        await page.waitForTimeout(900);
        const scope = size.mobile ? page.getByRole("dialog").last() : page;
        const pick = scope.getByRole("button", { name: "Phantom" });
        if (await pick.count()) await tap(pick.first()).catch(() => pick.first().click({ force: true }));
        await page.waitForTimeout(3_000);
        if (size.mobile) {
          await page.keyboard.press("Escape").catch(() => {});
          await page.waitForTimeout(800);
        }
      }
      const where = page.locator("[data-grid-auto]");
      await where.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await shot("me");
      await tap(where.getByRole("radio", { name: T.self }));
      await page.locator("[data-grid-auto-line]").waitFor({ timeout: 10_000 });
      await where.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await shot("self");
      await tap(where.getByRole("button", { name: T.how }));
      await page.waitForTimeout(500);
      await shot("self-info");
      await page.keyboard.press("Escape").catch(() => {});
      /* Her stop under the band — picked, its one line says what it does and what it does not. */
      const stopRule = page.locator("[data-grid-auto-stop-rule]");
      if (await stopRule.count()) {
        await tap(stopRule.getByRole("radio", { name: /10/ }).first()).catch(() => tap(stopRule.getByText(/10/).first()));
        await page.locator("[data-grid-auto-stop-line]").waitFor({ timeout: 10_000 }).catch(() => {});
        await stopRule.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await shot("self-stop");
        report.push(`${size.name}/${lang} stop line: «${(await page.locator("[data-grid-auto-stop-line]").first().textContent({ timeout: 1_000 }).catch(() => "—"))?.trim()}»`);
      } else report.push(`${size.name}/${lang}: no stop on the ticket`);
      /* What the one approval costs in SOL, its parts behind the «i». */
      await tap(page.getByRole("button", { name: T.cost }).first());
      await page.waitForTimeout(500);
      await shot("self-cost");
      await page.keyboard.press("Escape").catch(() => {});
      const mine = page.locator("[data-grid-auto-row]").first();
      await mine.waitFor({ timeout: 40_000 });
      await mine.evaluate((el, phone) => el.scrollIntoView({ block: phone ? "start" : "center" }), size.mobile);
      await shot("mine");
      await tap(mine.getByRole("button", { name: T.where }));
      await page.waitForTimeout(500);
      await shot("mine-where");
      report.push(`${size.name}/${lang}: the engine was asked ${JSON.stringify(asked)}`);
    } catch (error) {
      await page.screenshot({ path: path.join(out, `fail-${size.name}-${lang}.jpg`), type: "jpeg", quality: 80 }).catch(() => {});
      report.push(`${size.name}/${lang}: FAILED — ${String(error).slice(0, 300)}`);
    }
    if (errors.length) report.push(`${size.name}/${lang}: page errors — ${errors.join(" | ").slice(0, 400)}`);
    await context.close();
  }
}
await browser.close();
console.log(report.join("\n"));
