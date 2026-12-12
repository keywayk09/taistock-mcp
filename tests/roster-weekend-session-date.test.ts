import assert from "node:assert/strict";
import test from "node:test";
import { taipeiRosterSnapshotDate, taipeiSnapshotDate } from "../src/v6/market-snapshot-date.ts";
import { createPublishedRosterHealthReader } from "../src/v6/published-roster-health.ts";

const instant = (value:string) => Date.parse(value);

test("weekend roster lookups use the previous weekday without changing the requested date", () => {
  const saturday = instant("2026-12-12T00:30:00+08:00");
  const sunday = instant("2026-12-13T00:30:00+08:00");
  assert.equal(taipeiSnapshotDate(saturday), "2026-12-12");
  assert.equal(taipeiRosterSnapshotDate(saturday), "2026-12-11");
  assert.equal(taipeiSnapshotDate(sunday), "2026-12-13");
  assert.equal(taipeiRosterSnapshotDate(sunday), "2026-12-11");
});

test("weekday roster lookups remain exact-date and do not use stale fallback", () => {
  for (const day of ["2026-12-11", "2026-12-14"]) {
    const now = instant(day + "T09:00:00+08:00");
    assert.equal(taipeiRosterSnapshotDate(now), day);
  }
});

test("weekend date arithmetic crosses month and year boundaries deterministically", () => {
  assert.equal(taipeiRosterSnapshotDate(instant("2027-01-02T12:00:00+08:00")), "2027-01-01");
});

test("weekend health reader requests prior weekday receipts and remains identity-only", async () => {
  const now = instant("2026-12-13T00:30:00+08:00");
  const calls:string[] = [];
  const read = createPublishedRosterHealthReader(async (market, date) => {
    calls.push(market + ":" + date);
    const rows = Array.from({ length: market === "tse" ? 1088 : 900 }, (_, i) => ({ symbol: String(i) }));
    return { market, publication_date: date, rows, source: "VERIFIED_RELAY" as const };
  }, () => now);
  const result = await read();
  const repeated = await read();
  assert.equal(result.date, "2026-12-11");
  assert.equal(result.requested_date, "2026-12-13");
  assert.equal(result.date_rule, "PREVIOUS_WEEKDAY_ON_WEEKEND");
  assert.equal(result.status, "READY");
  assert.deepEqual(calls, ["tse:2026-12-11", "otc:2026-12-11"]);
  assert.equal(result.decision_eligible, false);
  assert.equal(result.price_eligible, false);
  assert.equal(repeated.date_rule, "PREVIOUS_WEEKDAY_ON_WEEKEND");
  assert.equal(repeated.markets[0].cache_status, "REUSED");
  assert.equal(repeated.markets[1].cache_status, "REUSED");
  assert.deepEqual(calls, ["tse:2026-12-11", "otc:2026-12-11"]);
});
