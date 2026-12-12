/** Separate successful transport/coverage from exact current-date eligibility. */
export function normalizeSnapshotDate(value: unknown): string | null {
  const text = String(value ?? "").trim();
  const match = text.match(/^(\d{3,4})[-\/]?(\d{2})[-\/]?(\d{2})(?:$|[ T])/);
  if (!match) return null;
  const year = Number(match[1]) + (match[1].length === 3 ? 1911 : 0);
  const date = `${year}-${match[2]}-${match[3]}`;
  const ms = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10) === date ? date : null;
}
export function taipeiSnapshotDate(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0,10);
}

/**
 * Resolve the identity-roster lookup date. The relay publisher intentionally
 * skips weekends, so a weekend health read uses the previous weekday's exact
 * published snapshot. This does not infer holidays or grant price/decision
 * eligibility; missing exact-date receipts still fail closed.
 */
export function taipeiRosterSnapshotDate(now = Date.now()) {
  const date = taipeiSnapshotDate(now);
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  const back = weekday === 6 ? 1 : weekday === 0 ? 2 : 0;
  return back ? new Date(Date.parse(date + "T00:00:00Z") - back * 86400000).toISOString().slice(0,10) : date;
}
export function inspectMarketSnapshotDate(rows: Array<{last_updated: string | null}>, expectedDate: string) {
  const dates = rows.map(row => normalizeSnapshotDate(row.last_updated));
  const distinct = [...new Set(dates.filter((d): d is string => d !== null))].sort();
  const missing = dates.filter(d => d === null).length;
  const observed = distinct.length === 1 && missing === 0 ? distinct[0] : null;
  const status = !rows.length || missing ? "DATE_UNVERIFIED" : distinct.length !== 1 ? "MIXED_DATES"
    : observed === expectedDate ? "EXACT_DATE" : observed! < expectedDate ? "HISTORICAL_SNAPSHOT" : "FUTURE_DATE_INVALID";
  return {expected_date: expectedDate, source_date: observed, observed_dates: distinct, undated_rows: missing,
    date_status: status, current_date_eligible: status === "EXACT_DATE",
    historical_display_eligible: status === "HISTORICAL_SNAPSHOT"};
}
