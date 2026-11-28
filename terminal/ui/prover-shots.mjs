// The proof on the device, for the eyes, at 1440×900 and 390×844, in Ukrainian and English → <out>/*.jpg:
//   - band-i: the kit's stand (`/terminal/kit/private`), the band «others see» before «Send», its «i» opened — the last
//     line says the proof is computed on the device;
//   - counter: the stand's counters, the device one beside the enclave one.
//   node terminal/ui/prover-shots.mjs [out] [baseUrl]
// A stand runs with `NEXT_PUBLIC_RYNTRA_TERMINAL=stand NEXT_PUBLIC_RYNTRA_PRIVATE=devnet`. Nothing here signs or sends.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-428");
const base = process.argv[3] ?? "http://localhost:3428";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
];
const report = [];

for (const size of SIZES) {
  for (const lang of ["uk", "en"]) {
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.mobile ? 3 : 1,
      isMobile: size.mobile,
      hasTouch: size.mobile,
      locale: lang === "uk" ? "uk-UA" : "en-US",
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${base}/terminal/kit/private?lang=${lang}`, { waitUntil: "load", timeout: 300_000 });
    await page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait"), null, { timeout: 60_000 }).catch(() => {});
    const band = page.locator('[data-private-band="send"]:has(table)').first();
    await band.scrollIntoViewIfNeeded();
    const info = band.locator("[data-info]").first();
    await (size.mobile ? info.tap() : info.click());
    const line = band.locator("[data-on-device]").first();
    await line.waitFor({ timeout: 10_000 });
    await page.waitForTimeout(300);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await page.screenshot({ path: path.join(out, `band-i-${size.name}-${lang}.jpg`), quality: 86, type: "jpeg" });
    report.push(`band-i-${size.name}-${lang}: «${(await line.textContent())?.trim()}» (${await line.getAttribute("data-on-device")}) · sideways ${sideways} px${errors.length ? ` · errors: ${errors.join(" | ")}` : ""}`);
    await (size.mobile ? info.tap() : info.click());
    const counters = page.locator('[data-count="device"]').first();
    await counters.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, `counter-${size.name}-${lang}.jpg`), quality: 86, type: "jpeg" });
    report.push(`counter-${size.name}-${lang}: «${(await counters.locator("[data-on-device]").textContent())?.trim()}»`);
    await context.close();
  }
}
await browser.close();
writeFileSync(path.join(out, "report.txt"), `${report.join("\n")}\n`);
console.log(report.join("\n"));
