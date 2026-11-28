// The one switch «Private» in the terminal's header, for the eyes, at 1440×900 and 390×844, in English and
// Ukrainian → <out>/*.jpg:
//   - head-off / head-on: the Swap's header public, then after one tap — the switch lit, the frame's violet light;
//   - info: the switch's «i» opened — one line of what private hides (on a phone the line shows by itself as it turns on);
//   - here / here-info: a screen without a private path (Earn) under the mode — the quiet «Public here», the form as it
//     is — and its own line opened;
//   - invoices: «Money → Invoices» reading the one mode — no switch of its own;
//   - carried: a browser that kept the old per-screen memory opens private from the first paint;
//   - kit: the kit's stand, the switch off, on and on over a public screen;
//   - light: the same lit header with the system asking for light — the terminal keeps its one dark look.
//   node terminal/ui/private-shots.mjs [out] [baseUrl]
// A stand runs with both switches on: `NEXT_PUBLIC_RYNTRA_TERMINAL=stand NEXT_PUBLIC_RYNTRA_PRIVATE=devnet`. Reads only,
// no wallet: nothing on the page signs or sends.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-421");
const base = process.argv[3] ?? "http://localhost:3421";
mkdirSync(out, { recursive: true });

const chrome = process.env.PRESS_CHROME;
const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});

const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk,en").split(",");

const OLD = { "ryntra.private.mode.v1": JSON.stringify({ ever: true, by: { swap: "open" } }) };

async function open(size, lang, { kept = {}, scheme = "dark" } = {}) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 2,
    isMobile: size.mobile,
    hasTouch: size.mobile,
    colorScheme: scheme,
    timezoneId: "Europe/Kyiv",
  });
  await context.addInitScript((seed) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
  }, kept);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return { context, page, errors };
}

/** The switch drawn and alive: React holds its button (a stand in `next dev` answers a tap only after that). */
const alive = (page) =>
  page.waitForFunction(() => {
    const button = document.querySelector("[data-private-switch] [role=switch]");
    return button && Object.keys(button).some((key) => key.startsWith("__reactProps"));
  }, null, { timeout: 180_000 });

async function go(page, address, lang) {
  await page.goto(`${base}${address}${address.includes("?") ? "&" : "?"}lang=${lang}`, { waitUntil: "load", timeout: 180_000 });
  await alive(page);
  await page.waitForTimeout(1500);
}

const head = (size) => ({ x: 0, y: 0, width: size.width, height: size.mobile ? 300 : 260 });
const shot = (page, name, size, lang, clip) => page.screenshot({ path: path.join(out, `${name}-${size.name}-${lang}.jpg`), quality: 86, ...(clip ? { clip } : { fullPage: false }) });
const state = (page) => page.locator("[data-private-switch]").first().getAttribute("data-private-switch");

for (const size of SIZES) {
  for (const lang of LANGS) {
    const tap = (locator) => (size.mobile ? locator.tap() : locator.click());

    // A fresh browser: public; one tap — private everywhere.
    {
      const { context, page, errors } = await open(size, lang);
      await go(page, "/swap", lang);
      await shot(page, "head-off", size, lang, head(size));
      const before = await state(page);
      await tap(page.getByRole("switch").first());
      await page.waitForTimeout(700);
      // A phone: the line shows under the shield by itself as private turns on. A desk: the capsule's «i».
      if (size.mobile) {
        await shot(page, "info", size, lang, { ...head(size), height: 300 });
        await page.waitForTimeout(3_600);
      }
      await shot(page, "head-on", size, lang);
      if (!size.mobile) {
        await tap(page.locator("[data-private-switch] [data-info]").last());
        await page.waitForTimeout(400);
        await shot(page, "info", size, lang, { ...head(size), height: 300 });
        await page.keyboard.press("Escape");
      }
      const after = await state(page);
      const lit = await page.evaluate(() => document.documentElement.hasAttribute("data-private"));
      const stored = await page.evaluate(() => localStorage.getItem("ryntra.private.mode.v2"));

      // The mode follows the person to a screen without a private path: Earn, quiet «Public here».
      await go(page, "/earn", lang);
      await page.waitForSelector("[data-private-here]", { timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(900);
      await shot(page, "here", size, lang);
      const here = await state(page);
      if (size.mobile) {
        // A phone: «Public here» is the eye on the shield; its line shows as private turns on over this screen.
        await tap(page.getByRole("switch").first());
        await page.waitForTimeout(500);
        await tap(page.getByRole("switch").first());
        await page.waitForTimeout(500);
      } else {
        await tap(page.locator("[data-private-here] [data-info]"));
        await page.waitForTimeout(400);
      }
      await shot(page, "here-info", size, lang, { ...head(size), height: 300 });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(3_600);

      // «Money → Invoices» reads the one mode: no switch of its own on the page.
      await go(page, "/money?tab=invoices", lang);
      await shot(page, "invoices", size, lang);
      const invoices = await state(page);
      const ownSwitch = await page.locator("main [role=switch], main [data-invoice-mode]").count();
      console.log(`${size.name}-${lang}: ${before} → ${after}; root lit ${lit}; kept ${stored}; earn ${here}; invoices ${invoices}, own switches ${ownSwitch}; errors ${errors.length}`);
      await context.close();
    }

    // The old memory: private from the first paint, carried once and forgotten.
    {
      const { context, page } = await open(size, lang, { kept: OLD });
      await page.goto(`${base}/swap?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 180_000 });
      // Parsed, not yet alive: the old memory lights the root already; nothing is moved yet.
      const first = await page.evaluate(() => [document.documentElement.hasAttribute("data-private"), localStorage.getItem("ryntra.private.mode.v2")]);
      await alive(page);
      await page.waitForFunction(() => localStorage.getItem("ryntra.private.mode.v2") !== null, null, { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      await shot(page, "carried", size, lang, head(size));
      const now = await page.evaluate(() => [localStorage.getItem("ryntra.private.mode.v2"), localStorage.getItem("ryntra.private.mode.v1"), document.documentElement.hasAttribute("data-private")]);
      console.log(`${size.name}-${lang}: carried — at first root lit ${first[0]}, v2 ${first[1]}; then v2 ${now[0]}, v1 ${now[1]}, root lit ${now[2]}, switch ${await state(page)}`);
      await context.close();
    }

    // The kit's stand: the switch in its three looks.
    {
      const { context, page } = await open(size, lang);
      await page.goto(`${base}/terminal/kit/private?lang=${lang}`, { waitUntil: "load", timeout: 180_000 });
      await page.waitForSelector("[data-private-stand]", { timeout: 120_000 });
      await page.waitForTimeout(1200);
      const row = page.locator("[data-private-stand] [data-private-switch]").first().locator("xpath=ancestor::section[1]");
      await row.scrollIntoViewIfNeeded().catch(() => {});
      await (await row.count() ? row : page.locator("[data-private-stand]")).screenshot({ path: path.join(out, `kit-${size.name}-${lang}.jpg`), quality: 86 });
      await context.close();
    }
  }

  // The system asks for light: the terminal keeps its one look, the accent the same.
  {
    const { context, page } = await open(size, "uk", { kept: { "ryntra.private.mode.v2": "private" }, scheme: "light" });
    await go(page, "/swap", "uk");
    await shot(page, "light", size, "uk", head(size));
    await context.close();
  }
}
await browser.close();
