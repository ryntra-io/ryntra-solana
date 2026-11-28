// What of this bot a stop left in her vault with her other bots, for the eyes: «Recurring buys» on a desk at
// 1440×900 and a phone at 390×844, Ukrainian and English → <out>/kept-<size>-<lang>.jpg (its last trade stayed, the rest
// came home), kept-info-<size>-<lang>.jpg (the same, the «i» opened) and held-<size>-<lang>.jpg (nothing came home now:
// its book did not read), with a report of each screen.
//   node terminal/bots/kept-shots.mjs [out] [baseUrl]          SIZES=desk,phone  LANGS=uk,en
// The stand: `next dev` with NEXT_PUBLIC_RYNTRA_TERMINAL=stand NEXT_PUBLIC_RYNTRA_CITY_MANDATE=devnet. The stop's
// answer is the store's own, set through its dev hook (`window.__mandate`) as `tapStop` sets it after a stop whose
// route said `keptLamports`: no wallet connects, nothing is built, signed or sent.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-460");
const base = process.argv[3] ?? "http://localhost:3460";
mkdirSync(out, { recursive: true });

const ALL = { desk: { name: "desk", width: 1440, height: 900, mobile: false }, phone: { name: "phone", width: 390, height: 844, mobile: true } };
const SIZES = (process.env.SIZES ?? "desk,phone").split(",").map((name) => ALL[name]).filter(Boolean);
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
/*
 * What of this bot stayed: its last trade, 0.005 SOL (the devnet pass 4); nothing came home now (its book did not read) —
 * all that stayed, 0.43 SOL, its own share not known.
 */
const STATES = [
  { name: "kept", note: { kind: "stopped", kept: "5000000" }, info: true },
  { name: "held", note: { kind: "stopped", kept: "430000000", held: true, mixed: true }, info: false },
];

const NO_DEV_BADGE = () => {
  const style = document.createElement("style");
  style.textContent = "nextjs-portal{display:none!important}";
  document.addEventListener("DOMContentLoaded", () => document.head.append(style));
};

const browser = await chromium.launch();
const report = [];
for (const state of STATES) for (const size of SIZES) {
  for (const lang of LANGS) {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, colorScheme: "dark", locale: lang === "uk" ? "uk-UA" : "en-US", timezoneId: "Europe/Kyiv" });
    await context.addInitScript(NO_DEV_BADGE);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error).split("\n")[0]));
    try {
      await page.goto(`${base}/bots/recurring?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 400_000 });
      await page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait") && Boolean(window.__mandate), null, { timeout: 120_000 });
      /* The answer of a stop that left money for her other bots — held for the shot. */
      await page.evaluate((note) => window.__mandate.getState().say({ ...note, at: Date.now() + 3_600_000 }), state.note);
      const line = page.locator("[data-kept]").first();
      await line.waitFor({ timeout: 30_000 });
      await line.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, 120));
      await page.waitForTimeout(600);
      const said = await line.evaluate((el) => el.closest("p")?.innerText ?? "");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const lines = await line.evaluate((el) => {
        const text = el.firstElementChild;
        const height = parseFloat(getComputedStyle(text).lineHeight) || 18;
        return Math.round(text.getBoundingClientRect().height / height);
      });
      await page.screenshot({ path: path.join(out, `${state.name}-${size.name}-${lang}.jpg`), quality: 86, type: "jpeg" });
      let why = "";
      if (state.info) {
        await line.locator("button[data-info]").click();
        await page.waitForTimeout(400);
        why = await line.locator("[role=note]").innerText().catch(() => "");
        await page.screenshot({ path: path.join(out, `${state.name}-info-${size.name}-${lang}.jpg`), quality: 86, type: "jpeg" });
      }
      report.push(`${state.name}-${size.name}-${lang}: «${said.replace(/\s+/g, " ").trim()}» · the line in ${lines} row(s)${why ? ` · «i»: «${why.replace(/\s+/g, " ").trim()}»` : ""} · sideways ${overflow} px · errors ${errors.length}`);
    } catch (error) {
      report.push(`${state.name}-${size.name}-${lang}: ${String(error).split("\n")[0]}`);
    } finally {
      await context.close();
    }
  }
}
await browser.close();
console.log(report.join("\n"));
