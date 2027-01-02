import { normalizeTradeDate } from "./tw-market-data.ts";
import { getTpexWarrantQuotesRelayPayload } from "./tpex-cloudflare-transport.ts";

export const TW_WARRANT_ACTIVITY_ON_DEMAND_VERSION = "tw-warrant-activity-on-demand/v1.1.3";

type FetchLike = typeof fetch;
type JsonRow = Record<string, unknown>;
type WarrantSide = "CALL" | "PUT" | "UNKNOWN";
type Market = "listed" | "otc";
type Status = "READY" | "READY_EMPTY" | "PENDING" | "ERROR";

type WarrantActivityRow = {
  market: Market;
  trade_date: string;
  warrant_code: string;
  warrant_name: string;
  underlying_code: string;
  side: WarrantSide;
  amount: number;
  volume: number;
};

type CacheEntry = { expires_at: number; promise: Promise<unknown> };
const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;
// Direct TPEx from Cloudflare egress is WAF-answered 302 -> /errors, so the
// direct attempt is only a bounded first leg (same shape as the other TPEx
// datasets: direct, then verified relay). Cap it well inside the facade's
// 22s bound so a hanging direct leg can never starve the relay fallback.
const TPEX_DIRECT_TIMEOUT_MS = 8_000;
const cache = new Map<string, CacheEntry>();

function rec(value: unknown): JsonRow {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonRow : {};
}

function rowsOf(value: unknown): JsonRow[] {
  if (Array.isArray(value)) return value.map(rec);
  const root = rec(value);
  if (Array.isArray(root.data)) return (root.data as unknown[]).map(rec);
  return [];
}

function normalizeKey(value: string) {
  return value.toLowerCase().replace(/[\s_()（）%％/\\.,:：;；\-]/g, "");
}

const entryCache = new WeakMap<JsonRow, readonly (readonly [string, unknown])[]>();
function getValue(row: JsonRow, aliases: string[]) {
  let entries = entryCache.get(row);
  if (!entries) {
    entries = Object.entries(row).map(([key, value]) => [normalizeKey(key), value] as const);
    entryCache.set(row, entries);
  }
  for (const alias of aliases) {
    const target = normalizeKey(alias);
    const exact = entries.find(([key]) => key === target);
    if (exact) return exact[1];
  }
  for (const alias of aliases) {
    const target = normalizeKey(alias);
    const partial = entries.find(([key]) => key.includes(target));
    if (partial) return partial[1];
  }
  return undefined;
}

function text(value: unknown) {
  return String(value ?? "").trim();
}

function numberOf(value: unknown) {
  const cleaned = text(value).replace(/,/g, "").replace(/\+/g, "");
  if (!cleaned || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) return 0;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : 0;
}

function rowDate(row: JsonRow) {
  return normalizeTradeDate(getValue(row, ["交易日期", "資料日期", "出表日期", "Date", "TradeDate"]));
}

function warrantCode(row: JsonRow) {
  return text(getValue(row, ["權證代號", "代號", "SecuritiesCompanyCode", "WarrantCode", "Code"]));
}

function warrantName(row: JsonRow) {
  return text(getValue(row, ["權證名稱", "權證簡稱", "名稱", "WarrantName", "Name"]));
}

function underlyingCode(row: JsonRow) {
  const direct = text(getValue(row, ["標的證券代號", "標的代號", "權證標的", "UnderlyingSecurityCode", "UnderlyingStockCode", "UnderlyingCode"]));
  const directMatch = direct.match(/\b(\d{4,6})\b/);
  if (directMatch) return directMatch[1];
  const combined = text(getValue(row, ["標的證券指數", "標的證券/指數", "標的或指數", "UnderlyingSecurityIndex"]));
  return combined.match(/\b(\d{4,6})\b/)?.[1] ?? "";
}

function sideOf(row: JsonRow): WarrantSide {
  const raw = text(getValue(row, ["權證類型", "認購售", "認購(售)", "種類", "CallPut", "Type"]));
  if (/認購|^c$|\bcall\b/i.test(raw)) return "CALL";
  if (/認售|^p$|\bput\b/i.test(raw)) return "PUT";
  // TPEx warrant quotes have no Call/Put field; the official warrant short
  // name ends with 購/售 + serial (verified 12,703/12,703 vs tpex_warrant
  // Call/Put on 2026-12-31 data, zero mismatches), so derive side from it
  // instead of fetching the slow (~10s) TPEx warrant-info dataset.
  const name = warrantName(row);
  if (/購\d*$/.test(name) || /牛\d*$/.test(name)) return "CALL";
  if (/售\d*$/.test(name) || /熊\d*$/.test(name)) return "PUT";
  return "UNKNOWN";
}

function dailyAmount(row: JsonRow) {
  return numberOf(getValue(row, ["成交金額", "Amount", "TradingValue", "TradeAmount", "TradeValue"]));
}

function dailyVolume(row: JsonRow) {
  return numberOf(getValue(row, ["成交數量", "成交量", "Volume", "TradingVolume", "TradeVolume", "TradeVol"]));
}

async function fetchJsonCached(url: string, fetcher: FetchLike) {
  const now = Date.now();
  const existing = cache.get(url);
  if (existing && existing.expires_at > now) return existing.promise;
  const promise = (async () => {
    // Edge cache (Workers only): TPEx warrant quotes take 6-12s to generate
    // upstream, so the in-isolate cache alone re-pays that on every cold
    // isolate. Daily datasets change once a day; 30m edge TTL is safe and
    // the exact-date check below still guards freshness.
    const edge = typeof caches !== "undefined" ? caches.default : null;
    if (edge) {
      const hit = await edge.match(url).catch(() => undefined);
      if (hit) return JSON.parse(await hit.text());
    }
    // Follow the established TPEx transport norm (tpex-cloudflare-transport.ts):
    // manual redirects + browser headers. Default redirect-following from
    // Cloudflare egress turns a TPEx WAF 302 into an opaque
    // "Too many redirects" loop with no Location to diagnose. Only a
    // same-origin https canonical redirect (pathname unchanged, max 2 hops)
    // is followed; anything else is surfaced immediately with its Location.
    const isTpex = new URL(url).hostname === "www.tpex.org.tw";
    const headers: Record<string, string> = isTpex
      ? {
          Accept: "application/json,text/plain,*/*",
          "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
          Referer: "https://www.tpex.org.tw/",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
        }
      : {
          Accept: "application/json,text/plain,*/*",
          "User-Agent": "Diamond-Warrant-Activity-ReadOnly/1.0",
        };
    // Hard per-source deadline: one slow official dataset must not hold
    // the whole family chip read past the facade's 22s optional bound.
    const signal = AbortSignal.timeout(isTpex ? TPEX_DIRECT_TIMEOUT_MS : FETCH_TIMEOUT_MS);
    let currentUrl = url;
    let response: Response;
    for (let redirects = 0; ; redirects++) {
      response = await fetcher(currentUrl, { redirect: "manual", signal, headers });
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get("location") ?? "unknown";
      if (redirects >= 2) throw new Error(`official_redirect_limit:${location}`);
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new Error(`official_redirect_${response.status}:${location}`);
      }
      const current = new URL(currentUrl);
      if (nextUrl.protocol !== "https:" || nextUrl.origin !== current.origin) {
        throw new Error(`official_redirect_origin_rejected:${location}`);
      }
      if (nextUrl.pathname !== current.pathname) {
        throw new Error(`official_redirect_${response.status}:${location}`);
      }
      currentUrl = nextUrl.href;
    }
    const body = await response.text();
    if (!response.ok) throw new Error(`http_${response.status}:${body.slice(0, 160)}`);
    if (edge) {
      await edge.put(url, new Response(body, {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=1800" },
      })).catch(() => undefined);
    }
    try {
      return JSON.parse(body);
    } catch {
      throw new Error(`invalid_json:${body.slice(0, 160)}`);
    }
  })();
  cache.set(url, { expires_at: now + CACHE_TTL_MS, promise });
  try {
    return await promise;
  } catch (error) {
    cache.delete(url);
    throw error;
  }
}

function summarize(rows: WarrantActivityRow[]) {
  const sum = (side: WarrantSide, key: "amount" | "volume") => rows.filter((row) => row.side === side).reduce((total, row) => total + row[key], 0);
  const count = (side: WarrantSide) => rows.filter((row) => row.side === side).length;
  const callAmount = sum("CALL", "amount");
  const putAmount = sum("PUT", "amount");
  return {
    warrant_count: rows.length,
    total_amount: rows.reduce((total, row) => total + row.amount, 0),
    total_volume: rows.reduce((total, row) => total + row.volume, 0),
    call: { warrant_count: count("CALL"), amount: callAmount, volume: sum("CALL", "volume") },
    put: { warrant_count: count("PUT"), amount: putAmount, volume: sum("PUT", "volume") },
    unknown: { warrant_count: count("UNKNOWN"), amount: sum("UNKNOWN", "amount"), volume: sum("UNKNOWN", "volume") },
    call_put_amount_ratio: putAmount > 0 ? Number((callAmount / putAmount).toFixed(4)) : null,
  };
}

function sourceDates(rows: JsonRow[]) {
  return [...new Set(rows.map(rowDate).filter((value): value is string => Boolean(value)))].sort();
}

function listedRows(basicBody: unknown, dailyBody: unknown, symbol: string, asOf: string): { status: Status; rows: WarrantActivityRow[]; dates: string[]; error: string | null } {
  const basic = rowsOf(basicBody);
  const daily = rowsOf(dailyBody);
  const dates = sourceDates(daily);
  if (!dates.includes(asOf)) {
    return { status: "PENDING", rows: [], dates, error: dates.length ? `source_date_mismatch:${dates.join(",")}` : "daily_source_empty_no_trade_date" };
  }

  const mapping = new Map<string, { underlying: string; side: WarrantSide }>();
  for (const row of basic) {
    const code = warrantCode(row);
    if (!code) continue;
    mapping.set(code, { underlying: underlyingCode(row), side: sideOf(row) });
  }

  const rows: WarrantActivityRow[] = [];
  for (const row of daily) {
    if (rowDate(row) !== asOf) continue;
    const code = warrantCode(row);
    const mapped = mapping.get(code);
    if (!mapped || mapped.underlying !== symbol) continue;
    rows.push({
      market: "listed",
      trade_date: asOf,
      warrant_code: code,
      warrant_name: warrantName(row),
      underlying_code: symbol,
      side: mapped.side,
      amount: dailyAmount(row),
      volume: dailyVolume(row),
    });
  }
  return { status: rows.length ? "READY" : "READY_EMPTY", rows, dates, error: null };
}

function otcRows(quoteBody: unknown, symbol: string, asOf: string): { status: Status; rows: WarrantActivityRow[]; dates: string[]; error: string | null } {
  const quotes = rowsOf(quoteBody);
  const dates = sourceDates(quotes);
  if (!dates.includes(asOf)) {
    return { status: "PENDING", rows: [], dates, error: dates.length ? `source_date_mismatch:${dates.join(",")}` : "daily_quote_source_empty_no_trade_date" };
  }
  const rows: WarrantActivityRow[] = [];
  for (const row of quotes) {
    if (rowDate(row) !== asOf || underlyingCode(row) !== symbol) continue;
    const code = warrantCode(row);
    rows.push({
      market: "otc",
      trade_date: asOf,
      warrant_code: code,
      warrant_name: warrantName(row),
      underlying_code: symbol,
      side: sideOf(row),
      amount: dailyAmount(row),
      volume: dailyVolume(row),
    });
  }
  return { status: rows.length ? "READY" : "READY_EMPTY", rows, dates, error: null };
}

/**
 * Official free warrant ACTIVITY adapter.
 *
 * This intentionally measures turnover/volume activity only. Daily transaction
 * datasets do not identify aggressor direction, so the output must never be
 * called warrant "buying" or dealer directional positioning. Dealer/branch
 * warrant trading is a separate paid/restricted dataset and is not scraped here.
 */
export async function getTwWarrantActivityOnDemand(input: {
  symbol: string;
  as_of: string;
  fetcher?: FetchLike;
}) {
  const symbol = String(input.symbol ?? "").trim();
  if (!/^\d{4,6}$/.test(symbol)) throw new Error("invalid_taiwan_symbol");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.as_of)) throw new Error("invalid_as_of_date");
  const fetcher = input.fetcher ?? fetch;
  const urls = {
    twse_basic: "https://openapi.twse.com.tw/v1/opendata/t187ap37_L",
    twse_daily: "https://openapi.twse.com.tw/v1/opendata/t187ap42_L",
    tpex_quotes: "https://www.tpex.org.tw/openapi/v1/tpex_warrant_quts",
  };
  const retrievedAt = new Date().toISOString();
  type MarketResult = { status: Status; rows: WarrantActivityRow[]; dates: string[]; error: string | null; transport?: string };
  const failed = (error: unknown): MarketResult => ({
    status: "ERROR", rows: [], dates: [],
    error: error instanceof Error ? error.message : String(error),
  });
  // Each market settles independently: a slow/failed TPEx read degrades to
  // source_health instead of timing out the whole warrant section, and the
  // 48MB TWSE basic file is fetched only when the daily file actually
  // carries the requested date.
  const listedTask = (async (): Promise<MarketResult> => {
    const daily = await fetchJsonCached(urls.twse_daily, fetcher);
    const dates = sourceDates(rowsOf(daily));
    if (!dates.includes(input.as_of)) {
      return { status: "PENDING", rows: [], dates, error: dates.length ? `source_date_mismatch:${dates.join(",")}` : "daily_source_empty_no_trade_date" };
    }
    const basic = await fetchJsonCached(urls.twse_basic, fetcher);
    return listedRows(basic, daily, symbol, input.as_of);
  })().catch(failed);
  const otcTask = (async (): Promise<MarketResult> => {
    // Same transport shape as institutional/margin/SBL: bounded direct
    // official attempt first, then the verified exact-date official relay.
    // Direct TPEx OpenAPI from Cloudflare egress is WAF-answered
    // 302 -> /errors (v1.1.2 disclosed it as official_redirect_302 instead
    // of looping); the relay leg is what actually carries TPEx data into
    // the Worker. A direct response that is empty or dated differently
    // also falls through to the relay, and both legs' errors are disclosed
    // when neither yields the requested date. The 302 is never followed
    // and egress is never disguised.
    let directError: string;
    try {
      const quotes = await fetchJsonCached(urls.tpex_quotes, fetcher);
      const direct = otcRows(quotes, symbol, input.as_of);
      if (direct.status === "READY" || direct.status === "READY_EMPTY") {
        return { ...direct, transport: "TPEX_OPENAPI_DIRECT" };
      }
      directError = direct.error ?? `direct_${direct.status.toLowerCase()}`;
    } catch (error) {
      directError = error instanceof Error ? error.message : String(error);
    }
    try {
      const relay = await getTpexWarrantQuotesRelayPayload(input.as_of, fetcher);
      const relayed = otcRows(relay, symbol, input.as_of);
      if (relayed.status === "READY" || relayed.status === "READY_EMPTY") {
        return { ...relayed, transport: "TPEX_OFFICIAL_RELAY_V2" };
      }
      throw new Error(relayed.error ?? `relay_${relayed.status.toLowerCase()}`);
    } catch (relayError) {
      const relayMessage = relayError instanceof Error ? relayError.message : String(relayError);
      throw new Error(
        `direct_failed:${directError.slice(0, 180)};relay_failed:${relayMessage.slice(0, 180)}`,
      );
    }
  })().catch(failed);
  try {
    const [listed, otc] = await Promise.all([listedTask, otcTask]);
    const rows = [...listed.rows, ...otc.rows];
    const statuses = [listed.status, otc.status];
    const status = rows.length
      ? statuses.includes("ERROR") || statuses.includes("PENDING") ? "DEGRADED" : "READY"
      : statuses.every((value) => value === "READY_EMPTY")
        ? "READY_EMPTY"
        : statuses.some((value) => value === "PENDING")
          ? "PENDING"
          : "ERROR";
    return {
      ok: status === "READY" || status === "DEGRADED" || status === "READY_EMPTY",
      version: TW_WARRANT_ACTIVITY_ON_DEMAND_VERSION,
      mode: "ON_DEMAND_ONLY" as const,
      status,
      symbol,
      requested_as_of: input.as_of,
      tier: "OFFICIAL_PRIMARY" as const,
      completeness: "FULL_OFFICIAL_DAILY_ACTIVITY" as const,
      persistence: "NONE" as const,
      directionality: "NOT_AVAILABLE_FROM_TURNOVER_ONLY" as const,
      interpretation_boundary: "成交金額/成交量是權證活動，不等同買超、主力買盤、發行券商方向或避險方向。",
      summary: summarize(rows),
      rows,
      source_health: {
        listed: { status: listed.status, trade_dates: listed.dates, error: listed.error, sources: [urls.twse_basic, urls.twse_daily] },
        otc: {
          status: otc.status,
          trade_dates: otc.dates,
          error: otc.error,
          transport: otc.transport ?? null,
          sources: [
            urls.tpex_quotes,
            `https://raw.githubusercontent.com/keywayk09/taistock-mcp/market-data-relay/data/market-data/tpex-relay/${input.as_of}/warrant_quotes.json`,
          ],
        },
      },
      retrieved_at: retrievedAt,
    };
  } catch (error) {
    return {
      ok: false,
      version: TW_WARRANT_ACTIVITY_ON_DEMAND_VERSION,
      mode: "ON_DEMAND_ONLY" as const,
      status: "ERROR" as const,
      symbol,
      requested_as_of: input.as_of,
      tier: "OFFICIAL_PRIMARY" as const,
      completeness: "UNKNOWN" as const,
      persistence: "NONE" as const,
      directionality: "NOT_AVAILABLE_FROM_TURNOVER_ONLY" as const,
      interpretation_boundary: "成交金額/成交量是權證活動，不等同買超、主力買盤、發行券商方向或避險方向。",
      summary: summarize([]),
      rows: [],
      source_health: null,
      error: error instanceof Error ? error.message : String(error),
      retrieved_at: retrievedAt,
    };
  }
}

export function resetTwWarrantActivityCacheForTests() {
  cache.clear();
}
