import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { narrowGuess } from "./narrow-guess.ts";

const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const ANDROID_TABLET = "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DESK = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

test("Chrome's own hint decides first", () => {
  assert.equal(narrowGuess("?1", DESK), true);
  assert.equal(narrowGuess("?0", ANDROID), false);
});

test("without the hint, a phone's user agent is a phone", () => {
  assert.equal(narrowGuess(null, ANDROID), true);
  assert.equal(narrowGuess(null, IPHONE), true);
});

test("a desk, a tablet or nothing said is not a phone", () => {
  assert.equal(narrowGuess(null, DESK), false);
  assert.equal(narrowGuess(null, IPAD), false);
  assert.equal(narrowGuess(null, ANDROID_TABLET), false);
  assert.equal(narrowGuess(undefined, undefined), false);
});

test("the frame hands the guess to every screen, and hydration reads the same guess", () => {
  const layout = readFileSync(new URL("../../app/(terminal)/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /requestNarrow\(\)/);
  assert.match(layout, /narrow=\{narrow\}/);
  const hook = readFileSync(new URL("./useNarrow.ts", import.meta.url), "utf8");
  assert.match(hook, /\(\) => guess,/);
});
