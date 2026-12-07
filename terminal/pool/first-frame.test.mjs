import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/*
 * A pool's page on a slow phone: its first code is the frame, the head, the pool's read and its book; the
 * ticket with its tabs, the tables under the chart, DLMM Pro's own trades and Earn's pick in the right column come after
 * it (`later.tsx`, as the chart did with `next/dynamic`), each in a frame of its own meanwhile, all asked for as soon as
 * the page is alive. Measured on stands of master and of this change, the pass «as a phone» (CPU ×4, 1.6 Mbit/s,
 * 150 ms, 390, `uk`): `first-frame-401.mjs`.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const code = (path) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const screen = code("terminal/pool/PoolScreen.tsx");
const lateTs = code("terminal/pool/later.tsx");
const laterCodeTs = code("terminal/pool/later-code.ts");
const side = code("terminal/pool/PoolSide.tsx");
/* The later parts' frames and the phone's ticket hold (their own module, rendered in `ticket-frame.test.mjs`). */
const frames = code("terminal/pool/ticket-frame.tsx");
const css = read("terminal/pool/pool.module.css");
const esc = (text) => text.replace(/[.*+?^${}()|[\]\\/@]/g, "\\$&");

/* The later parts, as the page asks for them. */
const CODES = { sideCode: "./PoolSide", underCode: "@/terminal/coin/CoinUnder", tabsCode: "@/terminal/coin/MarketTabs", proTapeCode: "./ProTape", earnCode: "@/terminal/coin/earn-here/EarnHere" };
const LATER = Object.values(CODES);
const PARTS = [
  ["PoolSide", "sideCode", "FRAMED"],
  ["CoinUnder", "underCode", "FILLS"],
  ["MarketTrades", "tabsCode", "FILLS"],
  ["Holders", "tabsCode", "FILLS"],
  ["Traders", "tabsCode", "FILLS"],
  ["ProTrades", "proTapeCode", "FILLS"],
  ["ProFills", "proTapeCode", "FILLS"],
  ["EarnPickPanel", "earnCode", "FRAMED"],
];

test("the ticket, the tables, DLMM Pro's trades and Earn's pick are not in the page's first code", () => {
  for (const spec of [...LATER, "@/terminal/coin/Ticket"]) {
    assert.doesNotMatch(screen, new RegExp(`^import\\s+(?!type\\b)[^;]*?from\\s+'${esc(spec)}';`, "m"), `${spec}: imported for its code`);
  }
  for (const [name, spec] of Object.entries(CODES)) assert.match(screen, new RegExp(`^const ${name} = laterCode\\(\\(\\) => import\\('${esc(spec)}'\\)\\);$`, "m"), `${spec}: a later module of its own`);
  for (const [name, codeName, look] of PARTS) {
    assert.match(screen, new RegExp(`^const ${name} = later\\(${codeName}, \\(m\\) => m\\.${name}, ${look}\\);$`, "m"), `${name} comes later, its frame in its place`);
    assert.doesNotMatch(screen, new RegExp(`const ${name} = dynamic\\(`), `${name}: one way for every part`);
  }
  assert.match(frames, /^export const FILLS: LaterLook = \{ wait: \(\) => <PartWait \/>, fell: \(again\) => <PartFell onAgain=\{again\} \/> \};$/m);
  assert.match(screen, /^import \{ FILLS, FRAMED, TicketHold \} from '\.\/ticket-frame';$/m);
  // Earn's reads stand in the page's first code from a module of their own, without a ticket.
  assert.match(screen, /^import \{ EarnHereReads \} from '@\/terminal\/coin\/earn-here\/EarnHereReads';$/m);
  assert.match(read("terminal/coin/earn-here/EarnHere.tsx"), /^export \{ EarnHereReads(?:, \w+)* \} from '\.\/EarnHereReads';$/m, "the coin's screen reads them where it did");
  // The position's way stays in the page: the column's «Be the first» reads it before the ticket's code is there.
  assert.match(screen, /^import \{ usePositionWay \} from '\.\/position-way';$/m);
  assert.doesNotMatch(read("terminal/pool/position-way.ts"), /from '[^']*(?:PoolSide|Ticket|LadderTicket|ProTicket|PoolTicket)'/, "the way is read without the ticket's code");
  assert.match(read("terminal/pool/PoolSide.tsx"), /import \{ useHarborPool, [^}]*\busePositionWay\b[^}]*\} from '\.\/position-way';/);
  /* The pools read one by one for their page stand in the way's own modules, without the ticket's code either. */
  for (const file of ["terminal/pool/one-pier.ts", "terminal/pool/one-pro.ts"]) assert.doesNotMatch(read(file), /from '[^']*(?:PoolSide|Ticket|LadderTicket|ProTicket|PoolTicket)(?:\.tsx)?'/, `${file}: no ticket's code`);
});

test("every later part is asked for as soon as the page is alive — DLMM Pro's trades and fills, and Earn's pick too", () => {
  /* DLMM Pro's trades and fills came later but were not warmed: on a phone the first tap on «Trades» or «Limits» waited
     for their code (seconds), where on master it was there. Earn's pick was not warmed either: its first «Take» or «Add»
     stood a 320 px frame for a frame, though its code comes with the tables' anyway. Every later module is asked for
     with the page. */
  assert.match(screen, /function warmDesk\(\): void \{\s*for \(const code of \[sideCode, underCode, tabsCode, proTapeCode, earnCode\]\) void code\.get\(\)\.catch\(\(\) => undefined\);\s*\}/);
  const warm = screen.slice(screen.indexOf("function warmDesk"), screen.indexOf("\n}\n", screen.indexOf("function warmDesk")));
  for (const name of Object.keys(CODES)) assert.match(warm, new RegExp(`\\b${name}\\b`), `${name}: warmed with the page`);
  // Not the chart: its stylesheet in flight would hold the head until it is in (React shows nothing new meanwhile).
  assert.doesNotMatch(warm, /CoinChart/);
  assert.match(screen, /export function PoolScreen[\s\S]*?useEffect\(\(\) => \{\s*warmDesk\(\);\s*warmWay\(\);\s*\}, \[\]\);[\s\S]*?<PoolRead /, "on the screen itself, before the pool's desk");
  // A part the network dropped is asked again twice before its own frame gives it up.
  assert.match(laterCodeTs, /export function retryImport<T>\(load: \(\) => Promise<T>, left = 2, pause = 800\): Promise<T> \{\s*return load\(\)\.catch\(\(error: unknown\) => \(left > 0 \? new Promise<void>\(\(done\) => setTimeout\(done, pause\)\)\.then\(\(\) => retryImport\(load, left - 1, pause\)\) : Promise\.reject\(error\)\)\);/);
  assert.doesNotMatch(screen, /^function again\b/m, "no module function shadowed by the screen's own «again»");
});

test("a part whose code is here stands at once — never its frame for a frame first", () => {
  /* A lazy part shows its fallback once on its first mount even when its code came long before (the import's promise is
     new). The part reads the module kept once it came, and decides once where it stands — never the one for the other
     later, which would start the part over. */
  assert.match(lateTs, /const \[Here\] = useState<ComponentType<P> \| null>\(\(\) => \{\s*const came = code\.here\(\);\s*return came \? pick\(came\) : null;\s*\}\);/);
  assert.match(lateTs, /if \(Here\) return <Here \{\.\.\.shown\} \/>;/);
  assert.match(lateTs, /<Suspense fallback=\{look\.wait\(frame\)\}>\s*<Lazy \{\.\.\.shown\} \/>\s*<\/Suspense>/);
});

test("each part has its own lazy part where it stands: a fall on one pool's page never reaches the next", () => {
  /* The lead's second review of #2075, MAJOR 1: one lazy part for the whole session — once its code failed on pool A, the
     part on pool B stood on the same rejected lazy: «Try again» while the code was on its way, then, the code come, the
     old fall went up to the page and the whole pool fell. Reproduced on the build (`eyes-401b.mjs`, step E). Now the lazy
     part is made where the part stands, and «Try again» makes a fresh one. */
  assert.doesNotMatch(lateTs, /let Lazy\b/, "no lazy part outliving the part");
  assert.match(lateTs, /const \[Lazy, setLazy\] = useState\(\(\) => \(Here \? null : make\(\)\)\);/);
  assert.match(lateTs, /const again = \(\) => \{\s*setLazy\(\(\) => make\(\)\);\s*setTurn\(\(n\) => n \+ 1\);\s*\};/, "«Try again» asks the code anew, from a fresh lazy part");
  // The boundary knows a fall by the error itself, never by «the last ask failed»; a fall whose code came stands again.
  assert.match(lateTs, /render\(\) \{\s*if \(!this\.state\.fallen\) return this\.props\.children;\s*const fall = fallOf\(this\.props\.code, this\.state\.error\);\s*if \(fall === 'page'\) throw this\.state\.error;\s*return fall === 'back' \? this\.props\.back\(\) : this\.props\.fell\(\);/);
  assert.match(lateTs, /private standAgain\(\) \{\s*if \(this\.state\.fallen && fallOf\(this\.props\.code, this\.state\.error\) === 'back'\) this\.props\.again\(\);/);
  assert.match(lateTs, /componentDidMount\(\) \{\s*this\.standAgain\(\);\s*\}\s*componentDidUpdate\(\) \{\s*this\.standAgain\(\);/);
  assert.doesNotMatch(laterCodeTs, /failed\s*=/, "no flag of «the last ask»");
});

test("a fall is the part's own by its error: its code come since, the part stands again — never the page's", async () => {
  const { laterCode, fallOf } = await import("./later-code.ts");
  let net = "down";
  let asked = 0;
  const loaded = { Part: "the part" };
  const code = laterCode(() => ((asked += 1), net === "down" ? Promise.reject(new Error("Loading chunk 47037 failed.")) : Promise.resolve(loaded)), 5);
  // Pool A: the network down — three asks, then the part's own fall.
  const fallA = await code.get().then(() => null, (error) => error);
  assert.equal(asked, 3, "asked three times");
  assert.ok(fallA instanceof Error && code.fellWith(fallA), "the fall is known as the part's own");
  assert.equal(code.here(), null);
  assert.equal(fallOf(code, fallA), "again", "its frame and «Try again»");
  assert.equal(fallOf(code, new Error("a part that broke while drawn")), "page", "anything else is the page's");
  assert.equal(fallOf(code, "not an error at all"), "page");
  // Pool B: the network back; the page asks again (`warmDesk`) and a part asks while that ask is on its way: one ask.
  net = "up";
  const warm = code.get();
  const part = code.get();
  assert.equal(warm, part, "one ask in flight, shared");
  // Meanwhile A's fall, where a part still holds it, is still the part's own — not the page's.
  assert.equal(fallOf(code, fallA), "again");
  assert.equal(await part, loaded);
  assert.equal(asked, 4);
  assert.equal(code.here(), loaded, "kept once it came: a part mounted now stands at once");
  assert.equal(fallOf(code, fallA), "back", "the code came: a part that fell stands again, its old fall never sent up");
  assert.equal(code.get(), code.get(), "asked once, kept");
  assert.equal(asked, 4);
});

test("a part whose code did not come falls in its own frame with a quiet «Try again»; the pool's page stays", () => {
  /* After three asks the error went up to the page's: the whole pool fell for the want of a ticket's code. Now the
     part's own boundary catches it — only it: any other error a part throws goes on to the page's, as before. */
  assert.match(lateTs, /class Fell extends Component<FellProps, \{ fallen: boolean; error: unknown \}>/);
  assert.match(lateTs, /<Fell key=\{turn\} code=\{code\} again=\{again\} fell=\{\(\) => look\.fell\(again, frame\)\} back=\{\(\) => look\.wait\(frame\)\}>/);
  // One quiet control, the pool's own words — no technical text; as tall as the part's wait (the phone's ticket too).
  assert.match(frames, /export function PartFell\(\{ framed = false, slim = false, ticket, onAgain \}: \{ framed\?: boolean; slim\?: boolean; ticket\?: TicketFrame; onAgain: \(\) => void \}\) \{\s*const w = useWords\(POOL\);\s*return \(\s*<div className=\{p\.partWait\} data-framed=\{framed \? '' : undefined\} data-slim=\{slim \? '' : undefined\} data-ticket=\{ticket\} data-part-fell="" role="status">\s*<Quiet size="s" onClick=\{onAgain\}>\s*\{w\.again\}\s*<\/Quiet>\s*<\/div>/);
  assert.match(css, /\.partWait\[data-part-fell\] \{\s*display: grid;\s*place-items: center;\s*\}\s*\.partWait\[data-part-fell\]::after \{\s*content: none;/, "still: no sweep of light over it");
});

test("a later part's frame stands where it will, with the skeleton's sweep of light", () => {
  assert.match(frames, /export function PartWait\(\{ framed = false, ticket \}: \{ framed\?: boolean; ticket\?: TicketFrame \}\) \{\s*return <div className=\{p\.partWait\} data-framed=\{framed \? '' : undefined\} data-ticket=\{ticket\} aria-busy="true" data-part-wait="" \/>;/);
  assert.match(css, /\.waitLine::after,\s*\.partWait::after \{\s*content: '';/, "the same sweep as the pool's desk while it is read");
  assert.match(css, /\.partWait\[data-framed\],\s*\.phoneUnder > \.partWait \{\s*flex: 1 0 auto;\s*border: 1px solid var\(--glass-edge\);\s*background: var\(--glass\);/);
  assert.match(css, /\.partWait\[data-framed\] \{\s*min-height: 320px;/, "as tall as the ticket's own wait");
  assert.match(css, /\.waitLine::after,\s*\.partWait::after \{\s*animation: none;/, "still, where motion is reduced");
  assert.doesNotMatch(css.slice(css.indexOf(".partWait {")), /border-radius/, "a frame is square");
});


/* The phone's ticket the moment its code comes (only its own code held, the engine's reads, the build with production's
   switches): the same at 360, 390 and 430, `uk` and `en`, without a wallet and with one and a position — DLMM Pro
   SOL/USDC and FRONTIER/SOL, a DLMM pool Earn adds to, ANT/USDC, JIMMY/SOL, opening on their own tab and on the one the
   address names. What grows after (a ladder read, a quote, a wallet's balance, a stock's pool) is the ticket's own read,
   as on master. */
const TICKET_PHONE = { wait: 410, position: 614.4, "pro-position": 558.4, swap: 434.9, "swap-wallet": 464.9, "swap-tabs": 490.9, "swap-tabs-wallet": 520.9 };
/* The ladder as it comes drawn: [the narrowest width it holds from (null — any), language, height]. */
const LADDER_PHONE = [
  [null, "en", 822.3],
  [null, "uk", 822.3],
  [348, "en", 804.8],
  [372, "en", 803],
  [372, "uk", 820.5],
  [390, "uk", 803],
];

test("on a phone the ticket's frame is as tall as the ticket that comes: the tables under it hold still", async () => {
  for (const [kind, height] of Object.entries(TICKET_PHONE)) {
    // The hold's height while it holds, and its frame's in it while the code comes: one rule, the measured figure.
    const rule = css.match(new RegExp(`\\.ticketHold\\[data-hold\\]\\[data-ticket='${kind}'\\],\\s*\\.ticketHold > \\.partWait\\[data-ticket='${kind}'\\] \\{\\s*min-height: ([\\d.]+)px;`));
    assert.ok(rule, `${kind}: the phone's frame for it`);
    assert.ok(Math.abs(Number(rule[1]) - height) < 0.15, `${kind}: ${rule[1]} px, the ticket ${height} px — the measured figure, not a rounded one`);
  }
  // Each kind the page can name has its frame; the page names the kind by the tab the ticket opens on.
  const { ticketFrameOf } = await import("./desk-pool.ts");
  const kinds = read("terminal/pool/desk-pool.ts").match(/export type TicketFrame = ([^;]+);/)[1].split("|").map((kind) => kind.trim().replace(/'/g, ""));
  assert.deepEqual(kinds.sort(), [...Object.keys(TICKET_PHONE), "ladder"].sort(), "and the ladder's, by width and language (`LADDER_PHONE`)");
  const of = (o) => ticketFrameOf({ named: null, way: "none", venue: "pro", wallet: false, ladder: false, ...o });
  assert.equal(of({ tabs: ["limit", "swap"], first: "limit" }), "wait", "DLMM Pro: the limit's own wait");
  assert.equal(of({ tabs: ["limit", "swap"], first: "limit", ladder: true }), "ladder", "the ladder read already: it comes drawn");
  assert.equal(of({ tabs: ["limit", "swap"], first: "limit", named: "swap", ladder: true }), "swap-tabs", "the swap named: no ladder in what comes");
  assert.equal(of({ tabs: ["position", "limit", "swap"], first: "limit", named: "position", way: "waiting" }), "wait", "a position not known to open yet: its own wait");
  assert.equal(of({ tabs: ["position", "limit", "swap"], first: "limit", named: "position", way: "open" }), "pro-position");
  assert.equal(of({ tabs: ["position", "swap"], first: "position", way: "open", venue: "dlmm" }), "position", "a pool Earn adds to");
  assert.equal(of({ tabs: ["position", "swap"], first: "position", way: "waiting", venue: "dlmm" }), "wait");
  assert.equal(of({ tabs: ["swap"], first: "swap", venue: "dlmm" }), "swap", "an ordinary DLMM pool");
  assert.equal(of({ tabs: ["swap"], first: "swap", venue: "dlmm", wallet: true }), "swap-wallet");
  assert.equal(of({ tabs: ["limit", "swap"], first: "limit", named: "swap" }), "swap-tabs", "the address names the swap");
  assert.equal(of({ tabs: ["limit", "swap"], first: "limit", named: "swap", wallet: true }), "swap-tabs-wallet");
  assert.equal(of({ tabs: ["swap"], first: "swap", named: "position", venue: "dlmm" }), "swap", "a tab the ticket has not: its first");
  assert.match(screen, /const connected = useWallet\(\(st\) => Boolean\(st\.connection\)\);/);
});

test("on a phone the ticket's frame is told how the ticket comes — before its own read of a stock's pool", () => {
  /* The lead's second review, MAJOR 2: the frame's height was read with a stock's pool in mind (`STOCK_MAYBE`, open in
     production since 20.11), but the stock's read is the ticket's own, asked once its code is here: an ordinary DLMM pool
     came as one swap (435 px) under a frame of tabs (410 px) — the tables moved 25 px. The frame is read without it; the
     stock's pool only decides whether the ticket stands at all. */
  assert.match(screen, /const ticketFrame = ticketFrameOf\(\{ \.\.\.shapeOf\(false\), named, way, venue: pool\.venue, wallet: connected, ladder: seen === 'ladder' \}\);/);
  assert.match(screen, /<PoolSide [^>]*\bphone frame=\{ticketFrame\} \/>/);
  // Its fall as tall as its wait; no frame where the ticket comes as nothing — rendered in `ticket-frame.test.mjs`, 5.
  assert.match(read("terminal/stocks/dlmm/useDlmmStockPool.ts"), /const state = useDlmmStock\(\(st\) => st\.read\);\s*useEffect\(\(\) => \{\s*if \(on\) void useDlmmStock\.getState\(\)\.load\(pool\.address, owner\);/, "the stock's read is asked by the ticket's own hook");
  assert.doesNotMatch(screen, /useDlmmStockPool|useDlmmStock\b/, "never by the page");
});

test("no ticket and no frame where the ticket has no tab: the trade closed and no position here", () => {
  /* With the trade's switch closed and no position opening in the pool, the ticket draws nothing (`PoolSide` returns
     null) — and its 320 px frame stood while its code came, then went. The page reads the ticket's tabs as the ticket
     does (`ticketTabs`, `positionAdds`), before its code is there; a DLMM pool that may be a stock's keeps its ticket. */
  assert.match(screen, /\{ticketOn \? <PoolSide [^\n]*\btrade=\{TICKET_OPEN\} frame=\{ticketFrame\} \/> : null\}/, "on the desk");
  assert.match(screen, /\{ticketOn \? \(\s*<TicketHold frame=\{ticketFrame\} coming=\{sideCode\.here\(\) === null\}>\s*<PoolSide [^>]*\bphone frame=\{ticketFrame\} \/>\s*<\/TicketHold>\s*\) : null\}/, "on a phone, in its hold");
  assert.match(screen, /const shapeOf = \(stock: boolean\) =>\s*ticketTabs\(\{\s*venue: pool\.venue,\s*ladder: TICKET_OPEN && LADDER_ON && pool\.venue === 'pro' && seen !== 'none',\s*trade: TICKET_OPEN,\s*adds: positionAdds\(\{ way, stock, venue: pool\.venue, empty: pool\.tvlUsd === 0, named \}\),\s*empty: pool\.tvlUsd === 0,\s*\}\);/);
  assert.match(screen, /const ticketOn = shapeOf\(STOCK_MAYBE && pool\.venue === 'dlmm'\)\.tabs\.length > 0;/);
  assert.match(side, /const adds = positionAdds\(\{ way, stock: stock\.read !== null, venue: pool\.venue, empty, named \}\);/, "the ticket reads its Position tab the same way");
  assert.match(side, /ticketTabs\(\{ venue: pool\.venue, ladder: trade && ladderOn && !noLadder, trade, adds, empty \}\)/);
  assert.match(screen, /^const LADDER_ON = proLimitsWindow\(process\.env\.NEXT_PUBLIC_RYNTRA_CITY_PRO_LIMITS\) !== null;$/m);
  assert.match(read("city/lib/trade/pro-store.ts"), /export const LADDER_NETWORK: ProLimitsNetwork \| null = proLimitsWindow\(process\.env\.NEXT_PUBLIC_RYNTRA_CITY_PRO_LIMITS\);\s*export const LADDER_OPEN = LADDER_NETWORK !== null;/, "the ladder's own switch, read the same");
  assert.match(screen, /^const STOCK_MAYBE = DLMM_STOCKS_SCREEN !== 'off';$/m);
});

test("the Position tab, read the same by the ticket and the page", async () => {
  const { positionAdds, ticketTabs } = await import("./desk-pool.ts");
  const base = { stock: false, venue: "pro", empty: false, named: null };
  assert.equal(positionAdds({ ...base, way: "open" }), true);
  assert.equal(positionAdds({ ...base, way: "none" }), false);
  assert.equal(positionAdds({ ...base, way: "none", stock: true }), true, "a stock's pool takes two coins");
  assert.equal(positionAdds({ ...base, way: "waiting" }), false, "a DLMM Pro pool's tab comes once it is known to open…");
  assert.equal(positionAdds({ ...base, way: "waiting", empty: true }), true, "…unless it holds nothing");
  assert.equal(positionAdds({ ...base, way: "waiting", named: "position" }), true, "…or the address names it");
  assert.equal(positionAdds({ ...base, way: "waiting", venue: "dlmm" }), true, "a pool Earn may add to");
  // The trade closed and no position: no tab at all — no ticket, no frame.
  assert.deepEqual(ticketTabs({ venue: "dlmm", ladder: false, trade: false, adds: positionAdds({ ...base, venue: "dlmm", way: "none" }) }).tabs, []);
  assert.deepEqual(ticketTabs({ venue: "pro", ladder: false, trade: false, adds: positionAdds({ ...base, way: "open" }) }).tabs, ["position"]);
  assert.deepEqual(ticketTabs({ venue: "pro", ladder: true, trade: true, adds: false }).tabs, ["limit", "swap"]);
  assert.deepEqual(ticketTabs({ venue: "dlmm", ladder: false, trade: true, adds: false }).tabs, ["swap"]);
});

test("the pool's book stands in the page's first code: «Liquidity by price» over it never jumps", () => {
  /* The bars over the book take the room the book does not need (`.distGrow` grows, `.bookBox` gives way): a book
     whose code came after the bins stood as a 120 px frame, the bars grew into the column, and the moment the book stood
     their axis jumped by ≈200 px. Its code is three small modules (`Tape.tsx`, its words, `useCoinPool`): it comes with
     the page, as on master, and the bars and the book are drawn in one go from the one read of the bins. */
  assert.match(screen, /^import \{ PoolBook, Trades \} from '@\/terminal\/coin\/Tape';$/m);
  assert.doesNotMatch(screen, /const (?:PoolBook|Trades) = dynamic/);
  assert.doesNotMatch(screen, /bookIn/, "no wait for the book's code: it is there with the page");
  assert.match(screen, /if \(!booked \|\| columnTab !== 'pool'\) return;/);
  assert.match(screen, /\}, \[booked, columnTab, pool\.address\]\);/);
  assert.match(css, /\.distGrow \{\s*display: flex;\s*flex: 1 0 auto;/);
  assert.match(css, /\.bookBox \{\s*display: flex;\s*flex: 0 1 auto;/);
});

/* ── the stylesheets ───────────────────────────────────────────────────────────────────────────────────────────── */

test("the build merges stylesheets in their own order, never a page's with the whole site's", () => {
  /* With Next's default merging («loose») a page carried other screens' styles before its first frame, and splitting the
     pool's code regrouped every page's (the grid: 98 → 119 KB gzip). «strict» keeps each page to its own, in import
     order. Measured on the build: the terminal's pages 53–83 KB of styles before the first frame, from 76–98 KB. */
  const config = read("next.config.ts").replace(/\/\*[\s\S]*?\*\//g, "");
  /* Between the two stands only the switch of the build worker for CI: where the compilers run, never how styles merge. */
  assert.match(config, /experimental: \{\s*optimizePackageImports: \["@phosphor-icons\/react"\],\s*(?:\.\.\.\(process\.env\.RYNTRA_BUILD_WORKER === "1" \? \{ webpackBuildWorker: true \} : \{\}\),\s*)?cssChunking: "strict",\s*\}/);
  /* Compared element by element with the default merging, on 16 pages at 390, 820, 1280, 1440 and 1920: one rule had
     leaned on the merged order — the pool's head on a laptop's desk took the coin's head's gap (14 px) over its own. It now wins by its own weight. */
  assert.match(css, /@media \(min-width: 1361px\) and \(max-width: 1680px\) \{\s*\/\*[^]*?\*\/\s*\.poolHead\[data-pool-head\] \{\s*gap: 12px;/);
  assert.match(screen, /<div className=\{`\$\{h\.head\} \$\{p\.poolHead\}`\} data-pool-head="">/);
});

const EXT = ["", ".tsx", ".ts", ".mjs", ".js", "/index.tsx", "/index.ts"];
function resolve(from, spec) {
  const base = spec.startsWith("@/") ? join(ROOT, spec.slice(2)) : spec.startsWith(".") ? join(dirname(from), spec) : null;
  if (!base) return null;
  for (const ext of EXT) if (existsSync(base + ext) && statSync(base + ext).isFile()) return base + ext;
  return null;
}

/** The modules a module imports for their code or their styles — never a type alone, never a later `import()`. */
function importsOf(file) {
  const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const found = [];
  for (const m of source.matchAll(/^\s*import\s+(type\s+)?([^'";]*?)\s*(?:from\s*)?['"]([^'"]+)['"]/gm)) {
    if (m[1]) continue;
    const names = m[2].trim();
    if (/^\{[\s\S]*\}$/.test(names) && names.slice(1, -1).split(",").every((part) => !part.trim() || /^type\s/.test(part.trim()))) continue;
    found.push(m[3]);
  }
  for (const m of source.matchAll(/^\s*export\s+(?!type\b)[^'";]*?from\s*['"]([^'"]+)['"]/gm)) found.push(m[1]);
  return found;
}

/** The stylesheets a set of modules brings, through every module they import. */
function stylesOf(entries) {
  const seen = new Set();
  const styles = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (file.endsWith(".css")) return void styles.add(relative(ROOT, file).split(sep).join("/"));
    if (!/\.(?:tsx?|m?js)$/.test(file)) return;
    for (const spec of importsOf(file)) {
      const next = resolve(file, spec);
      if (next) walk(next);
    }
  };
  for (const entry of entries) walk(join(ROOT, entry));
  return { styles, modules: seen.size };
}

test("the later parts bring no stylesheet the page's first one lacks: only their code comes later", () => {
  /* A part's stylesheet loading beside its code holds every update of the page until it is in (React shows nothing new
     while a stylesheet is in flight): on a stand with the parts' own stylesheets held, the pool's head waited 6 s for
     them; with only their code held it stood at once, the parts' frames in their places. */
  const later = stylesOf(["terminal/pool/PoolSide.tsx", "terminal/coin/CoinUnder.tsx", "terminal/coin/MarketTabs.tsx", "terminal/pool/ProTape.tsx", "terminal/coin/earn-here/EarnHere.tsx"]);
  const first = stylesOf(["terminal/pool/PoolScreen.tsx", "app/(terminal)/layout.tsx", "app/layout.tsx"]);
  assert.ok(later.modules > 100 && later.styles.size > 10, `the walk found the parts (${later.modules} modules, ${later.styles.size} stylesheets)`);
  assert.ok(first.styles.has("terminal/coin/ticket.module.css") && first.styles.has("terminal/pool/pool.module.css"), "the walk found the page's own");
  const missing = [...later.styles].filter((style) => !first.styles.has(style)).sort();
  assert.deepEqual(missing, [], "a stylesheet only a later part brings: import it in PoolScreen.tsx with the others");
  // And no more than that: each stylesheet the page imports for a part is one a later part brings and the frame does not.
  const carried = [...screen.matchAll(/^import '(@\/[^']+\.module\.css)';$/gm)].map((m) => m[1].slice(2));
  assert.equal(carried.length, 9);
  const frame = stylesOf(["app/(terminal)/layout.tsx", "app/layout.tsx"]).styles;
  for (const style of carried) assert.ok(later.styles.has(style) && !frame.has(style), `${style}: a later part's, not the frame's`);
});

/* ── the page's first code, whole ──────────────────────────────────────────────────────────────────────────────── */

/** Every module a set of modules brings for its code, through every module they import — never a later `import()`. */
function codeOf(entries) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file) || !/\.(?:tsx?|m?js)$/.test(file)) return;
    seen.add(file);
    for (const spec of importsOf(file)) {
      const next = resolve(file, spec);
      if (next) walk(next);
    }
  };
  for (const entry of entries) walk(join(ROOT, entry));
  return new Set([...seen].map((file) => relative(ROOT, file).split(sep).join("/")));
}

/* The tickets and every form behind them: what the ticket's part and Earn's pick bring, never the page's first code. */
const TICKETS = [
  "terminal/earn/TicketPanel.tsx",
  "terminal/earn/ProTicket.tsx",
  "terminal/earn/PoolTicket.tsx",
  "terminal/earn/PositionTicket.tsx",
  "terminal/earn/LendTicket.tsx",
  "terminal/earn/StakeTicket.tsx",
  "terminal/earn/keeper/KeeperMount.tsx",
  "terminal/coin/Ticket.tsx",
  "terminal/pool/PoolSide.tsx",
  "terminal/coin/earn-here/EarnHere.tsx",
];

test("no ticket stands anywhere in the page's first code: not through the page, nor through any module it imports", () => {
  /* The whole static graph is walked here, not the page's own lines. */
  const first = codeOf(["terminal/pool/PoolScreen.tsx"]);
  assert.ok(first.size > 150 && first.has("terminal/coin/earn-here/EarnHereReads.tsx") && first.has("terminal/earn/useReads.ts"), `the walk found the page's own (${first.size} modules)`);
  const found = TICKETS.filter((file) => first.has(file));
  assert.deepEqual(found, [], "a ticket in the page's first code: import it through `later.tsx`, as `PoolSide` and `EarnPickPanel`");
  // The walk sees a ticket where one is: the later parts bring them.
  const later = codeOf(["terminal/pool/PoolSide.tsx", "terminal/coin/earn-here/EarnHere.tsx"]);
  for (const file of ["terminal/earn/TicketPanel.tsx", "terminal/earn/ProTicket.tsx", "terminal/earn/PoolTicket.tsx"]) assert.ok(later.has(file), `${file}: the walk reaches it from the later parts`);
});


const ladderSeenTs = code("city/lib/trade/ladder-seen.ts");
const proStoreTs = code("city/lib/trade/pro-store.ts");
const deskPoolTs = code("terminal/pool/desk-pool.ts");

test("the coin's ladder as its store knows it: read on the coin's own page, the pool's ticket comes with it — or without its tab", async () => {
  /* The review of #2075, 1: the phone's frame was read without the ladder, while the ladder's store may know the coin's
     market already — a person opened the ticket on the coin's page, then went to the coin's DLMM Pro pool for the first
     time in the session. The ticket came with the ladder drawn (≈800–820 px) into a 410 px frame: the tables under it
     jumped ≈400 px (on master before #2075, none). A market read without a ladder — the ticket came with no Limit tab,
     25–81 px taller than its frame. The page reads the store's state through a mirror of its own: the store's code stays
     out of the page's first. */
  const { seenOf, seeLadder, ladderSeen, useLadderSeen } = await import("../../city/lib/trade/ladder-seen.ts");
  assert.equal(seenOf({ status: "none", value: null }), null, "not read: the Limit tab stands on its wait");
  assert.equal(seenOf({ status: "loading", value: null }), null);
  assert.equal(seenOf({ status: "ready", value: { pool: "x" } }), "ladder", "read with a ladder: it comes drawn");
  assert.equal(seenOf({ status: "ready", value: null }), "none", "read, no pool for a ladder: no Limit tab");
  assert.equal(seenOf({ status: "failed", value: null }), null, "a read that failed: read again by the ticket — its tab on its wait");
  seeLadder("COIN", { status: "ready", value: { pool: "x" } });
  assert.equal(ladderSeen(useLadderSeen.getState(), "COIN"), "ladder");
  assert.equal(ladderSeen(useLadderSeen.getState(), "OTHER"), null, "another coin's market says nothing of this one");
  // The ticket reads its Limit tab by the same mapping: the page and the ticket never part.
  assert.match(side, /const \[came\] = useState\(\(\) => useLadder\.getState\(\)\.market\);\s*const noLadder = useLadder\(\(st\) => st\.mint === coin\.mint && seenHere\(st\.market, came\) === 'none'\);/);
  // The store writes the mirror on every change of its own; the page reads the mirror, never the store.
  assert.match(proStoreTs, /^useLadder\.subscribe\(\(state\) => seeLadder\(state\.mint, state\.market\)\);$/m);
  assert.match(screen, /^import \{ ladderSeen, useLadderSeen \} from '@\/city\/lib\/trade\/ladder-seen';$/m);
  assert.match(screen, /const \[seen\] = useState\(\(\) => ladderSeen\(useLadderSeen\.getState\(\), mint\)\);/, "read once, as the desk comes");
  assert.doesNotMatch(screen, /from '@\/city\/lib\/trade\/pro-store'/, "the store's code is the ticket's, never the page's first");
  assert.doesNotMatch(ladderSeenTs, /from '\.\/pro-(?:store|engine|ladder)/, "the mirror brings nothing of the store");
  const first = codeOf(["terminal/pool/PoolScreen.tsx"]);
  assert.ok(first.has("city/lib/trade/ladder-seen.ts") && !first.has("city/lib/trade/pro-store.ts") && !first.has("city/lib/trade/pro-engine.ts"), "the mirror in the first code, the store not");
});

test("the store's own market, as the coin's page leaves it, is what the pool's page frames", async () => {
  /* The store itself, on a stand: the coin's page opens its ladder; the pool's page then reads the mirror. */
  process.env.NEXT_PUBLIC_RYNTRA_CITY_PRO_LIMITS ??= "mainnet";
  const { setLadderEnv, useLadder } = await import("../../city/lib/trade/pro-store.ts");
  const { ladderSeen, useLadderSeen } = await import("../../city/lib/trade/ladder-seen.ts");
  const { ticketFrameOf, ticketTabs } = await import("./desk-pool.ts");
  const WITH = "WITHLADDER111111111111111111111111111111111";
  const WITHOUT = "NOLADDER1111111111111111111111111111111111";
  const FAILS = "FAILS11111111111111111111111111111111111111";
  const market = { network: "mainnet", pool: "P", coin: { mint: WITH, decimals: 6 }, quote: { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", decimals: 9 }, price: 1, bonus: { feeBps: 100, ownerBps: 40, referralBps: 10 }, reach: { buyBps: 9_900, sellBps: 990_000 }, placing: true, collector: null, cap: { maxRaw: "1000000000", minRungRaw: "1" } };
  let gate = null;
  const engine = {
    market: async (mint) => {
      if (gate) await gate;
      return mint === FAILS ? { ok: false, failure: { code: "down" } } : { ok: true, value: mint === WITH ? market : null };
    },
    quote: async () => ({ ok: false, failure: { code: "none" } }),
    orders: async () => ({ ok: true, value: [] }),
  };
  setLadderEnv({ engine, sign: async () => null, refreshHoldings: () => {}, quoteDelayMs: 0 });
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((done) => setTimeout(done, 0));
  };
  // How the page frames a DLMM Pro pool that opens on its limits, by what the mirror says of its coin.
  const frameOf = (mint) => {
    const seen = ladderSeen(useLadderSeen.getState(), mint);
    const shape = ticketTabs({ venue: "pro", ladder: seen !== "none", trade: true, adds: false });
    return ticketFrameOf({ ...shape, named: null, way: "none", venue: "pro", wallet: false, ladder: seen === "ladder" });
  };
  let let_in;
  gate = new Promise((done) => (let_in = done));
  useLadder.getState().open({ mint: WITH, symbol: "W" });
  assert.equal(frameOf(WITH), "wait", "being read: the ticket comes on the ladder's wait");
  let_in();
  gate = null;
  await settle();
  assert.equal(frameOf(WITH), "ladder", "read with a ladder: it comes drawn — no 410 px frame for it");
  useLadder.getState().open({ mint: WITHOUT, symbol: "N" });
  await settle();
  assert.equal(frameOf(WITHOUT), "swap", "read without a ladder: the ticket comes as its swap alone, no Limit tab");
  assert.equal(frameOf(WITH), "wait", "the store moved to another coin: this one's is read again by its ticket");
  useLadder.getState().open({ mint: FAILS, symbol: "F" });
  await settle();
  assert.equal(frameOf(FAILS), "wait", "a read that failed: the ticket reads it again, on its Limit tab's wait");
  setLadderEnv(null);
});

test("the phone's ticket keeps its frame's height until it stands: the tables under it never dip for a frame", async () => {
  /* The review of #2075, 2: one or two frames of the ticket's own first state as it came — a swap with a wallet 434.9 px,
     then 464.9 px 11–14 ms later (6 of 8 runs at 360 and 390); a pool Earn adds to, `en`, 410 px — its wait —, then
     614.4 px 24–29 ms later (`place()` in `DlmmPosition`'s effect). The tables under it moved up and back. */
  const { ticketHold, TICKET_HOLD_MS } = await import("./desk-pool.ts");
  assert.equal(TICKET_HOLD_MS, 300);
  const hold = (o) => ticketHold({ part: "ticket", height: 0, floor: 0, late: false, ...o });
  assert.equal(hold({ part: "wait", height: 464.9, floor: 464.9 }), "hold", "while its code comes");
  assert.equal(hold({ part: "fell", height: 464.9, floor: 464.9 }), "hold", "its «Try again» as tall as its wait");
  assert.equal(hold({ height: 434.9, floor: 464.9 }), "hold", "a swap with a wallet, before its balance: held");
  assert.equal(hold({ height: 464.9, floor: 464.9 }), "stand", "its balance come: it stands");
  assert.equal(hold({ height: 410, floor: 614.4 }), "hold", "a pool Earn adds to, on its wait: held");
  assert.equal(hold({ height: 614.4, floor: 614.4 }), "stand");
  assert.equal(hold({ height: 822.3, floor: 410 }), "stand", "taller than its frame: at once");
  assert.equal(hold({ height: 300, floor: 464.9, late: true }), "stand", "shorter for good: let go after the limit");
  assert.equal(hold({ part: null, floor: 464.9 }), "stand", "a ticket that draws nothing: no frame left standing");
  // The hold: around the phone's ticket alone; its height the stylesheet's while it holds; let go once, for good.
  const at = frames.indexOf("export function TicketHold");
  const holdFn = frames.slice(at, frames.indexOf("\n}\n", at));
  // Held from the desk's first frame only where the ticket's code was not here.
  assert.match(holdFn, /const \[held, setHeld\] = useState\(coming\);/);
  assert.match(holdFn, /if \(!held \|\| !node\) return;/, "once let go, never held again");
  assert.match(holdFn, /const size = new ResizeObserver\(look\);/, "it sees the ticket's own height");
  assert.match(holdFn, /kids\.observe\(node, \{ childList: true \}\);/, "and the ticket come in place of its frame");
  assert.match(holdFn, /part\.hasAttribute\('data-part-wait'\) \? 'wait' : part\.hasAttribute\('data-part-fell'\) \? 'fell' : 'ticket'/);
  assert.match(holdFn, /if \(kind === 'ticket' && limit === undefined\) limit = setTimeout\(\(\) => \(\(late = true\), look\(\)\), TICKET_HOLD_MS\);/, "the limit counts from the ticket's coming, never from the page's");
  assert.match(holdFn, /const floor = Number\.parseFloat\(getComputedStyle\(node\)\.minHeight\) \|\| 0;/);
  // The part's height in the frame's own pixels, as its floor is (its scale on a big screen, one system of widths 29.11).
  assert.match(holdFn, /if \(ticketHold\(\{ part: kind, height: \(part\?\.getBoundingClientRect\(\)\.height \?\? 0\) \/ scaleOf\(part\), floor, late \}\) === 'hold'\) return;\s*setHeld\(false\);/);
  assert.match(holdFn, /<div ref=\{box\} className=\{p\.ticketHold\} data-ticket=\{frame \?\? undefined\} data-lang=\{lang\} data-hold=\{held \? '' : undefined\}>/);
  assert.match(css, /\.ticketHold \{\s*display: flex;\s*flex: none;\s*flex-direction: column;\s*\}/, "its frame fills it");
  assert.match(css, /\.sidePhone \{\s*flex: none;\s*\}/, "the ticket in it is never stretched: the hold sees the ticket's own height");
  assert.doesNotMatch(css, /\.phoneTicket > \.partWait\[data-ticket/, "the frame's height is the hold's, never a frame's outside it");
});

test("the ladder comes drawn: its frame is the ladder's own height by width and language, the tables under it in sight", () => {
  /* Its frame
     is now the ladder as it comes, measured on a build with production's switches (`eyes-404.mjs`, step H). */
  assert.doesNotMatch(css, /\.phoneUnder\[data-hold\]/, "no tables out of sight");
  assert.doesNotMatch(screen, /\bstood\b/);
  for (const [width, lang, height] of LADDER_PHONE) {
    const rule = width === null ? "" : `@media (min-width: ${width}px)`;
    const at = rule ? css.indexOf(rule) : 0;
    assert.ok(at >= 0, `${rule}: the ladder's frame at that width`);
    const block = rule ? css.slice(at, css.indexOf("\n}\n", at)) : css;
    const found = block.match(new RegExp(`\\.ticketHold\\[data-hold\\]\\[data-ticket='ladder'\\]\\[data-lang='${lang}'\\],\\s*\\.ticketHold\\[data-lang='${lang}'\\] > \\.partWait\\[data-ticket='ladder'\\] \\{\\s*min-height: ([\\d.]+)px;`));
    assert.ok(found, `${width ?? "narrowest"} ${lang}: the ladder's frame`);
    assert.ok(Math.abs(Number(found[1]) - height) < 0.15, `${width ?? "narrowest"} ${lang}: ${found[1]} px, the ladder ${height} px`);
  }
  assert.match(frames, /<div ref=\{box\} className=\{p\.ticketHold\} data-ticket=\{frame \?\? undefined\} data-lang=\{lang\} data-hold=\{held \? '' : undefined\}>/, "the hold knows the ticket's language");
  assert.match(deskPoolTs, /if \(opens === 'limit'\) return o\.ladder \? 'ladder' : 'wait';/);
});

test("no frame where the ticket comes as nothing: the trade closed, a stock's switch open, an ordinary DLMM pool", async () => {
  /* The review of #2075, 3: the trade closed by its switch (`NEXT_PUBLIC_RYNTRA_CITY_TRADE=closed`) and the stocks' pool
     switch open (`NEXT_PUBLIC_RYNTRA_EARN_DLMM_STOCKS`): on an ordinary DLMM pool with no position (`way='none'`) the
     page kept the ticket — the pool may be a stock's — and framed it as a swap, 435 px; the ticket then drew nothing, and
     the frame went. The frame is named by the ticket as it comes, before its own read of a stock's pool: no tab — no
     frame, on a phone and on a desk. */
  const { positionAdds, ticketTabs, ticketFrameOf } = await import("./desk-pool.ts");
  const shapeOf = (stock) => ticketTabs({ venue: "dlmm", ladder: false, trade: false, adds: positionAdds({ way: "none", stock, venue: "dlmm", empty: false, named: null }), empty: false });
  assert.ok(shapeOf(true).tabs.length > 0, "the ticket stands: the pool may be a stock's");
  assert.equal(ticketFrameOf({ ...shapeOf(false), named: null, way: "none", venue: "dlmm", wallet: false, ladder: false }), null, "but no frame: the ticket comes as nothing");
  assert.equal(ticketFrameOf({ ...shapeOf(false), named: null, way: "none", venue: "dlmm", wallet: true, ladder: false }), null, "with a wallet too");
  assert.match(deskPoolTs, /\): TicketFrame \| null \{\s*if \(o\.tabs\.length === 0\) return null;/);
});
