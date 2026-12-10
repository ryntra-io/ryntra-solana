import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/* Four clean screen archetypes across every device class from tablet (768 px) to 45″ ultrawide (5120 px):
   - Type A (`desk`): full trading terminal up to `--zone-desk` (3120 px centered on 45″);
   - Type B (`action`): focused compact column `--page-compact` (500 px) centered — Swap, Bridge, standalone forms;
   - Type C (`studio` & `cabinet`): two-column workspace `--zone-studio` / `--zone-cabinet` (1320 px) centered under a
     motionless section subbar (`--page-main` 500 px action left + live preview/radar right on `studio`; `1fr` main +
     `--page-side` 380 px right on `cabinet`);
   - Type D (`desk` with `grid`): wide data navigator / catalogue up to `--zone-grid` (1760 px) centered on 27″–45″. */

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");

const KIND_OF = { form: "action", studio: "studio", cabinet: "cabinet", chart: "desk", list: "desk" };

/** Every section's screen and its category. */
const SCREENS = {
  "terminal/swap/SwapScreen.tsx": "form",
  "terminal/launch/LaunchScreen.tsx": "studio",
  "terminal/earn/EarnScreen.tsx": "list",
  "terminal/agents/AgentsScreen.tsx": "studio",
  "terminal/agents/scout/ScoutScreen.tsx": "studio",
  "terminal/agents/TraderScreen.tsx": "chart",
  "terminal/agents/futures/FuturesAgentScreen.tsx": "studio",
  "terminal/agents/watch/WatchScreen.tsx": "cabinet",
  "terminal/bots/BotsScreen.tsx": "chart",
  "terminal/bots/GridScreen.tsx": "chart",
  "terminal/portfolio/PortfolioScreen.tsx": "cabinet",
  "terminal/money/MoneyScreen.tsx": "studio",
  "terminal/rewards/RewardsScreen.tsx": "cabinet",
  "terminal/leagues/LeaguesScreen.tsx": "cabinet",
  "terminal/portfolio/private/ClaimScreen.tsx": "form",
  "terminal/portfolio/private/WalletCheckScreen.tsx": "form",
  "terminal/money/private/PayScreen.tsx": "form",
  "terminal/money/private/ReceiptScreen.tsx": "form",
  "terminal/market/MarketScreen.tsx": "list",
  "terminal/stocks/shelf/StocksScreen.tsx": "list",
  "terminal/predict/PredictScreen.tsx": "list",
  "terminal/predict/MarketScreen.tsx": "list",
  "terminal/predict/MineScreen.tsx": "cabinet",
  "terminal/predict/create/CreateScreen.tsx": "studio",
  "terminal/coin/CoinScreen.tsx": "chart",
  "terminal/futures/FuturesScreen.tsx": "chart",
  "terminal/futures/today/TodayScreen.tsx": "list",
  "terminal/futures/screener/ScreenerScreen.tsx": "list",
  "terminal/futures/journal/JournalScreen.tsx": "cabinet",
  "terminal/pool/ProScreen.tsx": "list",
  "terminal/pool/PoolScreen.tsx": "chart",
  "terminal/pool/create/CreatePoolScreen.tsx": "form",
  "terminal/watch/WatchScreen.tsx": "cabinet",
  "terminal/watch/WalletScreen.tsx": "cabinet",
  "terminal/agents/drive/PulseScreen.tsx": "form",
  "terminal/agents/drive/XScreen.tsx": "cabinet",
  "terminal/predict/pari/PariListScreen.tsx": "list",
  "terminal/predict/pari/PariScreen.tsx": "list",
  "terminal/predict/pari/NewPariScreen.tsx": "cabinet",
  "terminal/predict/calls/CallsScreen.tsx": "list",
};

const NOT_YET = new Set([]);

/** A screen's code without its comments: a word in a comment mounts nothing. */
const code = (path) => read(path).replace(/\/\*[\s\S]*?\*\/|\{\/\*[\s\S]*?\*\/\}|(^|[^:])\/\/.*$/gm, "$1");

test("every section's screen mounts the page of its kind; action, studio and cabinet pages carry PageHead and ActionBody", () => {
  const wrong = [];
  for (const [path, category] of Object.entries(SCREENS)) {
    const kind = KIND_OF[category];
    if (!kind) {
      wrong.push(`${path}: no category «${category}» — a form, a studio, a cabinet, a chart or a list`);
      continue;
    }
    const source = code(path);
    const mounted = /<Page[\s>]/.test(source);
    if (NOT_YET.has(path)) {
      if (mounted) wrong.push(`${path}: on the template now — take it off NOT_YET`);
      continue;
    }
    if (!mounted) {
      wrong.push(`${path}: mounts no <Page>`);
      continue;
    }
    const pages = [...source.matchAll(/<Page(\s[^>]*)?>/g)].map((m) => m[1] ?? "");
    if (pages.length !== 1) wrong.push(`${path}: ${pages.length} pages — a screen is one page`);
    for (const props of pages) {
      if (/\bkind=\{/.test(props)) wrong.push(`${path}: the page's kind is said in words — kind="desk", kind="studio", kind="cabinet" or none`);
      const said = props.match(/\bkind="(desk|studio|cabinet)"/)?.[1] ?? "action";
      if (said !== kind) wrong.push(`${path}: a «${said}» page, the template says «${kind}»`);
    }
    if (kind === "action" || kind === "studio" || kind === "cabinet") {
      if (!/<PageHead[\s>]/.test(source)) wrong.push(`${path}: its page has no <PageHead>`);
      if (!/<ActionBody[\s>]/.test(source)) wrong.push(`${path}: its page lays nothing in <ActionBody>`);
    }
    if (/\b\w+\.stage\b/.test(source)) wrong.push(`${path}: draws a stage of its own inside the page`);
  }
  assert.deepEqual(wrong, []);
});

test("each archetype centers in its own zone under a motionless section subbar", () => {
  const kit = read("terminal/ui/ui.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(kit, /\.page > \.pageHead \{\s*width: 100%;\s*max-width: var\(--zone-desk\);\s*margin-inline: auto;/, "motionless section subbar across multi-tab sections");
  assert.match(kit, /\.page\[data-page='desk'\] > :not\(\.pageHead\) \{\s*width: 100%;\s*max-width: var\(--zone-desk\);\s*margin-inline: auto;\s*\}/, "Type A: full trading desk up to --zone-desk");
  assert.match(kit, /\.page\[data-page='desk'\]\[data-grid\] > :not\(\.pageHead\) \{\s*max-width: var\(--zone-grid\);\s*\}/, "Type D: wide data catalogue / navigator up to --zone-grid");
  assert.match(kit, /\.page:is\(\[data-page='studio'\], \[data-page='cabinet'\], \[data-zone\]\) > :not\(\.pageHead\) \{\s*width: 100%;\s*max-width: var\(--zone-studio\);\s*margin-inline: auto;\s*\}/, "Type C: 2-column Studio & Cabinet centered at --zone-studio");
  assert.match(kit, /\.page\[data-page='action'\] > :not\(\.pageHead\) \{\s*width: 100%;\s*max-width: var\(--page-compact\);\s*margin-inline: auto;\s*\}/, "Type B: compact action column centered at --page-compact");
  const zoned = Object.keys(SCREENS).filter((path) => /<Page[^>]*\bzone\b/.test(code(path)));
  assert.deepEqual(zoned.sort(), ["terminal/predict/MarketScreen.tsx", "terminal/predict/pari/PariScreen.tsx"], "standalone ticketed pages use zone");
  assert.match(kit, /@media \(min-width: 768px\) and \(max-width: 1023px\) \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);\s*align-content: start;/, "portrait tablet collapses cleanly to a single column");
  assert.match(kit, /\.page \{\s*flex: 1 0 auto;\s*\}/, "the page takes the working area's height");
  assert.doesNotMatch(kit, /data-head/, "no head of a desk: every page's head stands on one motionless subbar line");
  const page = code("terminal/ui/Page.tsx");
  assert.doesNotMatch(page, /data-head|\bhead\?:/, "the page takes no «head» of another kind");
  const said = Object.keys(SCREENS).filter((path) => /<Page[^>]*\bhead=/.test(code(path)));
  assert.deepEqual(said, [], "no screen says where its head stands");
});

test("studio, cabinet, action and desk columns keep their exact proportions and natural heights", () => {
  const kit = read("terminal/ui/ui.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const body = kit.match(/(^|\n)\.actionBody \{([^}]*)\}/)?.[2] ?? "";
  assert.match(body, /grid-template-columns: minmax\(0, 1fr\) var\(--page-side\);/, "a cabinet's and a desk's main column takes all the side column leaves");
  assert.match(kit, /\.page\[data-page='studio'\] > \.actionBody\[data-side\],[\s\S]*?\.actionBody\[data-studio\]\[data-side\] \{\s*grid-template-columns: minmax\(420px, var\(--page-main\)\) minmax\(0, 1fr\);\s*\}/, "a studio's form column keeps --page-main on the left and gives the rest to live preview/state on the right");
  assert.match(kit, /(^|\n)\.actionBody:not\(\[data-side\]\),[\s\S]*?\{\s*grid-template-columns: minmax\(0, 1fr\);\s*\}/, "without a side column the main one runs the whole width");
  assert.match(kit, /\.page\[data-page='action'\] > \.actionBody,\s*\.page\[data-page='action'\] > \* > \.actionBody \{\s*display: flex;\s*flex-direction: column;/, "a compact action page stacks its card and compact pair/activity strip cleanly");
  assert.doesNotMatch(kit, /> :last-child \{\s*flex-grow: 1;/, "no panel grows to the bottom because it is the last");
  assert.doesNotMatch(kit, /\.actionBody[^{]*\{[^}]*justify-content:\s*center/, "never a body floating in the middle of the window's height");
  for (const path of ["terminal/swap/swap.module.css", "terminal/swap/bridge.module.css", "terminal/money/money.module.css"]) {
    const sheet = read(path).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(sheet, /\.(card\.card|formPanel|form) \{[^}]*justify-content: center/, `${path}: a form's fields never float in the middle of a stretched card`);
  }
});

/** The files a screen draws: its own, and the terminal's files it imports — by `@/terminal/…`, `./` or `../` — as deep as they go. */
function drawn(path, seen = new Set()) {
  if (seen.has(path)) return seen;
  seen.add(path);
  const source = code(path);
  const dir = posix.dirname(path);
  for (const [, spec] of source.matchAll(/(?:from\s+|import\()\s*['"]([^'"]+)['"]/g)) {
    const base = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? posix.normalize(posix.join(dir, spec)) : null;
    if (!base || !base.startsWith("terminal/")) continue;
    const file = [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`].find((one) => /\.(tsx?)$/.test(one) && existsSync(join(REPO, one)));
    if (file && !file.startsWith("terminal/ui/")) drawn(file, seen);
  }
  return seen;
}

test("a screen that draws the price chart is a terminal with a chart — a desk; a form or studio never draws it", () => {
  const wrong = [];
  for (const [path, category] of Object.entries(SCREENS)) {
    const charts = [...drawn(path)].some((file) => file === "terminal/coin/CoinChart.tsx" || file === "terminal/futures/FuturesChart.tsx");
    if (charts && category !== "chart") wrong.push(`${path}: draws the price chart in a «${category}» — a chart's screen is a desk`);
    if (!charts && category === "chart") wrong.push(`${path}: a «chart» screen with no chart`);
  }
  assert.deepEqual(wrong, []);
});

test("each bot's page is its category's: every bot of a coin a desk with its chart — the grid's own, the others the section's; the pool keeper a studio on that desk", async () => {
  const { BOT_PAGE } = await import("../bots/kinds.ts");
  const frame = read("app/(terminal)/bots/grid/page.tsx");
  assert.match(frame, /<GridScreen \/>/, "the grid's address draws the grid's desk");
  for (const [bot, category] of Object.entries(BOT_PAGE)) {
    const page = read(`app/(terminal)/bots/${bot}/page.tsx`);
    assert.equal(category, bot === "keeper" || bot === "funding" ? "list" : "chart", `${bot}: every coin bot stands on the chart; keeper and funding are studio desks`);
    assert.equal(KIND_OF[category], "desk", `${bot}: on the section's desk`);
    const screen = bot === "grid" ? "GridScreen" : "BotsScreen";
    assert.match(page, new RegExp(`<${screen}[\\s/>]`), `${bot}: a «${category}» bot is drawn by ${screen}`);
  }
  assert.doesNotMatch(code("terminal/bots/Keeper.tsx"), /BotChart|CoinChart/, "the keeper's studio draws no price chart of its own");
  assert.doesNotMatch(code("terminal/bots/funding/FundingBot.tsx"), /BotChart|CoinChart/, "the funding studio draws no coin price chart of its own");
});

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

test("every page of the terminal's frame draws one of the section screens", () => {
  const frame = join(REPO, "app/(terminal)");
  const pages = walk(frame).filter((path) => /[\\/]page\.tsx$/.test(path) && !/[\\/]terminal[\\/]kit[\\/]/.test(path));
  assert.ok(pages.length >= 8, "the frame's pages are read");
  const wrong = [];
  for (const path of pages) {
    const source = readFileSync(path, "utf8");
    const screens = [...source.matchAll(/from "@\/(terminal\/[^"]+)"/g)].map((m) => `${m[1]}.tsx`).filter((file) => /Screen\.tsx$/.test(file));
    if (!screens.length || screens.some((file) => !(file in SCREENS))) wrong.push(`${relative(REPO, path)}: draws ${screens.join(", ") || "no section screen"} — name it in SCREENS`);
  }
  assert.deepEqual(wrong, []);
});

test("the columns' and zones' measures are the kit's alone", () => {
  const root = read("terminal/styles/terminal.module.css");
  const px = (name) => Number(root.match(new RegExp(`--${name}: (\\d+)px;`))?.[1]);
  assert.equal(px("rail"), 0, "no desktop left sidebar: navigation lives in the top bar (decision 05.12)");
  assert.equal(px("top"), 64, "64 px exchange top bar");
  assert.equal(px("page-compact"), 500, "Type B compact action column (Swap / Bridge): 500 px");
  assert.equal(px("page-main"), 500, "Type C studio action column: 500 px");
  assert.equal(px("page-side"), 380, "cabinet & ticketed desk side column: 380 px");
  assert.equal(px("zone-studio"), 1320, "Type C 2-column Studio centered zone: 1320 px");
  assert.equal(px("zone-cabinet"), 1320, "Type C 2-column Cabinet centered zone: 1320 px");
  assert.equal(px("zone-grid"), 1760, "Type D catalogue / navigator centered zone: 1760 px");
  assert.equal(px("zone-desk"), 3120, "Type A ultrawide trading desk centered cap: 3120 px");
  assert.ok(px("fill-min") > 0, "a list keeps a least height on a low window");
  assert.doesNotMatch(root, /--page(-wide)?:/, "no legacy --page-wide variable");

  const sheets = walk(join(REPO, "terminal"))
    .filter((path) => path.endsWith(".css") && !/[\\/]terminal[\\/](ui|styles)[\\/]/.test(path))
    .filter((path) => /var\(--page(-compact|-main|-side|-wide)?\)/.test(readFileSync(path, "utf8")))
    .map((path) => relative(REPO, path).split("\\").join("/"));
  assert.deepEqual(sheets, [], "a screen takes the page's measures through the kit's parts, never by name");
});

const PAGE_SIZE = {};

test("a screen's sheet writes no width, place or height of a page of its own", () => {
  const counted = {};
  const screens = walk(join(REPO, "terminal")).filter((path) => path.endsWith(".css") && !/[\\/]terminal[\\/](ui|styles|shell)[\\/]/.test(path));
  for (const path of screens) {
    const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const name = relative(REPO, path).split("\\").join("/");
    for (const [, body] of css.matchAll(/[^{}]+\{([^{}]*)\}/g)) {
      if (/(?:^|;)\s*position\s*:\s*(fixed|absolute)/.test(body)) continue;
      for (const [, prop, value] of body.matchAll(/(?:^|;)\s*([a-z-]+)\s*:\s*([^;]+)/g)) {
        const lengths = [...value.matchAll(/(\d*\.?\d+)(px|rem)\b/g)].map((m) => Number(m[1]) * (m[2] === "rem" ? 16 : 1));
        const wide = /^(max-|min-)?width$/.test(prop) && (lengths.some((px) => px >= 640) || /\d+s?vw\b/.test(value));
        const tall = /^(min-)?height$/.test(prop) && /\d+d?vh\b/.test(value);
        if (wide || tall) counted[name] = (counted[name] ?? 0) + 1;
      }
    }
  }
  const wrong = [];
  for (const [path, n] of Object.entries(counted)) {
    const allowed = PAGE_SIZE[path];
    if (allowed === undefined) wrong.push(`${path}: ${n} page size(s) of its own — the page is the kit's (Page, ActionBody)`);
    else if (n > allowed) wrong.push(`${path}: ${n}, the list allows ${allowed}`);
    else if (n < allowed) wrong.push(`${path}: down to ${n} — lower its count here`);
  }
  for (const path of Object.keys(PAGE_SIZE)) if (!counted[path]) wrong.push(`${path}: none now — take it off the list`);
  assert.deepEqual(wrong, []);
});

test("a desk's body with a side column gives the main column the rest of the width; the list of predictions has none", () => {
  const kit = read("terminal/ui/ui.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(kit.match(/(^|\n)\.actionBody \{([^}]*)\}/)?.[2] ?? "", /grid-template-columns: minmax\(0, 1fr\) var\(--page-side\);/, "the main column takes all the side column leaves");
  assert.match(kit, /\.page\[data-page='desk'\] > \.actionBody\[data-side\] > \.actionSide \{\s*position: sticky;\s*top: calc\(var\(--top\) \+ 16px\);\s*\}/, "the ticket stays in view under the header");
  const list = code("terminal/predict/PredictScreen.tsx");
  assert.doesNotMatch(list, /<ActionBody|BuyTicket/, "no ticket and no side column beside the list of markets");
  const sheet = read("terminal/predict/predict.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(sheet, /\.cards \{\s*display: grid;\s*grid-template-columns: repeat\(auto-fill, minmax\(300px, 1fr\)\);/, "the cards take as many columns as the width holds, never a fixed two");
  assert.match(code("terminal/predict/MarketScreen.tsx"), /<Page kind="desk"[^>]*>[\s\S]*<SplitDesk[\s\S]*ticket=\{ticket\}/, "a market's page: a configurable desk with its ticket in the side column");
  assert.match(code("terminal/predict/calls/CallsScreen.tsx"), /<Page kind="desk"[^>]*>[\s\S]*<SplitDesk[\s\S]*ticket=\{ticket\}/, "a call's page: a configurable desk with its ticket in the side column");
});
