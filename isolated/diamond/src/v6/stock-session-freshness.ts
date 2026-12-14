/** Conservative regular-session freshness. No holiday calendar or live feed is inferred. */
export function stockSessionFreshness(input: {
  now_ms: number; quote_date?: string | null; quote_time_ms: number | null; trade_time_ms: number | null;
  has_book: boolean; has_trades: boolean;
}) {
  const now = new Date(input.now_ms + 8 * 60 * 60 * 1000);
  const date = now.toISOString().slice(0, 10);
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  const weekday = now.getUTCDay() >= 1 && now.getUTCDay() <= 5;
  const regularWindow = weekday && minute >= 540 && minute < 810;
  const sameDay = (ms: number | null) => ms !== null && Number.isFinite(ms) && ms > 0
    && new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) === date;
  const age = (ms: number | null) => ms !== null && Number.isFinite(ms) && ms > 0 ? input.now_ms - ms : null;
  const tradeAge = age(input.trade_time_ms);
  const bookAge = age(input.quote_time_ms);
  const providerDateMatches = !input.quote_date || input.quote_date === date;
  const fresh = (value: number | null, max: number) => value !== null && value >= 0 && value <= max;
  const tradeFresh = regularWindow && providerDateMatches && input.has_trades
    && sameDay(input.trade_time_ms) && fresh(tradeAge, 180_000);
  const bookFresh = regularWindow && providerDateMatches && input.has_book
    && sameDay(input.quote_time_ms) && fresh(bookAge, 30_000);
  return {
    session_state: regularWindow ? "REGULAR_SESSION_WINDOW" : "OUTSIDE_REGULAR_SESSION",
    snapshot_status: tradeFresh && bookFresh ? "LIVE_FRESH" : regularWindow ? "STALE_OR_INCOMPLETE" : "OUT_OF_SESSION_SNAPSHOT",
    trade_fresh: tradeFresh,
    book_fresh: bookFresh,
    trade_age_ms: tradeAge,
    book_age_ms: bookAge,
    market_quiet: regularWindow && !tradeFresh,
    decision_eligible: tradeFresh && bookFresh,
  };
}

