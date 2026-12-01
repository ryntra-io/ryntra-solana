import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DUST_USD, MAX_OFFERED, NATIVE_SOL, NEW_COIN_SOL, TOKEN_PROGRAM, coinText, coinUnits, hiddenWorth, privateCoins, ringRefusalKind, walletCoins, worthOf } from './coins-view.ts';
import { RING_SOL } from '../../../lib/privacy/network.ts';
import { STOCK_EXTENSIONS, ringAdmits } from '../../../lib/privacy/stocks/ring-admits.ts';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const T22 = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
const ODD = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

function position(id, mint, { symbol = null, decimals = 6, raw = '1000000', usd = 1, kind = 'coin', program = TOKEN_PROGRAM, protocol = 'wallet' } = {}) {
  return { id, protocol, kind, tokens: [{ mint, symbol, decimals, amountRaw: raw, usd, role: 'held' }], refs: { program, account: null, pool: null, position: null, nftMint: null, market: null } };
}

const answer = {
  positions: [
    position('wallet:sol', NATIVE_SOL, { symbol: 'SOL', decimals: 9, raw: '2500000000', usd: 400, program: '11111111111111111111111111111111' }),
    position(`wallet:${NATIVE_SOL}`, NATIVE_SOL, { symbol: 'SOL', decimals: 9, raw: '7', usd: 0.000001 }),
    position(`wallet:${USDC}`, USDC, { symbol: 'USDC', raw: '125000000', usd: 125 }),
    position(`wallet:${BONK}`, BONK, { symbol: 'BONK', decimals: 5, raw: '100000000000', usd: 30 }),
    position(`wallet:${T22}`, T22, { symbol: 'PYUSD', raw: '50000000', usd: 50, program: TOKEN_2022 }),
    position(`wallet:${ODD}`, ODD, { symbol: 'DUST', raw: '1', usd: DUST_USD / 10 }),
    position('dlmm:x', USDC, { protocol: 'meteora-dlmm', kind: 'pool' }),
  ],
};

const facts = { [NATIVE_SOL]: { symbol: 'SOL', icon: null, price: 160 }, [USDC]: { symbol: 'USDC', icon: null, price: 1 }, [BONK]: { symbol: 'BONK', icon: null, price: 0.0003 } };
const fact = (mint) => facts[mint] ?? null;

test('walletCoins: native SOL under the ring\'s name; wrapped SOL and pool coins left out; the token program carried', () => {
  const coins = walletCoins(answer);
  assert.deepEqual(coins.map((c) => c.mint), [RING_SOL, USDC, BONK, T22, ODD]);
  assert.equal(coins[0].raw, 2_500_000_000n, 'the native position, not the wrapped one');
  assert.equal(coins[0].program, null);
  assert.equal(coins.find((c) => c.mint === T22).program, TOKEN_2022);
  assert.deepEqual(walletCoins(null), []);
});

test('privateCoins: SOL first, then what the private balance holds, then wallet coins (classic + safe Token-2022) — by worth', () => {
  const held = [{ mint: RING_SOL, amount: 1_000_000_000n }, { mint: USDC, amount: 20_000_000n }];
  const coins = privateCoins(held, walletCoins(answer), fact);
  assert.deepEqual(coins.map((c) => c.symbol), ['SOL', 'USDC', 'BONK', 'PYUSD'], 'safe Token-2022 is offered; dust is not');
  const [sol, usdc, bonk, pyusd] = coins;
  assert.equal(sol.hidden, 1_000_000_000n);
  assert.equal(sol.open, 2_500_000_000n);
  assert.equal(sol.marketMint, NATIVE_SOL, 'logos and prices read SOL by its native mint');
  assert.equal(sol.price, 160);
  assert.equal(usdc.hidden, 20_000_000n);
  assert.equal(usdc.open, 125_000_000n);
  assert.equal(bonk.hidden, 0n);
  assert.equal(bonk.decimals, 5);
  assert.equal(bonk.canHide, true, 'a classic-program coin can be hidden');
  assert.equal(bonk.logo, 'wallet', 'it stands in the public wallet: its picture tells nothing new');
  assert.equal(pyusd.hidden, 0n);
  assert.equal(pyusd.canHide, true, 'a Token-2022 coin not refused by ring-admits can be hidden');
  assert.equal(pyusd.program, 'token2022', 'carries its Token-2022 program for both Hide and Return');
  assert.deepEqual(pyusd.ringRefusal, []);
  assert.equal(sol.logo, 'static');
  assert.equal(usdc.logo, 'static', 'the picture of USDC is kept with the site');

  // Priced Token-2022 ($500) sorts above BONK ($300) when admissible, and below BONK when refused by ringAdmits.
  const factWithT22 = (mint) => (mint === T22 ? { symbol: 'PYUSD', icon: null, price: 10 } : fact(mint));
  const admitted = privateCoins(held, walletCoins(answer), factWithT22);
  assert.deepEqual(admitted.map((c) => c.symbol), ['SOL', 'USDC', 'PYUSD', 'BONK']);

  // Token-2022 mints carrying ring-refused extensions (hook, pausable, defaultAccountState / stock tokens) are honestly refused.
  const refused = privateCoins(held, walletCoins(answer), factWithT22, true, () => null, (m) => (m === T22 ? ringAdmits(STOCK_EXTENSIONS, 'live') : null));
  const t22Refused = refused.find((c) => c.mint === T22);
  assert.equal(t22Refused.canHide, false, 'stock/pausable/frozen Token-2022 cannot be hidden');
  assert.ok(t22Refused.ringRefusal.includes('pausableConfig') && t22Refused.ringRefusal.includes('defaultAccountState'));
  assert.equal(ringRefusalKind(t22Refused.ringRefusal), 'freezeOrPause');
  assert.equal(ringRefusalKind(['transferHook']), 'hook');
  assert.equal(ringRefusalKind(['nonTransferable']), 'other');
  assert.deepEqual(refused.map((c) => c.symbol), ['SOL', 'USDC', 'BONK', 'PYUSD'], 'admissible coins sort ahead of refused ones');
});

test('privateCoins: a coin only in the private balance keeps its name; one unknown to everyone is a short address, not an amount to type', () => {
  const held = [{ mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', amount: 5n }, { mint: ODD.replace('9', '8'), amount: 3n }];
  const coins = privateCoins(held, [], () => null);
  assert.equal(coins[0].symbol, 'SOL', 'SOL is always there, even at zero');
  assert.equal(coins[0].hidden, 0n);
  const jito = coins.find((c) => c.symbol === 'JitoSOL');
  assert.equal(jito.decimals, 9);
  assert.equal(jito.canHide, false, 'not in this wallet: nothing to hide from here');
  assert.equal(jito.program, 'classic', 'a known coin of the ring');
  assert.equal(jito.logo, 'letter', 'only the private balance holds it: no route is asked for its picture');
  const odd = coins.find((c) => c.mint === ODD.replace('9', '8'));
  assert.match(odd.symbol, /^8xQe…/);
  assert.equal(odd.decimals, null);
  assert.equal(coinText(odd.hidden, odd.decimals), null);
  assert.equal(coinUnits('1', odd.decimals), null);
  assert.equal(odd.canHide, false);
  assert.equal(odd.program, 'unknown');
  assert.equal(odd.logo, 'letter');
});

test('privateCoins: on the test network the wallet\'s (mainnet) coins are not offered', () => {
  const coins = privateCoins([], walletCoins(answer), fact, false);
  assert.deepEqual(coins.map((c) => c.symbol), ['SOL']);
  assert.equal(coins[0].open, null);
});

test('privateCoins: no more than MAX_OFFERED wallet coins', () => {
  const many = { positions: Array.from({ length: MAX_OFFERED + 5 }, (_, i) => position(`wallet:m${i}`, `M${i}`.padEnd(32, 'x'), { symbol: `C${i}`, usd: 10 + i })) };
  assert.equal(privateCoins([], walletCoins(many), () => null).length, 1 + MAX_OFFERED);
});

test('worth and amounts: exact text both ways; the balance\'s worth only when every held coin is priced', () => {
  assert.equal(worthOf(1_500_000n, 6, 2), 3);
  assert.equal(worthOf(1n, null, 2), null);
  assert.equal(coinText(1_500_000n, 6), '1.5');
  assert.equal(coinText(50_000_000n, 9), '0.05');
  assert.equal(coinUnits('1,5', 6), 1_500_000n);
  assert.equal(coinUnits('.5', 9), 500_000_000n, '«.5» as the SOL field always read it');
  assert.equal(coinUnits('1.', 6), 1_000_000n);
  assert.equal(coinUnits('1.5.', 6), null, 'a second dot is a typo, not an amount');
  assert.equal(coinUnits('0.0000001', 6), null, 'more places than the coin has is refused, never rounded');
  const coins = privateCoins([{ mint: RING_SOL, amount: 1_000_000_000n }, { mint: USDC, amount: 20_000_000n }], walletCoins(answer), fact);
  assert.equal(hiddenWorth(coins), 180);
  const unpriced = privateCoins([{ mint: RING_SOL, amount: 1n }, { mint: USDC, amount: 1n }], [], () => null);
  assert.equal(hiddenWorth(unpriced), null);
  assert.equal(hiddenWorth(privateCoins([], [], fact)), 0, 'nothing hidden is worth nothing');
});

test('a coin hidden in full is no longer in the wallet: its name and decimals come from what «Hide» remembered; the new-coin charge reads 0.0024', () => {
  const mint = ODD.replace('9', '7');
  const before = privateCoins([{ mint, amount: 1_500_000n }], [], () => null);
  assert.equal(before[1].decimals, null);
  const after = privateCoins([{ mint, amount: 1_500_000n }], [], () => null, true, (m) => (m === mint ? { symbol: 'WIF', decimals: 6 } : null));
  assert.equal(after[1].decimals, 6);
  assert.equal(after[1].symbol, 'WIF');
  assert.equal(coinText(after[1].hidden, after[1].decimals), '1.5');
  assert.equal(NEW_COIN_SOL, '0.0024');
});
