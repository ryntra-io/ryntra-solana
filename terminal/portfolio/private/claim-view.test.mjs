// The page of a private link always leaves a way on. Before: a link that could not be read left one line and
// no button at all — a person who had never signed in to Ryntra could not take their money. Every state as a table, and
// the screen held to it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { claimView, readsAgainWith } from "./claim-view.ts";

const base = { read: "ready", held: 5n, taken: false, owner: false, privateTo: false, walletless: false };
const view = (over) => claimView({ ...base, ...over });

test("a link that could not be read always offers the next step — never nothing, never the take buttons", () => {
  assert.equal(view({ read: "failed", held: null }), "unreadConnect", "no wallet: connect one, and it is read again");
  assert.equal(view({ read: "failed", held: null, walletless: true }), "unreadCopy", "a phone with no wallet: copy the link");
  assert.equal(view({ read: "failed", held: null, owner: true }), "unreadAgain", "a wallet is here: try again");
  assert.equal(view({ read: "failed", held: null, owner: true, privateTo: true }), "unreadAgain", "what the link holds is not known: nothing to take yet");
  for (const owner of [false, true]) for (const walletless of [false, true]) assert.match(view({ read: "failed", held: null, owner, walletless }), /^unread/);
});

test("a link that was read: connect, copy, take — and nothing to take from an empty one", () => {
  assert.equal(view({}), "connect");
  assert.equal(view({ walletless: true }), "copy");
  assert.equal(view({ owner: true }), "takeWallet");
  assert.equal(view({ owner: true, privateTo: true }), "takeBoth");
  assert.equal(view({ held: 0n, owner: true }), "empty");
  assert.equal(view({ owner: true, taken: true }), "taken");
  assert.equal(view({ read: "reading", held: null }), "reading");
  assert.equal(view({ read: "broken", held: null, owner: true }), "broken", "a cut link is not read again");
});

test("a wallet that comes after a failed read makes the page read again — and only then", () => {
  assert.equal(readsAgainWith("failed", true), true);
  assert.equal(readsAgainWith("failed", false), false);
  for (const read of ["reading", "broken", "ready"]) assert.equal(readsAgainWith(read, true), false, read);
});

test("the screen stands on that table: the link proves itself, a failed read has its button, taking passes the rules", () => {
  const screen = readFileSync(fileURLToPath(new URL("./ClaimScreen.tsx", import.meta.url)), "utf8");
  assert.match(screen, /openLinkSession\(seed\);\s*const ctx = await loadPrivate\(\);\s*const link = await readLink\(ctx, seed\);/, "the link is named to the relay's keeper before the first call");
  assert.match(screen, /useEffect\(\(\) => \(\) => closeLinkSession\(\), \[\]\);/, "and let go with the page");
  assert.match(screen, /view === 'unreadConnect' \? <Action onClick=\{connectWallet\}>/, "not read, no wallet: the one amber action is «Connect wallet»");
  assert.match(screen, /view === 'unreadAgain' \? \(\s*<Quiet /, "«Try again» is quiet");
  assert.match(screen, /readsAgainWith\(readNow\.current, owner !== null\)/, "a wallet that comes reads the link again");
  assert.match(screen, /const proved = await proveForRelay\(connection\);[\s\S]*?takeLink\(ctx, state, connection\.address, into\)/, "the wallet proves itself before the take is sent");
  assert.match(screen, /failureText\(failure, w\)/, "a rule that holds the take is said in its own line");
  assert.doesNotMatch(screen, /fetch\(|localStorage|sessionStorage|console\./, "the page itself asks no server, keeps and logs nothing");
  // One amber action in every state: the views that draw `Action` never overlap.
  const amber = [...screen.matchAll(/view === '([A-Za-z]+)'(?: \|\| view === '([A-Za-z]+)')? \? (?:\(\s*<>\s*)?(?:copyLink|<Action)/g)].flatMap((m) => [m[1], m[2]].filter(Boolean));
  assert.deepEqual(amber.sort(), ["connect", "copy", "takeBoth", "takeWallet", "unreadConnect", "unreadCopy"].sort());
  assert.equal(new Set(amber).size, amber.length, "each view has its own, single action");
});
