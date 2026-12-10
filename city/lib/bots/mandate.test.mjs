import './rehearsal-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Keypair, PublicKey, SystemProgram, VersionedTransaction } from '@solana/web3.js';

import { planEnable, planStopAndWithdraw, unsignedTransaction } from '../../../lib/mandate/human.ts';
import { agentNetworkOf, budgetFund } from '../../../lib/mandate/budget.ts';
import { recordOf } from '../../../lib/mandate/service.server.ts';
import { checkUnsigned, sameMessage } from './mandate-check.ts';
import { budgetLimits, createMandateStore, isMandateRecord, keyFor, MANDATE_NET, mandateNetwork } from './mandate.ts';
import { enableAgent, joinAgent, stopAgent, stopAnswerOf } from './mandate-sign.ts';

const human = Keypair.generate();
const agent = Keypair.generate();
const pool = new PublicKey('2zMg7oGcYA4CLatSUaxsJHaZ2SqmsuVHNzrB6AT5cMf7');
const tRyn = new PublicKey('9oAzLLVTTHDW587KyoHK5L5fmU9aDCcR1t3GoeycH1ne');
const NOW = 1_762_000_000n;
const config = { smartAccountIndex: 600_000n, creationFee: 0n, treasury: new PublicKey('BrQAbGdWQ9YUHmWWgKFdFe4miTURH71jkYFPXfaosqDv') };
const BLOCKHASH = '11111111111111111111111111111111';
const b64 = (tx) => Buffer.from(tx.serialize()).toString('base64');

const SOL = 1_000_000_000n;
/* A budget is the person's own numbers. */
const MEDIUM = { perDay: SOL / 4n, perTrade: SOL / 8n, days: 30 };

const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');

function enablePlan(budget = MEDIUM, extra = {}) {
  return planEnable({
    cluster: 'devnet',
    terms: { human: human.publicKey, agent: agent.publicKey, budgetMint: new PublicKey('So11111111111111111111111111111111111111112'), perTrade: budget.perTrade, perDay: budget.perDay, slippageBps: 100, expiresAt: NOW + BigInt(budget.days) * 86_400n, venue: { kind: 'dlmm', pool }, ...extra },
    account: { kind: 'absent', config },
    fund: budgetFund(budget),
    nowSeconds: NOW,
    receiveMints: [tRyn],
    agentFeeLamports: agentNetworkOf(budget),
  });
}

/** Every budget is proven first — her wallet already proven here, so no prompt. */
const PROVEN = async () => ({ ok: true });

test('the window opens on mainnet unless `closed`, and the tests rehearse on devnet', () => {
  assert.equal(MANDATE_NET, 'devnet');
  assert.equal(mandateNetwork('devnet'), 'devnet');
  assert.equal(mandateNetwork(' devnet '), 'devnet');
  assert.equal(mandateNetwork('mainnet'), 'mainnet');
  // Mainnet unless the deployment says `closed` (or `off`); `devnet` keeps a rehearsal.
  for (const value of ['open', 'Mainnet', '', undefined]) assert.equal(mandateNetwork(value), 'mainnet', String(value));
  assert.equal(mandateNetwork('Devnet'), 'devnet');
  for (const value of ['closed', ' off ']) assert.equal(mandateNetwork(value), null, value);
});

test('any budget of hers is one signature — a small one, 1000 SOL a day, a year — and the line shows it in SOL', () => {
  for (const budget of [{ perDay: SOL / 100n, perTrade: SOL / 200n, days: 7 }, MEDIUM, { perDay: 1000n * SOL, perTrade: 100n * SOL, days: 365 }]) {
    assert.doesNotThrow(() => enablePlan(budget));
  }
  assert.deepEqual(budgetLimits(MEDIUM), { budget: 7.5, total: 7.51, perTrade: 0.125, perDay: 0.25, days: 30 });
  const store = createMandateStore({ storage: () => null });
  store.getState().setBudget({ ...MEDIUM, perTrade: 1n });
  assert.equal(store.getState().budget, null, 'numbers the agent cannot trade are no budget');
  store.getState().setBudget(MEDIUM);
  assert.deepEqual(store.getState().budget, MEDIUM);
});

test('the mandate is kept per wallet — public facts only — and a stray entry is dropped', () => {
  const plan = enablePlan();
  const record = recordOf(plan.mandate);
  assert.ok(isMandateRecord(record));
  const memory = new Map();
  const storage = () => ({ getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k) });
  const store = createMandateStore({ storage });
  store.getState().keep(record);
  const raw = JSON.parse(memory.get('ryntra.city.mandate.v1'));
  raw.stray = { ...record, owner: agent.publicKey.toBase58() };
  memory.set('ryntra.city.mandate.v1', JSON.stringify(raw));
  const again = createMandateStore({ storage });
  again.getState().hydrate();
  assert.deepEqual(Object.keys(again.getState().records), [human.publicKey.toBase58()]);
  assert.doesNotMatch(memory.get('ryntra.city.mandate.v1'), /secret/i);
});

test('before the wallet: the person pays and alone signs, and nothing but her smart account, token and system programs is called', () => {
  const plan = enablePlan();
  const owner = human.publicKey.toBase58();
  const wires = plan.transactions.map((ixs) => b64(unsignedTransaction(human.publicKey, ixs, BLOCKHASH)));
  assert.deepEqual(checkUnsigned(wires, owner), { ok: true });
  assert.deepEqual(checkUnsigned([b64(unsignedTransaction(human.publicKey, planStopAndWithdraw(plan.mandate, 5n), BLOCKHASH))], owner), { ok: true });
  assert.match(checkUnsigned(wires, agent.publicKey.toBase58()).reason, /signers/);
  const sneaky = b64(unsignedTransaction(human.publicKey, [...plan.transactions[0], SystemProgram.transfer({ fromPubkey: agent.publicKey, toPubkey: human.publicKey, lamports: 1 })], BLOCKHASH));
  assert.match(checkUnsigned([sneaky], owner).reason, /signers/);
  const plain = b64(unsignedTransaction(human.publicKey, [SystemProgram.transfer({ fromPubkey: human.publicKey, toPubkey: agent.publicKey, lamports: 1 })], BLOCKHASH));
  assert.match(checkUnsigned([plain], owner).reason, /Not a mandate/);
  assert.match(checkUnsigned([], owner).reason, /number/);
});

test('after the wallet: the same message, really signed', () => {
  const plan = enablePlan();
  const tx = unsignedTransaction(human.publicKey, plan.transactions[0], BLOCKHASH);
  const unsigned = b64(tx);
  assert.equal(sameMessage(unsigned, unsigned), false);
  tx.sign([human]);
  assert.equal(sameMessage(unsigned, b64(tx)), true);
  const other = unsignedTransaction(human.publicKey, plan.transactions[0].slice(1), BLOCKHASH);
  other.sign([human]);
  assert.equal(sameMessage(unsigned, b64(other)), false);
});

/** A stand-in engine: review answers the plan's transactions; submit records what it got. */
function engine(plan) {
  const sent = [];
  const fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url === '/api/bots/mandate/review') return Response.json({ network: 'devnet', record: recordOf(plan.mandate), transactions: plan.transactions.map((ixs) => b64(unsignedTransaction(human.publicKey, ixs, BLOCKHASH))), fundLamports: budgetFund(MEDIUM).toString(), networkLamports: agentNetworkOf(MEDIUM).toString() });
    if (url === '/api/bots/mandate/stop') return Response.json({ network: 'devnet', transactions: [b64(unsignedTransaction(human.publicKey, planStopAndWithdraw(plan.mandate, 1n), BLOCKHASH))] });
    if (url === '/api/bots/mandate/submit') {
      sent.push(body);
      return Response.json({ network: 'devnet', signatures: body.items.map(() => 'sig') });
    }
    return new Response('{}', { status: 404 });
  };
  return { fetch, sent };
}

const walletSigns = async ({ unsignedWireBase64, chain }) => {
  assert.equal(chain, 'solana:devnet');
  return {
    ok: true,
    signedWireBase64: unsignedWireBase64.map((wire) => {
      const tx = VersionedTransaction.deserialize(Buffer.from(wire, 'base64'));
      tx.sign([human]);
      return Buffer.from(tx.serialize()).toString('base64');
    }),
  };
};

test('«Sign» is one wallet prompt on devnet, and the signed transactions go to the relay in order', async () => {
  const plan = enablePlan();
  const { fetch, sent } = engine(plan);
  const who = { wallet: 'Phantom', owner: human.publicKey.toBase58() };
  const { result, record } = await enableAgent(who, MEDIUM, null, { prove: PROVEN, fetch, sign: walletSigns });
  assert.deepEqual(result, { kind: 'on' });
  assert.equal(record.policy, plan.mandate.policy.toBase58());
  assert.equal(sent.length, 1);
  assert.equal(sent[0].items.length, plan.transactions.length);
  const stopped = await stopAgent(who, record, { fetch, sign: walletSigns });
  assert.deepEqual(stopped, { kind: 'stopped' });
});

test('the wallet is asked only for the budget the card shows — another answer from the server is refused before it', async () => {
  const plan = enablePlan();
  const who = { wallet: 'Phantom', owner: human.publicKey.toBase58() };
  const other = engine(plan);
  const asked = [];
  const sign = async (input) => (asked.push(input), walletSigns(input));
  const answer = await enableAgent(who, { ...MEDIUM, days: 31 }, null, { prove: PROVEN, fetch: other.fetch, sign });
  assert.equal(answer.result.kind, 'refused');
  assert.equal(asked.length, 0, 'the wallet never saw it');
  assert.equal(other.sent.length, 0);
});

test('a wallet that says no, or changes the message, sends nothing', async () => {
  const plan = enablePlan();
  const who = { wallet: 'Phantom', owner: human.publicKey.toBase58() };
  const no = engine(plan);
  const declined = await enableAgent(who, MEDIUM, null, { prove: PROVEN, fetch: no.fetch, sign: async () => ({ ok: false, reason: 'User rejected' }) });
  assert.equal(declined.result.kind, 'walletNo');
  assert.equal(no.sent.length, 0);
  const swap = engine(plan);
  const changed = await enableAgent(who, MEDIUM, null, {
    prove: PROVEN,
    fetch: swap.fetch,
    sign: async ({ unsignedWireBase64 }) => {
      const tx = unsignedTransaction(human.publicKey, [SystemProgram.transfer({ fromPubkey: human.publicKey, toPubkey: agent.publicKey, lamports: 1 })], BLOCKHASH);
      tx.sign([human]);
      return { ok: true, signedWireBase64: unsignedWireBase64.map(() => b64(tx)) };
    },
  });
  assert.equal(changed.result.kind, 'refused');
  assert.equal(swap.sent.length, 0);
});

test('the agent sells on its own only on the ticket she was shown — a server that answers otherwise is refused before the wallet', async () => {
  const who = { wallet: 'Phantom', owner: human.publicKey.toBase58() };
  const selling = enablePlan(MEDIUM, { heldCoin: { mint: tRyn, program: TOKEN, dailyMax: 2_000n } });
  const holding = enablePlan();
  const asked = [];
  const sign = async (input) => (asked.push(input), walletSigns(input));
  const bodies = [];
  const watch = (plan) => {
    const inner = engine(plan);
    return { ...inner, fetch: async (url, init) => (url === '/api/bots/mandate/review' && bodies.push(JSON.parse(init.body)), inner.fetch(url, init)) };
  };
  /* She was shown the exit, the server's switch is off and the budget comes back without a sale: refused, not signed. */
  const off = await enableAgent(who, MEDIUM, null, { fetch: watch(holding).fetch, sign, exit: true, exitOpen: true, prove: async () => ({ ok: true }) });
  assert.equal(off.result.kind, 'refused');
  assert.equal(bodies.at(-1).exit, true);
  /* She was not shown it, and the server answers with a sale: refused. */
  const unshown = await enableAgent(who, MEDIUM, null, { prove: PROVEN, fetch: watch(selling).fetch, sign });
  assert.equal(unshown.result.kind, 'refused');
  assert.equal(bodies.at(-1).exit, undefined, 'not asked for');
  /* The deployment's own switch off: nothing asks for a sale, whatever the card said. */
  await enableAgent(who, MEDIUM, null, { prove: PROVEN, fetch: watch(holding).fetch, sign, exit: true, exitOpen: false });
  assert.equal(bodies.at(-1).exit, undefined);
  assert.equal(asked.length, 1, 'the wallet saw only the budget without a sale it was shown as such');
  /* Shown and answered: one approval, the record names the sale and its day. */
  const on = await enableAgent(who, MEDIUM, null, { fetch: watch(selling).fetch, sign, exit: true, exitOpen: true, prove: async () => ({ ok: true }) });
  assert.deepEqual(on.result, { kind: 'on' });
  assert.equal(on.record.heldDaily, '2000');
  assert.equal(on.record.held, tRyn.toBase58());
  /* The agent's book takes such a budget only from her proven wallet — proven first; she says no: nothing reviewed, nothing signed. */
  const reviewed = bodies.length;
  const signed = asked.length;
  const declined = await enableAgent(who, MEDIUM, null, { fetch: watch(selling).fetch, sign, exit: true, exitOpen: true, prove: async () => ({ ok: false, state: 'declined', message: 'Nothing was signed.' }) });
  assert.equal(declined.result.kind, 'walletNo');
  assert.equal(bodies.length, reviewed);
  assert.equal(asked.length, signed);
  const failed = await enableAgent(who, MEDIUM, null, { fetch: watch(selling).fetch, sign, exit: true, exitOpen: true, prove: async () => ({ ok: false, state: 'failed', message: 'Not verified.' }) });
  assert.equal(failed.result.kind, 'refused');
});

test('a join the book refuses for want of her proof is proven afresh and asked once more — never left outside the book in silence', async () => {
  const record = { owner: human.publicKey.toBase58(), settings: 'S', vault: 'V', policy: 'P', budget: 'B', perTrade: '1', perDay: '2', expiresAt: '3' };
  const answers = [401, 200];
  const asked = [];
  const fetcher = async (url, init) => {
    asked.push(JSON.parse(init.body).record.policy);
    const status = answers.shift() ?? 500;
    return new Response(JSON.stringify(status === 200 ? { status: 'working' } : { error: { message: 'No proven wallet' } }), { status });
  };
  const steps = [];
  const joined = await joinAgent(record, { strategy: 'steady', said: null }, fetcher, { who: { wallet: 'W', owner: record.owner }, refresh: async () => steps.push('refresh'), prove: async () => (steps.push('prove'), { ok: true }) });
  assert.equal(joined, true);
  assert.deepEqual(steps, ['refresh', 'prove']);
  assert.deepEqual(asked, ['P', 'P'], 'asked again once');
  /* She declines the proof: no second ask. */
  const once = [];
  const declined = await joinAgent(record, { strategy: 'steady', said: null }, async () => (once.push(1), new Response('{}', { status: 401 })), { who: { wallet: 'W', owner: record.owner }, refresh: async () => undefined, prove: async () => ({ ok: false }) });
  assert.equal(declined, false);
  assert.equal(once.length, 1);
  /* Any other refusal is not asked again. */
  const other = [];
  assert.equal(await joinAgent(record, { strategy: 'steady', said: null }, async () => (other.push(1), new Response('{}', { status: 422 })), { who: { wallet: 'W', owner: record.owner }, prove: async () => assert.fail('not asked') }), false);
  assert.equal(other.length, 1);
});

test('a stock signed with the sale joins the book with the stock’s rules — the stop alone, hers where she said one; a coin with the Trader’s', async () => {
  const record = { owner: human.publicKey.toBase58(), settings: 'S', vault: 'V', policy: 'P', budget: 'B', perTrade: '1', perDay: '2', expiresAt: '3', salePolicy: 'X', held: 'C', heldDaily: '9' };
  const bodies = [];
  const fetcher = async (url, init) => (bodies.push({ url, ...JSON.parse(init.body) }), new Response(JSON.stringify({ status: 'working' }), { status: 200 }));
  const join = async (ask, rec = record) => (assert.equal(await joinAgent(rec, { said: null, coin: 'C', ...ask }, fetcher), true), bodies.at(-1));
  /* Bought only in the exchange's hours: the plan itself says it is a stock's. */
  const houred = await join({ strategy: 'steady', plan: 'steady,pace:1,hours:1', exit: true });
  assert.equal(houred.url, '/api/bots/mandate/agent');
  assert.equal(houred.exit, 'exit:1500:-:-:-', 'no half at 2x, no fade, no clock');
  assert.equal(houred.plan, 'steady,pace:1,hours:1');
  /* A stock she lets the agent buy at any hour: the ticket's own word — never the Trader's fade on a quiet weekend. */
  assert.equal((await join({ strategy: 'steady', plan: 'steady,pace:1', exit: true, stock: true })).exit, 'exit:1500:-:-:-');
  assert.equal((await join({ strategy: 'steady', exit: true, stock: true })).exit, 'exit:1500:-:-:-');
  /* «Stop 10 %» is the stop the agent sells the stock at. */
  assert.equal((await join({ strategy: 'steady', plan: 'steady,stop:1000,hours:1', exit: true, stock: true })).exit, 'exit:1000:-:-:-');
  /* A coin's budget is the one it was. */
  assert.equal((await join({ strategy: 'steady', plan: 'steady,stop:1000', exit: true })).exit, 'exit:1500:20000:2000:-');
  assert.equal((await join({ strategy: 'steady', exit: true })).exit, 'exit:1500:20000:2000:-');
  /* The ticket's word stays in the browser: the book is sent the rules, nothing else. */
  for (const body of bodies) assert.equal('stock' in body, false);
  /* A coin the Scout found joins with the Scout's rules — −35 %, half at 2x, the fade, a day; its word stays in the browser too. */
  assert.equal((await join({ strategy: 'steady', exit: true, scout: true })).exit, 'exit:3500:20000:2000:24');
  assert.equal('scout' in bodies.at(-1), false);
  /* A budget signed without the sale joins with no rules at all — a stock's too. */
  const { salePolicy: _s, held: _h, heldDaily: _d, ...plain } = record;
  assert.equal((await join({ strategy: 'steady', plan: 'steady,hours:1', stock: true }, plain)).exit, undefined);
});

test('a plain budget — regular buys of a stock among them — is proven first too; she says no: nothing reviewed, nothing signed', async () => {
  const plan = enablePlan();
  const { fetch, sent } = engine(plan);
  const who = { wallet: 'Phantom', owner: human.publicKey.toBase58() };
  let asked = 0;
  const declined = await enableAgent(who, MEDIUM, null, { fetch, sign: async () => assert.fail('no wallet prompt'), prove: async () => ((asked += 1), { ok: false, state: 'declined', message: 'Nothing was signed.' }) });
  assert.equal(declined.result.kind, 'walletNo');
  assert.equal(asked, 1, 'the proof is asked for a budget that does not sell');
  assert.equal(sent.length, 0);
  const proven = await enableAgent(who, MEDIUM, null, { fetch, sign: walletSigns, prove: async () => ((asked += 1), { ok: true }) });
  assert.deepEqual(proven.result, { kind: 'on' });
  assert.equal(asked, 2);
});

test('mainnet keeps its mandates apart from devnet’s in the browser', () => {
  assert.equal(keyFor('devnet'), 'ryntra.city.mandate.v1', 'devnet keeps the key it always had');
  assert.equal(keyFor(null), 'ryntra.city.mandate.v1');
  assert.notEqual(keyFor('mainnet'), keyFor('devnet'));
});

test('what her stop left in her vault for her other bots comes back with the answer — a malformed or empty figure never does', async () => {
  const plan = enablePlan();
  const who = { wallet: 'Phantom', owner: human.publicKey.toBase58() };
  const { record } = await enableAgent(who, MEDIUM, null, { prove: PROVEN, fetch: engine(plan).fetch, sign: walletSigns });
  for (const [kept, said] of [['20000000', { kind: 'stopped', kept: '20000000', mixed: true }], ['0', { kind: 'stopped' }], ['-5', { kind: 'stopped' }], [7, { kind: 'stopped' }], [undefined, { kind: 'stopped' }]]) {
    const { fetch: base } = engine(plan);
    const fetch = async (url, init) => {
      const answer = await base(url, init);
      if (url !== '/api/bots/mandate/stop') return answer;
      const body = await answer.json();
      return Response.json(kept === undefined ? body : { ...body, keptLamports: kept });
    };
    assert.deepEqual(await stopAgent(who, record, { fetch, sign: walletSigns }), said, String(kept));
  }
});

test('the stop says this bot\'s own share of what stayed when it knows it, «held» when nothing came home, and keeps the route\'s answer for what rides along before the wallet', async () => {
  const plan = enablePlan();
  const who = { wallet: 'Phantom', owner: human.publicKey.toBase58() };
  const { record } = await enableAgent(who, MEDIUM, null, { prove: PROVEN, fetch: engine(plan).fetch, sign: walletSigns });
  const cases = [
    [{ returnLamports: '10000000', keptLamports: '20000000', keptOwnLamports: '5000000' }, { kind: 'stopped', kept: '5000000' }, { returnLamports: '10000000', homeWrapped: false }],
    [{ returnLamports: '10000000', keptLamports: '20000000', keptOwnLamports: '0' }, { kind: 'stopped' }, { returnLamports: '10000000', homeWrapped: false }],
    [{ returnLamports: '0', keptLamports: '430000000' }, { kind: 'stopped', kept: '430000000', held: true, mixed: true }, { returnLamports: '0', homeWrapped: false }],
    [{ returnLamports: '10000000', keptLamports: '20000000', keptOwnLamports: '5000000', homeWrapped: true }, { kind: 'stopped', kept: '5000000' }, { returnLamports: '10000000', homeWrapped: true }],
    [{ returnLamports: 'x' }, { kind: 'stopped' }, { returnLamports: null, homeWrapped: false }],
  ];
  for (const [said, result, answer] of cases) {
    const { fetch: base } = engine(plan);
    const fetch = async (url, init) => {
      const reply = await base(url, init);
      if (url !== '/api/bots/mandate/stop') return reply;
      const body = await reply.json();
      return Response.json({ ...body, ...said });
    };
    /* What rides along reads the answer the moment the wallet is asked — the stop's own signer untouched. */
    let atSigning = null;
    const sign = async (input) => ((atSigning = stopAnswerOf(record.policy)), walletSigns(input));
    assert.deepEqual(await stopAgent(who, record, { fetch, sign }), result, JSON.stringify(said));
    assert.deepEqual(atSigning, answer);
  }
});

test('the slippage is read in the very bytes her wallet signs — a record that says 1 % over a policy of 99.99 % is refused before the wallet', async () => {
  const who = { wallet: 'Phantom', owner: human.publicKey.toBase58() };
  const jupiter = (slippageBps) =>
    planEnable({
      cluster: 'mainnet',
      terms: { human: human.publicKey, agent: agent.publicKey, budgetMint: new PublicKey('So11111111111111111111111111111111111111112'), perTrade: MEDIUM.perTrade, perDay: MEDIUM.perDay, slippageBps, expiresAt: NOW + BigInt(MEDIUM.days) * 86_400n, venue: { kind: 'jupiter' } },
      account: { kind: 'absent', config },
      fund: budgetFund(MEDIUM),
      nowSeconds: NOW,
      agentFeeLamports: agentNetworkOf(MEDIUM),
    });
  /* The server's answer: the record of one budget, the transactions of another. */
  const answer = (shown, signed) => async (url) =>
    url === '/api/bots/mandate/review'
      ? Response.json({ network: 'mainnet', record: recordOf(shown.mandate), transactions: signed.transactions.map((ixs) => b64(unsignedTransaction(human.publicKey, ixs, BLOCKHASH))), fundLamports: budgetFund(MEDIUM).toString(), networkLamports: agentNetworkOf(MEDIUM).toString() })
      : new Response('{}', { status: 404 });
  const asked = [];
  const sign = async (input) => (asked.push(input), { ok: false, reason: 'User rejected' });
  const swapped = await enableAgent(who, MEDIUM, null, { prove: PROVEN, fetch: answer(jupiter(100), jupiter(9_999)), sign });
  assert.equal(swapped.result.kind, 'refused');
  assert.equal(asked.length, 0, 'the wallet never saw it');
  const hers = await enableAgent(who, MEDIUM, null, { prove: PROVEN, fetch: answer(jupiter(300), jupiter(300)), sign, slippageBps: 300 });
  assert.equal(hers.result.kind, 'walletNo', 'her own 3 %, in the record and the bytes, reaches her wallet');
  assert.equal(asked.length, 1);
});
