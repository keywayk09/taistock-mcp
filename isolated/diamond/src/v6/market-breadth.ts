import type { StableSnapshotRow } from "./stable-market-tools.ts";

const round = (value: number, digits: number) => Number(value.toFixed(digits));

export function aggregateMarket(rows: StableSnapshotRow[]) {
  const tradable = rows.filter((row) => row.close!==null&&row.close > 0 && row.change_percent != null&&row.trade_value!==null);
  const sorted = [...tradable].sort((a, b) => (a.change_percent ?? 0) - (b.change_percent ?? 0));
  const mid = Math.floor(sorted.length / 2);
  const median = !sorted.length ? 0 : sorted.length % 2
    ? Number(sorted[mid].change_percent)
    : (Number(sorted[mid - 1].change_percent) + Number(sorted[mid].change_percent)) / 2;
  const advancers = tradable.filter((row) => (row.change_percent ?? 0) > 0).length;
  const decliners = tradable.filter((row) => (row.change_percent ?? 0) < 0).length;
  const unchanged = tradable.length - advancers - decliners;
  const totalTradeValue = tradable.reduce((sum, row) => sum + (row.trade_value??0), 0);
  return {
    stocks: tradable.length,
    advancers,
    decliners,
    unchanged,
    advance_decline_ratio: decliners ? round(advancers / decliners, 3) : null,
    median_change_percent: round(median, 2),
    total_trade_value: totalTradeValue,
    top_gainers: [...tradable].sort((a, b) => (b.change_percent ?? 0) - (a.change_percent ?? 0)).slice(0, 10),
    top_losers: [...tradable].sort((a, b) => (a.change_percent ?? 0) - (b.change_percent ?? 0)).slice(0, 10),
    top_volume: [...tradable].sort((a, b) => (b.trade_volume ?? 0) - (a.trade_volume ?? 0)).slice(0, 10),
    top_value: [...tradable].sort((a, b) => (b.trade_value??0) - (a.trade_value??0)).slice(0, 10),
  };
}

export function regimeFromAggregate(total: ReturnType<typeof aggregateMarket>) {
  // Preserve null in the public ratio; do not interpret zero decliners as zero breadth.
  const ad = total.advance_decline_ratio ?? (total.advancers > 0 && total.decliners === 0 ? Infinity : 0);
  if (ad >= 1.5 && total.median_change_percent > 0.5) return "risk_on" as const;
  if (ad <= 0.67 && total.median_change_percent < -0.5) return "risk_off" as const;
  return "mixed" as const;
}


