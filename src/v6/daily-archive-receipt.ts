import { readGitHubJson, readGitHubText } from "./github-data-store.ts";
import { parseCanonicalCsv } from "./cross-account-read-service.ts";
import {
  buildResearchVerificationFingerprint, researchVerificationManifestPath,
  RESEARCH_VERIFICATION_MANIFEST_SCHEMA, RESEARCH_VERIFICATION_RECEIPT_SCHEMA,
} from "./ohlc-core-fingerprint-v1.js";

type Row = Record<string, any>;
const fields = ["open", "high", "low", "close"];
const digest = /^[a-f0-9]{64}$/;

export async function verifyDailyArchiveReceipt(env: Env, symbol: string, date: string, dailyRows: Row[]) {
  const reject = (reason: string) => ({ verified: false as const, reason });
  if (dailyRows.length !== 1 || String(dailyRows[0].symbol) !== symbol
    || String(dailyRows[0].date ?? dailyRows[0].trade_date) !== date) return reject("DAILY_ROW_IDENTITY_MISMATCH");
  try {
    // The producer has two independent official receipt scopes: a precommitted
    // blind sample, and a date inventory of all archived stock symbols. The
    // latter is sharded by the last digit of the stock code. Resolve only the
    // necessary shard, never scan arbitrary paths or equate archive scope with
    // precommitted blind membership.
    if (!/^\d{4,6}$/.test(symbol) || !/^20\d{2}-\d{2}-\d{2}$/.test(date)) return reject("INVALID_RECEIPT_IDENTITY");
    let path = researchVerificationManifestPath(date);
    let snapshot = await readGitHubJson<Row>(env, path);
    let manifest = snapshot.value;
    let scope = "BLIND_UNIVERSE";
    if (snapshot.exists && (!snapshot.sha || manifest?.schema !== RESEARCH_VERIFICATION_MANIFEST_SCHEMA
      || manifest.trade_date !== date)) return reject("VERIFICATION_MANIFEST_INVALID");
    // An explicitly blocked blind member is not silently overridden. A missing
    // manifest or absent member may use the independent archive certificate.
    if (!snapshot.exists || !manifest?.symbols?.[symbol]) {
      const shard = Number(symbol.slice(-1));
      path = `data/OHLC/tw/verification/archive/v1/${date.replaceAll("-", "/")}/manifest-${shard}.json`;
      snapshot = await readGitHubJson<Row>(env, path);
      manifest = snapshot.value;
      scope = "ALL_STORED_DATE_SYMBOLS_V1";
      if (!snapshot.exists) return reject("VERIFICATION_MANIFEST_UNAVAILABLE");
      if (!snapshot.sha || manifest?.schema !== RESEARCH_VERIFICATION_MANIFEST_SCHEMA
        || manifest.trade_date !== date || manifest.archive_scope !== scope
        || manifest.archive_shard !== shard || manifest.universe?.path !== "ARCHIVE_DATE_INVENTORY_V1"
        || manifest.policy?.selection_bias_policy !== "all_archived_date_symbols_retained"
        || !digest.test(String(manifest.universe?.universe_sha ?? ""))
        || !manifest.symbols || typeof manifest.symbols !== "object" || Array.isArray(manifest.symbols)
        || Object.keys(manifest.symbols).some(key => !/^\d{4,6}$/.test(key) || Number(key.slice(-1)) !== shard)) {
        return reject("ARCHIVE_VERIFICATION_MANIFEST_INVALID");
      }
    }
    if (!manifest || !snapshot.sha) return reject("VERIFICATION_MANIFEST_UNAVAILABLE");
    const entry = manifest.symbols?.[symbol];
    if (!entry || entry.active_in_current_universe !== true) return reject("VERIFICATION_MEMBER_UNAVAILABLE");
    if (entry.status !== "VERIFIED") return reject(String(entry.reason ?? entry.status ?? "DATA_NOT_VERIFIED"));
    const fingerprint = entry.current_fingerprint;
    if (typeof fingerprint !== "string" || !digest.test(fingerprint)) return reject("VERIFICATION_FINGERPRINT_MISSING");
    const receipt = (Array.isArray(entry.receipts) ? entry.receipts : []).find((r: Row) =>
      r?.schema === RESEARCH_VERIFICATION_RECEIPT_SCHEMA && r.status === "VERIFIED"
      && r.symbol === symbol && r.trade_date === date && r.canonical_fingerprint === fingerprint
      && r.fingerprint_schema === "OHLC_CORE_FINGERPRINT_V1"
      && ["TWSE_MI_INDEX", "TPEX_HISTORICAL_DAILY"].includes(r.official?.source)
      && fields.every(field => r.official.matched_fields?.includes(field))
      && digest.test(String(r.source_digests?.[r.official.source] ?? "")));
    if (!receipt) return reject("VERIFICATION_RECEIPT_MISSING");
    const directory = date.replaceAll("-", "/");
    const [five, minute] = await Promise.all(["5m", "1m"].map(tf =>
      readGitHubText(env, `data/OHLC/tw/${tf}/${directory}/${symbol}.csv`)));
    if (!five.value || !minute.value || !five.sha || !minute.sha) return reject("INTRADAY_ARCHIVE_UNAVAILABLE");
    const fiveRows = parseCanonicalCsv(five.value);
    const minuteRows = parseCanonicalCsv(minute.value);
    const proof = await buildResearchVerificationFingerprint({ symbol, tradeDate: date, dailyRows, fiveRows, minuteRows });
    if (!proof.ok || proof.fingerprint !== fingerprint
      || proof.row_counts?.["1m"] !== minuteRows.length || proof.row_counts?.["5m"] !== fiveRows.length
      || receipt.row_counts?.["1m"] !== minuteRows.length || receipt.row_counts?.["5m"] !== fiveRows.length
      || receipt.row_counts?.["1d"] !== 1) return reject("VERIFICATION_FINGERPRINT_MISMATCH");
    return { verified: true as const, fingerprint, manifest_path: path, manifest_blob_sha: snapshot.sha,
      verification_scope: scope, blind_universe_membership_proven: scope === "BLIND_UNIVERSE",
      verified_fields: fields, official_source: receipt.official.source, source_sha256: receipt.source_digests[receipt.official.source],
      minute_blob_sha: minute.sha, five_minute_blob_sha: five.sha };
  } catch {
    return reject("VERIFICATION_UNAVAILABLE");
  }
}
