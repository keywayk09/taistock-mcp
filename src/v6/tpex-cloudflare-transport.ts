import { getMarketDataCaptureTradeDate } from "./market-data-capture-context.ts";
import { SourceTransportBreaker, isSourceTransportFailure } from "./source-transport-breaker.ts";
const officialTransportBreaker = new SourceTransportBreaker();

const BROWSER_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const RELAY_ROOT = "https://raw.githubusercontent.com/keywayk09/taistock-mcp/market-data-relay/data/market-data/tpex-relay";

type RelayDataset = "institutional" | "margin" | "sbl_balance" | "sbl_volume" | "warrant_quotes";

type RelayManifest = {
  schema: "TPEX_OFFICIAL_RELAY_V2";
  trade_date: string;
  source_owner: "TPEx";
  datasets?: Partial<Record<RelayDataset, {
    source_date: string;
    row_count: number;
    sha256: string;
    endpoint: string;
    file: string;
  }>>;
};

function browserHeaders() {
  return {
    Accept: "application/json,text/plain,*/*",
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
    Referer: "https://www.tpex.org.tw/",
    "User-Agent": BROWSER_USER_AGENT,
  };
}

async function fetchTextRaw(url: string, label: string, init: RequestInit = {}, fetcher: typeof fetch = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetcher(url, { redirect: "manual", ...init, signal: controller.signal });
    const text = await response.text();
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`${label}_redirect_${response.status}:${response.headers.get("location") ?? "unknown"}`);
    }
    if (!response.ok) throw new Error(`${label}_http_${response.status}:${text.slice(0, 200)}`);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url: string, label: string, init: RequestInit = {}, fetcher: typeof fetch = fetch) {
  // Only native official transport is circuit-protected. Injected test fetchers
  // and date-addressed GitHub relay reads do not share the circuit state.
  const endpoint = new URL(url);
  if (fetcher !== fetch || endpoint.hostname !== "www.tpex.org.tw") return fetchTextRaw(url,label,init,fetcher);
  const key = endpoint.hostname + endpoint.pathname;
  return officialTransportBreaker.read(key, () => fetchTextRaw(url,label,init,fetcher), isSourceTransportFailure);
}

async function getTpexJsonAny(url: string, label: string, fetcher: typeof fetch = fetch) {
  const text = await fetchText(url, label, {
    redirect: "manual",
    headers: browserHeaders(),
  }, fetcher);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label}_invalid_json:${text.slice(0, 200)}`);
  }
}

async function sha256Text(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, "0")).join("");
}

function relayDatasetFor(url: string, label: string): RelayDataset | null {
  const value = `${url} ${label}`.toLowerCase();
  if (/3insti/.test(value)) return "institutional";
  if (/mainboard_margin_balance|tpex_margin_openapi|tpex_margin\b/.test(value)) return "margin";
  if (/margin_sbl/.test(value)) return "sbl_balance";
  if (/short_sell/.test(value)) return "sbl_volume";
  if (/warrant_quts/.test(value)) return "warrant_quotes";
  return null;
}

function normalizePayloadDate(value: unknown) {
  const raw = String(value ?? "").trim();
  if (/^20\d{2}-\d{2}-\d{2}$/.test(raw)) return raw;
  const roc = raw.match(/^(\d{3})(\d{2})(\d{2})$/);
  if (roc) return `${Number(roc[1]) + 1911}-${roc[2]}-${roc[3]}`;
  const compact = raw.match(/^(20\d{2})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const parts = raw.match(/^(\d{2,4})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);
  if (parts) {
    let year = Number(parts[1]);
    if (year < 1911) year += 1911;
    return `${year}-${String(parts[2]).padStart(2, "0")}-${String(parts[3]).padStart(2, "0")}`;
  }
  return null;
}

function firstPayloadDate(body: any) {
  if (Array.isArray(body)) {
    for (const row of body) {
      const date = normalizePayloadDate(row?.Date ?? row?.date ?? row?.TradeDate ?? row?.["日期"] ?? row?.["資料日期"]);
      if (date) return date;
    }
  }
  return normalizePayloadDate(body?.date ?? body?.Date ?? body?.TradeDate ?? body?.["日期"] ?? body?.["資料日期"]);
}

function requireRequestedDate(body: any, requestedTradeDate: string, label: string) {
  const actual = firstPayloadDate(body);
  if (actual && actual !== requestedTradeDate) throw new Error(`${label}_source_date_mismatch:${actual}`);
}

// Any data with individually dated records must prove the date of EVERY row.
function requireEveryRowRequestedDate(body: unknown, tradeDate: string, label: string) {
  if (!Array.isArray(body) || body.length === 0) throw new Error(label + "_exact_date_empty");
  for (let index = 0; index < body.length; index++) {
    const row = body[index];
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      throw new Error(label + "_row_contract_invalid:" + index);
    }
    const date = normalizePayloadDate(
      row.Date ?? row.date ?? row.TradeDate ?? row["日期"] ?? row["資料日期"],
    );
    if (!date) throw new Error(label + "_row_date_missing:" + index);
    if (date !== tradeDate) throw new Error(label + "_source_date_mismatch:" + date + "@" + index);
  }
}

async function relayTradeDate(requestedTradeDate?: string, fetcher: typeof fetch = fetch) {
  if (requestedTradeDate) return requestedTradeDate;
  const latestText = await fetchText(`${RELAY_ROOT}/latest.json`, "TPEX_RELAY_LATEST", {
    headers: { Accept: "application/json", "User-Agent": BROWSER_USER_AGENT },
  }, fetcher);
  let latest: any;
  try {
    latest = JSON.parse(latestText);
  } catch {
    throw new Error("TPEX_RELAY_LATEST_invalid_json");
  }
  if (latest?.schema !== "TPEX_OFFICIAL_RELAY_LATEST_V2" || !/^\d{4}-\d{2}-\d{2}$/.test(String(latest?.trade_date ?? ""))) {
    throw new Error("TPEX_RELAY_LATEST_invalid_contract");
  }
  return String(latest.trade_date);
}

async function loadRelayManifest(tradeDate: string, fetcher: typeof fetch): Promise<RelayManifest> {
  const base = `${RELAY_ROOT}/${tradeDate}`;
  const manifestText = await fetchText(`${base}/manifest.json`, "TPEX_RELAY_MANIFEST", {
    headers: { Accept: "application/json", "User-Agent": BROWSER_USER_AGENT },
  }, fetcher);
  let manifest: RelayManifest;
  try {
    manifest = JSON.parse(manifestText) as RelayManifest;
  } catch {
    throw new Error("TPEX_RELAY_MANIFEST_invalid_json");
  }
  if (manifest.schema !== "TPEX_OFFICIAL_RELAY_V2") throw new Error(`TPEX_RELAY_schema_mismatch:${String((manifest as any)?.schema ?? "missing")}`);
  if (manifest.trade_date !== tradeDate) throw new Error(`TPEX_RELAY_trade_date_mismatch:${manifest.trade_date}`);
  if (manifest.source_owner !== "TPEx") throw new Error(`TPEX_RELAY_source_owner_mismatch:${String(manifest.source_owner)}`);

  return manifest;
}

async function getRelayDataset(dataset: RelayDataset, requestedTradeDate?: string, fetcher: typeof fetch = fetch, verifiedManifest?: RelayManifest) {
  const tradeDate = await relayTradeDate(requestedTradeDate, fetcher);
  const base = `${RELAY_ROOT}/${tradeDate}`;
  const manifest = verifiedManifest ?? await loadRelayManifest(tradeDate, fetcher);
  if (manifest.trade_date !== tradeDate) throw new Error("TPEX_RELAY_trade_date_mismatch");
  const meta = manifest.datasets?.[dataset];
  if (!meta) throw new Error(`TPEX_RELAY_dataset_missing:${dataset}`);
  if (meta.file !== `${dataset}.json`) throw new Error(`TPEX_RELAY_filename_mismatch:${dataset}`);
  if (meta.source_date !== tradeDate) throw new Error(`TPEX_RELAY_source_date_mismatch:${dataset}:${meta.source_date}`);
  if (!Number.isFinite(Number(meta.row_count)) || Number(meta.row_count) <= 0) throw new Error(`TPEX_RELAY_row_count_invalid:${dataset}`);
  if (!/^[0-9a-f]{64}$/i.test(String(meta.sha256 ?? ""))) throw new Error(`TPEX_RELAY_sha_invalid:${dataset}`);

  const payloadTextRaw = await fetchText(`${base}/${meta.file}`, `TPEX_RELAY_${dataset}`, {
    headers: { Accept: "application/json", "User-Agent": BROWSER_USER_AGENT },
  }, fetcher);
  const payloadText = payloadTextRaw.replace(/\s+$/, "");
  const actualSha = await sha256Text(payloadText);
  if (actualSha !== meta.sha256) throw new Error(`TPEX_RELAY_sha_mismatch:${dataset}`);

  let body: any;
  try {
    body = JSON.parse(payloadText);
  } catch {
    throw new Error(`TPEX_RELAY_${dataset}_invalid_json`);
  }
  if (!Array.isArray(body) || body.length !== Number(meta.row_count)) {
    throw new Error(`TPEX_RELAY_row_count_mismatch:${dataset}`);
  }
  requireEveryRowRequestedDate(body, tradeDate, "TPEX_RELAY_" + dataset);
  return body;
}

/** Read only already-published exact-date historical relay evidence. No live
 * TPEx requests, no canonical write, no prior-day substitution. One manifest
 * for the independently validated margin and paired SBL layers. */
export async function getTpexVerifiedRelayCreditHistory(tradeDate: string, wants: {margin: boolean; sbl: boolean}, fetcher: typeof fetch = fetch) {
  const manifest = await loadRelayManifest(tradeDate, fetcher);
  const [margin, sbl] = await Promise.allSettled([
    wants.margin ? getRelayDataset("margin", tradeDate, fetcher, manifest) : Promise.resolve(null),
    wants.sbl ? Promise.all([
      getRelayDataset("sbl_balance", tradeDate, fetcher, manifest),
      getRelayDataset("sbl_volume", tradeDate, fetcher, manifest),
    ]).then(([balance, volume]) => ({balance, volume})) : Promise.resolve(null),
  ]);
  return {
    margin: margin.status === "fulfilled" ? margin.value : null,
    sbl: sbl.status === "fulfilled" ? sbl.value : null,
    errors: [
      ...(margin.status === "rejected" ? ["margin:" + String(margin.reason)] : []),
      ...(sbl.status === "rejected" ? ["sbl:" + String(sbl.reason)] : []),
    ],
  };
}

function rocDate(tradeDate: string) {
  const [year, month, day] = tradeDate.split("-");
  return `${Number(year) - 1911}/${month}/${day}`;
}

function adSlashDate(tradeDate: string) {
  return tradeDate.replace(/-/g, "/");
}

function clean(value: unknown) {
  return String(value ?? "").replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " ").trim();
}

function numeric(value: unknown) {
  const n = Number(clean(value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function legacyRows(body: any, label: string) {
  const rows = Array.isArray(body?.aaData) ? body.aaData.filter(Array.isArray) : [];
  if (!rows.length) throw new Error(`${label}_empty`);
  return rows as any[][];
}

function modernExactDateRows(body: any, tradeDate: string, label: string) {
  const expectedAd = tradeDate.replace(/-/g, "");
  const expectedRoc = rocDate(tradeDate);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(`${label}_root_not_object`);
  if (String(body.date ?? "") !== expectedAd) throw new Error(`${label}_source_date_mismatch:${String(body.date ?? "missing")}`);
  const tables = body.tables;
  if (!Array.isArray(tables) || !tables.length || !tables[0] || typeof tables[0] !== "object") {
    throw new Error(`${label}_tables_missing`);
  }
  const table = tables[0];
  const tableDate = String(table.date ?? "");
  if (tableDate && tableDate !== expectedRoc) throw new Error(`${label}_table_date_mismatch:${tableDate}`);
  const rows = Array.isArray(table.data) ? table.data.filter(Array.isArray) : [];
  if (!rows.length) throw new Error(`${label}_exact_date_empty`);
  return rows as any[][];
}

function normalizeSblRows(dataset: "sbl_balance" | "sbl_volume", rows: any[][], tradeDate: string) {
  if (dataset === "sbl_balance") {
    return rows.filter((row) => row.length > 13 && clean(row[0])).map((row) => ({
      Date: tradeDate,
      SecuritiesCompanyCode: clean(row[0]),
      CompanyName: clean(row[1]),
      SecuritiesBorrowingBalancePreviousDay: row[8],
      SecuritiesBorrowingSale: row[9],
      SecuritiesBorrowingReturn: row[10],
      SecuritiesBorrowingAdjustment: row[11],
      SecuritiesBorrowingBalanceOfTheMarketDay: row[12],
      AvailableVolumesForSBLShortSale: row[13],
    }));
  }
  return rows.filter((row) => row.length > 9 && clean(row[0])).map((row) => ({
    Date: tradeDate,
    SecuritiesCompanyCode: clean(row[0]),
    CompanyName: clean(row[1]),
    SBLVolume: numeric(row[9]) / 1000,
    SBLAmount: null,
  }));
}

function isModernSblSemanticError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /_(?:root_not_object|source_date_mismatch|tables_missing|table_date_mismatch|exact_date_empty)$|_(?:source_date_mismatch|table_date_mismatch):/.test(message);
}

async function getLegacyOfficialWebSblDataset(dataset: "sbl_balance" | "sbl_volume", tradeDate: string) {
  const date = encodeURIComponent(rocDate(tradeDate));
  const url = `https://www.tpex.org.tw/web/stock/margin_trading/margin_sbl/margin_sbl_result.php?l=zh-tw&o=json&d=${date}`;
  const body = await getTpexJsonAny(url, "TPEX_MARGIN_SBL_WEB_JSON");
  const rows = legacyRows(body, "TPEX_MARGIN_SBL_WEB_JSON");
  return normalizeSblRows(dataset, rows, tradeDate);
}

async function getOfficialWebSblDataset(dataset: "sbl_balance" | "sbl_volume", tradeDate: string) {
  const date = encodeURIComponent(adSlashDate(tradeDate));
  const modernUrl = `https://www.tpex.org.tw/www/zh-tw/margin/sbl?date=${date}&id=&response=json`;
  try {
    const body = await getTpexJsonAny(modernUrl, "TPEX_SBL_MODERN_WEB_JSON");
    const rows = modernExactDateRows(body, tradeDate, "TPEX_SBL_MODERN_WEB_JSON");
    const normalized = normalizeSblRows(dataset, rows, tradeDate);
    if (!normalized.length) throw new Error("TPEX_SBL_MODERN_WEB_JSON_exact_date_empty");
    return normalized;
  } catch (modernError) {
    if (isModernSblSemanticError(modernError)) throw modernError;
    try {
      return await getLegacyOfficialWebSblDataset(dataset, tradeDate);
    } catch (legacyError) {
      const modern = modernError instanceof Error ? modernError.message : String(modernError);
      const legacy = legacyError instanceof Error ? legacyError.message : String(legacyError);
      throw new Error(`TPEX_SBL_OFFICIAL_FALLBACK_failed:modern=${modern.slice(0, 160)};legacy=${legacy.slice(0, 160)}`);
    }
  }
}

export async function getTpexJson(url: string, label: string) {
  const requestedTradeDate = getMarketDataCaptureTradeDate();
  try {
    const body = await getTpexJsonAny(url, label);
    if (!Array.isArray(body) || !body.length) throw new Error(`${label}_empty`);
    if (requestedTradeDate) requireRequestedDate(body, requestedTradeDate, label);
    return body;
  } catch (directError) {
    const dataset = relayDatasetFor(url, label);
    if (!dataset) throw directError;
    try {
      const relay = await getRelayDataset(dataset, requestedTradeDate ?? undefined);
      if (requestedTradeDate) requireRequestedDate(relay, requestedTradeDate, `TPEX_RELAY_${dataset}`);
      return relay;
    } catch (relayError) {
      if (requestedTradeDate && (dataset === "sbl_balance" || dataset === "sbl_volume")) {
        try {
          return await getOfficialWebSblDataset(dataset, requestedTradeDate);
        } catch (webError) {
          const direct = directError instanceof Error ? directError.message : String(directError);
          const relay = relayError instanceof Error ? relayError.message : String(relayError);
          const web = webError instanceof Error ? webError.message : String(webError);
          throw new Error(`${label}_all_transports_failed:direct=${direct.slice(0, 160)};relay=${relay.slice(0, 160)};web=${web.slice(0, 160)}`);
        }
      }
      const direct = directError instanceof Error ? directError.message : String(directError);
      const relay = relayError instanceof Error ? relayError.message : String(relayError);
      throw new Error(`${label}_direct_failed:${direct.slice(0, 220)};relay_failed:${relay.slice(0, 220)}`);
    }
  }
}

function officialModernUrl(dataset: "institutional" | "margin", tradeDate: string, gregorian = false) {
  // Preserve the proven ROC route. Gregorian is a bounded transport fallback.
  const date = encodeURIComponent(gregorian ? adSlashDate(tradeDate) : rocDate(tradeDate));
  const suffix = gregorian ? "&response=json" : "&id=&response=json";
  return dataset === "institutional"
    ? "https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=" + date + suffix
    : "https://www.tpex.org.tw/www/zh-tw/margin/balance?date=" + date + suffix;
}

async function loadModernInstitutionalOrMargin(dataset: "institutional" | "margin", tradeDate: string, label: string, fetcher: typeof fetch) {
  try {
    return await getTpexJsonAny(officialModernUrl(dataset, tradeDate), label, fetcher);
  } catch (error) {
    if (!isSourceTransportFailure(error)) throw error;
    return getTpexJsonAny(officialModernUrl(dataset, tradeDate, true), label + "_AD", fetcher);
  }
}

function normalizedOfficialModernRows(dataset: "institutional" | "margin", rows: any[][], tradeDate: string) {
  if (dataset === "institutional") {
    return rows.filter((row) => row.length > 23 && clean(row[0])).map((row) => ({
      Date: tradeDate,
      "證券代號": clean(row[0]),
      "證券名稱": clean(row[1]),
      "外資及陸資買賣超股數": row[10],
      "投信買賣超股數": row[13],
      "自營商買賣超股數": row[22],
      "三大法人買賣超股數": row[23],
    }));
  }
  return rows.filter((row) => row.length > 14 && clean(row[0])).map((row) => ({
    Date: tradeDate,
    "證券代號": clean(row[0]),
    "證券名稱": clean(row[1]),
    "融資前日餘額": row[2],
    "融資今日餘額": row[6],
    "融券前日餘額": row[10],
    "融券今日餘額": row[14],
  }));
}

async function getExactRelayOrOfficialWeb(
  dataset: "institutional" | "margin",
  tradeDate: string,
  directError: unknown,
  fetcher: typeof fetch = fetch,
) {
  try {
    return await getRelayDataset(dataset, tradeDate, fetcher);
  } catch (relayError) {
    const modernLabel = dataset === "institutional" ? "TPEX_3INSTI_MODERN_EXACT_DATE" : "TPEX_MARGIN_MODERN_EXACT_DATE";
    try {
      // The modern date-addressable endpoint proves its date at root/table level.
      const body = await loadModernInstitutionalOrMargin(dataset, tradeDate, modernLabel, fetcher);
      const rows = modernExactDateRows(body, tradeDate, modernLabel);
      const normalized = normalizedOfficialModernRows(dataset, rows, tradeDate);
      if (!normalized.length) throw new Error(modernLabel + "_exact_date_empty");
      return normalized;
    } catch (modernError) {
      const direct = directError instanceof Error ? directError.message : String(directError);
      const relay = relayError instanceof Error ? relayError.message : String(relayError);
      const modern = modernError instanceof Error ? modernError.message : String(modernError);
      if (isModernSblSemanticError(modernError)) {
        throw new Error("TPEX_" + dataset + "_all_transports_failed:direct=" + direct.slice(0, 150) + ";relay=" + relay.slice(0, 150) + ";modern=" + modern.slice(0, 180));
      }
      // Legacy PHP may omit its own date. Never label undated old rows today.
      const date = encodeURIComponent(rocDate(tradeDate));
      const legacyUrl = dataset === "institutional"
        ? "https://www.tpex.org.tw/web/stock/3insti/daily_trade/3itrade_hedge_result.php?l=zh-tw&o=json&se=EW&t=D&d=" + date + "&s=0,asc"
        : "https://www.tpex.org.tw/web/stock/margin_trading/margin_balance/margin_bal_result.php?l=zh-tw&o=json&d=" + date + "&s=0,asc";
      try {
        const legacyBody = await getTpexJsonAny(legacyUrl, "TPEX_" + dataset + "_LEGACY_JSON", fetcher);
        const verifiedDate = firstPayloadDate(legacyBody);
        if (verifiedDate !== tradeDate) throw new Error("legacy_exact_date_unverifiable:" + (verifiedDate ?? "missing"));
        const rows = legacyRows(legacyBody, "TPEX_" + dataset + "_LEGACY_JSON");
        const normalized = normalizedOfficialModernRows(dataset, rows, tradeDate);
        if (!normalized.length) throw new Error("legacy_exact_date_empty");
        return normalized;
      } catch (legacyError) {
        const legacy = legacyError instanceof Error ? legacyError.message : String(legacyError);
        throw new Error("TPEX_" + dataset + "_all_transports_failed:direct=" + direct.slice(0, 150) + ";relay=" + relay.slice(0, 150) + ";modern=" + modern.slice(0, 150) + ";legacy=" + legacy.slice(0, 150));
      }
    }
  }
}

export async function getTpexInstitutionalPayload(tradeDate: string, fetcher: typeof fetch = fetch) {
  const directUrl = "https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading";
  try {
    const body = await getTpexJsonAny(directUrl, "TPEX_3INSTI_OPENAPI", fetcher);
    if (!Array.isArray(body) || !body.length) throw new Error("TPEX_3INSTI_OPENAPI_empty");
    requireEveryRowRequestedDate(body, tradeDate, "TPEX_3INSTI_OPENAPI");
    return body;
  } catch (directError) {
    return getExactRelayOrOfficialWeb("institutional", tradeDate, directError, fetcher);
  }
}

export async function getTpexMarginPayload(tradeDate: string, fetcher: typeof fetch = fetch) {
  const directUrl = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_margin_balance";
  try {
    const body = await getTpexJsonAny(directUrl, "TPEX_MARGIN_OPENAPI", fetcher);
    if (!Array.isArray(body) || !body.length) throw new Error("TPEX_MARGIN_OPENAPI_empty");
    requireEveryRowRequestedDate(body, tradeDate, "TPEX_MARGIN_OPENAPI");
    return body;
  } catch (directError) {
    return getExactRelayOrOfficialWeb("margin", tradeDate, directError, fetcher);
  }
}


/** Exact-date paired SBL evidence for the user-facing on-demand reader.
 * Never combine a stale or undated leg with a verified leg. The modern
 * date-addressed response can supply both legs without inventing SBLAmount.
 */
export async function getTpexSblPayload(tradeDate: string, fetcher: typeof fetch = fetch) {
  try {
    const [balance, volume] = await Promise.all([
      getTpexJsonAny("https://www.tpex.org.tw/openapi/v1/tpex_margin_sbl", "TPEX_SBL_BALANCE_OPENAPI", fetcher),
      getTpexJsonAny("https://www.tpex.org.tw/openapi/v1/tpex_short_sell", "TPEX_SBL_VOLUME_OPENAPI", fetcher),
    ]);
    requireEveryRowRequestedDate(balance, tradeDate, "TPEX_SBL_BALANCE_OPENAPI");
    requireEveryRowRequestedDate(volume, tradeDate, "TPEX_SBL_VOLUME_OPENAPI");
    return { balance, volume };
  } catch (directError) {
    try {
      const [balance, volume] = await Promise.all([
        getRelayDataset("sbl_balance", tradeDate, fetcher),
        getRelayDataset("sbl_volume", tradeDate, fetcher),
      ]);
      return { balance, volume };
    } catch (relayError) {
      try {
        const url = "https://www.tpex.org.tw/www/zh-tw/margin/sbl?date=" + encodeURIComponent(adSlashDate(tradeDate)) + "&id=&response=json";
        const body = await getTpexJsonAny(url, "TPEX_SBL_PAIR_MODERN", fetcher);
        const rows = modernExactDateRows(body, tradeDate, "TPEX_SBL_PAIR_MODERN");
        const balance = normalizeSblRows("sbl_balance", rows, tradeDate);
        const volume = normalizeSblRows("sbl_volume", rows.filter(row => row.length > 13), tradeDate);
        requireEveryRowRequestedDate(balance, tradeDate, "TPEX_SBL_BALANCE_MODERN");
        requireEveryRowRequestedDate(volume, tradeDate, "TPEX_SBL_VOLUME_MODERN");
        return { balance, volume };
      } catch (modernError) {
        throw new Error("TPEX_SBL_PAIR_ALL_TRANSPORTS_FAILED:direct=" + String(directError).slice(0, 180) + ";relay=" + String(relayError).slice(0, 180) + ";modern=" + String(modernError).slice(0, 180));
      }
    }
  }
}

/** Exact-date TPEx warrant quotes from the verified official relay.
 * Direct TPEx OpenAPI from Cloudflare egress is answered 302 -> /errors by
 * the TPEx WAF (same for institutional/margin/SBL, which is why those
 * datasets are relay-backed); the warrant dataset was the only family chip
 * layer without a relay leg, so it stayed PENDING in the Worker while the
 * identical official URL returned 200 from non-Cloudflare egress. The relay
 * payload is captured from the official tpex_warrant_quts endpoint by the
 * existing GitHub-hosted relay runner and is only accepted here with a
 * matching manifest (schema/trade_date/source_owner), SHA-256, row count,
 * and every row dated exactly `tradeDate`. No WAF bypass: the Worker never
 * follows the 302 and never disguises its egress. */
export async function getTpexWarrantQuotesRelayPayload(tradeDate: string, fetcher: typeof fetch = fetch) {
  return getRelayDataset("warrant_quotes", tradeDate, fetcher);
}
