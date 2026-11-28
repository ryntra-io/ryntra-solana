// The rest of the reviews of #2075 and #2085, eyes on a build (a stand with production's switches, or production itself
// for «before»): the phone's ticket against its frame, frame by frame, and the top of the tables under it.
//   A · direct: the pool's page with only the ticket's code held (HOLD ms) — 360/390/430 × `uk`/`en` × no wallet and a
//       wallet (connected while the code is held) × DLMM Pro SOL/USDC, DLMM Pro FRONTIER/SOL (a ladder), a DLMM pool
//       Earn adds to, ANT/USDC, JIMMY/SOL; and at 390 `uk` the tab the address names (`?tab=position`, `?tab=swap`);
//   L · the coin's own page first — its ticket reads the coin's ladder —, then its DLMM Pro pool in the page (the
//       router), the ticket's code held: FRONTIER (a ladder: the review's 1) and SOL (no ladder: no Limit tab).
//   The read
//       comes back half-way through the ticket's wait (FRONTIER — a ladder, SOL — none);
//   H · the ladder's height as it comes drawn, by width and language (the coin's page first, nothing held).
// Each run is logged frame by frame for the whole wait, from the first frame of the ticket to 1.2 s after it came: the
// tables' top under the ticket (from the ticket's own top, so a chart or a column over it is not counted), whether they
// are in sight, the frame's kind.
// The chunk held is the one that draws the phone's ticket (its body reads `.sidePhone`), found as it is asked for — the
// same on a stand and on production. Every read is the source's (ryntra.io); the wallet is a stub that connects and never
// signs, its balances a fixture; nothing is sent.
//   node terminal/pool/eyes-404.mjs <base> <out-dir>     (STEPS=A,L,R,F,V · WIDTHS=360,390,430 · LANGS=uk,en)
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const base = (process.argv[2] ?? "http://localhost:3404").replace(/\/$/, "");
const out = path.resolve(process.argv[3] ?? "eyes-404");
mkdirSync(out, { recursive: true });
const source = "https://ryntra.io";
const EXE = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const HOLD = Number(process.env.HOLD ?? 7000);
const STEPS = (process.env.STEPS ?? "A,L,R,F,V").split(",");
const WIDTHS = (process.env.WIDTHS ?? "360,390,430").split(",").map(Number);
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const OWNER = "4EeXyPQ1u3bWMZ3C3BaG2Tn9z8W1E6uN9rT5aS8dPGWw";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const FRONTIER = "58QyXQ1UDgHh64EiTsCeevVM9cLPqBDNf3qZE6EdfUhZ";
const POOLS = {
  "pro-sol": "AdmoAEv4VKu2nUwYt8Ps59SoPnF53yFxQgZD6sFwMZF5",
  "pro-ladder": "7efeA7fK86rkgiSFHW5EJyeTz44qzntAZdrBjHko92jS",
  "dlmm-harbor": "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6",
  "ant-usdc": "8GTCUyGQsVNq7cdWEszyNb6w9uiUo727BdGu6v7UmpdX",
  "jimmy-sol": "E4hubXJx4vtJebyVqat4Q2WKTXGPHjCa16iqcBg8YEok",
};
/** A chunk through the route, asked again where the stand dropped the connection; null after three — the page asks it again itself. */
async function fetchAgain(route) {
  for (let at = 0; at < 3; at += 1) {
    try {
      return await route.fetch();
    } catch {
      await new Promise((done) => setTimeout(done, 300));
    }
  }
  return null;
}
const lines = [];
const say = (line) => (console.log(line), lines.push(line));
const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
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
    return json(route, 503, {});
  }
};

/** Frame by frame: the ticket's place, its frame or the ticket, the tables' top on the page and whether they are in sight. */
function watch(lang) {
  try {
    localStorage.setItem("ryntra.lang", lang);
    localStorage.setItem("ryntra.city.lang", lang);
  } catch {}
  document.cookie = `ryntra_lang=${lang}; path=/`;
  window.__log = [];
  window.__t0 = performance.now();
  let last = "";
  const look = () => {
    const box = document.querySelector("[class*='pool_phoneTicket']");
    const under = document.querySelector("[class*='pool_phoneUnder']");
    if (box) {
      const wait = box.querySelector("[data-part-wait]");
      const hold = box.querySelector("[class*='pool_ticketHold']");
      const tabs = [...box.querySelectorAll("[role='tab']")].map((tab) => `${tab.textContent.trim()}${tab.getAttribute("aria-selected") === "true" ? "*" : ""}`).join("|");
      const row = {
        at: Math.round(performance.now() - window.__t0),
        h: Math.round(box.getBoundingClientRect().height * 10) / 10,
        wait: wait ? (wait.dataset.ticket ?? "-") : null,
        held: hold ? hold.hasAttribute("data-hold") : null,
        tabs,
        top: under ? Math.round((under.getBoundingClientRect().top + scrollY) * 10) / 10 : null,
        // The tables' top from the ticket's own: what the ticket's place does to them, never a chart or a column over it.
        off: under ? Math.round((under.getBoundingClientRect().top - box.getBoundingClientRect().top) * 10) / 10 : null,
        side: (() => {
          const panel = box.querySelector("[class*='pool_sidePhone']");
          return panel ? Math.round(panel.getBoundingClientRect().height * 10) / 10 : null;
        })(),
        busy: box.querySelector("[class*='pool_sideWait']") !== null,
        fell: box.querySelector("[data-part-fell]") !== null,
        hidden: under ? getComputedStyle(under).visibility === "hidden" : null,
      };
      const key = JSON.stringify({ ...row, at: 0 });
      if (key !== last) window.__log.push(row), (last = key);
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

function wallet(owner) {
  const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
  const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
  const stub = {
    version: "1.0.0",
    name: "Phantom",
    icon,
    chains: ["solana:mainnet"],
    accounts: [],
    features: {
      "standard:connect": { version: "1.0.0", connect: async (input) => (input?.silent ? { accounts: [] } : ((stub.accounts = [account]), { accounts: [account] })) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => void (stub.accounts = []) },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: () => new Promise(() => {}) },
      "solana:signMessage": { version: "1.0.0", signMessage: () => new Promise(() => {}) },
    },
  };
  window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(stub));
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(stub) }));
}

async function phone(browser, width, lang) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: lang === "uk" ? "uk-UA" : "en-US", serviceWorkers: "block" });
  await context.addInitScript(watch, lang);
  await context.addInitScript(wallet, OWNER);
  await context.route("**/api/**", fromSource);
  await context.route("**/api/auth/solana/session*", (route) => json(route, 200, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
  await context.route("**/api/solana/holdings*", (route) =>
    json(route, 200, {
      data: {
        tokenRead: "COMPLETE",
        holdings: [
          { kind: "NATIVE_SOL", mint: null, amountRaw: "2410000000", spendableRaw: "2400000000", decimals: 9, symbol: "SOL", catalog: { usdPrice: "140" } },
          { kind: "SPL", mint: USDC, amountRaw: "31000000", spendableRaw: "31000000", decimals: 6, symbol: "USDC", catalog: { symbol: "USDC", usdPrice: "1" } },
        ],
      },
    }),
  );
  await context.route("**/api/liquidity/positions*", (route) => json(route, 200, { owner: OWNER, positions: [], venues: { dlmm: { ok: true }, "damm-v2": { ok: true } }, at: Date.now() }));
  await context.route("**/api/city/earn/piers/admit*", (route) => json(route, 200, { add: "on", exit: "on", ceilingUsd: null, stopped: false }));
  await context.route("**/api/v1/earn/pro/positions?*", (route) => json(route, 200, { network: "mainnet", owner: OWNER, positions: [], care: false }));
  // The ticket's own chunk — the one whose body reads the phone ticket's style (`.sidePhone`; the page's first code only maps it) — held from the start (a coin's page may
  // prefetch it) until `until`: HOLD ms after the pool's page is asked for, as a slow phone's network would.
  const hold = { until: Infinity, seen: 0 };
  // A predicate, not a glob: production asks for its chunks with `?dpl=…` after `.js`.
  await context.route((url) => url.pathname.startsWith("/_next/static/chunks/") && url.pathname.endsWith(".js"), async (route) => {
    const answer = await fetchAgain(route);
    if (!answer) return route.abort().catch(() => {});
    const body = await answer.body();
    if (body.includes(".sidePhone")) {
      hold.seen += 1;
      while (Date.now() < hold.until) await new Promise((done) => setTimeout(done, 50));
    }
    return route.fulfill({ response: answer, body });
  });
  // The coin's ladder market (`/api/v1/ladders/market`): held until `until`, or failing while `fail` (the race, a failed read).
  const ladder = { until: 0, fail: false, asked: 0 };
  await context.route((url) => url.pathname === "/api/v1/ladders/market", async (route) => {
    ladder.asked += 1;
    if (ladder.fail) return json(route, 503, { error: { code: "UNAVAILABLE" } });
    while (Date.now() < ladder.until) await new Promise((done) => setTimeout(done, 50));
    if (ladder.fail) return json(route, 503, { error: { code: "UNAVAILABLE" } });
    return fromSource(route);
  });
  return { context, hold, ladder };
}

async function connect(page) {
  const button = page.locator("[data-terminal='wallet']").first();
  if (!(await button.count())) return false;
  await button.click().catch(() => {});
  await page.waitForTimeout(700);
  const phantom = page.getByRole("button", { name: "Phantom" }).first();
  if (await phantom.count()) await phantom.click().catch(() => {});
  await page.waitForTimeout(1500);
  await page.keyboard.press("Escape").catch(() => {});
  return true;
}

/**
 * The log, read: the frame through its whole wait, the ticket as it came and the frames after it; the tables' top under the
 * ticket at each (from the ticket's own top), and in sight or not.
 */
function readLog(log) {
  const first = log.findIndex((row) => row.wait !== null);
  const came = log.findIndex((row, at) => at > 0 && row.wait === null && log[at - 1].wait !== null);
  const before = came > 0 ? log[came - 1] : null;
  if (!before || first < 0) return { line: `no frame seen (${log.length} rows; first ${JSON.stringify(log[0] ?? null)})`, moved: null };
  const t0 = log[came].at;
  const during = log.slice(first, came);
  const after = log.slice(came).filter((row) => row.at - t0 <= 1200);
  const heights = after.map((row) => `${row.at - t0 === 0 ? "" : `+${row.at - t0}ms `}${row.h}`).join(" → ");
  const kinds = [...new Set(during.map((row) => row.wait))].join("→");
  const range = (rows) => {
    const tops = [...new Set(rows.filter((row) => row.off !== null && !row.hidden).map((row) => row.off))];
    return tops.length > 1 ? Math.round((Math.max(...tops) - Math.min(...tops)) * 10) / 10 : 0;
  };
  // While the ticket waits — the whole wait, frame by frame: its frame changing under a person's eyes moves the tables.
  const waiting = range(during);
  // As it comes: its frame's last and the ticket's first 60 ms (its own first state — the review's dips were 11–29 ms).
  const coming = range([before, ...after.filter((row) => row.at - t0 <= 60)]);
  // Tables out of sight under the frame: a dark empty stretch under the skeleton, for so long.
  let hidden = 0;
  for (let at = first; at < log.length && log[at].at - t0 <= 1200; at += 1) if (log[at].hidden) hidden += (log[at + 1]?.at ?? log[at].at) - log[at].at;
  // A frame taller than the ticket shows once its hold lets go (≈300 ms): the ticket's own reads only ever grow it, so the
  // ticket's place shrinking in its first 1.2 s is the frame's fault.
  let shrank = 0;
  for (let at = 1; at < after.length; at += 1) shrank = Math.max(shrank, Math.round((after[at - 1].h - after[at].h) * 10) / 10);
  const line = `WAIT(${kinds}) ${before.h} for ${t0 - during[0].at}ms → came ${heights} · moved while waiting ${waiting} px · as it came ${coming} px${shrank > 0 ? ` · SHRANK ${shrank} px` : ""}${hidden > 0 ? ` · TABLES HIDDEN ${hidden}ms` : ""}`;
  return { line, moved: Math.max(waiting, coming, shrank), hidden };
}

/** A visit again (no frame: the ticket's code is here): the ticket's place and the tables under it in its first 1.5 s. */
function readAgain(log) {
  const first = log.findIndex((row) => row.wait === null && row.h > 0);
  if (first < 0) return { line: `no ticket seen (${log.length} rows)`, moved: null };
  const t0 = log[first].at;
  const rows = log.slice(first).filter((row) => row.at - t0 <= 1500);
  const framed = log.some((row) => row.wait !== null);
  const heights = rows.map((row) => `${row.at - t0 === 0 ? "" : `+${row.at - t0}ms `}${row.h}${row.held ? "(held)" : ""}`).join(" → ");
  let shrank = 0;
  for (let at = 1; at < rows.length; at += 1) shrank = Math.max(shrank, Math.round((rows[at - 1].h - rows[at].h) * 10) / 10);
  const held = rows.some((row) => row.held);
  return { line: `${framed ? "FRAME SEEN · " : ""}ticket ${heights}${held ? " · HELD" : ""}${shrank > 0 ? ` · SHRANK ${shrank} px` : ""}`, moved: shrank };
}

async function run(browser, { width, lang, withWallet, pool, tab = null, from = null, race = false, fail = null, again = null }) {
  const { context, hold, ladder } = await phone(browser, width, lang);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error.message).slice(0, 120)));
  const target = `/pool/${POOLS[pool]}${tab ? `?tab=${tab}&lang=${lang}` : `?lang=${lang}`}`;
  if (again) {
    // Another pool's page whole first — the ticket's code comes and stays —, then this one in the page.
    hold.until = 0;
    await page.goto(`${base}/pool/${POOLS[again]}?lang=${lang}`, { waitUntil: "load", timeout: 120_000 });
    await page.waitForTimeout(8000);
    if (withWallet) await connect(page);
    await page.evaluate(() => ((window.__log = []), (window.__t0 = performance.now())));
    await page.evaluate((to) => window.next?.router?.push(to), target);
  } else if (from) {
    // The coin's own page first, its ticket reading the coin's ladder; then the pool in the page.
    if (race) ladder.until = Infinity;
    if (fail) ladder.fail = true;
    await page.goto(`${base}/coin/${from}?lang=${lang}`, { waitUntil: "load", timeout: 120_000 });
    if (race) {
      // The read on its way as the person goes on: asked, a moment, then the pool — held in all under the client's own
      // 12 s limit (`READ_MS`), so it comes back, never fails.
      for (let at = 0; at < 300 && ladder.asked === 0; at += 1) await page.waitForTimeout(50);
      await page.waitForTimeout(1500);
    } else await page.waitForTimeout(9000);
    if (withWallet) await connect(page);
    hold.until = Date.now() + HOLD;
    // The race: the coin's read comes back half-way through the ticket's wait. A failed read: the ticket's own read again
    // answers (`once`), or fails again (`again`).
    if (race) ladder.until = Date.now() + HOLD / 2;
    if (fail === "once") ladder.fail = false;
    await page.evaluate(() => ((window.__log = []), (window.__t0 = performance.now())));
    await page.evaluate((to) => window.next?.router?.push(to), target);
  } else {
    hold.until = Date.now() + HOLD;
    await page.goto(`${base}${target}`, { waitUntil: "load", timeout: 120_000 });
    if (withWallet) {
      await page.waitForSelector("[data-terminal='wallet']", { timeout: 30_000 }).catch(() => {});
      await connect(page);
    }
  }
  const name = `${pool}${tab ? `-${tab}` : ""}${from ? "-after-coin" : ""}${race ? "-race" : ""}${fail ? `-fail-${fail}` : ""}${again ? `-again-from-${again}` : ""}-${width}-${lang}-${withWallet ? "wallet" : "none"}`;
  if (again) {
    await page.waitForSelector("[class*='pool_phoneTicket'] [class*='pool_sidePhone']", { timeout: 40_000 }).catch(() => {});
    await page.evaluate(() => document.querySelector("[class*='pool_phoneTicket']")?.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(3000);
  } else {
    await page.waitForSelector("[class*='pool_phoneTicket'] [data-part-wait]", { timeout: 40_000 }).catch(() => {});
    await page.evaluate(() => document.querySelector("[class*='pool_phoneTicket']")?.scrollIntoView({ block: "start" }));
    if (width === 390 && lang === "uk") await page.screenshot({ path: path.join(out, `${name}-wait.jpg`), quality: 78 });
    // The race: a frame half-way, after the coin's read came back — the frame as it stands then.
    if (race && width === 390 && lang === "uk") {
      await page.waitForTimeout(HOLD / 2 + 800);
      await page.screenshot({ path: path.join(out, `${name}-half.jpg`), quality: 78 });
    }
    await page.waitForFunction(() => !document.querySelector("[class*='pool_phoneTicket'] [data-part-wait]"), null, { timeout: HOLD + 30_000 }).catch(() => {});
    await page.waitForTimeout(160);
    if (width === 390 && lang === "uk") await page.screenshot({ path: path.join(out, `${name}-came.jpg`), quality: 78 });
    await page.waitForTimeout(2500);
  }
  const log = await page.evaluate(() => window.__log);
  const read = again ? readAgain(log) : readLog(log);
  if (process.env.DEBUG) for (const row of log) say(`    ${JSON.stringify(row)}`);
  const what = pool + (tab ? `?${tab}` : "") + (from ? " after coin" : "") + (race ? " race" : "") + (fail ? ` fail-${fail}` : "") + (again ? ` again from ${again}` : "");
  say(`${String(width).padEnd(4)} ${lang} ${(withWallet ? "wallet" : "none").padEnd(6)} ${what.padEnd(34)} | ${read.line}${hold.seen || again ? "" : " · (ticket's code not held)"}${errors.length ? ` · errors ${errors.length}` : ""}`);
  await context.close();
  return read;
}

/** The ladder as it comes drawn (the coin's page read it first; nothing held): its height at once and a second later. */
async function ladderHeight(browser, width, lang, withWallet) {
  const { context, hold } = await phone(browser, width, lang);
  hold.until = 0;
  const page = await context.newPage();
  await page.goto(`${base}/coin/${FRONTIER}?lang=${lang}`, { waitUntil: "load", timeout: 120_000 });
  await page.waitForTimeout(9000);
  if (withWallet) await connect(page);
  await page.evaluate(() => ((window.__log = []), (window.__t0 = performance.now())));
  await page.evaluate((to) => window.next?.router?.push(to), `/pool/${POOLS["pro-ladder"]}?lang=${lang}`);
  await page.waitForSelector("[class*='pool_sidePhone']", { timeout: 40_000 }).catch(() => {});
  await page.waitForTimeout(2500);
  const log = await page.evaluate(() => window.__log);
  const drawn = log.filter((row) => row.side !== null && !row.busy && row.wait === null);
  const sides = drawn.map((row) => row.side);
  say(`${String(width).padEnd(4)} ${lang} ${(withWallet ? "wallet" : "none").padEnd(6)} ladder drawn | first ${sides[0] ?? "—"} · then ${[...new Set(sides)].join(" → ")} · place ${drawn[0]?.h ?? "—"}`);
  await context.close();
}

const browser = await chromium.launch({ executablePath: EXE });
say(`eyes · ${base} · the ticket's code held ${HOLD} ms · ${new Date().toISOString()}`);
let worst = 0;
if (STEPS.includes("A")) {
  say("A · the pool's page, the ticket's code held");
  for (const width of WIDTHS)
    for (const lang of LANGS)
      for (const withWallet of [false, true])
        for (const pool of Object.keys(POOLS).filter((name) => !process.env.ONLY || process.env.ONLY.split(",").includes(name))) worst = Math.max(worst, (await run(browser, { width, lang, withWallet, pool })).moved ?? 0);
  if (!process.env.NOTABS)
  for (const tab of ["position", "swap"])
    for (const withWallet of [false, true])
      for (const pool of ["pro-sol", "dlmm-harbor", "pro-ladder"]) worst = Math.max(worst, (await run(browser, { width: 390, lang: "uk", withWallet, pool, tab })).moved ?? 0);
}
if (STEPS.includes("L")) {
  say("L · the coin's page first (its ticket reads the ladder), then its DLMM Pro pool in the page");
  for (const width of WIDTHS)
    for (const lang of LANGS)
      for (const withWallet of [false, true]) {
        worst = Math.max(worst, (await run(browser, { width, lang, withWallet, pool: "pro-ladder", from: FRONTIER })).moved ?? 0);
        worst = Math.max(worst, (await run(browser, { width, lang, withWallet, pool: "pro-sol", from: SOL })).moved ?? 0);
      }
}
if (STEPS.includes("R")) {
  say("R · the race: the coin's page, its ladder read held; its DLMM Pro pool in the page; the read comes back half-way through the wait");
  for (const width of WIDTHS)
    for (const lang of LANGS)
      for (const withWallet of [false, true]) {
        worst = Math.max(worst, (await run(browser, { width, lang, withWallet, pool: "pro-ladder", from: FRONTIER, race: true })).moved ?? 0);
        worst = Math.max(worst, (await run(browser, { width, lang, withWallet, pool: "pro-sol", from: SOL, race: true })).moved ?? 0);
      }
}
if (STEPS.includes("F")) {
  say("F · the coin's ladder read failed on its own page; its DLMM Pro pool in the page reads it again");
  for (const width of WIDTHS)
    for (const lang of LANGS)
      for (const withWallet of [false, true]) worst = Math.max(worst, (await run(browser, { width, lang, withWallet, pool: "pro-ladder", from: FRONTIER, fail: "once" })).moved ?? 0);
  for (const withWallet of [false, true]) await run(browser, { width: 390, lang: "uk", withWallet, pool: "pro-ladder", from: FRONTIER, fail: "again" });
}
if (STEPS.includes("V")) {
  say("V · a visit again: one pool's page whole, then another in the page — the ticket's code here, no frame");
  for (const width of WIDTHS)
    for (const lang of LANGS)
      for (const withWallet of [false, true])
        for (const [pool, from] of [["dlmm-harbor", "pro-sol"], ["pro-sol", "dlmm-harbor"], ["pro-ladder", "pro-sol"], ["ant-usdc", "pro-sol"]]) worst = Math.max(worst, (await run(browser, { width, lang, withWallet, pool, again: from })).moved ?? 0);
}
if (STEPS.includes("H")) {
  say("H · the ladder's height as it comes drawn");
  for (const width of (process.env.HWIDTHS ?? "320,340,360,375,390,400,412,414,430,480").split(",").map(Number))
    for (const lang of LANGS) for (const withWallet of process.env.HWALLET === "0" ? [false] : [false, true]) await ladderHeight(browser, width, lang, withWallet);
}
/*
 * T · a build with the trade closed (`NEXT_PUBLIC_RYNTRA_CITY_TRADE=closed`) and the stocks' pools open — the review's 3:
 * an ordinary DLMM pool with no position (JIMMY/SOL) and a stock's (ANT/USDC), on a phone and on a desk, the ticket's code
 * held: does a ticket's frame ever stand, and what stands once the code came.
 */
if (STEPS.includes("T")) {
  say("T · the trade closed: a ticket's frame where the ticket comes as nothing?");
  for (const size of [{ width: 390, mobile: true }, { width: 1440, mobile: false }])
    for (const pool of ["jimmy-sol", "ant-usdc"]) {
      const { context, hold } = await phone(browser, size.width, "uk");
      if (!size.mobile) await context.close();
      const desk = size.mobile ? null : await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "uk-UA", serviceWorkers: "block" });
      const ctx = desk ?? context;
      if (desk) {
        await desk.route("**/api/**", fromSource);
        await desk.route((url) => url.pathname.startsWith("/_next/static/chunks/") && url.pathname.endsWith(".js"), async (route) => {
          const answer = await fetchAgain(route);
    if (!answer) return route.abort().catch(() => {});
          const body = await answer.body();
          if (body.includes(".sidePhone")) while (Date.now() < hold.until) await new Promise((done) => setTimeout(done, 50));
          return route.fulfill({ response: answer, body });
        });
      }
      const page = await ctx.newPage();
      await page.addInitScript(() => {
        window.__frames = 0;
        const seen = new WeakSet();
        const look = () => {
          for (const el of document.querySelectorAll("[data-part-wait][data-framed]")) if (!seen.has(el)) seen.add(el), (window.__frames += 1);
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      hold.until = Date.now() + HOLD;
      await page.goto(`${base}/pool/${POOLS[pool]}?lang=uk`, { waitUntil: "load", timeout: 120_000 });
      await page.waitForTimeout(HOLD + 4000);
      const state = await page.evaluate(() => ({ frames: window.__frames, ticket: document.querySelectorAll("[role='tablist']").length, side: [...document.querySelectorAll("[class*='pool_side']")].map((el) => Math.round(el.getBoundingClientRect().height)) }));
      say(`${String(size.width).padEnd(4)} ${pool.padEnd(10)} | ticket frames shown: ${state.frames} · ticket heights now ${JSON.stringify(state.side)}`);
      await page.screenshot({ path: path.join(out, `T-${pool}-${size.width}.jpg`), quality: 78 });
      await ctx.close();
    }
  for (const pool of ["jimmy-sol", "ant-usdc"]) {
    const { context } = await phone(browser, 390, "uk");
    await context.route((url) => url.pathname.startsWith("/_next/static/chunks/") && url.pathname.endsWith(".js"), async (route) => {
      const answer = await fetchAgain(route);
    if (!answer) return route.abort().catch(() => {});
      const body = await answer.body();
      if (body.includes(".sidePhone")) return route.abort("connectionreset");
      return route.fulfill({ response: answer, body });
    });
    const page = await context.newPage();
    await page.goto(`${base}/pool/${POOLS[pool]}?lang=uk`, { waitUntil: "load", timeout: 120_000 });
    await page.waitForTimeout(12_000);
    const state = await page.evaluate(() => {
      const box = document.querySelector("[class*='pool_phoneTicket']");
      const hold = box?.querySelector("[class*='pool_ticketHold']") ?? null;
      const fell = box?.querySelector("[data-part-fell]") ?? null;
      const kids = box ? [...box.children].filter((el) => getComputedStyle(el).display !== "none") : [];
      return {
        place: box ? Math.round(box.getBoundingClientRect().height * 10) / 10 : null,
        hold: hold ? getComputedStyle(hold).display : null,
        fell: fell ? { slim: fell.hasAttribute("data-slim"), h: Math.round(fell.getBoundingClientRect().height * 10) / 10, again: fell.querySelector("button")?.textContent ?? null } : null,
        shown: kids.length,
      };
    });
    say(`390  ${pool.padEnd(10)} code dropped | place ${state.place} · hold ${state.hold} · ${state.fell ? `fell (slim ${state.fell.slim}, ${state.fell.h} px, «${state.fell.again}»)` : "no «Try again»"} · parts in sight ${state.shown}`);
    await page.evaluate(() => document.querySelector("[class*='pool_phoneTicket']")?.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: path.join(out, `T-dropped-${pool}-390.jpg`), quality: 78 });
    await context.close();
  }
}
say(`the most the tables moved in sight while the ticket waited, as it came (its first 60 ms), or its place shrank in its first 1.2 s: ${worst} px`);
writeFileSync(path.join(out, "eyes.txt"), `${lines.join("\n")}\n`);
await browser.close();
