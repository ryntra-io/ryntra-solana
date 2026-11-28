// Futures on Phoenix in the terminal, for the eyes → <out>/*.jpg and report.txt.
//   node terminal/futures/shots.mjs [out] [baseUrl] [source]
// A stand: `next dev` (or `next start`) with NEXT_PUBLIC_RYNTRA_TERMINAL=stand and NEXT_PUBLIC_RYNTRA_FUTURES=open. The
// system Chrome draws the page (PRESS_CHROME may point at another). SIZES=desk1440,desk1920,phone,phone360 and
// LANGS=uk,en narrow the run.
//
// Every market read is the engine's on `source` (ryntra.io by default): the markets, the book, the bars, the funding.
// The wallet is a stub of the Wallet Standard that connects and never signs; its Phoenix account, the ticket's figures
// and the Review are the Exchange's own test fixtures at today's price — nothing is built, signed or sent.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { NO_ACCOUNT, OWNER, account, figures, margin, orderReview } from "../../city/lib/exchange/test-fixtures.mjs";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { tickUsd } from "../../lib/phoenix/market-data.ts";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-461");
const base = process.argv[3] ?? "http://localhost:3461";
const source = process.argv[4] ?? "https://ryntra.io";
mkdirSync(out, { recursive: true });

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });

const SIZES = [
  { name: "desk1440", width: 1440, height: 900, mobile: false },
  { name: "desk1920", width: 1920, height: 1080, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
  { name: "phone360", width: 360, height: 780, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const report = [];
/** SCENE=new — a wallet Phoenix does not know yet: its first tap opens the account, the wallet paying once. */
const NEW = process.env.SCENE === "new";
/** SCENE=margin — the account's free collateral does not carry the order, the wallet's USDC does: one signature brings both. */
const MARGIN = process.env.SCENE === "margin";
/** What the wallet would be asked to sign: never signed here — the stand's wallet never answers. */
const UNSIGNED = new Transaction({ feePayer: new PublicKey(OWNER), recentBlockhash: "11111111111111111111111111111111" })
  .add(new TransactionInstruction({ programId: new PublicKey("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"), keys: [{ pubkey: new PublicKey(OWNER), isSigner: true, isWritable: true }], data: Buffer.from([1]) }))
  .serialize({ requireAllSignatures: false, verifySignatures: false })
  .toString("base64");

/** Today's SOL mark, so the fixtures stand beside the live chart. */
const markets = await (await fetch(`${source}/api/solana/futures/markets`)).json();
const solMarket = markets.markets.find((market) => market.symbol === "SOL");
const live = solMarket?.markPrice ?? 70;
const SOL_TICK = (solMarket && tickUsd(solMarket)) || 0.01;
const k = live / 150;
const at = (price) => Math.round(price * k * 100) / 100;
const ACCOUNT = account({
  positions: [{ symbol: "SOL", subaccount: 0, side: "long", size: 4, entryPrice: at(147.2), tpPrice: at(165), slPrice: null }],
  orders: [
    { id: "0:SOL:101", symbol: "SOL", subaccount: 0, side: "buy", type: "limit", price: at(138), size: 1, reduceOnly: false, stop: false, status: "open", sequence: "101" },
    { id: "0:SOL:202", symbol: "SOL", subaccount: 0, side: "sell", type: "limit", price: at(165), size: 4, reduceOnly: true, stop: true, status: "open", sequence: "202", conditional: 3, conditionalLeg: "tp" },
  ],
  margin: margin({ positions: [{ symbol: "SOL", subaccount: 0, liquidationPriceUsd: at(118.4), leverage: 4.6 }] }),
  observedAt: Date.now(),
});
const FIGURES = figures({
  markUsd: live,
  order: { ...figures().order, liquidation: { kind: "price", priceUsd: at(121.3) }, ...(MARGIN ? { carried: true, depositMicro: "12340000" } : {}) },
  observedAt: Date.now(),
});
const REVIEW = orderReview({ priceUsd: at(150.75), markUsd: live, indexUsd: at(149.9), notionalUsd: Math.round(0.2 * live * 100) / 100, after: { ...orderReview().after, entryUsd: at(147.34), liquidationUsd: at(117.9) }, fees: { ...orderReview().fees, builderBps: 2, builderUsd: 0.0028 }, expiresAt: Date.now() + 60_000, ...(MARGIN ? { depositUsd: 12.34 } : {}) });

/** A read asked from the source; anything that is not a read answers nothing. */
async function fromSource(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() !== "GET") return route.fulfill({ status: 204, body: "" });
  try {
    const answer = await fetch(`${source}${url.pathname}${url.search}`, { headers: { accept: request.headers().accept ?? "*/*" } });
    return route.fulfill({ status: answer.status, contentType: answer.headers.get("content-type") ?? "application/json", body: Buffer.from(await answer.arrayBuffer()) });
  } catch {
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  }
}
const json = (body, status = 200) => (route) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Every box on screen whose corner is not 0, 4 px or a circle: the form allows nothing else. */
const CORNERS = () => {
  const odd = new Map();
  for (const el of document.querySelectorAll("main *")) {
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2 || box.bottom < 0 || box.top > innerHeight) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") continue;
    const r = parseFloat(style.borderTopLeftRadius) || 0;
    const circle = r >= Math.min(box.width, box.height) / 2 - 0.5;
    if (r === 0 || r === 4 || circle) continue;
    const key = `${r}px ${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]?.slice(0, 40)}`;
    odd.set(key, (odd.get(key) ?? 0) + 1);
  }
  return [...odd.entries()].map(([key, n]) => `${key} ×${n}`);
};

for (const size of SIZES) {
  for (const lang of LANGS) {
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.mobile ? 2 : 1,
      isMobile: size.mobile,
      hasTouch: size.mobile,
      locale: lang === "uk" ? "uk-UA" : "en-US",
    });
    await context.route("**/api/**", fromSource);
    await context.route("**/api/solana/holdings*", (route) => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
    await context.route("**/api/auth/solana/session*", json({ signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
    await context.route(`**/api/solana/futures/account?wallet=${OWNER}*`, json(NEW ? { ...NO_ACCOUNT, observedAt: Date.now() } : ACCOUNT));
    await context.route("**/api/solana/futures/account/open", (route) =>
      route.request().method() === "GET"
        ? json({ open: true, costLamports: 8_381_840 })(route)
        : json({ there: false, transaction: UNSIGNED, ticket: "stand", costLamports: 8_381_840 })(route),
    );
    await context.route(`**/api/solana/futures/orders?owner=${OWNER}*`, json({ open: true, maxNotionalUsd: null, builder: true, builderBps: 2 }));
    await context.route(`**/api/solana/futures/collateral?owner=${OWNER}*`, json({ deposit: true, withdraw: true, maxMicro: null, maxDeposit: null, walletUsdc: "250000000" }));
    await context.route(`**/api/solana/futures/ticket?wallet=${OWNER}*`, json(FIGURES));
    await context.route(`**/api/solana/futures/history?wallet=${OWNER}*`, json({ wallet: OWNER, symbol: null, trades: [], realizedPnlUsd: 0, feesUsd: 0, observedAt: Date.now() }));
    // The recorded Review, with the stop the request asked for (the Guard's, or the person's) at the market's tick.
    await context.route("**/api/solana/futures/orders/review", (route) => {
      const asked = JSON.parse(route.request().postData() ?? "{}");
      const slUsd = asked.sl ? Math.round(Number(asked.sl) * SOL_TICK * 1e6) / 1e6 : null;
      return json({ ...REVIEW, slUsd, tpUsd: asked.tp ? Math.round(Number(asked.tp) * SOL_TICK * 1e6) / 1e6 : null })(route);
    });

    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.addInitScript(({ owner, v1 }) => {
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
          "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: v1 ? ["legacy", 0, 1] : ["legacy", 0], signTransaction: () => new Promise(() => {}) },
          "solana:signMessage": { version: "1.0.0", signMessage: () => new Promise(() => {}) },
        },
      };
      window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
    }, { owner: OWNER, v1: MARGIN });

    const name = (state) => path.join(out, `${state}-${size.name}-${lang}.jpg`);
    const shot = async (state) => {
      await page.waitForTimeout(900);
      await page.screenshot({ path: name(state), quality: 86, type: "jpeg" });
      const overflow = await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]);
      const odd = await page.evaluate(CORNERS);
      report.push(`${state}-${size.name}-${lang}: overflow ${overflow.join("×")} px${odd.length ? `; corners off the form: ${odd.join(", ")}` : ""}`);
    };
    const open = async (where) => {
      await page.goto(`${base}${where}?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
      await page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait"), null, { timeout: 60_000 }).catch(() => {});
      await page.waitForSelector(".ryntra-chart canvas", { timeout: 90_000 }).catch(() => {});
      await page.waitForTimeout(5_000);
    };
    const tap = (locator) => (size.mobile ? locator.tap() : locator.click());
    const words = lang === "uk" ? { pick: "Вибрати ринок", connect: "Підключити гаманець", long: "Лонг", details: "Що ви платите" } : { pick: "Choose a market", connect: "Connect a wallet", long: "Long", details: "What you pay" };
    const connect = async () => {
      await tap(page.getByRole("button", { name: words.connect }).last());
      await page.waitForTimeout(800);
      const pick = page.getByRole("button", { name: "Phantom" });
      if (await pick.count()) await tap(pick.first());
      await page.waitForTimeout(4_000);
    };

    if (MARGIN && !size.mobile) {
      await open("/futures/SOL");
      await connect();
      await page.locator('input[inputmode="decimal"]').nth(0).fill("50");
      await page.waitForTimeout(2_500);
      await shot("margin-wallet");
      await tap(page.locator('button[data-side="long"]').last());
      await page.waitForTimeout(2_000);
      await shot("margin-review");
    } else if (MARGIN) {
      await open("/futures/SOL");
      await tap(page.locator('button[data-side="buy"]').first());
      await page.waitForTimeout(1_500);
      await connect();
      await page.locator('[role="dialog"] input[inputmode="decimal"]').first().fill("50").catch(() => {});
      await page.waitForTimeout(2_500);
      await shot("phone-margin-wallet");
      await tap(page.locator('[role="dialog"] button[data-side="long"]').last()).catch(() => {});
      await page.waitForTimeout(2_000);
      await shot("phone-margin-review");
    } else if (NEW && !size.mobile) {
      await open("/futures/SOL");
      await connect();
      await page.locator('input[inputmode="decimal"]').nth(0).fill("50");
      await page.waitForTimeout(2_500);
      await shot("new-wallet");
      await tap(page.locator('button[data-side="long"]').last());
      await page.waitForTimeout(2_000);
      await shot("new-signing");
    } else if (NEW) {
      await open("/futures/SOL");
      await tap(page.locator('button[data-side="buy"]').first());
      await page.waitForTimeout(1_500);
      await connect();
      await page.locator('[role="dialog"] input[inputmode="decimal"]').first().fill("50").catch(() => {});
      await page.waitForTimeout(2_500);
      await shot("phone-new-wallet");
      await tap(page.locator('[role="dialog"] button[data-side="long"]').last()).catch(() => {});
      await page.waitForTimeout(2_000);
      await shot("phone-new-signing");
    } else if (!size.mobile) {
      await open("/futures/SOL");
      await shot("sol");
      await tap(page.locator(`button[aria-label$="${words.pick}"]`));
      await page.waitForTimeout(1_500);
      await shot("picker");
      await page.keyboard.press("Escape");
      await open("/futures/BTC");
      await shot("btc");
      // A market Phoenix does not list opens SOL instead of waiting for ever.
      await open("/futures/NOSUCHMKT");
      report.push(`lost-${size.name}-${lang}: ${new URL(page.url()).pathname}`);
      await open("/futures/SOL");
      await connect();
      await page.locator('input[inputmode="decimal"]').nth(0).fill("50");
      await page.waitForTimeout(2_500);
      await shot("wallet");
      await tap(page.getByRole("button", { name: words.details }));
      await page.waitForTimeout(600);
      await shot("details");
      await tap(page.locator('button[data-side="long"]').last());
      await page.waitForTimeout(2_000);
      await shot("review");
    } else {
      await open("/futures/SOL");
      await shot("phone");
      await tap(page.locator('button[data-side="buy"]').first());
      await page.waitForTimeout(1_500);
      await shot("phone-ticket");
      await connect();
      await page.locator('[role="dialog"] input[inputmode="decimal"]').first().fill("50").catch(() => {});
      await page.waitForTimeout(2_500);
      await shot("phone-wallet");
      await tap(page.locator('[role="dialog"] button[aria-label]').first());
      await page.waitForTimeout(500);
      await tap(page.getByRole("tab", { name: lang === "uk" ? "Позиції" : "Positions" }).first()).catch(() => {});
      await page.waitForTimeout(1_200);
      await shot("phone-positions");
      // A close from a position brings its Review up; let go, a second action brings the sheet up again.
      const sheetOpen = () => page.evaluate(() => !document.querySelector('[role="dialog"][aria-modal="true"]')?.closest("[hidden]"));
      await tap(page.getByRole("button", { name: lang === "uk" ? "Закрити" : "Close", exact: true }).last()).catch(() => {});
      await page.waitForTimeout(1_500);
      const first = await sheetOpen();
      await tap(page.locator('[role="dialog"] button[aria-label]').first());
      await page.waitForTimeout(600);
      await tap(page.getByRole("button", { name: "−50%" }).first()).catch(() => {});
      await page.waitForTimeout(1_500);
      const second = await sheetOpen();
      report.push(`sheet-${size.name}-${lang}: first ${first}, second ${second}`);
      await shot("phone-cut");
    }
    report.push(`${size.name}/${lang}: page errors ${errors.length}${errors.length ? ` — ${errors.slice(0, 3).join(" | ")}` : ""}`);
    await context.close();
  }
}

await browser.close();
writeFileSync(path.join(out, "report.txt"), `${report.join("\n")}\n`);
console.log(report.join("\n"));
