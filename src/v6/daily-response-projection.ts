/** Project only the daily response rows; never upgrade source eligibility or rewrite the canonical dataset. */
export function projectDailyResponseRows<T extends { rows?: unknown; row_count?: number; returned?: number; dataset_complete_view?: boolean }>(
  daily: T, rows: unknown[],
) {
  const sourceRows = Array.isArray(daily.rows) ? daily.rows.length : 0;
  return {
    ...daily,
    source_row_count: daily.row_count ?? sourceRows,
    source_returned: daily.returned ?? sourceRows,
    source_dataset_complete_view: daily.dataset_complete_view ?? null,
    dataset_complete_view: daily.dataset_complete_view === true && rows.length === sourceRows && (daily.row_count ?? sourceRows) === sourceRows,
    row_count: rows.length,
    returned: rows.length,
    rows,
  };
}
