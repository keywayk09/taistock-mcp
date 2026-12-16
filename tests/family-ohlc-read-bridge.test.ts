import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  readFamilyCanonicalOhlc,
  readFamilyMarketRegimeContext,
  shouldUseFamilyIntradayContext,
  shouldUseFamilyRegimeContext,
} from "../src/v6/family-ohlc-read-bridge.ts";
import { planFamilyQuery } from "../src/v6/family-adaptive-planner.ts";

function verifiedStock(symbol: string, timeframe: string) {
  return {
    ok: true,
    blocked: false,
    data_status: "OK",
    market: "tw-stock",
    symbol,
    timeframe,
    mode: "research",
    source: "github_historical",
    resolved_date: "2026-08-21",
    dataset_id: `tw-stock:${symbol}:${timeframe}`,
    dataset_version: `sha256:${"a".repeat(64)}`,
    dataset_hash: "a".repeat(64),
    dataset_complete_view: true,
    formal_research_eligible: true,
    quality: { gate: "PASS" },
    provenance: { verification_level: "official_day_verified" },
    rows: [{ date: "2026-08-21", symbol, close: 100 }],
  };
}

function verifiedFuture(args: any) {
  const tradeDate = String(args.trade_date ?? "2026-08-21");
  return {
    ok: true,
    blocked: false,
    status: "READY",
    product: args.product,
    timeframe: args.timeframe,
    trade_date: tradeDate,
    source: "OHLC_MCP_GLOBAL_FUTURES",
    formal_research_eligible: true,
    verification_level: "VERIFIED_RECEIPT_GZIP_LOGICAL_SHA256_BOUND",
    dataset_version: `sha256:${"b".repeat(64)}`,
    provenance: { canonical_path: `data/Futures/v2/${args.product}/1m/${tradeDate.replaceAll("-", "/")}/${args.product}.csv.gz` },
    rows: [{ close: 1 }],
  };
}

const calls: Array<{ method: string; args: any }> = [];
const service = {
  async readOhlc(args: any) {
    calls.push({ method: "readOhlc", args });
    return verifiedStock(args.symbol, args.timeframe);
  },
  async readTxfOhlc(args: any) {
    calls.push({ method: "readTxfOhlc", args });
    return { ok: true, blocked: false, data_status: "OK", verification_level: "FUGLE_PROVIDER_CAPTURED", rows: [{ close: 23000 }] };
  },
  async getTxfOhlcStatus(args: any) {
    calls.push({ method: "getTxfOhlcStatus", args });
    return { ok: true };
  },
  async readGlobalOhlc(args: any) {
    calls.push({ method: "readGlobalOhlc", args });
    return { ok: true };
  },
  async readGlobalFuturesOhlc(args: any) {
    calls.push({ method: "readGlobalFuturesOhlc", args });
    return verifiedFuture(args);
  },
  async getGlobalFuturesStatus(args: any) {
    calls.push({ method: "getGlobalFuturesStatus", args });
    return { ok: true };
  },
};

const archive = await readFamilyCanonicalOhlc({ OHLC_READ_SERVICE: {
  async readOhlc(args: any) {
    return { ...verifiedStock(args.symbol, args.timeframe), source: "OHLC_MCP_GITHUB_CANONICAL_READ",
      verification_level: "GITHUB_CANONICAL_PATH_SHA_BOUND" };
  },
} } as any, { symbol: "2375", as_of_date: "2026-11-19", intent: "FULL_STOCK_ANALYSIS" });
assert.equal(archive.status, "DISPLAY_ONLY");
assert.equal(archive.formal_research_eligible, false);
assert.equal(archive.daily?.formal_research_eligible, false);
assert.equal(archive.intraday_5m?.formal_research_eligible, false);
assert.ok(archive.daily?.rows.length);

const env = { OHLC_READ_SERVICE: service } as any;

assert.equal(shouldUseFamilyIntradayContext("3105 技術位置與支撐", "QUICK_STOCK_QUESTION"), true);
assert.equal(shouldUseFamilyIntradayContext("3105 去年營收如何", "QUICK_STOCK_QUESTION"), false);
assert.equal(shouldUseFamilyRegimeContext("3105 技術位置", "QUICK_STOCK_QUESTION"), true);
assert.equal(shouldUseFamilyRegimeContext("3105 去年營收如何", "QUICK_STOCK_QUESTION"), false);

calls.length = 0;
const canonical = await readFamilyCanonicalOhlc(env, {
  symbol: "3105",
  as_of_date: "2026-08-24",
  question: "3105 技術位置與支撐",
  intent: "QUICK_STOCK_QUESTION",
});
assert.equal(canonical.status, "READY");
assert.equal(canonical.source, "OHLC_MCP");
assert.equal(canonical.formal_research_eligible, true);
assert.equal(canonical.daily?.formal_research_eligible, true);
assert.equal(canonical.intraday_5m?.formal_research_eligible, true);
assert.equal(calls.filter((x) => x.method === "readOhlc").length, 2);
const dailyCall = calls.find((x) => x.method === "readOhlc" && x.args.timeframe === "1d");
assert.equal(dailyCall?.args.mode, "research");
assert.equal(dailyCall?.args.to, "2026-08-24");
assert.equal(dailyCall?.args.limit, 420);

calls.length = 0;
const minute = await readFamilyCanonicalOhlc(env, {
  symbol: "3105", as_of_date: "2026-08-24", question: "3105 1分鐘線", intent: "QUICK_STOCK_QUESTION",
});
assert.deepEqual(calls.filter(x=>x.method==="readOhlc").map(x=>x.args.timeframe),["1d","5m","1m"]);
assert.equal(minute.intraday_1m?.formal_research_eligible,false);
assert.equal(minute.intraday_1m?.timeframe,"1m");
assert.equal(minute.indicators?.intraday_1m,null);

const pendingDailyEnv = {
  OHLC_READ_SERVICE: {
    ...service,
    async readOhlc(args: any) {
      return { ...verifiedStock(args.symbol, args.timeframe), data_status: "PENDING" };
    },
  },
} as any;
const pendingDaily = await readFamilyCanonicalOhlc(pendingDailyEnv, {
  symbol: "3105",
  as_of_date: "2026-08-24",
  question: "3105 技術位置",
  intent: "QUICK_STOCK_QUESTION",
});
assert.equal(pendingDaily.status, "UNAVAILABLE");
assert.equal(pendingDaily.formal_research_eligible, false);
assert.equal(pendingDaily.error, "PENDING");

const pendingIntradayEnv = {
  OHLC_READ_SERVICE: {
    ...service,
    async readOhlc(args: any) {
      const result = verifiedStock(args.symbol, args.timeframe);
      return args.timeframe === "5m" ? { ...result, data_status: "PENDING" } : result;
    },
  },
} as any;
const pendingIntraday = await readFamilyCanonicalOhlc(pendingIntradayEnv, {
  symbol: "3105",
  as_of_date: "2026-08-24",
  question: "3105 技術位置",
  intent: "QUICK_STOCK_QUESTION",
});
assert.equal(pendingIntraday.status, "READY");
assert.equal(pendingIntraday.intraday_5m, null);

const unavailable = await readFamilyCanonicalOhlc({} as any, {
  symbol: "3105",
  as_of_date: "2026-08-24",
});
assert.equal(unavailable.status, "UNAVAILABLE");
assert.equal(unavailable.formal_research_eligible, false);
assert.equal(unavailable.error, "OHLC_READ_SERVICE_NOT_BOUND");

calls.length = 0;
const skippedRegime = await readFamilyMarketRegimeContext(env, {
  as_of_date: "2026-08-24",
  question: "3105 去年營收如何",
  intent: "QUICK_STOCK_QUESTION",
});
assert.equal(skippedRegime.txf_context.status, "UNAVAILABLE");
assert.equal(skippedRegime.txf_context.error, "NOT_REQUIRED_BY_ADAPTIVE_PLAN");
assert.equal(calls.length, 0);

calls.length = 0;
const regime = await readFamilyMarketRegimeContext(env, {
  as_of_date: "2026-08-24",
  question: "3105 完整分析，含技術與市場風險",
  intent: "FULL_STOCK_ANALYSIS",
});
assert.equal(regime.txf_context.status, "READY");
assert.equal(regime.txf_context.formal_research_eligible, false);
assert.equal(regime.global_futures_context.status, "READY");
assert.equal(regime.global_futures_context.formal_research_eligible, false);
assert.equal(calls.filter((x) => x.method === "readTxfOhlc").length, 1);
const txfCall = calls.find((x) => x.method === "readTxfOhlc");
assert.equal(txfCall?.args.trade_date, "2026-08-24");
const globalFutureCalls = calls.filter((x) => x.method === "readGlobalFuturesOhlc");
assert.deepEqual(globalFutureCalls.map((x) => x.args.product), ["MNQ", "NIY", "MES", "GC"]);
assert.equal(globalFutureCalls.every((x) => /^2026-08-\d{2}$/.test(x.args.trade_date) && x.args.trade_date <= "2026-08-24"), true);
assert.equal(globalFutureCalls.every((x) => x.args.lookback_days === undefined), true);
assert.equal(calls.some((x) => /sync|backfill|write/i.test(x.method)), false);

const unverifiedFuturesEnv = {
  OHLC_READ_SERVICE: {
    ...service,
    async readGlobalFuturesOhlc(args: any) {
      return { ...verifiedFuture(args), status: "PENDING", verification_level: null };
    },
  },
} as any;
const unverifiedRegime = await readFamilyMarketRegimeContext(unverifiedFuturesEnv, {
  as_of_date: "2026-08-24",
  question: "3105 完整分析，含市場風險",
  intent: "FULL_STOCK_ANALYSIS",
});
assert.equal(unverifiedRegime.global_futures_context.status, "UNAVAILABLE");
assert.equal(unverifiedRegime.global_futures_context.formal_research_eligible, false);

const mismatchedFutureEnv = {
  OHLC_READ_SERVICE: {
    ...service,
    async readGlobalFuturesOhlc(args: any) {
      return { ...verifiedFuture(args), trade_date: "2026-08-25" };
    },
  },
} as any;
const mismatchedRegime = await readFamilyMarketRegimeContext(mismatchedFutureEnv, {
  as_of_date: "2026-08-24",
  question: "3105 完整分析，含市場風險",
  intent: "FULL_STOCK_ANALYSIS",
});
assert.equal(mismatchedRegime.global_futures_context.status, "UNAVAILABLE");

const quickPlan = planFamilyQuery("3105 技術位置與支撐", ["3105"]);
assert.equal(quickPlan.preferred_reads.includes("txf_context"), true);
assert.equal(quickPlan.preferred_reads.includes("global_futures_context"), true);
const revenuePlan = planFamilyQuery("3105 去年營收如何", ["3105"]);
assert.equal(revenuePlan.preferred_reads.includes("txf_context"), false);

const wranglerText = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const wrangler = JSON.parse(wranglerText.replace(/\/\*[\s\S]*?\*\//g, ""));
assert.equal(Array.isArray(wrangler.services) ? wrangler.services.length : 0, 0);

const bridgeSource = await readFile(new URL("../src/v6/family-ohlc-read-bridge.ts", import.meta.url), "utf8");
const adapterSource = await readFile(new URL("../src/v6/cross-account-read-service.ts", import.meta.url), "utf8");
// The bridge may reference FUGLE_API_KEY only to detect that the read-only direct
// adapter can be constructed. Mutation methods and privileged admin secrets remain forbidden.
assert.doesNotMatch(bridgeSource, /syncOhlc|backfillOhlc|writeOhlc|GITHUB_TOKEN|GLOBAL_FUTURES_ADMIN_KEY/);
assert.match(bridgeSource, /createCrossAccountReadService/);
assert.match(bridgeSource, /FUGLE_API_KEY/);
assert.match(bridgeSource, /formal_research_eligible/);
assert.match(bridgeSource, /VERIFIED_RECEIPT_GZIP_LOGICAL_SHA256_BOUND/);
assert.match(adapterSource, /FUGLE_REST_READ_ONLY/);
assert.match(adapterSource, /data\/OHLC\/tw\/1d/);
assert.match(adapterSource, /readGitHubText/);
assert.doesNotMatch(adapterSource, /updateGitHubJson|putImmutableGitHubJson|placeOrder|submitOrder/);

console.log("family-ohlc-read-bridge: PASS");
