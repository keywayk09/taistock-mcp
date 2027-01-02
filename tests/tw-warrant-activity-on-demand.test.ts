import assert from "node:assert/strict";
import { getTwWarrantActivityOnDemand, resetTwWarrantActivityCacheForTests } from "../src/v6/tw-warrant-activity-on-demand.ts";

const asOf = "2026-09-03";

function makeFetcher(date = "20260903") {
  let calls = 0;
  const fetcher: typeof fetch = async (input) => {
    calls += 1;
    const url = String(input);
    if (url.includes("t187ap37_L")) {
      return new Response(JSON.stringify([
        { 出表日期: date, 權證代號: "030001", 權證簡稱: "台積電測試購", 權證類型: "認購", 標的證券代號: "2330" },
        { 出表日期: date, 權證代號: "030002", 權證簡稱: "台積電測試售", 權證類型: "認售", 標的證券代號: "2330" },
      ]));
    }
    if (url.includes("t187ap42_L")) {
      return new Response(JSON.stringify([
        { 交易日期: date, 權證代號: "030001", 權證名稱: "台積電測試購", 成交金額: "1,000,000", 成交數量: "500" },
        { 交易日期: date, 權證代號: "030002", 權證名稱: "台積電測試售", 成交金額: "250,000", 成交數量: "100" },
      ]));
    }
    if (url.endsWith("/tpex_warrant_quts")) {
      // Real TPEx field names: no Call/Put field, TradeValue / "TradeVol. ".
      return new Response(JSON.stringify([
        { Date: date, Code: "700001", Name: "台積電櫃測購01", "TradeVol. ": "50", TradeValue: "100000", UnderlyingStockCode: "2330" },
      ]));
    }
    return new Response("not found", { status: 404 });
  };
  return { fetcher, calls: () => calls };
}

resetTwWarrantActivityCacheForTests();
{
  const mock = makeFetcher();
  const result = await getTwWarrantActivityOnDemand({ symbol: "2330", as_of: asOf, fetcher: mock.fetcher });
  assert.equal(result.status, "READY");
  assert.equal(result.persistence, "NONE");
  assert.equal(result.directionality, "NOT_AVAILABLE_FROM_TURNOVER_ONLY");
  assert.equal(result.summary.total_amount, 1_350_000);
  assert.equal(result.summary.total_volume, 650);
  assert.equal(result.summary.call.amount, 1_100_000);
  assert.equal(result.summary.put.amount, 250_000);
  assert.equal(result.summary.call_put_amount_ratio, 4.4);
  assert.equal(result.summary.warrant_count, 3);

  const second = await getTwWarrantActivityOnDemand({ symbol: "2330", as_of: asOf, fetcher: mock.fetcher });
  assert.equal(second.status, "READY");
  assert.equal(mock.calls(), 3, "same source responses should be reused in the short-lived Worker isolate cache");
}

resetTwWarrantActivityCacheForTests();
{
  const mock = makeFetcher("20260902");
  const result = await getTwWarrantActivityOnDemand({ symbol: "2330", as_of: asOf, fetcher: mock.fetcher });
  assert.equal(result.status, "PENDING");
  assert.equal(result.ok, false);
  assert.equal(result.summary.total_amount, 0);
}

console.log("TW warrant activity on-demand tests passed");

// A failing/slow OTC source must degrade, not sink the listed result.
resetTwWarrantActivityCacheForTests();
{
  const base = makeFetcher();
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/tpex_warrant_quts")) throw new Error("upstream_timeout");
    return base.fetcher(input, init);
  };
  const result = await getTwWarrantActivityOnDemand({ symbol: "2330", as_of: asOf, fetcher });
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.ok, true);
  assert.equal(result.summary.warrant_count, 2);
  assert.equal(result.source_health?.otc.status, "ERROR");
  assert.equal(result.source_health?.listed.status, "READY");
}

// v1.1.2: TPEx WAF-style 302 to the homepage must surface its Location
// immediately (manual redirect), never follow into a redirect loop, and the
// TPEx request must carry the established browser transport headers.
resetTwWarrantActivityCacheForTests();
{
  const base = makeFetcher();
  let tpexCalls = 0;
  let tpexInit: RequestInit | undefined;
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/tpex_warrant_quts")) {
      tpexCalls += 1;
      tpexInit = init;
      return new Response("", { status: 302, headers: { location: "/zh-tw/index.html" } });
    }
    return base.fetcher(input, init);
  };
  const result = await getTwWarrantActivityOnDemand({ symbol: "2330", as_of: asOf, fetcher });
  assert.equal(tpexCalls, 1, "non-canonical redirect must not be followed");
  assert.equal(result.source_health?.otc.status, "ERROR");
  assert.match(result.source_health?.otc.error ?? "", /official_redirect_302:\/zh-tw\/index\.html/);
  assert.equal(result.status, "DEGRADED");
  assert.equal(tpexInit?.redirect, "manual");
  const headers = tpexInit?.headers as Record<string, string>;
  assert.match(headers["User-Agent"], /Mozilla\/5\.0/);
  assert.equal(headers["Referer"], "https://www.tpex.org.tw/");
  assert.match(headers["Accept-Language"], /zh-TW/);
}

// v1.1.2: a canonical self-redirect loop stops at the 2-hop limit with the
// Location disclosed instead of an opaque "Too many redirects".
resetTwWarrantActivityCacheForTests();
{
  const base = makeFetcher();
  let tpexCalls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).includes("/tpex_warrant_quts")) {
      tpexCalls += 1;
      return new Response("", {
        status: 302,
        headers: { location: "https://www.tpex.org.tw/openapi/v1/tpex_warrant_quts?loop=1" },
      });
    }
    return base.fetcher(input, init);
  };
  const result = await getTwWarrantActivityOnDemand({ symbol: "2330", as_of: asOf, fetcher });
  assert.equal(tpexCalls, 3, "initial request plus at most 2 canonical hops");
  assert.match(result.source_health?.otc.error ?? "", /official_redirect_limit:https:\/\/www\.tpex\.org\.tw\/openapi\/v1\/tpex_warrant_quts\?loop=1/);
}

// v1.1.2: TWSE daily snapshot empty (official []) is PENDING, never
// READY_EMPTY; with 49 TPEx rows for the OTC underlying the section is
// DEGRADED with warrant_count=49 (6510 / 2026-12-31 shape).
resetTwWarrantActivityCacheForTests();
{
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("t187ap42_L")) return new Response("[]");
    if (url.includes("t187ap37_L")) throw new Error("basic file must not be fetched when daily is empty");
    if (url.endsWith("/tpex_warrant_quts")) {
      const rows = Array.from({ length: 49 }, (_, i) => ({
        Date: "1151231",
        Code: `7${String(i).padStart(5, "0")}`,
        Name: `測試櫃購${String(i + 1).padStart(2, "0")}`,
        "TradeVol. ": i < 27 ? "1000" : "0",
        TradeValue: i < 27 ? "10000" : "0",
        UnderlyingStockCode: "6510",
      }));
      return new Response(JSON.stringify(rows));
    }
    return new Response("not found", { status: 404 });
  };
  const result = await getTwWarrantActivityOnDemand({ symbol: "6510", as_of: "2026-12-31", fetcher });
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.ok, true);
  assert.notEqual(result.status, "READY_EMPTY");
  assert.equal(result.summary.warrant_count, 49);
  assert.equal(result.source_health?.listed.status, "PENDING");
  assert.equal(result.source_health?.listed.error, "daily_source_empty_no_trade_date");
  assert.equal(result.source_health?.otc.status, "READY");
}

console.log("TW warrant activity v1.1.2 redirect/headers/degrade tests passed");

// v1.1.3: direct TPEx 302 -> /errors from Cloudflare egress falls through to
// the verified exact-date official relay (the leg institutional/margin/SBL
// already use). 6510 / 2026-12-31 shape: TWSE [] PENDING + relay 49 rows
// => DEGRADED, transport disclosed, 302 never followed.
resetTwWarrantActivityCacheForTests();
{
  const relayRows = Array.from({ length: 49 }, (_, i) => ({
    Date: "1151231",
    Code: `7${String(i).padStart(5, "0")}`,
    Name: `測試櫃購${String(i + 1).padStart(2, "0")}`,
    "TradeVol. ": i < 27 ? "1000" : "0",
    TradeValue: i < 27 ? "10000" : "0",
    UnderlyingStockCode: "6510",
  }));
  const payload = JSON.stringify(relayRows);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const sha256 = Array.from(new Uint8Array(digest)).map((v) => v.toString(16).padStart(2, "0")).join("");
  const manifest = {
    schema: "TPEX_OFFICIAL_RELAY_V2",
    trade_date: "2026-12-31",
    source_owner: "TPEx",
    datasets: {
      warrant_quotes: {
        source_date: "2026-12-31",
        row_count: relayRows.length,
        sha256,
        endpoint: "https://www.tpex.org.tw/openapi/v1/tpex_warrant_quts",
        file: "warrant_quotes.json",
      },
    },
  };
  let tpexCalls = 0;
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("t187ap42_L")) return new Response("[]");
    if (url.endsWith("/tpex_warrant_quts")) {
      tpexCalls += 1;
      return new Response("", { status: 302, headers: { location: "https://www.tpex.org.tw/errors" } });
    }
    if (url.endsWith("/2026-12-31/manifest.json")) return new Response(JSON.stringify(manifest));
    if (url.endsWith("/2026-12-31/warrant_quotes.json")) return new Response(payload + "\n");
    return new Response("not found", { status: 404 });
  };
  const result = await getTwWarrantActivityOnDemand({ symbol: "6510", as_of: "2026-12-31", fetcher });
  assert.equal(tpexCalls, 1, "WAF 302 must not be followed");
  assert.equal(result.version, "tw-warrant-activity-on-demand/v1.1.3");
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.ok, true);
  assert.equal(result.summary.warrant_count, 49);
  assert.equal(result.source_health?.listed.status, "PENDING");
  assert.equal(result.source_health?.otc.status, "READY");
  assert.equal((result.source_health?.otc as any)?.transport, "TPEX_OFFICIAL_RELAY_V2");
}

// v1.1.3: a relay payload that fails SHA verification is rejected, and the
// error discloses both the direct 302 and the relay failure (no silent
// substitution, no READY_EMPTY).
resetTwWarrantActivityCacheForTests();
{
  const manifest = {
    schema: "TPEX_OFFICIAL_RELAY_V2",
    trade_date: "2026-12-31",
    source_owner: "TPEx",
    datasets: {
      warrant_quotes: {
        source_date: "2026-12-31",
        row_count: 1,
        sha256: "0".repeat(64),
        endpoint: "https://www.tpex.org.tw/openapi/v1/tpex_warrant_quts",
        file: "warrant_quotes.json",
      },
    },
  };
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("t187ap42_L")) return new Response("[]");
    if (url.endsWith("/tpex_warrant_quts")) {
      return new Response("", { status: 302, headers: { location: "https://www.tpex.org.tw/errors" } });
    }
    if (url.endsWith("/2026-12-31/manifest.json")) return new Response(JSON.stringify(manifest));
    if (url.endsWith("/2026-12-31/warrant_quotes.json")) {
      return new Response(JSON.stringify([{ Date: "1151231", Code: "700001", Name: "測試櫃購01", "TradeVol. ": "1", TradeValue: "1", UnderlyingStockCode: "6510" }]));
    }
    return new Response("not found", { status: 404 });
  };
  const result = await getTwWarrantActivityOnDemand({ symbol: "6510", as_of: "2026-12-31", fetcher });
  assert.equal(result.status, "PENDING");
  assert.equal(result.ok, false);
  assert.equal(result.summary.warrant_count, 0);
  assert.equal(result.source_health?.otc.status, "ERROR");
  assert.match(result.source_health?.otc.error ?? "", /direct_failed:official_redirect_302:https:\/\/www\.tpex\.org\.tw\/errors/);
  assert.match(result.source_health?.otc.error ?? "", /relay_failed:TPEX_RELAY_sha_mismatch:warrant_quotes/);
}

console.log("TW warrant activity v1.1.3 relay fallback tests passed");
