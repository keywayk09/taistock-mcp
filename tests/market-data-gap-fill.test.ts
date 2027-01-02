import assert from "node:assert/strict";
import {
  advanceGapFillState,
  decideGapFillTarget,
  gapFillDateDone,
  initialGapFillState,
  nextWeekdayAfter,
  previousWeekdayBefore,
} from "../src/v6/market-data-gap-fill.ts";

// Pointer froze 2026-08-20 (Thursday); gap starts next weekday 2026-08-21.
assert.equal(nextWeekdayAfter("2026-08-20"), "2026-08-21");
assert.equal(nextWeekdayAfter("2026-08-21"), "2026-08-24"); // skips weekend
assert.equal(previousWeekdayBefore("2027-01-03"), "2027-01-01"); // Sunday -> Friday
assert.equal(decideGapFillTarget({ cursorDate: "2026-08-20", anchorTradeDate: "2026-12-31" }), "2026-08-21");
assert.equal(decideGapFillTarget({ cursorDate: "2026-12-31", anchorTradeDate: "2026-12-31" }), null);
assert.equal(decideGapFillTarget({ cursorDate: "2026-12-30", anchorTradeDate: "2026-12-31" }), "2026-12-31");

// Weekday count 2026-08-21..2026-12-31 inclusive (holidays resolved at
// capture time as NO_TRADING_DAY, never fabricated).
let count = 0;
for (let d = "2026-08-20"; ;) {
  d = nextWeekdayAfter(d);
  if (d > "2026-12-31") break;
  count++;
}
assert.equal(count, 95);

assert.equal(gapFillDateDone({ publicationStatus: "PUBLISHED" }), true);
assert.equal(gapFillDateDone({ publicationStatus: "PUBLISH_NO_TRADING_DAY" }), true);
assert.equal(gapFillDateDone({ captureStatus: "NO_TRADING_DAY" }), true);
assert.equal(gapFillDateDone({ publicationStatus: "PUBLISH_PROGRESS", captureStatus: "COMPLETE" }), false);
assert.equal(gapFillDateDone({ publicationStatus: "PUBLISH_WAITING_CANONICAL" }), false);

const s0 = initialGapFillState("2026-08-20", new Date("2027-01-03T00:00:00Z"));
const s1 = advanceGapFillState(s0, "2026-08-21", "2026-08-21", new Date("2027-01-03T00:05:00Z"));
assert.equal(s1.cursor_date, "2026-08-21");
assert.equal(s1.processed_dates, 1);
assert.equal(advanceGapFillState(s1, "2026-08-21", "2026-08-21"), s1); // monotonic

console.log("PASS market-data gap-fill sequential cursor (95 weekdays 2026-08-21..12-31)");
