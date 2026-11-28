import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DUST_LAMPORTS, EDGE_FEE_LAMPORTS, TOKEN_ACCOUNT_RENT, WSOL, addPlan, arrivedOf, backPlan, movedNothing, solBack, walletMints } from "./plan.ts";
import { SOL, addFromPrivate, againOf, backToPrivate, hideAgain } from "./flow.ts";
import { ALONG_UNSURE, presignedPocket } from "./presigned.ts";

/* «Earn» from the private balance: the plan before anything is signed, and the order of the steps — out of
   the private balance, the pool, back in — with every break leaving the coins on the person's own wallet, nothing taken
   out twice and nothing hidden that was there before. */

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (p) => readFileSync(join(REPO, p), "utf8");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const STOCK = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const CHAIN = "solana:test";
const SOL_1 = 1_000_000_000n;
const FEE = 5_000n;

/**
 * A private balance, a pool and a wallet that keep a log of each step, in order. `lost` — the step's answer is lost
 * after it landed (the chain has it, the store says it failed); `refuse` — refused before anything was sent.
 */
function stand({ phase = "ready", privateSol = 2n * SOL_1, pool = { kind: "done", signatures: ["pool-1"] }, wallet = { sol: 500_000_000n, tokens: {} }, paid = { sol: 0n, tokens: {} }, takes = (m) => m === USDC, out = "ok", hideAs = () => "ok", lag = 0 } = {}) {
  const log = [];
  let state = phase;
  let held = { sol: wallet.sol, tokens: { ...wallet.tokens } };
  let failure = null;
  let n = 0;
  let reads = 0;
  const step = (kind, apply) => {
    if (kind === "refuse") {
      failure = "WALLET_REFUSED";
      return null;
    }
    apply();
    if (kind === "lost") {
      failure = "SEND_FAILED";
      return null;
    }
    failure = null;
    return `sig-${++n}`;
  };
  const deps = {
    pocket: {
      phase: () => state,
      open: async () => {
        log.push("open");
        state = "ready";
      },
      sol: () => privateSol,
      giveBack: async (lamports) => {
        log.push(`out ${lamports}`);
        return step(out, () => {
          held = { ...held, sol: held.sol + lamports - FEE };
        });
      },
      hide: async (amount, mint) => {
        log.push(`hide ${amount} ${mint ?? SOL}`);
        return step(hideAs(mint ?? SOL), () => {
          if (mint) held = { ...held, tokens: { ...held.tokens, [mint]: held.tokens[mint] - amount } };
          else held = { ...held, sol: held.sol - amount - FEE };
        });
      },
      failure: () => failure,
    },
    pool: async () => {
      log.push("pool");
      if (pool.kind === "done" || pool.kind === "partial") {
        held = { sol: held.sol + paid.sol, tokens: { ...held.tokens } };
        for (const [mint, amount] of Object.entries(paid.tokens)) held.tokens[mint] = (held.tokens[mint] ?? 0n) + amount;
        reads = 0;
      }
      return pool;
    },
    wallet: {
      // `lag` — how many reads after the pool still show the wallet as it was.
      snapshot: async (mints) => {
        const shown = log.includes("pool") && reads++ < lag ? before : held;
        return { sol: shown.sol, tokens: Object.fromEntries(mints.map((m) => [m, shown.tokens[m] ?? 0n])) };
      },
      takes: async (mint) => takes(mint),
    },
    sleep: async () => undefined,
    on: (s) => log.push(`· ${s}`),
  };
  const before = { sol: wallet.sol, tokens: { ...wallet.tokens } };
  return { deps, log, held: () => held, give: (coins) => (held = { sol: held.sol + (coins.sol ?? 0n), tokens: { ...held.tokens, ...coins.tokens } }) };
}

const addAsk = (over = {}) => ({ lamports: SOL_1, walletSol: 500_000_000n, reserve: 30_000_000n, poolChain: CHAIN, ringChain: CHAIN, ...over });
const backAsk = (flow, mints) => ({ flow, mints, poolChain: CHAIN, ringChain: CHAIN });

test("the add's plan: the amount out, plus only the costs the wallet lacks; refused before anything is signed", () => {
  const base = { lamports: SOL_1, privateSol: 2n * SOL_1, walletSol: 500_000_000n, reserve: 30_000_000n, poolChain: CHAIN, ringChain: CHAIN };
  assert.deepEqual(addPlan(base), { kind: "go", out: SOL_1, topUp: 0n }, "the wallet's open SOL pays the costs");
  const thin = addPlan({ ...base, walletSol: 110_000_000n - 100_000_000n + EDGE_FEE_LAMPORTS });
  assert.deepEqual(thin, { kind: "go", out: SOL_1 + 20_000_000n, topUp: 20_000_000n });
  assert.equal(addPlan({ ...base, walletSol: EDGE_FEE_LAMPORTS - 1n }).code, "FEES", "the withdrawal's own fee is the wallet's");
  assert.equal(addPlan({ ...base, walletSol: null }).code, "FEES", "an unread wallet is taken to hold nothing");
  assert.equal(addPlan({ ...base, privateSol: SOL_1 / 2n }).code, "SHORT");
  assert.equal(addPlan({ ...base, poolChain: "solana:other" }).code, "ELSEWHERE");
  assert.equal(addPlan({ ...base, lamports: null }).code, "AMOUNT");
  assert.equal(addPlan({ ...base, lamports: 0n }).code, "AMOUNT");
  // No ceiling of ours: a hundred SOL goes as one.
  assert.equal(addPlan({ ...base, lamports: 100n * SOL_1, privateSol: 200n * SOL_1 }).kind, "go");
});

test("add: open → out of the private balance → the pool; done", async () => {
  const s = stand({ phase: "locked" });
  const end = await addFromPrivate(s.deps, addAsk());
  assert.equal(end.kind, "done");
  assert.equal(end.out, "sig-1");
  assert.deepEqual(end.pool, ["pool-1"]);
  assert.deepEqual(s.log, ["· open", "open", "· out", `out ${SOL_1}`, "· pool", "pool"]);
});

test("add: a refusal says so before anything is signed — nothing out, no pool", async () => {
  for (const [over, ask, code] of [[{ privateSol: 1n }, {}, "SHORT"], [{}, { walletSol: 0n }, "FEES"], [{}, { poolChain: "solana:x" }, "ELSEWHERE"]]) {
    const s = stand(over);
    assert.deepEqual(await addFromPrivate(s.deps, addAsk(ask)), { kind: "nothing", flow: "add", code });
    assert.ok(!s.log.some((l) => l.startsWith("out") || l === "pool"), s.log.join(", "));
  }
  assert.equal((await addFromPrivate(stand({ phase: "off" }).deps, addAsk())).code, "POCKET");
  const refused = stand({ out: "refuse" });
  assert.deepEqual(await addFromPrivate(refused.deps, addAsk()), { kind: "nothing", flow: "add", code: "WALLET_REFUSED" });
  assert.ok(!refused.log.includes("pool"), "no pool after a «Return» that did not land");
});

test("add: a «Return» whose answer was lost is read on the chain — landed goes on, unseen takes nothing out again", async () => {
  const lost = stand({ out: "lost" });
  const end = await addFromPrivate(lost.deps, addAsk());
  assert.equal(end.kind, "done", "the chain shows the SOL came out: the pool goes on");
  assert.equal(end.out, null);
  // Nothing landed and the answer was not a refusal: the chain does not show it — UNSURE, never a second «Return».
  const s = stand({ out: "lost" });
  s.deps.pocket.giveBack = async (l) => {
    s.log.push(`out ${l}`);
    return null;
  };
  s.deps.pocket.failure = () => "SEND_FAILED";
  const unseen = await addFromPrivate(s.deps, addAsk());
  assert.equal(unseen.code, "UNSURE");
  assert.equal(unseen.taken, SOL_1, "counted as taken: the next press reads the wallet first");
  assert.ok(!s.log.includes("pool"));
});

test("add: the pool stops after the SOL came out — it is on the person's own wallet; a second press does not take it out again", async () => {
  const s = stand({ pool: { kind: "stopped" } });
  const end = await addFromPrivate(s.deps, addAsk());
  assert.equal(end.kind, "wallet");
  assert.deepEqual(end.onWallet, [{ mint: SOL, amount: SOL_1 }]);
  assert.equal(end.floor.sol, 500_000_000n, "the wallet as it was before the flow");
  s.deps.pool = async () => ({ kind: "done", signatures: ["pool-2"] });
  const second = await addFromPrivate(s.deps, addAsk({ walletSol: s.held().sol, before: { floor: end.floor, taken: end.taken } }));
  assert.equal(second.kind, "done");
  assert.equal(s.log.filter((l) => l.startsWith("out")).length, 1, "nothing taken out twice");
  // The engine's store holds another pool than the one pressed: nothing signed, the SOL stays on the wallet.
  const moved = stand({ pool: { kind: "stopped", code: "MOVED" } });
  assert.equal((await addFromPrivate(moved.deps, addAsk())).kind, "wallet");
  // Not known yet, or in part: the pool's card reads it; nothing is hidden over coins still landing.
  for (const kind of ["unknown", "partial"]) {
    const t = stand({ pool: kind === "unknown" ? { kind } : { kind, signatures: ["p"] } });
    const e = await addFromPrivate(t.deps, addAsk());
    assert.equal(e.kind, "pool");
    assert.equal(e.pool, kind);
    assert.ok(!t.log.some((l) => l.startsWith("hide")));
  }
});

test("«Back to private balance» hides only what came since the flow began — never the person's open money from before, however often", async () => {
  const s = stand({ pool: { kind: "stopped" }, wallet: { sol: 3n * SOL_1, tokens: {} } });
  const end = await addFromPrivate(s.deps, addAsk({ walletSol: 3n * SOL_1 }));
  assert.equal(end.kind, "wallet");
  const first = await hideAgain(s.deps, end);
  assert.equal(first.hidden.length, 1);
  assert.ok(first.hidden[0].amount <= SOL_1 && first.hidden[0].amount > SOL_1 - 2n * FEE - 1n, `about what came out: ${first.hidden[0].amount}`);
  const second = await hideAgain(s.deps, end);
  assert.deepEqual(second.hidden, [], "pressed again: nothing more goes in");
  assert.ok(s.held().sol >= 3n * SOL_1 - 3n * FEE, "the open money from before stays on the wallet");
});

test("fees and leave: the pool → what arrived → each coin the private balance takes back in, SOL last; a stock stays", async () => {
  const mints = walletMints(USDC, STOCK);
  const s = stand({ paid: { sol: 60_000_000n, tokens: { [USDC]: 3_400_000n, [STOCK]: 12n } } });
  const end = await backToPrivate(s.deps, backAsk("exit", mints));
  assert.equal(end.kind, "done");
  assert.deepEqual(end.hidden.map((h) => [h.mint, h.amount]), [[USDC, 3_400_000n], [SOL, 60_000_000n]]);
  assert.deepEqual(end.stays, [{ mint: STOCK, amount: 12n, why: "ring" }]);
  assert.deepEqual(s.log.filter((l) => !l.startsWith("·")), ["pool", "hide 3400000 " + USDC, "hide 60000000 SOL"]);
  // A wallet that shows the pool's payment only on the third read: still found, still hidden.
  const slow = stand({ paid: { sol: 0n, tokens: { [USDC]: 1_000_000n } }, lag: 2 });
  assert.deepEqual((await backToPrivate(slow.deps, backAsk("claim", [USDC]))).hidden.map((h) => h.amount), [1_000_000n]);
  assert.equal((await backToPrivate(stand().deps, { ...backAsk("claim", [USDC]), poolChain: "solana:x" })).code, "ELSEWHERE");
});

test("fees and leave: nothing landed — nothing hidden; not known yet — never hidden over; nothing shows — «Back» stays offered", async () => {
  const stopped = stand({ pool: { kind: "stopped" } });
  assert.deepEqual(await backToPrivate(stopped.deps, backAsk("claim", [USDC])), { kind: "nothing", flow: "claim", code: "POOL" });
  const unknown = stand({ pool: { kind: "unknown" } });
  assert.equal((await backToPrivate(unknown.deps, backAsk("claim", [USDC]))).kind, "pool");
  for (const s of [stopped, unknown]) assert.ok(!s.log.some((l) => l.startsWith("hide")));
  const empty = stand({ paid: { sol: 0n, tokens: {} } });
  const end = await backToPrivate(empty.deps, backAsk("claim", [USDC]));
  assert.equal(end.kind, "wallet");
  assert.deepEqual(end.onWallet, []);
  // It shows later: «Back to private balance» brings exactly that.
  empty.give({ tokens: { [USDC]: 2_000_000n } });
  assert.deepEqual((await hideAgain(empty.deps, end)).hidden.map((h) => [h.mint, h.amount]), [[USDC, 2_000_000n]]);
  // SOL dust is not worth its own fee.
  const dust = stand({ paid: { sol: DUST_LAMPORTS - 1n, tokens: {} } });
  assert.deepEqual((await backToPrivate(dust.deps, backAsk("claim", [USDC]))).hidden, []);
});

test("fees and leave: a «Hide» refused leaves its coin on the wallet; a «Hide» whose answer was lost is read on the chain and never sent twice", async () => {
  let refuse = true;
  const s = stand({ paid: { sol: 40_000_000n, tokens: { [USDC]: 2_000_000n } }, hideAs: (m) => (refuse && m === USDC ? "refuse" : "ok") });
  const end = await backToPrivate(s.deps, backAsk("claim", [USDC, WSOL]));
  assert.equal(end.kind, "wallet");
  assert.deepEqual(end.onWallet, [{ mint: USDC, amount: 2_000_000n }]);
  assert.deepEqual(end.hidden.map((h) => h.mint), [SOL]);
  refuse = false;
  const again = await hideAgain(s.deps, end);
  assert.deepEqual(again.hidden.map((h) => [h.mint, h.amount]), [[USDC, 2_000_000n]], "only the coin still there; the SOL already went in");

  const lost = stand({ paid: { sol: 40_000_000n, tokens: { [USDC]: 2_000_000n } }, hideAs: () => "lost" });
  const after = await backToPrivate(lost.deps, backAsk("claim", [USDC]));
  assert.equal(after.kind, "done");
  assert.deepEqual(after.hidden.map((h) => [h.mint, h.signature]), [[USDC, null], [SOL, null]]);
  assert.equal(lost.log.filter((l) => l.startsWith("hide")).length, 2, "each «Hide» sent once");
});

test("a second press after a step unseen or a pool not answered reads the wallet first: nothing leaves the private balance twice", async () => {
  // The «Return» landed, its answer was lost, the chain showed it only after the reads: UNSURE, counted as taken.
  const s = stand();
  let landing = null;
  s.deps.pocket.giveBack = async (l) => {
    s.log.push(`out ${l}`);
    landing = l;
    return null;
  };
  s.deps.pocket.failure = () => "SEND_FAILED";
  const first = await addFromPrivate(s.deps, addAsk());
  assert.equal(first.code, "UNSURE");
  assert.equal(first.taken, SOL_1);
  assert.ok(againOf(first), "«Back to private balance» offered: it hides only what came since, never more than taken");
  s.give({ sol: landing - FEE }); // the chain shows it now
  const second = await addFromPrivate(s.deps, addAsk({ walletSol: s.held().sol, before: { floor: first.floor, taken: first.taken } }));
  assert.equal(second.kind, "done");
  assert.equal(s.log.filter((l) => l.startsWith("out")).length, 1, "the second press used the SOL already out");
  // The pool did not answer; it failed after all: the second press takes nothing out again.
  const t = stand({ pool: { kind: "unknown" } });
  const unknown = await addFromPrivate(t.deps, addAsk());
  assert.equal(unknown.kind, "pool");
  assert.equal(unknown.taken, SOL_1);
  t.deps.pool = async () => ({ kind: "done", signatures: ["pool-2"] });
  assert.equal((await addFromPrivate(t.deps, addAsk({ walletSol: t.held().sol, before: { floor: unknown.floor, taken: unknown.taken } }))).kind, "done");
  assert.equal(t.log.filter((l) => l.startsWith("out")).length, 1);
});

test("«Back to private balance» never takes in what arrived later than the break, unasked", async () => {
  const s = stand({ pool: { kind: "stopped" } });
  const end = await addFromPrivate(s.deps, addAsk());
  s.give({ sol: 5n * SOL_1 }); // a payment from elsewhere, after the break
  const way = againOf(end);
  const kept = await hideAgain(s.deps, way, way.cap);
  assert.equal(kept.hidden.length, 1);
  assert.ok(kept.hidden[0].amount <= SOL_1, `capped at what the add took out: ${kept.hidden[0].amount}`);
  assert.equal(againOf({ kind: "done", flow: "add", floor: end.floor, mints: [], out: null, pool: [], hidden: [], stays: [] }), null);
  assert.equal(againOf({ kind: "nothing", flow: "add", code: "SHORT" }), null);
});

test("what arrived, what goes back, and the SOL kept for its own fee", () => {
  const before = { sol: 100n, tokens: { [USDC]: 5n, [WSOL]: 0n } };
  const after = { sol: 90n, tokens: { [USDC]: 9n, [WSOL]: 7n } };
  assert.deepEqual(arrivedOf(before, after), { sol: 0n, tokens: [{ mint: USDC, amount: 4n }, { mint: WSOL, amount: 7n }] });
  const plan = backPlan(arrivedOf(before, after), () => true);
  assert.deepEqual(plan.tokens, [{ mint: USDC, amount: 4n }]);
  assert.deepEqual(plan.stays, [{ mint: WSOL, amount: 7n, why: "ring" }], "wrapped SOL stays: the private balance holds SOL as SOL");
  assert.equal(solBack(1_000n, 5_000_000n), 1_000n);
  assert.equal(solBack(SOL_1, EDGE_FEE_LAMPORTS + 10n), 10n);
  assert.equal(solBack(SOL_1, EDGE_FEE_LAMPORTS), 0n);
  assert.deepEqual(walletMints(USDC, USDC), [USDC]);
  for (const code of ["WALLET_REFUSED", "WALLET_SWITCHED", "GATE_PAUSED", "KEYS_REFUSED", "TOO_SMALL"]) assert.ok(movedNothing(code), code);
  for (const code of ["SEND_FAILED", "UNKNOWN", null]) assert.ok(!movedNothing(code), String(code));
});

test("the private earn files keep to the private balance's rules: no key, no storage, no other route, the relay's reads only", () => {
  for (const path of ["lib/privacy/earn/plan.ts", "lib/privacy/earn/flow.ts", "lib/privacy/earn/read.ts", "terminal/earn/private/usePrivateEarn.ts", "terminal/earn/private/PrivateEarn.tsx", "terminal/earn/private/held.ts"]) {
    const code = read(path).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(code, /localStorage|sessionStorage|console\.|track\(|HELIUS_|api-key=/, path);
    assert.doesNotMatch(code, /fetch\(|['"`]\/api\//, `${path}: no route but the relay`);
  }
  const reads = read("lib/privacy/earn/read.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  const methods = [...reads.matchAll(/\.(get[A-Za-z]+)\(/g)].map((m) => m[1]);
  for (const m of methods) assert.ok(["getAccountInfo", "getBalance"].includes(m), `${m}: the relay lets through only its own calls`);
  // The flow builds nothing: every move is the private balance's own step or the engine's.
  assert.doesNotMatch(read("lib/privacy/earn/flow.ts"), /build[A-Z][A-Za-z]*Transaction|signWire|sendTransaction/);
  // The engine signs only the target pressed, and the ticket holds still while a flow runs.
  const store = read("terminal/earn/private/usePrivateEarn.ts");
  assert.match(store, /if \(!holdsTarget\(usePier\.getState\(\), target, pool\)\) return \{ kind: 'stopped', code: 'MOVED' \};\n\s+if \(!reviewOf\(/);
  assert.match(store, /holdForPrivateFlow\(true\);[\s\S]*finally \{\n\s+holdForPrivateFlow\(false\);/);
  assert.match(read("terminal/earn/ticket.ts"), /if \(privateFlowRunning\(\)\) return true;/);
});

/* Deposits signed beside a step (a grid's «Stop»): sent only for what arrived, the rest by the private balance's
   own «Hide», never more than arrived and never a second deposit of a coin whose answer was lost. */

/** The stand's private balance, with deposits signed beforehand: `sendAs` — how each deposit's sending ends. */
function presignedStand(over, deposits, sendAs = () => "ok") {
  const s = stand(over);
  const sent = [];
  const send = async (deposit) => {
    s.log.push(`send ${deposit.amount} ${deposit.mint}`);
    const now = s.held();
    if (deposit.mint === SOL) s.give({ sol: -(deposit.amount + FEE) });
    else s.give({ tokens: { [deposit.mint]: now.tokens[deposit.mint] - deposit.amount } });
    if (sendAs(deposit) === "lost") throw new Error("lost");
    sent.push(deposit);
    return `along-${sent.length}`;
  };
  const list = deposits.map((d) => ({ ...d, unsigned: "u", signed: "s" }));
  s.deps = { ...s.deps, pocket: presignedPocket(s.deps.pocket, () => list, send) };
  return { ...s, sent };
}

test("presigned: a deposit that fits what arrived goes with no new signature; what arrived beyond it goes in by the own «Hide»", async () => {
  const s = presignedStand({ paid: { sol: 500_000_000n, tokens: { [USDC]: 3_000_000n } } }, [
    { mint: USDC, amount: 3_000_000n },
    { mint: SOL, amount: 400_000_000n },
  ]);
  const end = await backToPrivate(s.deps, backAsk("exit", [USDC]));
  assert.equal(end.kind, "done");
  const solBackNow = solBack(500_000_000n, 500_000_000n + 500_000_000n - FEE);
  const rest = solBackNow - 400_000_000n - EDGE_FEE_LAMPORTS;
  assert.deepEqual(s.log.filter((l) => l.startsWith("send") || l.startsWith("hide")), [`send 3000000 ${USDC}`, `send 400000000 SOL`, `hide ${rest} SOL`]);
  const hiddenSol = end.hidden.find((h) => h.mint === SOL).amount;
  assert.equal(hiddenSol, 400_000_000n + rest, "the record says what went in");
  assert.equal(end.hidden.find((h) => h.mint === USDC).amount, 3_000_000n);
  assert.ok(s.held().sol >= 500_000_000n, "nothing of the wallet's own SOL went in");
});

test("presigned: a deposit for more than arrived is never sent — a price filled in between; the own «Hide» takes what came", async () => {
  const s = presignedStand({ paid: { sol: 300_000_000n, tokens: { [USDC]: 2_000_000n } } }, [
    { mint: USDC, amount: 5_000_000n },
    { mint: SOL, amount: 250_000_000n },
  ]);
  const end = await backToPrivate(s.deps, backAsk("exit", [USDC]));
  assert.equal(end.kind, "done");
  assert.ok(s.log.includes(`hide 2000000 ${USDC}`), "the coin's own «Hide», of what arrived");
  assert.ok(!s.log.includes(`send 5000000 ${USDC}`));
  assert.ok(s.log.includes("send 250000000 SOL"));
  assert.equal(s.held().tokens[USDC] ?? 0n, 0n);
});

test("presigned: a deposit whose answer was lost is read on the chain, never followed by another; «Back» takes only the rest", async () => {
  const s = presignedStand({ paid: { sol: 0n, tokens: { [USDC]: 3_000_000n } } }, [{ mint: USDC, amount: 2_000_000n }], () => "lost");
  const end = await backToPrivate(s.deps, backAsk("exit", [USDC]));
  assert.equal(end.kind, "wallet");
  assert.equal(s.deps.pocket.failure(), ALONG_UNSURE);
  assert.equal(s.log.filter((l) => l.startsWith(`send 2000000`)).length, 1, "sent once");
  assert.ok(!s.log.some((l) => l.startsWith("hide")), "no own «Hide» over a deposit unseen");
  const way = againOf(end);
  assert.ok(way, "«Back to private balance» is offered");
  const kept = await hideAgain(stand({ wallet: s.held(), takes: (m) => m === USDC }).deps, way, way.cap);
  assert.deepEqual(kept.hidden.map((h) => [h.mint, h.amount]), [[USDC, 1_000_000n]], "only what is still there of what arrived");
});

test("presigned: the rest's own «Hide» refused — what the deposit moved is in, the rest is said on the wallet", async () => {
  const s = presignedStand({ paid: { sol: 0n, tokens: { [USDC]: 3_000_000n } }, hideAs: () => "refuse" }, [{ mint: USDC, amount: 2_000_000n }]);
  const end = await backToPrivate(s.deps, backAsk("exit", [USDC]));
  assert.equal(end.kind, "wallet");
  assert.deepEqual(end.hidden.map((h) => [h.mint, h.amount]), [[USDC, 2_000_000n]]);
  assert.deepEqual(end.onWallet.map((c) => [c.mint, c.amount]), [[USDC, 1_000_000n]]);
});

test("presigned: the private earn files' rules hold for the deposits signed beside a step too", () => {
  for (const path of ["lib/privacy/earn/presigned.ts", "lib/privacy/income/grid-back.ts", "terminal/earn/private/pro-press.ts", "terminal/bots/grid-private.ts"]) {
    const code = read(path).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(code, /localStorage|sessionStorage|console\.|track\(|HELIUS_|api-key=/, path);
    assert.doesNotMatch(code, /fetch\(|['"`]\/api\//, `${path}: no route of its own`);
  }
  assert.doesNotMatch(read("lib/privacy/earn/presigned.ts"), /build[A-Z][A-Za-z]*Transaction|sendTransaction/, "it sends only what the caller hands it");
});

test("wrapped SOL she held before, unwrapped by the step, is hers from before — not arrived", () => {
  const before = { sol: 1_000_000_000n, tokens: { [WSOL]: 2_000_000_000n } };
  // The step paid 0.3 SOL and closed her wrapped-SOL account to her: 2 SOL and its rent came back as SOL.
  const after = { sol: 1_000_000_000n + 300_000_000n + 2_000_000_000n + TOKEN_ACCOUNT_RENT, tokens: { [WSOL]: 0n } };
  assert.equal(arrivedOf(before, after).sol, 300_000_000n);
  // Unwrapped in part, the account stays: only the fall is hers.
  assert.equal(arrivedOf(before, { sol: before.sol + 500_000_000n, tokens: { [WSOL]: 1_800_000_000n } }).sol, 300_000_000n);
  // Not read in one snapshot: nothing assumed.
  assert.equal(arrivedOf({ sol: 0n, tokens: {} }, { sol: 5n, tokens: {} }).sol, 5n);
  // Never below nothing.
  assert.equal(arrivedOf(before, { sol: before.sol + 1_000n, tokens: { [WSOL]: 0n } }).sol, 0n);
});

test("presigned: the rest's own «Hide» whose answer was lost is read on the chain — never offered back before it shows", async () => {
  const s = presignedStand({ paid: { sol: 0n, tokens: { [USDC]: 3_000_000n } }, hideAs: () => "lost" }, [{ mint: USDC, amount: 2_000_000n }]);
  const end = await backToPrivate(s.deps, backAsk("exit", [USDC]));
  // Both landed: the chain shows the whole coin gone — in, with the deposit's and the rest's.
  assert.equal(end.kind, "done");
  assert.equal(end.hidden.find((h) => h.mint === USDC).amount, 3_000_000n);
  assert.equal(end.hidden.find((h) => h.mint === USDC).signature, null, "read on the chain, not said by the step");
  assert.equal(s.log.filter((l) => l.startsWith(`hide`)).length, 1, "the rest asked once");
});

test("presigned: a deposit the wallet changed is never sent — the own «Hide» takes the coin at once", async () => {
  const s = stand({ paid: { sol: 0n, tokens: { [USDC]: 3_000_000n } } });
  const list = [{ mint: USDC, amount: 3_000_000n, unsigned: "u", signed: "s" }];
  const changed = async () => {
    const error = new Error("changed");
    error.code = "WALLET_CHANGED_MESSAGE";
    throw error;
  };
  s.deps = { ...s.deps, pocket: presignedPocket(s.deps.pocket, () => list, changed) };
  const end = await backToPrivate(s.deps, backAsk("exit", [USDC]));
  assert.equal(end.kind, "done");
  assert.ok(s.log.includes(`hide 3000000 ${USDC}`));
});
