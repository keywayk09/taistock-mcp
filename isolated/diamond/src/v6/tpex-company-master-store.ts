import { listIndexedRecords, putIndexedImmutableRecord, sha256Hex, stableJson } from "../../../../src/v6/github-data-store.ts";

export const TPEX_MASTER_SNAPSHOT_SCHEMA = "diamond-tpex-company-master-snapshot/v1";
export const TPEX_MASTER_SNAPSHOT_COLLECTION = "diamond/tpex-company-master-snapshots/v1";
export const TPEX_MASTER_SNAPSHOT_MAX_AGE_MS = 5 * 60_000;
export type TpexMasterSnapshotSource = "MOPSFIN" | "TPEX_RELAY" | "TPEX_OPENAPI" | "TWSE_ISIN_RELAY";
export type TpexMasterSnapshotRow = { symbol: string; name: string; sector: string };
export type TpexMasterSnapshot = {
  schema: typeof TPEX_MASTER_SNAPSHOT_SCHEMA;
  session_date: string;
  captured_at: string;
  source: TpexMasterSnapshotSource;
  primary_error: string | null;
  rows: TpexMasterSnapshotRow[];
  content_hash: string;
};
type SnapshotBody = Omit<TpexMasterSnapshot, "content_hash">;

function validateRows(rows: unknown, minimum: number): rows is TpexMasterSnapshotRow[] {
  if (!Array.isArray(rows) || rows.length < minimum) return false;
  const ids = new Set<string>();
  for (const value of rows) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const row = value as Record<string, unknown>;
    const symbol = String(row.symbol ?? "").trim();
    const name = String(row.name ?? "").trim();
    if (!/^[1-9]\d{3}$/.test(symbol) || !name || ids.has(symbol)) return false;
    if (typeof row.sector !== "string") return false;
    ids.add(symbol);
  }
  return ids.size === rows.length;
}

function validDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + "T00:00:00Z"))
    && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

async function seal(body: SnapshotBody) {
  return { ...body, content_hash: await sha256Hex(stableJson(body)) };
}

export async function persistTpexMasterSnapshot(
  env: Env,
  input: Omit<SnapshotBody, "schema">,
  minimum = 881,
) {
  if (!validDate(input.session_date)) throw new Error("TPEX_MASTER_SNAPSHOT_DATE");
  if (!Number.isFinite(Date.parse(input.captured_at))) throw new Error("TPEX_MASTER_SNAPSHOT_CAPTURE_TIME");
  if (!["MOPSFIN", "TPEX_RELAY", "TPEX_OPENAPI", "TWSE_ISIN_RELAY"].includes(input.source)) throw new Error("TPEX_MASTER_SNAPSHOT_SOURCE");
  if (!validateRows(input.rows, minimum)) throw new Error("TPEX_MASTER_SNAPSHOT_COVERAGE_OR_IDENTITY");
  const body: SnapshotBody = {
    schema: TPEX_MASTER_SNAPSHOT_SCHEMA,
    session_date: input.session_date,
    captured_at: input.captured_at,
    source: input.source,
    primary_error: input.primary_error,
    rows: input.rows.map(row => ({ symbol: row.symbol.trim(), name: row.name.trim(), sector: row.sector.trim() }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol)),
  };
  const record = await seal(body);
  return putIndexedImmutableRecord(env, {
    collection: TPEX_MASTER_SNAPSHOT_COLLECTION,
    key: input.session_date + ":" + record.content_hash,
    record: record as unknown as Record<string, unknown>,
    metadata: { session_date: input.session_date, source: input.source },
    message: "data(tpex-master): add verified same-session identity snapshot",
  });
}

export async function loadTpexMasterSnapshot(
  env: Env,
  sessionDate: string,
  options: { now?: number; minimum?: number; maxAgeMs?: number } = {},
): Promise<TpexMasterSnapshot | null> {
  if (!validDate(sessionDate)) throw new Error("TPEX_MASTER_SNAPSHOT_DATE");
  const now = options.now ?? Date.now();
  const minimum = options.minimum ?? 881;
  const maxAgeMs = options.maxAgeMs ?? TPEX_MASTER_SNAPSHOT_MAX_AGE_MS;
  const records = await listIndexedRecords<TpexMasterSnapshot>(
    env,
    TPEX_MASTER_SNAPSHOT_COLLECTION,
    entry => entry.session_date === sessionDate,
    1,
  );
  if (!records.length) return null;
  const value = records[0] as TpexMasterSnapshot;
  if (value.schema !== TPEX_MASTER_SNAPSHOT_SCHEMA || value.session_date !== sessionDate
    || !["MOPSFIN", "TPEX_RELAY", "TPEX_OPENAPI", "TWSE_ISIN_RELAY"].includes(value.source)
    || !Number.isFinite(Date.parse(value.captured_at)) || !validateRows(value.rows, minimum)
    || !/^[0-9a-f]{64}$/.test(value.content_hash)) {
    throw new Error("TPEX_MASTER_SNAPSHOT_CORRUPT");
  }
  const body: SnapshotBody = {
    schema: value.schema,
    session_date: value.session_date,
    captured_at: value.captured_at,
    source: value.source,
    primary_error: value.primary_error,
    rows: value.rows,
  };
  const expected = await sha256Hex(stableJson(body));
  if (expected !== value.content_hash) throw new Error("TPEX_MASTER_SNAPSHOT_HASH_MISMATCH");
  const age = now - Date.parse(value.captured_at);
  if (age < 0 || age > maxAgeMs) return null;
  return value;
}

/** Always fetch a current MIS quote snapshot from the recovered identity rows. */
export async function loadFreshTpexQuotes<TMeta, TQuote>(
  master: { rows: TMeta[] },
  fetchQuotes: (rows: TMeta[]) => Promise<TQuote>,
): Promise<TQuote> {
  return fetchQuotes(master.rows);
}

