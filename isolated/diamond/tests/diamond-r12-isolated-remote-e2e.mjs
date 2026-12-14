import { writeFile, readFile, mkdir, appendFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { runTpexIsolatedConsumerWithOfficialSources } from "../src/v6/tpex-isolated-consumer-entrypoint.ts";
import { loadTpexMasterSnapshot } from "../src/v6/tpex-company-master-store.ts";
import { resolveLatestTwseTradingDate } from "../src/v6/twse-trading-calendar-on-demand.ts";

const REPO = "keywayk09/taistock-mcp";
const BRANCH = "codex/diamond-r12-isolated-remote-e2e-20261215";
const MASTER_MINIMUM = 900;
const PRICE_THRESHOLD = 882;
const mode = process.argv[2];
if (!["cycle-1", "cycle-2"].includes(mode)) throw new Error("MODE_MUST_BE_CYCLE_1_OR_2");
if (process.env.GITHUB_REPOSITORY !== REPO || process.env.GITHUB_REF_NAME !== BRANCH) throw new Error("ISOLATED_GITHUB_TARGET_MISMATCH");
if (process.env.GITHUB_DATA_REPO !== REPO || process.env.GITHUB_DATA_BRANCH !== BRANCH) throw new Error("ISOLATED_DATA_TARGET_MISMATCH");
const token = process.env.GITHUB_DATA_TOKEN ?? "";
if (!token) throw new Error("GITHUB_DATA_TOKEN_REQUIRED");
const receiptDir = join(process.env.RUNNER_TEMP || "/tmp", "diamond-r12-mis-receipts");
await mkdir(receiptDir, { recursive: true, mode: 0o700 });

function taipeiParts(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
function shiftDate(iso, days) {
  const value = new Date(`${iso}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
const now = new Date();
const local = taipeiParts(now);
const asOf = local.hour < 9 ? shiftDate(local.date, -1) : local.date;
const calendar = await resolveLatestTwseTradingDate({ as_of: asOf });
if (calendar.guessed_calendar_day_substitution || !calendar.trading_date) throw new Error("OFFICIAL_SESSION_DATE_UNVERIFIED");
const sessionDate = calendar.trading_date;
const clock = () => Date.now();
const env = {
  GITHUB_DATA_REPO: REPO,
  GITHUB_DATA_BRANCH: BRANCH,
  GITHUB_DATA_TOKEN: token,
};
const counter = { master: 0, mis: 0, mis_success: 0, calendar: 0, other: 0, failed: [], mis_receipts: [] };
const fetcher = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "raw.githubusercontent.com" && url.pathname.endsWith(`/data/market-data/tpex-relay/${sessionDate}/isin-otc-v1.json`)) {
    counter.master++;
    const prefix = "/keywayk09/taistock-mcp/market-data-relay/";
    if (!url.pathname.startsWith(prefix)) throw new Error("OFFICIAL_RELAY_PATH_MISMATCH");
    const path = url.pathname.slice(prefix.length);
    const apiUrl = `https://api.github.com/repos/${REPO}/contents/${path}?ref=market-data-relay`;
    const headers = new Headers(init?.headers);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("X-GitHub-Api-Version", "2022-11-28");
    headers.set("Authorization", `Bearer ${token}`);
    const apiResponse = await fetch(apiUrl, { ...init, headers });
    if (!apiResponse.ok) {
      counter.failed.push(`github-relay:${apiResponse.status}`);
      return apiResponse;
    }
    const body = await apiResponse.json();
    if (body.encoding !== "base64" || typeof body.content !== "string") throw new Error("OFFICIAL_RELAY_GITHUB_CONTENT_INVALID");
    const binary = atob(body.content.replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
    return new Response(bytes, { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.hostname === "mis.twse.com.tw") counter.mis++;
  else if (url.hostname === "www.twse.com.tw") counter.calendar++;
  else counter.other++;
  const response = await fetch(input, init);
  if (url.hostname === "mis.twse.com.tw") {
    const raw = Buffer.from(await response.clone().arrayBuffer());
    const name = `mis-${String(counter.mis_receipts.length + 1).padStart(3, "0")}.body`;
    const sha256 = createHash("sha256").update(raw).digest("hex");
    await writeFile(join(receiptDir, name), raw, { mode: 0o600 });
    const receipt = { file: name, sha256, bytes: raw.byteLength, http_status: response.status };
    await appendFile(join(receiptDir, "manifest.jsonl"), JSON.stringify(receipt) + "\\n", { encoding: "utf8", mode: 0o600 });
    counter.mis_receipts.push(receipt);
  }
  if (!response.ok) counter.failed.push(`${url.hostname}:${response.status}`);
  if (url.hostname === "mis.twse.com.tw" && response.ok) counter.mis_success++;
  return response;
};
const markerPath = join(process.env.RUNNER_TEMP || "/tmp", "diamond-r12-cycle-1.json");
let priorCycle = null;
if (mode === "cycle-2") priorCycle = JSON.parse(await readFile(markerPath, "utf8"));
const before = await loadTpexMasterSnapshot(env, sessionDate, { now: Date.now(), minimum: MASTER_MINIMUM });
if (mode === "cycle-2") {
  if (!before || before.rows.length !== MASTER_MINIMUM || before.content_hash !== priorCycle.master_hash) throw new Error("COLD_START_REMOTE_MASTER_READBACK_FAILED");
}
const result = await runTpexIsolatedConsumerWithOfficialSources(
  env,
  { repository: REPO, branch: BRANCH },
  "2330",
  { clock, fetcher, sessionDate, readOhlcEnv: {} },
);
if (result.status !== "ISOLATED_CYCLE" || result.date !== sessionDate || result.canonical_write_allowed !== false) {
  throw new Error("CONSUMER_CYCLE_SCOPE_OR_WRITER_GUARD_FAILED");
}
const after = await loadTpexMasterSnapshot(env, sessionDate, { now: Date.now(), minimum: MASTER_MINIMUM });
if (!after || after.rows.length !== MASTER_MINIMUM || after.content_hash !== result.master_content_hash) throw new Error("REMOTE_MASTER_PERSISTENCE_READBACK_FAILED");
if (mode === "cycle-2" && counter.master !== 0) throw new Error("COLD_START_REFETCHED_MASTER_SOURCE");
if (!counter.mis || !counter.mis_success) throw new Error("OFFICIAL_MIS_ENDPOINT_NOT_SUCCESSFUL");

const record = {
  mode,
  date: result.date,
  official_calendar_source: calendar.source,
  official_calendar_mode: calendar.calendar_sources?.find(x => x.year === Number(sessionDate.slice(0, 4)))?.mode ?? "UNSPECIFIED",
  master_rows: after.rows.length,
  master_hash: after.content_hash,
  master_source: after.source,
  price_count: result.verified_price,
  price_threshold: PRICE_THRESHOLD,
  price_eligible: result.price_eligible === true && result.verified_price >= PRICE_THRESHOLD,
  mis_status: result.mis_status,
  mis_rows_received: result.mis_rows_received,
  mis_unique_symbols: result.mis_unique_symbols,
  mis_out_of_roster_rows: result.mis_out_of_roster_rows,
  mis_duplicate_symbols: result.mis_duplicate_symbols,
  mis_date_status: result.mis_date_status,
  mis_observed_dates: result.mis_observed_dates,
  mis_undated_rows: result.mis_undated_rows,
  mis_trade_verified_rows: result.mis_trade_verified_rows,
  mis_no_trade: result.mis_no_trade,
  mis_unknown_price: result.mis_unknown_price,
  mis_coverage_counts: result.mis_coverage_counts,
  mis_response_receipts: counter.mis_receipts,
  mis_http_calls: counter.mis,
  mis_successful_http_calls: counter.mis_success,
  official_isin_relay_http_calls: counter.master,
  calendar_http_calls: counter.calendar,
  unrelated_official_http_calls: counter.other,
  non_success_http_count: counter.failed.length,
  ohlc_read: "NOT_CONNECTED_IN_DIAMOND_ISOLATION",
  canonical_write_allowed: result.canonical_write_allowed,
};
await writeFile(join(receiptDir, `cycle-${mode}.json`), JSON.stringify({ ...record, mis_symbol_reasons: result.mis_symbol_reasons }, null, 2), { encoding: "utf8", mode: 0o600 });
console.log(JSON.stringify(record));
if (mode === "cycle-1") await writeFile(markerPath, JSON.stringify(record), { encoding: "utf8", mode: 0o600 });
else {
  if (priorCycle.date !== sessionDate || !priorCycle.price_eligible || !record.price_eligible) {
    throw new Error("REAL_MIS_THRESHOLD_NOT_MET_IN_BOTH_CYCLES");
  }
  console.log("DIAMOND_R12_REAL_REMOTE_ACCEPTANCE=PASS");
}

