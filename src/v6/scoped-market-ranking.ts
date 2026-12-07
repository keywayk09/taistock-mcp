type RequestedMarket = "TSE" | "OTC";
type SourceMarket = "TWSE" | "TPEx";
type Snapshot<Row> = { market: SourceMarket; provider: string; normalized_count: number; rows: Row[]; errors: string[] };

export async function resolveScopedMarketRankings<Row, Ranked>(
  markets: RequestedMarket[],
  minimum: Record<SourceMarket, number>,
  loader: (market: RequestedMarket) => Promise<Snapshot<Row>>,
  rank: (rows: Row[]) => Ranked[],
) {
  const requested = [...new Set(markets)];
  const results = await Promise.all(requested.map(async market => {
    const expectedMarket = market === "TSE" ? "TWSE" : "TPEx";
    const snapshot = await loader(market).catch(error => ({
      market: expectedMarket, provider: "UNAVAILABLE", rows: [] as Row[], normalized_count: 0,
      errors: [error instanceof Error ? error.message : String(error)],
    }));
    const ready = snapshot.market === expectedMarket
      && snapshot.normalized_count >= minimum[expectedMarket]
      && snapshot.normalized_count === snapshot.rows.length
      && snapshot.errors.length === 0;
    return { market, provider: snapshot.provider, count: snapshot.normalized_count,
      status: ready ? "READY" : "UNAVAILABLE", data: ready ? rank(snapshot.rows) : null,
      errors: ready ? [] : (snapshot.errors.length ? snapshot.errors : ["MARKET_COVERAGE_OR_IDENTITY_INVALID"]) };
  }));
  const readyCount = results.filter(result => result.status === "READY").length;
  return {
    status: readyCount === results.length && readyCount > 0 ? "READY" : readyCount > 0 ? "PARTIAL" : "UNAVAILABLE",
    requested_markets: requested,
    full_market_usable: requested.length === 2 && readyCount === 2,
    results,
    partial_errors: results.flatMap(result => result.errors.map(error => result.market + ":" + error)),
  };
}
