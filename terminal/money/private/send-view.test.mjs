import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendCoins, sendStep } from './send-view.ts';
import { RING_SOL } from '../../../lib/privacy/network.ts';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const WIF = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const ODD = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const FRIEND = '4EotVUjoPNgsBtTd82vAZMiey6Uw9uQgX4fVgkgxzFmS';

const assets = [
  { native: true, mint: null, symbol: 'SOL', decimals: 9, icon: '/api/icon/sol' },
  { native: false, mint: BONK, symbol: 'BONK', decimals: 5, icon: 'https://logo/bonk.png' },
];

test('sendCoins: only what the private balance holds, SOL first; a coin only it holds asks no route for a picture; an unnamed one is left out', () => {
  const held = [
    { mint: BONK, amount: 10_000_000n },
    { mint: USDC, amount: 5_000_000n },
    { mint: RING_SOL, amount: 1_000_000_000n },
    { mint: WIF, amount: 3_000_000n },
    { mint: ODD, amount: 7n },
    { mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', amount: 0n },
  ];
  const coins = sendCoins(held, assets, (mint) => (mint === WIF ? { symbol: 'WIF', decimals: 6 } : null));
  assert.deepEqual(coins.map((c) => c.symbol), ['SOL', 'BONK', 'USDC', 'WIF'], 'SOL first, then by amount; nothing at zero; the unnamed coin left out');
  const by = Object.fromEntries(coins.map((c) => [c.symbol, c]));
  assert.equal(by.SOL.logo, 'static');
  assert.equal(by.SOL.icon, null, 'SOL draws the site\'s own picture');
  assert.equal(by.USDC.logo, 'static');
  assert.equal(by.USDC.decimals, 6, 'a coin of the ring is named without the wallet');
  assert.equal(by.BONK.logo, 'wallet');
  assert.equal(by.BONK.icon, 'https://logo/bonk.png', 'in the open wallet too: its own picture tells nothing new');
  assert.equal(by.WIF.logo, 'letter', 'only the private balance holds it: drawn by its letter');
  assert.equal(by.WIF.icon, null);
  assert.equal(by.WIF.decimals, 6, 'named by what «Hide» remembered');
});

const ready = { who: { kind: 'address' }, owner: 'G7FUp66pjy46QBHFtzB7ahqNTBZPvZrYjaqR7ogPxpsS', recipient: FRIEND, lookalike: false, isNew: false, accepted: { lookalike: null, fresh: null } };
const sol = { mint: RING_SOL, symbol: 'SOL', decimals: 9, hidden: 1_000_000_000n, logo: 'static', icon: null };

test('sendStep: the steps up to «Send privately», in the open form\'s order', () => {
  assert.equal(sendStep({ ...ready, who: { kind: 'empty' }, recipient: null, coin: sol, typed: '' }), 'who');
  assert.equal(sendStep({ ...ready, who: { kind: 'problem' }, recipient: null, coin: sol, typed: '1' }), 'who');
  assert.equal(sendStep({ ...ready, who: { kind: 'name', name: 'RESOLVING' }, recipient: null, coin: sol, typed: '1' }), 'finding');
  assert.equal(sendStep({ ...ready, who: { kind: 'name', name: null }, recipient: null, coin: sol, typed: '1' }), 'finding');
  assert.equal(sendStep({ ...ready, who: { kind: 'name', name: 'NOT_FOUND' }, recipient: null, coin: sol, typed: '1' }), 'no-name');
  assert.equal(sendStep({ ...ready, who: { kind: 'name', name: 'FOUND' }, coin: sol, typed: '0.5' }), 'send', 'a found name sends to its address');
  assert.equal(sendStep({ ...ready, lookalike: true, coin: sol, typed: '0.5' }), 'check-whole');
  assert.equal(sendStep({ ...ready, lookalike: true, accepted: { lookalike: FRIEND, fresh: null }, coin: sol, typed: '0.5' }), 'send');
  assert.equal(sendStep({ ...ready, isNew: true, coin: sol, typed: '0.5' }), 'check-new');
  assert.equal(sendStep({ ...ready, isNew: true, accepted: { lookalike: null, fresh: FRIEND }, coin: sol, typed: '0.5' }), 'send');
  assert.equal(sendStep({ ...ready, coin: sol, typed: '' }), 'amount');
  assert.equal(sendStep({ ...ready, coin: null, typed: '1' }), 'amount', 'nothing to send from');
  assert.equal(sendStep({ ...ready, coin: sol, typed: '1.5' }), 'over', 'more than the private balance holds');
  assert.equal(sendStep({ ...ready, coin: sol, typed: '.5' }), 'send');
  assert.equal(sendStep({ ...ready, who: { kind: 'request' }, coin: sol, typed: '10' }), 'request', 'a payment request keeps its coin and amount in the open form');
  assert.equal(sendStep({ ...ready, recipient: ready.owner, coin: sol, typed: '0.5' }), 'self', 'a name that points at yourself');
  assert.equal(sendStep({ ...ready, refused: true, coin: sol, typed: '0.5' }), 'who', 'the engine said this address cannot be paid');
});
