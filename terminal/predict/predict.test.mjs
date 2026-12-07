import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { oldAddressRedirects } from "../../city/lib/open/old-addresses.ts";
import { asTerminalHome, homeAsk } from "../shell/home.ts";
import { MENU, itemAt, menuShown } from "../shell/menu.ts";
import { SHELVES, shelfAt, shelfOn, takenByTerminal } from "../shell/shelves.ts";
import { buildTicket, follow, signAndSend, ticketFresh } from "./flow.ts";
import { intentOf } from "../../lib/predictions/shelf/http.server.ts";
import { ENDED_WINDOW_MS, MINE_PATH, PREDICT_PATH, ROWS_FIRST, ROWS_MORE, VIEWS, VIEW_WORD, buyIntent, centsOf, contractsOf, endedRecently, exitIntent, exitOf, feeText, heldText, inView, leadingCents, marketHref, phaseOf, pickHref, positionsInOrder, rawOfTyped, refusalLine, refusalOfServer, shortAddress, shownCount, staleOf, usdOfMicro, volumeText, wholeRows } from "./model.ts";
import { PREDICT } from "./words.ts";

/* «Predictions», a shelf of the terminal: its address, its menu row, the old addresses that lead to it, its
   pure model, and the ticket's flow from the intent to the chain's word on a network and a wallet that are fakes. */

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");
const OWNER = "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N";

test("the shelf is on at /predictions, with its pages, and the menu's «Predictions» leads there", () => {
  assert.equal(SHELVES.predict.path, PREDICT_PATH);
  assert.equal(SHELVES.predict.ready, true);
  assert.equal(shelfOn("predict", "open"), true);
  assert.equal(shelfOn("predict", "closed"), false, "with the terminal's switch closed nothing of it answers");
  for (const page of ["app/(terminal)/predictions/page.tsx", "app/(terminal)/predictions/mine/page.tsx", "app/(terminal)/predictions/[provider]/[event]/page.tsx"]) {
    assert.ok(existsSync(join(REPO, page)), page);
    assert.match(read(page), /if \(!shelfOn\("predict"\)\) notFound\(\);/);
  }
  assert.equal(shelfAt("/predictions/pm-amm/8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6"), "predict", "a market's page is the shelf's");
  const item = MENU.find((group) => group.id === "trade").items.find((i) => i.id === "predict");
  assert.equal(item.href, PREDICT_PATH);
  assert.equal(item.ready, true);
  assert.equal(marketHref("pm-amm", "M1"), "/predictions/pm-amm/M1");
  // A side picked on a card opens the market's page with that side in its ticket.
  assert.equal(pickHref("pm-amm", "M1", "M1", "no"), "/predictions/pm-amm/M1?market=M1&side=no");
});

test("/predictions and /predict lead to the shelf, not into the city, once the terminal is open", () => {
  const rows = oldAddressRedirects({ condition: { type: "host", value: "app\\.ryntra\\.io" }, origin: "https://ryntra.io" });
  const READY = { ...SHELVES };
  const open = asTerminalHome(rows.filter((row) => !takenByTerminal(row, "open", READY)), "open", READY);
  assert.ok(!open.some((row) => row.source === "/predictions" && !row.has), "the shelf takes /predictions back: no redirect stands on it");
  for (const source of ["/predict/:path*", "/predict/:eventId", "/predict/portfolio", "/app/predictions/portfolio"]) {
    const row = open.find((r) => r.source === source && !r.has);
    assert.ok(row, source);
    // The old page of a wallet's positions lands on «My predictions»; every other old address on the shelf.
    assert.equal(row.destination, source.endsWith("/portfolio") ? MINE_PATH : PREDICT_PATH, `${source} → ${row.destination}`);
    assert.equal(row.permanent, false, "a section that may still move is never a 308");
  }
  assert.deepEqual(homeAsk("open=oracle&page=positions", "open", READY), { path: MINE_PATH, drop: ["open", "tab", "market", "page"] });
  // A link that asks the city for the Oracle (a browser that cached the old 308 lands here) opens the shelf.
  assert.deepEqual(homeAsk("open=oracle&market=x", "open", READY), { path: PREDICT_PATH, drop: ["open", "tab", "market", "page"] });
  // Closed, the city's table stands as it was.
  const closed = asTerminalHome(rows.filter((row) => !takenByTerminal(row, "closed", READY)), "closed", READY);
  assert.ok(closed.some((row) => row.source === "/predictions" && row.destination.startsWith("/?open=oracle")));
});

test("prices read in cents, money in dollars, contracts and amounts as typed", () => {
  assert.equal(centsOf(0.62, "chance"), "62");
  assert.equal(centsOf(0.004, "chance"), "0.4");
  assert.equal(centsOf(996_000, "micro"), "99.6");
  assert.equal(centsOf(470_000, "micro"), "47");
  assert.equal(centsOf(null, "micro"), null);
  assert.equal(centsOf(2, "chance"), null, "never more than a dollar");
  assert.deepEqual(leadingCents({ leading: [{ label: "Yes", probability: 0.465 }, { label: "No", probability: 0.535 }] }), { yes: "47", no: "54" });
  assert.equal(usdOfMicro("5690000"), "$5.69");
  assert.equal(usdOfMicro(-10_297_740), "−$10.30");
  assert.equal(usdOfMicro(null), null);
  assert.equal(contractsOf("2063980000"), "2,063.98");
  assert.equal(volumeText(229_963), "$230K");
  assert.equal(volumeText(null), null);
  assert.equal(rawOfTyped("5", 6), 5_000_000n);
  assert.equal(rawOfTyped("5,25", 6), 5_250_000n);
  assert.equal(rawOfTyped("0", 6), null);
  assert.equal(rawOfTyped("1.1234567", 6), null);
  assert.equal(rawOfTyped("abc", 6), null);
  for (const id of VIEWS) assert.ok(PREDICT.en[VIEW_WORD[id]] && PREDICT.uk[VIEW_WORD[id]], id);
});

/** A market of the shelf as the list holds it. */
const card = (id, status, endDate, pool = {}) => ({
  provider: "pm-amm",
  label: "pm-AMM",
  summary: { id, title: id, status, endDate, leading: [], pool: { createdAt: "2026-11-01T00:00:00.000Z", creator: OWNER, ryntra: false, heldRaw: null, coin: { mint: "U", symbol: "USDC", decimals: 6 }, feeBps: 200, winner: null, ...pool } },
});

test("the views of the list: «All» is what a person can trade now, Ryntra's own first; a market past its end stands under «Ended»", () => {
  const rows = [
    card("resolved", "resolved", "2026-07-09T00:00:00.000Z", { winner: "yes" }),
    card("late", "open", "2026-12-20T00:00:00.000Z", { createdAt: "2026-12-01T00:00:00.000Z" }),
    card("awaiting", "closed", "2026-06-30T00:00:00.000Z"),
    card("soon", "open", "2026-12-04T00:00:00.000Z", { createdAt: "2026-11-20T00:00:00.000Z" }),
    card("ours", "open", "2026-12-15T00:00:00.000Z", { ryntra: true, createdAt: "2026-11-25T00:00:00.000Z" }),
    card("ours-ended", "resolved", "2026-11-30T00:00:00.000Z", { ryntra: true, winner: "no" }),
  ];
  const ids = (view) => inView(rows, view).map((row) => row.summary.id);
  assert.deepEqual(ids("all"), ["ours", "soon", "late"], "Ryntra's open market first, then the soonest end");
  assert.ok(!ids("all").some((id) => id === "resolved" || id === "ours-ended" || id === "awaiting"), "a market past its end is never the shelf's face");
  assert.deepEqual(inView(rows.filter((row) => row.summary.status !== "open"), "all"), [], "only markets past their end: «All» is the invitation to create one");
  assert.deepEqual(ids("ending"), ["soon", "ours", "late"]);
  assert.deepEqual(ids("fresh"), ["late", "ours", "soon"]);
  assert.deepEqual(ids("ended"), ["ours-ended", "resolved", "awaiting"], "the latest first: a market waiting for its result since June stands with June");
  assert.deepEqual([phaseOf({ status: "open" }), phaseOf({ status: "closed" }), phaseOf({ status: "unknown" }), phaseOf({ status: "resolved" })], ["open", "awaiting", "awaiting", "resolved"]);
  assert.equal(rows.length, 6, "a view never reorders the list it was given");
  assert.equal(rows[0].summary.id, "resolved");
});

test("«Ended» opens on the last 30 days, latest first; older markets wait under «Show more», never gone", () => {
  const now = Date.parse("2026-12-03T12:00:00.000Z");
  const day = 24 * 60 * 60 * 1000;
  const ago = (days) => new Date(now - days * day).toISOString();
  const rows = [
    card("test-3", "resolved", "2026-07-13T00:00:00.000Z", { winner: "yes" }),
    card("week", "resolved", ago(7), { winner: "no" }),
    card("june", "closed", "2026-06-30T00:00:00.000Z"),
    card("yesterday", "closed", ago(1)),
    card("no-end", "resolved", null, { winner: "yes" }),
    card("month", "resolved", ago(29), { winner: "yes" }),
    card("open", "open", ago(-3)),
  ];
  const ended = inView(rows, "ended");
  assert.deepEqual(ended.map((row) => row.summary.id), ["yesterday", "week", "month", "test-3", "june", "no-end"], "latest first; a market with no known end stands with the oldest");
  assert.equal(endedRecently(ended, now), 3, "three ended within 30 days");
  assert.equal(ENDED_WINDOW_MS, 30 * day);
  assert.equal(shownCount("ended", ended, 0, 5, now), 3, "the first page is the last 30 days alone — a short row rather than an old market to fill it");
  assert.equal(shownCount("ended", ended, 1, 5, now), 6, "«Show more» brings the older ones");
  // Nothing ended in the last 30 days: no card at first, and the same «Show more» brings the older ones.
  const old = inView(rows.filter((row) => ["test-3", "june", "no-end"].includes(row.summary.id)), "ended");
  assert.equal(endedRecently(old, now), 0);
  assert.equal(shownCount("ended", old, 0, 5, now), 0);
  assert.equal(shownCount("ended", old, 1, 5, now), 3);
  assert.equal(endedRecently([], now), 0);
  // A month of many: the first page as any view's, then page after page.
  const many = Array.from({ length: 60 }, (_, i) => card(`m${i}`, "resolved", new Date(now - (i + 1) * 60 * 60 * 1000).toISOString(), { winner: "yes" }));
  const busy = inView(many, "ended");
  assert.equal(endedRecently(busy, now), 60);
  assert.equal(shownCount("ended", busy, 0, 5, now), wholeRows(ROWS_FIRST, 5, 60));
  assert.equal(shownCount("ended", busy, 1, 5, now), wholeRows(ROWS_FIRST + ROWS_MORE, 5, 60));
  // The other views keep their pages of whole rows.
  assert.equal(shownCount("all", busy, 0, 5, now), wholeRows(ROWS_FIRST, 5, 60));
  assert.equal(shownCount("all", busy, 2, 7, now), wholeRows(ROWS_FIRST + 2 * ROWS_MORE, 7, 60));
  assert.ok(PREDICT.en.noRecentEnded && PREDICT.uk.noRecentEnded, "the quiet line in both languages");
});

test("the grid shows whole rows before «Show more», and a card's figures are the chain's or nothing", () => {
  assert.equal(wholeRows(24, 5, 60), 20, "five columns: four whole rows, not four and four cards");
  assert.equal(wholeRows(24, 7, 60), 21);
  assert.equal(wholeRows(24, 3, 60), 24);
  assert.equal(wholeRows(24, 5, 10), 10, "a short list is shown whole");
  assert.equal(wholeRows(24, 1, 60), 24);
  assert.equal(wholeRows(4, 6, 60), 6, "never less than one row");
  const pool = (heldRaw, coin = { mint: "U", symbol: "USDC", decimals: 6 }) => ({ createdAt: "", creator: OWNER, ryntra: false, heldRaw, coin, feeBps: 200, winner: null });
  assert.equal(heldText(pool("1234560000")), "$1.2K");
  assert.equal(heldText(pool("2000000000")), "$2K");
  assert.equal(heldText(pool("3460000000000")), "$3.5M");
  assert.equal(heldText(pool("843000000")), "$843");
  assert.equal(heldText(pool("5980000")), "$5.98", "a small pool is said to the cent");
  assert.equal(heldText(pool("0")), "$0", "an empty vault is a real zero");
  assert.equal(heldText(pool("3")), "$0", "dust is not a figure");
  assert.equal(heldText(pool(null)), null, "a vault that was not read shows no figure");
  assert.equal(heldText(pool("5000000000", { mint: "S", symbol: null, decimals: null })), null, "a coin of unknown measure shows no figure");
  assert.equal(heldText(pool("5000000000", { mint: "S", symbol: "SOL", decimals: 9 })), "5.00 SOL");
  // A side of the shelf's own page keeps «Predictions» lit in the rail.
  const shown = menuShown("live", () => true, "stand");
  for (const path of [PREDICT_PATH, MINE_PATH, marketHref("pm-amm", "M1")]) assert.equal(itemAt(path, "", shown, true), "predict", path);
  assert.equal(heldText(null), null);
  assert.equal(feeText({ feeBps: 200 }), "2%");
  assert.equal(feeText({ feeBps: 50 }), "0.5%");
  assert.equal(shortAddress(OWNER), "5tiD…UH9N");
});

test("an intent: a buy for the amount typed, a sell of a whole holding, a claim of a winning one — no limit of Ryntra's", () => {
  const buy = buyIntent({ provider: "jupiter", owner: OWNER, event: "E", market: "M", side: "no", amountRaw: 1_000_000_000_000n });
  assert.deepEqual([buy.action, buy.side, buy.amountRaw, buy.slippageBps], ["buy", "no", "1000000000000", 500]);
  const held = { provider: "jupiter", id: "P", event: "E", market: "M", title: "T", question: null, side: "yes", contractsMicro: "22230000", costMicroUsd: null, valueMicroUsd: null, pnlMicroUsd: null, payoutMicroUsd: "22230000", state: "open", endsAt: null };
  assert.deepEqual([exitIntent(OWNER, held).action, exitIntent(OWNER, held).amountRaw, exitIntent(OWNER, held).position], ["sell", "22230000", "P"]);
  assert.equal(exitIntent(OWNER, { ...held, state: "claimable" }).action, "claim");
  assert.equal(exitOf({ ...held, state: "lost" }), null);
  assert.deepEqual(positionsInOrder([{ ...held, state: "lost" }, { ...held, state: "open" }, { ...held, state: "claimable" }]).map((p) => p.state), ["claimable", "open", "lost"]);
});

test("every refusal reads as one line the person can act on", () => {
  assert.equal(refusalOfServer("RATE_LIMITED", "busy"), "busy");
  assert.equal(refusalOfServer("QUOTE_EXPIRED", "moved"), "moved");
  assert.equal(refusalOfServer("ORDER_REFUSED", "balance"), "balance");
  assert.equal(refusalOfServer("ORDER_REFUSED", "check:PROGRAM"), "check");
  assert.equal(refusalOfServer("UNAVAILABLE", "closed"), "stopped");
  assert.equal(refusalOfServer("HTTP_502", ""), "refused");
  assert.equal(refusalLine(PREDICT.en, "region", "pm-amm", null), "pm-AMM does not take orders from your region.");
  assert.equal(refusalLine(PREDICT.uk, "minimum", "pm-amm", "$5.00"), "Найменша угода тут — $5.00.");
});

/** A network of fakes: the shelf's routes and the provider's build, answered from a table. */
function fakes(answers, log = []) {
  const respond = (status, body) => ({ status, json: async () => body });
  return {
    log,
    deps: {
      fetch: async (url, init) => {
        log.push(`${init?.method ?? "GET"} ${url}`);
        const answer = answers(url, init ? JSON.parse(init.body ?? "null") : null);
        return respond(answer[0], answer[1]);
      },
      sign: async () => ({ ok: true, signed: "SIGNED" }),
      now: () => 1_000,
      sleep: async () => {},
    },
  };
}

const TICKET = { provider: "jupiter", action: "buy", side: "yes", owner: OWNER, event: "E", market: "M", transaction: "BYTES", lastValidBlockHeight: 1, pay: { mint: "U", symbol: "USDC", decimals: 6 }, payRaw: "5000000", contractsMicro: "5690000", limitMicroUsd: 860000, feeMicroUsd: "110000", payoutMicroUsd: "5690000", track: "ORDER", simulated: { payDelta: "-5000000", solDelta: "-4182940", units: 57000 }, risk: PREDICT.en, at: 1_000, signableMs: 45_000 };

test("a ticket: the person's browser asks the provider for the bytes, the server checks and simulates them", async () => {
  const intent = buyIntent({ provider: "jupiter", owner: OWNER, event: "E", market: "M", side: "yes", amountRaw: 5_000_000n });
  const { deps, log } = fakes((url, body) => {
    if (url.endsWith("/ticket") && !body.fetched) return [200, { request: { url: "https://api.jup.ag/prediction/v1/orders", method: "POST", body: { ownerPubkey: OWNER } } }];
    if (url === "https://api.jup.ag/prediction/v1/orders") return [200, { transaction: "BYTES", order: {} }];
    if (url.endsWith("/ticket") && body.fetched) return [200, { ticket: TICKET, seal: "SEAL" }];
    return [404, null];
  });
  const built = await buildTicket(deps, intent);
  assert.equal(built.ok, true);
  assert.equal(built.ticket.transaction, "BYTES");
  assert.deepEqual(log, ["POST /api/predictions/shelf/ticket", "POST https://api.jup.ag/prediction/v1/orders", "POST /api/predictions/shelf/ticket"]);

  // The provider refuses the asker's region: one line, nothing built, nothing sent.
  const region = await buildTicket(fakes((url, body) => (url.endsWith("/ticket") && !body.fetched ? [200, { request: { url: "https://api.jup.ag/prediction/v1/orders", method: "POST", body: {} } }] : [400, { code: "unsupported_region", message: "Trading is not available in your region" }])).deps, intent);
  assert.deepEqual(region, { ok: false, refusal: "region" });
  // The server's check refused the bytes.
  const check = await buildTicket(fakes((url, body) => (body.fetched ? [422, { error: { code: "ORDER_REFUSED", reason: "check:ACCOUNTS" } }] : [200, { request: { url: "x", method: "POST", body: {} } }])).deps, intent);
  assert.deepEqual(check, { ok: false, refusal: "check" });
});

test("the wallet signs only fresh bytes; the send is once; an unclear send is asked of the chain, never sent again", async () => {
  const built = { ticket: TICKET, seal: "SEAL", at: 1_000 };
  assert.equal(ticketFresh(built, 30_000), true);
  assert.equal(ticketFresh(built, 40_000), false, "less than ten seconds left: build again");
  let signed = 0;
  const { deps, log } = fakes((url) => (url.endsWith("/send") ? [200, { signature: "SIG" }] : [404, null]));
  const sent = await signAndSend({ ...deps, sign: async () => (signed++, { ok: true, signed: "S" }) }, built);
  assert.deepEqual(sent, { kind: "sent", signature: "SIG" });
  assert.equal(signed, 1);
  assert.deepEqual(log, ["POST /api/predictions/shelf/send"]);

  const aged = await signAndSend({ ...deps, now: () => 50_000 }, built);
  assert.deepEqual(aged, { kind: "refused", refusal: "aged" });
  const cancelled = await signAndSend({ ...deps, sign: async () => ({ ok: false }) }, built);
  assert.deepEqual(cancelled, { kind: "refused", refusal: "cancelled" });
  const unclear = await signAndSend(fakes(() => [200, { signature: "SIG", unclear: true }]).deps, built);
  assert.deepEqual(unclear, { kind: "unclear", signature: "SIG" });
  // A server that answered the first send refused it: nothing left, a new ticket may be asked for.
  const refused = fakes(() => [422, { error: { code: "ORDER_REFUSED", reason: "refused" } }]);
  assert.deepEqual(await signAndSend(refused.deps, built), { kind: "refused", refusal: "refused", reason: "refused" });
  assert.equal(refused.log.length, 1, "one send");
});

/** Signed bytes as a wallet gives them back: one signature (the payer's), then the message. */
const SIGNED_WIRE = Buffer.from([1, ...Array.from({ length: 64 }, (_, i) => i + 1), 0x80, 1, 2, 3]).toString("base64");
const SIGNED_ID = (await import("../../lib/predictions/pm-amm/base58.ts")).base58(Array.from({ length: 64 }, (_, i) => i + 1));

test("signed and no answer: never «nothing was sent», never a second signature — the same bytes once more, then only the chain", async () => {
  const built = { ticket: TICKET, seal: "SEAL", at: 1_000 };
  const bodies = [];
  let signed = 0;
  const sign = async () => (signed++, { ok: true, signed: SIGNED_WIRE });
  const silent = fakes((url, body) => (bodies.push(body), [503, null]));
  const lost = await signAndSend({ ...silent.deps, sign }, built);
  assert.deepEqual(lost, { kind: "unclear", signature: SIGNED_ID }, "the chain is asked by the signature read from the signed bytes");
  assert.equal(signed, 1, "one signature");
  assert.equal(silent.log.length, 2, "the same signed bytes once more");
  assert.deepEqual(bodies[0], bodies[1], "the second send carries the very same seal and bytes");

  // The first answer lost, the second a refusal: the first may be on its way — the chain says, not the refusal.
  let n = 0;
  const late = fakes(() => (n++ === 0 ? [504, null] : [422, { error: { code: "QUOTE_EXPIRED", reason: "aged" } }]));
  assert.deepEqual(await signAndSend({ ...late.deps, sign }, built), { kind: "unclear", signature: SIGNED_ID });

  // The first answer lost, the second clear: what the server says.
  let m = 0;
  const second = fakes(() => (m++ === 0 ? [502, null] : [200, { signature: "SIG" }]));
  assert.deepEqual(await signAndSend({ ...second.deps, sign }, built), { kind: "sent", signature: "SIG" });

  // An answer without a signature after the bytes were signed: asked of the chain, not refused.
  assert.deepEqual(await signAndSend({ ...fakes(() => [200, {}]).deps, sign }, built), { kind: "unclear", signature: SIGNED_ID });
  // A wallet that throws signed nothing.
  assert.deepEqual(await signAndSend({ ...silent.deps, sign: async () => { throw new Error("closed"); } }, built), { kind: "refused", refusal: "cancelled" });
});

test("after the send: the chain's word, then the provider's fill — read until known, never sent again", async () => {
  let n = 0;
  const { deps, log } = fakes(() => {
    n += 1;
    return [200, n < 2 ? { chain: "unknown", fill: null } : n < 3 ? { chain: "landed", fill: "pending" } : { chain: "landed", fill: "filled" }];
  });
  let clock = 0;
  const done = await follow({ ...deps, now: () => (clock += 1_000) }, "SIG", TICKET);
  assert.deepEqual(done, { chain: "landed", fill: "filled" });
  assert.ok(log.every((line) => line.startsWith("GET /api/predictions/shelf/status?signature=SIG")));
  const failed = await follow(fakes(() => [200, { chain: "failed", fill: null }]).deps, "SIG", TICKET);
  assert.equal(failed.chain, "failed");
});

test("the shelf stands on pm-AMM alone: no other provider's name is said, and no picture is asked for a market", () => {
  for (const lang of ["en", "uk"]) {
    for (const [key, value] of Object.entries(PREDICT[lang])) {
      const said = typeof value === "string" ? value : value(...Array.from({ length: value.length }, () => "x"));
      assert.doesNotMatch(said, /jupiter|polymarket|kalshi/i, `${lang}.${key}`);
    }
  }
  // A pool market has no picture: the question is the card's face — no logo, no letter disc, no picture route.
  for (const file of ["PredictScreen.tsx", "MarketScreen.tsx", "MineScreen.tsx", "parts.tsx", "model.ts"]) {
    const text = read(`terminal/predict/${file}`);
    assert.doesNotMatch(text, /CoinLogo|pictureOf|shelfImageSrc|shelf\/image/, file);
    assert.doesNotMatch(text.replace(/from ['"][^'"]+['"]/g, ""), /jupiter|polymarket/i, `${file}: names no other provider`);
  }
  // The list is a desk of cards with no ticket beside it; a side picked on a card is a link to the market's own page.
  const list = read("terminal/predict/PredictScreen.tsx");
  assert.match(list, /<Page kind="desk"/);
  assert.match(list, /<QuietLink className=\{cx\(v\.pick, v\.pickYes\)\} href=\{pickHref\(row\.provider, summary\.id, lead, 'yes'\)\}>/);
  assert.match(list, /<Tabs bare label=\{w\.views\}/, "the head's tabs are the views a pool market has");
  assert.match(list, /href=\{MINE_PATH\}/, "«My predictions» is a door at the head");
  // The door carries how many the wallet holds — at a desk's head and on a phone alike — and is a finger's target there.
  assert.match(list, /<span>\{short \? w\.mineShort : w\.tabMine\}<\/span>\s*\{count > 0 \? <span className=\{v\.mineCount\}>\{String\(count\)\}<\/span> : null\}/);
  const sheet = read("terminal/predict/predict.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(sheet, /\.phoneTools > \.mine \{\s*min-width: 44px;\s*height: 44px;\s*\}/);
  // «All» draws one grid and no section of ended markets; a list with nothing is one sentence, never a framed box.
  assert.doesNotMatch(list, /<Title|w\.viewEnded\}<\/Title>|<Nothing/, "no «Ended» section and no boxed empty state on the list");
  assert.match(list, /<Quietly down=\{nothing === 'failed'\} line=\{w\[nothing\]\}>/);
  assert.match(sheet, /\.quietly \{[^}]*align-items: center;[^}]*\}/);
  assert.doesNotMatch(sheet.match(/\.quietly \{[^}]*\}/)[0], /border|background|justify-content: center|padding/, "the empty line has no frame and stands at the left");
  // A market's page: the pool's facts with their one «i», and the risk line the ticket shows is the page's own.
  const page = read("terminal/predict/MarketScreen.tsx");
  assert.match(page, /<Info label=\{w\.poolInfo\}>/);
  assert.match(page, /pool\.ryntra \? w\.resultRyntra : w\.resultCreator/);
  assert.match(read("terminal/predict/BuyTicket.tsx"), /<Note tone="plain">\{page\.risk\[lang\]\}<\/Note>/);
});

test("a refresh that did not come is said: what stands is marked as from an earlier read", () => {
  assert.equal(staleOf("failed", { markets: [] }), true);
  assert.equal(staleOf("failed", null), false, "nothing read yet is «did not load», not stale");
  assert.equal(staleOf("ready", {}), false);
  assert.equal(staleOf("reading", {}), false);
  assert.match(read("terminal/predict/useShelf.ts"), /stale: staleOf\(status, value\)/);
  for (const file of ["PredictScreen.tsx", "MarketScreen.tsx", "MineScreen.tsx"]) assert.match(read(`terminal/predict/${file}`), /<Stale show=\{(read\.)?stale\} line=\{w\.stale\} \/>/, file);
  assert.ok(PREDICT.en.stale && PREDICT.uk.stale);
});

test("a ticket shows only what was measured: no network cost where the provider's simulation gave none", () => {
  const ticket = read("terminal/predict/BuyTicket.tsx");
  assert.match(ticket, /shown\.simulated\.solDelta === null \? null :/);
});

test("a holding at any provider can be sold or collected: its own id passes the server's reading of the intent", () => {
  const market = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
  const held = { provider: "pm-amm", id: `${market}:no`, event: market, market, title: "T", question: null, image: null, side: "no", contractsMicro: "3000000", costMicroUsd: null, valueMicroUsd: null, pnlMicroUsd: null, payoutMicroUsd: "3000000", endsAt: null };
  for (const state of ["open", "claimable"]) {
    const intent = intentOf(JSON.parse(JSON.stringify(exitIntent(OWNER, { ...held, state }))));
    assert.ok(intent, state);
    assert.equal(intent.position, `${market}:no`);
    assert.equal(intent.action, state === "open" ? "sell" : "claim");
  }
  const jupiter = intentOf(JSON.parse(JSON.stringify(exitIntent(OWNER, { ...held, provider: "jupiter", id: OWNER, state: "open" }))));
  assert.equal(jupiter.position, OWNER);
});

test("the market's page keeps the agent's place under the question, and draws nothing there yet", () => {
  const page = read("terminal/predict/MarketScreen.tsx");
  assert.match(page, /<MarketExplain page=\{page\} market=\{current\?\.id \?\? null\} side=\{side\} \/>/);
  assert.match(read("terminal/predict/MarketExplain.tsx"), /return null;/);
});

test("nothing of the old interface or the city's windows is taken, and no provider's SDK is read by the shelf", () => {
  for (const file of ["PredictScreen.tsx", "MarketScreen.tsx", "BuyTicket.tsx", "MineScreen.tsx", "store.ts", "flow.ts", "model.ts", "useShelf.ts"]) {
    const text = read(`terminal/predict/${file}`);
    assert.doesNotMatch(text, /from ['"]@\/(app\/app|components|app\/solana\/workspace)|city\/components/, file);
    assert.doesNotMatch(text, /@agg-build|pm-amm\//, `${file}: providers only through the list`);
  }
});
