// For the eyes — what went into a position and its result, on a device that did not open it: «My positions»
// and a DLMM Pro position's ticket, at 1440×900 and 390×844, EN and UK → <out>/<state>-<size>-<lang>.jpg
//   node terminal/earn/shots-400.mjs [out] [baseUrl] [entries]
// `baseUrl` a stand (`next dev` or `next start` with NEXT_PUBLIC_RYNTRA_TERMINAL=stand, NEXT_PUBLIC_RYNTRA_CITY_EARN=open,
// NEXT_PUBLIC_RYNTRA_CITY_EARN_PRO=open, NEXT_PUBLIC_RYNTRA_CITY_HARBOR=open). Every `/api/**` read is answered here from
// the figures below, ryntra.io is never asked; the stand wallet connects silently, signs nothing, and this browser keeps
// no entry of its own — the positions were opened elsewhere. `entries` = `on` (default): the engine answers what went
// in, read from the chain; `off`: the engine says nothing. SIZES=desk,phone and LANGS=en,uk narrow it.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-400");
const base = process.argv[3] ?? "http://localhost:3400";
const entriesOn = (process.argv[4] ?? "on") !== "off";
mkdirSync(out, { recursive: true });

const OWNER = "4EeXyPQ1u3bWMZ3C3BaG2Tn9z8W1E6uN9rT5aS8dPGWw";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DLMM_POOL = "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6";
const POSITION = "E7RTPndwi1EeVpu8NgSFxcuDMj3Sij9tpD7esWsy8Ha8";
const PRO_POOL = "9wFFyRfZBsuAha4YcuxcXLKwMxJR43S7fPfQLusDBzvT";
const NFT = "9vSjhyXNLVEFbHkCbSnHMDavHZ4bXfZbfVcM9fM9Vkss";
const SOL_USD = 138.4;

const token = (mint, symbol, decimals, priceUsd) => ({ mint, symbol, decimals, priceUsd });
const PIERS = {
  pools: [{ kind: "dlmm", address: DLMM_POOL, pair: "SOL-USDC", x: token(SOL, "SOL", 9, SOL_USD), y: token(USDC, "USDC", 6, 1), price: SOL_USD, tvlUsd: 8_400_000, volume24hUsd: 41_000_000, fees24hUsd: 16_400, lpFees24hUsd: 15_580, feePct: 0.04, binStepBps: 4, band: null }],
  at: new Date().toISOString(),
};
const FEED = {
  lsts: [
    { id: "jupsol", rate: { lamports: "1130000000000", supply: "1000000000000" }, apyPct: 7.4, rewardsFeePct: 0, unstakeFeePct: 0.1, source: "chain", epoch: 880 },
    { id: "inf", rate: { lamports: "1310000000000", supply: "1000000000000" }, apyPct: 7.9, rewardsFeePct: 6, unstakeFeePct: 0, source: "sanctum", epoch: 880 },
    { id: "jitosol", rate: { lamports: "1237000000000", supply: "1000000000000" }, apyPct: 6.8, rewardsFeePct: 4, unstakeFeePct: 0.1, source: "chain", epoch: 880 },
  ],
  epochsPerYear: 182,
  at: new Date().toISOString(),
};
const VIEW = {
  kind: "dlmm",
  address: POSITION,
  pool: DLMM_POOL,
  name: "SOL-USDC",
  x: { mint: SOL, symbol: "SOL", amount: 3.55, unclaimed: 0.012, priceUsd: SOL_USD },
  y: { mint: USDC, symbol: "USDC", amount: 253, unclaimed: 1.9, priceUsd: 1 },
  rangeState: "in_range",
  lower: SOL_USD * 0.94,
  upper: SOL_USD * 1.06,
  price: SOL_USD,
  valueUsd: 3.55 * SOL_USD + 253,
  unclaimedUsd: 0.012 * SOL_USD + 1.9,
  lockedBps: 0,
  feesElsewhere: false,
  hasRewards: false,
  slot: 1,
  at: Date.now(),
  pricesAt: null,
};
const PRO_PIER = { address: PRO_POOL, x: { mint: SOL, symbol: "SOL", decimals: 9 }, y: { mint: USDC, symbol: "USDC", decimals: 6 }, solIsX: true, price: SOL_USD, feeBps: 25, tickSpacing: 10, tickId: -26_000, depthLamports: "8694000000000", rewards: [], takesDeposits: true, stock: null, empty: false, market: null };
const PRO_BOAT = { nftMint: NFT, pool: PRO_POOL, inRange: true, ranges: 7, lowerPrice: SOL_USD * 0.98, upperPrice: SOL_USD * 1.02, worth: { xRaw: "794444550", yRaw: String(Math.round(0.79 * SOL_USD * 1e6)), lamports: "1584444550" }, fees: { xRaw: "1210000", yRaw: "184000", lamports: "2539480" }, rewards: [], empty: false, cared: false, care: null };
const OPENED = Date.parse("2026-11-18T10:00:00Z");
/** What the engine read of the two positions' openings on the chain. */
const ENTRIES = {
  standard: "ryntra.position-entry/1",
  at: new Date().toISOString(),
  pro: [
    {
      nftMint: NFT,
      status: "known",
      source: "chain",
      ledger: { nftMint: NFT, pool: PRO_POOL, openedAt: OPENED, in: { xRaw: "760000000", yRaw: "110000000", lamports: "1545714285" }, addedLamports: "0", collectedLamports: "2100000", costsLamports: "32000", rentLamports: "24200000", lost: false },
    },
  ],
  dlmm: [{ position: POSITION, status: "known", source: "chain", entry: { x: 3.4, y: 270, usd: 3.4 * 142 + 270, claimedUsd: 4.1, at: Date.parse("2026-11-15T09:00:00Z") } }],
};

const WIRE = Buffer.from(new Uint8Array(1 + 64 + 8).fill(7)).toString("base64");
/** Taking a DLMM position's fees, as the engine's Review answers it: the ticket stands with its figures, nothing is sent. */
const POOL_REVIEW = {
  preview: { venue: "meteora-dlmm", action: "claim", position: POSITION, claimed: { x: { asset: SOL, units: "12000000", decimals: 9 }, y: { asset: USDC, units: "1900000", decimals: 6 } }, fees: [], transactions: 1, notices: [], price: String(SOL_USD), at: Date.now(), expiresAt: Date.now() + 600_000, rent: [], request: {} },
  transactions: [{ wireBase64: WIRE, presigned: [] }],
  position: POSITION,
  ticket: "ticket-claim",
  expiresAt: Date.now() + 600_000,
  signableMs: 600_000,
  networkFeeLamports: "10000",
  depositUsd: null,
};
/** Taking a Pro position's fees, as the engine's Review answers it. */
const PRO_REVIEW = { network: "mainnet", action: "collect", ticket: "t".repeat(64), transactions: [WIRE], expiresAt: new Date(Date.now() + 600_000).toISOString(), summary: { action: "collect", fees: { xRaw: "1210000", yRaw: "184000", lamports: "2539480" }, rewards: [], depositLamports: 0, networkLamports: 5_000 } };

const SIZES = [
  { name: "desk", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "en,uk").split(",");

const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const browser = await chromium.launch(process.env.PRESS_CHROME ? { executablePath: process.env.PRESS_CHROME } : {});
for (const size of SIZES) {
  for (const lang of LANGS) {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === "uk" ? "uk-UA" : "en-US" });
    await context.addInitScript(({ owner, value }) => {
      try {
        window.localStorage.setItem("ryntra.city.lang", value);
        // The stand wallet: connected silently, as a wallet this site was already granted; it never signs.
        window.localStorage.setItem("ryntra.solana.wallet-hint.v1", "Phantom");
      } catch {}
      document.cookie = `ryntra_lang=${value}; path=/`;
      document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "nextjs-portal { display: none !important; }";
        document.head.append(style);
      });
      const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" rx="7" fill="#AB9FF2"/></svg>')}`;
      const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet", "solana:devnet"], features: ["solana:signTransaction"], label: "Phantom" };
      const wallet = {
        version: "1.0.0",
        name: "Phantom",
        icon,
        chains: ["solana:mainnet", "solana:devnet"],
        accounts: [account],
        features: {
          "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
          "standard:events": { version: "1.0.0", on: () => () => {} },
          "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: () => new Promise(() => {}) },
        },
      };
      window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
    }, { owner: OWNER, value: lang });
    await context.route("**/api/**", (route) => json(route, 503, { error: { code: "UNAVAILABLE" } }));
    await context.route("**/api/auth/solana/session*", (route) => json(route, 200, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
    await context.route("**/api/city/earn", (route) => json(route, 200, FEED));
    await context.route("**/api/city/earn/piers", (route) => json(route, 200, PIERS));
    await context.route("**/api/city/earn/piers/admit?*", (route) => json(route, 200, { add: "on", exit: "on", ceilingUsd: 1000, stopped: false }));
    await context.route("**/api/v1/earn/pro/piers", (route) => json(route, 200, { network: "mainnet", piers: [PRO_PIER], at: new Date().toISOString(), care: false }));
    await context.route("**/api/v1/earn/pro/positions?*", (route) => json(route, 200, { network: "mainnet", owner: OWNER, positions: [PRO_BOAT], care: false }));
    await context.route("**/api/liquidity/positions?*", (route) => json(route, 200, { owner: OWNER, positions: [VIEW], venues: { dlmm: { ok: true }, "damm-v2": { ok: true } }, at: Date.now() }));
    await context.route("**/api/solana/holdings", (route) => json(route, 200, { data: { tokenRead: "COMPLETE", holdings: [{ kind: "NATIVE_SOL", mint: null, amountRaw: "12400000000", spendableRaw: "12390000000", decimals: 9, symbol: "SOL", catalog: { usdPrice: String(SOL_USD) } }] } }));
    await context.route("**/api/city/earn/piers/review", (route) => json(route, 200, POOL_REVIEW));
    await context.route("**/api/v1/earn/pro/review", (route) => json(route, 200, PRO_REVIEW));
    await context.route("**/api/city/earn/entries?*", (route) => (entriesOn ? json(route, 200, ENTRIES) : json(route, 404, { error: { code: "NOT_FOUND" } })));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    const shoot = async (state) => {
      await page.waitForTimeout(1_200);
      await page.screenshot({ path: path.join(out, `${state}-${size.name}-${lang}.jpg`), type: "jpeg", quality: 82, fullPage: size.mobile });
      console.log(`${state}-${size.name}-${lang}.jpg`);
    };
    await page.goto(`${base}/earn?tab=mine&lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
    await page.waitForSelector("[data-earn-pick]", { timeout: 180_000 }).catch(() => {});
    await page.waitForTimeout(4_000);
    await shoot("mine");
    // The DLMM Pro position's ticket: what went in, the fees, the price's move, the costs, the whole against holding.
    const picks = page.locator("[data-earn-pick]:visible");
    const count = await picks.count();
    for (let at = 0; at < count; at += 1) {
      const pick = picks.nth(at);
      const row = await pick.evaluate((el) => (el.closest('[role="row"]') ?? el.parentElement?.parentElement)?.textContent ?? "");
      if (!/Pro/.test(row)) continue;
      await (size.mobile ? pick.tap() : pick.click());
      await page.waitForTimeout(1_500);
      await shoot("pro-ticket");
      break;
    }
    if (errors.length) console.log(`errors ${size.name}-${lang}: ${errors.join(" | ").slice(0, 600)}`);
    await context.close();
  }
}
await browser.close();
