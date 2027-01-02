import assert from "node:assert/strict";
import { stableJson, type MemoryGitHubDataStore } from "../src/v6/github-data-store.ts";
import { marketReadPublishedPointerPath, marketReadPublishedShardPath } from "../src/v6/market-data-publish-fence.ts";
import {
  describeLegacyChipHistoryFreshness,
  readLegacyChipHistory,
} from "../src/v6/tw-market-chip-on-demand-facade.ts";

// Regression: GPT family entry reported historical chips UNAVAILABLE while
// latest (on-demand) chips were normal. Root cause: capture/publish stopped,
// pointer frozen at 2026-08-20, and the formal gateway fail-closes any
// as_of newer than the pointer. The facade must clamp to the pointer date,
// return the existing history, and label it STALE with the gap — never
// fabricate the missing period and never present it as a recent window.
const tradeDate = "2026-08-20";
const manifestSha = "a".repeat(64);
const generation = `${tradeDate}:${manifestSha}`;
const symbol = "2317";
const memory: MemoryGitHubDataStore = new Map();
const env = { __GITHUB_DATA_MEMORY: memory } as unknown as Env;
let seedNo = 0;
function seed(path: string, value: unknown) {
  memory.set(path, { sha: (++seedNo).toString(16).padStart(40, "0"), text: stableJson(value) });
}
seed(marketReadPublishedPointerPath(), {
  schema_version: "diamond-market-data-published-pointer/v1",
  trade_date: tradeDate,
  generation,
  source_manifest_sha: manifestSha,
  prefix_count: 70,
  published_at: "2026-08-21T07:55:10.000Z",
  previous_generation: null,
});
seed(marketReadPublishedShardPath(tradeDate, generation, "23"), {
  schema_version: "diamond-market-data-symbol-shard/v3",
  month: "2026-08",
  build_trade_date: tradeDate,
  generation,
  source_manifest_sha: manifestSha,
  audit_status: "PASS",
  symbols: {
    [symbol]: {
      institutional: [{
        trade_date: tradeDate, symbol, name: "鴻海", market: "listed",
        foreign_net_shares: 1_000_000, trust_net_shares: 0,
        dealer_net_shares: 0, total_net_shares: 1_000_000,
        source: "TWSE_T86", source_priority: "OFFICIAL",
      }],
      margin: [{
        trade_date: tradeDate, symbol, name: "鴻海", market: "listed",
        margin_previous_balance_lots: 10, margin_balance_lots: 12,
        margin_balance_change_lots: 2, short_previous_balance_lots: 3,
        short_balance_lots: 2, short_balance_change_lots: -1,
        source: "TWSE_MI_MARGN", source_priority: "OFFICIAL",
      }],
      securities_lending: [{
        trade_date: tradeDate, symbol, name: "鴻海", market: "listed",
        previous_balance_shares: 1000, borrowed_shares: 200,
        returned_shares: 50, balance_shares: 1150, close_price: 200,
        balance_value: 230000, source: "TWSE_TWT72U", source_priority: "OFFICIAL",
      }],
      sbl_short_sale: [{
        trade_date: tradeDate, symbol, name: "鴻海", market: "listed",
        previous_balance_shares: 400, sold_shares: 100, returned_shares: 20,
        adjustment_shares: 0, balance_shares: 480, available_shares: 2000,
        sold_volume_shares: 100, sold_amount: 20000,
        source: "TWSE_TWT93U", source_priority: "OFFICIAL",
      }],
    },
  },
  updated_at: "2026-08-21T07:55:10.000Z",
});

// Requested as_of (latest trading day) is newer than the frozen pointer.
const clamped = await readLegacyChipHistory(env, { symbol, as_of: "2026-12-31", calendar_days: 60 });
assert.equal(clamped.clamped_from_as_of, "2026-12-31");
assert.equal(clamped.published_trade_date, tradeDate);
assert.equal(clamped.record.ok, true, JSON.stringify(clamped.record, null, 2));
assert.equal(clamped.record.data_as_of, tradeDate);
assert.equal(clamped.record.layers.institutional.rows.length, 1);
assert.equal(clamped.record.layers.institutional.rows[0].trade_date, tradeDate);

const stale = describeLegacyChipHistoryFreshness("2026-12-31", clamped.record);
assert.equal(stale.history_freshness, "STALE");
assert.equal(stale.history_data_as_of, tradeDate);
assert.equal(stale.history_gap_calendar_days, 133);

// No as_of: archive reads at the pointer, still honestly STALE vs today.
const noAsOf = await readLegacyChipHistory(env, { symbol, calendar_days: 60 });
assert.equal(noAsOf.clamped_from_as_of, null);
assert.equal(noAsOf.record.ok, true);
assert.equal(describeLegacyChipHistoryFreshness("2027-01-03", noAsOf.record).history_gap_calendar_days, 136);

// Fresh archive (request within a week of the pointer) is not STALE.
assert.equal(describeLegacyChipHistoryFreshness("2026-08-24", clamped.record).history_freshness, "CURRENT");
// Unavailable archive stays UNAVAILABLE, never upgraded.
assert.equal(
  describeLegacyChipHistoryFreshness("2026-12-31", { ok: false, status: "UNAVAILABLE", data_as_of: null }).history_freshness,
  "UNAVAILABLE",
);

console.log("PASS family chip history pointer clamp + STALE gap labeling");
