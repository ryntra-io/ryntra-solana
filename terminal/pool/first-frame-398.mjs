// Cold context per run. Reads only.
//   node measure.mjs <base> <out.json> [runs]
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";

const base = process.argv[2] ?? "https://ryntra.io";
const outFile = process.argv[3] ?? "measure.json";
const runs = Number(process.argv[4] ?? 2);
const EXE = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PAGES = (process.env.PAGES ?? "pool,grid,earn,portfolio").split(",");
const URLS = {
  pool: "/pool/AdmoAEv4VKu2nUwYt8Ps59SoPnF53yFxQgZD6sFwMZF5",
  grid: "/bots/grid",
  earn: "/earn",
  portfolio: "/portfolio",
};
const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
].filter((s) => !process.env.SIZES || process.env.SIZES.split(",").includes(s.name));
const READING = /Читаємо пул|Reading the pool/;

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const rows = [];
for (const page of PAGES) {
  for (const size of SIZES) {
    for (let run = 0; run < runs; run += 1) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.mobile, deviceScaleFactor: 1, locale: "uk-UA", extraHTTPHeaders: { "accept-language": "uk-UA,uk;q=0.9" } });
      const tab = await context.newPage();
      if (process.env.THROTTLE) {
        // A phone as Lighthouse takes one: the processor four times slower, 1.6 Mbit/s down, 150 ms there and back.
        const cdp = await context.newCDPSession(tab);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
      }
      const t0 = Date.now();
      await tab.goto(base + URLS[page], { waitUntil: "commit", timeout: 60_000 });
      let shown = null;
      let ready = null;
      let firstTitle = null;
      let firstLang = null;
      const englishSeen = new Set();
      for (let i = 0; i < 600 && ready === null; i += 1) {
        const st = await tab
          .evaluate(() => ({
            wait: document.documentElement.classList.contains("city-lang-wait"),
            text: document.body ? document.body.innerText.slice(0, 4000) : "",
            title: document.title,
            lang: document.documentElement.lang,
          }))
          .catch(() => null);
        if (st) {
          if (firstTitle === null && st.title) firstTitle = st.title;
          if (firstLang === null && st.text.trim()) firstLang = st.lang;
          const visible = !st.wait && st.text.trim().length > 0;
          if (visible) {
            for (const word of ["Portfolio", "Overview", "Positions", "History", "Earn", "Reading"]) if (new RegExp(`\\b${word}\\b`).test(st.text)) englishSeen.add(word);
          }
          if (shown === null && visible) shown = Date.now() - t0;
          if (visible && !READING.test(st.text) && (page !== "pool" && page !== "grid" ? true : /\d/.test(st.text))) ready = Date.now() - t0;
        }
        await tab.waitForTimeout(100);
      }
      const fcp = await tab.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null).catch(() => null);
      const scripts = await tab.evaluate(() => performance.getEntriesByType("resource").filter((r) => r.initiatorType === "script").reduce((a, r) => ({ n: a.n + 1, wire: a.wire + r.transferSize, body: a.body + r.decodedBodySize }), { n: 0, wire: 0, body: 0 })).catch(() => ({ n: 0, wire: 0, body: 0 }));
      const nav = await tab.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return n ? { ttfb: n.responseStart, dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd } : null; }).catch(() => null);
      const row = { page, size: size.name, run, fcp: fcp && Math.round(fcp), shown, ready, ttfb: nav && Math.round(nav.ttfb), dcl: nav && Math.round(nav.dcl), jsKB: Math.round(scripts.wire / 1024), jsBodyKB: Math.round(scripts.body / 1024), jsCount: scripts.n, firstTitle, englishSeen: [...englishSeen] };
      console.log(JSON.stringify(row));
      rows.push(row);
      await context.close();
    }
  }
}
await browser.close();
writeFileSync(outFile, JSON.stringify(rows, null, 2));
