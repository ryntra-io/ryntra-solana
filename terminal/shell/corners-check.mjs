// The gate of the standard of the window (docs/terminal/DESIGN.md, «Сторінка»; docs/terminal/design/2026-12-03-corners/
// README.md): a small form is never stretched across a big screen and never pushed to one side; a terminal takes the
// whole screen; every class of device — a phone, a tablet, a 12–16″ laptop, a 22–32″ monitor, a 34–45″ wide one — fits.
// Every shelf and every tab, on the eleven windows from a phone to a 45″ screen, from a stand, and what the eyes check,
// measured:
//
//   - nothing stands to one side: the page takes the working area, its head on the left line; what its body draws has
//     equal margins and fills at least 90 % of its width — a desk the whole working area, a form, a cabinet and a desk
//     with nothing to widen (`data-zone`) their working zone (`--zone`: the working area up to 2400 for a form, 1200 for
//     the others, in the middle of a wider screen). A form with nothing to show beside its card is the card alone, in
//     the middle;
//   - a form's card is never stretched: as tall as what it says, no wider than `--page-main`, its middle on the page's
//     middle (±8 px), and its one action above the fold;
//   - no panel is a column of emptiness: a panel taller than what it holds, by more than a line, is a fault — unless it
//     scrolls rows of its own;
//   - only what has rows to scroll runs to the window's bottom: a page with a list that scrolls inside itself ends where
//     the window ends (its bottom margin the side's); a page of cards and forms may end above it;
//   - a desk's page never scrolls (a long table scrolls inside its own panel), but the Market's — a navigator of several
//     parts, its list's head and filters staying under the header (each part marked `data-stick` is checked after a
//     scroll) — and the trading desks that keep a least height (`LEAST`). A form's and a cabinet's page may scroll on a
//     low window, the form's action above the fold all the same;
//   - the page is never wider than the window, on a phone too.
//
//   node terminal/shell/corners-check.mjs <outDir> [base]        base defaults to http://localhost:3539
//
// A stand with the terminal open (`NEXT_PUBLIC_RYNTRA_TERMINAL=stand`). Public pages only: no wallet is connected,
// nothing is signed. The sizes are the standard's eleven windows, as a browser's page sees them.
//   PAGES=market=/predictions/ryntra/<id> — pages beyond the list, measured by the same rules;
//   ONLY=swap,agentScout — a few pages;  SIZES=1366,2560 — a few windows (`phone` is one);
//   LANGS=uk,en — the languages (both by default);  RUNS=3 — windows measured side by side;
//   DATA=https://ryntra.io — a stand without the market's keys reads its public figures (GET only) from that build.
// The report (`corners.json`) lists each shot's numbers; the run fails on any shot that breaks the standard. A page on
// the closed list `OWED` reports its empty bottom as owed, with the reason, instead of failing on it.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const out = path.resolve(process.argv[2] ?? "docs/shots/corners");
const base = (process.argv[3] ?? "http://localhost:3539").replace(/\/$/, "");
mkdirSync(out, { recursive: true });

/** Every shelf and every tab, one address each — from the Market to the Rewards. */
const SHELVES = [
  ["market", "/market"],
  ["swap", "/swap"],
  ["bridge", "/bridge"],
  ["coin", "/coin/So11111111111111111111111111111111111111112"],
  ["stocks", "/stocks"],
  ["futures", "/futures"],
  ["futuresToday", "/futures/today"],
  ["futuresScreener", "/futures/screener"],
  ["futuresJournal", "/futures/journal"],
  ["predictions", "/predictions"],
  ["predictMine", "/predictions/mine"],
  ["predictNew", "/predictions/new"],
  ["pari", "/predictions/pari"],
  ["pariNew", "/predictions/pari/new"],
  ["calls", "/predictions/calls"],
  ["launch", "/launch"],
  ["launchMine", "/launch?tab=mine"],
  ["launchFresh", "/launch?tab=fresh"],
  ["bots", "/bots"],
  ["botsGrid", "/bots/grid"],
  ["botsRecurring", "/bots/recurring"],
  ["botsLadder", "/bots/ladder"],
  ["botsFunding", "/bots/funding"],
  ["botsCopy", "/bots/copy"],
  ["botsSignals", "/bots/signals"],
  ["botsKeeper", "/bots/keeper"],
  ["botsAutopilot", "/bots/autopilot"],
  ["agent", "/agent"],
  ["agentTrader", "/agent?ai=trader"],
  ["agentFutures", "/agent?ai=futures"],
  ["agentScout", "/agent?ai=scout"],
  ["agentPulse", "/agent/pulse"],
  ["earn", "/earn"],
  ["earnPro", "/pro"],
  ["earnStaking", "/earn?tab=staking"],
  ["earnLending", "/earn?tab=lending"],
  ["earnMine", "/earn?tab=mine"],
  ["portfolio", "/portfolio"],
  ["watch", "/watch"],
  ["watchAlerts", "/watch?tab=alerts"],
  ["money", "/money"],
  ["moneyReceive", "/money?tab=receive"],
  ["moneyInvoices", "/money?tab=invoices"],
  ["moneyPayouts", "/money?tab=payouts"],
  ["moneyContacts", "/money?tab=contacts"],
  ["moneyAutopay", "/money?tab=autopay"],
  ["rewards", "/rewards"],
  ["rewardsInvite", "/rewards?tab=invite"],
  ["rewardsPartners", "/rewards?tab=partners"],
  ["leagues", "/leagues"],
  ["privateCheck", "/private/check"],
  ["privatePay", "/private/pay"],
];
/** Desks of cards (the standard: «a card never stretches»): each card as tall as what it says. */
const CARDS = new Set(["bots", "pari"]);
/** The one shelf whose page scrolls on a desk: the Market, a navigator of several parts — its list's head and filters
    stay in view instead, checked after a scroll. */
const SCROLLS = new Set(["market"]);
/**
 * Trading desks that keep a least height of their own (the chart, the book and the ticket — 600 px under the head,
 * approved with them): on a window lower than that their desk runs under its edge and its foot — the ticket's action —
 * stands in the first screen by the desk's own rule. Their scroll is reported, not failed; a closed list that only
 * shortens.
 */
const LEAST = new Map([
  ["coin", "a trading desk's least height: the chart, the book and the ticket, its foot in the first screen"],
  ["futures", "a trading desk's least height: the chart, the book and the ticket, its foot in the first screen"],
]);
/**
 * The standard's eleven windows: a phone, a tablet upright and on its side, a 12″, 14″ and 16″ laptop, a
 * 22″ and a 27–32″ monitor, a 34″ and a 45″ wide one — the class of each in the report.
 */
const WINDOWS = [
  { name: "phone", width: 390, height: 844, mobile: true, kind: "телефон" },
  { name: "768", width: 768, height: 1024, kind: "планшет" },
  { name: "1180", width: 1180, height: 820, kind: "планшет, лежачи" },
  { name: "1280", width: 1280, height: 800, kind: "12–13″" },
  { name: "1366", width: 1366, height: 768, kind: "14″" },
  { name: "1512", width: 1512, height: 982, kind: "14–15″" },
  { name: "1728", width: 1728, height: 1117, kind: "16″" },
  { name: "1920", width: 1920, height: 1080, kind: "22–24″" },
  { name: "2560", width: 2560, height: 1440, kind: "27–32″" },
  { name: "3440", width: 3440, height: 1440, kind: "34″" },
  { name: "5120", width: 5120, height: 1440, kind: "45″" },
];

/**
 * Pages whose files another pass reworks at the same time (the futures shelf): measured and shot all the same, their
 * faults reported as owed, with the reason, never as this pass's.
 */
const ELSEWHERE = new Map([
  ["futures", "the futures shelf is reworked in its own pass at the same time"],
  ["futuresToday", "the futures shelf is reworked in its own pass at the same time"],
  ["futuresScreener", "the futures shelf is reworked in its own pass at the same time"],
  ["futuresJournal", "the futures shelf is reworked in its own pass at the same time"],
]);

/**
 * Pages the gate opens without what their link carries: the form says the link's own failure in one line and has
 * nothing to press — its card and its sides are measured, the missing action is said, not failed.
 */
const BARE = new Map([["privatePay", "opened without an invoice in its link: the broken link's one line, nothing to press"]]);

/** What the standard allows, in the window's pixels. */
const LIMITS = { sides: 8, middle: 8, bottom: 8, fill: 90, card: 8, empty: 48 };
/**
 * Pages whose bottom stays empty for want of things to show, not for their layout: a closed list that only shortens.
 * Such a page keeps its sides and its width all the same; its empty bottom is reported as owed, with the reason, and
 * the page leaves the list the day it reaches the bottom.
 */
const OWED = new Map([
  ["predictions", "a card for each live market and none made up: a few markets stand in one row — the shelf's own screens, being built on it now, fill the rest"],
]);

const list = (name) => (process.env[name] ?? "").split(",").filter(Boolean);
const only = list("ONLY");
const sizes = list("SIZES");
const langs = list("LANGS").length ? list("LANGS") : ["uk", "en"];
const runs = Math.max(1, Number(process.env.RUNS) || 3);
const data = (process.env.DATA ?? "").replace(/\/$/, "");

/**
 * Runs in the page: the working area, the page's own box, the box the page's content draws (each part clipped by the
 * panels that scroll it, what floats over the page left out), the form's card and its action, and every panel that is
 * taller than what it holds.
 */
function measure() {
  const main = document.querySelector("main");
  const page = document.querySelector("[data-page]");
  if (!main || !page) return null;
  const app = main.parentElement?.parentElement;
  const scale = app ? Number(getComputedStyle(app).zoom) || 1 : 1;
  const work = main.getBoundingClientRect();
  const body = page.getBoundingClientRect();
  const cut = (a, b) => ({ l: Math.max(a.l, b.l), t: Math.max(a.t, b.t), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b) });
  const clear = (colour) => !colour || colour === "transparent" || /rgba\([^)]*,\s*0\)$/.test(colour);
  // What the eye sees: a box that paints (a ground, an edge, a shadow), a picture or a control, or words of its own. A
  // wrapper that only lays out — the page itself, a column stretched to the bottom with nothing in it — draws nothing.
  const ground = (cs) =>
    !clear(cs.backgroundColor) ||
    cs.backgroundImage !== "none" ||
    cs.boxShadow !== "none" ||
    ["Top", "Right", "Bottom", "Left"].some((side) => parseFloat(cs[`border${side}Width`]) > 0 && !clear(cs[`border${side}Color`]) && cs[`border${side}Style`] !== "none");
  // The action panel draws its ground and edge on a layer under its parts (`::before`), not on the box itself.
  const layer = (el, which) => {
    const cs = getComputedStyle(el, which);
    return cs.content !== "none" && cs.display !== "none" && cs.position === "absolute" && ground(cs);
  };
  const paints = (el, cs) =>
    ground(cs) ||
    layer(el, "::before") ||
    layer(el, "::after") ||
    /^(IMG|SVG|CANVAS|VIDEO|INPUT|TEXTAREA|SELECT|BUTTON|svg)$/.test(el.tagName) ||
    [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
  /** The box an element's painted descendants draw, clipped by what scrolls them; `self` counts the element itself. */
  const drawn = (root, clip, self) => {
    const box = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    const walk = (el, inner, top) => {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.position === "fixed") return;
      const rc = el.getBoundingClientRect();
      const own = { l: rc.left, t: rc.top, r: rc.right, b: rc.bottom };
      const seen = cut(own, inner);
      if ((!top || self) && cs.display !== "contents" && cs.visibility !== "hidden" && rc.width >= 2 && rc.height >= 2 && seen.r - seen.l >= 1 && seen.b - seen.t >= 1 && paints(el, cs)) {
        box.l = Math.min(box.l, seen.l);
        box.t = Math.min(box.t, seen.t);
        box.r = Math.max(box.r, seen.r);
        box.b = Math.max(box.b, seen.b);
      }
      const clips = cs.overflowX !== "visible" || cs.overflowY !== "visible";
      const next = clips ? cut(inner, own) : inner;
      for (const child of el.children) walk(child, next, false);
    };
    walk(root, clip, true);
    return box.l < Infinity ? box : null;
  };
  // What the first screen shows (its bottom against the window's), and what the page's body draws across the whole
  // page (its sides) — the head always stands on the zone's left line, so it never sets them.
  const box = drawn(page, { l: -Infinity, t: -Infinity, r: Infinity, b: innerHeight }, false);
  let wide = null;
  for (const part of page.children) {
    if (part.matches("[data-page-head]")) continue;
    const one = drawn(part, { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity }, true);
    if (!one) continue;
    wide = wide ? { l: Math.min(wide.l, one.l), r: Math.max(wide.r, one.r) } : { l: one.l, r: one.r };
  }
  // A form's page that shows nothing beside its card: the card alone, in the middle.
  const sided = [...page.querySelectorAll("[data-page-side]")].some((el) => el.getBoundingClientRect().height > 0);
  // A scroller with rows hidden in it: what has something to scroll.
  const scrolls = [...page.querySelectorAll("*")].some((el) => {
    const cs = getComputedStyle(el);
    return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 40;
  });
  // A part that sticks to the window's bottom (a long form's foot with its action) is drawn where it sticks, not where
  // it stands: for the heights below each stands where it stands, the same flow — then sticks again.
  // A desk whose side column stays in view (the ticket beside cards of their own height) scrolls the page by design.
  const sticks = [...page.querySelectorAll("[data-page-side]")].some((el) => getComputedStyle(el).position === "sticky" && el.getBoundingClientRect().height > 0);
  // A trading desk: a chart and, in the first screen, its ticket's action — what is mine under them may scroll the page.
  const charted = [...page.querySelectorAll("canvas")].some((el) => el.getBoundingClientRect().height >= 200);
  const firstAct = [...page.querySelectorAll("[data-act], :is(button, a)[class*='_act']")].some((el) => {
    const rc = el.getBoundingClientRect();
    return rc.width > 0 && rc.height > 0 && rc.bottom <= innerHeight && getComputedStyle(el).visibility !== "hidden";
  });
  const trading = charted && firstAct;
  const stickers = [...page.querySelectorAll("*")].filter((el) => getComputedStyle(el).position === "sticky");
  const kept = stickers.map((el) => el.style.position);
  for (const el of stickers) el.style.position = "static";
  // The page's actions: a form's in its main column, a desk's ticket wherever it stands.
  const acts = [...page.querySelectorAll("[data-act], :is(button, a)[class*='_act']")].filter((el) => {
    const rc = el.getBoundingClientRect();
    return rc.width > 0 && rc.height > 0 && getComputedStyle(el).visibility !== "hidden";
  });
  // A desk's ticket — the panel that holds its action — runs its column's height, as an exchange's order column beside
  // its chart: never a hollow panel. A ticket taller than the window lets the page scroll down to its action.
  const tickets = page.getAttribute("data-page") === "desk" ? new Set(acts.map((el) => el.closest("[data-panel]")).filter(Boolean)) : new Set();
  const ticketOver = Math.max(0, ...[...tickets].map((el) => Math.round(el.getBoundingClientRect().bottom - innerHeight)));
  // Panels taller than what they hold: the empty band under their last part, inside their padding.
  const hollow = [];
  for (const panel of page.querySelectorAll("[data-panel]")) {
    if (tickets.has(panel)) continue;
    const rc = panel.getBoundingClientRect();
    if (rc.width < 40 || rc.height < 40 || rc.bottom <= 0 || rc.top >= innerHeight) continue;
    const cs = getComputedStyle(panel);
    if (/(auto|scroll)/.test(cs.overflowY) && panel.scrollHeight > panel.clientHeight + 4) continue;
    const inner = [...panel.querySelectorAll("*")].some((el) => {
      const ics = getComputedStyle(el);
      return /(auto|scroll)/.test(ics.overflowY) && el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 40;
    });
    if (inner) continue;
    let low = -Infinity;
    for (const child of panel.children) {
      const part = drawn(child, { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity }, true);
      if (part) low = Math.max(low, part.b);
    }
    if (low === -Infinity) continue;
    const pad = parseFloat(cs.paddingBottom) * scale + parseFloat(cs.borderBottomWidth) * scale;
    const empty = Math.round(rc.bottom - pad - low);
    if (empty > 48 * scale) {
      const name = panel.getAttribute("aria-label") || panel.querySelector("h1,h2,h3,[class*='kick'],[class*='Kick']")?.textContent?.trim().slice(0, 40) || panel.getAttribute("data-panel");
      hollow.push({ name, empty, height: Math.round(rc.height), el: panel, top: rc.top, bottom: rc.bottom });
    }
  }
  // A panel as tall as its neighbour in the same row — the row's one line, a grid — is lined up, not hollow.
  const rects = [...page.querySelectorAll("[data-panel]")].map((el) => ({ el, rc: el.getBoundingClientRect() }));
  const lined = (one) =>
    rects.some(
      ({ el, rc }) =>
        el !== one.el && !el.contains(one.el) && !one.el.contains(el) && rc.width > 40 && Math.abs(rc.top - one.top) <= 2 && Math.abs(rc.bottom - one.bottom) <= 2 && !hollow.some((h) => h.el === el),
    );
  const hollowShown = hollow.filter((one) => !lined(one)).map(({ name, empty, height }) => ({ name, empty, height }));
  // The form's card: the page's one action panel, straight in a form's main column — the one shown (a section's other
  // tabs keep theirs hidden). A tab of lists on a form's page has none.
  const card =
    page.getAttribute("data-page") === "action"
      ? [...page.querySelectorAll("[data-page-main] > [data-panel='hi']")].find((el) => el.getBoundingClientRect().width > 0) ?? null
      : null;
  let form = null;
  if (card) {
    const rc = card.getBoundingClientRect();
    const cs = getComputedStyle(card);
    let low = -Infinity;
    for (const child of card.children) {
      const part = drawn(child, { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity }, true);
      if (part) low = Math.max(low, part.b);
    }
    const pad = parseFloat(cs.paddingBottom) * scale;
    const measureMain = parseFloat(getComputedStyle(page).getPropertyValue("--page-main")) * scale;
    form = { l: Math.round(rc.left), r: Math.round(rc.right), t: Math.round(rc.top), b: Math.round(rc.bottom), width: Math.round(rc.width), measure: Math.round(measureMain), empty: low === -Infinity ? 0 : Math.round(rc.bottom - pad - low) };
  }
  stickers.forEach((el, i) => (el.style.position = kept[i]));
  const action = [...page.querySelectorAll("[data-page-main] [data-act], [data-page-main] :is(button, a)[class*='_act']")].find((el) => {
    const rc = el.getBoundingClientRect();
    return rc.width > 0 && rc.height > 0 && getComputedStyle(el).visibility !== "hidden";
  });
  const act = action?.getBoundingClientRect();
  // The working zone a form, a cabinet and a desk with nothing to widen stand in: the page's width up to its `--zone`.
  const kind = page.getAttribute("data-page");
  const zone = kind === "action" || kind === "cabinet" || page.hasAttribute("data-zone") ? Math.min(body.width, parseFloat(getComputedStyle(page).getPropertyValue("--zone")) * scale || body.width) : body.width;
  return {
    scale: Math.round(scale * 1000) / 1000,
    kind,
    zone: Math.round(zone),
    work: { left: Math.round(work.left), right: Math.round(work.right), width: Math.round(work.width) },
    page: { left: Math.round(body.left), right: Math.round(body.right), width: Math.round(body.width) },
    box: box ? { l: Math.round(box.l), t: Math.round(box.t), r: Math.round(box.r), b: Math.round(box.b) } : null,
    wide: wide ? { l: Math.round(wide.l), r: Math.round(wide.r) } : null,
    sided,
    form,
    hollow: hollowShown,
    scrolls,
    ticketOver,
    sticks,
    trading,
    action: act ? { top: Math.round(act.top), bottom: Math.round(act.bottom) } : null,
    innerW: innerWidth,
    innerH: innerHeight,
    spillX: document.documentElement.scrollWidth - innerWidth,
    // How far the page itself scrolls down.
    scrollY: Math.max(0, document.documentElement.scrollHeight - innerHeight),
  };
}

/**
 * Runs in the page, after the window scrolled: each part marked `data-stick` stands under the frame's header (the first)
 * or under the one before it, never scrolled away. What slipped, in words; none on a page that keeps them.
 */
function stuck() {
  const page = document.querySelector("[data-page]");
  const marked = [...document.querySelectorAll("[data-page] [data-stick]")].filter((el) => el.getBoundingClientRect().height > 0);
  if (!page || !marked.length) return ["no part marked to stay in view"];
  const app = document.querySelector("main")?.parentElement?.parentElement;
  const scale = app ? Number(getComputedStyle(app).zoom) || 1 : 1;
  let line = parseFloat(getComputedStyle(page).getPropertyValue("--top")) * scale;
  const slips = [];
  for (const el of marked) {
    const rc = el.getBoundingClientRect();
    if (Math.abs(rc.top - line) > 3) slips.push(`a part that stays in view stands at ${Math.round(rc.top)}px after a scroll, its line ${Math.round(line)}px`);
    line = rc.bottom;
  }
  return slips;
}

/** The standard's faults of one shot — none on a shot that keeps it — and what it owes (an empty bottom `OWED` names). */
function faultsOf(name, n, size) {
  const faults = [];
  const owes = [];
  const notes = [];
  if (n.spillX > 1) faults.push(`the page is ${n.spillX}px wider than the window`);
  if (size.mobile) return { faults, owes, notes };
  if (!n.box || !n.wide) return { faults: [...faults, "the page draws nothing"], owes, notes };
  // The page in the middle of the working area: a desk runs all of it, a form and a cabinet the zone.
  const pageLeft = n.page.left - n.work.left;
  const pageRight = n.work.right - n.page.right;
  if (Math.abs(pageLeft - pageRight) > LIMITS.middle) faults.push(`the page stands ${pageLeft}px from the working area's left and ${pageRight}px from its right — to one side`);
  // What it draws, from the page's one edge to the other — the whole page, the part under the fold too; a form and
  // a cabinet fill their working zone, in the page's middle.
  const left = n.wide.l - n.page.left;
  const right = n.page.right - n.wide.r;
  const fill = Math.round(((n.wide.r - n.wide.l) / n.zone) * 100);
  if (Math.abs(left - right) > LIMITS.sides) faults.push(`margins ${left}px left and ${right}px right inside the page — the content stands to one side`);
  // A form with nothing to show beside its card is the card alone, in the middle (checked below); any other page fills.
  if (fill < LIMITS.fill && !(n.form && !n.sided)) faults.push(`fills ${fill} % of the page's width — an island`);
  // The form's card: its natural height, its measure, the page's middle, its action above the fold.
  if (n.form) {
    if (n.form.empty > LIMITS.card * n.scale + 8) faults.push(`the form's card is ${n.form.empty}px taller than what it says — stretched`);
    if (n.form.width > n.form.measure + 1) faults.push(`the form's card is ${n.form.width}px wide, its measure ${n.form.measure}px — stretched`);
    const middle = (n.form.l + n.form.r) / 2 - (n.page.left + n.page.right) / 2;
    if (Math.abs(middle) > LIMITS.middle) faults.push(`the form's card stands ${Math.round(middle)}px off the page's middle`);
  }
  if (n.form) {
    if (!n.action) (BARE.has(name) ? notes : faults).push(BARE.has(name) ? BARE.get(name) : "no action of the form found");
    else if (n.action.bottom > n.innerH) faults.push(`the action's bottom at ${n.action.bottom}px, the window ${n.innerH}px — under the fold`);
  }
  // No panel is a column of emptiness.
  for (const panel of n.hollow) if (!CARDS.has(name)) faults.push(`the panel «${panel.name}» is ${panel.empty}px taller than what it holds`);
  // Only what has rows to scroll runs to the bottom — and then it does.
  const side = Math.max(n.box.l - n.work.left, n.work.right - n.box.r, 28 * n.scale);
  const bottom = Math.max(0, n.innerH - n.box.b);
  if (n.scrolls && n.scrollY <= 1 && bottom > side + LIMITS.bottom && !CARDS.has(name)) (OWED.has(name) ? owes : faults).push(`${bottom}px empty under a page whose list has rows to scroll, its side margin ${Math.round(side)}px`);
  // A desk does not scroll — but a tablet's desk stands in one column and scrolls as a phone's does, a ticket beside
  // cards of their own height stays in view while the page scrolls, and a ticket taller than the window lets the page
  // scroll down to its action: each said, none a fault.
  if (n.kind === "desk" && n.scrollY > 1 && !SCROLLS.has(name)) {
    const why = LEAST.has(name)
      ? null
      : size.width < 1200
        ? "a tablet: the desk in one column, the page scrolls as a phone's"
        : n.sticks
          ? "the ticket stays in view beside cards of their own height while the page scrolls"
          : n.trading
            ? "a trading desk: the chart and its ticket's action in the first screen, what is mine under them scrolls with the page"
          : n.ticketOver > 0 && n.scrollY <= n.ticketOver + 48 * n.scale
            ? `the ticket is ${n.ticketOver}px taller than the window — the page scrolls down to its action`
            : undefined;
    if (why === undefined) faults.push(`the desk scrolls ${n.scrollY}px — a long list scrolls inside its own panel`);
    else notes.push(why ?? `the desk scrolls ${n.scrollY}px`);
  }
  if (n.stick) for (const slip of n.stick) faults.push(slip);
  if (ELSEWHERE.has(name)) return { faults: [], owes: [...owes, ...faults], notes };
  return { faults, owes, notes };
}

const chrome = process.env.PRESS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch(existsSync(chrome) ? { executablePath: chrome, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] } : { args: ["--use-angle=swiftshader"] });

const report = [];
const faults = [];
const owed = [];
const kept = [];
const pages = list("PAGES").map((one) => one.split("="));
const shelves = [...SHELVES, ...pages].filter(([n]) => !only.length || only.includes(n));
const windows = WINDOWS.filter((s) => !sizes.length || sizes.includes(s.name));

/** One window in one language: every page, measured and shot. */
async function runWindow(size, lang) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 1,
    isMobile: Boolean(size.mobile),
    hasTouch: Boolean(size.mobile),
    locale: lang === "uk" ? "uk-UA" : "en-US",
  });
  await context.addInitScript((l) => {
    try {
      localStorage.setItem("ryntra.lang", l);
    } catch {}
  }, lang);
  // A stand without the market's keys reads the public figures of another build (`DATA=https://ryntra.io`): its own
  // reads only — nothing is written, nothing is sent but the read itself.
  if (data) {
    await context.route(
      (url) => url.origin === base && url.pathname.startsWith("/api/"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const url = new URL(route.request().url());
        try {
          const answer = await fetch(`${data}${url.pathname}${url.search}`, { headers: { accept: route.request().headers().accept ?? "*/*" } });
          await route.fulfill({ status: answer.status, headers: { "content-type": answer.headers.get("content-type") ?? "application/octet-stream" }, body: Buffer.from(await answer.arrayBuffer()) });
        } catch {
          await route.continue();
        }
      },
    );
  }
  const page = await context.newPage();
  for (const [name, address] of shelves) {
    const shot = `${name}-${size.name}-${lang}`;
    await page.goto(`${base}${address}`, { waitUntil: "domcontentloaded", timeout: 180_000 }).catch(() => {});
    // The shelf's own page, not the frame's loading one (a page of bones while the route's code arrives).
    await page.waitForFunction(() => document.querySelector("[data-page]") && !document.querySelector("[data-page] > [role='status'][aria-busy='true']"), null, { timeout: 120_000 }).catch(() => {});
    await page.waitForTimeout(Number(process.env.SETTLE_MS) || 4000);
    // The shelf as it lives: its tables and lists read (no part still busy), not their bones — a slow read waits a while.
    await page.waitForFunction(() => !document.querySelector("[data-page] [aria-busy='true']"), null, { timeout: 45_000 }).catch(() => {});
    // A page that moves on by itself (a dev reload, an address it rewrites) is measured again once it stands.
    let numbers = null;
    for (let tries = 0; !numbers && tries < 4; tries += 1) {
      numbers = await page.evaluate(measure).catch(() => null);
      if (!numbers) await page.waitForTimeout(2000);
    }
    await page.screenshot({ path: path.join(out, `${shot}.jpg`), type: "jpeg", quality: 72 }).catch(() => {});
    // A page that scrolls: what is marked to stay in view does, once the window has scrolled the rows a good way under
    // it. A list that the window holds whole before that is in view anyway: nothing to check.
    if (numbers && !size.mobile && numbers.scrollY > 0 && SCROLLS.has(name)) {
      const under = await page.evaluate(() => {
        const first = document.querySelector("[data-page] [data-stick]");
        const page = document.querySelector("[data-page]");
        if (!first || !page) return 0;
        const app = document.querySelector("main")?.parentElement?.parentElement;
        const scale = app ? Number(getComputedStyle(app).zoom) || 1 : 1;
        return first.getBoundingClientRect().top + scrollY - parseFloat(getComputedStyle(page).getPropertyValue("--top")) * scale + 240;
      });
      if (under <= numbers.scrollY) {
        await page.evaluate((y) => window.scrollTo(0, y), Math.round(under));
        await page.waitForTimeout(400);
        numbers.stick = await page.evaluate(stuck).catch(() => ["the marked parts could not be read after a scroll"]);
        await page.screenshot({ path: path.join(out, `${shot}-scrolled.jpg`), type: "jpeg", quality: 72 }).catch(() => {});
      }
    }
    if (!numbers) {
      faults.push(`${shot}: the page never stood still to be measured`);
      continue;
    }
    const { faults: own, owes, notes } = faultsOf(name, numbers, size);
    const fill = numbers.wide ? Math.round(((numbers.wide.r - numbers.wide.l) / numbers.zone) * 100) : null;
    const bottom = numbers.box ? Math.max(0, numbers.innerH - numbers.box.b) : null;
    report.push({ shot, window: size.kind, ...numbers, fill, bottom, faults: own, owes, notes });
    for (const fault of own) faults.push(`${shot}: ${fault}`);
    for (const owe of owes) owed.push(`${shot}: ${owe} — ${OWED.get(name) ?? ELSEWHERE.get(name)}`);
    for (const note of notes) kept.push(LEAST.has(name) ? `${shot}: ${note} — ${LEAST.get(name)}` : `${shot}: ${note}`);
    console.log(
      `${own.length ? "✗" : owes.length || notes.length ? "·" : "✓"} ${shot}: ${numbers.kind ?? "—"} page ${numbers.page.width}/${numbers.work.width} fill ${fill} % bottom ${bottom}px${numbers.form ? ` card ${numbers.form.width}×${numbers.form.b - numbers.form.t} (+${numbers.form.empty})` : ""}${numbers.action ? ` act ${numbers.action.bottom}/${numbers.innerH}` : ""}${numbers.scrollY > 0 ? ` scroll ${numbers.scrollY}px` : ""} ×${numbers.scale}${own.length ? ` — ${own.join("; ")}` : ""}`,
    );
  }
  await context.close();
}

const jobs = windows.flatMap((size) => langs.map((lang) => () => runWindow(size, lang)));
await Promise.all(
  Array.from({ length: Math.min(runs, jobs.length) }, async () => {
    while (jobs.length) await jobs.shift()();
  }),
);
await browser.close();
writeFileSync(path.join(out, "corners.json"), JSON.stringify({ report, faults, owed, kept }, null, 2));
if (owed.length) console.log(`\n${owed.length} shot(s) owe their bottom:\n${owed.join("\n")}`);
if (kept.length) console.log(`\n${kept.length} shot(s) keep a trading desk's least height:\n${kept.join("\n")}`);
if (faults.length) {
  console.error(`\n${faults.length} shot(s) break the standard:\n${faults.join("\n")}`);
  process.exitCode = 1;
} else console.log(`\nAll ${report.length} shots keep the standard.`);
