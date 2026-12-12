import assert from "node:assert/strict";
import test from "node:test";
import { taipeiRosterSnapshotDate, taipeiSnapshotDate } from "../src/v6/market-snapshot-date.ts";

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
