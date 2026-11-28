// The stand's own frames: this branch's pages on a local server, their engine reads answered by the live
// engine (every `/api/**` the page asks is fetched from `engine` and handed back as it is), so a change of look is seen
// on real facts without a key on this machine. The coin page of a stock at 1440, 820 and 390 (the exchange's chip in a
// phone's head), and the stand's kit of a stock's facts (the issuer's pause, a dividend guard — states the live market
// may not show today).
//   node terminal/stocks/shots-395-stand.mjs [out] [stand] [engine]
// Reads only: no wallet is connected and nothing is signed.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/research/stocks-meteora-2026-11-24/shots/stand");
const stand = (process.argv[3] ?? "http://localhost:3395").replace(/\/$/, "");
const engine = (process.argv[4] ?? "https://ryntra.io").replace(/\/$/, "");
mkdirSync(out, { recursive: true });

const ANT = "ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe";
const PAGES = [
  { name: "coin-ant", path: `/coin/${ANT}`, sizes: ["1440", "820", "390"] },
  { name: "kit-stock-facts", path: "/terminal/kit/stock-facts?lang=uk", sizes: ["1440", "390"] },
  { name: "kit-stock-pools", path: "/terminal/kit/stock-pools?lang=uk", sizes: ["1440", "390"] },
];
const SIZES = {
  1440: { width: 1440, height: 900, mobile: false },
  820: { width: 820, height: 1180, mobile: true },
  390: { width: 390, height: 844, mobile: true },
};

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });
for (const spec of PAGES) {
  for (const sizeName of spec.sizes) {
    const size = SIZES[sizeName];
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, timezoneId: "Europe/Kyiv", locale: "uk-UA" });
    await context.route(`${stand}/api/**`, async (route) => {
      const url = route.request().url().replace(stand, engine);
      const answer = await fetch(url, { method: route.request().method(), headers: { accept: route.request().headers().accept ?? "*/*" }, body: route.request().method() === "GET" ? undefined : route.request().postData() }).catch(() => null);
      if (!answer) return route.abort();
      return route.fulfill({ status: answer.status, headers: { "content-type": answer.headers.get("content-type") ?? "application/json" }, body: Buffer.from(await answer.arrayBuffer()) });
    });
    const page = await context.newPage();
    await page.goto(`${stand}${spec.path}`, { waitUntil: "domcontentloaded", timeout: 600_000 });
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const chip = await page.evaluate(() => [...document.querySelectorAll("[data-session]")].map((node) => `${node.getAttribute("data-session")}: ${node.textContent.replace(/\s+/g, " ").trim().slice(0, 90)}`));
    await page.screenshot({ path: path.join(out, `${spec.name}-${sizeName}.jpg`), quality: 82, fullPage: spec.name.startsWith("kit") });
    console.log(`${sizeName} ${spec.name}: ${chip.join(" | ") || "—"}`);
    await context.close();
  }
}
await browser.close();
