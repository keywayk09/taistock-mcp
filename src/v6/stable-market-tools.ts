import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  arr,
  fetchJson,
  fugle,
  normalizeQuote,
  rec,
  round,
  type Obj,
} from "./common";
import { probeGitHubDataRead } from "./github-user-data";
import { loadTpexCompanyMasterWithFallback, loadTpexCompanyMasterJson, loadTpexCompanyMasterRelay, createTpexSnapshotLoader, createTpexMasterSessionLoader, TPEX_FALLBACK_MINIMUM, transportOnlyMasterFailure } from "./tpex-company-master-recovery";
import { loadFreshTpexQuotes, loadTpexMasterSnapshot, persistTpexMasterSnapshot } from "./tpex-company-master-store";
import { resolveScopedMarketRankings } from "./scoped-market-ranking";
import { aggregateMarket, regimeFromAggregate } from "./market-breadth";
import { inspectMarketSnapshotDate, taipeiSnapshotDate, normalizeSnapshotDate } from "./market-snapshot-date";
import { loadTwseDatedMarket, selectTwseDatedSnapshot } from "./twse-dated-market-fallback";
import { loadMisRowsWithIdentityRecovery } from "./mis-row-identity-recovery";
import { loadTpexTradeStatus } from "./tpex-trade-status";
import { loadOfficialIsinSnapshot, selectListedIsinFallback } from "./official-isin-mis";
import { isOrdinaryStock, normalizeMisOtcRow, rankingRows, inspectMarketPriceQuality, type MisPriceStatus } from "./mis-price-identity";
import { optionalCompletedSessionRanking, loadSharedReadonlyCompletedSession, completedSessionDisplayRows, COMPLETED_SESSION_DISPLAY_MAX_WAIT_MS } from "./tpex-official-daily-snapshot";
import { isTpexCloseWindow } from "./tpex-official-close";
import { boundedOptionalRead } from "./bounded-optional-read";
import { marketPriceCoverage } from "./market-price-coverage";

/**
 * Full-market source contract with the owner-authorized exact-date ISIN/MIS extension (PR279).
 *
 * Required market-wide path:
 * - TWSE quotes: TWSE OpenAPI STOCK_DAY_ALL
 * - TPEx universe: MOPSFIN t187ap03_O.csv
 * - TPEx quotes: TWSE MIS otc_<symbol>.tw batches
 * - TPEx master outage: same-day TWSE ISIN ordinary-stock universe, then MIS OTC.
 * - Stale listed daily table: same-day TWSE ISIN ordinary-stock universe, then MIS TSE.
 * - Listed ISIN roster unavailable: independently exact-date TWSE listed company JSON, then the same MIS TSE census.
 * The existing wire contract ID remains compatible; source providers identify the extension.
 *
 * Fugle market snapshots/rankings and FinMind are intentionally NOT required
 * for market-wide scanning. They previously failed from Cloudflare egress with
 * 403 / invalid-token errors and must not be reintroduced into this required
 * path without an explicit source-contract migration and regression test.
 */
export const STABLE_MARKET_TOOLS_VERSION = "stable-market-tools/v1.0.0";
export const STABLE_MARKET_SOURCE_CONTRACT = "tw-full-market-source-contract/v1.0.0";

const TWSE_QUOTES_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";
const MOPSFIN_TWSE_COMPANIES_CSV = "https://mopsfin.twse.com.tw/opendata/t187ap03_L.csv";
const MOPSFIN_TPEX_COMPANIES_CSV = "https://mopsfin.twse.com.tw/opendata/t187ap03_O.csv";
const TWSE_MIS_URL = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp";
const CBC_FX_DAILY = "https://cpx.cbc.gov.tw/api/OpenData/FTDOpenData_Day";
const USER_AGENT = "taistock-mcp-stable-market/1.0 (+https://github.com/keywayk09/taistock-mcp)";
const MIS_BATCH_SIZE = 100;
// Keep one of Cloudflare's six simultaneous outbound connections available for
// the parallel TWSE quote request while reducing nine OTC batches to two waves.
const MIS_MAX_CONCURRENCY = 5;
const MIN_COVERAGE = { TWSE: 400, TPEx: 250 } as const;
// A low absolute floor protects against total source loss, while the dynamic
// TPEx completeness ratio prevents a fulfilled-but-truncated MIS response from
// being mistaken for a complete market. Clean Production probes currently
// normalize 887 of 890 ordinary-stock symbols (>99.6%).
const MIN_TPEX_COMPLETENESS_RATIO = 0.98;
const CACHE_TTL_MS = 15_000;

type StableMarket = "TWSE" | "TPEx";
type LegacyMarket = "TSE" | "OTC";

export type StableSnapshotRow = {
  market: StableMarket;
  symbol: string;
  name: string;
  sector: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  price_status?: MisPriceStatus;
  previous_close: number | null;
  change: number | null;
  change_percent: number | null;
  trade_volume: number | null;
  trade_value: number | null;
  last_updated: string | null;
  source: string;
  trade_value_basis: "official" | "last_x_volume_estimate" | "unavailable" | "no_trade";
};

export type MarketSnapshot = {
  market: StableMarket;
  provider: string;
  rows: StableSnapshotRow[];
  raw_count: number;
  normalized_count: number;
  expected_roster_count?: number;
  errors: string[];
  fallback_errors?: string[];
};

export type StableMarketUniverse = {
  version: string;
  source_contract: string;
  retrieved_at: string;
  TWSE: MarketSnapshot;
  TPEx: MarketSnapshot;
  rows: StableSnapshotRow[];
  usable: boolean;
  optional_metadata_errors: string[];
};

type CompanyMeta = { symbol: string; name: string; sector: string };

let cachedUniverse: { at: number; value: StableMarketUniverse } | null = null;
let inflightUniverse: Promise<StableMarketUniverse> | null = null;

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function normalizedKey(value: string) {
  return value.toLowerCase().replace(/[\s_()（）%％:：/\\.\-]/g, "");
}

function numberValue(value: unknown): number | null {
  const text = String(value ?? "").trim();
  if (!text || text === "-" || text === "--" || text === "N/A") return null;
  const parsed = Number(text.replace(/,/g, "").replace(/[+Xx]/g, "").replace(/%$/, ""));
  return Number.isFinite(parsed) ? parsed : null;
}


function rowsFromBody(body: unknown): Obj[] {
  if (Array.isArray(body)) return body.map(rec);
  const root = rec(body);
  if (Array.isArray(root.data)) return root.data.map(rec);
  const nested = rec(root.data);
  if (Array.isArray(nested.data)) return nested.data.map(rec);
  if (Array.isArray(nested.quotes)) return nested.quotes.map(rec);
  if (Array.isArray(root.quotes)) return root.quotes.map(rec);
  return [];
}

function objectPick(row: Obj, aliases: string[]) {
  for (const alias of aliases) {
    const value = row[alias];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  const keys = Object.keys(row);
  for (const alias of aliases) {
    const target = normalizedKey(alias);
    const exact = keys.find((key) => normalizedKey(key) === target);
    if (exact) return row[exact];
  }
  for (const alias of aliases) {
    const target = normalizedKey(alias);
    const fuzzy = keys.find((key) => normalizedKey(key).includes(target));
    if (fuzzy) return row[fuzzy];
  }
  return null;
}

function parseCsv(text: string) {
  const input = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < input.length; index++) {
    const ch = input[index];
    if (quoted) {
      if (ch === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      field = "";
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
    } else if (ch !== "\r") field += ch;
  }
  if (field.length || row.length) {
    row.push(field.trim());
    if (row.some((value) => value.length > 0)) rows.push(row);
  }
  return rows;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 10_000) {
  // The signal remains active while callers consume the response body.
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

async function loadCompanyMaster(url: string, market: StableMarket, timeoutMs = 10_000) {
  const response = await fetchWithTimeout(url, {
    redirect: "manual",
    headers: {
      Accept: "text/csv,text/plain,*/*",
      "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
      "User-Agent": USER_AGENT,
    },
  }, timeoutMs);
  const location = response.headers.get("location");
  const text = await response.text();
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`MOPSFIN ${market} company CSV HTTP ${response.status} redirect blocked${location ? ` -> ${location}` : ""}`);
  }
  if (!response.ok) throw new Error(`MOPSFIN ${market} company CSV HTTP ${response.status}: ${text.slice(0, 180)}`);
  const table = parseCsv(text);
  if (table.length < 2) throw new Error(`MOPSFIN ${market} company CSV empty`);
  const header = table[0].map((value) => value.trim());
  const findIndex = (names: string[]) => header.findIndex((value) => names.some((name) => normalizedKey(value).includes(normalizedKey(name))));
  const symbolIndex = findIndex(["公司代號", "證券代號"]);
  const shortNameIndex = findIndex(["公司簡稱", "證券簡稱"]);
  const fullNameIndex = findIndex(["公司名稱", "證券名稱"]);
  const sectorIndex = findIndex(["產業別", "產業類別", "產業"]);
  const universe = table.slice(1).flatMap((cells) => {
    const symbol = String(cells[symbolIndex >= 0 ? symbolIndex : 1] ?? "").trim();
    const name = String(cells[shortNameIndex >= 0 ? shortNameIndex : (fullNameIndex >= 0 ? fullNameIndex : 2)] ?? "").trim();
    if (!isOrdinaryStock(symbol, name)) return [];
    return [{ symbol, name, sector: sectorIndex >= 0 ? String(cells[sectorIndex] ?? "").trim() : "" } satisfies CompanyMeta];
  });
  const deduped = new Map(universe.map((item) => [item.symbol, item]));
  return [...deduped.values()];
}

async function loadTwseOpenApi(meta: Map<string, CompanyMeta>): Promise<MarketSnapshot> {
  try {
    const response = await fetchWithTimeout(TWSE_QUOTES_URL, {
      redirect: "manual",
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
    }, 5_000);
    const text = await response.text();
    if (!response.ok) throw new Error(`TWSE OpenAPI HTTP ${response.status}: ${text.slice(0, 180)}`);
    const raw = rowsFromBody(JSON.parse(text));
    const rows = raw.flatMap((item) => {
      const symbol = String(objectPick(item, ["Code", "證券代號", "股票代號", "代號"]) ?? "").trim();
      const fallbackMeta = meta.get(symbol);
      const name = String(objectPick(item, ["Name", "證券名稱", "股票名稱", "名稱"]) ?? fallbackMeta?.name ?? "").trim();
      if (!isOrdinaryStock(symbol, name)) return [];
      const close = numberValue(objectPick(item, ["ClosingPrice", "Close", "收盤價", "收盤"]));
      if (close == null || close <= 0) return [];
      const change = numberValue(objectPick(item, ["Change", "ChangeAmount", "漲跌價差", "漲跌"]));
      const previous = change == null ? null : close - change;
      const tradeValue = numberValue(objectPick(item, ["TradeValue", "TradingValue", "TradingAmount", "成交金額", "成交值"])) ?? 0;
      return [{
        market: "TWSE" as const,
        symbol,
        name,
        sector: fallbackMeta?.sector ?? "",
        open: numberValue(objectPick(item, ["OpeningPrice", "Open", "開盤價"])),
        high: numberValue(objectPick(item, ["HighestPrice", "High", "最高價"])),
        low: numberValue(objectPick(item, ["LowestPrice", "Low", "最低價"])),
        close,
        previous_close: previous,
        change,
        change_percent: previous != null && previous > 0 ? round((close / previous - 1) * 100, 2) : null,
        trade_volume: numberValue(objectPick(item, ["TradeVolume", "TradingShares", "成交股數", "成交量"])),
        trade_value: tradeValue,
        last_updated: String(objectPick(item, ["Date", "TradeDate", "日期"]) ?? "").trim() || null,
        source: "TWSE OpenAPI STOCK_DAY_ALL",
        trade_value_basis: "official" as const,
      } satisfies StableSnapshotRow];
    });
    return {
      market: "TWSE",
      provider: "TWSE_OPENAPI_STOCK_DAY_ALL",
      rows,
      raw_count: raw.length,
      normalized_count: rows.length,
      errors: rows.length >= MIN_COVERAGE.TWSE ? [] : [`TWSE OpenAPI coverage only ${rows.length}`],
    };
  } catch (error) {
    return { market: "TWSE", provider: "UNAVAILABLE", rows: [], raw_count: 0, normalized_count: 0, errors: [errorText(error)] };
  }
}

// Retain the production entry point and existing coverage threshold.
export async function selectTwseOfficialSnapshot(
  primary: MarketSnapshot, meta: Map<string, CompanyMeta>, now = Date.now(),
  loader = loadTwseDatedMarket,
): Promise<MarketSnapshot> {
  return selectTwseDatedSnapshot(primary, meta, MIN_COVERAGE.TWSE, now, loader);
}

async function loadTwseOfficial(meta: Map<string, CompanyMeta>, beforeMis=async()=>{}): Promise<MarketSnapshot> {
  const primary=await selectTwseOfficialSnapshot(await loadTwseOpenApi(meta), meta);
  const now=Date.now(),date=taipeiSnapshotDate(now);
  const local=new Date(now+8*3600000),hour=local.getUTCHours();
  // MIS is not a substitute for a previous-session official daily table outside
  // the daytime trading window; the dated official after-close source stays first.
  if(local.getUTCDay()===0||local.getUTCDay()===6||hour<9||hour>=17)return primary;
  return selectListedIsinFallback(primary,date,async()=>{
    await beforeMis();
    return loadOfficialIsinSnapshot("tse",date);
  });
}

function chunked<T>(items: T[], size: number) {
  const output: T[][] = [];
  for (let index = 0; index < items.length; index += size) output.push(items.slice(index, index + size));
  return output;
}

async function fetchMisOtcBatch(symbols: string[], timeoutMs: number): Promise<Obj[]> {
  const url = new URL(TWSE_MIS_URL);
  url.searchParams.set("ex_ch", symbols.map((symbol) => `otc_${symbol}.tw`).join("|"));
  url.searchParams.set("json", "1");
  url.searchParams.set("delay", "0");
  url.searchParams.set("_", String(Date.now()));
  const response = await fetchWithTimeout(url.toString(), {
    headers: {
      Accept: "application/json,text/plain,*/*",
      "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
      Referer: "https://mis.twse.com.tw/stock/index.jsp",
      "User-Agent": USER_AGENT,
    },
  }, timeoutMs);
  const text = await response.text();
  if (!response.ok) throw new Error(`TWSE MIS OTC HTTP ${response.status}: ${text.slice(0, 180)}`);
  let body: any;
  try { body = JSON.parse(text); }
  catch { throw new Error("TWSE MIS OTC returned invalid JSON"); }
  if (String(body?.rtcode ?? "") !== "0000") {
    throw new Error(`TWSE MIS OTC rtcode=${String(body?.rtcode)} ${String(body?.rtmessage ?? "")}`);
  }
  if (!Array.isArray(body?.msgArray) || body.msgArray.some((row: unknown)=>!row||typeof row!=="object"||Array.isArray(row))) throw new Error("TWSE MIS OTC response schema");
  return (body.msgArray as unknown[]).map(rec);
}


async function loadTpexMopsMis(universe: CompanyMeta[]): Promise<MarketSnapshot> {
  try {
    if (universe.length < MIN_COVERAGE.TPEx) throw new Error(`MOPSFIN TPEx ordinary-stock universe only ${universe.length}`);
    const meta = new Map(universe.map((item) => [item.symbol, item]));
    const batches = chunked(universe.map((item) => item.symbol), MIS_BATCH_SIZE);
    const result=await loadMisRowsWithIdentityRecovery<Obj,StableSnapshotRow>(batches,MIS_MAX_CONCURRENCY,fetchMisOtcBatch,item=>{
      const fallback=meta.get(String(item.c??"").trim());
      return fallback?normalizeMisOtcRow(item,fallback):null;
    },"otc",taipeiSnapshotDate(),Date.now,loadTpexTradeStatus);
    const {rows,errors}=result;
    const completenessRatio = universe.length ? rows.length / universe.length : 0;
    if (rows.length < MIN_COVERAGE.TPEx) errors.push(`MOPSFIN+MIS normalized TPEx coverage only ${rows.length}/${universe.length}`);
    if (completenessRatio < MIN_TPEX_COMPLETENESS_RATIO) {
      errors.push(`MOPSFIN+MIS TPEx completeness ${(completenessRatio * 100).toFixed(2)}% (${rows.length}/${universe.length}) below ${(MIN_TPEX_COMPLETENESS_RATIO * 100).toFixed(0)}%`);
    }
    return {
      market: "TPEx",
      provider: rows.length ? "MOPSFIN_COMPANY_MASTER_MIS_OTC" : "UNAVAILABLE",
      rows,
      raw_count: result.raw_count,
      normalized_count: rows.length,
      expected_roster_count: universe.length,
      errors,
      fallback_errors: result.fallback_errors,
    };
  } catch (error) {
    return { market: "TPEx", provider: "UNAVAILABLE", rows: [], raw_count: 0, normalized_count: 0, errors: [errorText(error)] };
  }
}

let persistentMasterEnv: Env | null = null;
type SharedMasterLoader = () => Promise<Awaited<ReturnType<ReturnType<typeof createTpexMasterSessionLoader>>>>;
const sharedMasterLoaders = new WeakMap<object, SharedMasterLoader>();
let transientMasterLoader: SharedMasterLoader | null = null;
function createSharedMasterLoader(env: Env | null): SharedMasterLoader {
  const inMemory = createTpexMasterSessionLoader(expectedDate => loadTpexCompanyMasterWithFallback(
    () => loadCompanyMaster(MOPSFIN_TPEX_COMPANIES_CSV, "TPEx", 4_000),
    () => loadTpexCompanyMasterJson(expectedDate, fetch, 3_000),
    TPEX_FALLBACK_MINIMUM,
    () => loadTpexCompanyMasterRelay(expectedDate),
  ));
  return async () => {
    const date = taipeiSnapshotDate();
    try {
      const master = await inMemory();
      if (env && (env.GITHUB_DATA_TOKEN || env.GITHUB_TOKEN) && master.cache_status === "FRESH") {
        await persistTpexMasterSnapshot(env, {
          session_date: date, captured_at: new Date().toISOString(), source: master.source,
          primary_error: master.primary_error, rows: master.rows,
        }, TPEX_FALLBACK_MINIMUM);
      }
      return master;
    } catch (error) {
      if (!env || !transportOnlyMasterFailure(error)) throw error;
      const persisted = await loadTpexMasterSnapshot(env, date, { minimum: TPEX_FALLBACK_MINIMUM });
      if (!persisted) throw error;
      return {
        rows: persisted.rows, source: persisted.source, primary_error: persisted.primary_error,
        cache_status: "RECOVERY" as const, cache_age_ms: Date.now() - Date.parse(persisted.captured_at),
        refresh_error: errorText(error),
      };
    }
  };
}
function loadSharedTpexMaster() {
  if (!persistentMasterEnv) {
    transientMasterLoader ??= createSharedMasterLoader(null);
    return transientMasterLoader();
  }
  let loader = sharedMasterLoaders.get(persistentMasterEnv);
  if (!loader) {
    loader = createSharedMasterLoader(persistentMasterEnv);
    sharedMasterLoaders.set(persistentMasterEnv, loader);
  }
  return loader();
}
async function loadTpexSnapshot():Promise<MarketSnapshot>{
  try{
    const master=await loadSharedTpexMaster();
    const snapshot=await loadFreshTpexQuotes(master, loadTpexMopsMis);
    if(master.source!=="MOPSFIN"){
      snapshot.provider=snapshot.rows.length?master.source+"_COMPANY_MASTER_MIS_OTC":"UNAVAILABLE";
      snapshot.rows=snapshot.rows.map(row=>({...row,source:master.source+" official company master + TWSE MIS OTC quotes"}));
      snapshot.fallback_errors=[...(snapshot.fallback_errors??[]), "MOPSFIN_PRIMARY:"+master.primary_error];
    }
    if(master.cache_status!=="FRESH"){
      snapshot.fallback_errors=[...(snapshot.fallback_errors??[]),"MASTER_METADATA_"+master.cache_status+":"+master.cache_age_ms+"ms",...(master.refresh_error?[master.refresh_error]:[])];
    }
    return snapshot;
  }catch(error){
    // The legacy master chain failed before quotes. Do not run a second full
    // MIS census just because a quote batch was incomplete.
    const primaryError=errorText(error);
    try{
      const backup=await loadOfficialIsinSnapshot("otc",taipeiSnapshotDate());
      return {...backup,fallback_errors:[...(backup.fallback_errors??[]),"TPEX_LEGACY_MASTER:"+primaryError]};
    }catch(fallback){
      return {market:"TPEx",provider:"UNAVAILABLE",rows:[],raw_count:0,normalized_count:0,errors:[primaryError,"TPEX_ISIN_FALLBACK:"+errorText(fallback)]};
    }
  }
}
const loadSharedTpexSnapshot=createTpexSnapshotLoader(loadTpexSnapshot,
  (snapshot,date)=>snapshot.errors.length===0&&snapshot.normalized_count>=MIN_COVERAGE.TPEx
    &&inspectMarketSnapshotDate(snapshot.rows,date).current_date_eligible,CACHE_TTL_MS);
async function buildStableMarketUniverse(force=false): Promise<StableMarketUniverse> {
  const optionalMetadataErrors: string[] = [];
  // Start OTC immediately; optional listed metadata must not delay OTC.
  const otcPromise=loadSharedTpexSnapshot(force);
  const listedPromise=loadCompanyMaster(MOPSFIN_TWSE_COMPANIES_CSV,"TWSE").catch(error=>{
    optionalMetadataErrors.push("TWSE company metadata:"+errorText(error));return [] as CompanyMeta[];
  }).then(meta=>loadTwseOfficial(new Map(meta.map(item=>[item.symbol,item])),async()=>{await otcPromise;}));
  const [twse,tpex]=await Promise.all([listedPromise,otcPromise]);
  if(tpex.errors.length)optionalMetadataErrors.push(...tpex.errors.map(error=>"TPEx company universe:"+error));
  return {
    version: STABLE_MARKET_TOOLS_VERSION,
    source_contract: STABLE_MARKET_SOURCE_CONTRACT,
    retrieved_at: new Date().toISOString(),
    TWSE: twse,
    TPEx: tpex,
    rows: [...twse.rows, ...tpex.rows],
    usable: twse.normalized_count >= MIN_COVERAGE.TWSE
      && tpex.normalized_count >= MIN_COVERAGE.TPEx
      && twse.errors.length === 0
      && tpex.errors.length === 0,
    optional_metadata_errors: optionalMetadataErrors,
  };
}

export async function loadStableMarketUniverse(force = false) {
  const now = Date.now();
  if (!force && cachedUniverse && now - cachedUniverse.at < CACHE_TTL_MS) return cachedUniverse.value;
  if (inflightUniverse) return inflightUniverse;
  inflightUniverse = buildStableMarketUniverse(force);
  try {
    const value = await inflightUniverse;
    if (value.usable) cachedUniverse = { at: Date.now(), value };
    return value;
  } finally {
    inflightUniverse = null;
  }
}

export function stableUniverseDateQuality(universe: StableMarketUniverse, expectedDate = taipeiSnapshotDate()) {
  const listed = inspectMarketSnapshotDate(universe.TWSE.rows, expectedDate);
  const otc = inspectMarketSnapshotDate(universe.TPEx.rows, expectedDate);
  return { expected_date: expectedDate, listed, otc, current_date_eligible: universe.usable && listed.current_date_eligible && otc.current_date_eligible };
}

function marketRows(universe: StableMarketUniverse, legacyMarket: LegacyMarket) {
  return legacyMarket === "TSE" ? universe.TWSE.rows : universe.TPEx.rows;
}

export function stableUniversePriceQuality(universe: StableMarketUniverse) {
  const listed=inspectMarketPriceQuality(universe.TWSE.rows,0.98,universe.TWSE.expected_roster_count);
  const otc=inspectMarketPriceQuality(universe.TPEx.rows,0.98,universe.TPEx.expected_roster_count);
  return {listed,otc,price_eligible:universe.usable&&listed.price_eligible&&otc.price_eligible};
}

function sectorAggregation(rows: StableSnapshotRow[], topN: number) {
  const groups = new Map<string, StableSnapshotRow[]>();
  for (const row of rows) {
    const sector = row.sector.trim();
    if (!sector) continue;
    const list = groups.get(sector) ?? [];
    list.push(row);
    groups.set(sector, list);
  }
  const sectors = [...groups.entries()].map(([sector, stocks]) => {
    const liquid = stocks.filter((row) => row.change_percent != null && row.trade_value != null && (row.trade_volume ?? 0) > 0);
    if (!liquid.length) return null;
    const average = liquid.reduce((sum, row) => sum + Number(row.change_percent ?? 0), 0) / liquid.length;
    const weight = liquid.reduce((sum, row) => sum + (row.trade_value ?? 0), 0);
    const weighted = weight > 0
      ? liquid.reduce((sum, row) => sum + Number(row.change_percent ?? 0) * (row.trade_value ?? 0), 0) / weight
      : average;
    return {
      sector,
      stock_count: liquid.length,
      average_change_percent: round(average, 2),
      value_weighted_change_percent: round(weighted, 2),
      advancers: liquid.filter((row) => Number(row.change_percent ?? 0) > 0).length,
      decliners: liquid.filter((row) => Number(row.change_percent ?? 0) < 0).length,
      trade_value: weight,
      leaders: [...liquid].sort((a, b) => Number(b.change_percent ?? 0) - Number(a.change_percent ?? 0)).slice(0, 5),
    };
  }).filter((row): row is NonNullable<typeof row> => row !== null && row.stock_count >= 2);
  return {
    strongest: [...sectors].sort((a, b) => b.value_weighted_change_percent - a.value_weighted_change_percent).slice(0, topN),
    weakest: [...sectors].sort((a, b) => a.value_weighted_change_percent - b.value_weighted_change_percent).slice(0, topN),
  };
}


async function healthData(env: Env, testSymbol: string) {
  // Finish the shared market scan before launching ancillary probes so they
  // cannot compete with the five MIS batches for Worker connection slots.
  const stablePromise = loadStableMarketUniverse();
  await stablePromise.catch(() => undefined);
  const requiredChecks = [
    { source: "GitHub", run: async () => probeGitHubDataRead(env) },
    { source: "Fugle", run: async () => {
      const started = Date.now();
      const quote = normalizeQuote(await fugle(env, `/intraday/quote/${testSymbol}`), testSymbol);
      return { latency_ms: Date.now() - started, latest: quote.last_updated, symbol: quote.symbol, role: "single_stock_realtime" };
    } },
    { source: "CBC", run: async () => {
      const response = await fetchJson(CBC_FX_DAILY, { headers: { Accept: "application/json" } }, "CBC");
      return { latency_ms: response.latency_ms, rows: arr(response.body).length, role: "macro_optional_to_stock_scan" };
    } },
  ];
  const settled = await Promise.allSettled(requiredChecks.map((check) => check.run()));
  const data: any[] = settled.map((result, index) => result.status === "fulfilled"
    ? { source: requiredChecks[index].source, required: true, status: "ok", ...result.value }
    : { source: requiredChecks[index].source, required: true, status: "error", error: errorText(result.reason) });

  let stable: StableMarketUniverse;
  try {
    stable = await stablePromise;
    data.push({
      source: "TWSE",
      required: true,
      status: stable.TWSE.normalized_count >= MIN_COVERAGE.TWSE && stable.TWSE.errors.length === 0 ? "ok" : "error",
      provider: stable.TWSE.provider,
      rows: stable.TWSE.normalized_count,
      errors: stable.TWSE.errors,
      role: "full_market_listed",
    });
    data.push({
      source: "TPEx",
      required: true,
      status: stable.TPEx.normalized_count >= MIN_COVERAGE.TPEx && stable.TPEx.errors.length === 0 ? "ok" : "error",
      provider: stable.TPEx.provider,
      rows: stable.TPEx.normalized_count,
      errors: stable.TPEx.errors,
      role: "full_market_otc",
    });
  } catch (error) {
    const message = errorText(error);
    data.push({ source: "TWSE", required: true, status: "error", error: message, role: "full_market_listed" });
    data.push({ source: "TPEx", required: true, status: "error", error: message, role: "full_market_otc" });
    stable = {
      version: STABLE_MARKET_TOOLS_VERSION,
      source_contract: STABLE_MARKET_SOURCE_CONTRACT,
      retrieved_at: new Date().toISOString(),
      TWSE: { market: "TWSE", provider: "UNAVAILABLE", rows: [], raw_count: 0, normalized_count: 0, errors: [message] },
      TPEx: { market: "TPEx", provider: "UNAVAILABLE", rows: [], raw_count: 0, normalized_count: 0, errors: [message] },
      rows: [], usable: false, optional_metadata_errors: [],
    };
  }

  data.push({
    source: "FinMind",
    required: false,
    status: "not_required",
    role: "optional_legacy_enrichment",
    note: "FinMind token is intentionally outside the frozen full-market scan contract; an invalid token cannot degrade market-wide scanning.",
  });
  const core = data.filter((row) => row.required === true);
  const overall = core.every((row) => row.status === "ok") ? "healthy" : core.some((row) => row.status === "ok") ? "degraded" : "down";
  return {
    checked_at: new Date().toISOString(),
    overall,
    version: STABLE_MARKET_TOOLS_VERSION,
    source_contract: STABLE_MARKET_SOURCE_CONTRACT,
    full_market_usable: stable.usable,
    coverage_only: true,
    price_quality: stableUniversePriceQuality(stable),
    decision_eligible: stableUniverseDateQuality(stable).current_date_eligible&&stableUniversePriceQuality(stable).price_eligible,
    date_quality: stableUniverseDateQuality(stable),
    current_date_eligible: stableUniverseDateQuality(stable).current_date_eligible,
    data,
    retired_required_dependencies: {
      fugle_market_rankings: "RETIRED_FROM_REQUIRED_PATH",
      fugle_full_market_snapshot: "RETIRED_FROM_REQUIRED_PATH",
      finmind_market_scan: "RETIRED_FROM_REQUIRED_PATH",
      direct_tpex_openapi_quotes: "RETIRED_FROM_REQUIRED_PATH",
    },
  };
}

// Display-only ranking requests do not require the unrequested market.
async function loadScopedMarket(market: LegacyMarket): Promise<MarketSnapshot> {
  if (market === "TSE") {
    // Display ranking does not depend on optional sector metadata.
    return loadTwseOfficial(new Map());
  }
  return loadSharedTpexSnapshot();
}

export async function loadScopedMarketRankings(
  markets: LegacyMarket[],
  ranking: "gainers" | "losers" | "volume" | "value",
  topN: number,
  loader: (market: LegacyMarket) => Promise<MarketSnapshot> = loadScopedMarket,
) {
  const requestStarted=performance.now();
  const responseBudget=markets.includes("TSE")?95_000:55_000;
  const defaultLoader=loader===loadScopedMarket;
  // A two-market request shares OTC work and sequences listed MIS fallback,
  // so the existing five-way OTC fan-out cannot compete with three listed calls.
  if(loader===loadScopedMarket&&markets.includes("TSE")&&markets.includes("OTC")){
    const otc=loadSharedTpexSnapshot();
    loader=market=>market==="OTC"?otc:loadTwseOfficial(new Map(),async()=>{await otc;});
  }
  const qualityByMarket=new Map<LegacyMarket,ReturnType<typeof inspectMarketPriceQuality>>();
  const result = await resolveScopedMarketRankings(markets, MIN_COVERAGE, async market=>{
    const snapshot=await loader(market);
    qualityByMarket.set(market,inspectMarketPriceQuality(snapshot.rows,0.98,snapshot.expected_roster_count));
    return snapshot;
  }, rows => rankingRows(rows, ranking, topN),taipeiSnapshotDate(),{TSE:95_000,OTC:55_000});
  const results=result.results.map(row=>{
    const price_quality=qualityByMarket.get(row.market)??null;
    const metricReady=price_quality!==null&&(ranking==="volume"?price_quality.volume_eligible:price_quality.price_eligible);
    const ranking_eligible=row.status==="READY"&&metricReady;
    const partial=row.status==="READY"&&!metricReady;
    const historicalPartial=row.status==="HISTORICAL_ONLY"&&!metricReady;
    return {...row,price_quality,ranking_eligible,decision_eligible:ranking_eligible&&price_quality?.price_eligible===true,
      status:partial?"PARTIAL":row.status,
      data:partial?null:row.data,historical_data:historicalPartial?null:row.historical_data,
      ...(partial?{partial_data:row.data,errors:[...row.errors,"RANKING_METRIC_COVERAGE_INCOMPLETE"]}:{}),
      ...(historicalPartial?{partial_historical_data:row.historical_data}:{}),
    };
  });
  // Optional after-close display is isolated from current quote eligibility.
  // Only the real default reader may trigger external I/O, never fixture loaders.
  const otc=results.find(row=>row.market==="OTC");
  const remainingDisplayBudget=responseBudget-(performance.now()-requestStarted);
  const completedSession=defaultLoader&&otc?await optionalCompletedSessionRanking(result.requested_date,ranking,topN,otc.ranking_eligible,undefined,undefined,remainingDisplayBudget):null;
  const ready=results.filter(row=>row.status==="READY").length;
  const status=ready===results.length&&ready>0?"READY":ready>0||results.some(row=>row.status==="PARTIAL")?"PARTIAL":result.status;
  const partial_errors=results.flatMap(row=>row.errors.map(error=>row.market+":"+error));
  return {
    source: "TWSE official + MOPSFIN/TWSE MIS; exact-date ISIN backup",
    version: STABLE_MARKET_TOOLS_VERSION,
    source_contract: STABLE_MARKET_SOURCE_CONTRACT,
    ranking, retrieved_at: new Date().toISOString(),
    ...result,results,status,partial_errors,
    ...(completedSession?{otc_completed_session_display:completedSession}:{}),
    full_market_usable:results.length===2&&results.every(row=>row.decision_eligible),
  };
}

// Existing R12 partial market summary candidate; no decision-gate promotion.
export async function buildPartialMarketRegime(
  universe: StableMarketUniverse,
  dateQuality: ReturnType<typeof stableUniverseDateQuality>,
  priceQuality: ReturnType<typeof stableUniversePriceQuality>,
  includeSectors: boolean,
  topSectors: number,
  remainingMs: number,
  loader = loadSharedReadonlyCompletedSession,
  clock = Date.now,
) {
  const date = dateQuality.expected_date;
  const base = {status:"PRICE_COVERAGE_INCOMPLETE" as const, decision_eligible:false as const,
    full_market_usable:false as const, date_quality:dateQuality, price_quality:priceQuality};
  if (!universe.usable || !dateQuality.current_date_eligible || priceQuality.price_eligible) return base;
  const listedRows=universe.TWSE.rows.filter(r=>(r.price_status===undefined||r.price_status==="TRADE_VERIFIED")&&r.close!==null&&r.close>0&&r.change_percent!==null&&r.trade_value!==null);
  const listed = listedRows.length ? {
    status:priceQuality.listed.price_eligible?"LISTED_DISPLAY_ONLY":"OBSERVED_SUBSET_ONLY", decision_eligible:false, formal_research_eligible:false, date,
    provider:universe.TWSE.provider, coverage:priceQuality.listed,
    trade_value_scope:"MAY_INCLUDE_LAST_X_VOLUME_ESTIMATES",
    market:aggregateMarket(listedRows),
    sectors:includeSectors?sectorAggregation(listedRows,topSectors):null,
  } : null;
  const otcRows = universe.TPEx.rows.filter(r=>r.price_status==="TRADE_VERIFIED" && r.close!==null && r.close>0);
  const observed = otcRows.length ? {
    status:"OBSERVED_SUBSET_ONLY", decision_eligible:false, date,
    provider:universe.TPEx.provider, coverage:priceQuality.otc,
    trade_value_scope:"MAY_INCLUDE_LAST_X_VOLUME_ESTIMATES",
    market:aggregateMarket(otcRows),
  } : null;
  const partial = {...base, listed_display:listed, otc_observed_display:observed};
  const unavailable = (reason:string) => ({status:"UNAVAILABLE" as const, date, reason,
    decision_eligible:false as const, intraday_eligible:false as const, production_eligible:false as const});
  if (priceQuality.otc.price_eligible) return {...partial, otc_completed_session_display:null};
  if (!isTpexCloseWindow(date,clock())) return {...partial, otc_completed_session_display:unavailable("TPEX_COMPLETED_SESSION_WINDOW")};
  const budget = Math.min(COMPLETED_SESSION_DISPLAY_MAX_WAIT_MS, Math.floor(remainingMs));
  if (!Number.isFinite(budget) || budget<=0) return {...partial, otc_completed_session_display:unavailable("COMPLETED_SESSION_RESPONSE_BUDGET_EXHAUSTED")};
  const result = await boundedOptionalRead(async()=>({value:await loader(date)}),budget,reason=>({reason}));
  if ("reason" in result) return {...partial, otc_completed_session_display:unavailable(result.reason)};
  const value = result.value;
  try {
  const roster = new Map(universe.TPEx.rows.map(r=>[r.symbol,r.name.normalize("NFKC").replace(/\s/g,"")]));
  const expected = universe.TPEx.expected_roster_count ?? universe.TPEx.normalized_count;
  const displayRows=completedSessionDisplayRows(value,date,clock());
  const accepted = new Set(displayRows.map(r=>r.symbol));
  const rejected = [...value.missing,...value.mismatched.map(r=>r.symbol)];
  const accounted = [...accepted,...rejected];
  let coverage: ReturnType<typeof marketPriceCoverage>;
  try { coverage = marketPriceCoverage({requested:expected, verifiedPrice:value.verified_close, noTrade:value.explicit_no_trade}); }
  catch { return {...partial, otc_completed_session_display:unavailable("TPEX_COMPLETED_SESSION_COVERAGE_CONTRACT")}; }
  if (!isTpexCloseWindow(date,clock()) || value.date!==date || value.scope!=="AFTER_CLOSE_RESEARCH_ONLY" ||
      !coverage.classification_eligible ||
      value.decision_eligible!==false || value.intraday_eligible!==false || value.production_eligible!==false ||
      value.expected_roster_count!==expected || roster.size!==universe.TPEx.rows.length || roster.size>expected ||
      displayRows.length!==value.classified || displayRows.length!==coverage.classified || accepted.size!==displayRows.length ||
      accounted.length!==expected || new Set(accounted).size!==expected || [...roster.keys()].some(s=>!accounted.includes(s)) ||
      displayRows.filter(r=>r.price_status==="TRADE_VERIFIED").length!==coverage.verified_price ||
      displayRows.filter(r=>r.price_status==="NO_TRADE").length!==coverage.no_trade ||
      displayRows.some(r=>r.market!=="TPEx" || normalizeSnapshotDate(r.last_updated)!==date ||
        (roster.has(r.symbol)&&roster.get(r.symbol)!==r.name.normalize("NFKC").replace(/\s/g,"")) ||
        (r.price_status==="TRADE_VERIFIED" ? r.trade_value_basis!=="official" || r.close===null || r.close<=0 || r.change_percent===null || r.trade_value===null || r.trade_value<=0 || r.trade_volume===null || r.trade_volume<=0 :
          r.price_status!=="NO_TRADE" || r.close!==null || r.trade_volume!==0 || r.trade_value!==0))) {
    return {...partial, otc_completed_session_display:unavailable("TPEX_COMPLETED_SESSION_DISPLAY_CONTRACT")};
  }
  return {...partial, otc_completed_session_display:{status:"COMPLETED_SESSION_DISPLAY_ONLY", date,
    decision_eligible:false, intraday_eligible:false, production_eligible:false,
    source:"TPEx exact-date official CSV+JSON round-lot close", coverage, formal_research_eligible:false,
    missing:value.missing, mismatched:value.mismatched, after_close_research_eligible:value.after_close_research_eligible,
    market:aggregateMarket(displayRows), sectors:includeSectors?sectorAggregation(displayRows,topSectors):null}};
  } catch { return {...partial, otc_completed_session_display:unavailable("TPEX_COMPLETED_SESSION_DISPLAY_CONTRACT")}; }
}

export function registerStableMarketTools(server: McpServer, env: Env) {
  persistentMasterEnv = env;
  server.registerTool("get_market_rankings", {
    description: "穩定版全市場排行：上市走 TWSE 官方，櫃買走 MOPSFIN 公司母表 + TWSE MIS；不依賴 Fugle 排行權限或 FinMind token。",
    inputSchema: {
      markets: z.array(z.enum(["TSE", "OTC"])).min(1).max(2).optional().default(["TSE", "OTC"]),
      ranking: z.enum(["gainers", "losers", "volume", "value"]).optional().default("gainers"),
      top_n: z.number().int().min(1).max(100).optional().default(20),
    },
  }, async ({ markets, ranking, top_n }) => {
    const payload = await loadScopedMarketRankings(markets, ranking, top_n);
    return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
  });

  server.registerTool("get_market_regime", {
    description: "穩定版上市櫃全市場廣度、成交值、強弱股與產業強弱；核心路徑不使用 Fugle 全市場快照/排行，也不依賴 FinMind。",
    inputSchema: {
      include_sectors: z.boolean().optional().default(true),
      top_sectors: z.number().int().min(3).max(20).optional().default(10),
    },
  }, async ({ include_sectors, top_sectors }) => {
    const requestStarted=performance.now();
    const universe = await loadStableMarketUniverse();
    if (!universe.usable) throw new Error(`全市場資料未達完整門檻：TWSE=${universe.TWSE.normalized_count}, TPEx=${universe.TPEx.normalized_count}; ${[...universe.TWSE.errors, ...universe.TPEx.errors].join("; ")}`);
    const dateQuality = stableUniverseDateQuality(universe);
    if (!dateQuality.current_date_eligible) return { content: [{ type: "text" as const, text: JSON.stringify({ status: "DATE_UNAVAILABLE", decision_eligible: false, date_quality: dateQuality }) }] };
    const priceQuality=stableUniversePriceQuality(universe);
    if(!priceQuality.price_eligible){
      const display=await buildPartialMarketRegime(universe,dateQuality,priceQuality,include_sectors,top_sectors,95_000-(performance.now()-requestStarted));
      return {content:[{type:"text" as const,text:JSON.stringify(display)}]};
    }
    const listed = aggregateMarket(universe.TWSE.rows);
    const otc = aggregateMarket(universe.TPEx.rows);
    const combined = aggregateMarket(universe.rows);
    const regime = regimeFromAggregate(combined);
    const payload = {
      source: "TWSE official + MOPSFIN/TWSE MIS",
      version: STABLE_MARKET_TOOLS_VERSION,
      source_contract: STABLE_MARKET_SOURCE_CONTRACT,
      retrieved_at: universe.retrieved_at,
      regime,
      interpretation: regime === "risk_on"
        ? "市場廣度偏多，做多環境較有利，但仍須避免追高。"
        : regime === "risk_off"
          ? "市場廣度偏空，應降低多單曝險並提高停損紀律。"
          : "多空分歧，宜重視個股與族群選擇。",
      coverage: {
        usable: universe.usable,
        listed: { provider: universe.TWSE.provider, rows: universe.TWSE.normalized_count },
        otc: { provider: universe.TPEx.provider, rows: universe.TPEx.normalized_count },
      },
      listed,
      otc,
      combined,
      sectors: include_sectors ? sectorAggregation(universe.rows, top_sectors) : null,
      required_dependency_policy: {
        fugle_market_rankings: false,
        fugle_full_market_snapshot: false,
        finmind: false,
        direct_tpex_openapi_quotes: false,
      },
      partial_errors: [...universe.TWSE.errors, ...universe.TPEx.errors, ...universe.optional_metadata_errors],
    };
    return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
  });

  server.registerTool("get_macro_risk_dashboard", {
    description: "央行美元兌台幣 + 穩定版上市櫃全市場廣度；市場廣度不依賴 Fugle 排行/快照或 FinMind。",
    inputSchema: {},
  }, async () => {
    const [fxResult, universeResult] = await Promise.allSettled([
      fetchJson(CBC_FX_DAILY, { headers: { Accept: "application/json" } }, "CBC"),
      loadStableMarketUniverse(),
    ]);
    const errors: string[] = [];
    if (fxResult.status === "rejected") errors.push(errorText(fxResult.reason));
    if (universeResult.status === "rejected") errors.push(errorText(universeResult.reason));
    const universe = universeResult.status === "fulfilled" ? universeResult.value : null;
    if (universe && !universe.usable) errors.push(...universe.TWSE.errors, ...universe.TPEx.errors);
    const priceQuality=universe?stableUniversePriceQuality(universe):null;
    const breadth = universe?.usable && stableUniverseDateQuality(universe).current_date_eligible && priceQuality?.price_eligible ? aggregateMarket(universe.rows) : null;
    if(universe&&!priceQuality?.price_eligible)errors.push("PRICE_COVERAGE_INCOMPLETE");
    const fxRows = fxResult.status === "fulfilled" ? arr(fxResult.value.body) : [];
    const payload = {
      source: "CBC + TWSE official + MOPSFIN/TWSE MIS",
      version: STABLE_MARKET_TOOLS_VERSION,
      source_contract: STABLE_MARKET_SOURCE_CONTRACT,
      retrieved_at: new Date().toISOString(),
      usd_twd_latest: fxRows.at(-1) ?? null,
      market: breadth,
      market_regime: breadth ? regimeFromAggregate(breadth) : "unavailable",
      full_market_usable: universe?.usable === true && stableUniverseDateQuality(universe).current_date_eligible && priceQuality?.price_eligible===true,
      price_quality:priceQuality,
      coverage_usable: universe?.usable === true,
      date_quality: universe ? stableUniverseDateQuality(universe) : null,
      partial_errors: errors,
    };
    return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
  });

  server.registerTool("get_data_health", {
    description: "檢查凍結後的核心資料路徑：GitHub、Fugle單股、TWSE全市場、TPEx MOPSFIN+MIS、央行；FinMind為非必要舊補充，不再拖累全市場健康狀態。",
    inputSchema: { test_symbol: z.string().trim().min(1).max(20).regex(/^[0-9A-Za-z._-]+$/).optional().default("2330") },
  }, async ({ test_symbol }) => {
    const payload = await healthData(env, test_symbol);
    return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
  });
}
