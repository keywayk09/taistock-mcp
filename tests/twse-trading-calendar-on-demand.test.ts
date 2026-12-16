import assert from "node:assert/strict";
import {
  resetTwseTradingCalendarCacheForTests,
  resolveTwseTradingWindowStart,
} from "../src/v6/twse-trading-calendar-on-demand.ts";
import { resolveLatestTwseTradingDate } from "../src/v6/twse-trading-calendar-on-demand.ts";

function calendarPayload(year: number) {
  const rows: string[][] = [];
  if (year === 2026) {
    rows.push(
      ["2026-01-01", "中華民國開國紀念日", "依規定放假1日。"],
      ["2026-01-02", "國曆新年開始交易日", "國曆新年開始交易。"],
      ["2026-02-11", "農曆春節前最後交易日", "農曆春節前最後交易。"],
      ["2026-02-12", "市場無交易，僅辦理結算交割作業", ""],
      ["2026-02-13", "市場無交易，僅辦理結算交割作業", ""],
      ["2026-02-16", "農曆除夕及春節", "休市"],
      ["2026-02-17", "農曆除夕及春節", "休市"],
      ["2026-02-18", "農曆除夕及春節", "休市"],
      ["2026-02-19", "農曆除夕及春節", "休市"],
      ["2026-02-20", "農曆除夕及春節", "休市"],
      ["2026-02-23", "農曆春節後開始交易日", "農曆春節後開始交易。"],
      ["2026-06-19", "端午節", "依規定放假1日。"],
    );
  } else if (year === 2025) {
    rows.push(["2025-12-25", "行憲紀念日", "依規定放假1日。"]);
  }
  return { stat: "ok", queryYear: year, data: rows };
}

let calendarFetchCount = 0;
const calendarFetcher: typeof fetch = async (input) => {
  calendarFetchCount += 1;
  const url = new URL(String(input));
  const rocYear = Number(url.searchParams.get("queryYear"));
  const year = rocYear + 1911;
  return new Response(JSON.stringify(calendarPayload(year)), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
};

resetTwseTradingCalendarCacheForTests();
const weekendDate = await resolveLatestTwseTradingDate({ as_of: "2026-12-12", fetcher: calendarFetcher });
assert.equal(weekendDate.trading_date, "2026-12-11");
assert.equal(weekendDate.date_resolution, "PREVIOUS_OFFICIAL_TRADING_DAY");
assert.equal(weekendDate.guessed_calendar_day_substitution, false);
assert.equal(weekendDate.calendar_sources[0].mode, "LIVE_OFFICIAL");
calendarFetchCount = 0;

resetTwseTradingCalendarCacheForTests();
for (const [days, expected] of [
  [1, "2026-09-03"],
  [5, "2026-08-28"],
  [10, "2026-08-21"],
  [20, "2026-08-07"],
  [60, "2026-06-11"],
] as const) {
  const result = await resolveTwseTradingWindowStart({
    as_of: "2026-09-03",
    trading_days: days,
    fetcher: calendarFetcher,
  });
  assert.equal(result.start_date, expected, `${days}D trading-window start`);
  assert.equal(result.end_date, "2026-09-03");
  assert.equal(result.previous_day_substitution, false);
  assert.deepEqual(result.calendar_years, [2026]);
}
assert.equal(calendarFetchCount, 1, "one official yearly calendar should be cached inside the isolate");

await assert.rejects(
  resolveTwseTradingWindowStart({
    as_of: "2026-06-19",
    trading_days: 5,
    fetcher: calendarFetcher,
  }),
  /requested_as_of_not_trading_day:2026-06-19/,
);

resetTwseTradingCalendarCacheForTests();
const crossYear = await resolveTwseTradingWindowStart({
  as_of: "2026-01-05",
  trading_days: 8,
  fetcher: calendarFetcher,
});
assert.deepEqual(crossYear.calendar_years, [2025, 2026]);
assert.ok(crossYear.start_date < "2026-01-01");

// A newer default year must not be accepted for an older requested year.
resetTwseTradingCalendarCacheForTests();
const attempted: string[] = [];
const rolloverFetcher: typeof fetch = async (input) => {
  const yearParam = new URL(String(input)).searchParams.get("queryYear")!;
  attempted.push(yearParam);
  return new Response(JSON.stringify(yearParam === "115" ? {stat: "ok", queryYear: 2027, data: [["2027-01-01", "holiday"]]} : calendarPayload(2026)));
};
const recovered = await resolveTwseTradingWindowStart({as_of: "2026-12-09", trading_days: 5, fetcher: rolloverFetcher});
assert.equal(recovered.start_date, "2026-12-03");
assert.equal(recovered.end_date, "2026-12-09");
assert.deepEqual(attempted, ["115", "2026"]);
await resolveTwseTradingWindowStart({as_of: "2026-12-09", trading_days: 1, fetcher: rolloverFetcher});
assert.equal(attempted.length, 2, "recovered calendar must be cached");
resetTwseTradingCalendarCacheForTests();
let badCalls = 0;
const badFetcher: typeof fetch = async () => { badCalls++; return new Response(JSON.stringify({stat: "ok", queryYear: 2027, data: [["2027-01-01", "holiday"]]})); };
await assert.rejects(resolveTwseTradingWindowStart({as_of: "2025-12-09", trading_days: 1, fetcher: badFetcher}), /twse_calendar_all_routes_failed:.*year_mismatch/);
assert.equal(badCalls, 2, "bounded attempts; no guessed calendar");
resetTwseTradingCalendarCacheForTests();
await assert.rejects(resolveTwseTradingWindowStart({as_of: "2025-12-09", trading_days: 1, fetcher: async () => new Response(JSON.stringify({stat: "ok", queryYear: 2025, data: [["2027-01-01", "holiday"]]}))}), /row_date_mismatch/);
resetTwseTradingCalendarCacheForTests();
let offlineCalls = 0;
const offlineFetcher: typeof fetch = async () => { offlineCalls++; throw new Error("provider offline"); };
const offline = await resolveTwseTradingWindowStart({as_of: "2026-12-09", trading_days: 5, fetcher: offlineFetcher});
assert.equal(offline.start_date, "2026-12-03");
assert.equal(offline.calendar_sources[0].mode, "PUBLISHED_SCHEDULE_SNAPSHOT");
for (const day of ["2026-02-12","2026-02-20","2026-09-25","2026-09-28","2026-10-26","2026-12-25"]) {
  await assert.rejects(resolveTwseTradingWindowStart({as_of: day, trading_days: 1, fetcher: offlineFetcher}), /requested_as_of_not_trading_day/);
}
assert.equal(offlineCalls, 2, "offline published snapshot cached, no repeated network retry");
const across = await resolveTwseTradingWindowStart({as_of: "2027-01-04", trading_days: 3, fetcher: offlineFetcher});
assert.equal(across.start_date, "2026-12-30");
assert.equal(across.end_date, "2027-01-04");
assert.deepEqual(across.calendar_sources.map(x => x.year).sort(), [2026,2027]);
assert.equal(offlineCalls, 4);
await assert.rejects(resolveTwseTradingWindowStart({as_of: "2027-12-31", trading_days: 1, fetcher: offlineFetcher}), /requested_as_of_not_trading_day/);
console.log("TWSE published-schedule snapshot offline and year rollover: PASS");
console.log("TWSE calendar year rollover recovery, cache and strict failure: PASS");
console.log("TWSE exact trading-calendar window tests passed");
