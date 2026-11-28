// «Business and projects privately» for the eyes — desk 1440×900 and phone 390×844, Ukrainian and English:
//   1-names   «Money → Payouts» with a file of a team: a `.skr` name, a contact's name, an address, a `.sol` name and a
//             look-alike of the contact's address — each line says what it is;
//   2-ready   the `.sol` line removed, the look-alike said to be the one: the sum, «Others see», one amber «Pay out»;
//   3-paid    (PAY=1, once) paid on devnet through the form, «Monthly» pressed — «Monthly · next on …» and the row beside;
//   4-receipt one payment's receipt page (`/private/receipt#r=…`) — needs no network at all.
//
//   PATH_DIR=<the devnet-business.mjs folder> node terminal/money/payouts/business-shots.mjs [out] [baseUrl]
//   ONLY=receipt node terminal/money/payouts/business-shots.mjs [out] [baseUrl]      # the receipt page alone
//
// A stand with NEXT_PUBLIC_RYNTRA_TERMINAL=stand, NEXT_PUBLIC_RYNTRA_PRIVATE=devnet, NEXT_PUBLIC_RYNTRA_CONTACTS=on and
// HELIUS_DEVNET_API_KEY (the relay). The wallet stub signs with PATH_DIR/person.json (kept in this process, never
// printed); r0…r2 of that folder are the team, registered by `scripts/privacy/devnet-business.mjs`. The address book and
// the `.skr` lookup are answered here: «Anna» is r1, `oleh.skr` is r0.
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

globalThis.isSecureContext = true;
const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const out = path.resolve(process.argv[2] ?? "docs/shots/city-427");
const base = process.argv[3] ?? "http://localhost:3427";
if (/mainnet/i.test(base)) process.exit(3);
mkdirSync(out, { recursive: true });
const ONLY = process.env.ONLY ?? null;
const dir = process.env.PATH_DIR;
if (ONLY !== "receipt" && (!dir || !existsSync(path.join(dir, "person.json")))) {
  console.error("PATH_DIR — the folder scripts/privacy/devnet-business.mjs made (person.json, r0.json …); or ONLY=receipt.");
  process.exit(2);
}

const sdk = await import(pathToFileURL(path.join(ROOT, "public/privacy/spr-0.9.0-alpha.mjs")).href);
const keyOf = async (name) => sdk.createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(JSON.parse(readFileSync(path.join(dir, `${name}.json`), "utf8")).slice(0, 32)));
const person = ONLY === "receipt" ? null : await keyOf("person");
const team = ONLY === "receipt" ? [] : await Promise.all(["r0", "r1", "r2"].map(async (n) => (await keyOf(n)).address));
const [OLEH, ANNA, MARKO] = team;
/** Anna's edges, another middle: the address-poisoning look-alike. */
const FAKE = ANNA ? `${ANNA.slice(0, 4)}${"9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E".slice(4, ANNA.length - 4)}${ANNA.slice(-4)}` : null;

const chrome = process.env.PRESS_CHROME;
const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});
const SIZES = [
  { name: "desk", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(",").includes(size.name));
const LANGS = (process.env.LANGS ?? "uk,en").split(",");
const report = [];
const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

// The receipt is signed by its payer: the stand's person, or a key of this run for the receipt alone.
const payer = person ?? (await sdk.createKeyPairSignerFromPrivateKeyBytes(crypto.getRandomValues(new Uint8Array(32))));
const { receiptMessage, receiptFragment } = await import(pathToFileURL(path.join(ROOT, "lib/privacy/report/receipt.ts")).href);
const RECEIPT = { v: 1, net: "devnet", at: Date.UTC(2026, 10, 27, 10, 30), kind: "payout", from: payer.address, to: "3WAjyrF65J4mLUm4eaPKtwYRiqT6t1N3WhAwwheyZpw3", name: "oleh.skr", amount: "0.4", coin: "SOL", note: "design, November", tx: `4h3x9QYw${"abcdefghijk".repeat(7)}Zq` };
const [receiptSigned] = await payer.signMessages([{ content: new TextEncoder().encode(receiptMessage(RECEIPT)), signatures: {} }]);
const FRAGMENT = receiptFragment(RECEIPT, new Uint8Array(receiptSigned[payer.address]));

async function contextFor(size, lang) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === "uk" ? "uk-UA" : "en-US" });
  await context.addInitScript((l) => {
    try {
      localStorage.setItem("ryntra-lang", l);
      localStorage.setItem("ryntra.city.lang", l);
      localStorage.setItem("ryntra.solana.wallet-hint.v1", "Backpack");
      localStorage.setItem("ryntra.private.mode.v2", "private");
    } catch {}
  }, lang);
  if (person) {
    await context.exposeFunction("__standSign", async (b64) => {
      const tx = sdk.getTransactionDecoder().decode(Uint8Array.from(Buffer.from(b64, "base64")));
      const signed = await sdk.partiallySignTransactionWithSigners([person], tx);
      return Buffer.from(sdk.getTransactionEncoder().encode(signed)).toString("base64");
    });
    await context.exposeFunction("__standSignMessage", async (b64) => {
      const [signatures] = await person.signMessages([{ content: Uint8Array.from(Buffer.from(b64, "base64")), signatures: {} }]);
      return Buffer.from(signatures[person.address]).toString("base64");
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
          "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0, 1], signTransaction: async (...inputs) => Promise.all(inputs.map(async ({ transaction }) => ({ signedTransaction: unb64(await window.__standSign(b64(transaction))) }))) },
          "solana:signMessage": { version: "1.0.0", signMessage: async (...inputs) => Promise.all(inputs.map(async ({ message }) => ({ signedMessage: message, signature: unb64(await window.__standSignMessage(b64(message))) }))) },
        },
      };
      window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(wallet));
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(wallet) }));
    }, { address: person.address });
  }
  await context.route("**/api/solana/activity*", (route) => json(route, { data: { actions: [], complete: true } }));
  await context.route("**/api/auth/solana/session*", (route) => json(route, { signedIn: false, walletAddress: null, proof: null, at: Date.now() }));
  if (person) {
    await context.route("**/api/v1/contacts*", (route) =>
      json(route, { address: person.address, contacts: [{ id: "0b6f3c1e-8c1d-4c8e-9a51-2f7f3d4b5c6a", name: "Anna", to: ANNA, note: null, createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:00:00.000Z" }] }),
    );
    await context.route("**/api/v1/research/skr-name*", (route) => {
      const name = new URL(route.request().url()).searchParams.get("name");
      return json(route, name === "oleh.skr" ? { direction: "name", name, state: "FOUND", address: OLEH } : { direction: "name", name, state: "NOT_FOUND" });
    });
  }
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return { context, page, errors };
}

let paid = false;
for (const size of SIZES) {
  for (const lang of LANGS) {
    const { context, page, errors } = await contextFor(size, lang);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const shot = async (name) => {
      // The dev server's own badge is not the page.
      await page.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(out, `${name}-${size.name}-${lang}.jpg`), quality: 85, type: "jpeg" });
      report.push(`${size.name}/${lang} ${name}: overflow ${await overflow()}px${errors.length ? `; errors ${errors.slice(0, 2).join(" | ")}` : ""}`);
    };
    const press = async (re) => {
      const button = page.getByRole("button", { name: re }).first();
      await (size.mobile ? button.tap() : button.click());
    };

    if (ONLY !== "receipt") {
      await page.goto(`${base}/money?tab=payouts`, { waitUntil: "domcontentloaded", timeout: 300_000 });
      const open = page.getByRole("button", { name: /^(Відкрити|Open)$/ }).first();
      const box = page.locator("main textarea").first();
      await Promise.race([open.waitFor({ timeout: 240_000 }), box.waitFor({ timeout: 240_000 })]).catch(() => {});
      if (await open.count()) await open.click();
      await box.waitFor({ timeout: 240_000 });
      // A file as a team brings it: a header, a .skr name, a contact's name, an address, a .sol name, a look-alike.
      const list = ["address/.sol,amount,coin,note", 'oleh.skr,0.004,SOL,"design, November"', "Anna,0.0035,SOL,audit", `${MARKO},0.003,SOL,front end`, "maria.sol,0.002,SOL,copy", `${FAKE},0.0025,SOL,community`].join("\n");
      await box.fill(list);
      await press(/^(Додати до списку|Add to list)$/);
      await page.waitForTimeout(6000);
      await shot("1-names");
      await press(/^(Схожа на адресу з минулих виплат|Looks like an address from past payouts):/).catch(() => {});
      await press(/^(Прибрати|Remove) maria\.sol$/).catch(() => {});
      await page.waitForTimeout(6000);
      await shot("2-ready");
      if (process.env.PAY === "1" && !paid) {
        await press(/^(Виплатити|Pay out)$/);
        await page.getByRole("button", { name: /^(Щомісяця|Monthly)$/ }).first().waitFor({ timeout: 300_000 });
        await press(/^(Щомісяця|Monthly)$/);
        await page.waitForTimeout(1500);
        await shot("3-paid");
        paid = true;
      }
    }
    await page.goto(`${base}/private/receipt${FRAGMENT}`, { waitUntil: "domcontentloaded", timeout: 300_000 });
    await page.waitForSelector("main h1", { timeout: 240_000 });
    await page.waitForFunction(() => document.fonts.status === "loaded", null, { timeout: 60_000 }).catch(() => {});
    await page.getByText(RECEIPT.note).first().waitFor({ timeout: 240_000 });
    // «Signed by the payer» stands only once the page checked the signature.
    await page.getByText(/^(Підписав платник|Signed by the payer)$/).first().waitFor({ timeout: 60_000 });
    await shot("4-receipt");
    await context.close();
  }
}
await browser.close();
writeFileSync(path.join(out, "report.txt"), `${report.join("\n")}\n`);
console.log(report.join("\n"));
