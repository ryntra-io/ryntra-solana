// «Conviction Pool» for the eyes: the creator's switch on the Launch form, «My coins» once the coin is in its
// pool, the coin's ladder in its facts, and the «Hold & believe» sheet — quoted, its details, asked, refused, landed —
// at 1440×900, 820×1180 and 390×844, in English and Ukrainian → <out>/<state>-<size>-<lang>.jpg and report.json
//   node terminal/coin/conviction/shots.mjs [out] [baseUrl]      SIZES=d1440,t820,phone  LANGS=en,uk
// A stand: NEXT_PUBLIC_RYNTRA_TERMINAL=stand NEXT_PUBLIC_RYNTRA_CITY_LAUNCH=open `next dev`. The engine is
// not in this checkout: every Conviction route is answered from a fixture shaped exactly as its contract writes it, the
// launch presets are ryntra.io's own read, everything else is shut. The wallet is a stub of the Wallet Standard that
// connects and hands back what it is given — nothing reaches a chain.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");

const out = path.resolve(process.argv[2] ?? "docs/research/conviction-pool-2026-11-20/results/screens");
const base = process.argv[3] ?? "http://localhost:3443";
const LIVE = "https://ryntra.io";
mkdirSync(out, { recursive: true });

const MINT = "KiTEcoin1111111111111111111111111111111pump";
const CREATOR = "Cre8torWa11et11111111111111111111111111111x";
const HOLDER = "Ho1derWa11et111111111111111111111111111111y";
const DAY = 86_400;
const SCHEDULE = { cliffAt: "2027-02-25T00:00:00.000Z", parts: 3, periodSeconds: 30 * DAY, endsAt: "2027-05-26T00:00:00.000Z" };
const quoteFor = (owner) => ({
  ok: true,
  role: owner === CREATOR ? "creator" : "holder",
  pool: { kind: "static", address: "PooLdLmmPro11111111111111111111111111111111", exists: true },
  priceNowUsd: 0.0000751,
  floorPriceUsd: 0.000094,
  topPriceUsd: 0.00047,
  ranges: [{ lowerPriceUsd: 0.000094, upperPriceUsd: 0.00047 }],
  amountRaw: owner === CREATOR ? "12400000000000" : "3150000000000",
  coin: { symbol: "KITE", decimals: 6 },
  rentLamports: "58200000",
  feeLamports: "0",
  schedule: SCHEDULE,
  line: "Sells only above $0.000094 · locked until 26.05.2027",
});
const VIEW = {
  network: "solana:mainnet",
  token: MINT,
  name: "Kite",
  symbol: "KITE",
  description: "A kite over Solana.",
  image: null,
  links: { website: null, x: null, telegram: null },
  preset: "classic",
  creator: CREATOR,
  launchedAt: "2026-11-20T12:00:00.000Z",
  signature: "5ig",
  progressBps: 10_000,
  migrated: true,
  lock: null,
  receipt: null,
  receiptProblems: [],
  shareLink: "https://ryntra.io/coin/x",
  conviction: {
    owner: CREATOR,
    floorPriceUsd: 0.000094,
    lockedUntil: "2027-05-26T00:00:00.000Z",
    nextReleaseAt: "2027-02-25T00:00:00.000Z",
    coinsInLadderRaw: "12400000000000",
    ladderShareOfFirstBuyBps: 10_000,
    schedule: SCHEDULE,
  },
  observedAt: new Date().toISOString(),
};
const LADDERS = {
  mint: MINT,
  creator: VIEW.conviction,
  holders: { count: 12, coinsRaw: "38200000000000", lowestFloorPriceUsd: 0.00012 },
  positions: [{ ...VIEW.conviction, role: "creator", position: "PosiTion1111111111111111111111111111111111", nftMint: "NftMint11111111111111111111111111111111111", pool: "PooLdLmmPro11111111111111111111111111111111" }],
  complete: true,
  blockHeight: 300_000_000,
  observedAt: new Date().toISOString(),
};
/** The holder's new ladder: what the build makes, and what the ladders' read shows once it lands. */
const NEW_NFT = "NewNftHo1der1111111111111111111111111111111";
const NEW_POSITION = { ...VIEW.conviction, owner: HOLDER, role: "holder", position: "PosNew1111111111111111111111111111111111111", nftMint: NEW_NFT, pool: "PooLdLmmPro11111111111111111111111111111111" };
const PRICE = 0.0000751;
const MARKET = {
  mint: MINT, symbol: "KITE", name: "Kite", icon: null, decimals: 6, tokenProgram: null, verified: false, tags: [], category: "token", issuer: null,
  price: PRICE, change1hPct: 3.2, change24hPct: 41.6, volume24hUsd: 182_000, liquidityUsd: 64_000, marketCapUsd: PRICE * 1e9, fdvUsd: PRICE * 1e9, holders: 1_240,
  organicScore: 61, organicScoreLabel: "medium", firstPoolAt: "2026-11-24T00:00:00Z",
  audit: { devBalancePct: 1.2, topHoldersPct: 24.1, mintAuthorityDisabled: true, freezeAuthorityDisabled: true, suspicious: false },
  links: { website: null, twitter: null, telegram: null },
  stats: { h1: { priceChangePct: 3.2, volumeUsd: 12_000, buys: 140, sells: 96, traders: 180 }, h24: { priceChangePct: 41.6, volumeUsd: 182_000, buys: 1900, sells: 1400, traders: 900 } },
  updatedAt: new Date().toISOString(),
};
const ROW = {
  token: MINT, name: "Kite", symbol: "KITE", image: null, preset: "classic", launchedAt: "2026-11-20T12:00:00.000Z", creator: CREATOR, technicalValidation: false,
  pair: null, read: true, state: null, venue: null, progress: { bps: 10_000, migrated: true }, poolLiquidity: null, budget: null, depth5Raw: null, daysSinceDex: 0,
  traded24h: true, holders: 1240, holdersAtLeast: false, creatorLock: null, creatorSold: false, observedAt: new Date().toISOString(),
};

const ALL = [
  { name: "d1440", width: 1440, height: 900, mobile: false },
  { name: "t820", width: 820, height: 1180, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
];
const SIZES = ALL.filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "en,uk").split(",");
const report = [];
/** The agent's sentences the frames show filling the forms. */
const SAY_LAUNCH = { en: "launch me a token Kite and hold my coins above 2x until summer", uk: "запусти мені токен Kite і тримай мої монети вище ×2 до літа" };
const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function fromLive(route, request) {
  const url = new URL(request.url());
  const answer = await fetch(`${LIVE}${url.pathname}${url.search}`, { headers: { accept: "application/json", origin: LIVE, referer: `${LIVE}/launch`, "X-Ryntra-API": "1" } }).catch(() => null);
  if (!answer) return json(route, 503, {});
  return route.fulfill({ status: answer.status, contentType: answer.headers.get("content-type") ?? "application/json", body: Buffer.from(await answer.arrayBuffer()) });
}

function walletScript({ owner }) {
  const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
  const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet", "solana:devnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
  const wallet = {
    version: "1.0.0", name: "Phantom", icon, chains: ["solana:mainnet", "solana:devnet"], accounts: [],
    features: {
      "standard:connect": { version: "1.0.0", connect: async (input) => (input?.silent && !sessionStorage.getItem("stand.connected") ? { accounts: [] } : ((wallet.accounts = [account]), sessionStorage.setItem("stand.connected", "1"), { accounts: [account] })) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => void (wallet.accounts = []) },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      // Hands back what it is given: the stand's engine takes the bytes and sends nothing.
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...inputs) => inputs.map((input) => ({ signedTransaction: input.transaction })) },
      "solana:signMessage": { version: "1.0.0", signMessage: () => new Promise(() => {}) },
    },
  };
  window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
}

const browser = await chromium.launch(process.env.PRESS_CHROME ? { executablePath: process.env.PRESS_CHROME } : {});

for (const size of SIZES) {
  for (const lang of LANGS) {
    for (const who of ["holder", "creator"]) {
      const owner = who === "creator" ? CREATOR : HOLDER;
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.mobile ? 2 : 1, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === "uk" ? "uk-UA" : "en-US" });
      await context.addInitScript((value) => {
        try {
          localStorage.setItem("ryntra.city.lang", value);
        } catch {}
        document.cookie = `ryntra_lang=${value}; path=/`;
      }, lang);
      await context.addInitScript(walletScript, { owner });
      // The creator's word from the Launch form, kept under the coin until its pool.
      if (who === "creator") await context.addInitScript(([mint]) => localStorage.setItem("ryntra.terminal.conviction.v1", JSON.stringify({ [mint]: { x: 1.25, months: 6, at: Date.now() } })), [MINT]);
      let quoteMode = "ok";
      // The send: CONFIRMED, or PENDING until the ladders' read shows the new NFT (`landed`).
      let submitMode = "CONFIRMED";
      let landed = false;
      await context.route("**/api/**", (route) => json(route, 503, {}));
      await context.route("**/api/v1/launch/presets", (route, request) => fromLive(route, request));
      await context.route("**/api/v1/launch/markets", (route) => json(route, 200, { network: "solana:mainnet", markets: [ROW], complete: true, observedAt: new Date().toISOString() }));
      await context.route("**/api/spot/market?*", (route) => json(route, 200, { market: MARKET }));
      await context.route(`**/api/v1/launch/${MINT}`, (route) => json(route, 200, VIEW));
      await context.route(`**/api/v1/launch/${MINT}/conviction`, (route) => json(route, 200, landed ? { ...LADDERS, positions: [...LADDERS.positions, NEW_POSITION] } : LADDERS));
      await context.route(`**/api/v1/launch/*/wallet/*`, (route) => json(route, 200, { wallet: owner, token: MINT, tokenRaw: "6300000000000", pairRaw: "0", observedAt: new Date().toISOString() }));
      await context.route("**/api/v1/launch/*/conviction/quote", async (route, request) => {
        const body = JSON.parse(request.postData() || "{}");
        // The door's probe: a body the contract takes, for a mint that is no launch — an open engine answers so.
        if (body.owner === "So11111111111111111111111111111111111111112") return json(route, 404, { error: { code: "LAUNCH_NOT_FOUND", message: "No Ryntra launch of this coin here." } });
        if (quoteMode === "slow") await new Promise((resolve) => setTimeout(resolve, 15_000));
        if (quoteMode === "refused") return json(route, 409, { error: { code: "CONVICTION_NOTHING_TO_LOCK", message: "No coins." } });
        return json(route, 200, quoteFor(body.owner));
      });
      await context.route("**/api/v1/launch/*/conviction/build", (route, request) => json(route, 200, { ...quoteFor(JSON.parse(request.postData() || "{}").owner), buildId: "0123456789abcdef0123456789abcdef", unsignedWireBase64: ["AQID", "BAUG", "BwgJ"], expiresAt: new Date(Date.now() + 60_000).toISOString(), position: NEW_POSITION.position, nftMint: NEW_NFT, lastValidBlockHeight: 300_000_150 }));
      await context.route("**/api/v1/launch/*/conviction/submit", (route) => json(route, 200, { ok: true, state: submitMode, signatures: ["4sGjMW1sTnbWkPnpVxqiFgDZf7n6j3HrV1Lz4sAhzSzvJ4tY8vYbVb1JbRrZQ3aU7R5mC9V2wq1ZQ8nX3kY6Lm2H"] }));
      await context.route("**/api/auth/solana/session*", (route) => json(route, 200, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));

      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
      page.on("console", (message) => message.type() === "error" && errors.push(message.text().slice(0, 300)));
      const tag = `${size.name}-${lang}`;
      const shot = async (name, full = false) => {
        await page.waitForTimeout(700);
        const file = path.join(out, `${name}-${tag}.jpg`);
        await page.screenshot({ path: file, type: "jpeg", quality: 84, fullPage: full });
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        report.push({ shot: `${name}-${tag}`, sideways });
      };
      const settle = async () => {
        await page.waitForFunction(() => document.fonts.status === "loaded", null, { timeout: 120_000 }).catch(() => {});
        await page.waitForTimeout(3500);
      };
      const connect = async () => {
        const button = size.mobile ? page.locator("[data-terminal='wallet']").first() : page.getByRole("button", { name: lang === "uk" ? "Підключити гаманець" : "Connect wallet" }).first();
        if (await button.count()) {
          await button.click().catch(() => {});
          await page.waitForTimeout(800);
          const phantom = page.getByRole("button", { name: "Phantom" }).first();
          if (await phantom.count()) await phantom.click().catch(() => {});
        }
        await page.waitForTimeout(2500);
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(400);
      };

      if (who === "creator") {
        // The Launch form: the creator's switch, off and on, and how it works behind «i».
        await page.goto(`${base}/launch?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
        await settle();
        const toggle = page.locator("[data-conviction='form']").filter({ visible: true }).first();
        const shown = await toggle.waitFor({ timeout: 30_000 }).then(() => true, () => false);
        report.push({ shot: `launch-toggle-${tag}`, shown });
        if (shown) {
          await page.locator("[data-launch-name]").filter({ visible: true }).first().fill("Kite");
          await toggle.scrollIntoViewIfNeeded();
          await shot("launch-off");
          await toggle.locator("[role=switch]").click();
          await page.waitForTimeout(400);
          await toggle.evaluate((node) => node.scrollIntoView({ block: "center" }));
          await shot("launch-on");
          if (size.mobile) await shot("launch-on-full", true);
          await toggle.locator("button[aria-expanded]").first().click();
          await shot("launch-how");
        }
        // The agent's sentence: «launch me a token Kite and hold my coins above 2x until summer» fills the form
        // with the switch on, ×2 and its lock — the head marks it as the agent's.
        if (["d1440", "phone"].includes(size.name)) {
          await page.goto(`${base}/launch?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
          await settle();
          const line = page.locator("[data-city-command] input").filter({ visible: true }).first();
          if (await line.count()) {
            await line.click();
            await line.fill(SAY_LAUNCH[lang]);
            await page.waitForTimeout(600);
            await line.press("Enter");
            await page.waitForTimeout(3000);
            const filled = page.locator("[data-conviction='form'][data-on]").filter({ visible: true }).first();
            const on = await filled.waitFor({ timeout: 20_000 }).then(() => true, () => false);
            report.push({ shot: `launch-agent-${tag}`, on });
            await page.evaluate(() => window.scrollTo(0, 0));
            await shot("launch-agent");
            if (on) {
              await filled.evaluate((node) => node.scrollIntoView({ block: "center" }));
              await shot("launch-agent-switch");
            }
          }
        }
        // «My coins»: the coin reached its pool — one tap to its ladder.
        await page.goto(`${base}/launch?tab=mine&lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
        await settle();
        await connect();
        await page.locator("[data-conviction='mine']").filter({ visible: true }).first().waitFor({ timeout: 20_000 }).catch(() => {});
        await shot("launch-mine");
      }

      // The coin's screen: its ladder in the facts.
      await page.goto(`${base}/coin/${MINT}?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
      await settle();
      if (size.mobile) {
        const about = page.getByRole("tab", { name: lang === "uk" ? "Про монету" : "About" }).first();
        if (await about.count()) await about.click().catch(() => {});
        else await page.locator("[role=tab]").nth(4).click().catch(() => {});
        await page.waitForTimeout(1500);
      }
      const fact = page.locator("[data-conviction='fact']").filter({ visible: true }).first();
      const factShown = await fact.waitFor({ timeout: 20_000 }).then(() => true, () => false);
      report.push({ shot: `coin-fact-${tag}-${who}`, factShown });
      if (factShown && who === "holder") {
        await fact.evaluate((node) => node.scrollIntoView({ block: "center" }));
        await shot("coin-fact");
        await fact.locator("[data-info]").first().click().catch(() => {});
        await shot("coin-fact-info");
        await page.keyboard.press("Escape").catch(() => {});
      }

      if (who === "holder" && factShown) {
        // «Hold & believe» before a wallet: the terms and «Connect wallet».
        await fact.locator("[data-conviction-act='hold']").click();
        await page.locator("[data-conviction='sheet']").waitFor({ timeout: 10_000 });
        await shot("sheet-connect");
        await page.keyboard.press("Escape");
        await connect();
        // The quote asked: the line keeps its place.
        quoteMode = "slow";
        await page.locator("[data-conviction-act='hold']").filter({ visible: true }).first().click();
        await page.waitForTimeout(900);
        await shot("sheet-quoting");
        await page.keyboard.press("Escape");
        quoteMode = "ok";
        await page.waitForTimeout(600);
        await page.locator("[data-conviction-act='hold']").filter({ visible: true }).first().click();
        await page.locator("[data-conviction-line]").filter({ visible: true }).first().waitFor({ timeout: 20_000 }).catch(() => {});
        await shot("sheet-holder");
        await page.locator("[data-conviction='sheet'] button[aria-expanded]").first().click().catch(() => {});
        await shot("sheet-details");
        // Nothing to put in: said in words.
        quoteMode = "refused";
        await page.locator("[data-conviction='sheet'] [role=radio]").nth(1).click();
        await page.waitForTimeout(1500);
        await shot("sheet-refused");
        quoteMode = "ok";
        await page.locator("[data-conviction='sheet'] [role=radio]").nth(0).click();
        await page.locator("[data-conviction-act='put']:not([disabled])").waitFor({ timeout: 20_000 }).catch(() => {});
        // Sent, the network not answered yet: the sheet waits on the chain, nothing is built again.
        submitMode = "PENDING";
        await page.locator("[data-conviction-act='put']").click().catch(() => {});
        await page.locator("[data-conviction-act='check']").waitFor({ timeout: 20_000 }).catch(() => {});
        await shot("sheet-pending");
        // The ladder shows on the chain: the next read settles it.
        landed = true;
        await page.locator("[data-conviction='done']").waitFor({ timeout: 30_000 }).catch(() => {});
        await shot("sheet-done");
      }

      if (who === "creator") {
        // From «My coins»: `#hold` opens the creator's own sheet with the word from the Launch form.
        // The wallet is connected first; the link from «My coins» then opens the sheet as the creator's.
        await connect();
        await page.goto(`${base}/coin/${MINT}?lang=${lang}&from=mine#hold`, { waitUntil: "domcontentloaded", timeout: 300_000 });
        await settle();
        await page.locator("[data-conviction='sheet']").waitFor({ timeout: 20_000 }).catch(() => {});
        await page.locator("[data-conviction-line]").filter({ visible: true }).first().waitFor({ timeout: 20_000 }).catch(() => {});
        await shot("sheet-creator");
      }

      report.push({ errors: `${tag}-${who}`, list: errors.slice(0, 8) });
      await context.close();
    }
  }
}

writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
await browser.close();
console.log(JSON.stringify(report, null, 2).slice(0, 6000));
