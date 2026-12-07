// The agent's call's share card drawn here, as the site draws it (next/og), into PNGs for the eyes and a PR: stakes
// taken, trading, the agent hit, the agent missed, cancelled, and a call the reads do not know (the section's card). The
// calls are examples in the reads' own shape (`lib/predictions/calls/view.ts`); nothing is read from a network but the
// cards' faces (Google Fonts).
//   node --import ./scripts/terminal/tsx-hooks.mjs terminal/predict/calls/card-render.mjs [outDir]
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-525");
mkdirSync(out, { recursive: true });

const { callOpenGraph } = await import("./card.server.tsx");

const now = Math.floor(Date.now() / 1000);
const at = Math.floor(now / 86_400) * 86_400 + 22 * 3600;
const usdc = (n) => String(Math.round(n * 1_000_000));
const call = (over) => ({
  n: 42,
  title: { en: "SOL above $140 at 22:00 UTC?", uk: "SOL вище 140 $ о 22:00 UTC?" },
  why: { en: "", uk: "" },
  asset: "SOL",
  kind: "price_above",
  threshold: "140",
  at,
  chanceBps: 6200,
  vault: "Vau1t1111111111111111111111111111111111111",
  state: "collecting",
  commitEndTs: now + 3 * 3600,
  marketEndTs: at - 1_800,
  fund: { yes: usdc(6.2), no: usdc(3.8) },
  totals: { yes: usdc(186.2), no: usdc(63.8) },
  outcome: "pending",
  hit: null,
  decided: null,
  openSignature: null,
  resultSignature: null,
  ...over,
});
const score = { calls: 31, decided: 30, hits: 17, misses: 9, voided: 4, brier: 0.19, fund: { staked: usdc(260), back: usdc(271.4), pnl: usdc(11.4), settled: 30 } };

const cards = {
  collect: call({}),
  "collect-first": call({ totals: { yes: usdc(6.2), no: usdc(3.8) }, chanceBps: 4200, title: { en: "SOL above $145 at 22:00 UTC?", uk: "" } }),
  live: call({ state: "live" }),
  hit: call({ state: "settled", outcome: "yes", hit: true, decided: { price: "141.37", check: "141.31", reason: null } }),
  miss: call({ state: "settled", outcome: "no", hit: false, decided: { price: "137.12", check: "137.20", reason: null } }),
  void: call({ state: "voided", outcome: "void" }),
};
for (const [name, view] of Object.entries(cards)) {
  const response = await callOpenGraph(view, name === "collect-first" ? null : score);
  writeFileSync(path.join(out, `calls-card-${name}.png`), Buffer.from(await response.arrayBuffer()));
}
const unknown = await callOpenGraph(null, null);
writeFileSync(path.join(out, "calls-card-unknown.png"), Buffer.from(await unknown.arrayBuffer()));
console.log(`cards → ${out}`);
