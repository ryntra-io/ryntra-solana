// The wallet that cannot give the private balance's keys, for the eyes, at 1440×900 and 390×844, in
// Ukrainian and English → <out>/*.jpg, with a report of what each screen said:
//   - kit / kit-why: the kit's stand (`/terminal/kit/private`) — the band's one line on another wallet («Turn on private
//     with Backpack») and on the wallet it would name, then its «i» opened;
//   - declined: «Portfolio» in the private mode with a stub wallet of the Wallet Standard that turns the key request down
//     the way its source says a wallet does (`WALLETS.md`) — «Turn on» tapped, the block says the wallet cannot and names
//     one that can;
//   - cancelled: the same with the person's «Cancel» — the line as before, nothing new.
//   node terminal/ui/keys-shots.mjs [out] [baseUrl]
// A stand runs with `NEXT_PUBLIC_RYNTRA_TERMINAL=stand NEXT_PUBLIC_RYNTRA_PRIVATE=devnet` and the relay's Helius devnet
// key. The stub wallet never signs a transaction: the key request is refused before anything is built.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-435");
const base = process.argv[3] ?? "http://localhost:3435";
mkdirSync(out, { recursive: true });

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath: chrome });

const SIZES = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const report = [];

/** A fresh devnet address no one registered: the block offers «Turn on». */
const OWNER = process.env.OWNER ?? "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

/**
 * How the stub wallet answers the key request: `declined` — as the wallet's own source words a request it will not
 * serve; `cancelled` — the person's «Cancel». Both from `WALLETS.md`.
 */
const REFUSALS = {
  declined: { code: -32000, message: "Invalid Input" }, // Phantom's errors page: rejected before any prompt
  cancelled: { code: 4001, message: "User rejected the request." }, // «User Rejected Request»
};

async function open(size, lang, refusal) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 2,
    isMobile: size.mobile,
    hasTouch: size.mobile,
    colorScheme: "dark",
    locale: lang === "uk" ? "uk-UA" : "en-US",
    timezoneId: "Europe/Kyiv",
  });
  await context.addInitScript(
    ({ owner, refusal }) => {
      try {
        if (!sessionStorage.getItem("seeded")) {
          sessionStorage.setItem("seeded", "1");
          localStorage.setItem("ryntra.private.mode.v2", "private");
          if (refusal) localStorage.setItem("ryntra.solana.wallet-hint.v1", "Phantom");
        }
      } catch {
        // A browser that keeps nothing: the page opens public, without a wallet.
      }
      if (!refusal) return;
      const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
      const account = { address: owner, publicKey: new Uint8Array(32), chains: ["solana:devnet", "solana:mainnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
      const wallet = {
        version: "1.0.0",
        name: "Phantom",
        icon,
        chains: ["solana:devnet", "solana:mainnet"],
        accounts: [account],
        features: {
          "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
          "standard:disconnect": { version: "1.0.0", disconnect: async () => undefined },
          "standard:events": { version: "1.0.0", on: () => () => {} },
          "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0, 1], signTransaction: () => new Promise(() => {}) },
          "solana:signMessage": {
            version: "1.0.0",
            signMessage: async () => {
              const error = new Error(refusal.message);
              error.code = refusal.code;
              throw error;
            },
          },
        },
      };
      window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
    },
    { owner: OWNER, refusal },
  );
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return { context, page, errors };
}

async function go(page, address, lang) {
  await page.goto(`${base}${address}${address.includes("?") ? "&" : "?"}lang=${lang}`, { waitUntil: "load", timeout: 300_000 });
  await page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait"), null, { timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(1500);
}

const name = (state, size, lang) => path.join(out, `${state}-${size.name}-${lang}.jpg`);
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

async function shot(page, state, size, lang, errors, said) {
  await page.waitForTimeout(700);
  await page.screenshot({ path: name(state, size, lang), quality: 86, type: "jpeg" });
  report.push(`${state}-${size.name}-${lang}: «${(said ?? "").replace(/\s+/g, " ").trim()}» · sideways ${await sideways(page)} px${errors.length ? ` · errors: ${errors.join(" | ")}` : ""}`);
}

const want = (state) => !ONLY || ONLY.includes(state);

for (const size of SIZES) {
  for (const lang of LANGS) {
    const tap = (locator) => (size.mobile ? locator.tap() : locator.click());

    if (want("kit")) {
      const { context, page, errors } = await open(size, lang, null);
      await go(page, "/terminal/kit/private", lang);
      const line = page.locator("[data-keys-cannot]").first();
      await line.waitFor({ timeout: 120_000 });
      await page.waitForFunction(() => {
        const button = document.querySelector("[data-keys-cannot] [data-info]");
        return button && Object.keys(button).some((key) => key.startsWith("__reactProps"));
      }, null, { timeout: 180_000 });
      await line.evaluate((el) => el.closest("section[aria-label]")?.parentElement?.scrollIntoView({ block: "center" }));
      await shot(page, "kit", size, lang, errors, await page.locator("[data-keys-cannot]").allTextContents().then((t) => t.join(" | ")));
      await tap(line.locator("[data-info]"));
      await page.locator("[data-keys-cannot] [role=note]").first().waitFor({ timeout: 10_000 });
      await shot(page, "kit-why", size, lang, errors, await page.locator("[data-keys-cannot] [role=note]").first().textContent());
      await context.close();
    }

    for (const kind of ["declined", "cancelled"]) {
      if (!want(kind)) continue;
      const { context, page, errors } = await open(size, lang, REFUSALS[kind]);
      await go(page, "/portfolio", lang);
      const block = page.locator(`[aria-label="${lang === "uk" ? "Приватний баланс" : "Private balance"}"]`).first();
      const turnOn = page.getByRole("button", { name: lang === "uk" ? "Увімкнути" : "Turn on", exact: true }).first();
      await turnOn.waitFor({ timeout: 180_000 });
      await page.waitForFunction(() => {
        const button = [...document.querySelectorAll("button")].find((b) => /^(Увімкнути|Turn on)$/.test(b.textContent?.trim() ?? ""));
        return button && Object.keys(button).some((key) => key.startsWith("__reactProps"));
      }, null, { timeout: 180_000 });
      await turnOn.scrollIntoViewIfNeeded();
      await tap(turnOn);
      if (kind === "declined") await page.locator("[data-keys-cannot]").first().waitFor({ timeout: 120_000 });
      else await page.waitForTimeout(6_000);
      const target = (await block.count()) ? block : page.locator("main");
      await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await shot(page, kind, size, lang, errors, await target.textContent());
      if (kind === "declined") {
        await tap(page.locator("[data-keys-cannot] [data-info]").first());
        await page.locator("[data-keys-cannot] [role=note]").first().waitFor({ timeout: 10_000 });
        await shot(page, `${kind}-why`, size, lang, errors, await page.locator("[data-keys-cannot] [role=note]").first().textContent());
      }
      await context.close();
    }
  }
}

writeFileSync(path.join(out, `report${ONLY ? `-${ONLY.join("-")}` : ""}.txt`), `${report.join("\n")}\n`);
console.log(report.join("\n"));
await browser.close();
