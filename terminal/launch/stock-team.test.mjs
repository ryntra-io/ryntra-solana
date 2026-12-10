import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { STOCK_HALF_WAY } from "../../city/lib/launch/refusal.ts";
import { SHARE_MAX_OTHERS, SHARE_START_PERCENT } from "../../city/lib/launch/share.ts";
import { costOf, formatOf, refusalOf, shareBpsOf, signaturesOf, sniperOf } from "./launch-view.ts";
import { STOCK_UNREAD, stockChosen, stockReadOf, stockRiskOf, stockRisksMore, stockThreshold, stocksOffered } from "./stock-view.ts";
import { LAUNCH_PAGE, coinPostUrl, shortAddress, teamInviteUrl, teamRightOf, teamRowsInto, teamRowsOf, teamsStateOf } from "./team-view.ts";
import { LAUNCH_SCREEN } from "./words.ts";

/* The Launch shelf: «Paired with a stock» on the engine's own offer, a team of the person's own filling the
   split, the team invited through X, and the coin shared after launch. Every figure is the engine's. */

const w = LAUNCH_SCREEN.en;
const uk = LAUNCH_SCREEN.uk;

const honesty = (over = {}) => ({
  issuer: { id: "backpack", label: "Backpack Securities" },
  powers: { pause: true, take: true, freeze: false, setHook: false, mint: true },
  paused: false,
  exchange: { session: "closed", nextChangeAt: null },
  terms: { title: null, url: null, excluded: [], issuerOwn: true },
  risks: ["ISSUER_CAN_PAUSE", "ISSUER_CAN_TAKE", "EXCHANGE_CLOSED"],
  ...over,
});
const offer = (symbol, over = {}) => ({
  mint: `${symbol}mint1111111111111111111111111111`.slice(0, 44),
  symbol,
  decimals: 6,
  state: "OPEN",
  reasons: [],
  sizing: null,
  threshold: { raw: "160000000", units: "160", usd: 15072, basis: "ceiling" },
  marketCaps: { start: { units: 640, usd: 60288 }, graduation: { units: 9600, usd: 904320 } },
  priceUsd: 94.2,
  priceAt: "2026-12-07T10:00:00.000Z",
  honesty: honesty(),
  ...over,
});
const PRESET = { id: "stock-pair", name: { uk: "У парі з акцією", en: "Paired with a stock" }, sniperFee: { startBps: 5000, endBps: 100, periods: 10, seconds: 600 }, creatorTradingFeePct: 40, graduationFee: { pct: 2, creatorPct: 40 }, graduatedPool: { startFeeBps: 200, endFeeBps: 50 }, creatorFirstBuyCapBps: 200, supply: 1e9, multiple: 15 };

test("only the engine's open stocks are offered, by symbol; a closed one, or one without its line, never", () => {
  const offers = [offer("SPCX"), offer("ANT"), offer("TSLA", { state: "CLOSED", reasons: ["BADGE_MISSING"] }), offer("NVDA", { honesty: null }), offer("AAPL", { threshold: null })];
  assert.deepEqual(stocksOffered(offers).map((row) => row.symbol), ["ANT", "SPCX"]);
});

test("the way shows only where the engine offers a stock: reading, closed on any refusal or none open, open with one", () => {
  assert.equal(stockReadOf(null), STOCK_UNREAD);
  assert.equal(STOCK_UNREAD.door, "reading");
  assert.equal(stockReadOf({ ok: false, code: "CAPABILITY_UNAVAILABLE", message: "" }).door, "closed");
  assert.equal(stockReadOf({ ok: true, data: { network: "solana:mainnet", preset: PRESET, stocks: [offer("ANT", { state: "CLOSED" })], checkedAt: "" } }).door, "closed");
  const open = stockReadOf({ ok: true, data: { network: "solana:mainnet", preset: PRESET, stocks: [offer("ANT")], checkedAt: "" } });
  assert.equal(open.door, "open");
  assert.equal(open.preset.creatorTradingFeePct, 40);
});

test("the picked stock stands while offered; otherwise the first offered", () => {
  const offers = stocksOffered([offer("ANT"), offer("SPCX")]);
  assert.equal(stockChosen(offers, offers[1].mint).symbol, "SPCX");
  assert.equal(stockChosen(offers, "gone").symbol, "ANT");
  assert.equal(stockChosen([], null), null);
});

test("one line of risk before the signature: the gravest the issuer can do first, then the exchange's hours", () => {
  assert.equal(stockRiskOf(offer("ANT")), "take");
  assert.equal(stockRisksMore(offer("ANT")), 2);
  assert.equal(stockRiskOf(offer("ANT", { honesty: honesty({ paused: true }) })), "paused");
  assert.equal(stockRiskOf(offer("ANT", { honesty: honesty({ risks: ["ISSUER_CAN_SET_HOOK", "ISSUER_CAN_FREEZE"] }) })), "freeze");
  assert.equal(stockRiskOf(offer("ANT", { honesty: honesty({ risks: ["EXCHANGE_UNKNOWN"] }) })), "unknown");
  assert.equal(stockRiskOf(offer("ANT", { honesty: honesty({ risks: [] }) })), null);
  assert.equal(stockRiskOf(null), null);
  /* Said in both languages, the issuer named. */
  assert.match(w.stockRiskTake("Backpack Securities"), /Backpack Securities/);
  assert.match(uk.stockRiskTake("Backpack Securities"), /Backpack Securities/);
});

test("the curve's size is the stock's own units, the dollars beside them", () => {
  assert.deepEqual(stockThreshold(offer("ANT")), { units: "160 ANT", usd: 15072 });
  assert.equal(stockThreshold(null), null);
});

test("the stock way is its own launch: two signatures, no share figure of another preset, its own sniper fee, no curve cost", () => {
  assert.equal(formatOf(null, false, null, false, offer("ANT"), true), "stock");
  assert.equal(formatOf(null, false, null, false, offer("ANT"), false), "curve", "a shut door is never the way");
  assert.equal(formatOf(null, false, null, false, null, true), "curve", "not chosen");
  assert.equal(formatOf(null, false, { capUsd: 10_000 }, true, offer("ANT"), true), "early", "one way at a time");
  assert.equal(signaturesOf("stock"), 2);
  assert.equal(shareBpsOf("stock", { terms: { curveSplit: { creatorBps: 4000 } } }), null);
  assert.deepEqual(sniperOf("stock", null, PRESET), { startBps: 5000, endBps: 100, seconds: 600, multiple: null });
  assert.equal(sniperOf("stock", null, null), null);
  assert.equal(costOf("stock", "5000", null), null);
});

test("a pair that landed and a coin that did not: said as it is — the pair's rent spent — and the press goes on", () => {
  const refusal = refusalOf(w, { code: STOCK_HALF_WAY, stage: "before", message: "NETWORK_BUSY: busy", token: null }, "Phantom", null);
  assert.equal(refusal.what, w.stockHalf);
  assert.equal(refusal.money, w.stockHalfMoney);
  assert.equal(refusal.action, "retry");
  assert.equal(refusal.act, w.stockHalfAct);
});

/* ------------------------------------------------------------------ the team */

const me = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const wallet = (n) => `${String(n).repeat(4)}BQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4g`.slice(0, 44);
const member = (address, status = "ACTIVE") => ({ wallet: address, role: "LAUNCH_OPERATOR", status, label: null, invitedBy: me });

test("the person's teams: closed where teams are not served, a proof asked once, only active memberships", () => {
  assert.deepEqual(teamsStateOf({ ok: false, code: "CAPABILITY_UNAVAILABLE", message: "" }), { step: "closed" });
  assert.deepEqual(teamsStateOf({ ok: false, code: "UNAUTHORIZED", message: "" }), { step: "ask" });
  assert.deepEqual(teamsStateOf({ ok: false, code: "UNAVAILABLE", message: "" }), { step: "failed" });
  const team = (id, status) => ({ id, name: id, kind: "PROJECT_TEAM", treasury: null, role: "OWNER", status, members: 3 });
  assert.deepEqual(teamsStateOf({ ok: true, data: { network: "solana:mainnet", teams: [team("a", "INVITED")] } }), { step: "none" });
  const listed = teamsStateOf({ ok: true, data: { network: "solana:mainnet", teams: [team("a", "ACTIVE"), team("b", "INVITED")] } });
  assert.equal(listed.step, "listed");
  assert.deepEqual(listed.teams.map((row) => row.id), ["a"]);
});

test("a team fills the split: its active members but the person, at most four, each at the split's first part", () => {
  const members = [member(me), member(wallet(1)), member(wallet(2), "INVITED"), member(wallet(3)), member(wallet(4)), member(wallet(5)), member(wallet(6)), member(wallet(1))];
  const { rows, left } = teamRowsOf({ members }, me);
  assert.equal(rows.length, SHARE_MAX_OTHERS);
  assert.deepEqual(rows.map((row) => row.address), [wallet(1), wallet(3), wallet(4), wallet(5)]);
  assert.ok(rows.every((row) => row.percent === SHARE_START_PERCENT));
  assert.equal(left, 1);
  assert.deepEqual(teamRowsOf({ members: null }, me), { rows: [], left: 0 });
});

test("a team picked over rows she typed: her wallets and parts stay, members fill only the empty rows, then the room left", () => {
  const members = [member(me), member(wallet(1)), member(wallet(2)), member(wallet(3)), member(wallet(4)), member(wallet(5))];
  const typed = [{ address: wallet(7), percent: 25 }, { address: "", percent: 15 }, { address: wallet(2), percent: 5 }];
  const { rows, filled, left } = teamRowsInto(typed, { members }, me);
  assert.deepEqual(rows[0], { address: wallet(7), percent: 25 }, "a wallet she typed is never replaced");
  assert.deepEqual(rows[1], { address: wallet(1), percent: 15 }, "an empty row takes a member, at the part she typed");
  assert.deepEqual(rows[2], { address: wallet(2), percent: 5 }, "a member she already typed stays as she typed it");
  assert.equal(rows.length, SHARE_MAX_OTHERS);
  assert.equal(rows[3].address, wallet(3));
  assert.deepEqual([filled, left], [2, 2], "two placed; two the split cannot hold now");
  /* Every row already hers: nothing changes, and the form says how many did not fit. */
  const full = [1, 2, 3, 4].map((n) => ({ address: wallet(n + 5), percent: 10 }));
  assert.deepEqual(teamRowsInto(full, { members }, me), { rows: full, filled: 0, left: 5 });
  /* The hook takes the rows as they stand when the team arrives, never the ones it started from. */
  const hook = readFileSync(new URL("./useTeams.ts", import.meta.url), "utf8");
  assert.match(hook, /teamRowsInto\(useLaunch\.getState\(\)\.shares, team, connection\.address\)/);
  assert.doesNotMatch(hook, /teamRowsOf\(/);
});

test("who signs for the team's own launch: its treasury, where the role holds sign and deploy; otherwise not this role", () => {
  const grants = (sign, deploy) => ({ view: "ALLOW", draft: "ALLOW", sign, deploy });
  assert.equal(teamRightOf({ treasury: wallet(7), you: { grants: grants("MULTISIG", "MULTISIG") } }), "treasury");
  assert.equal(teamRightOf({ treasury: null, you: { grants: grants("MULTISIG", "MULTISIG") } }), "none");
  assert.equal(teamRightOf({ treasury: wallet(7), you: { grants: grants("MULTISIG", "DENY") } }), "none");
  assert.equal(shortAddress(me), "4Nd1…DB4T");
});

test("X: the invite opens a post with the Launch page, the coin's post with the coin's own link — the person sends it", () => {
  const invite = new URL(teamInviteUrl(w.teamInviteText("KITE")));
  assert.equal(invite.origin + invite.pathname, "https://x.com/intent/post");
  assert.match(invite.searchParams.get("text"), /\$KITE/);
  assert.equal(invite.searchParams.get("url"), LAUNCH_PAGE);
  assert.equal(LAUNCH_PAGE, "https://ryntra.io/launch");
  const mint = "So11111111111111111111111111111111111111112";
  const post = new URL(coinPostUrl(w.shareText("KITE"), mint));
  assert.equal(post.searchParams.get("url"), `https://ryntra.io/c/${mint}`);
  assert.equal(post.searchParams.get("text"), "$KITE is live on Ryntra.");
  /* No promise in the words: no «moon», no multiples, no exclamation. */
  for (const text of [w.teamInviteText("KITE"), uk.teamInviteText("KITE"), w.shareText("KITE"), uk.shareText("KITE")]) assert.doesNotMatch(text, /moon|100x|1000x|!|guarante|гарант/i);
});

test("every new word stands in both languages", () => {
  for (const key of Object.keys(w).filter((name) => /^(stock|fmtStock|teamInvite|teamMine|teamSigns|teamTreasury|teamNoRight|teamLeft|teamFilled|shareX|shareText)/.test(name))) {
    assert.ok(key in uk, `${key} has its Ukrainian word`);
  }
});

/* ------------------------------------------------------------------ the switches */

test("no switch of Launch's engine, nor of the Launch screen's doors, opens only on one word: a missing variable means open", () => {
  const dir = new URL("../../lib/core/launch/", import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith(".ts")).map((name) => new URL(name, dir));
  files.push(new URL("./doors.ts", import.meta.url));
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    /* An environment value compared to `open` / `on` / `1` / `true` is a key, not an emergency stop. */
    assert.doesNotMatch(text, /env[^\n;]*(===|==)\s*["'](open|on|1|true|OPEN|ON)["']/, `${file.pathname}: a switch that opens only on one word`);
  }
});
