// A bet's share card drawn here, as the site draws it (next/og), into PNGs for the eyes and a PR: a price bet
// taking stakes, an own event with stakes on one side, a market trading, a result, a voided bet, and a bet the engine
// does not know (the section's card). The bets are examples in the engine's read shape; nothing is read from a network
// but the cards' faces (Google Fonts).
//   node --import ./scripts/terminal/tsx-hooks.mjs terminal/predict/pari/card-render.mjs [outDir]
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "docs/shots/city-523");
mkdirSync(out, { recursive: true });

const { pariOpenGraph } = await import("../../share/pari.server.tsx");

const OWNER = "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N";
const USDC = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 };
const now = Math.floor(Date.now() / 1000);
const minute = (s) => s - (s % 60);
const rule = (asset, kind, threshold, at) => ({ v: 1, kind, asset, market: `${asset}-PERP`, threshold, source: "phoenix_mark", pick: "close_at", at, bar_s: 60, check: { source: "coingecko", same_side: true, max_gap_bps: 200 }, no_result: "void" });
const bet = (over) => ({
  vault: "BetVau1tAddress1111111111111111111111111111",
  vaultId: "1",
  name: "",
  authority: OWNER,
  resolver: OWNER,
  judge: "creator",
  collateral: USDC,
  commitEnd: now + 3 * 3600,
  marketEnd: now + 2 * 86_400,
  voidAt: now + 4 * 86_400,
  yesTotal: "0",
  noTotal: "0",
  commitCount: 0,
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
});
const at = minute(now + 2 * 86_400);

const cards = {
  "price-collect": bet({ name: "SOL>250", judge: "ryntra", rule: rule("SOL", "price_above", "250", at), decidesAt: at, yesTotal: "184000000", noTotal: "96500000", commitCount: 7 }),
  "event-one-sided": bet({ name: "Will it snow in Kyiv on Sunday?", yesTotal: "40000000", commitCount: 1 }),
  "event-live": bet({ name: "Will the next Solana epoch end before Friday 12:00 UTC?", state: "live", market: "7dzP3oEEPtfDNhpKBhKLuJ3GQ1u3WmVG9u418sc7feho", yesTotal: "62000000", noTotal: "38000000", commitCount: 9, chanceBps: 6200 }),
  "price-result": bet({ name: "JUP<0.9", judge: "ryntra", rule: rule("JUP", "price_below", "0.9", at), decidesAt: at, state: "resolved", winning: "no", yesTotal: "120000000", noTotal: "45000000", commitCount: 6 }),
  "event-voided": bet({ name: "Rain in Lisbon on Sunday?", state: "voided", yesTotal: "15000000", noTotal: "15000000", commitCount: 2 }),
};

for (const [name, view] of Object.entries(cards)) {
  const response = await pariOpenGraph(view);
  writeFileSync(path.join(out, `card-${name}.png`), Buffer.from(await response.arrayBuffer()));
  console.log(name, response.headers.get("cache-control"));
}
const unknown = await pariOpenGraph(null);
writeFileSync(path.join(out, "card-unknown.png"), Buffer.from(await unknown.arrayBuffer()));
console.log("unknown", unknown.headers.get("cache-control"));
