import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

/*
 * The rest of the review of #2085, by behaviour: the phone's ticket frame and its hold rendered as
 * React renders them (Next's own SWC through `scripts/terminal/tsx-loader.mjs`), and the ladder's store as the coin's page
 * leaves it. Nothing here reads the source's text.
 */

register("../../scripts/terminal/tsx-loader.mjs", import.meta.url);
process.env.NEXT_PUBLIC_RYNTRA_CITY_PRO_LIMITS ??= "mainnet";
const { createElement: h } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { FRAMED, FILLS, PartWait, TicketHold } = await import("./ticket-frame.tsx");
const { ticketFrameOf, ticketTabs, positionAdds } = await import("./desk-pool.ts");
const { seenOf, seenHere, seeLadder, ladderSeen, useLadderSeen } = await import("../../city/lib/trade/ladder-seen.ts");
const { setLadderEnv, useLadder } = await import("../../city/lib/trade/pro-store.ts");

const html = (node) => renderToStaticMarkup(node);
const attrs = (markup) => markup.match(/^<div[^>]*>/)?.[0] ?? "";

const WITH = "WITHLADDER111111111111111111111111111111111";
const FAILS = "FAILS11111111111111111111111111111111111111";
const market = { network: "mainnet", pool: "P", coin: { mint: WITH, decimals: 6 }, quote: { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", decimals: 9 }, price: 1, bonus: { feeBps: 100, ownerBps: 40, referralBps: 10 }, reach: { buyBps: 9_900, sellBps: 990_000 }, placing: true, collector: null, cap: { maxRaw: "1000000000", minRungRaw: "1" } };
/** The ladder's store on a stand: `fail` — the coin's reads fail; `gate` — a read waits until let in. */
function stand() {
  const state = { fail: new Set(), gate: null, asked: 0 };
  const engine = {
    market: async (mint) => {
      state.asked += 1;
      if (state.gate) await state.gate;
      return state.fail.has(mint) ? { ok: false, failure: { code: "down" } } : { ok: true, value: mint === WITH ? market : null };
    },
    quote: async () => ({ ok: false, failure: { code: "none" } }),
    orders: async () => ({ ok: true, value: [] }),
  };
  setLadderEnv({ engine, sign: async () => null, refreshHoldings: () => {}, quoteDelayMs: 0 });
  return state;
}
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((done) => setTimeout(done, 0));
};
/** The ticket's Limit tab as a DLMM Pro pool's ticket reads it (`PoolSide.tsx`): its tabs by the store's market now. */
const ticketTabsNow = (mint, came) => {
  const st = useLadder.getState();
  const none = st.mint === mint && seenHere(st.market, came) === "none";
  return ticketTabs({ venue: "pro", ladder: !none, trade: true, adds: false }).tabs;
};
/** How the page frames a DLMM Pro pool that opens on its limits, by what the mirror says of its coin. */
const frameBy = (seen) => ticketFrameOf({ ...ticketTabs({ venue: "pro", ladder: seen !== "none", trade: true, adds: false }), named: null, way: "none", venue: "pro", wallet: false, ladder: seen === "ladder" });

test("1 · a ladder read that failed is read again by the ticket: its Limit tab waits, never gone and back", async () => {
  /* The review of #2085, 1: `failed` stood for «no ladder» — the page framed the ticket with no Limit tab; the ticket came,
     read the market again (`open()` → `useLadderHere`), the Limit tab came, the address's tab turned to it, and the tables
     under it moved ≈25 px while it was read. */
  const st = stand();
  st.fail.add(FAILS);
  useLadder.getState().open({ mint: FAILS, symbol: "F" });
  await settle();
  assert.equal(useLadder.getState().market.status, "failed", "the coin's own page left its read failed");
  assert.equal(seenOf(useLadder.getState().market), null, "the mirror: being read again — not «no ladder»");
  assert.equal(frameBy(ladderSeen(useLadderSeen.getState(), FAILS)), "wait", "the page frames the Limit tab's wait");
  // The ticket comes: it draws first on the failed read it came on, then reads it again — as `useLadderHere` does.
  const came = useLadder.getState().market;
  assert.deepEqual(ticketTabsNow(FAILS, came), ["limit", "swap"], "its first frame: the Limit tab, on its wait — as framed");
  st.fail.delete(FAILS);
  useLadder.getState().open({ mint: FAILS, symbol: "F" });
  assert.equal(useLadder.getState().market.status, "loading", "read again as the ticket shows it");
  assert.deepEqual(ticketTabsNow(FAILS, came), ["limit", "swap"], "the tab stays while it is read");
  await settle();
  assert.deepEqual(ticketTabsNow(FAILS, came), ["swap"], "read: no pool for a ladder — the tab goes, once, as the ticket's own read");
  // A read that fails again, since the ticket came, is the ticket's to say: no Limit tab.
  st.fail.add(FAILS);
  useLadder.getState().open({ mint: FAILS, symbol: "F" }, { action: "buy" });
  await settle();
  assert.equal(useLadder.getState().market.status, "failed");
  assert.deepEqual(ticketTabsNow(FAILS, came), ["swap"], "failed since it came: no Limit tab");
  assert.deepEqual(ticketTabsNow(FAILS, useLadder.getState().market), ["limit", "swap"], "a ticket that comes on that failed read waits on it again");
  setLadderEnv(null);
});

test("2 · the phone's frame is chosen as the desk comes: a read that comes back while the ticket's code comes leaves it", async () => {
  /* The review of #2085, 2: the coin's page left its ladder's read on its way; it came back while the ticket's code still
     came, and the frame turned with it — 410 → 558 / 435 px under the skeleton, or the tables hidden. The page reads the
     mirror once, as the desk comes (`useState(() => ladderSeen(useLadderSeen.getState(), mint))`). */
  const st = stand();
  let letIn;
  st.gate = new Promise((done) => (letIn = done));
  useLadder.getState().open({ mint: WITH, symbol: "W" });
  const atMount = ladderSeen(useLadderSeen.getState(), WITH);
  assert.equal(frameBy(atMount), "wait", "the desk comes while the coin's read is on its way: the Limit tab's wait");
  letIn();
  st.gate = null;
  await settle();
  assert.equal(ladderSeen(useLadderSeen.getState(), WITH), "ladder", "the read came back: the mirror says so");
  assert.equal(frameBy(atMount), "wait", "the frame chosen as the desk came stands");
  // On a page, frame by frame through the whole wait — `eyes-404.mjs`, steps R and A: one kind of frame from the desk's
  // first frame to the ticket's coming.
  setLadderEnv(null);
});

test("3 · a ladder read already comes drawn: its frame is the ladder's own height, and nothing hides under it", () => {
  /* The review of #2085, 3: the tables under a `ladder` frame stood out of sight for the whole wait — under a 410 px
     skeleton a dark empty stretch. The frame holds the ladder's height by the phone's width instead (measured on a build
     with production's switches, `uk` and `en`, with a wallet and without). */
  const markup = html(h(TicketHold, { frame: "ladder", coming: true }, FRAMED.wait("ladder")));
  assert.match(attrs(markup), /data-ticket="ladder"/);
  assert.match(attrs(markup), /data-hold=""/);
  assert.match(markup, /<div class="partWait" data-framed="" data-ticket="ladder" aria-busy="true" data-part-wait=""><\/div>/, "the ladder's frame, with the sweep of light");
  assert.equal(frameBy("ladder"), "ladder");
});

test("4 · a visit again — the ticket's code here as the page comes: nothing is held", () => {
  /* The review of #2085, 4: the hold stood from the desk's first frame whether the code was here or not; on a visit again
     a ticket shorter than its frame was held 300 ms, then the tables under it jumped up. */
  const again = html(h(TicketHold, { frame: "swap-tabs", coming: false }, h("section", { className: "side" }, "ticket")));
  assert.doesNotMatch(attrs(again), /data-hold/, "its code here: no hold, the ticket's height is its own from its first frame");
  assert.match(attrs(again), /data-ticket="swap-tabs"/);
  const first = html(h(TicketHold, { frame: "swap-tabs", coming: true }, FRAMED.wait("swap-tabs")));
  assert.match(attrs(first), /data-hold=""/, "its code on its way: held, as the frame");
});

test("5 · a ticket that may come as nothing: no frame while it comes, a slim «Try again» where its code did not come", () => {
  /* The review of #2085, NIT: the trade closed, a DLMM pool that may be a stock's — its frame is null, and its fall drew
     nothing too: neither the ticket nor a way to ask for it again. An empty hold kept the row's 8 px gap under «My
     position» (`.ticketHold:empty`). */
  assert.equal(FRAMED.wait(null), null, "no frame while it comes");
  let asked = 0;
  const fell = html(FRAMED.fell(() => (asked += 1), null));
  assert.match(fell, /data-part-fell=""/);
  assert.match(fell, /data-slim=""/, "one slim line");
  assert.doesNotMatch(fell, /data-ticket=/, "no ticket's height for it");
  assert.match(fell, /<button[^>]*>[^<]+<\/button>/, "with its «Try again»");
  const tall = html(FRAMED.fell(() => {}, "swap"));
  assert.match(tall, /data-ticket="swap"/, "a ticket with a frame falls as tall as its wait");
  assert.doesNotMatch(tall, /data-slim/);
  // The hold around a ticket that draws nothing renders empty: its stylesheet takes it out of the row.
  assert.equal(html(h(TicketHold, { frame: null, coming: true }, FRAMED.wait(null))).replace(/^<div[^>]*>|<\/div>$/g, ""), "", "an empty hold: nothing in it");
  // An ordinary DLMM pool, the trade closed: no tab — no frame (as before).
  const shape = ticketTabs({ venue: "dlmm", ladder: false, trade: false, adds: positionAdds({ way: "none", stock: false, venue: "dlmm", empty: false, named: null }) });
  assert.equal(ticketFrameOf({ ...shape, named: null, way: "none", venue: "dlmm", wallet: false, ladder: false }), null);
  assert.equal(html(FILLS.wait()), '<div class="partWait" aria-busy="true" data-part-wait=""></div>');
  assert.equal(html(h(PartWait, { framed: true, ticket: "wait" })).includes('data-ticket="wait"'), true);
});
