import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ladderRecord } from "../../../lib/predictions/pm-amm/ladder.ts";
import { chanceText, endClock, endText, floorHref, ladderKeys, ladderLines, leftText, nearestStep, withoutLadder } from "./model.ts";
import { LADDER } from "./words.ts";

/* The day's ladder on the «Predictions» shelf: the open ladder markets of the list gathered into one row per coin, the
   thresholds lowest first, the one nearest the price, the way to a long with a floor, and the list without them. */

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");

const END = "2026-12-07T20:00:00Z";
const LATER = "2026-12-08T20:00:00Z";
/** The shelf's clock in the tests: the morning of the day the ladder ends. */
const NOW = Date.parse("2026-12-07T09:00:00Z");
const coin = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 };
let n = 0;

/** A row of the shelf's list, as its markets route answers it. */
function row({ title, yes, endsAt, status = "open", provider = "pm-amm", ryntra = true, id: given = null }) {
  n += 1;
  const id = given ?? `M${n}`;
  return {
    provider,
    summary: {
      id,
      title,
      subtitle: null,
      image: null,
      status,
      venue: provider,
      venues: [provider],
      volume: null,
      endDate: endsAt,
      categories: [],
      marketCount: 1,
      aggKey: null,
      structureType: "binary",
      arbReturn: null,
      leading: [
        { id: `${id}:yes`, label: "Yes", probability: yes, venueMarketId: id },
        { id: `${id}:no`, label: "No", probability: yes === null ? null : 1 - yes, venueMarketId: id },
      ],
      pool: { createdAt: "2026-12-07T08:00:00Z", creator: "C", ryntra, heldRaw: "1000000", coin, feeBps: 200, winner: null },
    },
  };
}

/** A ladder market's row: its question as the template writes it. */
const rung = (asset, threshold, yes, endsAt = END, extra = {}) => row({ title: ladderRecord({ asset, threshold, endsAt }).question, yes, endsAt, ...extra });

test("the open ladder markets stand one row per coin, the coins in the template's order, the thresholds lowest first", () => {
  const rows = [
    row({ title: "Rain in Lisbon on Sunday?", yes: 0.18, endsAt: END }),
    rung("ETH", "$3,100", 0.31),
    rung("SOL", "$64", 0.22),
    rung("SOL", "$58", 0.91),
    rung("BTC", "$97,500", 0.6),
    rung("SOL", "$62", 0.48),
    rung("SOL", "$60", 0.74),
    rung("SOL", "$66", 0.08),
    rung("ETH", "$3,000", 0.55),
  ];
  const lines = ladderLines(rows, NOW);
  assert.deepEqual(
    lines.map((line) => line.asset),
    ["SOL", "BTC", "ETH"],
  );
  const sol = lines[0];
  assert.equal(sol.endsAt, Date.parse(END));
  assert.deepEqual(
    sol.steps.map((step) => [step.threshold, step.chance]),
    [
      ["$58", 0.91],
      ["$60", 0.74],
      ["$62", 0.48],
      ["$64", 0.22],
      ["$66", 0.08],
    ],
  );
  assert.equal(sol.steps[0].href, `/predictions/pm-amm/${sol.steps[0].id}`, "a threshold opens its market's page");
  assert.deepEqual(
    lines[2].steps.map((step) => step.value),
    [3000, 3100],
    "a threshold with a thousands' comma reads as its value",
  );
});

test("only an open market whose words and end read back through the template is a ladder market", () => {
  const record = ladderRecord({ asset: "SOL", threshold: "$60", endsAt: END });
  const rows = [
    row({ title: record.question, yes: 0.5, endsAt: LATER }), // the words of one end, the end of another
    row({ title: record.question.replace("above", "over"), yes: 0.5, endsAt: END }),
    row({ title: record.question, yes: 0.5, endsAt: END, status: "closed" }),
    row({ title: record.question, yes: 0.5, endsAt: END, status: "resolved" }),
    row({ title: "SOL above $60.5 at 20:00 UTC on 7 Dec 2026?", yes: 0.5, endsAt: END }),
  ];
  assert.deepEqual(ladderLines(rows, NOW), []);
  assert.equal(ladderLines([], NOW).length, 0, "no ladder market — no row at all");
});

test("a coin's row is its soonest end; its later markets stay in the list as cards", () => {
  const today = [rung("SOL", "$60", 0.7), rung("SOL", "$62", 0.4)];
  const tomorrow = rung("SOL", "$61", 0.5, LATER);
  const lines = ladderLines([tomorrow, ...today], NOW);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].endsAt, Date.parse(END));
  assert.deepEqual(
    lines[0].steps.map((step) => step.threshold),
    ["$60", "$62"],
  );
  const rest = withoutLadder([tomorrow, ...today], ladderKeys(lines));
  assert.deepEqual(
    rest.map((r) => r.summary.id),
    [tomorrow.summary.id],
  );
});

test("the list draws every other market as before, and none of the ladder's again", () => {
  const other = row({ title: "Will the next Solana epoch end before Friday?", yes: 0.62, endsAt: LATER });
  const rungs = [rung("BTC", "$97,500", 0.6), rung("BTC", "$100,000", 0.3)];
  const rows = [other, ...rungs];
  const keys = ladderKeys(ladderLines(rows, NOW));
  assert.equal(keys.size, 2);
  assert.deepEqual(withoutLadder(rows, keys), [other]);
  assert.deepEqual(withoutLadder(rows, new Set()), rows, "no ladder — the list as it was");
});

test("one market per threshold: a second market at the same threshold and end is not drawn twice", () => {
  const first = rung("SOL", "$60", 0.7);
  const twin = rung("SOL", "$60", 0.69);
  const lines = ladderLines([first, twin], NOW);
  assert.equal(lines[0].steps.length, 1);
  assert.equal(ladderKeys(lines).size, 1);
  assert.equal(withoutLadder([first, twin], ladderKeys(lines)).length, 1, "the twin stays a card");
});

test("only the terminal's own markets stand in the row; a look-alike stays a card", () => {
  const real = rung("SOL", "$60", 0.7);
  const stranger = rung("SOL", "$62", 0.4, END, { ryntra: false });
  const lines = ladderLines([real, stranger], NOW);
  assert.deepEqual(
    lines[0].steps.map((step) => step.id),
    [real.summary.id],
  );
  assert.deepEqual(
    withoutLadder([real, stranger], ladderKeys(lines)).map((r) => r.summary.id),
    [stranger.summary.id],
    "the look-alike is not hidden: it stays in the list",
  );
  assert.deepEqual(ladderLines([rung("SOL", "$60", 0.5, END, { provider: "other" })], NOW), [], "another provider's market is never a ladder market");
});

test("a look-alike cannot take the real market's place: not at the same threshold, not with a sooner end", () => {
  const stranger = rung("SOL", "$60", 0.99, END, { ryntra: false, id: "A1" }); // its id sorts before the real one's
  const real = rung("SOL", "$60", 0.7);
  assert.ok(stranger.summary.id.localeCompare(real.summary.id) < 0);
  const lines = ladderLines([stranger, real], NOW);
  assert.equal(lines[0].steps.length, 1);
  assert.equal(lines[0].steps[0].id, real.summary.id, "the real one stands at its threshold");
  const sooner = rung("SOL", "$61", 0.5, "2026-12-07T15:00:00Z", { ryntra: false });
  const row = ladderLines([sooner, real], NOW)[0];
  assert.equal(row.endsAt, Date.parse(END), "a sooner end of a stranger's does not take the row");
  assert.deepEqual(
    row.steps.map((step) => step.id),
    [real.summary.id],
  );
});

test("a market past its end leaves the row and goes back to the list; a coin with no end ahead has no row", () => {
  const ended = rung("SOL", "$60", 0.7);
  const tomorrow = rung("SOL", "$61", 0.5, LATER);
  const btc = rung("BTC", "$97,500", 0.6);
  const after = Date.parse(END);
  const lines = ladderLines([ended, tomorrow, btc], after);
  assert.deepEqual(
    lines.map((line) => [line.asset, line.endsAt]),
    [["SOL", Date.parse(LATER)]],
    "the coin moves to its next end; a coin with nothing ahead has no row",
  );
  const keys = ladderKeys(lines);
  assert.ok(!keys.has(`pm-amm:${ended.summary.id}`) && !keys.has(`pm-amm:${btc.summary.id}`));
  assert.deepEqual(
    withoutLadder([ended, tomorrow, btc], keys).map((r) => r.summary.id),
    [ended.summary.id, btc.summary.id],
  );
  assert.equal(ladderLines([ended], after - 1).length, 1, "a moment before its end it still stands");
});

test("the threshold nearest the price: by value with the price, by the chance nearest even without it", () => {
  const steps = ladderLines(["$58", "$60", "$62", "$64", "$66"].map((t, at) => rung("SOL", t, [0.91, 0.74, 0.48, 0.22, 0.08][at])), NOW)[0].steps;
  assert.equal(nearestStep(steps), 2, "48 % is the nearest even");
  assert.equal(nearestStep(steps, 60.4), 1);
  assert.equal(nearestStep(steps, 70), 4);
  assert.equal(nearestStep(steps.map((step) => ({ ...step, chance: null }))), null, "neither known — nothing marked");
  assert.equal(nearestStep([]), null);
});

test("the way to a long with a floor, and the row's clock", () => {
  assert.equal(floorHref("SOL"), "/futures/SOL?side=long&floor=1");
  assert.equal(floorHref("BTC"), "/futures/BTC?side=long&floor=1");
  assert.equal(endClock(Date.parse(END)), "20:00");
  const units = { d: "d", h: "h", m: "m", s: "s" };
  const end = Date.parse(END);
  assert.equal(leftText(end, end - (5 * 3600 + 12 * 60 + 9) * 1000, units), "5h 12m");
  assert.equal(leftText(end, end - (3600 + 5 * 60) * 1000, units), "1h 05m");
  assert.equal(leftText(end, end - 12 * 60_000, units), "12m");
  assert.equal(leftText(end, end - 40_000, units), "40s");
  assert.equal(leftText(end, end, units), null, "past the end — no clock");
  assert.equal(leftText(end, end - 24 * 3600_000, units), "24h 00m", "a day away — still hours");
});

test("an end more than a day away says its date and counts its days; within a day the row is as before", () => {
  const far = Date.parse("2026-12-15T20:00:00Z");
  const from = far - (7 * 86_400 + 21 * 3600 + 30 * 60) * 1000;
  const units = (lang) => ({ d: LADDER[lang].unitD, h: LADDER[lang].unitH, m: LADDER[lang].unitM, s: LADDER[lang].unitS });
  assert.equal(LADDER.en.until(endText(far, from, "en")), "until 15 Dec, 20:00 UTC");
  assert.equal(LADDER.uk.until(endText(far, from, "uk")), "до 15 груд., 20:00 UTC");
  assert.equal(LADDER.en.left(leftText(far, from, units("en"))), "7d 21h left");
  assert.equal(LADDER.uk.left(leftText(far, from, units("uk"))), "лишилось 7д 21г");
  const end = Date.parse(END);
  assert.equal(LADDER.en.until(endText(end, NOW, "en")), "until 20:00 UTC", "the same day — the hour alone");
  assert.equal(LADDER.uk.until(endText(end, NOW, "uk")), "до 20:00 UTC");
  assert.equal(endText(end, end - 24 * 3600_000, "en"), "20:00", "exactly a day away — the hour alone");
  assert.equal(LADDER.en.left(leftText(end, NOW, units("en"))), "11h 00m left");
  const farLines = ladderLines([rung("SOL", "$60", 0.5, "2026-12-15T20:00:00Z")], NOW);
  assert.equal(farLines[0].endsAt, far, "a ladder for a later day has its row");
});

test("a chance reads in whole percent, never 0% or 100% on an open market", () => {
  assert.equal(chanceText(0.004), "<1%");
  assert.equal(chanceText(0.0099), "<1%");
  assert.equal(chanceText(0), "<1%");
  assert.equal(chanceText(0.01), "1%");
  assert.equal(chanceText(0.5), "50%");
  assert.equal(chanceText(0.995), ">99%");
  assert.equal(chanceText(0.99), "99%");
  assert.equal(chanceText(0.996), ">99%");
  assert.equal(chanceText(1), ">99%");
  assert.equal(chanceText(0.005), "<1%");
  assert.equal(chanceText(null), null);
});

test("the ladder speaks both languages, with no technical words", () => {
  assert.equal(LADDER.en.floor, "Long with a floor");
  assert.equal(LADDER.uk.floor, "Лонг із підлогою");
  assert.equal(LADDER.en.until("20:00"), "until 20:00 UTC");
  assert.equal(LADDER.uk.until("20:00"), "до 20:00 UTC");
});

test("the shelf heads «All» with the ladder and keeps the cards off it; the call's strip says nothing it cannot keep", () => {
  const shelf = read("terminal/predict/PredictScreen.tsx");
  assert.match(shelf, /<LadderStrip\b[^>]*\/>\s*<CallStrip\b/, "the ladder over the call");
  assert.match(shelf, /withoutLadder\([^\n]*ladderKeys\(/, "the list without the ladder's markets");
  assert.doesNotMatch(shelf, /pm-amm\//, "the shelf reads no provider's code itself");
  assert.doesNotMatch(read("terminal/predict/ladder/LadderStrip.tsx"), /pm-amm\/|terminal\/futures/, "the ladder's row takes the long's address as a plain line");
  const strip = read("terminal/predict/calls/CallStrip.tsx");
  assert.match(strip, /\bfund\s*!==\s*true\b/, "no call today and no fund known — nothing in its place");
  assert.match(read("terminal/predict/calls/CallsScreen.tsx"), /\bfund\s*!==\s*true\b/, "the calls' page without a call: no promise until the fund is known");
  assert.doesNotMatch(read("terminal/predict/calls/CallsScreen.tsx"), /\bfund\s*===\s*false\b/);
});
