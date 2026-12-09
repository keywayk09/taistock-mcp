// Compatibility: ok describes any usable evidence, never current-day eligibility.
export function describeChipEvidenceAvailability(currentUsable: boolean, historyAvailable: boolean, requestedAsOf: string) {
  return {
    ok: currentUsable || historyAvailable,
    ok_scope: currentUsable
      ? (historyAvailable ? "CURRENT_AND_HISTORY" : "CURRENT_ONLY")
      : (historyAvailable ? "HISTORY_ONLY" : "NONE"),
    current_usable: currentUsable,
    current_data_as_of: currentUsable ? requestedAsOf : null,
    history_available: historyAvailable,
  } as const;
}
