import { inspectMarketSnapshotDate, taipeiSnapshotDate } from "./market-snapshot-date.ts";
import { boundedOptionalRead } from "./bounded-optional-read.ts";
type RequestedMarket = "TSE" | "OTC";
type SourceMarket = "TWSE" | "TPEx";
type Snapshot<Row> = { market: SourceMarket; provider: string; normalized_count: number; rows: Row[]; errors: string[]; fallback_errors?: string[] };

export async function resolveScopedMarketRankings<Row extends {last_updated: string | null}, Ranked>(
  markets: RequestedMarket[],
  minimum: Record<SourceMarket, number>,
  loader: (market: RequestedMarket) => Promise<Snapshot<Row>>,
  rank: (rows: Row[]) => Ranked[],
  expectedDate = taipeiSnapshotDate(),
  timeoutMs: number | Record<RequestedMarket,number> = 12_000,
) {
  const requested = [...new Set(markets)];
  const results = await Promise.all(requested.map(async market => {
    const expectedMarket = market === "TSE" ? "TWSE" : "TPEx";
    const snapshot = await boundedOptionalRead(() => loader(market), typeof timeoutMs==="number"?timeoutMs:timeoutMs[market], reason => ({
      market: expectedMarket, provider: "UNAVAILABLE", rows: [] as Row[], normalized_count: 0,
      errors: [reason], fallback_errors: [] as string[],
    }));
    const coverageReady = snapshot.market === expectedMarket
      && snapshot.normalized_count >= minimum[expectedMarket]
      && snapshot.normalized_count === snapshot.rows.length
      && snapshot.errors.length === 0;
    const dates = inspectMarketSnapshotDate(snapshot.rows, expectedDate);
    const ready = coverageReady && dates.current_date_eligible;
    const historical = coverageReady && dates.historical_display_eligible;
    return { market, provider: snapshot.provider, count: snapshot.normalized_count,
      status: ready ? "READY" : historical ? "HISTORICAL_ONLY" : "UNAVAILABLE",
      data: ready ? rank(snapshot.rows) : null,
      historical_data: historical ? rank(snapshot.rows) : null,
      ...dates, decision_eligible: ready,
      fallback_errors: snapshot.fallback_errors ?? [],
      errors: ready ? [] : (snapshot.errors.length ? snapshot.errors : coverageReady ? [dates.date_status] : ["MARKET_COVERAGE_OR_IDENTITY_INVALID"]) };
  }));
  const readyCount = results.filter(result => result.status === "READY").length;
  return {
    status: readyCount === results.length && readyCount > 0 ? "READY" : readyCount > 0 ? "PARTIAL" : results.some(result => result.status === "HISTORICAL_ONLY") ? "HISTORICAL_ONLY" : "UNAVAILABLE",
    requested_date: expectedDate,
    requested_markets: requested,
    full_market_usable: requested.length === 2 && readyCount === 2,
    results,
    partial_errors: results.flatMap(result => result.errors.map(error => result.market + ":" + error)),
  };
}

