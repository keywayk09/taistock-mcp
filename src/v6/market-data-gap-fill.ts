// Gap-fill lane (2027-01-03, user-approved): the chip archive pointer froze
// at 2026-08-20 when the non-OHLC scheduler was retired, leaving 91-92
// trading days unpublished while on-demand reads stayed normal. This lane
// replays the existing capture+publish pipeline one weekday at a time from
// the last processed date, so the archive catches up sequentially and then
// the normal daily lane keeps it current (anti-stall). The cursor is
// persisted in GitHub (断点保存): a restart resumes from the cursor, never
// refetches a published day, and never fabricates a missing day. Holidays
// advance the cursor only after capture proves NO_TRADING_DAY.

export const MARKET_DATA_GAP_FILL_STATE_PATH = "data/market-data/backfill/gap-fill-state.json";
export const MARKET_DATA_GAP_FILL_STATE_VERSION = "diamond-market-data-gap-fill-state/v1";

export type MarketDataGapFillState = {
  schema_version: typeof MARKET_DATA_GAP_FILL_STATE_VERSION;
  /** Last date fully processed (published or proven NO_TRADING_DAY). */
  cursor_date: string;
  /** Pointer trade_date observed when the state was last written. */
  pointer_trade_date: string | null;
  processed_dates: number;
  updated_at: string;
};

function assertDate(value: string) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) throw new Error(`invalid_gap_fill_date:${value}`);
}

export function shiftGapDate(date: string, deltaDays: number) {
  assertDate(date);
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + deltaDays);
  return value.toISOString().slice(0, 10);
}

function dayOfWeek(date: string) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function nextWeekdayAfter(date: string) {
  let cursor = shiftGapDate(date, 1);
  while ([0, 6].includes(dayOfWeek(cursor))) cursor = shiftGapDate(cursor, 1);
  return cursor;
}

export function previousWeekdayBefore(date: string) {
  let cursor = shiftGapDate(date, -1);
  while ([0, 6].includes(dayOfWeek(cursor))) cursor = shiftGapDate(cursor, -1);
  return cursor;
}

/**
 * Decide the next gap-fill target. `anchorTradeDate` is the latest date whose
 * official layers should already be published (previous weekday). Returns
 * null when the cursor has caught up to the anchor.
 */
export function decideGapFillTarget(input: {
  cursorDate: string;
  anchorTradeDate: string;
}): string | null {
  assertDate(input.cursorDate);
  assertDate(input.anchorTradeDate);
  const target = nextWeekdayAfter(input.cursorDate);
  return target <= input.anchorTradeDate ? target : null;
}

/** A gap date is done only when published, or capture proved no trading. */
export function gapFillDateDone(result: {
  publicationStatus?: string | null;
  captureStatus?: string | null;
}) {
  if (result.publicationStatus === "PUBLISHED") return true;
  if (result.publicationStatus === "PUBLISH_NO_TRADING_DAY") return true;
  return ["NO_TRADING_DAY", "NOOP_NO_TRADING_DAY"].includes(String(result.captureStatus ?? ""));
}

export function initialGapFillState(pointerTradeDate: string, now = new Date()): MarketDataGapFillState {
  assertDate(pointerTradeDate);
  return {
    schema_version: MARKET_DATA_GAP_FILL_STATE_VERSION,
    cursor_date: pointerTradeDate,
    pointer_trade_date: pointerTradeDate,
    processed_dates: 0,
    updated_at: now.toISOString(),
  };
}

export function advanceGapFillState(
  state: MarketDataGapFillState,
  processedDate: string,
  pointerTradeDate: string | null,
  now = new Date(),
): MarketDataGapFillState {
  assertDate(processedDate);
  if (processedDate <= state.cursor_date) return state;
  return {
    ...state,
    cursor_date: processedDate,
    pointer_trade_date: pointerTradeDate,
    processed_dates: state.processed_dates + 1,
    updated_at: now.toISOString(),
  };
}
