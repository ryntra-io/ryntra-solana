// The polish after the passes of 24.11, for the eyes → <out>/*.jpg and <out>/read.json:
//   - the first frame of a page and its tab: the person's language from it, never English first (П1);
//   - the coins' logos a moment after the page: pictures, not letters on empty discs (П2);
//   - a DLMM Pro pool's page and the grid bot while their pool is read: the desk's frames, not a bare line (П3);
//   - one short form of a sum on a pool's page and in Earn (П4); the stocks' «Token cap»;
//   - the coin page of a stock: no «404» of a launch read in the console.
//   node terminal/shell/shots-398.mjs [out] [base] [engine]
// `base` = `engine` (ryntra.io by default) — the «before» set, nothing routed. A local stand as `base` — the «after» set:
// every `/api/**` read but the logo route (`/api/icon/**`, changed here) is answered by `engine`, as it is. SIZES=1440,820,390,
// LANGS=uk,en, PAGES=… narrow the run; THROTTLE=1 makes it a phone as Lighthouse takes one (CPU ×4, 1.6 Mbit/s, 150 ms).
// Reads only: no wallet is connected, nothing is signed or sent.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/research/city-398-polish-2026-11-24/shots/after");
const base = (process.argv[3] ?? "https://ryntra.io").replace(/\/$/, "");
const engine = (process.argv[4] ?? "https://ryntra.io").replace(/\/$/, "");
const routed = base !== engine;
mkdirSync(out, { recursive: true });

const ANT = "ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe";
const PRO_POOL = "AdmoAEv4VKu2nUwYt8Ps59SoPnF53yFxQgZD6sFwMZF5";
const PAGES = [
  { name: "portfolio", path: "/portfolio", first: true },
  { name: "pool-pro", path: `/pool/${PRO_POOL}`, first: true },
  { name: "grid", path: "/bots/grid", first: true },
  { name: "earn", path: "/earn" },
  { name: "stocks", path: "/?tab=stocks", only: ["1440", "390"] },
  { name: "coin-ant", path: `/coin/${ANT}`, only: ["1440"] },
].filter((page) => !process.env.PAGES || process.env.PAGES.split(",").includes(page.name));
const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "820", width: 820, height: 1180, mobile: true },
  { name: "390", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const ENGLISH = ["Portfolio", "Overview", "Positions", "History", "Earn", "Reading the pool", "Market", "Swap"];

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });

/** A read asked of the engine with the site's own origin, handed back as it is; a POST that is not a read is refused. */
async function fromEngine(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.pathname.startsWith("/api/icon/")) return route.continue();
  if (request.method() !== "GET") return route.fulfill({ status: 204, body: "" });
  try {
    const answer = await fetch(`${engine}${url.pathname}${url.search}`, { headers: { accept: request.headers().accept ?? "*/*", origin: engine, referer: `${engine}/` } });
    const body = Buffer.from(await answer.arrayBuffer());
    return route.fulfill({ status: answer.status, contentType: answer.headers.get("content-type") ?? "application/json", body, headers: { "cache-control": "no-store" } });
  } catch {
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  }
}

const read = [];
for (const size of SIZES) {
  for (const lang of LANGS) {
    for (const spec of PAGES) {
      if (spec.only && !spec.only.includes(size.name)) continue;
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: size.mobile ? 2 : 1,
        isMobile: size.mobile,
        hasTouch: size.mobile,
        locale: lang === "uk" ? "uk-UA" : "en-US",
        extraHTTPHeaders: { "accept-language": lang === "uk" ? "uk-UA,uk;q=0.9" : "en-US,en;q=0.9" },
        timezoneId: "Europe/Kyiv",
      });
      if (routed) await context.route(`${base}/api/**`, fromEngine);
      const page = await context.newPage();
      if (process.env.THROTTLE) {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
      }
      const errors = [];
      page.on("console", (message) => message.type() === "error" && errors.push(message.text().slice(0, 160)));
      page.on("response", (response) => response.status() === 404 && errors.push(`404 ${new URL(response.url()).pathname}`));
      const tag = `${spec.name}-${size.name}-${lang}`;
      const row = { page: spec.name, size: size.name, lang };
      const t0 = Date.now();
      await page.goto(`${base}${spec.path}`, { waitUntil: "commit", timeout: 120_000 }).catch(() => null);
      if (spec.first) {
        // The first frame the person sees: the words shown (no language wait on <html>) — its tab and its words.
        for (let i = 0; i < 600; i += 1) {
          const seen = await page
            .evaluate(() => ({ wait: document.documentElement.classList.contains("city-lang-wait"), text: document.body?.innerText.trim() ?? "", title: document.title }))
            .catch(() => null);
          if (seen && !seen.wait && seen.text.length > 0) {
            row.firstMs = Date.now() - t0;
            row.firstTitle = seen.title;
            row.firstEnglish = lang === "uk" ? ENGLISH.filter((word) => seen.text.includes(word)) : [];
            await page.screenshot({ path: path.join(out, `${tag}-first.jpg`), type: "jpeg", quality: 82 }).catch(() => null);
            break;
          }
          await page.waitForTimeout(50);
        }
      }
      await page.waitForLoadState("load", { timeout: 120_000 }).catch(() => null);
      await page.waitForTimeout(1_500);
      // The logos a moment after the page: pictures drawn, letters on discs, pictures still on their way.
      row.logos = await page
        .evaluate(() => {
          const imgs = [...document.querySelectorAll("img")].filter((img) => /\/api\/(icon|spot\/icon)|logo|icon/i.test(img.currentSrc || img.src) && img.getBoundingClientRect().width <= 64 && img.getBoundingClientRect().width > 0);
          return { drawn: imgs.filter((img) => img.complete && img.naturalWidth > 0).length, waiting: imgs.filter((img) => !img.complete).length };
        })
        .catch(() => null);
      await page.waitForTimeout(2_500);
      row.title = await page.title().catch(() => null);
      row.readyMs = Date.now() - t0;
      if (spec.name === "stocks") row.capHead = await page.evaluate(() => [...document.querySelectorAll('[role="columnheader"], th')].map((cell) => cell.textContent.trim()).filter(Boolean)).catch(() => null);
      if (spec.name === "pool-pro" || spec.name === "earn") row.sums = await page.evaluate(() => (document.body.innerText.match(/\$[0-9][0-9.,  ]*(K|M|B| тис\.| млн| млрд| тис\.| млн| млрд)/g)?? []).slice(0, 12)).catch(() => null);
      await page.screenshot({ path: path.join(out, `${tag}.jpg`), type: "jpeg", quality: 82 }).catch(() => null);
      row.errors = [...new Set(errors)].slice(0, 8);
      read.push(row);
      console.log(JSON.stringify(row));
      await context.close();
    }
  }
}
await browser.close();
writeFileSync(path.join(out, "read.json"), `${JSON.stringify(read, null, 2)}\n`);
