import assert from "node:assert/strict";
import test from "node:test";

import { liveSessionOf } from "./session.ts";

test("liveSessionOf keeps active session untouched while nextChangeAt is in the future", () => {
  const session = {
    period: "closed",
    exchangeOpen: false,
    nextChangeAt: "2026-11-30T14:30:00.000Z",
    exchange: { mic: "XNAS", name: "Nasdaq", timezone: "America/New_York" },
    source: "issuer",
  };
  const before = liveSessionOf(session, Date.parse("2026-11-30T14:29:59.000Z"));
  assert.deepEqual(before, session);
});

test("liveSessionOf invalidates stale open/closed snapshot once nextChangeAt passes", () => {
  const staleClosed = {
    period: "closed",
    exchangeOpen: false,
    nextChangeAt: "2026-11-30T14:30:00.000Z",
    exchange: { mic: "XNAS", name: "Nasdaq", timezone: "America/New_York" },
    source: "issuer",
  };
  const afterOpen = liveSessionOf(staleClosed, Date.parse("2026-11-30T14:30:00.000Z"));
  assert.equal(afterOpen.period, "unknown");
  assert.equal(afterOpen.exchangeOpen, null);
  assert.equal(afterOpen.nextChangeAt, null);
  assert.deepEqual(afterOpen.exchange, staleClosed.exchange);
});

test("liveSessionOf leaves sessions without nextChangeAt unchanged and clears malformed timestamps", () => {
  const noNext = { period: "market", exchangeOpen: true, nextChangeAt: null, exchange: null, source: "issuer" };
  assert.deepEqual(liveSessionOf(noNext, Date.parse("2026-11-30T16:00:00.000Z")), noNext);

  const badDate = { period: "closed", exchangeOpen: false, nextChangeAt: "not-a-date", exchange: null, source: "issuer" };
  assert.equal(liveSessionOf(badDate, Date.parse("2026-11-30T16:00:00.000Z")).nextChangeAt, null);
});
