// Run from repo root: node --test terminal/futures/journal/journal-view.test.mjs
//
// The journal screen's own small rules: where a period starts, a trade's length, and the person's note with its labels —
// kept by their codes, said in the screen's language. Pure: no browser, no network.
import assert from "node:assert/strict";
import test from "node:test";

import { inPeriod, labelKey, periodStart, PERIODS } from "./journal-view.ts";
import { LABEL_CODES, notesKey, readNotes, writeNote } from "./notes.ts";
import { JOURNAL } from "./words.ts";

const DAY = 86_400_000;

function memory() {
  const kept = new Map();
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value), removeItem: (key) => void kept.delete(key), kept };
}

test("a period starts so many days back; «all» has no start", () => {
  const now = 100 * DAY;
  assert.deepEqual(PERIODS.map((period) => periodStart(period, now)), [93 * DAY, 70 * DAY, 10 * DAY, null]);
  const trips = [{ closedAt: 95 * DAY }, { closedAt: 60 * DAY }, { closedAt: null }];
  assert.equal(inPeriod(trips, "7", now).length, 1);
  assert.equal(inPeriod(trips, "90", now).length, 2);
  assert.equal(inPeriod(trips, "all", now).length, 3);
});

test("labels are kept by their codes and said in the language of the screen", () => {
  const storage = memory();
  const saved = writeNote(storage, "W", "t1", { note: "kept the plan", labels: ["plan", "late"] });
  assert.deepEqual(saved.t1, { note: "kept the plan", labels: ["plan", "late"] });
  assert.equal(storage.kept.get(notesKey("W")), JSON.stringify({ t1: { note: "kept the plan", labels: ["plan", "late"] } }), "codes on the device, never a language's words");
  /* Anything that is no code — a word of some language, a number — is not a label. */
  storage.kept.set(notesKey("W"), JSON.stringify({ t1: { note: "", labels: ["за планом", "plan", 7, "plan", "size"] } }));
  assert.deepEqual(readNotes(storage, "W").t1.labels, ["plan", "size"]);
  /* Every code has its word in both languages, and no two codes share one. */
  for (const lang of ["en", "uk"]) {
    const said = LABEL_CODES.map((code) => JOURNAL[lang][labelKey(code)]);
    assert.equal(said.every((word) => typeof word === "string" && word.length > 0), true);
    assert.equal(new Set(said).size, LABEL_CODES.length);
  }
  assert.deepEqual(writeNote(storage, "W", "t1", { note: " ", labels: [] }), {}, "an empty note is removed");
  assert.deepEqual(readNotes(null, "W"), {});
});
