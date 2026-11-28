// For the eyes and on the test network: «Money → Send» and «Receive» in the private mode — the same «To», the
// coin and amount from the private balance, one private transfer sent through the form itself on devnet. Desk and phone,
// both languages. A stand with NEXT_PUBLIC_RYNTRA_TERMINAL=stand, NEXT_PUBLIC_RYNTRA_PRIVATE=devnet and HELIUS_DEVNET_API_KEY.
//   PASS_PERSON_KEY=<devnet key file> PASS_TO=<a devnet address with a private balance> node terminal/money/private/send-shots.mjs [out] [baseUrl]
// The stub wallet signs with that key (kept in this process, never printed); SEND=1 sends 0.001 SOL privately once.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.isSecureContext = true;
const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const out = path.resolve(process.argv[2] ?? 'docs/shots/city-422');
const base = process.argv[3] ?? 'http://localhost:3420';
if (/mainnet/i.test(base)) process.exit(3);
mkdirSync(out, { recursive: true });
const sdk = await import(pathToFileURL(path.join(ROOT, 'public/privacy/spr-0.9.0-alpha.mjs')).href);
const keyFile = process.env.PASS_PERSON_KEY;
const to = process.env.PASS_TO;
if (!keyFile || !to) {
  console.error('PASS_PERSON_KEY and PASS_TO are needed.');
  process.exit(2);
}
const raw = JSON.parse(readFileSync(keyFile, 'utf8'));
const person = await sdk.createKeyPairSignerFromPrivateKeyBytes(new Uint8Array((Array.isArray(raw) ? raw : raw.secretKey).slice(0, 32)));
const chrome = process.env.PRESS_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await chromium.launch({ executablePath: chrome, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] });
const SIZES = [
  { name: 'desk', width: 1440, height: 900, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(',').includes(size.name));
const LANGS = (process.env.LANGS ?? 'uk,en').split(',');
const errors = [];
const token = (mint, symbol, decimals, amountRaw, usd, program = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', id = `wallet:${mint}`) => ({
  id, protocol: 'wallet', kind: 'coin', label: symbol, platform: null, state: 'read', origin: 'chain', earned: null, inRange: null, value: { usd, sol: null },
  tokens: [{ mint, symbol, decimals, amountRaw, usd, role: 'held' }], exit: { oneStep: true, how: 'swap', reason: null, partBps: 10_000, untilEpoch: null, untilTime: null },
  refs: { program, pool: null, position: null, nftMint: null, market: null, account: null }, readAt: new Date().toISOString(),
});

async function contextFor(signer, size, lang) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === 'uk' ? 'uk-UA' : 'en-US' });
  await context.addInitScript((l) => {
    try {
      localStorage.setItem('ryntra-lang', l);
      localStorage.setItem('ryntra.city.lang', l);
      localStorage.setItem('ryntra.solana.wallet-hint.v1', 'Backpack');
      localStorage.setItem('ryntra.private.mode.v2', 'private');
    } catch {}
  }, lang);
  await context.exposeFunction('__standSign', async (b64) => {
    const tx = sdk.getTransactionDecoder().decode(Uint8Array.from(Buffer.from(b64, 'base64')));
    const signed = await sdk.partiallySignTransactionWithSigners([signer], tx);
    return Buffer.from(sdk.getTransactionEncoder().encode(signed)).toString('base64');
  });
  await context.exposeFunction('__standSignMessage', async (b64) => {
    const [signatures] = await signer.signMessages([{ content: Uint8Array.from(Buffer.from(b64, 'base64')), signatures: {} }]);
    return Buffer.from(signatures[signer.address]).toString('base64');
  });
  await context.addInitScript(({ address }) => {
    const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
    const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
    const account = { address, publicKey: new Uint8Array(32), chains: ['solana:mainnet', 'solana:devnet'], features: ['solana:signTransaction', 'solana:signMessage'], label: 'Test' };
    const wallet = {
      version: '1.0.0', name: 'Backpack', icon, chains: ['solana:mainnet', 'solana:devnet'], accounts: [],
      features: {
        'standard:connect': { version: '1.0.0', connect: async () => ((wallet.accounts = [account]), { accounts: [account] }) },
        'standard:disconnect': { version: '1.0.0', disconnect: async () => void (wallet.accounts = []) },
        'standard:events': { version: '1.0.0', on: () => () => {} },
        'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy', 0, 1], signTransaction: async (...inputs) => Promise.all(inputs.map(async ({ transaction }) => ({ signedTransaction: unb64(await window.__standSign(b64(transaction))) }))) },
        'solana:signMessage': { version: '1.0.0', signMessage: async (...inputs) => Promise.all(inputs.map(async ({ message }) => ({ signedMessage: message, signature: unb64(await window.__standSignMessage(b64(message))) }))) },
      },
    };
    window.addEventListener('wallet-standard:app-ready', (event) => event.detail.register(wallet));
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: (api) => api.register(wallet) }));
  }, { address: signer.address });
  await context.route('**/api/v1/portfolio?*', (route) => {
    const at = new Date().toISOString();
    const owner = new URL(route.request().url()).searchParams.get('owner') ?? signer.address;
    const positions = [
      token('So11111111111111111111111111111111111111112', 'SOL', 9, '840000000', 117.6, '11111111111111111111111111111111', 'wallet:sol'),
      token('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC', 6, '125000000', 125),
      token('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'BONK', 5, '100000000000', 30),
    ];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ network: 'solana:mainnet', owner, at, solUsd: 140, totals: { usd: 272.6, sol: 1.9, earnedUsd: 0, projectedUsd: 0, complete: true }, positions, sources: [{ source: 'wallet', state: 'read', reason: null, readAt: at, positions: 3 }] }) });
  });
  for (const pattern of ['**/api/v1/portfolio/exit?*', '**/api/liquidity/positions?*', '**/api/v1/wallet/clean?*', '**/api/v1/wallet/clean/back?*', '**/api/solana/activity*']) await context.route(pattern, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await context.route('**/api/auth/solana/session*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ signedIn: false, walletAddress: null, proof: null, at: Date.now() }) }));
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${size.name}: ${String(error)}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource|503|404|401|hydrat/i.test(message.text())) errors.push(`${size.name}: ${message.text().slice(0, 300)}`);
  });
  return { context, page };
}

const form = (page) => page.locator('[data-money-screen] section').first();
const shot = async (page, name, size, lang) => {
  const file = path.join(out, `${name}-${size.name}-${lang}.jpg`);
  await page.waitForTimeout(700);
  await page.screenshot({ path: file, type: 'jpeg', quality: 85 });
  console.log(`  ${path.basename(file)}`);
};
const pressNamed = (page, re) => page.getByRole('button', { name: re }).first();

let sent = false;
for (const size of SIZES) {
  for (const lang of LANGS) {
    console.log(`${size.name} · ${lang}`);
    const { context, page } = await contextFor(person, size, lang);
    await page.goto(`${base}/money?tab=send`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
    const open = pressNamed(page, /^(Відкрити|Open)$/);
    const field = page.getByPlaceholder(/./).first();
    await Promise.race([open.waitFor({ timeout: 240_000 }), page.getByRole('radiogroup', { name: /^(Монета|Coin)$/ }).waitFor({ timeout: 240_000 })]).catch(() => {});
    if (await open.count()) await open.click();
    const toField = page.locator('[data-money-screen] input[translate="no"]').first();
    await toField.waitFor({ timeout: 240_000 });
    await page.waitForTimeout(1500);
    await shot(page, '1-send-empty', size, lang);
    await toField.fill(to);
    await page.waitForTimeout(2500);
    const checked = page.getByRole('button', { name: /(Адресу звірено|Address checked|Це правильна адреса|It is the right address)/i }).first();
    if (await checked.count()) await checked.click();
    await page.locator('input[inputmode="decimal"]').first().fill('0.001');
    await shot(page, '2-send-ready', size, lang);
    if (process.env.SEND === '1' && !sent) {
      await pressNamed(page, /^(Надіслати приватно|Send privately)$/).click();
      await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 240_000 });
      await shot(page, '3-sent', size, lang);
      sent = true;
    }
    await page.goto(`${base}/money?tab=receive`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
    await page.getByText(/(приватний баланс|private balance)/).first().waitFor({ timeout: 120_000 }).catch(() => {});
    await shot(page, '4-receive', size, lang);
    const geometry = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (geometry > 0) errors.push(`${size.name} ${lang}: page wider than the screen by ${geometry}px`);
    await context.close();
  }
}
await browser.close();
if (errors.length) {
  console.log('errors:');
  for (const e of errors) console.log(`  ${e}`);
}
