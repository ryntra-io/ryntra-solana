// For the eyes: the terminal in the private mode — «Portfolio» with the private balance as its first block, the
// open wallet under it; and the home page with one quiet «Hide» once money came to the open wallet. Desk 1440×900, phone
// 390×844 and 360×780, both languages → <out>/*.jpg and <out>/report.txt. Nothing is signed: the stand's wallet refuses
// every signature it is asked for.
//   node terminal/portfolio/private/first-shots.mjs [out] [baseUrl]
// A stand with NEXT_PUBLIC_RYNTRA_TERMINAL=stand and NEXT_PUBLIC_RYNTRA_PRIVATE=devnet, run by `next dev` (the shots set
// where the private balance stands through the development hook `window.__private`). No test network key is needed:
// the relay's reads of the open wallet answer here — first 1 SOL, then 2.25 SOL — the ring's index does not answer, and
// the private balance is then set as it stands once opened (2.5 SOL and 120 USDC) or as it stands before (locked).
// PRESS_CHROME may name a Chrome; without it Playwright's own Chromium draws the page.
import { chromium } from 'playwright';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const out = path.resolve(process.argv[2] ?? 'docs/shots/city-437');
const base = process.argv[3] ?? 'http://localhost:3437';
if (/main/i.test(new URL(base).hostname)) process.exit(3);
mkdirSync(out, { recursive: true });

const chrome = process.env.PRESS_CHROME;
const browser = await chromium.launch(chrome ? { executablePath: chrome, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] } : {});
const SIZES = [
  { name: '1440', width: 1440, height: 900, mobile: false },
  { name: '390', width: 390, height: 844, mobile: true },
  { name: '360', width: 360, height: 780, mobile: true },
].filter((size) => !process.env.SIZES || process.env.SIZES.split(',').includes(size.name));
const LANGS = (process.env.LANGS ?? 'uk,en').split(',');
/** ONLY=1440-en,390-uk — only these sizes and languages; the report is added to, not written anew. */
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const OWNER = 'G7FUp66pjy46QBHFtzB7ahqNTBZPvZrYjaqR7ogPxpsS';
const RING_SOL = '11111111111111111111111111111111';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const errors = [];
const REPORT = path.join(out, 'report.txt');
if (!ONLY) writeFileSync(REPORT, '');
/** Each shot's line goes to the report as it is taken: a run that stops keeps what it saw. */
const report = { push: (line) => (appendFileSync(REPORT, `${line}\n`), console.log(line)) };

const token = (mint, symbol, decimals, amountRaw, usd, program = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', id = `wallet:${mint}`) => ({
  id, protocol: 'wallet', kind: 'coin', label: symbol, platform: null, state: 'read', origin: 'chain', earned: null, inRange: null, value: { usd, sol: null },
  tokens: [{ mint, symbol, decimals, amountRaw, usd, role: 'held' }], exit: { oneStep: true, how: 'swap', reason: null, partBps: 10_000, untilEpoch: null, untilTime: null },
  refs: { program, pool: null, position: null, nftMint: null, market: null, account: null }, readAt: new Date().toISOString(),
});

/** The stand's wallet: the browser's wallet standard, already granted to the page, refusing every signature. */
function walletScript({ owner, lang }) {
  try {
    localStorage.setItem('ryntra-lang', lang);
    localStorage.setItem('ryntra.city.lang', lang);
    localStorage.setItem('ryntra.solana.wallet-hint.v1', 'Backpack');
    localStorage.setItem('ryntra.private.mode.v2', 'private');
  } catch {}
  const refuse = async () => {
    throw new Error('User rejected the request.');
  };
  const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#AB9FF2"/></svg>')}`;
  const account = { address: owner, publicKey: new Uint8Array(32), chains: ['solana:mainnet', 'solana:devnet'], features: ['solana:signTransaction', 'solana:signMessage'], label: 'Stand' };
  const wallet = {
    version: '1.0.0', name: 'Backpack', icon, chains: ['solana:mainnet', 'solana:devnet'], accounts: [account],
    features: {
      'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
      'standard:disconnect': { version: '1.0.0', disconnect: async () => undefined },
      'standard:events': { version: '1.0.0', on: () => () => {} },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy', 0, 1], signTransaction: refuse },
      'solana:signMessage': { version: '1.0.0', signMessage: refuse },
    },
  };
  window.addEventListener('wallet-standard:app-ready', (event) => event.detail.register(wallet));
  window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: (api) => api.register(wallet) }));
}

async function contextFor(size, lang, open) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 2, isMobile: size.mobile, hasTouch: size.mobile, locale: lang === 'uk' ? 'uk-UA' : 'en-US' });
  await context.addInitScript(walletScript, { owner: OWNER, lang });
  // The open wallet as the private balance's relay reads it on the test network: SOL as `open.lamports` says, no token accounts.
  await context.route('**/api/v1/privacy/devnet/rpc*', async (route) => {
    let body = null;
    try {
      body = JSON.parse(route.request().postData() ?? 'null');
    } catch {}
    const answer = (call) => {
      if (call?.method === 'getBalance') return { jsonrpc: '2.0', id: call.id, result: { context: { slot: 1 }, value: open.lamports } };
      if (call?.method === 'getMultipleAccounts') open.reads += 1;
      if (call?.method === 'getMultipleAccounts') return { jsonrpc: '2.0', id: call.id, result: { context: { slot: 1 }, value: (call.params?.[0] ?? []).map(() => null) } };
      return { jsonrpc: '2.0', id: call?.id ?? null, error: { code: -32601, message: 'not on the stand' } };
    };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)) });
  });
  // The ring's index and the income do not answer: the private balance is set by the shots.
  for (const pattern of ['**/api/v1/privacy/devnet/spr/**', '**/api/v1/privacy/income*']) await context.route(pattern, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await context.route('**/api/v1/portfolio?*', (route) => {
    const at = new Date().toISOString();
    const positions = [
      token('So11111111111111111111111111111111111111112', 'SOL', 9, '2250000000', 315, '11111111111111111111111111111111', 'wallet:sol'),
      token(USDC, 'USDC', 6, '125000000', 125),
      token('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'JUP', 6, '84000000', 52),
    ];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ network: 'solana:mainnet', owner: OWNER, at, solUsd: 140, totals: { usd: 492, sol: 3.5, earnedUsd: 0, projectedUsd: 0, complete: true }, positions, sources: [{ source: 'wallet', state: 'read', reason: null, readAt: at, positions: 3 }] }) });
  });
  // The market's prices of the wallet's coins, as «Saved» reads them: the private balance's sum is told in dollars.
  await context.route('**/api/v1/market/depth?list=saved*', (route) => {
    const coin = (id, symbol, name, price) => ({ id, symbol, name, icon: null, price, stats: { '24h': { change: 0.4 } } });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ coins: [coin('So11111111111111111111111111111111111111112', 'SOL', 'Solana', 140), coin(USDC, 'USDC', 'USD Coin', 1), coin('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'JUP', 'Jupiter', 0.62)] }) });
  });
  await context.route('**/api/solana/holdings*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { owner: OWNER, holdings: [{ kind: 'NATIVE_SOL', mint: null, amountRaw: String(open.lamports), spendableRaw: String(open.lamports - 5_000_000), decimals: 9 }], tokenRead: 'COMPLETE' } }) }));
  for (const pattern of ['**/api/v1/portfolio/exit?*', '**/api/liquidity/positions?*', '**/api/v1/wallet/clean?*', '**/api/v1/wallet/clean/back?*', '**/api/solana/activity*', '**/api/track*']) await context.route(pattern, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await context.route('**/api/auth/solana/session*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ signedIn: false, walletAddress: null, proof: null, at: Date.now() }) }));
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${size.name} ${lang}: ${String(error).slice(0, 300)}`));
  return { context, page };
}

/**
 * Waits until the private balance follows the stand's wallet (its reads of the ring's index do not answer here), then
 * sets where it stands; set again just before a shot, over a read that may still end.
 */
async function setPrivate(page, state) {
  await page.waitForFunction((owner) => window.__private && window.__private.getState().owner === owner && window.__private.getState().phase !== 'none', OWNER, { timeout: 600_000 });
  await page.evaluate((s) => {
    const held = s.held ? s.held.map((h) => ({ mint: h.mint, amount: BigInt(h.amount) })) : null;
    window.__private.setState({ phase: s.phase, keys: s.phase === 'ready' ? 'wallet' : null, held, failure: null, cannot: null, busy: null, stage: null });
  }, state);
}

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const size of SIZES) {
  for (const lang of LANGS) {
    const tag = `${size.name}-${lang}`;
    if (ONLY && !ONLY.includes(tag)) continue;
    console.log(tag);

    // 1 — «Portfolio» in the private mode: the private balance first, its sum and coins; the open wallet under it.
    {
      const open = { lamports: 2_250_000_000, reads: 0 };
      const { context, page } = await contextFor(size, lang, open);
      await page.goto(`${base}/portfolio`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
      await setPrivate(page, { phase: 'ready', held: [{ mint: RING_SOL, amount: '2500000000' }, { mint: USDC, amount: '120000000' }] });
      const pocket = page.locator('section[aria-label="Приватний баланс"], section[aria-label="Private balance"]').first();
      await pocket.waitFor({ timeout: 60_000 });
      await page.locator('section[aria-label="Разом"], section[aria-label="Total"]').first().waitFor({ timeout: 60_000 }).catch(() => {});
      // The coins' pictures in place before the shot.
      await page.waitForFunction(() => [...document.querySelectorAll('section img')].every((img) => img.complete), null, { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const order = await page.evaluate(() => {
        const pocket = document.querySelector('section[aria-label="Приватний баланс"], section[aria-label="Private balance"]');
        const total = [...document.querySelectorAll('section')].find((el) => /^(Разом|Total)/.test(el.getAttribute('aria-label') ?? ''));
        return pocket && total ? (pocket.compareDocumentPosition(total) & Node.DOCUMENT_POSITION_FOLLOWING ? 'pocket-first' : 'total-first') : 'missing';
      });
      await setPrivate(page, { phase: 'ready', held: [{ mint: RING_SOL, amount: '2500000000' }, { mint: USDC, amount: '120000000' }] });
      await page.waitForTimeout(400);
      const file = `first-portfolio-${tag}.jpg`;
      await page.screenshot({ path: path.join(out, file), type: 'jpeg', quality: 85 });
      report.push(`${file}: ${order}, overflow ${await overflow(page)}px`);
      await context.close();
    }

    // 2 — the home page: money came to the open wallet; one quiet «Hide» with the amount.
    {
      const open = { lamports: 1_000_000_000, reads: 0 };
      const { context, page } = await contextFor(size, lang, open);
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
      // The first look counts what the wallet holds as hers: nothing stands. It is kept once the relay's read answered.
      await page.waitForFunction(() => document.querySelector('[data-terminal="hero"]'), null, { timeout: 240_000 });
      for (let waited = 0; open.reads < 1 && waited < 600_000; waited += 500) await page.waitForTimeout(500);
      await page.waitForTimeout(2500);
      const before = await page.locator('[data-private-arrived]').count();
      // 1.25 SOL came in; the page is opened again.
      open.lamports = 2_250_000_000;
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 300_000 });
      // The ring's index answers nothing here: a read of it that ends late sets its own phase — the state is set again
      // until the panel stands.
      const panel = page.locator('[data-private-arrived]').first();
      for (let tries = 0; tries < 60; tries += 1) {
        await setPrivate(page, { phase: 'locked', held: null });
        if (await panel.isVisible()) break;
        await page.waitForTimeout(2000);
      }
      await panel.waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1200);
      const button = (await page.locator('[data-private-arrived-hide]').first().textContent())?.trim();
      const here = await page.locator('[data-private-switch]').first().getAttribute('data-private-switch');
      await panel.evaluate((el) => el.closest('section')?.scrollIntoView({ block: size.mobile ? 'center' : 'nearest' }), null).catch(() => {});
      await page.evaluate(() => window.scrollTo(0, 0));
      if (size.mobile) await panel.evaluate((el) => el.closest('section')?.scrollIntoView({ block: 'center' }));
      await setPrivate(page, { phase: 'locked', held: null });
      await page.waitForTimeout(600);
      const file = `first-home-${tag}.jpg`;
      await page.screenshot({ path: path.join(out, file), type: 'jpeg', quality: 85 });
      const close = `first-home-panel-${tag}.jpg`;
      await panel.evaluate((el) => el.closest('section')?.scrollIntoView({ block: 'center' }));
      await page.locator('section', { has: panel }).first().screenshot({ path: path.join(out, close), type: 'jpeg', quality: 90 });
      report.push(`${file}: before the arrival ${before} panel(s); button «${button}»; header switch ${here}; overflow ${await overflow(page)}px`);
      await context.close();
    }
  }
}
await browser.close();
if (errors.length) report.push(['errors:', ...errors].join('\n'));
