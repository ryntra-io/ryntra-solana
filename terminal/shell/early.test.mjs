import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { AGENT_EARLY, coinEarly, EARLY_FRESH_MS, EARN_EARLY, earlyAddress, earlyScript, futuresEarly, LAUNCH_EARLY, marketEarly, PREDICT_EARLY } from "./early.ts";

const SOL = "So11111111111111111111111111111111111111112";
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** The page's lines run in a sandbox with a counting `fetch`: what the network was asked and what the screen gets. */
function page(urls, { failing = [] } = {}) {
  const asked = [];
  const answer = (url) => ({ ok: !failing.includes(url), url });
  const window = {};
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    asked.push([url, init?.method ?? "GET"]);
    return Promise.resolve(answer(url));
  };
  const sandbox = { window, location: { origin: "https://ryntra.io" }, URL, Date, String, Promise, JSON };
  sandbox.fetch = (...args) => window.fetch(...args);
  vm.runInNewContext(earlyScript(urls), sandbox);
  return { window, asked };
}

test("only the engine's own addresses, and none that could close the script", () => {
  assert.equal(earlyAddress("/api/spot/pulse?feed=new&mode=meme"), true);
  assert.equal(earlyAddress("https://evil.example/api/x"), false);
  assert.equal(earlyAddress("/api/x?a=</script>"), false);
  assert.equal(earlyAddress("/api/../secret"), false);
  assert.equal(earlyScript([]), "");
  assert.equal(earlyScript(["https://evil.example/x"]), "");
  assert.doesNotMatch(earlyScript(marketEarly("en")), /<\/script/i);
});

test("the page asks at once, and the screen's own read of the same address takes that answer instead of asking again", async () => {
  const { window, asked } = page(["/api/a", "/api/b"]);
  assert.deepEqual(asked.map(([url]) => url), ["/api/a", "/api/b"]);
  const first = await window.fetch("/api/a", { headers: { accept: "application/json" } });
  assert.equal(first.url, "/api/a");
  assert.equal(asked.length, 2, "no second request for /api/a");
  // A second read of the same address goes to the network, as before.
  await window.fetch("/api/a");
  assert.equal(asked.length, 3);
  // A full address of the same site is the same address.
  await window.fetch({ url: "https://ryntra.io/api/b", method: "GET" });
  assert.equal(asked.length, 3);
});

test("a write, another address or a failed early answer goes to the network as before", async () => {
  const { window, asked } = page(["/api/a", "/api/c"], { failing: ["/api/c"] });
  await window.fetch("/api/a", { method: "POST" });
  assert.deepEqual(asked.at(-1), ["/api/a", "POST"]);
  await window.fetch("/api/other");
  assert.deepEqual(asked.at(-1), ["/api/other", "GET"]);
  const again = await window.fetch("/api/c");
  assert.equal(again.url, "/api/c");
  assert.deepEqual(asked.at(-1), ["/api/c", "GET"], "the failed early read is asked again");
  assert.ok(EARLY_FRESH_MS >= 10_000);
});

test("each screen's early reads are the addresses its own reads ask for", () => {
  const pulse = read("../market/pulse-store.ts");
  assert.match(pulse, /`\/api\/spot\/pulse\?feed=\$\{column\}&mode=meme`/);
  assert.ok(marketEarly("en").includes("/api/spot/pulse?feed=soon&mode=meme"));
  assert.match(read("../market/depth.ts"), /`list=\$\{list\}&kind=\$\{kind\}&window=\$\{window\}`/);
  assert.ok(marketEarly("uk").includes("/api/changed?locale=uk"));
  assert.match(read("../agents/watch/ChangedStrip.tsx"), /new URLSearchParams\(\{ locale \}\)/);
  assert.ok(coinEarly(SOL).includes(`/api/spot/market?mint=${SOL}`));
  assert.match(read("../coin/useCoinMarket.ts"), /`\/api\/spot\/market\?mint=\$\{encodeURIComponent\(mint\)\}`/);
  assert.ok(futuresEarly("sol").includes("/api/solana/futures/book?symbol=SOL"));
  for (const list of [EARN_EARLY, PREDICT_EARLY, LAUNCH_EARLY, AGENT_EARLY]) for (const url of list) assert.equal(earlyAddress(url), true, url);
});

test("the screens' pages ask for their first reads", () => {
  for (const path of ["market/page.tsx", "coin/[mint]/page.tsx", "futures/[market]/page.tsx", "earn/page.tsx", "predictions/page.tsx", "launch/page.tsx", "agent/page.tsx"]) {
    assert.match(read(`../../app/(terminal)/${path}`), /<EarlyReads urls=\{/, path);
  }
});
