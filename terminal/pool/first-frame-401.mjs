// The first frame of the terminal on a slow phone, before and after: the faces a page preloads and the ones
// its first frame draws with, the JS it brings, when its words show, when a DLMM Pro pool's head and ticket stand, and
// how far its layout moved (CLS).
//
// The engine is not reached from the stand: every `/api/**` read is answered here, the same for «before» and «after» —
// a DLMM Pro pool (SOL / USDC) and its bins from the fixture below, every other read «503» at once, as an engine that does
// not answer. So the pool's desk draws on both stands, and nothing of the engine's own speed is in the numbers. Reads
// only: no wallet, nothing signed or sent.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const base = (process.argv[2] ?? "http://localhost:3401").replace(/\/$/, "");
const outFile = process.argv[3] ?? "first-frame-401.json";
const runs = Number(process.argv[4] ?? 3);
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
if (shots) mkdirSync(shots, { recursive: true });

const PRO_POOL = "AdmoAEv4VKu2nUwYt8Ps59SoPnF53yFxQgZD6sFwMZF5";
const URLS = { pool: `/pool/${PRO_POOL}`, grid: "/bots/grid", portfolio: "/portfolio", market: "/" };
const PAGES = (process.env.PAGES ?? "pool,grid,portfolio,market").split(",");
const SIZES = [
  { name: "390", width: 390, height: 844, mobile: true, throttle: process.env.THROTTLE !== "0" },
  { name: "1440", width: 1440, height: 900, mobile: false, throttle: process.env.THROTTLE === "1" },
].filter((s) => !process.env.SIZES || process.env.SIZES.split(",").includes(s.name));
const READING = /Читаємо пул|Reading the pool/;

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PRICE = 142.37;
const coin = (mint, symbol, name, decimals, usd) => ({ mint, symbol, name, decimals, icon: null, verified: true, usd });
const ROW = {
  address: PRO_POOL,
  kind: "static",
  x: coin(SOL, "SOL", "Solana", 9, PRICE),
  y: coin(USDC, "USDC", "USD Coin", 6, 1),
  price: PRICE,
  tickSpacing: 10,
  stepBps: 10.0045,
  fee: { totalBps: 12, baseBps: 10, dynamicBps: 2, mode: "fixed", protocolShareBps: 500, collectedIn: "output" },
  bonusBps: 4,
  reserves: { xRaw: "84210000000000", yRaw: "9120000000000" },
  tvlUsd: 21_109_000,
  rewards: 0,
  open: { swap: true, deposits: true },
};
const AT = "2026-11-25T12:00:00.000Z";
const BINS = {
  venue: "pro",
  pool: PRO_POOL,
  x: { mint: SOL, symbol: "SOL", decimals: 9 },
  y: { mint: USDC, symbol: "USDC", decimals: 6 },
  stepBps: 10.0045,
  activeId: 49_600,
  price: PRICE,
  bins: Array.from({ length: 61 }, (_, i) => {
    const offset = i - 30;
    const amount = Math.round(4e11 * Math.exp(-Math.abs(offset) / 14));
    return { offset, id: 49_600 + offset * 10, price: PRICE * 1.0010004 ** (offset * 10), x: offset >= 0 ? String(amount) : "0", y: offset <= 0 ? String(Math.round((amount / 1e9) * PRICE * 1e6)) : "0" };
  }),
  market: { price: PRICE, gapPct: 0.02 },
  rent: null,
  at: AT,
};

/* When the page's code first asks the engine: the page is alive (hydrated) by then. */
let firstRead = null;

function engine(route) {
  // A read the page's code makes (not a logo the HTML names): the page is alive.
  if (firstRead === null && ["fetch", "xhr"].includes(route.request().resourceType())) firstRead = Date.now();
  const url = new URL(route.request().url());
  const json = (body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body), headers: { "cache-control": "no-store" } });
  if (route.request().method() === "GET") {
    if (url.pathname === "/api/pro/pools") return json({ network: "mainnet", at: AT, pools: [ROW] });
    if (url.pathname === `/api/pro/pools/${PRO_POOL}`) return json({ network: "mainnet", at: AT, pool: ROW });
    if (url.pathname === "/api/v1/earn/pro/bins" && url.searchParams.get("pool") === PRO_POOL) return json({ ...BINS, at: new Date().toISOString() });
  }
  return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
}

// The Chrome to run: PRESS_CHROME, as the scripts take it, else Playwright's own.
const browser = await chromium.launch({ headless: true, ...(process.env.PRESS_CHROME ? { executablePath: process.env.PRESS_CHROME } : {}) });
const rows = [];
for (const page of PAGES) {
  for (const size of SIZES) {
    for (let run = 0; run < runs; run += 1) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.mobile, hasTouch: size.mobile, deviceScaleFactor: Number(process.env.DSF ?? 1), locale: "uk-UA", timezoneId: "Europe/Kyiv", extraHTTPHeaders: { "accept-language": "uk-UA,uk;q=0.9" } });
      await context.route(`${base}/api/**`, engine);
      // Layout shifts from the first byte, as CLS counts them: none after a person's input.
      await context.addInitScript(() => {
        window.__cls = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__cls += entry.value;
        }).observe({ type: "layout-shift", buffered: true });
        window.__lcp = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) window.__lcp = entry.startTime;
        }).observe({ type: "largest-contentful-paint", buffered: true });
      });
      const tab = await context.newPage();
      if (size.throttle) {
        // A phone as Lighthouse takes one: the processor four times slower, 1.6 Mbit/s down, 150 ms there and back.
        const cdp = await context.newCDPSession(tab);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
      }
      const t0 = Date.now();
      firstRead = null;
      const response = await tab.goto(base + URLS[page], { waitUntil: "commit", timeout: 60_000 });
      const html = response ? await response.text().catch(() => "") : "";
      // The page's first code: the scripts its HTML names, before any part asked for later.
      const firstScripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
      const preloads = [...html.matchAll(/<link[^>]+rel="preload"[^>]+as="font"[^>]*>/g)].map((m) => /href="([^"]+)"/.exec(m[0])?.[1]?.split("/").pop()).filter(Boolean);
      let shown = null;
      let ready = null;
      let head = null;
      let ticket = null;
      let facesFirst = null;
      for (let i = 0; i < 900 && (ready === null || (page === "pool" && ticket === null)); i += 1) {
        const st = await tab
          .evaluate(() => ({
            wait: document.documentElement.classList.contains("city-lang-wait"),
            text: document.body ? document.body.innerText.slice(0, 4000) : "",
            head: Boolean(document.querySelector("[data-pool-head]")),
            ticket: Boolean(document.querySelector('[aria-label="Квиток"], [aria-label="Ticket"]')),
            // The faces the page has asked for so far: loading or loaded, never one only fetched by a preload.
            faces: [...document.fonts].filter((face) => face.status !== "unloaded").map((face) => face.family.replace(/"/g, "")),
          }))
          .catch(() => null);
        if (st) {
          const visible = !st.wait && st.text.trim().length > 0;
          if (shown === null && visible) {
            shown = Date.now() - t0;
            facesFirst = [...new Set(st.faces)];
            if (shots && run === 0) await tab.screenshot({ path: path.join(shots, `${page}-${size.name}-first.jpg`), type: "jpeg", quality: 80 }).catch(() => null);
          }
          if (head === null && st.head) {
            head = Date.now() - t0;
            // The pool's desk the moment it comes: its parts in their frames, or already there.
            if (shots && run === 0) await tab.screenshot({ path: path.join(shots, `${page}-${size.name}-desk.jpg`), type: "jpeg", quality: 80 }).catch(() => null);
          }
          if (ticket === null && st.ticket) ticket = Date.now() - t0;
          if (ready === null && visible && !READING.test(st.text) && (page === "pool" ? st.head : page === "grid" ? /\d/.test(st.text) : true)) ready = Date.now() - t0;
        }
        await tab.waitForTimeout(100);
      }
      await tab.waitForLoadState("load", { timeout: 90_000 }).catch(() => null);
      await tab.waitForTimeout(1_500);
      const perf = await tab
        .evaluate((names) => {
          const res = performance.getEntriesByType("resource");
          const sum = (list) => list.reduce((a, r) => ({ n: a.n + 1, wire: a.wire + r.transferSize, body: a.body + r.decodedBodySize }), { n: 0, wire: 0, body: 0 });
          const fonts = res.filter((r) => /\.woff2(\?|$)/.test(r.name));
          const nav = performance.getEntriesByType("navigation")[0];
          const first = res.filter((r) => r.initiatorType === "script" && names.some((name) => r.name.endsWith(name)));
          return {
            first: sum(first),
            fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null,
            lcp: window.__lcp || null,
            cls: window.__cls,
            ttfb: nav ? nav.responseStart : null,
            dcl: nav ? nav.domContentLoadedEventEnd : null,
            // The stylesheets the first frame waits for: render-blocking ones.
            css: res.filter((r) => r.renderBlockingStatus === "blocking" && /\.css(\?|$)/.test(r.name)).reduce((a, r) => Math.max(a, r.responseEnd), 0),
            scripts: sum(res.filter((r) => r.initiatorType === "script")),
            fonts: { ...sum(fonts), files: fonts.map((r) => ({ file: r.name.split("/").pop(), kb: Math.round(r.decodedBodySize / 1024), start: Math.round(r.startTime), end: Math.round(r.responseEnd) })) },
            used: [...document.fonts].filter((face) => face.status === "loaded").map((face) => `${face.family.replace(/"/g, "")} ${face.unicodeRange.startsWith("U+0000") ? "latin" : face.unicodeRange.startsWith("U+0301") ? "cyrillic" : face.unicodeRange}`),
          };
        }, firstScripts)
        .catch(() => null);
      if (shots && run === 0) await tab.screenshot({ path: path.join(shots, `${page}-${size.name}.jpg`), type: "jpeg", quality: 80 }).catch(() => null);
      const kb = (bytes) => Math.round(bytes / 1024);
      const row = {
        page,
        size: size.name,
        run,
        ttfb: perf && Math.round(perf.ttfb),
        css: perf && Math.round(perf.css),
        fcp: perf?.fcp && Math.round(perf.fcp),
        shown,
        lcp: perf?.lcp && Math.round(perf.lcp),
        ready,
        head,
        ticket,
        cls: perf && Math.round(perf.cls * 1000) / 1000,
        alive: firstRead === null ? null : firstRead - t0,
        firstJsCount: perf?.first.n,
        firstJsKB: perf && kb(perf.first.wire),
        firstJsBodyKB: perf && kb(perf.first.body),
        jsCount: perf?.scripts.n,
        jsKB: perf && kb(perf.scripts.wire),
        jsBodyKB: perf && kb(perf.scripts.body),
        preloads,
        fontsKB: perf && kb(perf.fonts.body),
        fonts: perf?.fonts.files,
        facesFirst,
        used: perf?.used ? [...new Set(perf.used)] : null,
      };
      console.log(JSON.stringify({ ...row, fonts: undefined, preloads: preloads.length, used: row.used?.length }));
      rows.push(row);
      await context.close();
    }
  }
}
await browser.close();
writeFileSync(outFile, `${JSON.stringify(rows, null, 2)}\n`);
