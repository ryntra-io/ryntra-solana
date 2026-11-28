import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARRIVAL_COINS, ARRIVAL_TOKENS, SEEN_WINDOW_MS, arrivalOf, hidden, lookedAt, openOfHoldings, openOfWallet, returned, seenOf } from './arrived.ts';
import { RING_SOL } from '../../../lib/privacy/network.ts';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const SOL = (n) => BigInt(Math.round(n * 1e9));
const now = (pairs) => new Map(pairs);
const T = 1_800_000_000_000;

test('the first look counts nothing — what the wallet holds is hers, not an arrival', () => {
  const seen = lookedAt(null, now([[RING_SOL, SOL(3)], [USDC, 50_000_000n]]), T);
  assert.deepEqual(seen, { at: T, from: { [RING_SOL]: '3000000000', [USDC]: '50000000' } });
  assert.equal(arrivalOf(seen, now([[RING_SOL, SOL(3)], [USDC, 50_000_000n]])), null);
  assert.equal(arrivalOf(null, now([[RING_SOL, SOL(9)]])), null, 'no memory — nothing offered');
});

test('money that came in since is offered, the first coin of the list first; dust is not', () => {
  const seen = lookedAt(null, now([[RING_SOL, SOL(3)], [USDC, 0n]]), T);
  const later = now([[RING_SOL, SOL(4.25)], [USDC, 20_000_000n]]);
  const offer = arrivalOf(seen, later);
  assert.equal(offer.coin.symbol, 'SOL');
  assert.equal(offer.raw, SOL(1.25));
  assert.equal(offer.held, SOL(4.25));
  // Once SOL is hidden, the dollars stand next.
  const after = hidden(lookedAt(seen, later, T + 1), offer);
  const next = arrivalOf(after, later);
  assert.equal(next.coin.mint, USDC);
  assert.equal(next.raw, 20_000_000n);
  // A rent refund or a fee's change is not an arrival.
  assert.equal(arrivalOf(seen, now([[RING_SOL, SOL(3.009)], [USDC, 999_999n]])), null);
});

test('spending lowers where arrivals count from; a coin not read keeps its memory, never zero', () => {
  let seen = lookedAt(null, now([[RING_SOL, SOL(3)], [USDC, 40_000_000n]]), T);
  seen = lookedAt(seen, now([[RING_SOL, SOL(1)]]), T + 10);
  assert.equal(seen.from[RING_SOL], '1000000000');
  assert.equal(seen.from[USDC], '40000000', 'the dollars were not read: their memory stands');
  // A sale back to SOL after the spend is money that came in.
  assert.equal(arrivalOf(seen, now([[RING_SOL, SOL(2.5)]])).raw, SOL(1.5));
  // Rising alone never lifts the memory: the button stays until she hides it.
  const again = lookedAt(seen, now([[RING_SOL, SOL(2.5)]]), T + 20);
  assert.equal(arrivalOf(again, now([[RING_SOL, SOL(2.5)]])).raw, SOL(1.5));
});

test('a coin first read starts at what it holds; a coin the wallet holds none of counts from zero', () => {
  let seen = lookedAt(null, now([[RING_SOL, SOL(1)]]), T);
  assert.equal(seen.from[USDC], undefined);
  seen = lookedAt(seen, now([[RING_SOL, SOL(1)], [USDC, 75_000_000n]]), T + 1);
  assert.equal(arrivalOf(seen, now([[RING_SOL, SOL(1)], [USDC, 75_000_000n]])), null, 'a read that once missed the coin offers nothing of it');
  const known = lookedAt(null, now([[RING_SOL, SOL(1)], [USDT, 0n]]), T);
  assert.equal(arrivalOf(known, now([[RING_SOL, SOL(1)], [USDT, 30_000_000n]])).coin.mint, USDT, 'a payment in a coin the wallet had none of');
});

test('a «Hide» that landed offers nothing twice: the stale read stays quiet, the next read follows the fee down', () => {
  const seen = lookedAt(null, now([[RING_SOL, SOL(2)]]), T);
  const came = now([[RING_SOL, SOL(3)]]);
  const offer = arrivalOf(lookedAt(seen, came, T + 1), came);
  const after = hidden(lookedAt(seen, came, T + 1), offer);
  assert.equal(arrivalOf(after, came), null, 'the read before the hide');
  const read = now([[RING_SOL, SOL(2) - 15_000n]]);
  const settled = lookedAt(after, read, T + 2);
  assert.equal(settled.from[RING_SOL], (SOL(2) - 15_000n).toString());
  assert.equal(arrivalOf(settled, read), null);
});

test('a «Return» to the wallet is hers: it lifts the memory by what came back', () => {
  const seen = lookedAt(null, now([[RING_SOL, SOL(1)], [USDC, 0n]]), T);
  const back = returned(returned(seen, undefined, SOL(2)), USDC, 10_000_000n);
  assert.equal(arrivalOf(back, now([[RING_SOL, SOL(3)], [USDC, 10_000_000n]])), null);
  assert.equal(returned(lookedAt(null, now([[RING_SOL, SOL(1)]]), T), BONK, 5n).from[BONK], undefined, 'a coin outside the list is not kept');
  assert.equal(returned(seen, USDT, 5n), seen, 'a coin never read: nothing to lift');
});

test('a memory not looked at for a month starts again at the wallet as it is', () => {
  const seen = lookedAt(null, now([[RING_SOL, SOL(1)]]), T);
  const late = lookedAt(seen, now([[RING_SOL, SOL(6)]]), T + SEEN_WINDOW_MS + 1);
  assert.equal(arrivalOf(late, now([[RING_SOL, SOL(6)]])), null);
  const soon = lookedAt(seen, now([[RING_SOL, SOL(6)]]), T + SEEN_WINDOW_MS - 1);
  assert.equal(arrivalOf(soon, now([[RING_SOL, SOL(6)]])).raw, SOL(5));
  const back = lookedAt(seen, now([[RING_SOL, SOL(6)]]), T - 1);
  assert.equal(arrivalOf(back, now([[RING_SOL, SOL(6)]])), null, 'a clock that went back starts again');
});

test('the vault hands back only a memory of the list: anything else is none', () => {
  assert.equal(seenOf(null), null);
  assert.equal(seenOf({ at: 'x', from: {} }), null);
  assert.equal(seenOf({ at: T }), null);
  assert.deepEqual(seenOf({ at: T, from: { [RING_SOL]: '5', [BONK]: '7', [USDC]: '-1', [USDT]: 3 } }), { at: T, from: { [RING_SOL]: '5' } });
});

test('the list: SOL first, then the dollars the ring keeps a vault for; at most three tokens for one relay read', () => {
  assert.equal(ARRIVAL_COINS[0].mint, RING_SOL);
  assert.deepEqual(ARRIVAL_COINS.map((c) => c.symbol), ['SOL', 'USDC', 'USDT', 'USDC']);
  assert.ok(ARRIVAL_TOKENS.length <= 3, 'walletNowOf reads three coins at most');
  assert.ok(!ARRIVAL_TOKENS.includes(RING_SOL));
});

test('the open wallet as each network reads it: a whole read names a coin it holds none of; a read by halves leaves it unknown', () => {
  const tokens = new Map([[USDC, { spendableRaw: '12000000' }], [BONK, { spendableRaw: '9' }]]);
  const whole = openOfHoldings({ sol: { spendableRaw: '2500000000' }, tokens, complete: true });
  assert.equal(whole.get(RING_SOL), SOL(2.5));
  assert.equal(whole.get(USDC), 12_000_000n);
  assert.equal(whole.get(USDT), 0n);
  assert.equal(whole.has(BONK), false, 'a coin outside the list is not read');
  const halves = openOfHoldings({ sol: null, tokens, complete: false });
  assert.equal(halves.has(RING_SOL), false, 'SOL not read — unknown');
  assert.equal(halves.has(USDT), false, 'a token the halved read did not name — unknown, never zero');
  const relay = openOfWallet({ sol: SOL(1), coins: new Map([[USDC, { raw: 4_000_000n }]]) }, 5_000_000n);
  assert.equal(relay.get(RING_SOL), SOL(1) - 5_000_000n, 'the fee reserve stays in the wallet');
  assert.equal(relay.get(USDC), 4_000_000n);
  assert.equal(relay.get(USDT), 0n, 'no account of it — none');
  assert.equal(openOfWallet({ sol: 1n, coins: new Map() }, 5_000_000n).get(RING_SOL), 0n);
  assert.equal(openOfWallet({ sol: null, coins: new Map() }, 5_000_000n).has(RING_SOL), false);
});
