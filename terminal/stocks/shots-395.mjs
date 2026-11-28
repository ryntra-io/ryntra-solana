// The eyes' pass of stocks × Meteora: the Stocks tab of the market, a stock's coin page, its pools, the
// stock pool's ticket (the exchange's hours, the issuer's line and its «i») and a wallet's positions, at 1440, 820 and
// 390, on the live site or a stand → <out>/<page>-<size>.jpg, and what each page says about the stock → <out>/read.json.
//   node terminal/stocks/shots-395.mjs [out] [baseUrl] [owner]
// Reads only: no wallet is connected and nothing is signed. `owner` — a public address with a position in a pool of
// the stock, opened read only (`/portfolio?owner=`).
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/research/stocks-meteora-2026-11-24/shots/live");
const base = (process.argv[3] ?? "https://ryntra.io").replace(/\/$/, "");
const owner = process.argv[4] ?? null;
mkdirSync(out, { recursive: true });

const ANT = "ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe";
const PAGES = [
  { name: "market-stocks", path: "/?tab=stocks" },
  { name: "coin-ant", path: `/coin/${ANT}` },
  { name: "pool-ant-usdc-dlmm", path: "/pool/8GTCUyGQsVNq7cdWEszyNb6w9uiUo727BdGu6v7UmpdX", risk: true },
  { name: "pool-ant-sol-pro", path: "/pool/2YCCZ7", pro: true, risk: true },
  ...(owner ? [{ name: "portfolio-owner", path: `/portfolio?owner=${owner}` }] : []),
];
const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "820", width: 820, height: 1180, mobile: true },
  { name: "390", width: 390, height: 844, mobile: true },
];

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });
const read = {};

/* The DLMM Pro pool's full address, from the stock's shelf as the live engine answers it. */
async function proPool() {
  const response = await fetch(`${base}/api/v1/stocks/pools?mint=${ANT}`).catch(() => null);
  const shelf = response?.ok ? (await response.json()).shelf : null;
  return shelf?.pools?.find((pool) => pool.venue === "dlmm-pro")?.address ?? null;
}
const pro = await proPool();

for (const size of SIZES) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, timezoneId: "Europe/Kyiv", locale: "uk-UA" });
  for (const spec of PAGES) {
    const where = spec.pro ? (pro ? `/pool/${pro}` : null) : spec.path;
    if (!where) continue;
    const page = await context.newPage();
    const errors = [];
    page.on("console", (message) => message.type() === "error" && errors.push(message.text().slice(0, 200)));
    page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
    const started = Date.now();
    const response = await page.goto(`${base}${where}`, { waitUntil: "domcontentloaded", timeout: 120_000 }).catch((error) => ({ status: () => String(error).slice(0, 80) }));
    await page.waitForLoadState("networkidle", { timeout: 25_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const file = `${spec.name}-${size.name}.jpg`;
    await page.screenshot({ path: path.join(out, file), quality: 82, fullPage: true });
    const facts = await page.evaluate(() => {
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.textContent.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 6);
      const body = document.body.innerText;
      const pick = (re) => (body.match(re) ?? []).slice(0, 4);
      return {
        sessions: text("[data-session]"),
        exchange: pick(/(Біржа|Exchange)[^\n]{0,60}/g),
        issuer: pick(/(Емітент|issuer|Issuer)[^\n]{0,80}/g),
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        height: document.documentElement.scrollHeight,
      };
    });
    let opened = null;
    if (spec.risk) {
      /* The issuer's line and what stands behind its «i». */
      const more = page.locator("button[aria-expanded]").filter({ hasText: /^(i|ⓘ)?$/ }).first();
      if (await more.count()) {
        await more.click().catch(() => {});
        await page.waitForTimeout(400);
        opened = `${spec.name}-${size.name}-i.jpg`;
        await page.screenshot({ path: path.join(out, opened), quality: 82, fullPage: false });
      }
    }
    read[`${spec.name}-${size.name}`] = { url: where, status: response?.status?.() ?? null, ms: Date.now() - started, file, opened, ...facts, errors: errors.slice(0, 5) };
    console.log(`${size.name} ${spec.name}: ${response?.status?.()} · overflow ${facts.overflowX} · ${facts.exchange.join(" | ") || "—"} · errors ${errors.length}`);
    await page.close();
  }
  await context.close();
}
await browser.close();
writeFileSync(path.join(out, "read.json"), `${JSON.stringify({ base, at: new Date().toISOString(), read }, null, 1)}\n`);
