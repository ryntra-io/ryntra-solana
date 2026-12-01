import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  CHOICE_DEFAULT,
  LOCK_CHOICES,
  LOCK_DEFAULT,
  X_CHOICES,
  X_DEFAULT,
  amountFor,
  bodyOf,
  builtOf,
  coinsText,
  doorOf,
  floorText,
  holdShown,
  laddersOf,
  launchReadOf,
  multipleText,
  quoteOf,
  refusalOf,
  scheduleParts,
  sentOf,
  shownBelievers,
  shownHeld,
  solText,
  rawOfSaid,
  settleOf,
  timeOf,
  withLadders,
} from "./conviction-view.ts";
import {
  ConvictionBuildResponseSchema,
  ConvictionQuoteResponseSchema,
  ConvictionReadResponseSchema,
  ConvictionRequestSchema,
  ConvictionSubmitResponseSchema,
  ConvictionViewSchema,
  ERROR_CODES,
} from "../../../lib/api/v1/contract.ts";
import { INTENT_DAYS, intentsOf } from "./intent.ts";
import { PROBE_BODY, PROBE_MINT, WAITING_KEEP_MS, WAITING_KEY, readCoin, waitingFor, readFormDoor, setConvictionEnv, useConvictionReads, useHold } from "./store.ts";
import { CONVICTION } from "./words.ts";

/* «Conviction Pool» for people: the engine's answers read as the contract writes them, the door
   shut by `NOT_OPEN`, the creator's line only for a ladder the creator holds, the request's body, the one-signature
   flow on a stub engine and wallet, the creator's word kept until the pool, and the words — no proof, no promise. */

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const MINT = "KiTe1111111111111111111111111111111111111pp";
const CREATOR = "Cre8tor111111111111111111111111111111111111";
const HOLDER = "Ho1der1111111111111111111111111111111111111";
const DAY = 86_400;

const QUOTE = {
  ok: true,
  role: "creator",
  pool: { kind: "static", address: "PooL111111111111111111111111111111111111111", exists: true },
  priceNowUsd: 0.000075,
  floorPriceUsd: 0.000094,
  topPriceUsd: 0.00047,
  ranges: [{ lower: 0.000094, upper: 0.00047 }],
  amountRaw: "12400000000000",
  coin: { symbol: "KITE", decimals: 6 },
  rentLamports: "58000000",
  feeLamports: "0",
  schedule: { cliffAt: "2027-02-25T00:00:00.000Z", parts: 3, periodSeconds: 30 * DAY, endsAt: "2027-05-26T00:00:00.000Z" },
  line: "Creator sells only above $0.000094 · locked until 26.05.2027",
};

const VIEW = {
  network: "solana:mainnet",
  token: MINT,
  name: "Kite",
  symbol: "KITE",
  creator: CREATOR,
  migrated: true,
  conviction: {
    owner: CREATOR,
    floorPriceUsd: 0.000094,
    lockedUntil: "2027-05-26T00:00:00.000Z",
    nextReleaseAt: "2027-02-25T00:00:00.000Z",
    coinsInLadderRaw: "12400000000000",
    ladderShareOfFirstBuyBps: 10_000,
    schedule: QUOTE.schedule,
  },
};

const LADDERS = {
  mint: MINT,
  creator: VIEW.conviction,
  holders: { count: 12, coinsRaw: "3100000000000", lowestFloorPriceUsd: 0.00012 },
  positions: [{ ...VIEW.conviction, role: "creator", position: MINT, nftMint: "Prev4t11111111111111111111111111111111111111", pool: MINT }],
  complete: true,
  blockHeight: 300_000_000,
  observedAt: "2026-11-27T00:00:00.000Z",
};
/** The ladder a build makes, and the height its bytes die at. */
const NFT = "NewNft11111111111111111111111111111111111111";
const LAST_VALID = 300_000_150;

test("a quote reads as the contract writes it; anything else is no answer", () => {
  const quote = quoteOf(QUOTE);
  assert.equal(quote.role, "creator");
  assert.equal(quote.pool.kind, "static");
  assert.equal(quote.floorPriceUsd, 0.000094);
  assert.equal(quote.amountRaw, "12400000000000");
  assert.equal(quote.coin.decimals, 6);
  assert.equal(quote.schedule.parts, 3);
  assert.equal(quote.schedule.cliffAt, Date.parse("2027-02-25T00:00:00.000Z"));
  assert.equal(quoteOf({ ok: false, code: "NOT_OPEN", message: "" }), null);
  assert.equal(quoteOf({ ...QUOTE, role: "owner" }), null);
  assert.equal(quoteOf({ ...QUOTE, floorPriceUsd: 0 }), null);
  assert.equal(quoteOf({ ...QUOTE, amountRaw: "1.5" }), null);
  assert.equal(quoteOf({ ...QUOTE, coin: { symbol: "KITE" } }), null);
  assert.equal(quoteOf(null), null);
});

test("a build carries its bytes; a send says whether the chain took it", () => {
  const built = builtOf({ ...QUOTE, buildId: "b".repeat(32), unsignedWireBase64: ["AQID", "BAUG"] });
  assert.equal(built.buildId, "b".repeat(32));
  assert.deepEqual(built.unsigned, ["AQID", "BAUG"]);
  assert.equal(built.quote.floorPriceUsd, 0.000094);
  assert.equal(builtOf({ ...QUOTE, buildId: "x", unsignedWireBase64: [] }), null);
  assert.equal(builtOf({ ...QUOTE, unsignedWireBase64: ["AQID"] }), null);
  assert.deepEqual(sentOf({ ok: true, state: "CONFIRMED", signatures: ["sig1"] }), { state: "CONFIRMED", signatures: ["sig1"], reason: null });
  assert.equal(sentOf({ ok: true, state: "FAILED", signatures: [], reason: "expired" }).reason, "expired");
  assert.equal(sentOf({ ok: true, state: "LOST" }), null);
});

test("moments come as ISO, seconds or milliseconds", () => {
  assert.equal(timeOf("2027-05-26T00:00:00.000Z"), Date.parse("2027-05-26T00:00:00.000Z"));
  assert.equal(timeOf(1_800_000_000), 1_800_000_000_000);
  assert.equal(timeOf(1_800_000_000_000), 1_800_000_000_000);
  assert.equal(timeOf(null), null);
  assert.equal(timeOf("soon"), null);
});

test("the launch's read: the creator's ladder from the launch, the holders' tally and every ladder's wallet from its ladders", () => {
  const launch = launchReadOf(VIEW);
  assert.equal(launch.network, "solana:mainnet");
  assert.equal(launch.held.owner, CREATOR);
  assert.equal(launch.held.coinsInLadderRaw, "12400000000000");
  assert.equal(launch.believers, null);
  const full = withLadders(launch, laddersOf(LADDERS));
  assert.deepEqual(full.believers, { count: 12, coinsRaw: "3100000000000", floorPriceUsd: 0.00012 });
  // A launch whose own read has no ladder takes the creator's from the ladders' read.
  assert.equal(withLadders(launchReadOf({ ...VIEW, conviction: null }), laddersOf(LADDERS)).held.owner, CREATOR);
  assert.equal(launchReadOf({ ...VIEW, network: "arc" }), null);
  assert.equal(launchReadOf({ error: { code: "LAUNCH_NOT_FOUND" } }), null);
});

test("the creator's line stands only for a ladder the creator holds with coins in it", () => {
  assert.ok(shownHeld(launchReadOf(VIEW)));
  // The NFT went to another wallet: the line about the creator is gone.
  assert.equal(shownHeld(launchReadOf({ ...VIEW, conviction: { ...VIEW.conviction, owner: HOLDER } })), null);
  // An empty position says nothing.
  assert.equal(shownHeld(launchReadOf({ ...VIEW, conviction: { ...VIEW.conviction, coinsInLadderRaw: "0" } })), null);
  assert.equal(shownHeld(launchReadOf({ ...VIEW, conviction: null })), null);
  // «N holders hold above $X» needs one holder at least.
  assert.equal(shownBelievers(withLadders(launchReadOf(VIEW), laddersOf({ ...LADDERS, holders: { count: 0, coinsRaw: "0", lowestFloorPriceUsd: null } }))), null);
  assert.equal(shownBelievers(withLadders(launchReadOf(VIEW), laddersOf(LADDERS))).count, 12);
});

test("«Hold & believe» stands on a Ryntra launch in its pool, where the door is open", () => {
  const launch = launchReadOf(VIEW);
  assert.equal(holdShown(launch, "open"), true);
  assert.equal(holdShown(launch, "closed"), false);
  assert.equal(holdShown(launch, "reading"), false);
  assert.equal(holdShown(launchReadOf({ ...VIEW, migrated: false }), "open"), false);
  assert.equal(holdShown(null, "open"), false);
});

test("the door: `NOT_OPEN` and a deployment without the routes shut it; any answer of the engine's opens it", () => {
  assert.equal(doorOf({ ok: false, code: "NOT_OPEN" }), "closed");
  assert.equal(doorOf({ ok: false, code: "UNAVAILABLE" }), "closed");
  assert.equal(doorOf({ ok: false, code: "LAUNCH_UNAVAILABLE" }), "closed");
  assert.equal(doorOf({ ok: false, code: "VALIDATION_ERROR" }), "open");
  assert.equal(doorOf({ ok: false, code: "LAUNCH_NOT_FOUND" }), "open");
  assert.equal(doorOf({ ok: true }), "open");
});

test("the terms: ×1.25 · ×2 · ×5 and 3 · 6 · 12 months, ×1.25 and six months by default; no ceiling on the amount", () => {
  assert.deepEqual([...X_CHOICES], [1.25, 2, 5]);
  assert.deepEqual([...LOCK_CHOICES], [3, 6, 12]);
  assert.equal(X_DEFAULT, 1.25);
  assert.equal(LOCK_DEFAULT, 6);
  assert.deepEqual(bodyOf(CREATOR, CHOICE_DEFAULT, "creator", "500"), { owner: CREATOR, x: 1.25, lockMonths: 6 });
  // A holder always names an amount: «All» is the whole balance, a quarter and a half are parts of it.
  assert.deepEqual(bodyOf(HOLDER, CHOICE_DEFAULT, "holder", "1000"), { owner: HOLDER, x: 1.25, lockMonths: 6, amount: "1000" });
  assert.deepEqual(bodyOf(HOLDER, { x: 2, months: 12, share: 2_500 }, "holder", "1000"), { owner: HOLDER, x: 2, lockMonths: 12, amount: "250" });
  assert.equal(amountFor(5_000, "99999999999999999999999"), "49999999999999999999999");
  assert.equal(amountFor(5_000, null), undefined);
  assert.equal(amountFor(2_500, "3"), undefined);
  assert.equal(amountFor(10_000, "0"), undefined);
  // The source holds no ceiling of its own on a sum.
  assert.doesNotMatch(read("./conviction-view.ts"), /\bMAX_AMOUNT|maxAmount|ceiling\s*=/);
});

test("refusals in a person's words: the engine's own codes exactly, the code itself out of sight", () => {
  assert.equal(refusalOf("CONVICTION_NOT_GRADUATED"), "noPool");
  assert.equal(refusalOf("CONVICTION_PRICE_APART"), "priceMoved");
  assert.equal(refusalOf("CONVICTION_NO_COINS"), "notEnough");
  assert.equal(refusalOf("LAUNCH_PAUSED"), "busy");
  assert.equal(refusalOf("RATE_LIMITED"), "busy");
  assert.equal(refusalOf("UNAVAILABLE"), "offline");
  assert.equal(refusalOf("CONVICTION_INSUFFICIENT_SOL"), "noSol");
  assert.equal(refusalOf("CONVICTION_NO_POOL"), "noPool");
  assert.equal(refusalOf("CONVICTION_NOT_MIGRATED"), "noPool");
  assert.equal(refusalOf("CONVICTION_NOTHING_TO_LOCK"), "noCoins");
  assert.equal(sentOf({ ok: true, state: "PENDING", signatures: ["s"] }).state, "PENDING");
  assert.equal(refusalOf("SOMETHING_ELSE"), "unknown");
  for (const lang of ["en", "uk"]) {
    const w = CONVICTION[lang];
    for (const key of ["noSol", "busy", "declined", "didNotGo", "unknown", "offline"]) assert.doesNotMatch(w[key], /[A-Z]{3,}_[A-Z]/, `${lang}.${key}`);
  }
});

test("figures for the eye: the floor short and exact, coins short, SOL to the fourth place", () => {
  assert.equal(floorText(0.000094, "en"), "$0.000094");
  assert.equal(floorText(0.000094, "uk"), "$0,000094");
  assert.equal(floorText(0.0000000942, "en"), "$0.0₇942");
  assert.equal(floorText(0.0125, "en"), "$0.0125");
  assert.equal(floorText(1.4, "en"), "$1.4");
  assert.equal(multipleText(1.25, "en"), "×1.25");
  assert.equal(multipleText(1.25, "uk"), "×1,25");
  assert.equal(coinsText("12400000000000", 6, "en"), "12.4M");
  assert.equal(coinsText("12400000000000", 6, "uk"), "12,4M");
  assert.equal(coinsText("950000000000", 6, "en"), "950K");
  assert.equal(solText("58000000", "en"), "0.058 SOL");
  const parts = scheduleParts(quoteOf(QUOTE).schedule);
  assert.deepEqual(parts, { from: Date.parse("2027-02-25T00:00:00.000Z"), everyDays: 30, until: Date.parse("2027-05-26T00:00:00.000Z") });
});

test("the creator's word is kept until the pool: well-formed terms only, a year at most", () => {
  const now = Date.parse("2026-11-27T00:00:00Z");
  const kept = intentsOf(JSON.stringify({ [MINT]: { x: 2, months: 12, at: now - 1000 }, bad: { x: 2, months: 12, at: now }, [CREATOR]: { x: 3, months: 6, at: now }, [HOLDER]: { x: 1.25, months: 6, at: now - (INTENT_DAYS + 1) * 86_400_000 } }), now);
  assert.deepEqual(Object.keys(kept), [MINT]);
  assert.deepEqual(intentsOf("{not json", now), {});
  assert.deepEqual(intentsOf(null, now), {});
});

test("the words: the same keys in both languages; no proof, no receipts, no promise of a profit", () => {
  assert.deepEqual(Object.keys(CONVICTION.en).sort(), Object.keys(CONVICTION.uk).sort());
  const all = (lang) =>
    Object.values(CONVICTION[lang])
      .map((entry) => (typeof entry === "function" ? entry(2, "$0.0001", "18 Jun 2027", "0.05 SOL") : entry))
      .join(" ");
  assert.doesNotMatch(all("en"), /verif|proof|receipt|guarantee|profit|x1000|moon/i);
  assert.doesNotMatch(all("uk"), /перевір|доказ|квитанц|гарант|прибут/i);
  assert.equal(CONVICTION.en.toggle("×1.25"), "Hold my coins above ×1.25");
  assert.equal(CONVICTION.uk.toggle("×1,25"), "Тримати мої монети вище ×1,25");
  assert.equal(CONVICTION.en.creatorLine("$0.000094", "18 Jun 2027"), "Creator sells only above $0.000094 · locked until 18 Jun 2027");
  assert.equal(CONVICTION.uk.holdersAbove(1, "1", "$1"), "1 тримач тримає вище $1");
  assert.equal(CONVICTION.uk.holdersAbove(3, "3", "$1"), "3 тримачі тримають вище $1");
  assert.equal(CONVICTION.uk.holdersAbove(12, "12", "$1"), "12 тримачів тримають вище $1");
  assert.equal(CONVICTION.en.holdersAbove(1, "1", "$1"), "1 holder holds above $1");
});

/* ---------------------------------------------------------------- the flow on a stub engine and wallet */

function stub({ door = "LAUNCH_NOT_FOUND", quote = QUOTE, sign = true, state = "CONFIRMED", signatures = ["s1", "s2", "s3"], view = VIEW, ladders = LADDERS, tokenRaw = "8000" } = {}) {
  const calls = [];
  const answer = (data) => Promise.resolve({ ok: true, data });
  const fail = (code) => Promise.resolve({ ok: false, code, message: "" });
  setConvictionEnv({
    engine: {
      read: (mint) => (calls.push(["read", mint]), view ? answer(view) : fail("LAUNCH_NOT_FOUND")),
      ladders: (mint) => {
        calls.push(["ladders", mint]);
        const read = typeof ladders === "function" ? ladders() : ladders;
        return typeof read === "string" ? fail(read) : answer(read);
      },
      quote: (mint, body) => {
        calls.push(["quote", mint, body]);
        // The engine reads the body first: the probe's is one the contract takes, so a shut door says `NOT_OPEN`.
        assert.deepEqual(Object.keys(body).sort(), body.amount ? ["amount", "lockMonths", "owner", "x"] : ["lockMonths", "owner", "x"]);
        if (body.owner === PROBE_MINT) return fail(door);
        return quote ? answer(quote) : fail("CONVICTION_NOTHING_TO_LOCK");
      },
      build: (mint, body) => (calls.push(["build", mint, body]), answer({ ...quote, buildId: "f".repeat(32), unsignedWireBase64: ["AQID", "BAUG", "BwgJ"], position: MINT, nftMint: NFT, lastValidBlockHeight: LAST_VALID })),
      // `state` — the engine's answer; any other word — a refusal with that code (`UNAVAILABLE` — no answer of the engine's).
      submit: (mint, body) => (calls.push(["submit", mint, body]), ["CONFIRMED", "PENDING", "FAILED"].includes(state) ? answer({ ok: true, state, signatures }) : fail(state)),
      holdings: (mint, wallet) => (calls.push(["holdings", mint, wallet]), tokenRaw === null ? fail("UNAVAILABLE") : answer({ wallet, token: mint, tokenRaw, pairRaw: "0" })),
    },
    sign: async (connection, chain, unsigned) => (calls.push(["sign", chain, unsigned.length]), sign ? { ok: true, signed: unsigned.map((one) => `${one}!`) } : { ok: false }),
  });
  return calls;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the coin's read: a launch asks the door once; a coin that is no launch never asks it", async () => {
  let calls = stub();
  await readCoin(MINT);
  assert.equal(useConvictionReads.getState().coins[MINT].status, "ready");
  assert.equal(useConvictionReads.getState().coins[MINT].door, "open");
  assert.equal(calls.filter(([what]) => what === "quote").length, 1);
  const other = "Other11111111111111111111111111111111111111";
  calls = stub({ view: null });
  await readCoin(other);
  assert.equal(useConvictionReads.getState().coins[other].status, "none");
  assert.equal(useConvictionReads.getState().coins[other].door, "closed");
  assert.equal(calls.filter(([what]) => what === "quote").length, 0);
  // A shut deployment: `NOT_OPEN` — no control at all.
  const shut = "Shut111111111111111111111111111111111111111";
  stub({ door: "NOT_OPEN" });
  await readCoin(shut);
  assert.equal(useConvictionReads.getState().coins[shut].door, "closed");
});

test("a coin the whole list of launches does not hold is not read as a launch, and is asked about once more", async () => {
  const { httpConvictionEngine, setRecheckTimer } = await import("./store.ts");
  const later = [];
  setRecheckTimer((run, ms) => later.push({ run, ms }));
  const off = "Off1111111111111111111111111111111111111111";
  let calls = stub();
  let listed = false;
  setConvictionEnv({ engine: { ...httpConvictionEngine(async () => new Response("{}")), isLaunch: async () => listed, read: (mint) => (calls.push(["read", mint]), Promise.resolve({ ok: false, code: "LAUNCH_NOT_FOUND", message: "" })) } });
  await readCoin(off);
  assert.equal(useConvictionReads.getState().coins[off].status, "none");
  assert.equal(useConvictionReads.getState().coins[off].door, "closed");
  assert.equal(calls.filter(([what]) => what === "read").length, 0, "no «not found» asked of the engine");
  assert.equal(later.length, 1, "one recheck, a while later");
  assert.equal(later[0].ms, 45_000);
  // A launch made a moment ago reaches the list: the recheck reads it.
  listed = true;
  later[0].run();
  await tick();
  await tick();
  assert.equal(calls.filter(([what]) => what === "read").length, 1);
  await readCoin(off, true);
  assert.equal(later.length, 1, "never a second recheck");
  const unknown = "Unk1111111111111111111111111111111111111111";
  calls = stub();
  await readCoin(unknown);
  assert.equal(calls.filter(([what]) => what === "read").length, 1, "an engine with no list reads the launch");
  setRecheckTimer(() => {});
});

test("the list says «no launch» only when it is whole; asked once for every coin within its keep", async () => {
  const { forgetLaunches, httpConvictionEngine } = await import("./store.ts");
  const other = "Other11111111111111111111111111111111111111";
  const engineOf = (body, asked = []) =>
    httpConvictionEngine(async (url) => {
      asked.push(String(url));
      return new Response(JSON.stringify(body), { status: 200 });
    });
  forgetLaunches();
  const asked = [];
  const whole = engineOf({ markets: [{ token: MINT }], complete: true }, asked);
  assert.equal(await whole.isLaunch(MINT), true);
  assert.equal(await whole.isLaunch(other), false);
  assert.equal(asked.length, 1, "one ask for every coin within the keep");
  // Markets read behind the answer: a missing coin is not known — its launch is read as before.
  forgetLaunches();
  assert.equal(await engineOf({ markets: [{ token: MINT }], complete: false }).isLaunch(other), null);
  // At the list's cap an older launch may be left out.
  forgetLaunches();
  const full = Array.from({ length: 500 }, (_, i) => ({ token: `T${String(i).padStart(42, "1")}` }));
  assert.equal(await engineOf({ markets: full, complete: true }).isLaunch(other), null);
  // No list at all.
  forgetLaunches();
  assert.equal(await httpConvictionEngine(async () => new Response("{}", { status: 503 })).isLaunch(other), null);
  forgetLaunches();
});

test("the probe is a body the contract takes: `NOT_OPEN` can only come from a shut deployment", () => {
  assert.deepEqual(PROBE_BODY, { owner: PROBE_MINT, x: 1.25, lockMonths: 6 });
});

test("the Launch form asks the door with a mint that is no launch, once", async () => {
  const calls = stub({ door: "NOT_OPEN" });
  await readFormDoor();
  await readFormDoor();
  assert.equal(useConvictionReads.getState().formDoor, "closed");
  assert.deepEqual(calls.filter(([what]) => what === "quote").map(([, mint]) => mint), [PROBE_MINT]);
});

test("one approval: the quote, the build, every transaction signed together, the engine's send, the coin read again", async () => {
  const calls = stub();
  const connection = { wallet: "Phantom", address: HOLDER };
  const hold = useHold.getState();
  hold.show(MINT);
  hold.choose({ x: 2, months: 12, share: 5_000, custom: null });
  await useHold.getState().holdings(MINT, connection);
  assert.equal(useHold.getState().tokenRaw, "8000");
  await useHold.getState().ask(connection, "holder");
  assert.equal(useHold.getState().phase, "quoted");
  assert.deepEqual(calls.find(([what, , body]) => what === "quote" && body.owner)[2], { owner: HOLDER, x: 2, lockMonths: 12, amount: "4000" });
  await useHold.getState().press(connection, "solana:mainnet", "holder");
  await tick();
  assert.equal(useHold.getState().phase, "done");
  assert.deepEqual(calls.find(([what]) => what === "sign"), ["sign", "solana:mainnet", 3]);
  const submit = calls.find(([what]) => what === "submit")[2];
  assert.deepEqual(submit, { buildId: "f".repeat(32), owner: HOLDER, signedWireBase64: ["AQID!", "BAUG!", "BwgJ!"] });
  assert.equal(useHold.getState().landed.floorPriceUsd, 0.000094);
  assert.ok(calls.filter(([what]) => what === "read").length >= 1);
  useHold.getState().close();
  assert.equal(useHold.getState().open, false);
});

test("a declined wallet sends nothing; a failed send says the coins are still the person's", async () => {
  let calls = stub({ sign: false });
  const connection = { wallet: "Phantom", address: CREATOR };
  useHold.getState().show(MINT);
  await useHold.getState().press(connection, "solana:devnet", "creator");
  assert.equal(useHold.getState().phase, "refused");
  assert.equal(useHold.getState().refusal, "declined");
  assert.equal(calls.filter(([what]) => what === "submit").length, 0);
  // The send was kept from the build on; nothing signed, it goes with the refusal.
  assert.equal(waitingFor(MINT, CREATOR), null);
  // The creator's body never carries an amount: the engine's own ladder of the first buy.
  assert.equal("amount" in calls.find(([what]) => what === "build")[2], false);
  // The engine says none landed: built again at once.
  calls = stub({ state: "FAILED", signatures: [] });
  useHold.getState().again();
  await useHold.getState().press(connection, "solana:devnet", "creator");
  assert.equal(useHold.getState().phase, "failed");
  assert.equal(useHold.getState().refusal, "didNotGo");
  // Some landed before the one that did not: said in words (MINOR 4).
  stub({ state: "FAILED", signatures: ["s1"] });
  useHold.getState().again();
  await useHold.getState().press(connection, "solana:devnet", "creator");
  assert.equal(useHold.getState().refusal, "partly");
  assert.equal(waitingFor(MINT, CREATOR), null);
});

test("a refused quote is said in words; the terms change and it is asked again", async () => {
  const log = stub({ quote: null });
  const calls = () => log.filter(([what]) => what === "quote");
  const connection = { wallet: "Phantom", address: HOLDER };
  useHold.getState().show(MINT);
  await useHold.getState().ask(connection, "holder");
  assert.equal(useHold.getState().phase, "refused");
  assert.equal(useHold.getState().refusal, "noCoins");
  // A refusal is not asked over and over by itself; «Try again» asks once more.
  const before = calls().length;
  await useHold.getState().ask(connection, "holder");
  assert.equal(calls().length, before);
  useHold.getState().again();
  assert.equal(useHold.getState().phase, "idle");
  await useHold.getState().ask(connection, "holder");
  assert.equal(calls().length, before + 1);
  useHold.getState().choose({ x: 5 });
  assert.equal(useHold.getState().phase, "idle");
});

test("a holder's quote waits for the balance; a balance that comes lets an earlier refusal go", async () => {
  const log = stub();
  const connection = { wallet: "Phantom", address: "Wa11et2111111111111111111111111111111111111" };
  const mint = "Bal4nce111111111111111111111111111111111111";
  useHold.getState().show(mint);
  await useHold.getState().ask(connection, "holder");
  assert.equal(log.filter(([what]) => what === "quote").length, 0);
  useHold.setState({ phase: "refused", refusal: "noCoins" });
  await useHold.getState().holdings(mint, connection);
  assert.equal(useHold.getState().phase, "idle");
  await useHold.getState().ask(connection, "holder");
  assert.equal(log.find(([what]) => what === "quote")[2].amount, "8000");
  // Nothing of the coin: said at once, nothing asked.
  stub({ tokenRaw: "0" });
  const empty = "Zer0111111111111111111111111111111111111111";
  useHold.getState().show(empty);
  await useHold.getState().holdings(empty, connection);
  await useHold.getState().ask(connection, "holder");
  assert.equal(useHold.getState().refusal, "noCoins");
});

/* ---------------------------------------------------------------- a send not answered (M1–M4 of the review of #2121) */

const pendingMint = (n) => `Pend${n}ng1111111111111111111111111111111111111`.slice(0, 44);

test("settling a send: its own NFT among the ladders landed it; dead only on a whole read past its height", () => {
  const one = { nftMint: NFT, lastValidBlockHeight: LAST_VALID, until: Date.now() };
  const read = (over) => laddersOf({ ...LADDERS, ...over });
  // Another ladder of the same wallet is not this one (M4a).
  assert.equal(settleOf(one, read({ blockHeight: LAST_VALID - 1 }), Date.now()), "waiting");
  assert.equal(settleOf(one, read({ positions: [...LADDERS.positions, { ...LADDERS.positions[0], nftMint: NFT }] }), Date.now()), "landed");
  // A read that was not whole never says dead (M3); an engine that does not say `complete` is not whole.
  assert.equal(settleOf(one, read({ complete: false, blockHeight: LAST_VALID + 500 }), Date.now()), "waiting");
  assert.equal(settleOf(one, laddersOf({ ...LADDERS, complete: undefined, blockHeight: LAST_VALID + 500 }), Date.now()), "waiting");
  assert.equal(settleOf(one, null, Date.now()), "waiting");
  // The chain past the bytes' height by a margin of blocks, a whole read without the ladder: dead (M2).
  assert.equal(settleOf(one, read({ blockHeight: LAST_VALID }), Date.now()), "waiting");
  assert.equal(settleOf(one, read({ blockHeight: LAST_VALID + 32 }), Date.now()), "waiting");
  assert.equal(settleOf(one, read({ blockHeight: LAST_VALID + 33 }), Date.now()), "dead");
  // A «height» millions past is a slot read as a height (one public endpoint's answer): no verdict from it.
  assert.equal(settleOf(one, read({ blockHeight: LAST_VALID + 22_000_000 }), Date.now()), "waiting");
  // A send whose ladder cannot be told by its NFT is never said dead.
  assert.equal(settleOf({ ...one, nftMint: null }, read({ blockHeight: LAST_VALID + 100 }), Date.now() + 3_600_000), "waiting");
  // No height said: the clock alone settles it only far past the bytes' whole life.
  const noHeight = { nftMint: NFT, lastValidBlockHeight: null, until: Date.now() - 60_000 };
  assert.equal(settleOf(noHeight, read({ blockHeight: null }), Date.now()), "waiting");
  assert.equal(settleOf(noHeight, read({ blockHeight: null }), Date.now() + 11 * 60_000), "dead");
});

test("a send the engine did not answer — PENDING, no answer at all, an answer already taken — waits; nothing is built again", async () => {
  for (const [n, state] of [["1", "PENDING"], ["2", "UNAVAILABLE"], ["3", "LAUNCH_BUILD_USED"], ["4", "TIMEOUT"], ["5", "INTERNAL_ERROR"]]) {
    const mint = pendingMint(n);
    const log = stub({ state, ladders: { ...LADDERS, blockHeight: LAST_VALID - 10 } });
    const connection = { wallet: "Phantom", address: HOLDER };
    useHold.getState().show(mint);
    await useHold.getState().holdings(mint, connection);
    await useHold.getState().press(connection, "solana:mainnet", "holder");
    assert.equal(useHold.getState().phase, "pending", state);
    assert.equal(waitingFor(mint, HOLDER)?.nftMint, NFT, state);
    useHold.getState().again();
    await useHold.getState().press(connection, "solana:mainnet", "holder");
    assert.equal(log.filter(([what]) => what === "build").length, 1, state);
  }
});

test("only the engine's own «nothing was sent» lets the sheet build again at once (M1)", async () => {
  for (const [n, code] of [["6", "VALIDATION_ERROR"], ["7", "WALLET_MISMATCH"], ["8", "LAUNCH_BUILD_EXPIRED"], ["9", "LAUNCH_SIGNED_OTHER_BYTES"], ["A", "LAUNCH_NOT_FOUND"], ["B", "NOT_OPEN"]]) {
    const mint = pendingMint(n);
    const log = stub({ state: code });
    const connection = { wallet: "Phantom", address: CREATOR };
    useHold.getState().show(mint);
    await useHold.getState().press(connection, "solana:mainnet", "creator");
    assert.equal(useHold.getState().phase, "failed", code);
    assert.equal(waitingFor(mint, CREATOR), null, code);
    useHold.getState().again();
    stub({ state: "CONFIRMED" });
    await useHold.getState().press(connection, "solana:mainnet", "creator");
    assert.equal(useHold.getState().phase, "done", code);
    assert.equal(log.filter(([what]) => what === "build").length, 1, code);
  }
});

test("a waiting send lands only when its own NFT shows (M4a), even with an old ladder of the same wallet", async () => {
  let landed = false;
  const old = LADDERS.positions[0];
  stub({ state: "PENDING", ladders: () => ({ ...LADDERS, positions: landed ? [old, { ...old, nftMint: NFT }] : [old], blockHeight: LAST_VALID - 5 }) });
  const connection = { wallet: "Phantom", address: CREATOR };
  const mint = pendingMint("C");
  useHold.getState().show(mint);
  await useHold.getState().press(connection, "solana:mainnet", "creator");
  await useHold.getState().check();
  assert.equal(useHold.getState().phase, "pending");
  landed = true;
  await useHold.getState().check();
  assert.equal(useHold.getState().phase, "done");
  assert.equal(waitingFor(mint, CREATOR), null);
});

test("a read that fails, or is not whole, never settles a send as dead (M3)", async () => {
  let read = "UNAVAILABLE";
  stub({ state: "PENDING", signatures: [], ladders: () => read });
  const connection = { wallet: "Phantom", address: CREATOR };
  const mint = pendingMint("D");
  useHold.getState().show(mint);
  await useHold.getState().press(connection, "solana:mainnet", "creator");
  await useHold.getState().check();
  assert.equal(useHold.getState().phase, "pending");
  read = { ...LADDERS, positions: [], complete: false, blockHeight: LAST_VALID + 1_000 };
  await useHold.getState().check();
  assert.equal(useHold.getState().phase, "pending");
  // A whole read, the chain past the bytes' height, no ladder: it did not go through — and it may be built again.
  read = { ...LADDERS, positions: [], complete: true, blockHeight: LAST_VALID + 100 };
  await useHold.getState().check();
  assert.equal(useHold.getState().phase, "failed");
  assert.equal(useHold.getState().refusal, "didNotGo");
  assert.equal(waitingFor(mint, CREATOR), null);
});

test("a send no read could settle for as long as it is kept is let go as not known — never as «did not go through»", async () => {
  stub({ state: "PENDING", ladders: "UNAVAILABLE" });
  const mint = pendingMint("J");
  useHold.getState().show(mint);
  await useHold.getState().press({ wallet: "Phantom", address: CREATOR }, "solana:mainnet", "creator");
  useHold.setState({ sent: { ...useHold.getState().sent, until: Date.now() - WAITING_KEEP_MS - 1 } });
  await useHold.getState().check();
  assert.equal(useHold.getState().phase, "failed");
  assert.equal(useHold.getState().refusal, "unclear");
});

test("a wallet that throws signed nothing: the sheet is never stuck on «Confirm in your wallet»", async () => {
  const log = stub();
  setConvictionEnv({ sign: async () => ({ ok: false }) });
  const mint = pendingMint("K");
  useHold.getState().show(mint);
  await useHold.getState().press({ wallet: "Phantom", address: CREATOR }, "solana:mainnet", "creator");
  assert.equal(useHold.getState().phase, "refused");
  assert.equal(useHold.getState().refusal, "declined");
  assert.equal(log.filter(([what]) => what === "submit").length, 0);
  // The browser's own door to the wallet catches a throw: read in the source, it never throws through.
  assert.match(read("./store.ts"), /try \{\n      const \{ citySigner \}[\s\S]*?\} catch \{\n      return \{ ok: false \};/);
});

test("the agent's sentence fills the sheet and the launch form once: the multiple, the lock, a part or a count", async () => {
  // «hold 1,000 KITE above 2x for 12 months» on the coin: the count in the coin's decimals, chosen.
  assert.equal(rawOfSaid("1,000"), "1000000000");
  assert.equal(rawOfSaid("2.5"), "2500000");
  assert.equal(rawOfSaid("0"), null);
  assert.equal(rawOfSaid("lots"), null);
  const log = stub();
  const mint = pendingMint("L");
  useHold.getState().show(mint, { x: 2, months: 12, share: 10_000, custom: "1000000000" }, true);
  assert.equal(useHold.getState().filled, true);
  await useHold.getState().ask({ wallet: "Phantom", address: HOLDER }, "holder");
  assert.equal(log.find(([what]) => what === "quote")[2].amount, "1000000000");
  // The person's own change lets the agent's mark go, and a part of the wallet lets the said count go.
  useHold.getState().choose({ share: 5_000 });
  assert.equal(useHold.getState().filled, false);
  assert.equal(useHold.getState().choice.custom, null);
  // «30% of my KITE»: a part the sheet has no button for still asks exactly that part.
  assert.deepEqual(bodyOf(HOLDER, { x: 1.25, months: 6, share: 3_000, custom: null }, "holder", "1000"), { owner: HOLDER, x: 1.25, lockMonths: 6, amount: "300" });
  // The screens take the fill once, from the agent's own store.
  const sheet = read("./Conviction.tsx");
  assert.match(sheet, /takeHold\(mint\)/);
  assert.match(read("./HoldToggle.tsx"), /takeHold\(null\)[\s\S]*setForm\(\{ on: true, x: taken\.x, months: taken\.lockMonths \}\)/);
});

test("a waiting send outlives another coin's sheet and the sheet's own close: taken up again, never built over (M4b)", async () => {
  const log = stub({ state: "PENDING", ladders: { ...LADDERS, blockHeight: LAST_VALID - 5 } });
  const connection = { wallet: "Phantom", address: CREATOR };
  const mint = pendingMint("E");
  useHold.getState().show(mint);
  await useHold.getState().press(connection, "solana:mainnet", "creator");
  assert.equal(useHold.getState().phase, "pending");
  // Another coin's sheet, then back: the send is taken up from what this tab keeps.
  useHold.getState().close();
  useHold.getState().show(MINT);
  assert.equal(useHold.getState().phase, "idle");
  useHold.getState().show(mint);
  useHold.getState().resume(mint, CREATOR);
  assert.equal(useHold.getState().phase, "pending");
  // A sheet that missed `resume` still builds nothing for that coin and wallet.
  useHold.setState({ phase: "quoted", sent: null });
  await useHold.getState().press(connection, "solana:mainnet", "creator");
  assert.equal(useHold.getState().phase, "pending");
  assert.equal(log.filter(([what]) => what === "build").length, 1);
  // Another wallet on the same coin is not held by it.
  useHold.getState().resume(mint, HOLDER);
  assert.equal(useHold.getState().phase, "idle");
});

test("a waiting send is kept in the browser, so a reload or a second tab takes it up", async () => {
  const kept = new Map();
  globalThis.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
  try {
    stub({ state: "PENDING", ladders: { ...LADDERS, blockHeight: LAST_VALID - 5 } });
    const mint = pendingMint("F");
    useHold.getState().show(mint);
    await useHold.getState().press({ wallet: "Phantom", address: CREATOR }, "solana:mainnet", "creator");
    const stored = JSON.parse(kept.get(WAITING_KEY));
    assert.equal(stored[`${mint}:${CREATOR}`].nftMint, NFT);
    assert.equal(stored[`${mint}:${CREATOR}`].lastValidBlockHeight, LAST_VALID);
    // The bytes' life is counted on this device's clock from the build, with a full blockhash life and a margin.
    assert.ok(stored[`${mint}:${CREATOR}`].until - Date.now() > 100_000);
  } finally {
    delete globalThis.localStorage;
  }
});

test("reads of a waiting send never overlap: one read at a time settles it", async () => {
  const log = stub({ state: "PENDING", ladders: { ...LADDERS, blockHeight: LAST_VALID - 5 } });
  const mint = pendingMint("G");
  useHold.getState().show(mint);
  await useHold.getState().press({ wallet: "Phantom", address: CREATOR }, "solana:mainnet", "creator");
  const before = log.filter(([what]) => what === "ladders").length;
  await Promise.all([useHold.getState().check(), useHold.getState().check(), useHold.getState().check()]);
  assert.equal(log.filter(([what]) => what === "ladders").length, before + 1);
});

test("a blip never shuts the coin's door: only `NOT_OPEN` does, and the next read asks again", async () => {
  const mint = pendingMint("H");
  stub({ door: "UNAVAILABLE" });
  await readCoin(mint);
  assert.equal(useConvictionReads.getState().coins[mint].door, "reading");
  stub({ door: "LAUNCH_NOT_FOUND" });
  await readCoin(mint);
  assert.equal(useConvictionReads.getState().coins[mint].door, "open");
});

/* ---------------------------------------------------------------- the engine's own contract */

test("answers in the engine's own contract read through: quote, build, submit, the ladders and the launch's field", () => {
  const schedule = { cliffAt: "2027-02-25T00:00:00.000Z", parts: 3, periodSeconds: 30 * DAY, endsAt: "2027-05-26T00:00:00.000Z" };
  const quote = {
    ok: true,
    role: "holder",
    pool: { kind: "static", address: null, exists: false },
    priceNowUsd: 0.0000751,
    floorPriceUsd: 0.000094,
    topPriceUsd: 0.00047,
    ranges: [{ tickLowerId: -100, tickUpperId: -90, weight: 3, priceLowerUsd: 0.000094, priceUpperUsd: 0.0001 }],
    amountRaw: "3150000000000",
    coin: { symbol: "KITE", decimals: 6 },
    rentLamports: 58_200_000,
    feeLamports: 15_000,
    schedule,
    line: "Sells only above $0.000094 · locked until 26 May 2027 · rent 0.0582 SOL",
  };
  ConvictionQuoteResponseSchema.parse(quote);
  const read = quoteOf(quote);
  assert.equal(read.rentLamports, "58200000");
  assert.equal(read.feeLamports, "15000");
  assert.equal(read.pool.address, null);
  const build = { ...quote, buildId: "a".repeat(32), unsignedWireBase64: ["AQID", "BAUG"], expiresAt: "2026-11-27T12:01:00.000Z", position: MINT, nftMint: NFT, lastValidBlockHeight: LAST_VALID };
  ConvictionBuildResponseSchema.parse(build);
  assert.equal(builtOf(build).expiresAt, Date.parse("2026-11-27T12:01:00.000Z"));
  assert.equal(builtOf(build).nftMint, NFT);
  assert.equal(builtOf(build).lastValidBlockHeight, LAST_VALID);
  for (const state of ["CONFIRMED", "PENDING", "FAILED"]) {
    const sent = { ok: true, state, signatures: ["s"] };
    ConvictionSubmitResponseSchema.parse(sent);
    assert.equal(sentOf(sent).state, state);
  }
  ConvictionViewSchema.parse(VIEW.conviction);
  ConvictionReadResponseSchema.parse(LADDERS);
  assert.equal(laddersOf(LADDERS).believers.floorPriceUsd, 0.00012);
  // The request bodies the sheet sends are the engine's own.
  ConvictionRequestSchema.parse(bodyOf(HOLDER, { x: 2, months: 12, share: 5_000, custom: null }, "holder", "1000"));
  ConvictionRequestSchema.parse(bodyOf(CREATOR, CHOICE_DEFAULT, "creator", null));
  ConvictionRequestSchema.parse(PROBE_BODY);
  // Its new codes, each in words.
  for (const code of ["CONVICTION_NOT_GRADUATED", "CONVICTION_PRICE_APART", "CONVICTION_NO_COINS"]) {
    assert.ok(ERROR_CODES.includes(code), code);
    assert.notEqual(refusalOf(code), "unknown", code);
  }
  assert.ok(ERROR_CODES.includes("NOT_OPEN"));
  assert.equal(doorOf({ ok: false, code: "NOT_OPEN" }), "closed");
});

/* ---------------------------------------------------------------- where it stands on the screens */

test("the screens mount it where the task says, and draw no «coming soon»", () => {
  const facts = read("../CoinFacts.tsx");
  assert.match(facts, /<ConvictionFact mint=/);
  assert.match(read("../CoinScreen.tsx"), /<HoldSheet mint=\{mint\}/);
  const form = read("../../launch/Form.tsx");
  assert.match(form, /m\.format === 'curve' \? <HoldToggle/);
  assert.match(read("../../launch/Side.tsx"), /<PutCoinsRow /);
  for (const file of ["./Conviction.tsx", "./HoldToggle.tsx", "./words.ts"]) assert.doesNotMatch(read(file), /coming soon|скоро буде/i, file);
  // The sheet signs through the city's one door and sends through the engine's own route — nowhere else.
  const store = read("./store.ts");
  assert.match(store, /citySigner\.signTransactions/);
  assert.match(store, /\/conviction\/submit|`\$\{at\(mint\)\}\/submit`/);
  assert.doesNotMatch(store, /sendRawTransaction|Connection\(/);
});
