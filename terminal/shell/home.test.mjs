import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { TERMINAL_FLAG } from "./flag.ts";
import { asTerminalHome, cityHome, homeAsk, shelfOfWindow, SPOT_HREF, SPOT_MINT, terminalDestination, terminalHomeRedirects, terminalHomeRewrites } from "./home.ts";
import { BRIDGE_ON, CITY_PATH, HOME_PAGE, SHELF_IDS, SHELVES } from "./shelves.ts";

/* The terminal as the home page: one switch turns `/` into the Market and every old address into its section, in one
   hop; the same switch closed leaves the city's home and its table exactly as they were. */

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");
const READY = (ids) => Object.fromEntries(SHELF_IDS.map((id) => [id, { ...SHELVES[id], ready: ids.includes(id) }]));
const BUILT = READY(SHELF_IDS.filter((id) => SHELVES[id].ready));

/** The build's config as one switch builds it. */
function built(value) {
  const code =
    "const c = (await import('./next.config.ts')).default; const r = await c.redirects(); const w = await c.rewrites(); process.stdout.write(JSON.stringify({ r, w }));";
  return JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: REPO, env: { ...process.env, [TERMINAL_FLAG]: value }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }),
  );
}

const closed = built("closed"); // The emergency stop: an empty switch is open.
const open = built("open");
const plain = (rows) => rows.filter((row) => !row.has);

test("closed: `/` is the city, nothing is rewritten, no row of the terminal's home", () => {
  assert.deepEqual(terminalHomeRedirects("closed"), []);
  assert.deepEqual(terminalHomeRewrites("closed"), []);
  assert.equal(homeAsk("?open=trade", "closed"), null);
  assert.equal(cityHome("closed"), "/");
  assert.ok(!closed.w.beforeFiles.some((row) => row.source === "/"), "the city's home stands at /");
  assert.ok(plain(closed.r).some((row) => row.source === CITY_PATH && row.destination === "/"), "the short /city still leads to the city at /");
  assert.ok(plain(closed.r).some((row) => row.source === "/app/swap/:path*" && row.destination === "/?open=trade"));
  assert.ok(!closed.r.some((row) => row.source === "/c/:mint([1-9A-HJ-NP-Za-km-z]{32,44})"), "a coin's link is the city's own page");
  const rows = [{ source: "/app/x", destination: "/?open=trade", permanent: true }];
  assert.deepEqual(asTerminalHome(rows, "closed", BUILT), rows);
});

test("open: `/` answers with the Market's page, `/market` leads back to `/`, the city is hidden", () => {
  assert.deepEqual(open.w.beforeFiles.filter((row) => !row.has), [{ source: "/", destination: HOME_PAGE }]);
  assert.ok(plain(open.r).some((row) => row.source === HOME_PAGE && row.destination === "/" && !row.permanent));
  /* The city is hidden. `/city` leads to the Market, for now (307); only the link an early
     launch's creator hands their people (`?early=<mint>`) still reaches its window there. */
  const city = plain(open.r).filter((row) => row.source === CITY_PATH);
  assert.equal(city.length, 1, "one row for /city");
  assert.equal(city[0].destination, "/");
  assert.equal(city[0].permanent, false, "never a 308: the city's page stays in the code");
  assert.deepEqual(city[0].missing, [{ type: "query", key: "early" }], "the early launch's link passes");
  assert.equal(cityHome("open", BUILT), CITY_PATH);
  assert.match(read("app/city/page.tsx"), /<CityApp initial=\{BUNDLED_CITY\} \/>/, "the city's page stays in the code, as it was");
  assert.match(read("app/city/page.tsx"), /robots: \{ index: false, follow: false \}/, "out of every index");
});

test("open: every old address leads to a section in one hop, never back to the city's home ask", () => {
  const rows = plain(open.r);
  const at = (source) => rows.find((row) => row.source === source)?.destination;
  assert.equal(at("/app/swap/:path*"), "/swap");
  assert.equal(at("/app/earn/:path*"), "/earn");
  assert.equal(at("/app/portfolio/:path*"), "/portfolio");
  assert.equal(at("/app/launch/:path*"), "/launch");
  assert.equal(at("/app/bots/:path*"), "/agent");
  assert.equal(at("/app/ryn/:path*"), "/agent");
  assert.equal(at("/app/bridge/:path*"), BRIDGE_ON ? "/bridge" : "/swap");
  assert.equal(at("/app/send/:path*"), "/portfolio");
  assert.equal(at("/app/:path*"), "/");
  assert.equal(at("/c/:mint([1-9A-HJ-NP-Za-km-z]{32,44})"), "/coin/:mint");
  assert.equal(at(`/app/token/:mint([1-9A-HJ-NP-Za-km-z]{32,44})`), "/coin/:mint");
  assert.equal(at("/launches"), "/launch");
  assert.equal(at("/map"), "/", "the city's short address leads to the Market: the city is hidden");
  assert.ok(open.r.some((row) => row.source === CITY_PATH && row.has && row.destination === "https://ryntra.io/"), "the app host's /city opens the Market");
  for (const row of open.r) assert.ok(!/^(https:\/\/ryntra\.io)?\/city(\?|$)/.test(row.destination), `${row.source} leads into the hidden city: ${row.destination}`);
  // A coin named in the query of an old address: its screen.
  assert.ok(open.r.some((row) => row.source === "/app/spot" && row.destination === "/coin/:mint"));
  // Futures stand on their own shelf behind its switch: the old addresses lead there, `/futures` is the shelf's
  // own. Closed, the addresses lead to the Market, never a 404 and never the hidden city.
  for (const source of ["/perps", "/exchange", "/app/perps/:path*"]) assert.equal(at(source), SHELVES.futures.ready ? "/futures" : "/", source);
  assert.equal(at("/futures"), SHELVES.futures.ready ? undefined : "/", "the shelf answers at its own address");
  // Predictions stand on their own shelf: the old addresses lead there, `/predictions` is the shelf's own.
  for (const source of ["/oracle", "/predict/:path*"]) assert.equal(at(source), SHELVES.predict.ready ? "/predictions" : "/", source);
  assert.equal(at("/predictions"), SHELVES.predict.ready ? undefined : "/", "the shelf answers at its own address");
  assert.equal(at("/predict/:eventId"), SHELVES.predict.ready ? "/predictions" : "/");
  // The old positions pages open «My predictions», the shelf's own page of what a wallet holds.
  for (const source of ["/predict/portfolio", "/app/predictions/portfolio"]) assert.equal(at(source), SHELVES.predict.ready ? "/predictions/mine" : "/", source);
  assert.ok(!rows.some((row) => row.source === "/rewards"), "«Rewards» answers at its own address: the city's row gives way");
  assert.equal(at("/hall"), SHELVES.portfolio.ready ? "/rewards" : "/", "the city's Hall is «Rewards»");
  assert.equal(at("/app/rewards/:path*"), SHELVES.portfolio.ready ? "/rewards" : "/");
  for (const row of open.r) {
    assert.ok(!/^(https:\/\/ryntra\.io)?\/\?open=/.test(row.destination), `${row.source} still asks the city's home: ${row.destination}`);
  }
  // One hop: a plain destination is never itself the source of another plain row.
  const sources = new Set(rows.map((row) => row.source));
  for (const row of rows) {
    const path = row.destination.split("?")[0];
    if (path.startsWith("/") && path !== row.source) assert.ok(!sources.has(path), `${row.source} → ${row.destination} → again`);
  }
  // A row that now leads into the terminal never answers for good.
  for (const row of rows.filter((r) => /^\/(swap|earn|portfolio|launch|agent|coin)(\/|$)/.test(r.destination))) assert.equal(row.permanent, false, row.source);
});

/* The eyes' pass of 19.11: `/spot` opened Swap while the menu's «Spot» opens SOL's trading desk. The spot's addresses open
   the menu's own screen; a coin named in the old address's query still opens that coin. */
test("open: `/spot` and the old spot pages open what the menu's «Spot» opens", async () => {
  const { MENU } = await import("./menu.ts");
  const spot = MENU.flatMap((group) => group.items).find((item) => item.id === "spot");
  assert.equal(spot?.href, SPOT_HREF, "the menu's «Spot» and the address are one screen");
  assert.equal(SPOT_HREF, `/coin/${SPOT_MINT}`);
  const rows = plain(open.r);
  for (const source of ["/spot", "/app/spot/:path*", "/uk/app/spot/:path*", "/solana/workspace/spot/:path*"]) {
    const row = rows.find((r) => r.source === source);
    assert.equal(row?.destination, SPOT_HREF, source);
    assert.equal(row?.permanent, false, `${source} may still move: never a 308`);
  }
  assert.ok(open.r.some((row) => row.source === "/spot" && row.has?.some((c) => c.type === "host") && row.destination === `https://ryntra.io${SPOT_HREF}`), "the app host's /spot too, in one hop");
  assert.ok(open.r.some((row) => row.source === "/app/spot" && row.has?.some((c) => c.type === "query") && row.destination === "/coin/:mint"), "a coin in the query: that coin");
  assert.equal(plain(open.r).find((r) => r.source === "/swap"), undefined, "Swap keeps its own address");
  // Closed: the city's table as it was.
  assert.equal(plain(closed.r).find((r) => r.source === "/spot")?.destination, "/?open=trade");
  assert.equal(asTerminalHome([{ source: "/spot", destination: "/?open=trade", permanent: false }], "open", READY(["swap"]))[0].destination, "/swap", "without the Market the desk is not there: Swap");
});

test("the city's windows and Money's tabs: the section that does the same work", () => {
  assert.equal(shelfOfWindow("trade"), "swap");
  assert.equal(shelfOfWindow("money", "bridge"), "swap");
  assert.equal(shelfOfWindow("money", "send"), "portfolio");
  assert.equal(shelfOfWindow("money"), "portfolio");
  assert.equal(shelfOfWindow("agent"), "agents");
  assert.equal(shelfOfWindow("settings"), null);
  assert.equal(shelfOfWindow("hall"), "portfolio");
  assert.equal(terminalDestination("/?open=hall", "open", BUILT), "/rewards", "the Hall is a page of the Portfolio shelf, at its own address");
  assert.equal(terminalDestination("/?open=hall", "open", READY(["market"])), "/", "with the shelf off: the Market, never the hidden city");
  assert.equal(terminalDestination("https://ryntra.io/?open=harbor", "open", BUILT), "https://ryntra.io/earn");
  assert.equal(terminalDestination("/docs", "open", BUILT), "/docs");
  assert.equal(terminalDestination("/?open=oracle&page=positions", "open", READY(["market"])), "/");
  assert.equal(terminalDestination("/?open=settings", "open", BUILT), "/", "no Settings in the terminal: the Market");
});

test("a link to the home page that asks for a window or a coin: its section, the rest of the query kept", () => {
  const mint = "So11111111111111111111111111111111111111112";
  assert.deepEqual(homeAsk("?open=trade", "open", BUILT), { path: "/swap", drop: ["open", "tab", "market", "page"] });
  assert.deepEqual(homeAsk("?open=agent", "open", BUILT), { path: "/agent", drop: ["open", "tab", "market", "page"] });
  assert.deepEqual(homeAsk("?open=earn&tab=mine", "open", BUILT), { path: "/earn", drop: ["open", "tab", "market", "page"] });
  assert.deepEqual(homeAsk("?open=hall", "open", BUILT), { path: "/rewards", drop: ["open", "tab", "market", "page"] });
  assert.deepEqual(homeAsk("?open=hall", "open", READY(["market"])), { path: "/", drop: ["open", "tab", "market", "page"] }, "the Market, never the hidden city");
  /* The link an early launch's creator hands their people opens their window in the city, whole — the one way
     into the hidden city that is left. */
  assert.deepEqual(homeAsk(`?early=${mint}`, "open", BUILT), { path: CITY_PATH, drop: [] });
  assert.equal(homeAsk("?early=not-a-coin", "open", BUILT), null);
  assert.equal(homeAsk(`?early=${mint}`, "closed", BUILT), null, "with the terminal closed the city is the home page itself");
  assert.deepEqual(homeAsk("?open=settings", "open", BUILT), { path: "/", drop: ["open", "tab", "market", "page"] }, "no Settings in the terminal: the Market");
  assert.deepEqual(homeAsk("?open=arena", "open", BUILT), { path: "/", drop: ["open", "tab", "market", "page"] }, "a window of the city alone: the Market");
  assert.deepEqual(homeAsk("?open=oracle&page=positions", "open", READY(["market", "predict"])), { path: "/predictions/mine", drop: ["open", "tab", "market", "page"] });
  assert.deepEqual(homeAsk("?open=oracle", "open", READY(["market", "predict"])), { path: "/predictions", drop: ["open", "tab", "market", "page"] });
  assert.deepEqual(homeAsk(`?coin=${mint}`, "open", BUILT), { path: `/coin/${mint}`, drop: ["coin"] });
  assert.equal(homeAsk("?coin=nope", "open", BUILT), null);
  assert.equal(homeAsk("?invite=ABC", "open", BUILT), null, "an invitation lands on the Market");
  const mw = read("middleware.ts");
  assert.match(mw, /homeAsk\(request\.nextUrl\.search\)/);
  assert.match(mw, /\{ source: "\/", has: \[\{ type: "query", key: "open" \}\] \}/);
  assert.match(mw, /\{ source: "\/", has: \[\{ type: "query", key: "coin" \}\] \}/);
  assert.match(mw, /\{ source: "\/", has: \[\{ type: "query", key: "early" \}\] \}/, "the early launch's link reaches the address layer");
});
