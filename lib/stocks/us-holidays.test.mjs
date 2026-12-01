import assert from "node:assert/strict";
import test from "node:test";

import { nyseRegularOpen } from "./us-holidays.ts";

test("nyseRegularOpen respects regular hours, weekends, US holidays, and 13:00 ET early closes", () => {
  // Regular Monday 2026-11-30 10:00 ET (15:00 UTC) -> open
  assert.equal(nyseRegularOpen(Date.parse("2026-11-30T15:00:00.000Z")), true);
  // Before open Monday 2026-11-30 09:29 ET (14:29 UTC) -> closed
  assert.equal(nyseRegularOpen(Date.parse("2026-11-30T14:29:00.000Z")), false);
  // At close Monday 2026-11-30 16:00 ET (21:00 UTC) -> closed
  assert.equal(nyseRegularOpen(Date.parse("2026-11-30T21:00:00.000Z")), false);
  // Saturday 2026-11-28 11:00 ET -> closed
  assert.equal(nyseRegularOpen(Date.parse("2026-11-28T16:00:00.000Z")), false);
  // Thanksgiving 2026-11-26 11:00 ET (16:00 UTC) -> full holiday, closed!
  assert.equal(nyseRegularOpen(Date.parse("2026-11-26T16:00:00.000Z")), false);
  // Christmas 2026-12-25 11:00 ET -> full holiday, closed!
  assert.equal(nyseRegularOpen(Date.parse("2026-12-25T16:00:00.000Z")), false);
  // Black Friday 2026-11-27 (early close 13:00 ET): 12:30 ET (17:30 UTC) open, 13:05 ET (18:05 UTC) closed!
  assert.equal(nyseRegularOpen(Date.parse("2026-11-27T17:30:00.000Z")), true);
  assert.equal(nyseRegularOpen(Date.parse("2026-11-27T18:05:00.000Z")), false);
  // Christmas Eve 2026-12-24 (early close 13:00 ET): 12:59 ET open, 13:00 ET closed!
  assert.equal(nyseRegularOpen(Date.parse("2026-12-24T17:59:00.000Z")), true);
  assert.equal(nyseRegularOpen(Date.parse("2026-12-24T18:00:00.000Z")), false);
});
