import { handleFamilyActionCompat } from "./v6/family-action-compat";
import { FAMILY_MCP_TOOL_NAMES } from "./v6/family-mcp";
import { githubDataStoreHealth } from "./v6/github-data-store";
import { runExtendedScheduledMarketDataController } from "./v6/market-data-scheduled-dispatch";
import { getTwMarketDataDayStatus } from "./v6/market-data-day-status";
import { createComposedMcpRuntime } from "./v6/mcp-runtime-composition";
import { getResearchStatus, isAuthorizedResearchRequest } from "./v6/research-pipeline";
import { TW_MARKET_DATA_VERSION } from "./v6/tw-market-data-github";
import { FORMAL_BLIND_OHLC_READER_VERSION, readFormalBlindOhlc, isExpectedUnverifiedCanary } from "./v6/formal-blind-ohlc-reader";

export { FamilyMCP, MyMCP } from "./v6/mcp-runtime-composition";

const FAMILY_SMART_REST_PATHS = new Set([
  "/family-openapi.json",
  "/api/family/query",
  "/api/family/market-context",
  "/api/family/chips",
  "/api/family/analyze",
  "/api/family/compare",
  "/api/family/screen",
  "/api/family/status",
]);

// Fixed positive control: lowest stock code in the existing 2026-08-27 frozen and VERIFIED set.
const FORMAL_BLIND_CANARY = Object.freeze({
  symbol: "1301",
  trade_date: "2026-08-27",
  timeframe: "1m" as const,
  decision_time: "10:00:00",
  limit: 300,
});

// Original canary is outside the frozen universe and has no dated receipt; retain it as a negative control.
const FORMAL_BLIND_NEGATIVE_CANARY = Object.freeze({ ...FORMAL_BLIND_CANARY, symbol: "2426" });

function taipeiDateFromMs(ms: number) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/**
 * Public non-MCP application surface.
 *
 * OAuth-protected Owner/Family MCP requests are intercepted by the composed MCP
 * runtime and delegated through the access broker to isolated content handlers.
 * This handler therefore owns only health/REST/research compatibility endpoints.
 */
const publicAppHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    // Family V3 smart REST is intentionally lazy-loaded only for Family routes.
    // The route contract remains identical; only Worker startup evaluation changes.
    if (FAMILY_SMART_REST_PATHS.has(url.pathname)) {
      const { handleFamilySmartRest } = await import("./v6/family-smart-rest");
      const familySmart = await handleFamilySmartRest(request, env, url);
      if (familySmart) return familySmart;
    }

    const familyCompat = await handleFamilyActionCompat(request, env, url);
    if (familyCompat) return familyCompat;

    if (url.pathname === "/" || url.pathname === "/health") {
      const familyLoginConfigured = Boolean(String(env.FAMILY_OAUTH_LOGIN_SECRET || env.MOM_GPT_API_KEY || "").trim());
      return Response.json({
        service: "Taiwan Stock + Crypto AI MCP",
        status: "ok",
        version: "6.19.0",
        storage: {
          policy: "GITHUB_ONLY_NO_D1_NO_R2",
          github: githubDataStoreHealth(env),
          canonical_repository: env.GITHUB_DATA_REPO || "keywayk09/tv-papertrader",
          canonical_branch: env.GITHUB_DATA_BRANCH || "main",
          canonical_root: "data/",
        },
        durable_objects: {
          primary: "MyMCP",
          family: "FamilyMCP_READ_ONLY_ISOLATED",
          note: "Durable Object lifecycle namespaces are not application data persistence.",
        },
        market_data: {
          version: TW_MARKET_DATA_VERSION,
          storage: "GITHUB_ONLY",
          canonical_repository: env.GITHUB_DATA_REPO || "keywayk09/tv-papertrader",
          canonical_branch: env.GITHUB_DATA_BRANCH || "main",
          canonical_root: "data/market-data/",
          calendar_root: "data/market-calendar/",
          policy: "incremental_ready_monotonic_missing_only_retry",
          ohlc_gateway: "OHLC_MCP_CANONICAL_GITHUB_READ_ONLY",
          cross_account_read: "FUGLE_REST_PLUS_GITHUB_CANONICAL_NO_SERVICE_BINDING",
          stock_live_context: "EPHEMERAL_FUGLE_REST_QUOTE_TRADES_FIVE_LEVEL_BOOK_RECENT_TAPE",
          stock_trade_tape: "RECENT_3_MINUTES_MAX_300_NORMALIZED_PRINTS_NOT_PERSISTED",
          stock_live_persistence: "NONE",
          crypto_gateway: String((env as any).CRYPTO_ENGINE_BASE_URL || "https://tv-crypto-engine.keikei99887.workers.dev"),
          crypto_policy: "CENTRAL_TV_CRYPTO_ENGINE_READ_ONLY_NO_DUPLICATE_FAMILY_ENGINE",
          crypto_tools: ["get_crypto_engine_status", "get_crypto_candidates", "get_crypto_deep_probe"],
          capture_owner: "CLOUDFLARE_CRON_CANONICAL_WRITER",
          execution_policy: "FIVE_MINUTE_WAKE; DUE_LAYER_ONLY; NO_PRIVATE_GITHUB_ACTIONS_DEPENDENCY; NO_2230_HARD_STOP",
          expected_layers: 8,
          kinds: ["institutional", "margin", "securities_lending", "sbl_short_sale"],
          source_lanes: {
            listed: "TWSE_OFFICIAL_DIRECT_TO_CANONICAL_GITHUB",
            otc: "TPEX_OFFICIAL_DIRECT_TO_CANONICAL_GITHUB",
          },
          retry_policy: "PENDING_OR_ERROR_ONLY; READY_NEVER_DOWNGRADES",
          trading_day_policy: "OFFICIAL_CALENDAR_PLUS_WEEKEND_GATE; NO_DATA_NEVER_IMPLIES_HOLIDAY",
          status_endpoint: "/market-data/status?trade_date=YYYY-MM-DD",
          full_market_status_endpoint: "/health/full-market",
          formal_blind_canary_endpoint: "/health/formal-blind",
          full_market_scan_contract: "tw-full-market-source-contract/v1.0.0",
          full_market_scan_policy: "FROZEN_TWSE_OPENAPI_PLUS_MOPSFIN_TWSE_MIS; NO_FUGLE_RANKING; NO_FINMIND_REQUIRED; NO_DIRECT_TPEX_QUOTES",
          full_market_scan_authorized_extension: "EXACT_DATE_TWSE_ISIN_MIS_BACKUP; 98_PERCENT_ROSTER_AND_PRICE_GATES; NO_NEW_WRITER_OR_SCHEDULE",
          swing_screen_policy: "FROZEN_FULL_MARKET_PREFILTER_PLUS_FUGLE_PER_SYMBOL_HISTORY; NO_FINMIND_REQUIRED",
        },
        mcp_endpoint: "/my-mcp",
        legacy_mcp_endpoint: "/mcp",
        family_mcp: {
          endpoint: "/family-mcp",
          oauth_required: true,
          oauth_kv_bound: Boolean(env.OAUTH_KV),
          login_secret_configured: familyLoginConfigured,
          access: "READ_ONLY_ALLOWLIST",
          tools: FAMILY_MCP_TOOL_NAMES,
          intelligence: "V3_ADAPTIVE_SHARED_READ_OPEN_WORLD",
          permission_model: "SAME_RESEARCH_BRAIN_DIFFERENT_PERMISSIONS",
          owner_market_research_reads: "SHARED_BY_DEFAULT_WHEN_AVAILABLE",
          owner_private_context: "DENY_BY_DEFAULT_UNLESS_EXPLICITLY_SHARED",
          realtime: "FUGLE_REST_READ_ONLY_WITH_FIVE_LEVEL_BOOK_AND_RECENT_TRADES",
          crypto: "SAME_FAMILY_MCP_CONNECTION_TO_CENTRAL_TV_CRYPTO_ENGINE_READ_ONLY",
          web_research: "OPEN_WORLD_AUTONOMOUS_ALLOWED",
          swing_screen: "STABLE_FULL_MARKET_CONTRACT_BOUNDED_FUGLE_HISTORY",
          startup_graph: "LAZY_DEEP_FAMILY_MODULES",
        },
        family_read_only_action: "/api/family/query",
        family_read_only_actions: {
          adaptive_query: "/api/family/query",
          analyze_11_point: "/api/family/analyze",
          compare_11_point: "/api/family/compare",
          swing_screen_v2: "/api/family/screen",
          status: "/api/family/status",
        },
        family_openapi: "/family-openapi.json",
        privacy_policy: "/privacy",
        research_status_endpoint: "/research/status",
        tools: 118,
      });
    }

    if (url.pathname === "/health/market-roster" && request.method === "GET") {
      const {readPublishedRosterHealth}=await import("./v6/published-roster-health");
      const result=await readPublishedRosterHealth();
      return Response.json(result,{status:result.ready?200:503,headers:{"Cache-Control":"no-store"}});
    }

    if (url.pathname === "/health/full-market" && request.method === "GET") {
      const { loadStableMarketUniverse, stableUniverseDateQuality, stableUniversePriceQuality, STABLE_MARKET_SOURCE_CONTRACT, STABLE_MARKET_TOOLS_VERSION } = await import("./v6/stable-market-tools");
      // Production smoke retries and concurrent health readers must share the
      // same bounded external fan-out instead of starting a fresh MIS sweep.
      const result = await loadStableMarketUniverse();
      return Response.json({
        status: result.usable ? "ok" : "degraded",
        usable: result.usable,
        coverage_only: true,
        price_quality: stableUniversePriceQuality(result),
        decision_eligible: stableUniverseDateQuality(result).current_date_eligible&&stableUniversePriceQuality(result).price_eligible,
        date_quality: stableUniverseDateQuality(result),
        current_date_eligible: stableUniverseDateQuality(result).current_date_eligible,
        version: STABLE_MARKET_TOOLS_VERSION,
        source_contract: STABLE_MARKET_SOURCE_CONTRACT,
        retrieved_at: result.retrieved_at,
        listed: {
          provider: result.TWSE.provider,
          rows: result.TWSE.normalized_count,
          errors: result.TWSE.errors,
        },
        otc: {
          provider: result.TPEx.provider,
          rows: result.TPEx.normalized_count,
          errors: result.TPEx.errors,
        },
        optional_metadata_errors: result.optional_metadata_errors,
      }, { status: result.usable ? 200 : 503 });
    }

    if (url.pathname === "/health/formal-blind" && request.method === "GET") {
      const result = await readFormalBlindOhlc(env, FORMAL_BLIND_CANARY);
      const negative = await readFormalBlindOhlc(env, FORMAL_BLIND_NEGATIVE_CANARY);
      const negativePassed = isExpectedUnverifiedCanary(negative as Record<string, any>, FORMAL_BLIND_NEGATIVE_CANARY);
      const record = result as Record<string, any>;
      const receipt = record.canonical_verification_receipt as Record<string, any> | null;
      const eligible = record.formal_blind_eligible === true
        && record.formal_research_eligible === true
        && record.scorecard_eligible === true
        && record.leakage_validated === true
        && record.cutoff?.prefix_completeness === true
        && receipt?.formal_blind_eligible === true
        && receipt?.cutoff?.leakage_validated === true
        && receipt?.cutoff?.prefix_completeness === true
        && receipt?.verification?.accepted_for_research === true;

      return Response.json({
        status: eligible && negativePassed ? "ok" : "blocked",
        dry_run: true,
        read_only: true,
        canary: FORMAL_BLIND_CANARY,
        negative_control: { canary: FORMAL_BLIND_NEGATIVE_CANARY, passed: negativePassed, eligibility_reason: negative.eligibility_reason || null, formal_blind_eligible: negative.formal_blind_eligible === true },
        formal_reader_version: record.formal_reader_version || FORMAL_BLIND_OHLC_READER_VERSION,
        data_status: record.data_status || null,
        formal_blind_eligible: record.formal_blind_eligible === true,
        formal_research_eligible: record.formal_research_eligible === true,
        scorecard_eligible: record.scorecard_eligible === true,
        eligibility_reason: record.eligibility_reason || null,
        row_count: Number(record.row_count || 0),
        returned: Number(record.returned || 0),
        cutoff: {
          leakage_validated: record.cutoff?.leakage_validated === true,
          prefix_completeness: record.cutoff?.prefix_completeness === true,
          expected_bar_count: Number(record.cutoff?.expected_bar_count || 0),
          actual_expected_bar_count: Number(record.cutoff?.actual_expected_bar_count || 0),
          missing_slot_count: Number(record.cutoff?.missing_slot_count || 0),
        },
        canonical_verification: receipt ? {
          verification_version: receipt.verification_version || null,
          formal_blind_eligible: receipt.formal_blind_eligible === true,
          eligibility_reason: receipt.eligibility_reason || null,
          cutoff: {
            leakage_validated: receipt.cutoff?.leakage_validated === true,
            prefix_completeness: receipt.cutoff?.prefix_completeness === true,
          },
          verification: {
            accepted_for_research: receipt.verification?.accepted_for_research === true,
            official_verified: typeof receipt.verification?.official_verified === "boolean"
              ? receipt.verification.official_verified
              : null,
            level: receipt.verification?.level || null,
            verification_mode: receipt.verification?.verification_mode || null,
          },
        } : null,
        policy: "NO_ROWS_NO_BARS_NO_POST_DECISION_VALUES",
      }, { status: eligible && negativePassed ? 200 : 503 });
    }

    if (url.pathname === "/market-data/status" && request.method === "GET") {
      const tradeDate = url.searchParams.get("trade_date")?.trim() || taipeiDateFromMs(Date.now());
      return Response.json(await getTwMarketDataDayStatus(env, tradeDate));
    }

    if (url.pathname.startsWith("/research/")) {
      if (!isAuthorizedResearchRequest(request, env)) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      if (url.pathname === "/research/status" && request.method === "GET") {
        return Response.json(await getResearchStatus(env));
      }
      if ((url.pathname === "/research/run" && request.method === "POST") || url.pathname.startsWith("/research/candles/")) {
        return Response.json({
          error: "legacy_research_ohlc_path_disabled",
          policy: "OHLC_MCP_ONLY",
          storage_policy: "GITHUB_ONLY_NO_D1_NO_R2",
          message: "舊 research candle path 已退休；正式 OHLC 請走 OHLC canonical GitHub read。",
        }, { status: 410 });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    }

    return new Response("Not found", { status: 404 });
  },
};

const mcpRuntime = createComposedMcpRuntime(publicAppHandler);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return mcpRuntime.fetch(request, env, ctx);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runExtendedScheduledMarketDataController(env, controller.scheduledTime));
  },
};
