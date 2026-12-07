import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { base64Of, hearRecording, readVoicePrice, voiceBody } from "./record.ts";
import {
  IDLE,
  RECORD_MAX_S,
  SHOWN_MS,
  busy,
  clockText,
  lineOf,
  mediaError,
  pathOf,
  recognitionError,
  recordCredits,
  recordMime,
  recordSeconds,
  serverMiss,
  shownFor,
  speechLang,
  step,
} from "./voice-model.ts";
import { VOICE } from "./words.ts";

/* The microphone in the agent's line: it only writes words into the line; the person sends them. */

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const run = (events, from = IDLE) => events.reduce(step, from);

test("the browser path: pressed, open, words as they come, recognized, then quiet again", () => {
  let state = step(IDLE, { type: "press", path: "browser" });
  assert.deepEqual(state, { kind: "starting", path: "browser" });
  assert.equal(lineOf(state), "starting");
  state = step(state, { type: "open", at: 1_000 });
  assert.deepEqual(state, { kind: "listening", path: "browser", heard: "", since: 1_000 });
  assert.equal(lineOf(state), "listening");
  state = step(state, { type: "heard", text: "  buy   SOL " });
  assert.equal(state.heard, "buy SOL");
  state = step(state, { type: "done", text: "buy SOL for 1 USDC" });
  assert.deepEqual(state, { kind: "recognized", text: "buy SOL for 1 USDC" });
  assert.equal(lineOf(state), "recognized");
  assert.equal(shownFor(state), SHOWN_MS.recognized);
  assert.deepEqual(step(state, { type: "settle" }), IDLE);
});

test("the record path: listening with a clock, then heard on the server, then recognized", () => {
  let state = run([
    { type: "press", path: "record" },
    { type: "open", at: 5 },
  ]);
  assert.equal(lineOf(state), "recording");
  state = step(state, { type: "send" });
  assert.deepEqual(state, { kind: "hearing" });
  assert.equal(lineOf(state), "hearing");
  assert.ok(busy(state));
  state = step(state, { type: "done", text: "стань за виклик на 20" });
  assert.deepEqual(state, { kind: "recognized", text: "стань за виклик на 20" });
});

test("«send» belongs to a recording only: the browser path ends by its own words", () => {
  const listening = run([
    { type: "press", path: "browser" },
    { type: "open", at: 1 },
  ]);
  assert.equal(step(listening, { type: "send" }), listening);
});

test("nothing said is a miss, not an empty line; a refused microphone is its own state", () => {
  const listening = run([
    { type: "press", path: "browser" },
    { type: "open", at: 1 },
  ]);
  assert.deepEqual(step(listening, { type: "done", text: "   " }), { kind: "missed", why: "missed" });
  const denied = step(listening, { type: "miss", why: "denied" });
  assert.deepEqual(denied, { kind: "denied" });
  assert.equal(lineOf(denied), "denied");
  assert.equal(shownFor(denied), SHOWN_MS.denied);
  assert.equal(lineOf(step(listening, { type: "miss", why: "nomic" })), "nomic");
  assert.equal(lineOf(step(listening, { type: "miss", why: "credits" })), "credits");
  assert.deepEqual(step(denied, { type: "settle" }), IDLE);
});

test("after a miss or a recognized line a press starts again; a press while open is not a new try", () => {
  for (const from of [{ kind: "denied" }, { kind: "missed", why: "missed" }, { kind: "recognized", text: "x" }]) {
    assert.deepEqual(step(from, { type: "press", path: "browser" }), { kind: "starting", path: "browser" });
  }
  const listening = run([
    { type: "press", path: "record" },
    { type: "open", at: 1 },
  ]);
  assert.equal(step(listening, { type: "press", path: "record" }), listening);
});

test("Esc drops anything back to the quiet microphone; late events of a dropped try change nothing", () => {
  const listening = run([
    { type: "press", path: "browser" },
    { type: "open", at: 1 },
  ]);
  const dropped = step(listening, { type: "cancel" });
  assert.deepEqual(dropped, IDLE);
  assert.equal(lineOf(dropped), null);
  assert.equal(shownFor(dropped), null);
  for (const late of [{ type: "open", at: 2 }, { type: "heard", text: "a" }, { type: "done", text: "a" }, { type: "miss", why: "failed" }, { type: "send" }, { type: "settle" }]) {
    assert.deepEqual(step(dropped, late), IDLE, late.type);
  }
});

test("a recognized line is not undone by a late miss", () => {
  const done = { kind: "recognized", text: "buy SOL" };
  assert.equal(step(done, { type: "miss", why: "failed" }), done);
});

test("words longer than the line takes are cut", () => {
  const listening = run([
    { type: "press", path: "browser" },
    { type: "open", at: 1 },
  ]);
  assert.equal(step(listening, { type: "done", text: "a".repeat(900) }).text.length, 500);
});

test("the path: the browser's own first, a recording with a wallet, else no microphone at all", () => {
  assert.equal(pathOf({ browser: true, recorder: true, wallet: false }), "browser");
  assert.equal(pathOf({ browser: true, recorder: true, wallet: true, refused: true }), "record");
  assert.equal(pathOf({ browser: false, recorder: true, wallet: true }), "record");
  assert.equal(pathOf({ browser: false, recorder: true, wallet: false }), null, "no wallet and no browser path: no empty button");
  assert.equal(pathOf({ browser: true, recorder: false, wallet: true, refused: true }), null);
  assert.equal(pathOf({ browser: false, recorder: false, wallet: true }), null);
});

test("the recognition speaks the interface's language", () => {
  assert.equal(speechLang("uk"), "uk-UA");
  assert.equal(speechLang("en"), "en-US");
});

test("the browser's errors read as a person's states", () => {
  assert.equal(recognitionError("not-allowed"), "denied");
  assert.equal(recognitionError("no-speech"), "missed");
  assert.equal(recognitionError("audio-capture"), "nomic");
  assert.equal(recognitionError("aborted"), "cancel");
  assert.equal(recognitionError("service-not-allowed"), "fallback");
  assert.equal(recognitionError("network"), "fallback");
  assert.equal(recognitionError("something-new"), "failed");
  assert.equal(mediaError("NotAllowedError"), "denied");
  assert.equal(mediaError("NotFoundError"), "nomic");
  assert.equal(mediaError("AbortError"), "failed");
  assert.equal(serverMiss("VOICE_NOT_HEARD"), "missed");
  assert.equal(serverMiss("CREDITS_DAY_CAP"), "credits");
  assert.equal(serverMiss("AGENT_BUDGET_EXHAUSTED"), "credits");
  assert.equal(serverMiss("RATE_LIMITED"), "failed");
});

test("a recording's seconds and credits are the server's: each started 30 s, two minutes at most", () => {
  assert.equal(recordSeconds(0), 1);
  assert.equal(recordSeconds(400), 1);
  assert.equal(recordSeconds(30_001), 31);
  assert.equal(recordSeconds(500_000), RECORD_MAX_S);
  assert.equal(recordCredits(6, 1), 6);
  assert.equal(recordCredits(6, 30), 6);
  assert.equal(recordCredits(6, 31), 12);
  assert.equal(recordCredits(6, 120), 24);
  assert.equal(recordCredits(Number.NaN, 10), 0);
  assert.equal(clockText(7.9), "0:07");
  assert.equal(clockText(75), "1:15");
});

test("the recorder's type is sent as the contract reads it", () => {
  const CONTRACT = /^audio\/[a-z0-9.+-]+(?:;\s*codecs="?[a-z0-9.,+ -]+"?)?$/i;
  for (const type of ["audio/webm;codecs=opus", "audio/ogg; codecs=opus", "audio/mp4", "audio/webm"]) {
    const mime = recordMime(type);
    assert.ok(mime && CONTRACT.test(mime), type);
  }
  assert.equal(recordMime("video/webm"), null);
  assert.equal(recordMime(""), null);
});

test("the price is read for the proven wallet; an unproven one is asked to prove itself", async () => {
  const answer = (status, body) => async () => new Response(JSON.stringify(body), { status });
  assert.deepEqual(await readVoicePrice(answer(200, { credits: { prices: { voice: 6 } } })), { ok: true, perThirty: 6 });
  assert.deepEqual(await readVoicePrice(answer(401, {})), { ok: false, proof: true });
  assert.deepEqual(await readVoicePrice(answer(503, {})), { ok: false, proof: false });
  assert.deepEqual(await readVoicePrice(answer(200, { credits: {} })), { ok: false, proof: false });
  assert.deepEqual(await readVoicePrice(async () => Promise.reject(new Error("offline"))), { ok: false, proof: false });
});

test("a recording goes with the price shown and comes back as words — never a question asked", async () => {
  const bytes = new Uint8Array(64).map((_, i) => i);
  const recording = { id: "9b2c3f2e-8f1a-4c55-9a77-2d1f0c6b5a10", bytes, type: "audio/webm;codecs=opus", seconds: 31, lang: "uk", perThirty: 6 };
  const body = voiceBody(recording);
  assert.deepEqual(Object.keys(body).sort(), ["acceptCredits", "audio", "id", "locale", "mime", "seconds"]);
  assert.equal(body.acceptCredits, 12);
  assert.equal(body.locale, "uk");
  assert.equal(Buffer.from(body.audio, "base64").length, 64);
  assert.equal(voiceBody({ ...recording, type: "text/plain" }), null);

  let sent = null;
  const heard = await hearRecording(async (url, init) => {
    sent = { url, init };
    return new Response(JSON.stringify({ text: "купи SOL на 1 USDC", seconds: 31, spent: 12, free: 12, repeat: false, credits: null }), { status: 200 });
  }, recording);
  assert.deepEqual(heard, { ok: true, text: "купи SOL на 1 USDC" });
  assert.equal(sent.url, "/api/v1/assistant/voice");
  assert.equal(sent.init.method, "POST");
  assert.equal(sent.init.credentials, "same-origin");

  const refused = await hearRecording(async () => new Response(JSON.stringify({ error: { code: "CREDITS_DAY_CAP", message: "x" } }), { status: 402 }), recording);
  assert.deepEqual(refused, { ok: false, why: "credits" });
  assert.deepEqual(await hearRecording(async () => Promise.reject(new Error("offline")), recording), { ok: false, why: "failed" });
});

test("base64 of a long recording does not overflow the call stack", () => {
  const bytes = new Uint8Array(300_000).fill(65);
  assert.equal(Buffer.from(base64Of(bytes), "base64").length, 300_000);
});

test("every line has its words in both languages, and the credits read naturally", () => {
  for (const line of ["starting", "listening", "hearing", "recognized", "denied", "missed", "nomic", "failed"]) {
    assert.equal(typeof VOICE.en[line], "string", line);
    assert.equal(typeof VOICE.uk[line], "string", line);
  }
  assert.equal(VOICE.uk.credits(1), "1 кредит");
  assert.equal(VOICE.uk.credits(2), "2 кредити");
  assert.equal(VOICE.uk.credits(6), "6 кредитів");
  assert.equal(VOICE.uk.credits(12), "12 кредитів");
  assert.equal(VOICE.uk.credits(24), "24 кредити");
  assert.equal(VOICE.en.credits(1), "1 credit");
  assert.equal(VOICE.en.recording("0:07", "6 credits"), "Listening 0:07 · 6 credits");
});

test("the microphone only writes words: it never sends, signs or trades, and it is never amber", () => {
  const voice = read("./Voice.tsx");
  for (const word of ["say(", "handOff", "signTransaction", "sendTransaction", "funnelSay"]) assert.ok(!voice.includes(word), word);
  assert.ok(voice.includes("beginSentence"), "the words go into the line the person sends from");
  const css = read("./voice.module.css");
  assert.ok(!/--amber/.test(css), "no amber on the microphone");
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css), "colours by token only");
  const line = read("../AgentLine.tsx");
  assert.equal((line.match(/<Voice \/>/g) ?? []).length, 1, "mounted once, in the agent's line");
  const hero = read("../../market/HomeHero.tsx");
  assert.equal((hero.match(/<Voice put=/g) ?? []).length, 1, "and once in the agent's field of the Market and the phone's Agent tab, writing into that field");
});
