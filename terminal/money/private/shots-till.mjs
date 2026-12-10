// At 1440×900 and 390×844, in English and
// Ukrainian → <out>/<state>-<size>-<lang>.jpg and <out>/report.txt.
//   node terminal/money/private/shots-till.mjs [out] [baseUrl]
// The stand of `shots.mjs` (`NEXT_PUBLIC_RYNTRA_TERMINAL=stand`, `NEXT_PUBLIC_RYNTRA_CITY_MONEY=open`,
// `NEXT_PUBLIC_RYNTRA_PRIVATE=devnet`), with a fee setting for the fee line (`RYNTRA_PRIVATE_FEE_BPS=20`,
// `RYNTRA_PRIVATE_FEE_TO=<any address>`). Its stand SDK and wallet: nothing reaches a network, nothing is signed.
// The payer's mark needs the payer's signed message and the chain's read; the stand seals one in its place, through the
// page's own invoice store (dev server only), so the refund can be pressed.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-506");
const base = process.argv[3] ?? "http://localhost:3341";
if (/mainnet/i.test(base)) process.exit(3);
mkdirSync(out, { recursive: true });

const OWNER = "4EotVUjoPNgsBtTd82vAZMiey6Uw9uQgX4fVgkgxzFmS";
const PAYER = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
// The fee setting's address (`RYNTRA_PRIVATE_FEE_TO` of the stand): its private balance on, so the fee line shows.
const FEE_TO = process.env.RYNTRA_PRIVATE_FEE_TO ?? "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const SOL = "So11111111111111111111111111111111111111112";

const chrome = process.env.PRESS_CHROME;
const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});
const SIZES = [
  { name: "desk", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "en,uk").split(",");
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const report = [];

/* The stand SDK: the names the private balance and the invoices call, answering from `window.__stand`. */
const STAND_SDK = `
const stand = () => (window.__stand ??= JSON.parse(sessionStorage.getItem("__stand") || 'null') ?? { registered: [], held: "0", inbound: [], slot: 1000, proveMs: 0, sent: 0 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = (n) => crypto.getRandomValues(new Uint8Array(n));
export const SOL_MINT = "11111111111111111111111111111111";
export const SDK_VERSION = "stand";
export async function initializePoseidon() {}
export const SignedTeePolicy = { forNetwork: () => ({}) };
export const ViewingKey = { generate: () => ({ secretBytes: () => bytes(32), destroy() {} }), fromBytes: (b) => ({ publicKey: () => b }) };
export const NullifierKey = { fromSecret: (b) => ({ publicKey: () => b }) };
export const ShieldedPublicKey = { fromEd25519: (b) => b };
export const ShieldedAddress = { fromPublicKeys: () => ({}) };
// One pair of stand public keys for every address: a registered address's record holds the very keys the wallet's
// signature gives, so the page reads it as «mine».
const PUBLIC = () => ({ nullifierPublicKey: new Uint8Array(32).fill(1), viewingPublicKey: new Uint8Array(32).fill(2) });
const standKeys = () => ({ address: PUBLIC, destroy() {} });
export const LocalKeys = { fromKeys: standKeys, fromKeypair: standKeys, fromDerivationSeed: standKeys };
export function ed25519DerivationMessage(address) { return new Uint8Array([...new TextEncoder().encode("stand keys "), ...address]); }
export function getAddressEncoder() { return { encode: (a) => new TextEncoder().encode(a) }; }
export class Wallet { constructor(o) { this.o = o; } }
export async function syncWallet() { await wait(250); }
export function getPrivateTokenBalances() { const h = BigInt(stand().held); return h > 0n ? [{ mint: SOL_MINT, amount: h }] : []; }
export function getPrivateTransactions() {
  return stand().inbound.map((p, i) => ({ id: { signature: p.signature, slot: BigInt(p.slot), index: 0n }, kind: "privateTransfer", direction: "inbound", status: "confirmed", asset: SOL_MINT, amount: BigInt(p.amount) }));
}
export async function buildRegistrationTransaction({ owner }) { if (!stand().registered.includes(owner)) stand().registered.push(owner); return undefined; }
const tx = () => ({ messageBytes: new Uint8Array(16) });
export async function buildDepositTransaction() { await wait(stand().proveMs); return tx(); }
export async function buildTransferTransaction() { await wait(stand().proveMs); return tx(); }
export async function buildMultiTransferTransaction() { await wait(stand().proveMs); return tx(); }
export async function buildWithdrawalTransaction() { await wait(stand().proveMs); return tx(); }
export async function partiallySignTransactionWithSigners(_s, t) { return t; }
export function getTransactionEncoder() { return { encode: () => new Uint8Array(80) }; }
export function getTransactionDecoder() { return { decode: () => tx() }; }
export function getSignatureFromTransaction() { return "Stand" + String(++stand().sent).padStart(4, "0") + "SignatureNothingWasSentToAnyNetwork"; }
export async function createSprClient() {
  return {
    proofService: {},
    solanaRpc: {
      getSlot: () => ({ send: async () => BigInt(stand().slot) }),
      sendTransaction: () => ({ send: async () => "stand" }),
      getLatestBlockhash: () => ({ send: async () => ({ value: {} }) }),
    },
    getUserRecords: async (list) => ({ records: list.map((a) => (stand().registered.includes(a) ? PUBLIC() : null)) }),
    getBalance: async () => 2000000000n,
    confirmTransaction: async () => BigInt(stand().slot + 1),
  };
}
`;

/** The stand wallet: connects on `solana:devnet`, declares versions legacy, 0 and 1; signs by echo or refuses. */
function standWallet({ address }) {
  const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
  const account = { address, publicKey: new Uint8Array(32), chains: ["solana:devnet"], features: ["solana:signTransaction", "solana:signMessage"], label: "Phantom" };
  const wallet = {
    version: "1.0.0",
    name: "Phantom",
    icon,
    chains: ["solana:devnet"],
    accounts: [],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ((wallet.accounts = [account]), { accounts: [account] }) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => void (wallet.accounts = []) },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0, 1],
        signTransaction: async (input) => {
          if (window.__refuse) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          return [{ signedTransaction: input.transaction }];
        },
      },
      // The private balance's keys come from two signatures over one key request, which must match: the stand signs by
      // a digest of the message, the same bytes every time.
      "solana:signMessage": { version: "1.0.0", signMessage: async (...inputs) => Promise.all(inputs.map(async (input) => ({ signedMessage: input.message, signature: new Uint8Array(await crypto.subtle.digest("SHA-512", input.message)) }))) },
    },
  };
  window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
}

const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function contextFor(size, lang, address) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 2, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === "uk" ? "uk-UA" : "en-US", timezoneId: "Europe/Kyiv" });
  await context.route("**/api/**", (route) => json(route, {}, 503));
  await context.route("**/api/icon/**", (route) => {
    const mint = new URL(route.request().url()).pathname.split("/").pop();
    if (mint === SOL) return route.fulfill({ path: "public/site/universe/SOL.png", contentType: "image/png" });
    return route.fulfill({ status: 404, body: "" });
  });
  // The rules before money, as the server's gate answers them for addresses on no list.
  await context.route("**/api/v1/privacy/gate", (route) => {
    const { addresses = [] } = JSON.parse(route.request().postData() || "{}");
    return json(route, { paused: false, cap: null, marks: Object.fromEntries(addresses.map((a) => [a, "clear"])) });
  });
  await context.route("**/api/v1/privacy/gate/tally", (route) => json(route, {}));
  await context.route("**/api/solana/activity", (route) => json(route, { data: { actions: [], complete: true } }));
  await context.route("**/privacy/spr-0.9.0-alpha.mjs", (route) => route.fulfill({ status: 200, contentType: "text/javascript", body: STAND_SDK }));
  if (address) await context.addInitScript(standWallet, { address });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("ryntra.private.mode.v1", JSON.stringify({ ever: true, by: { invoices: "private" } }));
    } catch {}
  });
  return context;
}

async function settle(page) {
  await page.waitForFunction(() => document.fonts.status === "loaded" && !document.documentElement.classList.contains("city-lang-wait"), null, { timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(1200);
}

const FORM = new Set(["square", "cut", "r4", "pill"]);
function measure() {
  const boxes = [];
  const clear = /rgba\(0, 0, 0, 0\)|transparent/;
  for (const el of document.querySelectorAll("main *")) {
    const r = el.getBoundingClientRect();
    if (r.width < 44 || r.height < 22) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const framed = ["Top", "Right", "Bottom", "Left"].filter((s) => parseFloat(cs[`border${s}Width`]) > 0 && !clear.test(cs[`border${s}Color`])).length >= 3;
    const filled = !clear.test(cs.backgroundColor) || cs.backgroundImage !== "none";
    if (!framed && !filled) continue;
    const px = parseFloat(cs.borderTopLeftRadius) || 0;
    const cut = cs.clipPath && cs.clipPath !== "none";
    boxes.push(cut ? "cut" : px === 0 ? "square" : px >= Math.min(r.width, r.height) / 2 - 0.5 ? "pill" : `r${Math.round(px)}`);
  }
  return boxes;
}

async function shot(page, name, size, lang) {
  if (ONLY && !ONLY.has(name)) return;
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(out, `${name}-${size.name}-${lang}.jpg`), quality: 84, type: "jpeg" });
  const shapes = await page.evaluate(measure);
  const tally = {};
  for (const shape of shapes) tally[shape] = (tally[shape] ?? 0) + 1;
  const odd = shapes.filter((shape) => !FORM.has(shape));
  const ambers = await page.evaluate(() => [...document.querySelectorAll("main button, main a")].filter((el) => el.offsetParent !== null && !["none", ""].includes(getComputedStyle(el).clipPath)).map((el) => el.textContent.trim()));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  report.push(`${size.name}/${lang} ${name}: corners ${JSON.stringify(tally)}${odd.length ? ` ODD ${odd.join(",")}` : ""}; amber ${JSON.stringify(ambers)}; overflow ${overflow}px`);
}

const T = {
  en: { turnOn: "Turn on private balance", newInvoice: "New invoice", addItem: "Add item", item: "Item", qty: "Qty", price: "Price", forWhat: "Table 4", create: "Create link", done: "Done", check: "Check payments", link: "Link", qrPay: "Solana Pay", lines: [["Flat white", "2", "0.02"], ["Croissant", "1", "0.015"]] },
  uk: { turnOn: "Увімкнути приватний баланс", newInvoice: "Новий рахунок", addItem: "Додати позицію", item: "Позиція", qty: "К-сть", price: "Ціна", forWhat: "Столик 4", create: "Створити посилання", done: "Готово", check: "Перевірити оплати", link: "Посилання", qrPay: "Solana Pay", lines: [["Флет вайт", "2", "0,02"], ["Круасан", "1", "0,015"]] },
};

/** Seals the newest kept invoice as paid by the stand payer's mark — through the page's own store module (webpack dev). */
async function sealPaid(page, owner, payer) {
  return page.evaluate(async ({ owner, payer }) => {
    let req;
    window.webpackChunk_N_E.push([[Symbol("stand")], {}, (r) => (req = r)]);
    const id = Object.keys(req.m).find((key) => /lib\/privacy\/invoices\/store\.client\.ts$/.test(key));
    const store = req(id);
    const all = await store.keptInvoices(owner);
    const newest = [...all].sort((a, b) => b.invoice.createdAt - a.invoice.createdAt)[0];
    window.__stand.inbound.push({ signature: "StandPaymentTill", slot: 1001, amount: newest.invoice.amount.toString() });
    const sealed = await store.markPaid(owner, newest.invoice.id, { signature: "StandPaymentTill", slot: 1001n, key: "StandPaymentTill:0", by: "mark", payer });
    sessionStorage.setItem("__stand", JSON.stringify(window.__stand));
    return sealed;
  }, { owner, payer });
}

/** A new visit holds no keys: the private balance opens with the wallet's signature, as the person's «Open» does. */
async function openBalance(page) {
  await page.waitForFunction(() => {
    let req;
    window.webpackChunk_N_E.push([[Symbol("look")], {}, (r) => (req = r)]);
    return Object.keys(req.c).some((key) => /lib\/privacy\/usePrivate\.ts$/.test(key));
  }, null, { timeout: 60_000 });
  await page.evaluate(async () => {
    let req;
    window.webpackChunk_N_E.push([[Symbol("open")], {}, (r) => (req = r)]);
    const id = Object.keys(req.c).find((key) => /lib\/privacy\/usePrivate\.ts$/.test(key));
    const store = req(id).usePrivate;
    for (let i = 0; i < 40 && store.getState().phase === "loading"; i += 1) await new Promise((r) => setTimeout(r, 250));
    if (store.getState().phase !== "ready") await store.getState().unlock();
  });
}

for (const size of SIZES) {
  for (const lang of LANGS) {
    const t = T[lang];
    const tap = (locator) => (size.mobile ? locator.tap() : locator.click());
    const errors = [];

    /* ── the seller: the till, the made invoice and its QR, the paid invoice, the refund ── */
    const seller = await contextFor(size, lang, OWNER);
    const page = await seller.newPage();
    page.on("pageerror", (error) => errors.push(String(error)));
    if (process.env.DEBUG) page.on("console", (m) => console.log("console:", m.type(), m.text().slice(0, 300)));
    if (process.env.DEBUG) page.on("request", (r) => /api|privacy/.test(r.url()) && console.log("req:", r.method(), r.url().slice(0, 160)));
    await page.goto(`${base}/money?lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 180_000 }).catch(() => {});
    await page.evaluate(({ payer, feeTo }) => {
      localStorage.setItem("ryntra.solana.wallet-hint.v1", "Phantom");
      sessionStorage.setItem("__stand", JSON.stringify({ registered: [payer, feeTo], held: "2000000000", inbound: [], slot: 1000, proveMs: 900, sent: 0 }));
    }, { payer: PAYER, feeTo: FEE_TO });
    await page.goto(`${base}/money?tab=invoices&lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 180_000 });
    await page.waitForSelector("main h1", { timeout: 120_000 });
    await settle(page);
    await page.waitForTimeout(2000);
    await tap(page.getByRole("button", { name: t.turnOn }));
    await page.getByRole("button", { name: t.newInvoice }).waitFor({ timeout: 30_000 }).catch(async (error) => {
      await page.screenshot({ path: path.join(out, `stuck-${size.name}-${lang}.jpg`), type: "jpeg" });
      console.log(errors, await page.evaluate(() => {
        let req;
        window.webpackChunk_N_E.push([[Symbol("dbg")], {}, (r) => (req = r)]);
        const id = Object.keys(req.m).find((key) => /lib\/privacy\/usePrivate\.ts$/.test(key));
        const st = req(id).usePrivate.getState();
        return JSON.stringify({ failure: st.failure, busy: st.busy, owner: st.owner, wallet: st.wallet, record: st.record, inTab: st.inTab, cannot: st.cannot }, (k, v) => (typeof v === "bigint" ? String(v) : v));
      }));
      throw error;
    });
    await tap(page.getByRole("button", { name: t.newInvoice }));
    for (const [index, [name, qty, price]] of t.lines.entries()) {
      await tap(page.getByRole("button", { name: t.addItem }));
      const row = page.locator("[data-till-row]").nth(index);
      await row.getByLabel(t.item, { exact: true }).fill(name);
      await row.getByLabel(t.qty, { exact: true }).fill(qty);
      await row.getByLabel(t.price, { exact: true }).fill(price);
    }
    await page.locator("main input:not([inputmode]):not([data-till-row] input)").last().fill(t.forWhat).catch(() => {});
    await shot(page, "till", size, lang);
    await tap(page.getByRole("button", { name: t.create }));
    await page.locator("[data-private-invoice-made]").waitFor({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await shot(page, "made-qr", size, lang);
    // The Solana Pay QR, second: its line under it says what such a payment shows as.
    await tap(page.getByRole("button", { name: t.qrPay, exact: true }));
    await page.locator("[data-qr-pay-note]").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await shot(page, "made-pay", size, lang);
    const link = await page.locator("[data-private-invoice-made] a").first().getAttribute("href");
    await tap(page.getByRole("button", { name: t.done }));
    console.log(size.name, lang, "sealed", await sealPaid(page, OWNER, PAYER));
    // The page reads its kept invoices when it opens: once more, as the seller's next visit would.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("main h1", { timeout: 120_000 });
    await settle(page);
    await page.locator("[data-private-invoice='paid']").waitFor({ timeout: 60_000 });
    await openBalance(page);
    await page.locator("[data-private-invoice='paid'] button[aria-label]").first().waitFor({ timeout: 30_000 }).catch(async (error) => {
      await page.screenshot({ path: path.join(out, `stuck-paid-${size.name}-${lang}.jpg`), type: "jpeg" });
      throw error;
    });
    await page.locator("[data-private-invoice='paid']").scrollIntoViewIfNeeded();
    await shot(page, "paid", size, lang);
    await tap(page.locator("[data-private-invoice='paid'] button[aria-label]").filter({ hasText: lang === "uk" ? "Повернути" : "Refund" }));
    await page.waitForTimeout(500);
    await shot(page, "refunding", size, lang);
    await page.locator("[data-private-invoice='paid']").filter({ hasText: lang === "uk" ? "Повернено" : "Refunded" }).waitFor({ timeout: 30_000 }).catch(async (error) => {
      console.log(await page.evaluate(() => {
        let req;
        window.webpackChunk_N_E.push([[Symbol("dbg")], {}, (r) => (req = r)]);
        const id = Object.keys(req.c).find((key) => /lib\/privacy\/usePrivate\.ts$/.test(key));
        const st = req(id).usePrivate.getState();
        return JSON.stringify({ failure: st.failure, phase: st.phase, last: st.last, held: st.held }, (k, v) => (typeof v === "bigint" ? String(v) : v));
      }));
      throw error;
    });
    await shot(page, "refunded", size, lang);

    /* ── «Send privately» with Ryntra's fee line ── */
    await page.goto(`${base}/money?tab=send&lang=${lang}`, { waitUntil: "domcontentloaded", timeout: 180_000 });
    await page.waitForSelector("main h1", { timeout: 120_000 });
    await settle(page);
    // The private balance opens with one signature: the person's «Open».
    const opened = page.locator("main label input").first();
    const open = page.getByRole("button", { name: lang === "uk" ? "Відкрити" : "Open", exact: true });
    await opened.or(open).first().waitFor({ timeout: 60_000 });
    if (await open.isVisible()) await tap(open);
    await opened.waitFor({ timeout: 60_000 }).catch(async (error) => {
      await page.screenshot({ path: path.join(out, `stuck-send-${size.name}-${lang}.jpg`), type: "jpeg" });
      throw error;
    });
    await page.locator("main label input").first().fill(PAYER);
    await page.getByLabel(lang === "uk" ? "Сума" : "Amount").first().fill(lang === "uk" ? "0,5" : "0.5").catch(() => {});
    await page.locator("[data-send-fee]").waitFor({ timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(800);
    await shot(page, "send-fee", size, lang);
    await seller.close();

    /* ── the payer's page: the lines under the sum ── */
    const payerContext = await contextFor(size, lang, null);
    const payer = await payerContext.newPage();
    payer.on("pageerror", (error) => errors.push(String(error)));
    await payer.goto(`${base}/private/pay?lang=${lang}${new URL(link).hash}`, { waitUntil: "domcontentloaded" });
    await payer.waitForSelector("[data-screen='private-pay']", { timeout: 120_000 });
    await settle(payer);
    await shot(payer, "payer", size, lang);
    await payerContext.close();
    if (errors.length) report.push(`${size.name}/${lang} page errors: ${errors.slice(0, 3).join(" | ")}`);
  }
}

await browser.close();
writeFileSync(path.join(out, "report.txt"), `${report.join("\n")}\n`);
console.log(report.join("\n"));
