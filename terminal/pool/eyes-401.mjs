// Eyes on the build's stylesheet merging («strict», `next.config.ts`) and on the parts that come later:
// master's stand beside the branch's, the same state at the same moment, at 1440 and 390, `uk`. For each state a frame
// of both stands, and every element's computed style compared, element by element (by its place in the page).
//   node terminal/pool/eyes-401.mjs <before> <after> <out> [source]
// States: the pool's ticket on its three tabs — Position (the range, «Tune» open, «My shape»), Limit (the ladder), Swap —
// a DLMM pool's Position, Earn's pick in the right column with the keeper's door and its bounds open, `/city`, `/docs`.
// STATES=… and SIZES=1440,390 narrow the run.
//
// Every read is asked from `source` (ryntra.io by default) with the site's own origin; what only a wallet has — its
// balances, its DLMM Pro position, the keeper's status — is a fixture shaped as the engine answers. The wallet is a stub
// of the Wallet Standard that connects and never signs; anything that is not a read is answered empty, never sent.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const before = (process.argv[2] ?? "http://localhost:3402").replace(/\/$/, "");
const after = (process.argv[3] ?? "http://localhost:3401").replace(/\/$/, "");
const out = path.resolve(process.argv[4] ?? "docs/research/city-401-first-frame-2026-11-25/eyes");
const source = process.argv[5] ?? "https://ryntra.io";
mkdirSync(out, { recursive: true });

const OWNER = "4EeXyPQ1u3bWMZ3C3BaG2Tn9z8W1E6uN9rT5aS8dPGWw";
const PRO_POOL = "AdmoAEv4VKu2nUwYt8Ps59SoPnF53yFxQgZD6sFwMZF5";
const DLMM_POOL = "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6";
/** A DLMM Pro pool whose coin has a ladder on the engine (FRONTIER · SOL). */
const LADDER_POOL = "7efeA7fK86rkgiSFHW5EJyeTz44qzntAZdrBjHko92jS";
const NFT = "9vSjhyXNLVEFbHkCbSnHMDavHZ4bXfZbfVcM9fM9Vkss";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const EXE = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";

const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));

const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const ask = (url, init = {}) => fetch(`${source}${url}`, { ...init, headers: { accept: "application/json", origin: source, referer: `${source}/`, ...(init.headers ?? {}) } });
const solUsd = await ask("/api/spot/market?mint=So11111111111111111111111111111111111111112")
  .then((r) => r.json())
  .then((j) => j.market?.price ?? 140)
  .catch(() => 140);

/** A read asked from the source; anything that is not a read is answered empty, never sent. */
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

/** The wallet's own DLMM Pro position in the pool, as `/api/v1/earn/pro/positions` answers it. */
const proBoat = () => ({ nftMint: NFT, pool: PRO_POOL, inRange: true, ranges: 1, lowerPrice: solUsd * 0.9934, upperPrice: solUsd * 1.0066, worth: { xRaw: "6910000", yRaw: "2871000", lamports: String(6_910_000 + Math.round((2.871 / solUsd) * 1e9)) }, fees: { xRaw: "12000", yRaw: "4100", lamports: String(12_000 + Math.round((0.0041 / solUsd) * 1e9)) }, rewards: [], empty: false, cared: false, care: null });

async function wallet(context) {
  await context.route("**/api/auth/solana/session*", (route) => json(route, 200, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
  await context.route("**/api/solana/holdings*", (route) =>
    json(route, 200, {
      data: {
        tokenRead: "COMPLETE",
        holdings: [
          { kind: "NATIVE_SOL", mint: null, amountRaw: "2410000000", spendableRaw: "2400000000", decimals: 9, symbol: "SOL", catalog: { usdPrice: String(solUsd) } },
          { kind: "SPL", mint: USDC, amountRaw: "31000000", spendableRaw: "31000000", decimals: 6, symbol: "USDC", catalog: { symbol: "USDC", usdPrice: "1" } },
        ],
      },
    }),
  );
  await context.route("**/api/liquidity/positions*", (route) => json(route, 200, { owner: OWNER, positions: [], venues: { dlmm: { ok: true }, "damm-v2": { ok: true } }, at: Date.now() }));
  await context.route("**/api/v1/earn/pro/positions?*", (route) => json(route, 200, { network: "mainnet", owner: OWNER, positions: [proBoat()], care: false }));
  await context.route("**/api/city/earn/keeper", (route) => {
    const body = route.request().postDataJSON() ?? {};
    return body.action === "status" ? json(route, 200, { ok: true, network: "mainnet", modes: ["pull", "shift"], standPools: [PRO_POOL], keepers: [] }) : json(route, 503, { ok: false, error: { code: "UNAVAILABLE" } });
  });
}

const stub = ({ owner }) => {
  const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
  const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
  const wallet = {
    version: "1.0.0",
    name: "Phantom",
    icon,
    chains: ["solana:mainnet"],
    accounts: [],
    features: {
      "standard:connect": { version: "1.0.0", connect: async (input) => (input?.silent ? { accounts: [] } : ((wallet.accounts = [account]), { accounts: [account] })) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => void (wallet.accounts = []) },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: () => new Promise(() => {}) },
      "solana:signMessage": { version: "1.0.0", signMessage: () => new Promise(() => {}) },
    },
  };
  window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
};

/** Until the later parts stand and the page is still a moment. */
async function settle(page, extra = 1500) {
  await page.waitForFunction(() => !document.querySelector("[data-part-wait]"), null, { timeout: 30_000 }).catch(() => {});
  await page.waitForFunction(() => document.fonts.status === "loaded", null, { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(extra);
}

async function connect(page, size) {
  const button = size.mobile ? page.locator("[data-terminal='wallet']").first() : page.getByRole("button", { name: "Підключити гаманець" }).first();
  if (await button.count()) {
    await button.click().catch(() => {});
    await page.waitForTimeout(900);
    const phantom = page.getByRole("button", { name: "Phantom" }).first();
    if (await phantom.count()) await phantom.click().catch(() => {});
  }
  await page.waitForTimeout(3000);
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(400);
}

const tab = (page, name) => page.getByRole("tab", { name, exact: true }).first();
const clickIf = async (locator) => {
  if (!(await locator.count())) return false;
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await locator.click().catch(() => {});
  return true;
};

/* Each state: its address, and what a person does there before the frame. Returns a note of what it reached. */
const STATES = {
  "pool-position": { url: `/pool/${PRO_POOL}?tab=position`, act: async (page) => ((await page.locator("[data-earn-range]").count()) ? "range" : "no range") },
  "pool-tune": {
    url: `/pool/${PRO_POOL}?tab=position`,
    act: async (page) => {
      const tuned = await clickIf(page.locator("[data-earn-range='tune']").first());
      await page.waitForTimeout(1200);
      return tuned && (await page.locator("[data-earn-range='editor']").count()) ? "editor open" : "no «Tune»";
    },
  },
  "pool-shape": {
    url: `/pool/${PRO_POOL}?tab=position`,
    act: async (page) => {
      const shaped = await clickIf(page.getByRole("radio", { name: "Своя форма", exact: true }).first());
      await page.waitForTimeout(1500);
      return shaped ? "my shape" : "no «My shape»";
    },
  },
  // SOL has no ladder on the engine (`/api/v1/ladders/market` — null): the Limit tab stands on a coin that has one.
  "pool-limit": { url: `/pool/${LADDER_POOL}?tab=limit`, act: async (page) => ((await tab(page, "Ліміт").getAttribute("aria-selected").catch(() => null)) === "true" ? "limit" : "no limit tab") },
  "pool-swap": { url: `/pool/${PRO_POOL}?tab=swap`, act: async (page) => ((await tab(page, "Обмін").getAttribute("aria-selected").catch(() => null)) === "true" ? "swap" : "no swap tab") },
  "dlmm-position": { url: `/pool/${DLMM_POOL}?tab=position`, act: async (page) => ((await page.locator("[data-earn-range]").count()) ? "range" : "no range") },
  "pool-keeper": {
    url: `/pool/${PRO_POOL}`,
    wallet: true,
    act: async (page, size) => {
      await connect(page, size);
      await clickIf(tab(page, "Мої пули"));
      await page.waitForTimeout(3500);
      if (!(await clickIf(page.locator("[data-earn-here-act='take']").first()))) return "no «Take»";
      await page.locator("[data-earn-here='panel']").first().waitFor({ timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(2500);
      const door = page.locator("[data-earn-here='panel'] button").filter({ hasText: /^(Віддати агентові|Межі)$/ }).last();
      const opened = await clickIf(door);
      await page.waitForTimeout(2500);
      await page.evaluate(() => document.querySelector("[data-earn-here='panel']")?.scrollIntoView({ block: "start" })).catch(() => {});
      return `panel ${await page.locator("[data-earn-here='panel']").count()}${opened ? " · keeper door pressed" : " · no keeper door"}`;
    },
  },
  city: { url: "/city", act: async (page) => (await page.waitForTimeout(6000), "city") },
  docs: { url: "/docs", act: async () => "docs" },
};
const PICKED = Object.entries(STATES).filter(([name]) => !process.env.STATES || process.env.STATES.split(",").includes(name));

/** Every element's computed style, by its place in the page: what the stylesheets decide, not what the data sizes. */
const PROPS = ["display", "position", "color", "background-color", "background-image", "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-transform", "text-align", "padding-top", "padding-right", "padding-bottom", "padding-left", "margin-top", "margin-right", "margin-bottom", "margin-left", "border-top-width", "border-top-style", "border-top-color", "border-right-width", "border-bottom-width", "border-left-width", "border-left-color", "border-radius", "row-gap", "column-gap", "flex-direction", "flex-grow", "flex-shrink", "flex-basis", "align-items", "justify-content", "opacity", "box-shadow", "overflow-x", "overflow-y", "z-index", "min-height", "max-height", "max-width", "min-width", "white-space", "visibility", "cursor", "backdrop-filter", "mask-image", "outline-style", "text-decoration-line"];
const styles = (page) =>
  page.evaluate((props) => {
    const out = {};
    const walk = (el, at) => {
      const cs = getComputedStyle(el);
      out[at] = props.map((p) => cs.getPropertyValue(p)).join("|");
      // A child's place among its siblings of the same kind, so one sibling more elsewhere moves no other's name.
      const seen = new Map();
      for (const child of el.children) {
        if (child.closest("svg") && child.tagName.toLowerCase() !== "svg") continue;
        // A face's class (`__variable_…`, `__className_…`) is named by its options: the faces' `preload` changed here.
        const classes = typeof child.className === "string" ? child.className.trim().split(/\s+/).filter((c) => c && !/^__(?:variable|className)_/.test(c)).sort() : [];
        const kind = `${child.tagName.toLowerCase()}${classes.length ? "." + classes.join(".") : ""}`;
        const n = seen.get(kind) ?? 0;
        seen.set(kind, n + 1);
        walk(child, `${at}>${kind}:${n}`);
      }
    };
    walk(document.body, "body");
    return out;
  }, PROPS);

const browser = await chromium.launch({ executablePath: EXE, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });
const report = [];
for (const [name, state] of PICKED) {
  for (const size of SIZES) {
    const seen = {};
    for (const [stand, base] of [["before", before], ["after", after]]) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, isMobile: size.mobile, hasTouch: size.mobile, locale: "uk-UA", timezoneId: "Europe/Kyiv" });
      await context.addInitScript(() => {
        try {
          localStorage.setItem("ryntra.city.lang", "uk");
        } catch {}
        document.cookie = "ryntra_lang=uk; path=/";
      });
      await context.route("**/api/**", fromSource);
      if (state.wallet) await wallet(context);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error).slice(0, 160)));
      await page.addInitScript(stub, { owner: OWNER });
      await page.goto(`${base}${state.url}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
      await settle(page, 4000);
      const note = await state.act(page, size);
      await settle(page);
      await page.screenshot({ path: path.join(out, `${name}-${size.name}-${stand}.jpg`), type: "jpeg", quality: 82 });
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      seen[stand] = { styles: await styles(page), note, sideways, errors };
      await context.close();
    }
    const a = seen.before.styles;
    const b = seen.after.styles;
    const common = Object.keys(a).filter((key) => key in b);
    const differ = common.filter((key) => a[key] !== b[key]);
    const detail = differ.slice(0, 6).map((key) => {
      const x = a[key].split("|");
      const y = b[key].split("|");
      const props = PROPS.flatMap((p, i) => (x[i] !== y[i] ? [`${p}: ${x[i]} → ${y[i]}`] : []));
      return `    ${key.split(">").slice(-2).join(">")}: ${props.join("; ")}`;
    });
    report.push(
      [
        `${name} ${size.name}: before «${seen.before.note}», after «${seen.after.note}» · elements ${Object.keys(a).length} / ${Object.keys(b).length}, compared ${common.length}, differ ${differ.length} · sideways ${seen.before.sideways}/${seen.after.sideways} px`,
        ...detail,
        ...(seen.before.errors.length ? [`    errors before: ${seen.before.errors.join(" | ")}`] : []),
        ...(seen.after.errors.length ? [`    errors after: ${seen.after.errors.join(" | ")}`] : []),
      ].join("\n"),
    );
    console.log(report.at(-1));
  }
}
await browser.close();
writeFileSync(path.join(out, "eyes.txt"), `${report.join("\n")}\n`);
