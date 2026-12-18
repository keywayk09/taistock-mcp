import { readTaifex } from "./taifex-read";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { z } from "zod";
import { runFamilyMarketChipSummaryWithBrokerWindows } from "./family-broker-query-fast-path";
import { readFamilyStockMarketContext } from "./family-ohlc-read-bridge";
import { familyResearchDirective } from "./family-research-policy";
import { familySharedReadManifest } from "./family-shared-read-plane";
import { registerSharedCryptoMarketTools, SHARED_CRYPTO_TOOL_NAMES } from "./shared-crypto-market-tools";
import { getTwMarketChipSummaryOnDemand } from "./tw-market-chip-on-demand-facade";

export const FAMILY_MCP_VERSION = "family-mcp/v3.6.0";
export const FAMILY_MCP_TOOL_NAMES = [
  "family_engine_status",
  "get_family_market_context",
  "get_family_stock_market_context",
  "screen_family_swing_candidates",
  "get_family_market_chip_summary",
  "get_family_taifex_positions",
  "analyze_family_stock",
  "compare_family_stocks",
  ...SHARED_CRYPTO_TOOL_NAMES,
] as const;

const out = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const symbolSchema = z.string().trim().regex(/^\d{4,6}$/);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function taipeiToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export class FamilyMCP extends McpAgent<Env> {
  server = new McpServer({
    name: "Taiwan Stock + Crypto AI Family",
    version: "3.6.0",
  });

  async init() {
    this.server.registerTool("get_family_taifex_positions", {
      description: "期交所官方三大法人期貨及選擇權交易與未平倉、非三大法人部位估計及臺指選擇權Put/Call Ratio。僅唯讀，指定日期無資料時不以其他日期替代。",
      inputSchema: { date: dateSchema.optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, async ({ date }) => {
      try { return out(await readTaifex("get_taifex_institutional_general", { date })); }
      catch (error) { return out({ ok: false, status: "SOURCE_UNAVAILABLE", error: error instanceof Error ? error.message : String(error) }); }
    });
    this.server.registerTool("family_engine_status", {
      description: "確認Family Shared Read Plane、安全邊界、台股與幣圈共用讀取能力。家人與Owner共用市場/研究讀取能力，但Family永遠唯讀。",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async () => out({
      ok: true,
      service: "Taiwan Stock + Crypto AI Family MCP",
      version: FAMILY_MCP_VERSION,
      intelligence_model: "SAME_RESEARCH_BRAIN_DIFFERENT_PERMISSIONS",
      access: "READ_ONLY_FAMILY_SURFACE",
      tools: FAMILY_MCP_TOOL_NAMES,
      startup_graph: "LAZY_DEEP_FAMILY_MODULES",
      shared_read_plane: familySharedReadManifest(),
      boundaries: {
        production_writes: false,
        diamond_judgment_writes: false,
        strategy_changes: false,
        github_writes: false,
        crypto_orders: false,
        crypto_strategy_changes: false,
        owner_private_context_shared_by_default: false,
        evidence_contract: "family-evidence/v1",
        evidence_identity: "EVIDENCE_CLASS_CANNOT_BE_SELF_PROMOTED",
        formal_market_chip: "OFFICIAL_EXACT_DATE_ON_DEMAND_CURRENT+PUBLISHED_HISTORY_CONTEXT",
        formal_ohlc: "EXISTING_TV_FUGLE_1D_GITHUB_CANONICAL_ONLY",
        stock_live: "EPHEMERAL_READ_ONLY_NO_CANONICAL_WRITE",
        crypto_live: "TV_CRYPTO_ENGINE_PUBLIC_READ_ONLY_NO_ORDER_PATH",
        finmind_price_is_formal_ohlc: false,
      },
      capability_notes: {
        natural_language_query: "REST_QUERY_ADAPTIVE_INTENT_PLANNER",
        market_event_context: "TXF_GLOBAL_FUTURES_JIN10_ENRICHMENT_READ_ONLY",
        jin10_policy: "INTERNAL_ENRICHMENT_ONLY_NO_DEDICATED_PUBLIC_JIN10_TOOL",
        stock_analysis: "INTENT_ADAPTIVE; FULL_ANALYSIS_HAS_FIXED_11_POINT_COMPLETENESS_CONTRACT",
        stock_compare: "COMMON_11_POINT_EVIDENCE_MODEL_ADAPTIVE_RENDERING",
        unified_evidence_bundle: "FAMILY_EVIDENCE_V1_READY",
        evidence_classes: "FORMAL_TRUTH|GOVERNED_CONTEXT|DISPLAY_FALLBACK|WEB_EVIDENCE",
        swing_screening: "V2_FULL_SNAPSHOT_PREFILTER_BOUNDED_DEEP_SCAN",
        realtime: "FUGLE_REST_READ_ONLY_WITH_FIVE_LEVEL_BOOK_AND_RECENT_TRADES",
        current_chip: "OFFICIAL_EXACT_DATE_ON_DEMAND+BROKER_RANKED_FAIL_SOFT+WARRANT_ACTIVITY_NON_DIRECTIONAL",
        broker_multi_window: "MONEYDJ_1D_5D_10D_20D_60D_SERVER_RANKED_BOUNDED",
        formal_chip_history: "PUBLISHED_GENERATION_HISTORY_CONTEXT_READY",
        holder_distribution_400_1000_lots: "FINMIND_FAIL_SOFT",
        monthly_revenue_summary: "READY_WITH_MOM_YOY",
        accounting_summary: "READY_WITH_MARGIN_EPS_CASHFLOW_RISK_FLAGS",
        official_valuation: "TWSE_TPEX_OPENAPI_FAIL_SOFT",
        canonical_ohlc_bridge: "GITHUB_CANONICAL_READ_ONLY",
        stock_live_context_bridge: "LOCAL_FUGLE_REST_QUOTE_TRADES",
        crypto_candidate_bridge: "TV_CRYPTO_ENGINE_LIGHT_DEEP_OI_MARKET_CONTEXT_READ_ONLY",
        crypto_deep_probe_bridge: "TV_CRYPTO_ENGINE_BYBIT_GATE_5M_LOCAL15M_OI_READ_ONLY",
        txf_context_bridge: "FAIL_CLOSED_WHEN_CROSS_ACCOUNT_RPC_UNAVAILABLE",
        global_context_bridge: "FAIL_CLOSED_WHEN_CROSS_ACCOUNT_RPC_UNAVAILABLE",
        web_research: "OPEN_WORLD_AUTONOMOUS_NO_FIXED_SITE_OR_KEYWORD_LIMIT",
        owner_market_research_reads: "SHARED_BY_DEFAULT_WHEN_AVAILABLE",
        global_supply_chain: "SEARCH_AND_VERIFY_WHEN_RELEVANT; NEVER_GUESS",
      },
      research_policy: familyResearchDirective([]),
    }));

    // Family MCP needs a no-symbol market-event entrypoint in addition to the
    // stock-specific tools below. The public tool is deliberately generic: Jin10
    // remains an internal enrichment source rather than a dedicated public tool.
    this.server.registerTool("get_family_market_context", {
      description: "家人版唯讀市場背景入口。使用者詢問金十數據、昨晚美盤、台指期、Fed、利率、全球期貨或『為什麼大盤漲跌』等不一定包含股票代號的問題時使用。內部整合既有TXF、Global Futures與Jin10 MCP enrichment；Jin10只作事件補強，不新增獨立Jin10公開工具，不寫入資料、不下單。",
      inputSchema: {
        question: z.string().trim().min(1).max(2000),
        as_of_date: dateSchema.optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, async ({ question, as_of_date }) => {
      const { buildFamilyMarketQuestionContext } = await import("./family-market-question");
      const result = await buildFamilyMarketQuestionContext(this.env, {
        question,
        as_of_date: as_of_date || taipeiToday(),
        intent: "MARKET_CONTEXT",
      });
      return out({ ...result, requested_tool: "get_family_market_context" });
    });

    this.server.registerTool("get_family_stock_market_context", {
      description: "家人版單股盤中即時入口。直接唯讀Fugle REST quote+trades取得最新成交、最近逐筆、買一到買五、賣一到賣五、深度不平衡與短窗主動買賣；不使用跨Cloudflare帳號Service Binding，不寫GitHub/OHLC/KV/R2/D1，也不下單。",
      inputSchema: {
        symbol: symbolSchema,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ symbol }) => out(await readFamilyStockMarketContext(this.env, {
      symbol,
      books: true,
      wait_ms: 0,
    })));

    // Family Swing V2 is registered when the Family Durable Object is actually
    // initialized, not during Worker top-level module evaluation. Tool surface is
    // unchanged; this only isolates the heavy V2 research/schema graph from startup.
    const { registerFamilyStockSelectionToolsV2 } = await import("./family-stock-selection-v2");
    registerFamilyStockSelectionToolsV2(this.server, this.env);

    this.server.registerTool("get_family_market_chip_summary", {
      description: "家人版唯讀個股籌碼入口。公開工具名稱與 input schema 不變；與 Owner 共用 exact-date on-demand 法人、融資融券、借券/借券賣出、官方權證活動與 MoneyDJ ranked-only 分點，response 追加 1/5/10/20/60 日 server-ranked broker_multi_window。Family 永遠不寫 GitHub、不下單；既有 Published generation 僅作最多180自然日歷史背景。",
      inputSchema: {
        symbol: symbolSchema,
        as_of: dateSchema.optional(),
        calendar_days: z.number().int().min(30).max(180).optional().default(60),
        reference_price: z.number().positive().optional(),
        estimated_financing_cost: z.number().positive().optional(),
        financing_ratio: z.number().min(0.1).max(0.9).optional().default(0.6),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, async (input) => {
      // Keep the shared facade identity visible in this frozen tool implementation;
      // the wrapper calls getTwMarketChipSummaryOnDemand first and only then adds
      // bounded MoneyDJ windows, avoiding a second public tool or input-field drift.
      void getTwMarketChipSummaryOnDemand;
      const result = await runFamilyMarketChipSummaryWithBrokerWindows(this.env, input);
      return out({ ...result, broker_multi_window: result.broker_multi_window });
    });

    this.server.registerTool("analyze_family_stock", {
      description: "家人版完整單股分析入口。提供Family Unified Evidence V1與1到11點完整證據包；正式OHLC讀既有GitHub canonical，盤中五檔/逐筆/短窗主動買賣直接唯讀Fugle REST；當期籌碼使用 Owner 同源 exact-date on-demand read plane，Published generation 僅保留歷史背景，同時允許GPT自由上網延伸研究。",
      inputSchema: {
        symbol: symbolSchema,
        as_of_date: dateSchema.optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, async ({ symbol, as_of_date }) => {
      const { runSmartFamilyAnalysis } = await import("./family-analysis");
      const result = await runSmartFamilyAnalysis(this.env, { symbols: [symbol], as_of_date });
      return out({ ...result, requested_tool: "analyze_family_stock" });
    });

    this.server.registerTool("compare_family_stocks", {
      description: "家人版2到5檔股票比較。每檔使用相同Family Unified Evidence與11點證據模型、Open Web自主補證；最終呈現依使用者真正問題調整，不強迫逐檔輸出11個固定段落。",
      inputSchema: {
        symbols: z.array(symbolSchema).min(2).max(5),
        as_of_date: dateSchema.optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, async ({ symbols, as_of_date }) => {
      const { runSmartFamilyAnalysis } = await import("./family-analysis");
      const result = await runSmartFamilyAnalysis(this.env, { symbols: [...new Set(symbols)], as_of_date });
      return out({ ...result, requested_tool: "compare_family_stocks" });
    });

    // The same Family MCP connection now exposes crypto read tools as well as
    // Taiwan-stock tools. This is intentionally a read-only bridge to the central
    // tv-crypto-engine; no separate family crypto MCP or duplicate engine exists.
    registerSharedCryptoMarketTools(this.server, this.env);
  }
}

