// A DLMM Pro pool with nothing at its price, which lags the market: the list and the ticket, for the eyes, at
// 1440, 820 and 390, English and Ukrainian → <out>/<phase>/<state>-<width>-<lang>.jpg and <out>/<phase>/report.json.
//   node terminal/earn/city396-shots.mjs [out] [baseUrl] [phase]
// A stand on recorded answers only (no network, no wallet): `next dev` with NEXT_PUBLIC_RYNTRA_TERMINAL=open,
// NEXT_PUBLIC_RYNTRA_CITY_EARN=open, NEXT_PUBLIC_RYNTRA_CITY_EARN_PRO=open. The pool of the finding stands as `4YCS…`
// stood on 24.11: SOL · USDC at 68.23, nothing in it, the market at 71.5. The same answers serve the
// tree before the change (`before`, which reads nothing of `empty` and `market`) and after it. Nothing is signed.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const phase = process.argv[4] ?? "after";
const out = path.resolve(process.argv[2] ?? "docs/shots/city-396", phase);
const base = process.argv[3] ?? "http://localhost:3196";
mkdirSync(out, { recursive: true });

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MET = "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL";
const JITO = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const SOL_USD = 71.5;
const STALE = "4YCSkLxV5c9NvTuq3AhZjvVvLWkmYmTBrpVB3eZLvR7q";
const FRESH = "JiToFresh1111111111111111111111111111111111";
const STEP_BPS = (Math.pow(1.0001, 10) - 1) * 10_000;

const coin = (mint, symbol, name, decimals, usd) => ({ mint, symbol, name, decimals, icon: null, verified: true, usd });
const fee = (bps) => ({ totalBps: bps, baseBps: bps, dynamicBps: 0, mode: "fixed", protocolShareBps: 2000, collectedIn: "output" });
const row = (address, x, y, price, tickSpacing, feeBps, bonusBps, tvlUsd) => ({ address, kind: "static", x, y, price, tickSpacing, stepBps: (Math.pow(1.0001, tickSpacing) - 1) * 10_000, fee: fee(feeBps), bonusBps, reserves: { xRaw: tvlUsd ? "1000000000" : "0", yRaw: tvlUsd ? "1000000" : "0" }, tvlUsd, rewards: 0, open: { swap: true, deposits: true } });
const PRO = [
  row("JANXdizRntR7xoSbRDXEo2CCNDP9d5wzyCQCvv6Dxb6d", coin(MET, "MET", "Meteora", 6, 0.49), coin(SOL, "SOL", "Wrapped SOL", 9, SOL_USD), 0.0068, 128, 30, 60, 1_340_000),
  row("Admo1111111111111111111111111111111111111111", coin(SOL, "SOL", "Wrapped SOL", 9, SOL_USD), coin(USDC, "USDC", "USD Coin", 6, 1), 71.43, 1, 4, 1.6, 101_243),
  row(STALE, coin(SOL, "SOL", "Wrapped SOL", 9, SOL_USD), coin(USDC, "USDC", "USD Coin", 6, 1), 68.23, 10, 25, 10, 0),
  row(FRESH, coin(JITO, "JitoSOL", "Jito Staked SOL", 9, 88.4), coin(SOL, "SOL", "Wrapped SOL", 9, SOL_USD), 1.2363, 1, 10, 6, 0),
];
const pier = (address, x, y, solIsX, price, tickSpacing, feeBps, extra) => ({ address, x, y, solIsX, price, feeBps, tickSpacing, tickId: 0, depthLamports: "0", rewards: [], takesDeposits: true, stock: null, ...extra });
const PIERS = {
  network: "mainnet",
  piers: [
    pier(STALE, { mint: SOL, symbol: "SOL", decimals: 9 }, { mint: USDC, symbol: "USDC", decimals: 6 }, true, 68.23, 10, 25, { empty: true, market: { price: 71.5, gapPct: (68.23 / 71.5 - 1) * 100, steps: Math.log(68.23 / 71.5) / Math.log(1 + STEP_BPS / 10_000), far: true } }),
    pier(FRESH, { mint: JITO, symbol: "JitoSOL", decimals: 9 }, { mint: SOL, symbol: "SOL", decimals: 9 }, false, 1.2363, 1, 10, { empty: true, market: { price: 1.2364, gapPct: -0.008, steps: -0.8, far: false } }),
  ],
  at: new Date().toISOString(),
  care: false,
};
/** The pool's steps around its price, nothing on any of them; the market where Jupiter puts the pair. */
function bins(pool) {
  const stale = pool === STALE;
  const price = stale ? 68.23 : 1.2363;
  const step = stale ? STEP_BPS : 1.0001;
  const ratio = 1 + (stale ? STEP_BPS : 1) / 10_000;
  const market = stale ? 71.5 : 1.2364;
  return {
    venue: "pro",
    pool,
    x: stale ? { mint: SOL, decimals: 9 } : { mint: JITO, decimals: 9 },
    y: stale ? { mint: USDC, decimals: 6 } : { mint: SOL, decimals: 9 },
    stepBps: step,
    activeId: 0,
    price,
    bins: Array.from({ length: 81 }, (_, index) => ({ offset: index - 40, id: (index - 40) * (stale ? 10 : 1), price: price * Math.pow(ratio, index - 40), x: "0", y: "0" })),
    market: { price: market, gapPct: (price / market - 1) * 100 },
    rent: null,
    at: new Date().toISOString(),
  };
}

const WIDTHS = (process.env.WIDTHS ?? "1440,820,390").split(",").map(Number);
const LANGS = (process.env.LANGS ?? "en,uk").split(",");
const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const report = [];

const browser = await chromium.launch(process.env.PRESS_CHROME ? { executablePath: process.env.PRESS_CHROME } : {});
for (const width of WIDTHS) {
  const phone = width < 768;
  for (const lang of LANGS) {
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, locale: lang === "uk" ? "uk-UA" : "en-US" });
    await context.addInitScript((value) => {
      try {
        window.localStorage.setItem("ryntra.city.lang", value);
      } catch {}
      document.cookie = `ryntra_lang=${value}; path=/`;
      document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "nextjs-portal { display: none !important; }";
        document.head.append(style);
      });
    }, lang);
    await context.route("**/api/**", (route) => json(route, 503, {}));
    await context.route("**/api/auth/solana/session*", (route) => json(route, 200, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
    await context.route("**/api/pro/pools", (route) => json(route, 200, { network: "mainnet", at: new Date().toISOString(), pools: PRO }));
    await context.route("**/api/v1/earn/pro/piers", (route) => json(route, 200, PIERS));
    await context.route("**/api/v1/earn/pro/bins?*", (route) => json(route, 200, bins(new URL(route.request().url()).searchParams.get("pool"))));
    await context.route("**/api/v1/earn/pools", (route) => json(route, 200, { pools: [], lend: [], at: new Date().toISOString(), sources: { dlmm: true, dammV2: true, lend: true } }));
    const view = await context.newPage();
    const shot = async (state) => {
      const file = `${state}-${width}-${lang}.jpg`;
      await view.screenshot({ path: path.join(out, file), type: "jpeg", quality: 82 });
      const said = await view.evaluate(() => ({
        gap: document.querySelector("[data-earn-gap]")?.textContent?.trim() ?? null,
        gapState: document.querySelector("[data-earn-gap]")?.getAttribute("data-earn-gap") ?? null,
        invites: [...document.querySelectorAll("[class*='invite']")].map((el) => el.textContent?.trim()),
        rows: [...document.querySelectorAll("[role='row'] a, [data-earn-pick]")].map((el) => el.textContent?.trim()).filter(Boolean).slice(0, 12),
        action: [...document.querySelectorAll("button")].filter((el) => el.offsetParent !== null && /add to pool|додати в пул|waits for|чекає|connect|підключ/iu.test(el.textContent ?? "")).map((el) => ({ text: el.textContent?.trim(), disabled: el.disabled })),
        pageScrollX: document.documentElement.scrollWidth - window.innerWidth,
      }));
      report.push({ file, ...said });
      console.log(file, JSON.stringify(said));
    };
    await view.goto(`${base}/pro`, { waitUntil: "domcontentloaded", timeout: 240_000 });
    await view.waitForTimeout(8_000);
    await shot("list");
    // «All» carries the pools that hold nothing: the pool of the finding stands there, if anywhere.
    await view.getByRole("radio", { name: /^(all|усі)$/iu }).first().click({ timeout: 10_000 }).catch(() => {});
    await view.waitForTimeout(1_500);
    await shot("list-all");
    const target = phone ? view.locator("[data-earn-pick]").filter({ hasText: "SOL · USDC" }).last() : view.locator(`[role='row']:has(a[href='/pool/${STALE}']) [data-earn-pick]`);
    if ((await target.count()) > 0) {
      await target.first().click();
      await view.waitForTimeout(4_000);
      // Where the ticket stands under the list (820), its line is brought to the middle of the window.
      await view.locator("[data-earn-gap]").first().evaluate((el) => el.scrollIntoView({ block: "center" })).catch(() => {});
      await view.waitForTimeout(400);
      await shot("ticket");
      const info = view.locator("[data-earn-gap] button[data-info]");
      if ((await info.count()) > 0) {
        await info.first().click();
        await view.waitForTimeout(600);
        await shot("ticket-info");
      }
    } else report.push({ file: null, width, lang, note: "the stale pool's row was not found" });
    await context.close();
  }
}
await browser.close();
writeFileSync(path.join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
