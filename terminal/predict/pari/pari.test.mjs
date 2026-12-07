import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildPari, followPari, pariFresh, refusedOf, signAndSendPari, signatureOfSigned } from "./flow.ts";
import { base58 } from "../../../lib/predictions/pm-amm/base58.ts";
import {
  LAUNCH_RENT_LAMPORTS,
  MIN_STAKE_RAW,
  NEW_PARI_PATH,
  PARI_PATH,
  coinText,
  countdownOf,
  emptyForm,
  graduatedOf,
  stakeCoinOf,
  stakeChoices,
  commitEndOf,
  typedOfRaw,
  isWayOut,
  judgeChoices,
  judgeOn,
  judgeShown,
  lacksOf,
  leftText,
  levelNear,
  priceOf,
  readyBets,
  readyHref,
  readyOf,
  localOfSeconds,
  lostOf,
  mineOf,
  moveBody,
  moveOf,
  heldMove,
  ticketKey,
  oneSided,
  openBody,
  pageOf,
  pariHref,
  payoutIf,
  percentText,
  rawOfTyped,
  refusalOf,
  refusalRebuilds,
  solText,
  splitOf,
  stageOf,
  stakeOf,
  viewOf,
} from "./model.ts";
import { PARI, PARI_CARD } from "./words.ts";

/* Bets between people: the pure logic of the screens (where a bet stands, the wallet's one move, the split,
   the clock, the new bet's form and its body) and the ticket's flow from the body to the chain's word, on a network and
   a wallet that are fakes. Nothing here reaches a chain. */

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");

const OWNER = "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N";
const OTHER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const VAULT = "BetVau1tAddress1111111111111111111111111111";
const USDC = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 };
const NOW = 1_800_000_000;

/** A bet as the engine's read gives it; each test changes what it needs. */
function bet(over = {}) {
  return {
    vault: VAULT,
    vaultId: "1",
    name: "Will it snow in Kyiv on Sunday?",
    authority: OWNER,
    resolver: OWNER,
    judge: "creator",
    collateral: USDC,
    commitEnd: NOW + 3_600,
    marketEnd: NOW + 90_000,
    voidAt: NOW + 180_000,
    yesTotal: "70000000",
    noTotal: "30000000",
    commitCount: 3,
    minTotal: "1000000",
    chanceBps: null,
    state: "collecting",
    market: null,
    winning: null,
    rule: null,
    ruleHash: null,
    decidesAt: null,
    launchRent: null,
    mine: null,
    ...over,
  };
}

const mine = (over = {}) => ({ yes: "0", no: "0", payout: null, can: [], ...over });

test("the pages live on the «Predictions» shelf, each behind its switch, and the shelf has a door to them", () => {
  assert.equal(PARI_PATH, "/predictions/pari");
  assert.equal(NEW_PARI_PATH, "/predictions/pari/new");
  assert.equal(pariHref(VAULT), `/predictions/pari/${VAULT}`);
  for (const page of ["app/(terminal)/predictions/pari/page.tsx", "app/(terminal)/predictions/pari/new/page.tsx", "app/(terminal)/predictions/pari/[vault]/page.tsx"]) {
    assert.ok(existsSync(join(REPO, page)), page);
    assert.match(read(page), /if \(!shelfOn\("predict"\)\) notFound\(\);/);
  }
  assert.ok(existsSync(join(REPO, "app/(terminal)/predictions/pari/[vault]/opengraph-image.tsx")), "a bet has its own card");
  assert.match(read("terminal/predict/PredictScreen.tsx"), /<PariDoor \/>/);
  assert.match(read("terminal/predict/MineScreen.tsx"), /<MinePari owner=\{owner\} \/>/);
});

test("the reads are taken only in their own shape: a bet, a page with its next, the judge's answer", () => {
  assert.equal(viewOf(bet()).vault, VAULT);
  assert.equal(viewOf({ vault: VAULT }), null);
  assert.equal(viewOf(null), null);
  const page = pageOf({ pari: [bet()], next: "abc" });
  assert.equal(page.pari.length, 1);
  assert.equal(page.next, "abc");
  assert.equal(pageOf({ pari: [bet()] }).next, null);
  assert.equal(pageOf({ items: [] }), null);
  assert.equal(judgeOn({ ryntra: true }), true);
  assert.equal(judgeOn({ ryntra: false }), false);
  assert.equal(judgeOn({}), null);
});

test("where a bet stands: eight states of the engine, six on the screen", () => {
  const stage = (state) => stageOf(bet({ state }));
  assert.equal(stage("collecting"), "collect");
  assert.equal(stage("ready"), "starting");
  assert.equal(stage("live"), "live");
  assert.equal(stage("awaiting"), "deciding");
  assert.equal(stage("resolved"), "result");
  assert.equal(stage("settled"), "result");
  assert.equal(stage("stuck"), "back");
  assert.equal(stage("voided"), "back");
});

test("a ticket that made its move keeps the page for its bet and wallet only", () => {
  const key = ticketKey("claim", "BetA", "", "WalletA");
  assert.equal(heldMove(key, "BetA", "WalletA"), "claim", "collected — the bet read afresh no longer offers it, the ticket stays");
  assert.equal(heldMove(key, "BetB", "WalletA"), null, "another bet");
  assert.equal(heldMove(key, "BetA", "WalletB"), null, "another wallet");
  assert.equal(heldMove(key, "BetA", null), null, "no wallet");
  assert.equal(heldMove(null, "BetA", "WalletA"), null, "nothing held");
  assert.equal(heldMove(ticketKey("commit", "BetA", "yes:5000000", "WalletA"), "BetA", "WalletA"), "commit");
  assert.equal(heldMove("bogus:BetA::WalletA", "BetA", "WalletA"), null);
});

test("the wallet's one move: its money out first, then what only it can do, then a stake", () => {
  assert.equal(moveOf(bet()), null, "no wallet — no move");
  assert.equal(moveOf(bet({ mine: mine({ can: ["commit"] }) })), "commit");
  assert.equal(moveOf(bet({ state: "ready", mine: mine({ can: ["launch"] }) })), "launch");
  assert.equal(moveOf(bet({ state: "awaiting", mine: mine({ can: ["resolve"] }) })), "resolve");
  const won = bet({ state: "resolved", winning: "yes", mine: mine({ yes: "10000000", payout: "14285714", can: ["claim"] }) });
  assert.equal(moveOf(won), "claim");
  assert.equal(lostOf(won), false);
  const lost = bet({ state: "resolved", winning: "yes", mine: mine({ no: "10000000", payout: "0", can: ["claim"] }) });
  assert.equal(moveOf(lost), "close", "a losing stake closes its position");
  assert.equal(lostOf(lost), true);
  assert.equal(moveOf(bet({ state: "voided", mine: mine({ yes: "5000000", payout: "5000000", can: ["claim"] }) })), "refund", "a void pays back through a claim");
  assert.equal(moveOf(bet({ state: "stuck", mine: mine({ yes: "5000000", can: ["refund", "void"] }) })), "refund");
  assert.equal(moveOf(bet({ state: "awaiting", mine: mine({ yes: "5000000", can: ["void"] }) })), "void");
  // Money out outranks a judge's word: a claim stands before a resolve.
  assert.equal(moveOf(bet({ state: "resolved", winning: "no", mine: mine({ no: "1000000", can: ["resolve", "claim"] }) })), "claim");
  for (const move of ["claim", "close", "refund", "void"]) assert.equal(isWayOut(move), true, move);
  for (const move of ["resolve", "launch", "commit", null]) assert.equal(isWayOut(move), false, String(move));
});

test("«Mine»: what the wallet staked in or acts on, its money out first, newest first after that", () => {
  const a = bet({ vault: "A", commitEnd: NOW + 10, mine: mine({ yes: "1000000", can: ["commit"] }) });
  const b = bet({ vault: "B", state: "resolved", winning: "yes", mine: mine({ yes: "1000000", payout: "2000000", can: ["claim"] }) });
  const c = bet({ vault: "C", mine: mine({ can: ["commit"] }) });
  const d = bet({ vault: "D", state: "ready", mine: mine({ can: ["launch"] }) });
  const e = bet({ vault: "E", commitEnd: NOW + 20, mine: mine({ no: "1000000", can: ["commit"] }) });
  assert.deepEqual(mineOf([a, b, c, d, e]).map((v) => v.vault), ["B", "D", "E", "A"]);
  assert.equal(stakeOf(a), 1_000_000n);
});

test("amounts: raw units in the coin's measure, typed amounts back to raw, never a zero for a tiny stake", () => {
  assert.equal(coinText(70_000_000n, 6), "70");
  assert.equal(coinText("12500000", 6), "12.5");
  assert.equal(coinText(1_234_567_890_000n, 6), "1,234,567.89");
  assert.equal(coinText(1n, 6), "0.01");
  assert.equal(coinText(0n, 6), "0");
  assert.equal(rawOfTyped("12,5", 6), 12_500_000n);
  assert.equal(rawOfTyped("0.000001", 6), 1n);
  assert.equal(rawOfTyped("0.0000001", 6), null, "more places than the coin has");
  assert.equal(rawOfTyped("abc", 6), null);
  assert.equal(rawOfTyped("0", 6), null);
  assert.equal(MIN_STAKE_RAW, 1_000_000n);
  assert.equal(LAUNCH_RENT_LAMPORTS, 35_377_160n + 5_000n + 300_000n);
  // SOL: four places for what a person notices, a network's fee never shown as a zero.
  assert.equal(solText(5_000n), "0.000005");
  assert.equal(solText("35682160"), "0.0357");
  assert.equal(solText(1_500_000_000n), "1.5");
  assert.equal(solText(0n), "0");
});

test("the two sides: shares of the bank, an even quiet split with nothing in, a one-sided warning under 1%", () => {
  const s = splitOf(bet());
  assert.equal(s.total, 100_000_000n);
  assert.equal(s.yesShare, 0.7);
  assert.equal(Math.round(s.noShare * 100), 30);
  assert.equal(s.even, false);
  assert.equal(splitOf(bet({ yesTotal: "0", noTotal: "0" })).even, true);
  assert.equal(percentText(0.004), "<1");
  assert.equal(percentText(0.996), ">99");
  assert.equal(percentText(0.5), "50");
  assert.equal(oneSided(bet()), false);
  assert.equal(oneSided(bet({ noTotal: "0" })), true);
  assert.equal(oneSided(bet({ yesTotal: "100000000", noTotal: "900000" })), true, "under 1% of the bank");
  assert.equal(oneSided(bet({ yesTotal: "0", noTotal: "0" })), false, "an empty bank is not one-sided");
  // 30 on «No» into a 70/30 bank: the bank of 130 shared by «No»'s 60.
  assert.equal(payoutIf(bet(), "no", 30_000_000n), 130_000_000n * 30_000_000n / 60_000_000n);
  assert.equal(payoutIf(bet(), "yes", 0n), null);
});

test("ready bets: a level near the price now, a minute a day or two on, and «New bet» filled in from its address", () => {
  assert.equal(levelNear(142.37, "price_above"), "145");
  assert.equal(levelNear(0.4812, "price_below"), "0.472");
  assert.equal(levelNear(0, "price_above"), null);
  assert.equal(levelNear(Number.NaN, "price_above"), null);
  const now = 1_764_700_000;
  const bets = readyBets(new Map([["SOL", 142.37], ["JUP", 0.4812]]), now);
  // MET without a price is left out; each minute is a whole hour, a day or two on.
  assert.deepEqual(bets.map((b) => [b.asset, b.kind, b.threshold]), [["SOL", "price_above", "145"], ["JUP", "price_below", "0.472"]]);
  assert.ok(bets.every((b) => b.at % 3_600 === 0 && b.at - now >= 86_400 && b.at - now <= 2 * 86_400 + 3_600));
  const href = readyHref(bets[0]);
  assert.match(href, /^\/predictions\/pari\/new\?/);
  assert.deepEqual(readyOf(href.slice(href.indexOf("?")), now), bets[0]);
  // Only a whole, future bet fills the form.
  assert.equal(readyOf("?asset=SOL&kind=price_above&level=145", now), null);
  assert.equal(readyOf(`?asset=SOL&kind=price_sideways&level=145&at=${now + 86_400}`, now), null);
  assert.equal(readyOf(`?asset=SOL&kind=price_above&level=-1&at=${now + 86_400}`, now), null);
  assert.equal(readyOf(`?asset=SOL&kind=price_above&level=145&at=${now - 60}`, now), null);
});

test("the clock: the one moment the bet counts down to, in its two largest units", () => {
  const units = { d: "d", h: "h", m: "m", s: "s" };
  // One line always: no space in a span of time may break it.
  const said = (seconds) => leftText(seconds, units)?.replace(/ /g, " ");
  assert.doesNotMatch(leftText(3 * 86_400 + 4 * 3_600 + 5, units), / /);
  assert.equal(said(3 * 86_400 + 4 * 3_600 + 5), "3 d 4 h");
  assert.equal(said(2 * 3_600 + 14 * 60), "2 h 14 m");
  assert.equal(said(3_600), "1 h");
  assert.equal(said(45), "45 s");
  assert.equal(leftText(0, units), null);
  assert.deepEqual(countdownOf(bet(), NOW), { to: "stakes", at: NOW + 3_600 });
  assert.deepEqual(countdownOf(bet({ state: "live" }), NOW), { to: "market", at: NOW + 90_000 });
  assert.deepEqual(countdownOf(bet({ state: "awaiting" }), NOW), { to: "grace", at: NOW + 180_000 });
  assert.equal(countdownOf(bet({ state: "awaiting" }), NOW + 200_000), null);
  assert.equal(countdownOf(bet({ state: "resolved" }), NOW), null);
});

test("Ryntra as the judge is offered only while its judge is set up, and only for a price", () => {
  assert.deepEqual(judgeChoices("price", true), ["ryntra", "me", "wallet"]);
  assert.deepEqual(judgeChoices("price", false), ["me", "wallet"]);
  assert.deepEqual(judgeChoices("price", null), ["me", "wallet"], "not known yet — not offered");
  assert.deepEqual(judgeChoices("event", true), ["me", "wallet"]);
  assert.equal(judgeShown({ template: "price", judge: "ryntra" }, false), "me");
  assert.equal(judgeShown({ template: "event", judge: "ryntra" }, true), "me");
  assert.equal(judgeShown({ template: "price", judge: "ryntra" }, true), "ryntra");
});

/** A form a minute from now, filled for a price bet. */
const USDC_PICK = stakeCoinOf("USDC", null);
const at = (over = {}) => ({ now: NOW, coin: USDC_PICK, ryntra: true, owner: null, lang: "en", ...over });

function priceForm(over = {}) {
  return { ...emptyForm(NOW), threshold: "250", amount: "25", minute: localOfSeconds(NOW + 2 * 86_400), ...over };
}

test("a new bet's form: what still stands in its way, one word each, and no limit of Ryntra's on the stake", () => {
  assert.deepEqual(lacksOf(priceForm(), at()), []);
  assert.deepEqual(lacksOf(priceForm({ asset: "sol!" }), at()), ["asset"]);
  assert.deepEqual(lacksOf(priceForm({ threshold: "" }), at()), ["threshold"]);
  assert.deepEqual(lacksOf(priceForm({ minute: localOfSeconds(NOW + 3_700) }), at()), ["minuteSoon"]);
  assert.deepEqual(lacksOf(priceForm({ minute: localOfSeconds(NOW + 40 * 86_400) }), at()), ["minuteFar"]);
  assert.deepEqual(lacksOf(priceForm({ amount: "0.5" }), at()), ["minimum"]);
  assert.deepEqual(lacksOf(priceForm({ amount: "" }), at()), ["amount"]);
  assert.deepEqual(lacksOf(priceForm({ amount: "1000000000" }), at()), [], "any stake the program takes");
  assert.deepEqual(lacksOf(priceForm({ judge: "wallet", judgeWallet: "nope" }), at()), ["judgeWallet"]);
  assert.deepEqual(lacksOf(priceForm({ invited: `${OTHER}, nope` }), at()), ["invited"]);
  const event = { ...emptyForm(NOW), template: "event", amount: "5", question: "", known: localOfSeconds(NOW + 86_400) };
  assert.deepEqual(lacksOf(event, at()), ["question"]);
  assert.deepEqual(lacksOf({ ...event, question: "Ж".repeat(40) }, at()), ["questionLong"], "the program counts bytes, not letters");
  assert.deepEqual(lacksOf({ ...event, question: "Snow on Sunday?", known: localOfSeconds(NOW + 3_700) }, at()), ["knownSoon"]);
});

test("a new bet's body: the judge, who starts the market, the invited without the creator", () => {
  const ryntra = openBody(priceForm({ invited: `${OTHER}\n${OWNER}` }), at({ owner: OWNER, ryntra: true }));
  assert.equal(ryntra.kind, "open");
  assert.equal(ryntra.resolver, null, "Ryntra's judge: the engine names it");
  assert.equal(ryntra.launchBy, "ryntra");
  assert.equal(ryntra.amountRaw, "25000000");
  assert.equal(ryntra.commitEnd, NOW + 3_600);
  assert.equal(ryntra.collateral, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "the stake coin is named, USDC by default");
  assert.deepEqual(ryntra.allowlist, [OTHER]);
  assert.deepEqual(ryntra.template, { type: "price", asset: "SOL", kind: "price_above", threshold: "250", at: Math.floor((NOW + 2 * 86_400) / 60) * 60 });
  const off = openBody(priceForm(), at({ owner: OWNER, ryntra: false }));
  assert.equal(off.resolver, OWNER, "no judge of Ryntra's — the creator judges");
  assert.equal(off.launchBy, "self", "and starts the market");
  const other = openBody(priceForm({ judge: "wallet", judgeWallet: OTHER }), at({ owner: OWNER, ryntra: true }));
  assert.equal(other.resolver, OTHER);
  assert.equal(other.launchBy, "self");
  assert.equal(openBody(priceForm({ amount: "" }), at({ owner: OWNER, ryntra: true })), null);
});

test("the stake coin: any coin the wallet holds, by ticker or address; USDC without a wallet; SOL as wSOL", () => {
  const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const FAKE = "FAKEyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvC";
  const WSOL = "So11111111111111111111111111111111111111112";
  const held = {
    tokens: new Map([
      [JUP, { spendableRaw: "5000000", decimals: 6 }],
      [FAKE, { spendableRaw: "1", decimals: 9 }],
      [OTHER, { spendableRaw: "9000000", decimals: 2 }],
    ]),
    names: new Map([
      [JUP, { symbol: "JUP", verified: true }],
      [FAKE, { symbol: "JUP", verified: false }],
      [OTHER, { symbol: "KITE", verified: null }],
    ]),
  };
  assert.deepEqual(stakeCoinOf("usdc", null), { ok: true, coin: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 } });
  assert.deepEqual(stakeCoinOf("jup", held), { ok: true, coin: { mint: JUP, symbol: "JUP", decimals: 6 } }, "a shared ticker: the verified coin");
  assert.deepEqual(stakeCoinOf("kite", held), { ok: true, coin: { mint: OTHER, symbol: "KITE", decimals: 2 } }, "any coin the wallet holds");
  assert.deepEqual(stakeCoinOf(OTHER, held).ok, true, "by its address too");
  assert.deepEqual(stakeCoinOf(VAULT, held), { ok: false, lack: "coinMissing" }, "a coin the wallet does not hold cannot be staked from it");
  assert.deepEqual(stakeCoinOf("SOL", held), { ok: false, lack: "coinSol" });
  assert.deepEqual(stakeCoinOf("SOL", { tokens: new Map([[WSOL, { spendableRaw: "9", decimals: 9 }]]) }).coin, { mint: WSOL, symbol: "SOL", decimals: 9 });
  assert.deepEqual(stakeCoinOf("", held), { ok: false, lack: "coin" });
  assert.deepEqual(stakeChoices(null).map((c) => c.text), ["USDC"]);
  const quick = stakeChoices(held);
  assert.equal(quick[0].text, "USDC");
  assert.equal(quick[1].mint, JUP, "the verified first");
  assert.ok(quick.some((c) => c.text === FAKE), "a shared ticker is offered by its address");

  const kite = stakeCoinOf("KITE", held);
  const body = openBody(priceForm({ stake: "KITE", amount: "12000.5" }), at({ owner: OWNER, coin: kite }));
  assert.equal(body.collateral, OTHER, "the coin goes to the engine");
  assert.equal(body.amountRaw, "1200050", "in its own decimals");
  assert.deepEqual(lacksOf(priceForm({ stake: "nope" }), at({ coin: stakeCoinOf("nope", held) })), ["coinMissing"]);
});

test("stakes are taken for any length the program takes: a quick choice, or until the person's own moment", () => {
  assert.equal(commitEndOf({ collect: 600, collectUntil: "" }, NOW), NOW + 600);
  const own = priceForm({ collect: null, collectUntil: localOfSeconds(NOW + 5_400) });
  assert.equal(commitEndOf(own, NOW), Math.floor((NOW + 5_400) / 60) * 60);
  assert.deepEqual(lacksOf(own, at()), []);
  assert.deepEqual(lacksOf(priceForm({ collect: 30 }), at()), ["collect"], "under a minute");
  assert.deepEqual(lacksOf(priceForm({ collect: null, collectUntil: localOfSeconds(NOW + 8 * 86_400), minute: localOfSeconds(NOW + 9 * 86_400) }), at()), ["collect"], "over seven days");
  assert.deepEqual(lacksOf(priceForm({ collect: null, collectUntil: "" }), at()), ["collect"]);
  assert.equal(openBody(own, at({ owner: OWNER })).commitEnd, commitEndOf(own, NOW));
});

test("a typed stake is read in the screen's language; the creator is not counted among the invited", () => {
  assert.equal(rawOfTyped("1,000", 6, "en"), 1_000_000_000n, "a thousand in English");
  assert.equal(rawOfTyped("1,5", 6, "en"), 1_500_000n);
  assert.equal(rawOfTyped("1,000", 6, "uk"), 1_000_000n, "a comma is the decimal point in Ukrainian");
  assert.equal(rawOfTyped("1 000,5", 6, "uk"), 1_000_500_000n, "spaces group the thousands");
  assert.equal(typedOfRaw(12_500_000n, 6), "12.5");
  const seven = [OTHER, VAULT, "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T", "3Mc6vR6hFxmgzz5fV1NqZEc6WVFmz1JaC3ri6WkYAbHZ", "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj", "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH", "2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9"];
  assert.deepEqual(lacksOf(priceForm({ invited: [OWNER, ...seven].join(" ") }), at({ owner: OWNER })), [], "seven beside the creator");
  assert.deepEqual(lacksOf(priceForm({ invited: [...seven, "Fp5Q3VEvHZtxmS2Kzyf5WJmXDH6rBXfWzpAg4LgwqETf"].join(" ") }), at({ owner: OWNER })), ["invitedMany"]);
});

test("a move's body names only what the move needs", () => {
  assert.deepEqual(moveBody("commit", OWNER, VAULT, { side: "no", amountRaw: 5_000_000n }), { kind: "commit", owner: OWNER, vault: VAULT, side: "no", amountRaw: "5000000" });
  assert.deepEqual(moveBody("resolve", OWNER, VAULT, { side: "yes" }), { kind: "resolve", owner: OWNER, vault: VAULT, side: "yes" });
  assert.deepEqual(moveBody("close", OWNER, VAULT), { kind: "claim", owner: OWNER, vault: VAULT }, "closing a losing position is a claim");
  assert.deepEqual(moveBody("refund", OWNER, VAULT), { kind: "refund", owner: OWNER, vault: VAULT });
});

test("the server's refusals in the screens' words: an aged ticket, a moved blockhash, a spent one", () => {
  assert.equal(refusalOf("QUOTE_EXPIRED", ""), "aged");
  assert.equal(refusalOf("ORDER_REFUSED", "signed:BLOCKHASH"), "blockhash");
  assert.equal(refusalOf("ORDER_REFUSED", "signed:SPENT"), "spent");
  assert.equal(refusalOf("ORDER_REFUSED", "signed:INSTRUCTIONS"), "check");
  assert.equal(refusalOf("ORDER_REFUSED", "Not enough SOL for the fee"), "sol");
  assert.equal(refusalOf("RATE_LIMITED", ""), "busy");
  assert.equal(refusalOf("UNAVAILABLE", ""), "stopped");
  assert.equal(refusalOf("NOT_FOUND", ""), "gone");
  assert.equal(refusalOf("FORBIDDEN", ""), "forbidden");
  assert.equal(refusalOf("VALIDATION_ERROR", ""), "invalid");
  assert.equal(refusalOf("ORDER_REFUSED", "nope"), "refused");
  assert.equal(refusalRebuilds("aged"), true);
  assert.equal(refusalRebuilds("blockhash"), true);
  assert.equal(refusalRebuilds("spent"), false, "a spent ticket is never sent again");
  assert.deepEqual(refusedOf(null), { refusal: "network", reason: "" });
  assert.deepEqual(refusedOf({ status: 502, body: null }), { refusal: "network", reason: "" });
  assert.deepEqual(refusedOf({ status: 409, body: { error: { code: "ORDER_REFUSED", reason: "signed:BLOCKHASH" } } }), { refusal: "blockhash", reason: "signed:BLOCKHASH" });
  // Every refusal has its own line, in both languages.
  for (const lang of ["en", "uk"]) for (const key of ["rBusy", "rStopped", "rAged", "rBlockhash", "rSpent", "rGone", "rForbidden", "rInvalid", "rSol", "rRefused", "rCheck", "rNetwork", "rCancelled"]) assert.ok(PARI[lang][key], `${lang}.${key}`);
});

/** A network and a wallet that are fakes: answers by address, every call written down. */
function fakes({ action, send, status = ["landed"], sign = true, signed = "c2lnbmVk", clock = { t: 1_000 } } = {}) {
  const calls = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const statusLeft = [...status];
  return {
    calls,
    clock,
    deps: {
      fetch: async (url, init) => {
        calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
        if (url.endsWith("/action")) return action ?? json(200, { ticket: { transaction: "dW5zaWduZWQ=", vault: VAULT, changes: {} }, seal: "seal-1", signableMs: 45_000 });
        if (url.endsWith("/action/send")) return typeof send === "function" ? send() : (send ?? json(200, { signature: "sig-1" }));
        if (url.includes("/shelf/status")) return json(200, { chain: statusLeft.shift() ?? "unknown" });
        return json(404, {});
      },
      sign: async (unsigned) => {
        calls.push({ sign: unsigned });
        return sign ? { ok: true, signed } : { ok: false };
      },
      now: () => clock.t,
      sleep: async (ms) => {
        clock.t += ms;
      },
    },
  };
}

test("the walk on a fake network: the creator opens, a second wallet stakes, the market starts, the winner collects", async () => {
  const steps = [
    ["open", { kind: "open", owner: OWNER, template: { type: "price" }, side: "yes", amountRaw: "25000000" }],
    ["commit", moveBody("commit", OTHER, VAULT, { side: "no", amountRaw: 10_000_000n })],
    ["launch", moveBody("launch", OWNER, VAULT)],
    ["resolve", moveBody("resolve", OWNER, VAULT, { side: "yes" })],
    ["claim", moveBody("claim", OWNER, VAULT)],
  ];
  for (const [name, body] of steps) {
    const f = fakes();
    const built = await buildPari(f.deps, body);
    assert.equal(built.ok, true, name);
    assert.deepEqual(f.calls[0].body, body, `${name}: the server is asked for exactly the move`);
    const sent = await signAndSendPari(f.deps, built);
    assert.deepEqual(sent, { kind: "sent", signature: "sig-1" }, name);
    assert.deepEqual(f.calls.find((c) => c.url?.endsWith("/action/send")).body, { seal: "seal-1", signed: "c2lnbmVk" }, `${name}: the sealed bytes, signed, once`);
    assert.equal(f.calls.filter((c) => c.sign).length, 1, `${name}: one signature`);
    assert.equal(await followPari(f.deps, "sig-1"), "landed", name);
  }
});

test("a ticket: built bytes age, a cancelled wallet sends nothing, an unclear send is asked of the chain and never sent again", async () => {
  const f = fakes();
  const built = await buildPari(f.deps, { kind: "commit" });
  assert.equal(pariFresh(built, built.at + 30_000), true);
  assert.equal(pariFresh(built, built.at + 36_000), false, "ten seconds kept for the wallet");
  f.clock.t += 40_000;
  assert.deepEqual(await signAndSendPari(f.deps, built), { kind: "refused", refusal: "aged", reason: "" });
  assert.equal(f.calls.filter((c) => c.sign).length, 0, "aged bytes never reach the wallet");

  const cancel = fakes({ sign: false });
  const b2 = await buildPari(cancel.deps, { kind: "commit" });
  assert.deepEqual(await signAndSendPari(cancel.deps, b2), { kind: "refused", refusal: "cancelled", reason: "" });
  assert.equal(cancel.calls.filter((c) => c.url?.endsWith("/send")).length, 0);

  const json = (status, body) => new Response(JSON.stringify(body), { status });
  const unclear = fakes({ send: json(200, { signature: "sig-2", unclear: true }), status: ["unknown", "unknown", "landed"] });
  const b3 = await buildPari(unclear.deps, { kind: "claim" });
  assert.deepEqual(await signAndSendPari(unclear.deps, b3), { kind: "unclear", signature: "sig-2" });
  assert.equal(await followPari(unclear.deps, "sig-2"), "landed");
  assert.equal(unclear.calls.filter((c) => c.url?.endsWith("/send")).length, 1, "sent once");

  const moved = fakes({ send: json(409, { error: { code: "ORDER_REFUSED", reason: "signed:BLOCKHASH" } }) });
  const b4 = await buildPari(moved.deps, { kind: "commit" });
  assert.deepEqual(await signAndSendPari(moved.deps, b4), { kind: "refused", refusal: "blockhash", reason: "signed:BLOCKHASH" });
  const spent = fakes({ send: json(409, { error: { code: "ORDER_REFUSED", reason: "signed:SPENT" } }) });
  const b5 = await buildPari(spent.deps, { kind: "commit" });
  assert.equal((await signAndSendPari(spent.deps, b5)).refusal, "spent");
  const down = fakes({ send: () => json(503, null) });
  const b6 = await buildPari(down.deps, { kind: "commit" });
  assert.deepEqual(await signAndSendPari(down.deps, b6), { kind: "unclear", signature: null }, "signed and no word: asked of the chain, no new ticket");

  const refused = fakes({ action: json(429, { error: { code: "RATE_LIMITED", reason: "slow down" } }) });
  assert.deepEqual(await buildPari(refused.deps, { kind: "commit" }), { ok: false, refusal: "busy", reason: "slow down" });
  const gone = fakes({ status: [] });
  assert.equal(await followPari(gone.deps, "sig-x", 6_000, 2_500), "unknown", "not known in time — said so, never sent again");
});

test("a lost answer after the signature: the same seal once more, then the chain by the signature in the bytes — never a new ticket", async () => {
  const payer = Uint8Array.from({ length: 64 }, (_, at) => (at * 7 + 3) % 256);
  const wire = Buffer.concat([Buffer.from([1]), Buffer.from(payer), Buffer.from("message")]).toString("base64");
  assert.equal(signatureOfSigned(wire), base58(payer));
  assert.equal(signatureOfSigned("c2lnbmVk"), null, "bytes that do not read as a signed move give no signature");
  assert.equal(signatureOfSigned(Buffer.concat([Buffer.from([1]), Buffer.alloc(64)]).toString("base64")), null, "an empty slot is no signature");

  const json = (status, body) => new Response(JSON.stringify(body), { status });
  const lost = fakes({ signed: wire, send: () => json(504, null) });
  const built = await buildPari(lost.deps, { kind: "commit" });
  assert.deepEqual(await signAndSendPari(lost.deps, built), { kind: "unclear", signature: base58(payer) });
  const sends = lost.calls.filter((c) => c.url?.endsWith("/action/send"));
  assert.equal(sends.length, 2, "asked once more");
  assert.deepEqual(sends[1].body, sends[0].body, "with the same seal and the same bytes");
  assert.equal(lost.calls.filter((c) => c.sign).length, 1, "one signature, no second wallet prompt");
  assert.equal(lost.calls.filter((c) => c.url?.endsWith("/action")).length, 1, "no new ticket");

  let tries = 0;
  const second = fakes({ signed: wire, send: () => (++tries === 1 ? json(502, null) : json(200, { signature: "sig-9", unclear: true })) });
  const b2 = await buildPari(second.deps, { kind: "commit" });
  assert.deepEqual(await signAndSendPari(second.deps, b2), { kind: "unclear", signature: "sig-9" }, "the second ask's word is taken");
});

test("a ticket being signed holds still when its screen goes; aged bytes are made afresh at a new moment", async () => {
  const { createPariStore } = await import("./store.ts");
  let release;
  const clock = { t: 1_000_000 };
  const f = fakes({ clock });
  const slow = { ...f.deps, sign: () => new Promise((done) => (release = () => done({ ok: true, signed: "c2lnbmVk" }))) };
  const store = createPariStore(() => slow);
  const made = [];
  const make = (at) => (made.push(at), { kind: "open", commitEnd: at + 3_600 });
  await store.getState().prepare(make, "open:new:x:owner");
  assert.equal(store.getState().phase, "ready");
  const signing = store.getState().confirm({ wallet: "w", address: "a" });
  await new Promise((done) => setImmediate(done));
  assert.equal(store.getState().phase, "wallet");
  store.getState().again();
  await store.getState().prepare({ kind: "commit" }, "commit:other:x:owner");
  assert.equal(store.getState().phase, "wallet", "leaving the screen or another ticket does not drop the one in the wallet");
  assert.equal(store.getState().key, "open:new:x:owner");
  release();
  await signing;
  assert.equal(store.getState().outcome.kind, "done");
  assert.equal(store.getState().key, "open:new:x:owner", "the outcome belongs to its own ticket");

  const aged = createPariStore(() => f.deps);
  await aged.getState().prepare(make, "open:new:y:owner");
  const first = made.at(-1);
  clock.t += 60_000;
  await aged.getState().confirm({ wallet: "w", address: "a" });
  await new Promise((done) => setImmediate(done));
  assert.equal(made.at(-1), first + 60, "made again a minute later, not with the old moment");
  assert.equal(f.calls.filter((c) => c.url?.endsWith("/action")).at(-1).body.commitEnd, first + 60 + 3_600);
});

test("the screens hold their own rules: one amber action each, no limit, no word outside the dictionary", () => {
  const screens = ["PariListScreen.tsx", "PariScreen.tsx", "NewPariScreen.tsx", "tickets.tsx", "parts.tsx"].map((name) => [name, read(`terminal/predict/pari/${name}`)]);
  for (const [name, code] of screens) {
    assert.ok(!/MAX_STAKE|maxStake|STAKE_CAP|ALLOWED_COINS/.test(code), `${name}: no cap and no list of coins of our own`);
    assert.ok(!/coming soon|Coming soon|Скоро/.test(code), `${name}: nothing «soon»`);
  }
  // What a person reads on the screens and the card says nothing technical: no vault, memo, address or program name.
  const said = (dict) => Object.values(dict).map((word) => (typeof word === "function" ? word("x", "y", "z", "w") : word)).join(" ");
  for (const lang of ["en", "uk"]) {
    assert.ok(!/pm-AMM|\bvault\b|\bmemo\b|\bAPI\b|\bid\b/i.test(said(PARI_CARD[lang])), `card ${lang}`);
    assert.ok(!/pm-AMM|\bvault\b|\bmemo\b|\bAPI\b/i.test(said(PARI[lang])), `screens ${lang}`);
  }
  for (const lang of ["en", "uk"]) assert.equal(typeof PARI_CARD[lang].priceQ("SOL", "above", "$250", "16:00, 8 Dec"), "string");
  for (const lang of ["en", "uk"]) assert.equal(typeof PARI_CARD[lang].gradQ("KITE", "16:00, 8 Dec"), "string");
  for (const lang of ["en", "uk"]) assert.equal(typeof PARI[lang].gradQ("KITE", "16:00, 8 Dec"), "string");

  /* PriceOf and graduatedOf discriminate rule kinds cleanly. */
  const gradRule = { v: 1, kind: "graduated_by", asset: "KITE", mint: OWNER, curve: OTHER, source: "meteora_dbc", at: NOW + 86_400, no_result: "void" };
  assert.equal(priceOf({ rule: gradRule }), null);
  assert.deepEqual(graduatedOf({ rule: gradRule }), { asset: "KITE", mint: OWNER, curve: OTHER, at: NOW + 86_400 });
  const priceRule = { v: 1, kind: "price_above", asset: "SOL", market: "SOL-PERP", threshold: "150", source: "phoenix_mark", pick: "close_at", at: NOW + 86_400, bar_s: 60, check: { source: "coingecko", same_side: true, max_gap_bps: 200 }, no_result: "void" };
  assert.equal(graduatedOf({ rule: priceRule }), null);
  assert.equal(priceOf({ rule: priceRule })?.asset, "SOL");
});
