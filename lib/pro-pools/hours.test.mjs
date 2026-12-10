import assert from "node:assert/strict";
import test from "node:test";

/*
 * A pool's day summed in hours as it is read (v8, `supabase/migrations/20261208210000_pro_pools_hours_v8.sql`).
 *
 * The rule: the day of the busiest pool is exact, whatever its pace — the sum of its 24 hours equals the day counted
 * from every one of its records, field for field — while the raw rows are only the pool's page and what is still to
 * read. A transaction listed or read again is never counted twice; an order collected before its placing is read is
 * counted by its payout, then by its placing's side once that comes; an hour turns at the UTC hour, midnight too.
 *
 * The store in memory keeps the database's own rules; where `./fixtures/database.mjs` can make a database, the same is
 * run through the migration's own functions and compared, and the migration's move of today's rows is checked too.
 */

const { createMemoryProStore, countOf, dayStartOf, hourOf, hoursFromOf, sidesIn, summaryOfCount } = await import("./store.ts");
const { createSupabaseProStore } = await import("./supabase-store.ts");
const { recordsOf } = await import("./fixtures/records.mjs");
const { addressOf, word } = await import("./fixtures/synthetic.mjs");
const { proPoolsDatabase, noDatabase: skip, SECRET } = await import("./fixtures/database.mjs");

const MAINNET = "mainnet";
const HOUR = 3_600;
const BUSY = addressOf("BUSY-BOTS");

/** A pool as the tape needs it. */
const tapePoolOf = (address, collectedIn = "tokenY") => ({
  address,
  x: { mint: "X", symbol: "X", decimals: 6, usd: 0.5 },
  y: { mint: "Y", symbol: "SOL", decimals: 9, usd: 140 },
  coin: "x",
  collectedIn,
});

/** A seeded shuffle: the order the node gives a backlog is not the order things landed. */
function shuffled(items, seed) {
  let state = seed >>> 0 || 1;
  const out = [...items];
  for (let at = out.length - 1; at > 0; at -= 1) {
    state = (state * 1103515245 + 12345) >>> 0;
    const other = state % (at + 1);
    [out[at], out[other]] = [out[other], out[at]];
  }
  return out;
}

const readOf = (pool, records) => ({ pool, signature: records.moment.signature, slot: records.moment.slot, blockTime: records.moment.blockTime, state: "read", misses: 0, records });

/** The day counted from every record of the window the hours cover: what the hours must sum to. */
function expectedDay(records, since, collectedIn, readHour) {
  const from = hoursFromOf(since);
  const inDay = records.filter((tx) => (tx.moment.blockTime === null ? readHour >= from : tx.moment.blockTime >= from));
  return countOf([...inDay].sort((a, b) => b.moment.slot - a.moment.slot || (a.moment.signature < b.moment.signature ? 1 : -1)), sidesIn(records), { coin: "x", collectedIn });
}

async function putAll(store, pool, rows, batch = 2000, holder = "holder-hours") {
  assert.ok(await store.take(MAINNET, holder, 600, 0));
  for (let at = 0; at < rows.length; at += batch) assert.ok(await store.putTxs(MAINNET, holder, rows.slice(at, at + batch), []));
  await store.free(MAINNET, holder);
}

const dayOf = (store, pool, since, collectedIn = "tokenY") => store.day(MAINNET, pool, { since, tries: 3, collectedIn });

/** A day of the busiest kind: order bots, 75 thousand transactions in 24 hours and 30 hours of them in all. */
const busyRecords = (nowS, count = 90_000) =>
  recordsOf(BUSY, { seed: 550, count, nowS, hours: 30, orders: 20_000, share: { trade: 0.55, placed: 0.35, collect: 0.3 } });

test("a day of 75 thousand transactions of one pool, read out of order in batches, is summed exactly; its raw rows are its page", async () => {
  const now = Date.parse("2026-12-08T14:37:21.000Z");
  const nowS = Math.floor(now / 1000);
  const records = busyRecords(nowS);
  const since = dayStartOf(now);
  const inDay = records.filter((tx) => tx.moment.blockTime === null || tx.moment.blockTime >= hoursFromOf(since));
  assert.ok(inDay.length >= 60_000 && inDay.length <= 90_000, `a bot pool's day: ${inDay.length}`);

  const store = createMemoryProStore(() => now);
  await putAll(store, BUSY, shuffled(records.map((tx) => readOf(BUSY, tx)), 7));
  for (const collectedIn of ["tokenY", "output"]) {
    const day = await dayOf(store, BUSY, since, collectedIn);
    const expected = expectedDay(records, since, collectedIn, hourOf(nowS));
    assert.deepEqual({ ...day, tally: { ...day.tally } }, { ...expected, pending: 0, refused: 0, truncated: false, hourly: true, from: hoursFromOf(since) }, collectedIn);
    assert.ok(day.tally.filled + day.tally.partial > 0 && day.tally.unknown > 0, "orders filled, a part, and some the events alone do not tell");
  }

  /* As the indexer sees it: whole, and the span says where its hours begin. */
  const count = await dayOf(store, BUSY, since);
  const summary = summaryOfCount(tapePoolOf(BUSY), count, { cursor: { head: "h", tail: "t", tailTime: since - 60, end: false }, checkedAt: now, newest: null }, now);
  assert.deepEqual([summary.depth.whole, summary.depth.stop, summary.stats.whole, summary.stats.from], [true, "window", true, new Date(hoursFromOf(since) * 1000).toISOString()]);

  /* The broom: the page stays — the newest hundred, the newest hundred with a trade, three hundred with an order, a hundred with an order filled — the day does not move. */
  assert.ok(await store.take(MAINNET, "broom", 600, 0));
  await store.putStates(MAINNET, "broom", [{ pool: BUSY, summary, cursor: { head: "h", tail: "t", tailTime: since - 60, end: false }, checkedAt: now, fails: 0, failedAt: null }]);
  const gone = await store.purge(MAINNET, "broom", 1, 100);
  await store.free(MAINNET, "broom");
  const left = (await store.recent(MAINNET, BUSY, { kind: "any", since: null, limit: 5000, tries: 3 })).txs.length;
  assert.ok(left <= 600 && gone === records.length - left, `the raw rows left: ${left}`);
  assert.deepEqual(await dayOf(store, BUSY, since), count, "the day is in its hours, not in the rows");
  assert.equal((await store.recent(MAINNET, BUSY, { kind: "trades", since: null, limit: 100, tries: 3 })).txs.length, 100, "the page's trades");
  assert.equal((await store.recent(MAINNET, BUSY, { kind: "orders", since: null, limit: 300, tries: 3 })).txs.length, 300, "and its orders");
  assert.equal((await store.fills(MAINNET, BUSY, { collectedIn: "tokenY", limit: 100 })).txs.length, 100, "and its filled orders");
});

/** A transaction of the busy pool with one trade, at a unix second. */
function tradeAt(blockTime, slot, overrides = {}) {
  const signature = word(`midnight:${slot}`, 88);
  const fee = { token: "y", totalRaw: "1000", lpRaw: "1000", ordersRaw: "0", protocolRaw: "0", referralRaw: "0", partnerRaw: "0" };
  const trade = { signature, slot, at: new Date(blockTime * 1000).toISOString(), side: "buy", wallet: `wallet-${slot}`, coinRaw: "5000000", quoteRaw: "1000000000", coinAmount: 5, quoteAmount: 1, price: 0.2, poolPrice: slot / 1000, fee, filled: null };
  return { moment: { signature, slot, blockTime }, trades: [{ ...trade, ...overrides }], placed: [], collects: [], created: false };
}

test("the hours turn at the UTC hour — a day across midnight counts each side of it in its own hour", async () => {
  const midnight = Date.parse("2026-12-09T00:00:00.000Z") / 1000;
  const records = [tradeAt(midnight - 3 * HOUR - 1, 1), tradeAt(midnight - 1, 2), tradeAt(midnight, 3), tradeAt(midnight + 59 * 60, 4)];
  const now = (midnight + 3_610) * 1000;
  const store = createMemoryProStore(() => now);
  await putAll(store, BUSY, records.map((tx) => readOf(BUSY, tx)));
  const trades = async (since) => (await dayOf(store, BUSY, since)).tally.trades;
  assert.equal(hourOf(midnight - 1), midnight - HOUR, "23:59:59 is the 23:00 hour");
  assert.equal(hourOf(midnight), midnight, "00:00:00 is the next day's first hour");
  assert.deepEqual([await trades(midnight), await trades(midnight - HOUR), await trades(midnight - HOUR + 1), await trades(midnight - 4 * HOUR)], [2, 3, 3, 4]);
  const day = await dayOf(store, BUSY, midnight - HOUR);
  assert.deepEqual([day.from, day.oldest, day.newest, day.tally.priceFirst, day.tally.priceLast, day.tally.wallets], [midnight - HOUR, midnight - 1, midnight + 59 * 60, 0.002, 0.004, 3]);
  /* The indexer's own window: a day at 01:00:10 starts at 01:00 yesterday — 24 hours and ten seconds, never fewer than 24. */
  const since = dayStartOf(now);
  assert.equal(hoursFromOf(since), midnight + HOUR - 24 * HOUR);
});

test("the day's hours cover all of its 24 hours — the hour its start falls in counts whole, the day is never short", async () => {
  const now = Date.parse("2026-12-08T14:37:21.000Z");
  const nowS = now / 1000;
  const since = dayStartOf(now);
  const store = createMemoryProStore(() => now);
  /* A minute into the day, earlier in the hour the day starts in, the second before that hour, and a minute ago. */
  await putAll(store, BUSY, [tradeAt(since + 60, 1), tradeAt(since - 25 * 60, 2), tradeAt(hourOf(since) - 1, 3), tradeAt(nowS - 60, 4)].map((tx) => readOf(BUSY, tx)));
  const day = await dayOf(store, BUSY, since);
  assert.equal(day.from, hourOf(since), "from the hour the day's start falls in");
  assert.ok(nowS - day.from >= 24 * HOUR && nowS - day.from < 25 * HOUR, `24 to 25 hours: ${(nowS - day.from) / HOUR}`);
  assert.deepEqual([day.transactions, day.tally.trades], [3, 3], "a trade a minute into the day counts; the one before the start's hour does not");
  const summary = summaryOfCount(tapePoolOf(BUSY), day, { cursor: { head: "h", tail: "t", tailTime: since - 60, end: false }, checkedAt: now, newest: null }, now);
  assert.deepEqual([summary.depth.whole, summary.stats.from, summary.stats.trades.count], [true, new Date(hourOf(since) * 1000).toISOString(), 3], "and the day says where its hours begin");
});

test("a transaction read twice, listed again after its row went, or twice in one write is counted once", async () => {
  const now = Date.parse("2026-12-08T10:10:00.000Z");
  const store = createMemoryProStore(() => now);
  const tx = tradeAt(now / 1000 - 600, 9);
  const row = readOf(BUSY, tx);
  const listed = { ...row, state: "unread", records: null };
  const lost = { ...row, state: "lost", misses: 1, records: null };
  await putAll(store, BUSY, [row, row, listed]);
  await putAll(store, BUSY, [row]);
  assert.equal((await dayOf(store, BUSY, now / 1000 - 86_400)).tally.trades, 1);
  /* Its row let go by the broom (a page of none): listed and read again, nothing new. */
  assert.ok(await store.take(MAINNET, "broom", 60, 0));
  assert.equal(await store.purge(MAINNET, "broom", 1, 0), 1);
  await store.free(MAINNET, "broom");
  await putAll(store, BUSY, [listed]);
  await putAll(store, BUSY, [lost]);
  assert.deepEqual(await store.unread(MAINNET, 10), [], "a transaction counted is not listed as still to read");
  await putAll(store, BUSY, [row]);
  const day = await dayOf(store, BUSY, now / 1000 - 86_400);
  assert.deepEqual([day.transactions, day.tally.trades, day.tally.coinRaw], [1, 1, "5000000"]);
});

/** One collected order of `order`: what the payout says, nothing more. */
const collectOf = (signature, slot, order, paid) => ({ signature, slot, at: null, order, owner: "owner", paidXRaw: paid.x, paidYRaw: paid.y, bonusXRaw: "0", bonusYRaw: "0", referralRaw: "0", referralToken: null, prices: 1, closed: true });

test("an order collected before its placing is read counts by its payout, then by its placing's side once that comes", async () => {
  const now = Date.parse("2026-12-08T10:10:00.000Z");
  const nowS = now / 1000;
  const store = createMemoryProStore(() => now);
  const order = word("order:late", 44);
  const collected = tradeAt(nowS - 60, 20);
  const collecting = { ...collected, trades: [], collects: [collectOf(collected.moment.signature, 20, order, { x: "0", y: "700" })] };
  await putAll(store, BUSY, [readOf(BUSY, collecting)]);
  const states = async () => {
    const { tally } = await dayOf(store, BUSY, nowS - 86_400);
    return [tally.filled, tally.partial, tally.unfilled, tally.unknown];
  };
  assert.deepEqual(await states(), [0, 0, 0, 1], "nothing back in the order's own coin and no fee: the payout does not tell");
  const placing = tradeAt(nowS - 3 * HOUR, 10);
  const placed = { ...placing, trades: [], placed: [{ signature: placing.moment.signature, slot: 10, at: null, order, owner: "owner", side: "ask", amountRaw: "100", token: "x", prices: 1, referral: false }] };
  await putAll(store, BUSY, [readOf(BUSY, placed)]);
  assert.deepEqual(await states(), [1, 0, 0, 0], "an ask paid in Y and nothing of X back: filled");
  const day = await dayOf(store, BUSY, nowS - 86_400);
  assert.deepEqual([day.transactions, day.tally.placed], [2, 1]);
});

/** Two hours of an order bot: each order placed (an ask), then collected — one in ten filled (paid in Y), the rest given back whole. */
function botRows(pool, nowS, count = 3000) {
  const rows = [];
  for (let at = 0; at < count; at += 1) {
    const order = word(`bot:${pool}:${at}`, 44);
    const placing = tradeAt(nowS - 7200 + 2 * at, 10_000 + 2 * at);
    const placed = { ...placing, trades: [], placed: [{ signature: placing.moment.signature, slot: placing.moment.slot, at: null, order, owner: "bot", side: "ask", amountRaw: "100", token: "x", prices: 1, referral: false }] };
    const collecting = tradeAt(nowS - 7199 + 2 * at, 10_001 + 2 * at);
    const paid = at % 10 === 0 ? { x: "0", y: "700" } : { x: "100", y: "0" };
    const collected = { ...collecting, trades: [], collects: [collectOf(collecting.moment.signature, collecting.moment.slot, order, paid)] };
    rows.push(readOf(pool, placed), readOf(pool, collected));
  }
  return rows;
}

test("an order bot's filled orders stay for its page — the broom keeps its newest hundred with an order filled, apart from its placings", async () => {
  const now = Date.parse("2026-12-08T10:10:00.000Z");
  const nowS = now / 1000;
  const store = createMemoryProStore(() => now);
  await putAll(store, BUSY, botRows(BUSY, nowS));
  const fills = async () => (await store.fills(MAINNET, BUSY, { collectedIn: "tokenY", limit: 100 })).txs.length;
  assert.equal(await fills(), 100, "before the broom: the newest hundred filled");
  assert.ok(await store.take(MAINNET, "broom", 600, 0));
  await store.putStates(MAINNET, "broom", [{ pool: BUSY, summary: null, cursor: { head: "h", tail: "t", tailTime: nowS - 86_400, end: false }, checkedAt: now, fails: 0, failedAt: null }]);
  await store.purge(MAINNET, "broom", 1, 100);
  await store.free(MAINNET, "broom");
  assert.equal(await fills(), 100, "after it too — not the fifteen among its newest three hundred rows with an order");
  assert.equal((await dayOf(store, BUSY, nowS - 86_400)).tally.filled, 300, "and the day counts every one filled");
});

/* ── the database's own functions ─────────────────────────────────────────────────────────────────────────────────── */

const SQL_MIGRATIONS = ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8"];

test("the day the migration's functions sum equals the store in memory's, for a day of 75 thousand transactions", { skip }, async () => {
  const db = await proPoolsDatabase(SQL_MIGRATIONS);
  try {
    const store = createSupabaseProStore(db.rpc(SECRET));
    const nowS = Math.floor(Date.now() / 1000);
    /* Every transaction with its time: the hour of one without time is the hour it is read, on each store's own clock. */
    const records = busyRecords(nowS).map((tx) => (tx.moment.blockTime === null ? { ...tx, moment: { ...tx.moment, blockTime: nowS - 7 * HOUR } } : tx));
    const rows = shuffled(records.map((tx) => readOf(BUSY, tx)), 11);
    const memory = createMemoryProStore();
    await putAll(memory, BUSY, rows);
    await putAll(store, BUSY, rows);
    /* Read again, listed again: nothing more counted. */
    await putAll(store, BUSY, rows.slice(0, 3000).concat(rows.slice(3000, 5000).map((row) => ({ ...row, state: "unread", records: null }))));
    const since = nowS - 24 * HOUR;
    for (const collectedIn of ["tokenY", "output"]) {
      const [sql, mem] = [await dayOf(store, BUSY, since, collectedIn), await dayOf(memory, BUSY, since, collectedIn)];
      assert.deepEqual(sql, mem, collectedIn);
      assert.deepEqual({ ...sql, pending: 0, refused: 0 }, { ...expectedDay(records, since, collectedIn, 0), pending: 0, refused: 0, truncated: false, hourly: true, from: hoursFromOf(since) });
    }
    const [{ hours, seen }] = await db.query(`select (select count(*)::int from private.pro_pool_hours) as hours, (select count(*)::int from private.pro_pool_seen) as seen`);
    assert.deepEqual([hours <= 31, seen], [true, records.length], "about thirty hours, one key a transaction");

    /* The broom: the page stays, the day does not move. */
    const before = await dayOf(store, BUSY, since);
    const holder = "broom-sql";
    await db.query(`select public.pro_pool_lease_take($1, 'mainnet', $2, 600, 0)`, [SECRET, holder]);
    await db.query(`select public.pro_pool_state_put($1, 'mainnet', $2, $3::jsonb)`, [SECRET, holder, JSON.stringify([{ pool: BUSY, summary: null, head: null, tail: null, tailTime: null, end: false, checkedAt: null, fails: 0, failedAt: null }])]);
    let purged = 0;
    for (let pass = 0; pass < 30; pass += 1) {
      const gone = await store.purge(MAINNET, holder, 1, 100);
      purged += gone;
      if (gone < 5000) break;
    }
    const [{ left, trades, orders }] = await db.query(`select count(*)::int as left, (count(*) filter (where has_trade))::int as trades, (count(*) filter (where has_order))::int as orders from private.pro_pool_txs`);
    assert.ok(left <= 600 && trades >= 100 && orders >= 300 && purged === records.length - left, JSON.stringify({ left, trades, orders, purged }));
    assert.deepEqual(await dayOf(store, BUSY, since), before);
    const fills = await store.fills(MAINNET, BUSY, { collectedIn: "tokenY", limit: 20 });
    assert.ok(fills.txs.length > 0 && fills.sides.size > 0, "the page's filled orders, with the sides of their placings");
  } finally {
    await db.close();
  }
});

test("across midnight, twice read, and collected before placed — the same as the store in memory", { skip }, async () => {
  const db = await proPoolsDatabase(SQL_MIGRATIONS);
  try {
    const store = createSupabaseProStore(db.rpc(SECRET));
    const memory = createMemoryProStore();
    const midnight = Math.floor(Date.now() / 1000 / 86_400) * 86_400;
    const order = word("order:late:sql", 44);
    const collect = { ...tradeAt(midnight + 30, 30), trades: [], collects: [collectOf(word("midnight:30", 88), 30, order, { x: "0", y: "700" })] };
    const placing = tradeAt(midnight - 2 * HOUR, 5);
    const placed = { ...placing, trades: [], placed: [{ signature: placing.moment.signature, slot: 5, at: null, order, owner: "owner", side: "ask", amountRaw: "100", token: "x", prices: 1, referral: false }] };
    const batches = [[tradeAt(midnight - 3 * HOUR - 1, 1), tradeAt(midnight - 1, 2), tradeAt(midnight - 1, 2), collect], [tradeAt(midnight, 3), tradeAt(midnight + 59 * 60, 4), tradeAt(midnight - 1, 2)], [placed]];
    for (const batch of batches) {
      await putAll(store, BUSY, batch.map((tx) => readOf(BUSY, tx)));
      await putAll(memory, BUSY, batch.map((tx) => readOf(BUSY, tx)));
      for (const since of [midnight, midnight - HOUR, midnight - HOUR + 1, midnight - 4 * HOUR]) assert.deepEqual(await dayOf(store, BUSY, since), await dayOf(memory, BUSY, since), `since ${since - midnight}`);
    }
    const day = await dayOf(store, BUSY, midnight - HOUR);
    assert.deepEqual([day.transactions, day.tally.trades, day.tally.filled, day.tally.unknown, day.from], [4, 3, 1, 0, midnight - HOUR]);
  } finally {
    await db.close();
  }
});

test("the migration moves today's rows into hours — the day it counts is the day v7 counted", { skip }, async () => {
  const db = await proPoolsDatabase(SQL_MIGRATIONS.slice(0, 7));
  try {
    const store = createSupabaseProStore(db.rpc(SECRET));
    const nowS = Math.floor(Date.now() / 1000);
    const pools = ["MOVE-A", "MOVE-B", "MOVE-C"].map(addressOf);
    const fills = [];
    for (const [at, pool] of pools.entries()) {
      const records = recordsOf(pool, { seed: 40 + at, count: 3000, nowS, hours: 30, orders: 600, share: { trade: 0.6, placed: 0.3, collect: 0.3 } }).map((tx) => (tx.moment.blockTime === null ? { ...tx, moment: { ...tx.moment, blockTime: nowS - 5 * HOUR } } : tx));
      const rows = records.map((tx, index) => (index % 97 === 0 ? { ...readOf(pool, tx), state: "unread", records: null } : readOf(pool, tx)));
      await putAll(store, pool, rows);
      fills.push(pool);
    }
    /* v7 counts the day from its rows; an hour's edge as the span's start, so both count the same span. */
    const since = Math.floor(nowS / HOUR) * HOUR - 23 * HOUR;
    const old = [];
    for (const pool of pools) for (const collectedIn of ["tokenY", "output"]) old.push(await dayOf(store, pool, since, collectedIn));
    const oldFills = [];
    for (const pool of pools) oldFills.push(await store.fills(MAINNET, pool, { collectedIn: "output", limit: 30 }));

    await db.apply("v8");
    const moved = createSupabaseProStore(db.rpc(SECRET));
    let at = 0;
    for (const pool of pools)
      for (const collectedIn of ["tokenY", "output"]) {
        const day = await dayOf(moved, pool, since, collectedIn);
        assert.deepEqual(day, { ...old[at], hourly: true, from: since }, `${pool} ${collectedIn}`);
        at += 1;
      }
    for (const [index, pool] of pools.entries()) {
      const now = await moved.fills(MAINNET, pool, { collectedIn: "output", limit: 30 });
      assert.deepEqual(now.txs.map((tx) => tx.moment.signature), oldFills[index].txs.map((tx) => tx.moment.signature), "the same filled orders on the page");
    }
    /* Read again after the move — those read before it: nothing counted twice. */
    const again = recordsOf(pools[0], { seed: 40, count: 3000, nowS, hours: 30, orders: 600, share: { trade: 0.6, placed: 0.3, collect: 0.3 } }).filter((tx, index) => tx.moment.blockTime !== null && index % 97 !== 0);
    await putAll(moved, pools[0], again.map((tx) => readOf(pools[0], tx)));
    assert.deepEqual(await dayOf(moved, pools[0], since), { ...old[0], hourly: true, from: since }, "read again: the same day");
    /* The file run a second time: it changes nothing and counts nothing twice. */
    await db.apply("v8");
    at = 0;
    for (const pool of pools)
      for (const collectedIn of ["tokenY", "output"]) {
        assert.deepEqual(await dayOf(moved, pool, since, collectedIn), { ...old[at], hourly: true, from: since }, `run again: ${pool} ${collectedIn}`);
        at += 1;
      }
  } finally {
    await db.close();
  }
});

test("a pool v7 kept at its newest ten thousand rows — moved, its day says «≥» until the hour of its oldest row kept leaves it", { skip }, async () => {
  const db = await proPoolsDatabase(SQL_MIGRATIONS.slice(0, 7));
  try {
    const store = createSupabaseProStore(db.rpc(SECRET));
    const nowS = Math.floor(Date.now() / 1000);
    const pool = addressOf("MOVE-CAPPED");
    /* Fourteen thousand transactions in twenty hours: v7's broom keeps the newest ten thousand, the first hours of the day go. */
    const records = recordsOf(pool, { seed: 77, count: 14_000, nowS, hours: 20, orders: 2_000, share: { trade: 0.6, placed: 0.3, collect: 0.3 } }).filter((tx) => tx.moment.blockTime !== null);
    await putAll(store, pool, records.map((tx) => readOf(pool, tx)));
    const holder = "broom-v7";
    await db.query(`select public.pro_pool_lease_take($1, 'mainnet', $2, 600, 0)`, [SECRET, holder]);
    await db.query(`select public.pro_pool_state_put($1, 'mainnet', $2, $3::jsonb)`, [SECRET, holder, JSON.stringify([{ pool, summary: null, head: null, tail: null, tailTime: null, end: false, checkedAt: null, fails: 0, failedAt: null }])]);
    for (let pass = 0; pass < 5; pass += 1) if ((await store.purge(MAINNET, holder, 1, 100)) === 0) break;
    const [{ kept, oldest }] = await db.query(`select count(*)::int as kept, floor(extract(epoch from min(block_time)))::int as oldest from private.pro_pool_txs where pool = $1`, [pool]);
    assert.equal(kept, 10_000, "v7 keeps the newest ten thousand");
    const since = nowS - 24 * HOUR;
    const before = await dayOf(store, pool, since);

    await db.apply("v8");
    const moved = createSupabaseProStore(db.rpc(SECRET));
    const day = await dayOf(moved, pool, since);
    assert.deepEqual([day.hourly, day.transactions, day.truncated], [true, before.transactions, true], "what is kept, as a floor: the start of its day is gone");
    const summary = summaryOfCount(tapePoolOf(pool), day, { cursor: { head: "h", tail: "t", tailTime: since - 60, end: false }, checkedAt: nowS * 1000, newest: null }, nowS * 1000);
    assert.equal(summary.depth.whole, false, "«≥», never a whole day");
    /* A day that begins after the hour of the oldest row kept has every one of its hours summed: whole. */
    assert.equal((await dayOf(moved, pool, hourOf(Number(oldest)) + HOUR)).truncated, false);
  } finally {
    await db.close();
  }
});

test("a read row v7's put wrote after waiting on the migration is counted by the broom before it goes — never lost from the day", { skip }, async () => {
  const db = await proPoolsDatabase(SQL_MIGRATIONS);
  try {
    const store = createSupabaseProStore(db.rpc(SECRET));
    const nowS = Math.floor(Date.now() / 1000);
    const pool = addressOf("ACROSS");
    await putAll(store, pool, [tradeAt(nowS - 600, 41), tradeAt(nowS - 500, 42)].map((tx) => readOf(pool, tx)));
    /* What v7's put does once the migration's lock lets it go: the row written read, no key remembered, nothing in its hour. */
    const late = tradeAt(nowS - 400, 43);
    await db.query(
      `insert into private.pro_pool_txs (network, pool, signature, slot, block_time, state, misses, records, seen_at, read_at) values ('mainnet', $1, $2, $3, to_timestamp($4), 'read', 0, $5::jsonb, now(), now())`,
      [pool, late.moment.signature, late.moment.slot, late.moment.blockTime, JSON.stringify(late)],
    );
    const since = nowS - 24 * HOUR;
    assert.equal((await dayOf(store, pool, since)).tally.trades, 2, "not in its hour yet");
    await db.query(`select public.pro_pool_lease_take($1, 'mainnet', $2, 600, 0)`, [SECRET, "broom-across"]);
    for (let pass = 0; pass < 3; pass += 1) await store.purge(MAINNET, "broom-across", 1, 0);
    const day = await dayOf(store, pool, since);
    assert.deepEqual([day.transactions, day.tally.trades, day.tally.coinRaw], [3, 3, "15000000"], "counted once, by the broom");
    const [{ left }] = await db.query(`select count(*)::int as left from private.pro_pool_txs where pool = $1`, [pool]);
    assert.equal(left, 0, "a page of none: every row went, each once counted");
  } finally {
    await db.close();
  }
});

test("an alarm tells when it changes, not each check; the store's health counts every table", { skip }, async () => {
  const db = await proPoolsDatabase(SQL_MIGRATIONS);
  try {
    const store = createSupabaseProStore(db.rpc(SECRET));
    const seen = [];
    for (const on of [false, false, true, true, true, false, false, true]) seen.push((await store.alarm(MAINNET, "db-size", on)).changed);
    assert.deepEqual(seen, [false, false, true, false, false, true, false, true]);
    assert.equal((await createSupabaseProStore(db.rpc("not-the-secret")).alarm(MAINNET, "db-size", true).catch(() => "refused")), "refused");
    const health = await store.health(MAINNET);
    assert.deepEqual(Object.keys(health.tables).sort(), ["hours", "loose", "orders", "seen", "txs"]);
    assert.equal(health.tableBytes, Object.values(health.tables).reduce((sum, bytes) => sum + bytes, 0));
  } finally {
    await db.close();
  }
});
