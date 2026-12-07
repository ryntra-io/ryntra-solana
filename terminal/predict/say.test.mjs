import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { bookOf } from "../../city/lib/command/parse.ts";
import { rowLabel } from "../shell/ask-label.ts";
import { EVERY_GATE, askHref, askRows, modelWanted, newMarketRow } from "../shell/ask-route.ts";
import { CREATE_PATH } from "./actions.ts";
import { readCreateMarket, readEnd } from "./say.ts";

/* A market asked of the agent's line: «створи ринок: … до …», «create a market: … by …» opens the creation's form with
   the question and the end filled. The line fills; it never signs. Dates are read in the person's own zone, so the
   tests read them back the same way. */

const REPO = fileURLToPath(new URL("../..", import.meta.url));
/** Wednesday, 2 December 2026, noon — in whatever zone the tests run. */
const NOW = new Date(2026, 11, 2, 12, 0, 0);
const parts = (ms) => {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];
};
const BOOK = bookOf([{ id: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "JUP", icon: null, verified: true, mcap: 9e8, liquidity: 1e6 }]);
const NONE = { subject: null };
const ALL = () => true;

test("the sentence that asks for a market gives its question and its end, in both languages", () => {
  const uk = readCreateMarket("створи ринок: Чи випаде сніг у Києві до 31 грудня", NOW);
  assert.equal(uk.question, "Чи випаде сніг у Києві");
  assert.deepEqual(parts(uk.endsAt), [2026, 12, 31, 23, 59], "a day named with no time ends with that day");
  const en = readCreateMarket("create a market: Will it snow in Kyiv by Dec 31?", NOW);
  assert.equal(en.question, "Will it snow in Kyiv?", "a question asked with its mark keeps it");
  assert.deepEqual(parts(en.endsAt), [2026, 12, 31, 23, 59]);
  assert.deepEqual(parts(readCreateMarket("Create a market: SOL above $300 by 2027-01-15 18:00", NOW).endsAt), [2027, 1, 15, 18, 0]);
  assert.deepEqual(parts(readCreateMarket("запусти мені ринок прогнозів — «Біткоїн вище 150 тисяч» до 15.01.2027 о 18:00", NOW).endsAt), [2027, 1, 15, 18, 0]);
  assert.equal(readCreateMarket("запусти мені ринок прогнозів — «Біткоїн вище 150 тисяч» до 15.01.2027 о 18:00", NOW).question, "Біткоїн вище 150 тисяч");
  assert.deepEqual(parts(readCreateMarket("make a market: rain in Lisbon until Friday", NOW).endsAt), [2026, 12, 4, 23, 59]);
  assert.deepEqual(parts(readCreateMarket("зроби ринок: дощ у Львові до п'ятниці", NOW).endsAt), [2026, 12, 4, 23, 59]);
  assert.deepEqual(parts(readCreateMarket("створити ринок: курс вище 45 до кінця року", NOW).endsAt), [2026, 12, 31, 23, 59]);
  assert.deepEqual(parts(readCreateMarket("start a market: launch happens by tomorrow", NOW).endsAt), [2026, 12, 3, 23, 59]);
  // A day already behind this year is next year's.
  assert.deepEqual(parts(readCreateMarket("create a market: spring comes early by March 1", NOW).endsAt), [2027, 3, 1, 23, 59]);
});

test("a «до» that is no date stays in the question; no end is guessed, and a past one is not taken", () => {
  const said = readCreateMarket("створи ринок: Чи дійде SOL до 300 доларів", NOW);
  assert.deepEqual(said, { question: "Чи дійде SOL до 300 доларів", endsAt: null });
  assert.deepEqual(readCreateMarket("create a market: Will the team ship by the deadline", NOW), { question: "Will the team ship by the deadline", endsAt: null });
  assert.deepEqual(readCreateMarket("create a market: was it cold by 2020-01-01", NOW), { question: "was it cold by 2020-01-01", endsAt: null }, "an end already past is no end");
  assert.deepEqual(readCreateMarket("створи ринок", NOW), { question: "", endsAt: null }, "the form opens empty for the person to fill");
  assert.equal(readEnd("31 лютого", NOW), null, "no such day");
  // A number is no day: «до 1.5» stays in the question; a day written with its month in two digits is one.
  assert.deepEqual(readCreateMarket("створи ринок: Чи впаде курс до 1.5", NOW), { question: "Чи впаде курс до 1.5", endsAt: null });
  assert.deepEqual(readCreateMarket("create a market: Will SOL dip by 2.5", NOW), { question: "Will SOL dip by 2.5", endsAt: null });
  assert.equal(readEnd("1.5", NOW), null);
  assert.deepEqual(parts(readEnd("1.05", NOW)), [2027, 5, 1, 23, 59]);
  assert.deepEqual(parts(readEnd("1.5.2027", NOW)), [2027, 5, 1, 23, 59], "with its year a short month is a day");
  assert.equal(readEnd("someday", NOW), null);
});

test("only a market asked for is read: the Market shelf, a token's launch and a question stay what they were", () => {
  for (const other of ["відкрий ринок", "open the market", "ринок", "запусти мені токен", "launch a token", "what is a prediction market?", "buy JUP for 50", "create a marketplace"]) {
    assert.equal(readCreateMarket(other, NOW), null, other);
  }
  assert.ok(readCreateMarket("відкрий ринок прогнозів: сніг до завтра", NOW));
  assert.ok(readCreateMarket("open a prediction market: snow by tomorrow", NOW));
});

test("the agent's line opens the creation's form for it — first and alone, filled, never signed; the shelf off, no such row", () => {
  const rows = askRows("створи ринок: Чи випаде сніг у Києві до 31 грудня", BOOK, NONE, ALL, EVERY_GATE);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].target, { shelf: "predict", mint: null, path: CREATE_PATH });
  assert.equal(rows[0].newMarket.question, "Чи випаде сніг у Києві");
  assert.equal(askHref(rows[0].target, "live"), "/predictions/new");
  assert.equal(rowLabel(rows[0], "uk"), "Створити ринок · Чи випаде сніг у Києві");
  assert.equal(rowLabel(newMarketRow("create a market", ALL, NOW), "en"), "Create a market");
  assert.equal(modelWanted("створи ринок: Чи випаде сніг у Києві до 31 грудня", rows[0]), false, "the line read it itself: no model is asked");
  const off = askRows("create a market: snow by tomorrow", BOOK, NONE, (id) => id !== "predict", EVERY_GATE);
  assert.ok(off.every((row) => !row.newMarket && row.target.shelf !== "predict"));
  assert.ok(askRows("buy JUP for 50", BOOK, NONE, ALL, EVERY_GATE).every((row) => !row.newMarket), "a spot buy stays a spot buy");
  // The form takes the sentence handed to its address and fills its fields; the one signature is the form's own action.
  const form = readFileSync(join(REPO, "terminal/predict/create/CreateScreen.tsx"), "utf8");
  assert.match(form, /useAskHere\(\(ask\) => \{\s*const said = readCreateMarket\(ask\.said\);/);
  const reader = readFileSync(join(REPO, "terminal/predict/say.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(reader, /\bsign|fetch|wallet|import /i, "the reader is pure: it reaches nothing");
});
