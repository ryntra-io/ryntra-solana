// «Earn» from the private balance, for the eyes, at 1440×900 and 390×844, in Ukrainian and English → <out>/*.jpg:
//   - earn: the live Earn screen in the private mode — the pool ticket with the band «what others see», its one line and
//     «i», the private balance's figure in the amount (on a phone the ticket's sheet, opened by a tap on a pool);
//   - earn-info: the same with the «i» opened — the steps;
//   - stand: every state on the stand (`/terminal/kit/private-earn`) — add, too little, a break, fees back, a coin that
//     stays, a coin that did not go back.
//   node terminal/earn/private/shots.mjs [out] [baseUrl]
// A stand runs with `NEXT_PUBLIC_RYNTRA_TERMINAL=stand NEXT_PUBLIC_RYNTRA_PRIVATE=devnet`. Reads only, no wallet.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-424");
const base = process.argv[3] ?? "http://localhost:3424";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch(process.env.PRESS_CHROME ? { executablePath: process.env.PRESS_CHROME } : {});
const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const report = [];

async function open(size) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 2, isMobile: size.mobile, hasTouch: size.mobile, colorScheme: "dark", timezoneId: "Europe/Kyiv" });
  await context.addInitScript(() => localStorage.setItem("ryntra.private.mode.v2", "private"));
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return { context, page, errors };
}

const alive = (page) =>
  page.waitForFunction(() => {
    const button = document.querySelector("[data-private-switch] [role=switch]");
    return button && Object.keys(button).some((key) => key.startsWith("__reactProps"));
  }, null, { timeout: 240_000 });

for (const size of SIZES) {
  for (const lang of LANGS) {
    const name = (n) => path.join(out, `${n}-${size.name}-${lang}.jpg`);
    {
      const { context, page, errors } = await open(size);
      await page.goto(`${base}/earn?lang=${lang}`, { waitUntil: "load", timeout: 240_000 });
      await alive(page);
      if (size.mobile) {
        // A phone: a pool's row leads to the pool's own page, its ticket under the pool — the same part. SOL–USDC on
        // DLMM by default (`POOL` — another pool that takes SOL).
        await page.goto(`${base}/pool/${process.env.POOL ?? "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6"}?lang=${lang}`, { waitUntil: "load", timeout: 240_000 });
        await alive(page);
      }
      const part = page.locator("[data-private-earn=add]").first();
      const found = await part.waitFor({ timeout: 240_000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(1200);
      if (found) await part.scrollIntoViewIfNeeded();
      await page.screenshot({ path: name("earn"), quality: 86 });
      if (found) {
        const info = part.locator("[data-info], button[aria-label]").last();
        await (size.mobile ? info.tap() : info.click()).catch(() => {});
        await page.waitForTimeout(500);
        await page.screenshot({ path: name("earn-info"), quality: 86 });
        await page.keyboard.press("Escape");
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const lit = await page.evaluate(() => document.documentElement.hasAttribute("data-private"));
      report.push({ shot: `earn-${size.name}-${lang}`, part: found, lit, overflow, errors: errors.length });
      await context.close();
    }
    {
      const { context, page, errors } = await open(size);
      await page.goto(`${base}/terminal/kit/private-earn?lang=${lang}`, { waitUntil: "load", timeout: 240_000 });
      await page.waitForSelector("[data-private-earn-stand]", { timeout: 240_000 });
      await alive(page).catch(() => {});
      await page.waitForTimeout(1200);
      await page.screenshot({ path: name("stand"), quality: 86, fullPage: true });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      report.push({ shot: `stand-${size.name}-${lang}`, overflow, errors: errors.length });
      await context.close();
    }
  }
}
console.log(JSON.stringify(report, null, 1));
await browser.close();
