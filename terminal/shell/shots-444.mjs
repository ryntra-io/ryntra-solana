// For the eyes: a sentence said to the agent → the screen it fills, at 1440×900 and 390×844, English and
// Ukrainian → <out>/*.jpg
//   node terminal/shell/shots-444.mjs [out] [baseUrl]
// `npm run dev` runs with the copy's own .env.local. The system Chrome draws the page (PRESS_CHROME may point at
// another). No wallet is connected and nothing is signed: each shot stops at the filled form, where a person decides.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-444");
const base = process.argv[3] ?? "http://localhost:3000";
mkdirSync(out, { recursive: true });

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });

const SIZES = [
  { name: "d1440", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
];
const LANGS = (process.env.LANGS ?? "en,uk").split(",");
const SAY = {
  launch: { en: "launch me a token Kite and hold my coins above 2x until summer", uk: "запусти мені токен Kite і тримай мої монети вище ×2 до літа" },
  pro: { en: "put 1 SOL into SOL-USDC on DLMM Pro", uk: "поклади 1 SOL у пул Pro SOL-USDC" },
};
const FILLED = { en: "Filled by your agent", uk: "Заповнив агент" };
const report = [];

async function say(page, size, text) {
  // The line by its role, as the films find it; on a phone it stands in the frame's own bar.
  const line = page.getByRole("combobox").first();
  await line.waitFor({ timeout: 120_000 });
  await page.waitForTimeout(6_000);
  await line.click();
  await page.keyboard.type(text, { delay: 15 });
  await page.waitForTimeout(1_500);
  return line;
}
for (const size of SIZES) {
  for (const lang of LANGS) {
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.mobile ? 2 : 1,
      isMobile: size.mobile,
      hasTouch: size.mobile,
      locale: lang === "uk" ? "uk-UA" : "en-US",
    });
    const page = await context.newPage();
    // The language link makes the choice a cookie and leads on: taken once, before the shots, so no shot is reloaded under it.
    await page.goto(`${base}/launch?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 180_000 });
    await page.waitForTimeout(3_000);
    for (const [id, words] of Object.entries(SAY)) {
      const shot = `${id}-${size.name}-${lang}`;
      try {
        await page.goto(`${base}/${id === "launch" ? "launch" : "earn"}`, { waitUntil: "domcontentloaded", timeout: 180_000 });
        await say(page, size, words[lang]);
        await page.screenshot({ path: path.join(out, `${shot}-rows.jpg`), quality: 82, type: "jpeg" });
        const rows = await page.locator("[role=listbox] [role=option]").allInnerTexts();
        await page.keyboard.press("Enter");
        // A phone's head folds its marks away: the mark is there, the form is what the shot shows.
        await page.getByText(FILLED[lang], { exact: true }).first().waitFor({ state: "attached", timeout: 120_000 });
        await page.waitForTimeout(2_500);
        const facts = await page.evaluate(() => ({
          url: location.pathname,
          filled: [...document.querySelectorAll("input")].map((i) => i.value).filter(Boolean).slice(0, 4),
          typed: [...document.querySelectorAll("input")].map((i) => i.value).filter((v) => /^\d/.test(v)).slice(0, 3),
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          tab: document.querySelector("[role=tab][aria-selected=true]")?.textContent ?? null,
        }));
        await page.screenshot({ path: path.join(out, `${shot}.jpg`), quality: 82, type: "jpeg" });
        report.push({ shot, ok: true, rows, ...facts });
      } catch (error) {
        await page.screenshot({ path: path.join(out, `${shot}-failed.jpg`), quality: 70, type: "jpeg" }).catch(() => {});
        report.push({ shot, ok: false, error: String(error).slice(0, 300) });
      }
    }
    await context.close();
  }
}
await browser.close();
writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
