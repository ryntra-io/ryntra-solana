// Every screen of the private mode for the eyes, live on the test network: the page itself, Ryntra's relay
// and Helius devnet, at 1440×900, 820×1180 and 390×844 → <out>/<n>-<screen>-<size>-<lang>.jpg, errors.txt, report.txt.
//   node terminal/money/private/live-shots.mjs [out] [baseUrl]
// A stand with NEXT_PUBLIC_RYNTRA_TERMINAL=stand, NEXT_PUBLIC_RYNTRA_CITY_MONEY=open, NEXT_PUBLIC_RYNTRA_PRIVATE=devnet
// and HELIUS_DEVNET_API_KEY in the server's environment. PATH_DIR — the folder of `scripts/privacy/devnet-path.mjs`:
// its person (P) and friend (F) already have a private balance turned on with keys from their wallet's signature, and
// the stub wallet here signs with those same keys, so the balance opens with one signature. SIZES=desk,tablet,phone,
// LANGS=uk,en. Nothing here signs a transaction: it opens screens and fills forms up to the wallet's button.
//
// Each shot reports, besides the picture: horizontal overflow, small text (below 12 px) on screen, and words a person
// should never read (technical terms) — the eyes pass's three checks in numbers.
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

globalThis.isSecureContext = true;
const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const out = path.resolve(process.argv[2] ?? "docs/shots/city-394");
const base = process.argv[3] ?? "http://localhost:3394";
if (/mainnet/i.test(base)) process.exit(3);
const dir = process.env.PATH_DIR;
if (!dir) {
  console.error("PATH_DIR — the folder of scripts/privacy/devnet-path.mjs with person.json and friend.json.");
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const sdk = await import(pathToFileURL(path.join(ROOT, "public/privacy/spr-0.9.0-alpha.mjs")).href);
const { makeInvoice } = await import(pathToFileURL(path.join(ROOT, "lib/privacy/invoices/model.ts")).href);
const { encodeInvoice } = await import(pathToFileURL(path.join(ROOT, "lib/privacy/invoices/code.ts")).href);
const keyOf = async (name) => sdk.createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(JSON.parse(readFileSync(path.join(dir, `${name}.json`), "utf8")).slice(0, 32)));
const person = await keyOf("person");
const friend = await keyOf("friend");
// A second payee with a private balance, when the pass made one — two people in one private transfer.
const r1 = existsSync(path.join(dir, "r1.json")) ? await keyOf("r1") : null;

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome });
const SIZES = [
  { name: "desk", width: 1440, height: 900, mobile: false },
  { name: "tablet", width: 820, height: 1180, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk").split(",");
const errors = [];
const report = [];

/** Technical words a person should never read on these screens (the clean-interface rule). */
const TECH = /\b(SDK|API|RPC|relay|devnet|mainnet|indexer|prover|nullifier|UTXO|enclave|v1|undefined|null|NaN|Error:|TRANSACTION_|WALLET_|CLIENT_)\b|ретранслятор|індексатор|прувер/;

async function contextFor(signer, size, lang) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === "uk" ? "uk-UA" : "en-US", timezoneId: "Europe/Kyiv" });
  await context.addInitScript((l) => {
    try {
      localStorage.setItem("ryntra-lang", l);
      localStorage.setItem("ryntra.city.lang", l);
      localStorage.setItem("ryntra.solana.wallet-hint.v1", "Backpack");
      // The person turned private on once: every screen opens private, as after their first time.
      localStorage.setItem("ryntra.private.mode.v1", JSON.stringify({ ever: true, by: {} }));
    } catch {}
  }, lang);
  await context.exposeFunction("__standSignMessage", async (b64) => {
    const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
    const [signatures] = await signer.signMessages([{ content: bytes, signatures: {} }]);
    return Buffer.from(signatures[signer.address]).toString("base64");
  });
  await context.addInitScript(({ address }) => {
    const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
    const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
    const account = { address, publicKey: new Uint8Array(32), chains: ["solana:mainnet", "solana:devnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Test" };
    const wallet = {
      version: "1.0.0",
      name: "Backpack",
      icon,
      chains: ["solana:mainnet", "solana:devnet"],
      accounts: [],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ((wallet.accounts = [account]), { accounts: [account] }) },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => void (wallet.accounts = []) },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        // Nothing is signed in this pass: a transaction asked for is refused, so a stray press moves nothing.
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0, 1], signTransaction: async () => Promise.reject(new Error("User rejected the request.")) },
        "solana:signMessage": {
          version: "1.0.0",
          signMessage: async (...inputs) => Promise.all(inputs.map(async ({ message }) => ({ signedMessage: message, signature: unb64(await window.__standSignMessage(b64(message))) }))),
        },
      },
    };
    window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
  }, { address: signer.address });
  // The wallet's open money is not this pass: Portfolio's own read answers at once with one SOL row, so the private
  // balance beside it — live on the test network — is what the shot is about.
  await context.route("**/api/v1/portfolio?*", (route) => {
    const at = new Date().toISOString();
    const owner = new URL(route.request().url()).searchParams.get("owner") ?? signer.address;
    const sol = { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", decimals: 9, amountRaw: "80000000", usd: 11.2, role: "held" };
    const refs = { program: "11111111111111111111111111111111", pool: null, position: null, nftMint: null, market: null, account: null };
    const row = { id: "wallet:sol", protocol: "wallet", kind: "coin", label: "SOL", platform: null, state: "read", origin: "chain", earned: null, inRange: null, value: { usd: 11.2, sol: 0.08 }, tokens: [sol], exit: { oneStep: true, how: "swap", reason: null, partBps: 10_000, untilEpoch: null, untilTime: null }, refs, readAt: at };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ network: "solana:mainnet", owner, at, solUsd: 140, totals: { usd: 11.2, sol: 0.08, earnedUsd: 0, projectedUsd: 0, complete: true }, positions: [row], sources: [{ source: "wallet", state: "read", reason: null, readAt: at, positions: 1 }] }) });
  });
  for (const pattern of ["**/api/v1/portfolio/exit?*", "**/api/liquidity/positions?*", "**/api/v1/wallet/clean?*", "**/api/v1/wallet/clean/back?*"]) await context.route(pattern, (route) => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await context.route("**/api/auth/solana/session*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ signedIn: false, walletAddress: null, proof: null, at: Date.now() }) }));
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`${size.name} ${page.url()}: ${String(error).slice(0, 1500)}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource|503|404|401|429/.test(message.text())) errors.push(`${size.name} ${page.url()}: ${message.text().slice(0, 1500)}`);
  });
  return { context, page };
}

async function open(page, who, url) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const answer = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400_000 }).catch(() => null);
    if (answer && answer.status() < 500) {
      await page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait"), null, { timeout: 60_000 }).catch(() => {});
      // Hydrated: the heading is in the page's language and the returning wallet is back in the header (a dev stand
      // takes 10–20 s to get there; a screen shot before it shows the server's English and «Connect wallet»).
      const uk = new URL(url).searchParams.get("lang") === "uk";
      await page
        .waitForFunction(
          ([wantUk, short]) => {
            const h = document.querySelector("main h1, h1")?.textContent ?? "";
            const langOk = !wantUk || /[А-Яа-яІіЇїЄєҐґ]/.test(h);
            return langOk && (!short || document.body.textContent.includes(short));
          },
          [uk, who ? who.slice(0, 4) : null],
          { timeout: 120_000 },
        )
        .catch(() => console.log(`  (not hydrated with the wallet in 120 s: ${url})`));
      await page.waitForTimeout(3500);
      return;
    }
    await page.waitForTimeout(10_000);
  }
  throw new Error(`${url}: the stand kept failing`);
}

/** The screen has finished reading: nothing busy, no «reading» line, no skeleton left (up to a minute). */
async function settled(page) {
  await page
    .waitForFunction(() => !document.querySelector("main [aria-busy=\"true\"]") && !/Читаємо|Reading/.test(document.querySelector("main")?.innerText ?? ""), null, { timeout: 90_000 })
    .catch(() => undefined);
}

async function shot(page, name, size, lang, opts = {}) {
  await settled(page);
  await page.waitForTimeout(opts.wait ?? 800);
  const file = path.join(out, `${name}-${size.name}-${lang}.jpg`);
  await page.screenshot({ path: file, type: "jpeg", quality: 80, fullPage: opts.full ?? true });
  const facts = await page.evaluate((techSource) => {
    const tech = new RegExp(techSource);
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const small = new Set();
    const words = new Set();
    for (const el of document.querySelectorAll("main *")) {
      if (!(el instanceof HTMLElement) || el.offsetParent === null) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ").trim();
      if (!own) continue;
      if (el.closest("details:not([open])")) continue;
      const px = parseFloat(getComputedStyle(el).fontSize);
      if (px < 12) small.add(`${own.slice(0, 40)} (${px}px)`);
      const hit = own.match(tech);
      if (hit) words.add(`${hit[0]} ← «${own.slice(0, 60)}»`);
    }
    return { overflow, small: [...small].slice(0, 6), words: [...words].slice(0, 6) };
  }, TECH.source);
  report.push(`${path.basename(file)}: overflow ${facts.overflow}px${facts.small.length ? `; small: ${facts.small.join(" | ")}` : ""}${facts.words.length ? `; TECH: ${facts.words.join(" | ")}` : ""}`);
  console.log(`  ${path.basename(file)}${facts.overflow > 0 ? ` OVERFLOW ${facts.overflow}` : ""}${facts.words.length ? " TECH" : ""}`);
}

const click = async (page, size, locator) => (size.mobile ? locator.tap() : locator.click());
const named = (page, re) => page.getByRole("button", { name: re }).first();

/** The private balance opens with the wallet's one signature, if it asks for it. */
async function openBalance(page, size) {
  await settled(page);
  const openButton = named(page, /^(Відкрити|Open)$/);
  if (await openButton.isVisible().catch(() => false)) {
    await click(page, size, openButton);
    await page.waitForFunction(() => !/Підпиши запит|Sign the key request|Читаємо приватний|Reading the private/.test(document.body.innerText), null, { timeout: 180_000 }).catch(() => {});
    await page.waitForTimeout(3000);
  }
}

/** SCREENS=portfolio,send,invoices,payouts,swap,check,pay narrows a run. */
const want = (name) => !process.env.SCREENS || process.env.SCREENS.split(",").includes(name);

const invoice = makeInvoice({ to: person.address, mint: "11111111111111111111111111111111", typed: "0.0025", forWhat: "Логотип, листопад", expiry: "7d" }, Date.now(), crypto.getRandomValues(new Uint8Array(8)));
const payFragment = await encodeInvoice(invoice);

for (const size of SIZES) {
  for (const lang of LANGS) {
    console.log(`${size.name} ${lang}`);
    const { context, page } = await contextFor(person, size, lang);
    const who = person.address;
    try {
      if (want("portfolio")) {
        await open(page, who, `${base}/portfolio?lang=${lang}`);
        await shot(page, "1-portfolio-locked", size, lang);
        await openBalance(page, size);
        await shot(page, "2-portfolio-open", size, lang);
      }

      if (want("send")) {
        await open(page, who, `${base}/money?tab=send&lang=${lang}`);
        await openBalance(page, size);
        await shot(page, "3-money-send", size, lang);
      }

      if (want("invoices")) {
      await open(page, who, `${base}/money?tab=invoices&lang=${lang}`);
      await openBalance(page, size);
      await shot(page, "4-money-invoices", size, lang);
      const fresh = named(page, /^(Новий рахунок|New invoice)$/);
      if (await fresh.isVisible().catch(() => false)) {
        await click(page, size, fresh);
        await page.waitForTimeout(1200);
        await shot(page, "5-invoice-new", size, lang);
        await page.keyboard.press("Escape").catch(() => {});
      }
      const reportButton = named(page, /^(Звіт за період|Report for a period|Report)$/);
      if (await reportButton.isVisible().catch(() => false)) {
        await click(page, size, reportButton);
        await page.waitForTimeout(1500);
        await shot(page, "6-report", size, lang);
        await page.keyboard.press("Escape").catch(() => {});
      }
      await open(page, who, `${base}/money?tab=invoices&lang=${lang}`);
      const access = named(page, /^(Доступ бухгалтеру|Accountant access)$/);
      if (await access.isVisible().catch(() => false)) {
        await click(page, size, access);
        await page.waitForTimeout(1500);
        await shot(page, "7-access", size, lang);
      }
      }

      if (want("payouts")) {
      await open(page, who, `${base}/money?tab=payouts&lang=${lang}`);
      await settled(page);
      // Before the balance is opened in this tab: the screen asks for the one signature that opens it.
      await shot(page, "8a-payouts-locked", size, lang);
      await openBalance(page, size);
      await shot(page, "8-payouts", size, lang);
      const list = page.locator("main textarea").first();
      if (await list.isVisible().catch(() => false)) {
        await list.fill(`Оля ${friend.address} 0.002 SOL дизайн\n${r1 ? `Марко ${r1.address} 0.003 SOL код\n` : ""}NewPerson 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin 0.004 SOL огляд`);
        await page.waitForTimeout(6000);
        const add = named(page, /^(Додати до списку|Add to the list)$/);
        if (await add.isVisible().catch(() => false)) {
          await click(page, size, add);
          await page.waitForTimeout(8000);
        }
        // The line before the signature (fee and signatures) shows once the ring has read every recipient.
        await page.waitForFunction(() => !/Перевіряємо список|Checking the list/.test(document.querySelector("main")?.innerText ?? ""), null, { timeout: 90_000 }).catch(() => undefined);
        await shot(page, "9-payouts-filled", size, lang);
        // On a phone the whole-page picture puts the fixed bottom bar over the line before the signature: the view
        // as a person scrolls to «Pay out».
        if (size.mobile) {
          await named(page, /^(Виплатити|Pay out)$/).scrollIntoViewIfNeeded().catch(() => undefined);
          await page.evaluate(() => window.scrollBy(0, 160));
          await page.waitForTimeout(400);
          await shot(page, "9b-payouts-sign", size, lang, { full: false });
        }
      }
      }

      if (want("swap")) {
        await open(page, who, `${base}/swap?lang=${lang}`);
        await shot(page, "10-swap-private", size, lang, { full: false });
      }
      if (want("check")) {
        await open(page, who, `${base}/private/check?lang=${lang}`);
        await shot(page, "11-wallet-check", size, lang);
      }
    } catch (error) {
      errors.push(`${size.name}/${lang} person: ${String(error).slice(0, 300)}`);
      console.log(`  ✗ ${String(error).slice(0, 200)}`);
    }
    await context.close();

    // The payer: F opens P's invoice link — F has a private balance, so the private way is offered.
    if (!want("pay")) continue;
    const payer = await contextFor(friend, size, lang);
    try {
      await open(payer.page, friend.address, `${base}/private/pay?lang=${lang}#${payFragment}`);
      await payer.page.waitForTimeout(4000);
      await shot(payer.page, "12-pay-page", size, lang);
      // A payer with a private balance not opened in this tab: one signature opens it, and the private way with it.
      const openToPay = named(payer.page, /^(Відкрити приватний баланс|Open private balance)$/);
      if (await openToPay.isVisible().catch(() => false)) {
        await click(payer.page, size, openToPay);
        await payer.page.waitForFunction(() => document.querySelector("[data-pay-way]")?.getAttribute("data-pay-way") === "private", null, { timeout: 180_000 }).catch(() => {});
        await shot(payer.page, "13-pay-private", size, lang);
      }
    } catch (error) {
      errors.push(`${size.name}/${lang} payer: ${String(error).slice(0, 300)}`);
    }
    await payer.context.close();
  }
}

await browser.close();
writeFileSync(path.join(out, "errors.txt"), errors.join("\n") || "none");
writeFileSync(path.join(out, "report.txt"), report.join("\n"));
console.log(errors.length ? `page errors: ${errors.length} (errors.txt)` : "no page errors");
