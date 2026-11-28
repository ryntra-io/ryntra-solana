//  A. the ticket's frame against the ticket: the later parts' code held HOLD ms, the page scrolled to the ticket BEFORE it
//     comes; every height of the ticket's place and the top of the tables under it, frame by frame;
//  B. nothing held: does any part's frame ever show (a warmed part stands at once);
//  C. DLMM Pro's «Trades» and «Limits» tapped once the desk stands: does a frame show;
//  D. the ticket's code dropped by the network every time: the page stays, the ticket's frame says «Try again»; the
//     network back, a tap on it brings the ticket;
//  E. fallen on pool A, then to pool B in the page while the code is on its way: B's ticket waits and stands, the page
//     never falls (the lead's second review, MAJOR 1).
//   node terminal/pool/eyes-401b.mjs <base> <out-dir> <file name of the chunk that holds PoolSide.tsx>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";

const base = (process.argv[2] ?? "http://localhost:3401").replace(/\/$/, "");
const out = path.resolve(process.argv[3] ?? "eyes-401b");
const sideChunk = process.argv[4] ?? "";
mkdirSync(out, { recursive: true });
const source = "https://ryntra.io";
const EXE = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const HOLD = 6000;
const POOLS = {
  "pro-sol": "AdmoAEv4VKu2nUwYt8Ps59SoPnF53yFxQgZD6sFwMZF5",
  "pro-ladder": "7efeA7fK86rkgiSFHW5EJyeTz44qzntAZdrBjHko92jS",
  dlmm: "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6",
  "dlmm-other": "8GTCUyGQsVNq7cdWEszyNb6w9uiUo727BdGu6v7UmpdX",
};
const STEPS = (process.env.STEPS ?? "A,B,C,D").split(",");
const ask = (url, init = {}) => fetch(`${source}${url}`, { ...init, headers: { accept: "application/json", origin: source, referer: `${source}/`, ...(init.headers ?? {}) } });
const fromSource = async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const readPost = request.method() === "POST" && (url.pathname === "/api/solana/swap/quote" || url.pathname === "/api/v1/ladders/quote");
  if (request.method() !== "GET" && !readPost) return route.fulfill({ status: 204, body: "" });
  try {
    const answer = await ask(`${url.pathname}${url.search}`, { method: request.method(), body: readPost ? request.postData() : undefined, headers: readPost ? { "content-type": "application/json" } : {} });
    return route.fulfill({ status: answer.status, contentType: answer.headers.get("content-type") ?? "application/json", body: Buffer.from(await answer.arrayBuffer()) });
  } catch {
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  }
};

/** Every change of the ticket's place, the tables' top under it, and any part's frame anywhere. */
function watch() {
  try { localStorage.setItem("ryntra.lang", "uk"); } catch {}
  const t0 = performance.now();
  const log = (window.__log = []);
  window.__waits = 0;
  window.__fells = 0;
  let last = "";
  const seen = new WeakSet();
  const look = () => {
    for (const el of document.querySelectorAll("[data-part-wait]")) if (!seen.has(el)) seen.add(el), (window.__waits += 1);
    for (const el of document.querySelectorAll("[data-part-fell]")) if (!seen.has(el)) seen.add(el), (window.__fells += 1);
    const box = document.querySelector("[class*='pool_phoneTicket']");
    const under = document.querySelector("[class*='pool_phoneUnder']");
    if (box) {
      const wait = box.querySelector("[data-part-wait]");
      const tabs = [...box.querySelectorAll("[role='tab']")].map((tab) => `${tab.textContent.trim()}${tab.getAttribute("aria-selected") === "true" ? "*" : ""}`).join("|");
      const now = `ticket ${(Math.round(box.getBoundingClientRect().height * 10) / 10)} ${wait ? `WAIT(${wait.dataset.ticket ?? "-"})` : "came"} ${tabs} · tables top ${under ? Math.round(under.getBoundingClientRect().top) : "-"} · scrollY ${Math.round(scrollY)}`;
      if (now !== last) log.push(`${Math.round(performance.now() - t0)}ms ${now}`), (last = now);
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

async function phone(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "uk-UA" });
  await context.addInitScript(watch);
  await context.route("**/api/**", fromSource);
  return context;
}

/** Holds the later parts' code: every script the page's HTML does not name waits HOLD ms. */
async function hold(page, address) {
  const named = new Set();
  page.on("response", async (response) => {
    if (response.url() === `${base}/pool/${address}`) for (const m of (await response.text().catch(() => "")).matchAll(/\/_next\/static\/chunks\/[^"'\s]+\.js/g)) named.add(m[0]);
  });
  await page.route("**/_next/static/chunks/**/*.js", async (route) => {
    if (named.size > 0 && !named.has(new URL(route.request().url()).pathname)) await new Promise((done) => setTimeout(done, HOLD));
    return route.continue();
  });
}

const browser = await chromium.launch({ executablePath: EXE });

if (STEPS.includes("A")) {
  console.log("A · the ticket's frame against the ticket, scrolled to it before it comes (390, code held 6 s)");
  for (const [name, address] of Object.entries(POOLS)) {
    const context = await phone(browser);
    const page = await context.newPage();
    await hold(page, address);
    await page.goto(`${base}/pool/${address}`, { waitUntil: "load" });
    // As soon as the ticket's frame stands, the person scrolls to it.
    await page.waitForSelector("[class*='pool_phoneTicket'] [data-part-wait]", { timeout: 30_000 }).catch(() => {});
    await page.evaluate(() => document.querySelector("[class*='pool_phoneTicket']")?.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, `A-${name}-wait.jpg`), quality: 80 });
    await page.waitForFunction(() => !document.querySelector("[class*='pool_phoneTicket'] [data-part-wait]"), null, { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(out, `A-${name}-came.jpg`), quality: 80 });
    await page.waitForTimeout(5000);
    console.log(`  — ${name}`);
    for (const line of await page.evaluate(() => window.__log)) console.log("    ", line);
    await context.close();
  }
}

if (STEPS.includes("B") || STEPS.includes("C")) {
  console.log("B · nothing held: any part's frame shown? · C · DLMM Pro's «Trades» and «Limits» tapped once the desk stands");
  for (const [name, address] of Object.entries(POOLS)) {
    const context = await phone(browser);
    const page = await context.newPage();
    await page.goto(`${base}/pool/${address}`, { waitUntil: "load" });
    await page.waitForSelector("[class*='pool_phoneTicket'] [role='tab'], [class*='pool_phoneTicket'] [aria-label]", { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(4000);
    const waits = await page.evaluate(() => window.__waits);
    let tapped = "";
    if (STEPS.includes("C") && name.startsWith("pro")) {
      const before = await page.evaluate(() => window.__waits);
      for (const label of ["Угоди", "Лімітки"]) {
        const tab = page.locator("[class*='tape_head'] [role='tab']", { hasText: label }).first();
        if (await tab.count()) {
          await tab.click();
          await page.waitForTimeout(1200);
          await page.screenshot({ path: path.join(out, `C-${name}-${label === "Угоди" ? "trades" : "limits"}.jpg`), quality: 80 });
          tapped += ` ${label}`;
        }
      }
      tapped = ` · tapped${tapped || " nothing"}, frames after: ${(await page.evaluate(() => window.__waits)) - before}`;
    }
    console.log(`  — ${name}: part frames shown on the way in: ${waits}${tapped}`);
    await context.close();
  }
}

if (STEPS.includes("D") && sideChunk) {
  for (const size of [{ name: "390", width: 390, height: 844, mobile: true }, { name: "1440", width: 1440, height: 900, mobile: false }]) {
    console.log(`D · the ticket's code dropped every time (${size.name})`);
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, locale: "uk-UA" });
    await context.addInitScript(watch);
    await context.route("**/api/**", fromSource);
    const page = await context.newPage();
    let drop = true;
    let asked = 0;
    await page.route((url) => url.pathname.endsWith(sideChunk), (route) => ((asked += 1), drop ? route.abort("internetdisconnected") : route.continue()));
    page.on("request", (request) => { if (request.url().includes(sideChunk)) console.log("    request", request.url()); });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error.message).slice(0, 120)));
    await page.goto(`${base}/pool/${POOLS["pro-sol"]}`, { waitUntil: "load" });
    const fell = await page.waitForSelector("[data-part-fell]", { timeout: 40_000 }).then(() => true, () => false);
    await page.waitForTimeout(800);
    const state = await page.evaluate(() => ({ head: Boolean(document.querySelector("[data-pool-head]")), fell: document.querySelectorAll("[data-part-fell]").length, text: [...document.querySelectorAll("[data-part-fell]")].map((el) => el.textContent.trim()).join(" | "), pageError: /something went wrong|щось пішло не так/i.test(document.body.innerText) }));
    console.log(`  fell shown: ${fell} · asked ${asked} times · ${JSON.stringify(state)} · page errors: ${errors.length}`);
    const button = page.locator("[data-part-fell] button").first();
    if (size.mobile) await button.scrollIntoViewIfNeeded().catch(() => {});
    await page.screenshot({ path: path.join(out, `D-${size.name}-fell.jpg`), quality: 80 });
    drop = false;
    await button.click().catch(() => {});
    const came = await page.waitForFunction(() => !document.querySelector("[data-part-fell]") && !document.querySelector("[data-part-wait]"), null, { timeout: 20_000 }).then(() => true, () => false);
    await page.waitForTimeout(1500);
    const tabs = await page.evaluate(() => [...document.querySelectorAll("[role='tablist']")].map((list) => list.textContent.trim()).filter(Boolean).slice(0, 4));
    console.log(`  after «Спробувати ще»: ticket came ${came} · asked ${asked} times · tablists ${JSON.stringify(tabs)}`);
    await page.screenshot({ path: path.join(out, `D-${size.name}-again.jpg`), quality: 80 });
    await context.close();
  }
}

/*
 * E · the lead's second review of #2075, MAJOR 1: the ticket's code dropped on pool A — «Try again»; the network back,
 * the person goes to pool B in the page (no full load) while the code is still on its way (held 3 s). A part on B must
 * wait for it and stand — never stand fallen, never send A's fall up to the page once the code came.
 */
if (STEPS.includes("E") && sideChunk) {
  console.log("E · fallen on pool A, then to pool B in the page while the code is on its way (1440)");
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "uk-UA" });
  await context.addInitScript(watch);
  await context.route("**/api/**", fromSource);
  const page = await context.newPage();
  let mode = "drop";
  let asked = 0;
  await page.route((url) => url.pathname.endsWith(sideChunk), async (route) => {
    asked += 1;
    if (mode === "drop") return route.abort("internetdisconnected");
    await new Promise((done) => setTimeout(done, 3000));
    return route.continue();
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error.message).slice(0, 120)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text().slice(0, 120)}`); });
  await page.goto(`${base}/pool/${POOLS["pro-sol"]}`, { waitUntil: "load" });
  const fellA = await page.waitForSelector("[data-part-fell]", { timeout: 40_000 }).then(() => true, () => false);
  console.log(`  A: fell shown ${fellA} · asked ${asked}`);
  mode = "slow";
  const pushed = await page.evaluate((to) => {
    const router = window.next?.router;
    if (!router) return false;
    router.push(to);
    return true;
  }, `/pool/${POOLS.dlmm}`);
  const seen = [];
  for (let i = 0; i < 24; i += 1) {
    await page.waitForTimeout(500);
    const state = await page.evaluate(() => ({ path: location.pathname.slice(6, 14), head: Boolean(document.querySelector("[data-pool-head]")), fell: document.querySelectorAll("[data-part-fell]").length, wait: document.querySelectorAll("[data-part-wait]").length, ticket: document.querySelectorAll("[role='tablist']").length }));
    const line = `${state.path} head=${state.head} fell=${state.fell} wait=${state.wait} tablists=${state.ticket}`;
    if (seen.at(-1)?.line !== line) seen.push({ at: (i + 1) * 500, line });
  }
  console.log(`  B via the router: ${pushed} · asked ${asked}`);
  for (const entry of seen) console.log(`    ${entry.at}ms ${entry.line}`);
  console.log(`  page errors: ${errors.filter((e) => !e.startsWith("console: Failed to load resource")).length} ${JSON.stringify(errors.slice(0, 4))}`);
  await page.screenshot({ path: path.join(out, "E-1440-pool-b.jpg"), quality: 80 });
  await context.close();
}

await browser.close();
