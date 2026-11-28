// For the eyes: «Income» in the private pocket — what the bots, agents and launches brought, with where it came
// from and one «Hide» — and the switch «Income — private» in the bots' settings; desk and phone, both languages. Opens
// the balance with the wallet's keys (one signature) and moves no money. A stand with NEXT_PUBLIC_RYNTRA_TERMINAL=stand,
// NEXT_PUBLIC_RYNTRA_PRIVATE=devnet, NEXT_PUBLIC_RYNTRA_AGENT_DRIVE=open and HELIUS_DEVNET_API_KEY.
//   PASS_PERSON_KEY=<devnet key file of a wallet with a private balance> node terminal/portfolio/private/income-shots.mjs [out] [baseUrl]
// The stub wallet signs with that key (keys stay in this process, never printed). The income route answers a recorded
// shape — an agent's exit, a copy's sale and creator fees, in SOL — and the wallet's SOL is read live on devnet.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.isSecureContext = true;
const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const out = path.resolve(process.argv[2] ?? 'docs/shots/city-425');
const base = process.argv[3] ?? 'http://localhost:3425';
if (/mainnet/i.test(base)) process.exit(3);
mkdirSync(out, { recursive: true });
const sdk = await import(pathToFileURL(path.join(ROOT, 'public/privacy/spr-0.9.0-alpha.mjs')).href);
const keyFile = process.env.PASS_PERSON_KEY;
if (!keyFile) {
  console.error('PASS_PERSON_KEY — a devnet key file outside the repository.');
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
  const now = Date.now();
  const items = [
    { id: 'sale:P:s1', source: 'exit', mint: 'So11111111111111111111111111111111111111112', raw: '12500000', at: now - 3 * 3_600_000 },
    { id: 'copy:C:c1', source: 'copy', mint: 'So11111111111111111111111111111111111111112', raw: '4200000', at: now - 2 * 3_600_000 },
    { id: 'claim:f1', source: 'creator', mint: 'So11111111111111111111111111111111111111112', raw: '2300000', at: now - 3_600_000 },
  ];
  await context.route('**/api/v1/privacy/income*', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ network: 'devnet', owner: signer.address, incomePrivate: null, hiddenUntil: {}, items }) })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ hiddenUntil: {} }) }),
  );
  await context.route('**/api/v1/agent-drive/settings*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ topics: { bought: true, sold: true, paused: true, stopped: true, week: true }, telegram: true, push: true, locale: lang, timezone: 'Europe/Kyiv', incomePrivate: null, kept: true }) }));
  await context.route('**/api/v1/agent-drive/week*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ week: null, cards: [] }) }));
  await context.addInitScript(() => {
    try {
      localStorage.setItem('ryntra.private.mode.v2', 'private');
    } catch {}
  });
  await context.route('**/api/auth/solana/session*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ signedIn: false, walletAddress: null, proof: null, at: Date.now() }) }));
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${size.name}: ${String(error)}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource|503|404|401|hydrat/i.test(message.text())) errors.push(`${size.name}: ${message.text().slice(0, 300)}`);
  });
  return { context, page };
}


const block = (page) => page.locator('section[aria-label="Приватний баланс"], section[aria-label="Private balance"]').first();
const income = (page) => block(page).locator('[data-private-income]');
const shot = async (locator, page, name, size, lang) => {
  const file = path.join(out, `${name}-${size.name}-${lang}.jpg`);
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(600);
  await locator.screenshot({ path: file, type: 'jpeg', quality: 85 });
  console.log(`  ${path.basename(file)}`);
};

for (const size of SIZES) {
  for (const lang of LANGS) {
    console.log(`${size.name} · ${lang}`);
    const { context, page } = await contextFor(person, size, lang);
    await page.goto(`${base}/portfolio`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
    const openButton = block(page).getByRole('button', { name: /^(Відкрити|Open)$/ });
    const shown = await Promise.race([openButton.waitFor({ timeout: 240_000 }), block(page).getByRole('radiogroup').first().waitFor({ timeout: 240_000 })].map((p) => p.then(() => true, () => false)));
    if (!shown) {
      if (process.env.SHOT_DEBUG) await page.screenshot({ path: process.env.SHOT_DEBUG, fullPage: false });
      throw new Error('the private balance did not show');
    }
    if (await openButton.count()) await openButton.click();
    await income(page).locator('[data-income-hide]').first().waitFor({ timeout: 240_000 });
    await page.waitForTimeout(2500);
    await shot(block(page), page, '1-income', size, lang);
    const geometry = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth }));
    if (geometry.overflow > 0) errors.push(`${size.name} ${lang}: page wider than the screen by ${geometry.overflow}px`);
    // The bots' settings: «Income — private», by the terminal's switch until she says.
    await page.goto(`${base}/bots/recurring`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
    const bell = page.locator('[data-drive-notify]').first();
    if (await bell.waitFor({ timeout: 120_000 }).then(() => true, () => false)) {
      await bell.click();
      const settings = page.locator('[data-drive-settings]').first();
      await settings.waitFor({ timeout: 60_000 });
      if (size.mobile) {
        // On the phone the tab bar covers the screen's foot: the income switch is lifted above it.
        const group = page.locator('[data-drive-income]').first();
        await group.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(400);
        const box = await group.boundingBox();
        const file = path.join(out, `2-switch-${size.name}-${lang}.jpg`);
        await page.screenshot({ path: file, type: 'jpeg', quality: 85, clip: { x: 0, y: Math.max(0, box.y - 260), width: size.width, height: Math.min(420, box.y + box.height + 20) } });
        console.log(`  ${path.basename(file)}`);
      } else await shot(settings, page, '2-switch', size, lang);
    } else errors.push(`${size.name} ${lang}: the bots' settings did not show`);
    await context.close();
  }
}
await browser.close();
if (errors.length) {
  console.log('errors:');
  for (const e of errors) console.log(`  ${e}`);
}
