// For the eyes → <out>/<state>-<size>-<lang>.jpg:
//   take    — a pool's page: «Take» in «My pools» under the chart puts the position's own ticket in the right column;
//   least   — DLMM Pro's ticket on a pool's page with an opening in one transaction (Meteora's Zap): what goes in, and the
//             least worth beside it, before the signature;
//   exit    — a DLMM Pro position's exit on its pool's page: what comes back, and the least worth.
//   node terminal/pool/shots-399.mjs [out] [baseUrl] [source]
// A stand: `next dev` with `NEXT_PUBLIC_RYNTRA_TERMINAL=stand`, `NEXT_PUBLIC_RYNTRA_CITY_EARN=open`,
// `NEXT_PUBLIC_RYNTRA_CITY_HARBOR=open`, `NEXT_PUBLIC_RYNTRA_CITY_EARN_PRO=open`. Every read is asked from `source`
// (ryntra.io by default) with the site's own origin; what only a wallet has — its balances, its position, a Review of
// its opening — is a fixture shaped as the engine answers. The wallet is a stub of the Wallet Standard that connects and
// never signs. Nothing is sent. SIZES=d1440,phone and LANGS=en,uk narrow the run.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-399");
const base = process.argv[3] ?? "http://localhost:3399";
const source = process.argv[4] ?? "https://ryntra.io";
mkdirSync(out, { recursive: true });

const OWNER = "4EeXyPQ1u3bWMZ3C3BaG2Tn9z8W1E6uN9rT5aS8dPGWw";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DLMM_POOL = "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6";
const PRO_POOL = "AdmoAEv4VKu2nUwYt8Ps59SoPnF53yFxQgZD6sFwMZF5";
const POSITION = "8xPos1tionAddr3ssxxxxxxxxxxxxxxxxxxxxxxxxx1";
const NFT = "9vSjhyXNLVEFbHkCbSnHMDavHZ4bXfZbfVcM9fM9Vkss";
const WIRE = Buffer.from(new Uint8Array(1 + 64 + 8).fill(7)).toString("base64");
const EXE = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";

const SIZES = [
  { name: "d1440", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "en,uk").split(",");
const W = {
  en: { mine: "My pools", connect: "Connect wallet", amount: /You put|Amount/ },
  uk: { mine: "Мої пули", connect: "Підключити гаманець", amount: /Ти вкладаєш|Сума/ },
};
const report = [];
const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const ask = (url, init = {}) => fetch(`${source}${url}`, { ...init, headers: { accept: "application/json", origin: source, referer: `${source}/`, ...(init.headers ?? {}) } });

const solUsd = await ask("/api/spot/market?mint=" + SOL)
  .then((r) => r.json())
  .then((j) => j.market?.price ?? 67)
  .catch(() => 67);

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

/** The wallet's own DLMM position in SOL · USDC, as `/api/liquidity/positions` answers it. */
const position = () => ({
  kind: "dlmm",
  address: POSITION,
  pool: DLMM_POOL,
  name: "SOL-USDC",
  x: { mint: SOL, symbol: "SOL", amount: 0.42, unclaimed: 0.0061, priceUsd: solUsd },
  y: { mint: USDC, symbol: "USDC", amount: 28.4, unclaimed: 0.31, priceUsd: 1 },
  rangeState: "in_range",
  lower: solUsd * 0.95,
  upper: solUsd * 1.05,
  price: solUsd,
  valueUsd: 0.42 * solUsd + 28.4,
  unclaimedUsd: 0.0061 * solUsd + 0.31,
  lockedBps: 0,
  feesElsewhere: false,
  hasRewards: false,
  slot: 1,
  at: Date.now(),
  pricesAt: null,
});

/** The city's Review of the position's take or exit, as `/api/city/earn/piers/review` answers it. */
function poolReview(body) {
  const claim = body.action === "claim";
  const base = { venue: "meteora-dlmm", fees: [], transactions: 1, notices: [], price: String(solUsd), at: Date.now(), expiresAt: Date.now() + 60_000, request: {} };
  const preview = claim
    ? { ...base, action: "claim", position: POSITION, claimed: { x: { asset: SOL, units: "6100000", decimals: 9 }, y: { asset: USDC, units: "310000", decimals: 6 } }, rent: [] }
    : {
        ...base,
        action: "remove",
        position: POSITION,
        closesPosition: true,
        expected: { x: { asset: SOL, units: "420000000", decimals: 9 }, y: { asset: USDC, units: "28400000", decimals: 6 } },
        minimum: { x: { asset: SOL, units: "415800000", decimals: 9 }, y: { asset: USDC, units: "28116000", decimals: 6 } },
        feesClaimed: { x: { asset: SOL, units: "6100000", decimals: 9 }, y: { asset: USDC, units: "310000", decimals: 6 } },
        rent: [{ what: "position", direction: "return", lamports: "57000000", refundable: true }],
      };
  return { preview, transactions: [{ wireBase64: WIRE, presigned: [] }], position: POSITION, ticket: `ticket-${body.action}`, expiresAt: Date.now() + 60_000, signableMs: 60_000, networkFeeLamports: "10000", depositUsd: null };
}

/** The wallet's own DLMM Pro position in SOL · USDC, as `/api/v1/earn/pro/positions` answers it. */
const proBoat = () => ({ nftMint: NFT, pool: PRO_POOL, inRange: true, ranges: 1, lowerPrice: solUsd * 0.9934, upperPrice: solUsd * 1.0066, worth: { xRaw: "6910000", yRaw: "2871000", lamports: String(6_910_000 + Math.round((2.871 / solUsd) * 1e9)) }, fees: { xRaw: "12000", yRaw: "4100", lamports: String(12_000 + Math.round((0.0041 / solUsd) * 1e9)) }, rewards: [], empty: false, cared: false, care: null });

/** A Review of an opening in one transaction through the Zap: what goes in at the price now, and the least. */
function proReview(body) {
  if (body.action === "leave") {
    const worth = proBoat().worth;
    /* As the engine answers 1.110.0: `minimum` the removal's own least of each coin, `leastWorthLamports` the least worth at the price now. */
    const minimum = { xRaw: String(BigInt(worth.xRaw) / 2n), yRaw: String((BigInt(worth.yRaw) * 9n) / 10n), lamports: String((BigInt(worth.lamports) * 7n) / 10n) };
    const leastWorthLamports = String((BigInt(worth.lamports) * 999n) / 1000n);
    return { network: "mainnet", action: "leave", ticket: "t".repeat(64), transactions: [WIRE, WIRE], expiresAt: new Date(Date.now() + 60_000).toISOString(), summary: { action: "leave", expected: worth, minimum, leastWorthLamports, bandBps: 100, fees: proBoat().fees, rewards: [], networkLamports: 10_000 } };
  }
  const lamports = BigInt(body.lamports ?? "50000000");
  const half = lamports / 2n;
  const goesUsdc = Math.round((Number(half) / 1e9) * solUsd * 1e6 * 0.995);
  return {
    network: "mainnet",
    action: "open",
    ticket: "t".repeat(64),
    transactions: [WIRE],
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    summary: {
      action: "open",
      goesIn: { xRaw: String((half * 99n) / 100n), yRaw: String(goesUsdc), lamports: String((lamports * 985n) / 1000n) },
      leastIn: { xRaw: String((half * 66n) / 100n), yRaw: String(Math.round(goesUsdc * 0.66)), lamports: String((lamports * 650n) / 1000n) },
      staysUpToLamports: String((lamports * 349n) / 1000n),
      staysLamports: String(lamports / 100n),
      bandBps: 48,
      lowerPrice: solUsd * 0.9935,
      upperPrice: solUsd * 1.0066,
      ranges: 1,
      swap: { lamports: String(half), feeBps: 25, referral: true },
      networkLamports: 10_000,
      depositLamports: 24_200_000,
      position: PRO_POOL,
      nftMint: NFT,
    },
  };
}

const browser = await chromium.launch({ executablePath: EXE, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });
for (const size of SIZES) {
  for (const lang of LANGS) {
    const w = W[lang];
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === "uk" ? "uk-UA" : "en-US" });
    await context.addInitScript((value) => {
      try {
        localStorage.setItem("ryntra.city.lang", value);
      } catch {}
      document.cookie = `ryntra_lang=${value}; path=/`;
    }, lang);
    await context.route("**/api/**", fromSource);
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
    let classic = true;
    await context.route("**/api/liquidity/positions*", (route) => json(route, 200, { owner: OWNER, positions: classic ? [position()] : [], venues: { dlmm: { ok: true }, "damm-v2": { ok: true } }, at: Date.now() }));
    await context.route("**/api/city/earn/piers/admit*", (route) => json(route, 200, { add: "on", exit: "on", ceilingUsd: null, stopped: false }));
    let boats = false;
    await context.route("**/api/v1/earn/pro/positions?*", (route) => json(route, 200, { network: "mainnet", owner: OWNER, positions: boats ? [proBoat()] : [], care: false }));
    await context.route("**/api/v1/earn/pro/review", (route) => json(route, 200, proReview(route.request().postDataJSON() ?? {})));
    await context.route("**/api/city/earn/piers/review", (route) => json(route, 200, poolReview(route.request().postDataJSON() ?? {})));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
    await page.addInitScript(({ owner }) => {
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
    }, { owner: OWNER });

    const tag = `${size.name}-${lang}`;
    const shot = async (name) => {
      await page.waitForTimeout(1200);
      await page.screenshot({ path: path.join(out, `${name}-${tag}.jpg`), type: "jpeg", quality: 84 });
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      report.push(`${name}-${tag}: sideways ${sideways}px`);
    };
    const open = async (url) => {
      await page.goto(`${base}${url}${url.includes("?") ? "&" : "?"}lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 600_000 });
      await page.waitForFunction(() => document.fonts.status === "loaded", null, { timeout: 120_000 }).catch(() => {});
      await page.waitForTimeout(9000);
    };
    const connect = async () => {
      const button = size.mobile ? page.locator("[data-terminal='wallet']").first() : page.getByRole("button", { name: w.connect }).first();
      if (await button.count()) {
        await button.click().catch(() => {});
        await page.waitForTimeout(900);
        const phantom = page.getByRole("button", { name: "Phantom" }).first();
        if (await phantom.count()) await phantom.click().catch(() => {});
      }
      await page.waitForTimeout(3500);
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(500);
    };

    // take — the pool's page, «My pools», «Take».
    if (!process.env.EXIT_ONLY) {
    await open(`/pool/${DLMM_POOL}`);
    await connect();
    const mine = page.getByRole("tab", { name: w.mine, exact: true }).first();
    if (await mine.count()) {
      await mine.scrollIntoViewIfNeeded().catch(() => {});
      await mine.click().catch(() => {});
      await page.waitForTimeout(4000);
    }
    const take = page.locator("[data-earn-here-act='take']").first();
    report.push(`take-${tag}: «Take» buttons ${await page.locator("[data-earn-here-act='take']").count()}`);
    if (await take.count()) {
      await take.scrollIntoViewIfNeeded().catch(() => {});
      await shot("take-before");
      await take.click().catch(() => {});
      await page.locator("[data-earn-here='panel']").first().waitFor({ timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(3000);
      report.push(`take-${tag}: panel ${await page.locator("[data-earn-here='panel']").count()} · drawer ${await page.locator("[data-earn-here='drawer']").count()}`);
      await page.locator("[data-earn-here='panel']").first().scrollIntoViewIfNeeded().catch(() => {});
      await shot("take-panel");
    }

    // least — DLMM Pro's ticket on its pool's page: an amount, the Review, the line «At least».
    await open(`/pool/${PRO_POOL}?tab=position`);
    await connect();
    const amount = page.locator("input[inputmode='decimal']").first();
    if (await amount.count()) {
      await amount.scrollIntoViewIfNeeded().catch(() => {});
      await amount.fill("0.05").catch(() => {});
      await page.locator("[data-earn-least]").first().waitFor({ timeout: 25_000 }).catch(() => {});
      await page.evaluate(() => document.querySelector("[data-earn-least]")?.scrollIntoView({ block: "center" })).catch(() => {});
      report.push(`least-${tag}: line ${await page.locator("[data-earn-least]").count()} · ${await page.locator("[data-earn-least]").first().innerText().catch(() => "—")}`.replace(/\n/g, " "));
      await shot("least");
    } else report.push(`least-${tag}: no amount field`);
    }
    // exit — the Pro position on its pool's page: «My pools», «Take», then «Exit».
    boats = true;
    classic = false;
    await open(`/pool/${PRO_POOL}`);
    await connect();
    const mineTab = page.getByRole("tab", { name: w.mine, exact: true }).first();
    if (await mineTab.count()) {
      await mineTab.scrollIntoViewIfNeeded().catch(() => {});
      await mineTab.click().catch(() => {});
      await page.waitForTimeout(4000);
    }
    const takePro = page.locator("[data-earn-here-act='take']").first();
    if (await takePro.count()) {
      await takePro.scrollIntoViewIfNeeded().catch(() => {});
      await takePro.click().catch(() => {});
      await page.locator("[data-earn-here='panel']").first().waitFor({ timeout: 20_000 }).catch(() => {});
      const exitTab = page.locator("[data-earn-here='panel']").getByRole("tab", { name: lang === "uk" ? "Вийти" : "Exit", exact: true }).first();
      if (await exitTab.count()) await exitTab.click().catch(() => {});
      await page.waitForTimeout(5000);
      await page.evaluate(() => document.querySelector("[data-earn-here='panel']")?.scrollIntoView({ block: "center" })).catch(() => {});
      report.push(`exit-${tag}: ${(await page.locator("[data-earn-here='panel']").first().innerText().catch(() => "—")).replace(/\n/g, " · ").slice(0, 300)}`);
      await shot("exit");
    } else report.push(`exit-${tag}: no «Take»`);
    if (errors.length) report.push(`errors-${tag}: ${errors.join(" | ")}`);
    await context.close();
  }
}
await browser.close();
console.log(report.join("\n"));
