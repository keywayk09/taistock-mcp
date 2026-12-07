import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readResearchBlindOhlcFallback } from "./research-blind-ohlc-fallback.ts";
import { AUTOMATION_TRANSIENT_HTTP_STATUSES } from "./automation-transport-error.ts";

export const FORMAL_BLIND_OHLC_READER_VERSION = "formal-blind-ohlc-reader/v1.2.0";
const DEFAULT_OHLC_BASE_URL = "https://tv-fugle-1d.keikei99887.workers.dev";

type FormalBlindArgs = {
  symbol: string;
  trade_date: string;
  timeframe: "1m" | "5m";
  decision_time: string;
  limit?: number;
};

type AnyRecord = Record<string, any>;

function normalizeDecisionTime(value: string) {
  const raw = String(value || "").trim();
  return raw.length === 5 ? `${raw}:00` : raw;
}

function identityMatches(receipt: AnyRecord | null, args: FormalBlindArgs) {
  return receipt?.ok === true
    && String(receipt?.symbol || "") === String(args.symbol)
    && String(receipt?.timeframe || "") === String(args.timeframe)
    && String(receipt?.trade_date || "") === String(args.trade_date)
    && normalizeDecisionTime(String(receipt?.decision_time || "")) === normalizeDecisionTime(args.decision_time);
}

function blocked(base: Record<string, unknown>, reason: string, receipt: unknown = null, extra: Record<string, unknown> = {}) {
  return {
    ...base,
    formal_blind_eligible: false,
    formal_research_eligible: false,
    scorecard_eligible: false,
    eligibility_reason: reason,
    canonical_verification_receipt: receipt,
    formal_reader_version: FORMAL_BLIND_OHLC_READER_VERSION,
    ...extra,
  };
}

function tradableReceiptMatches(receipt: AnyRecord | null, args: FormalBlindArgs) {
  return identityMatches(receipt, args)
    && receipt?.formal_blind_eligible === true
    && receipt?.tradable !== false
    && receipt?.cutoff?.leakage_validated === true
    && receipt?.cutoff?.prefix_completeness === true
    && receipt?.verification?.accepted_for_research === true;
}

function noTradeReceiptMatches(receipt: AnyRecord | null, args: FormalBlindArgs) {
  return identityMatches(receipt, args)
    && String(receipt?.data_status || "") === "NO_TRADE_CONFIRMED"
    && String(receipt?.research_disposition || "") === "NO_TRADE_CONFIRMED"
    && receipt?.research_sample_resolved === true
    && receipt?.sample_accounted === true
    && receipt?.tradable === false
    && receipt?.formal_blind_eligible === false
    && receipt?.cutoff?.leakage_validated === true
    && receipt?.verification?.accepted_for_research === true
    && receipt?.verification?.official_verified === true
    && receipt?.verification?.runtime_official_fetch === false;
}

// Diagnostics only: a known non-member must be denied by a real canonical
// verification response, not by a timeout, network failure or unrelated error.
export function isExpectedUnverifiedCanary(record: AnyRecord, args: FormalBlindArgs): boolean {
  const receipt = record.canonical_verification_receipt as AnyRecord | null;
  return record.blocked === true
    && record.formal_blind_eligible === false
    && record.formal_research_eligible === false
    && record.scorecard_eligible === false
    && record.eligibility_reason === "verification_required"
    && record.retryable_transport_error !== true
    && record.returned === 0
    && Array.isArray(record.rows) && record.rows.length === 0
    && identityMatches(receipt,args)
    && receipt?.eligibility_reason === "verification_required"
    && receipt?.formal_blind_eligible === false
    && receipt?.verification?.accepted_for_research === false;
}

function requestBase(input: FormalBlindArgs) {
  return {
    ok: false,
    blocked: true,
    read_only: true,
    market: "tw-stock",
    symbol: String(input.symbol),
    trade_date: String(input.trade_date),
    timeframe: String(input.timeframe),
    rows: [],
    bars: [],
    row_count: 0,
    returned: 0,
    leakage_validated: false,
  };
}

export async function readFormalBlindOhlc(
  env: Env,
  input: FormalBlindArgs,
  fetchImpl: typeof fetch = fetch,
) {
  const baseUrl = String((env as any).OHLC_FORMAL_VERIFICATION_BASE_URL || DEFAULT_OHLC_BASE_URL).replace(/\/+$/, "");
  const params = new URLSearchParams({
    symbol: String(input.symbol),
    timeframe: String(input.timeframe),
    trade_date: String(input.trade_date),
    decision_time: normalizeDecisionTime(input.decision_time),
  });

  // Query the immutable canonical verification disposition first. This ordering
  // is required because a VERIFIED_NO_TRADE frozen member legitimately has no
  // canonical 1m/5m file to read locally. Tradable members still must pass the
  // independent GitHub server-side cutoff gate before they become FORMAL.
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/research/formal-blind-verification?${params.toString()}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "Cache-Control": "no-cache",
        "User-Agent": "taistock-formal-blind-reader/1.2",
      },
    });
  } catch (error) {
    return blocked(
      requestBase(input),
      `CANONICAL_VERIFICATION_HTTP_FAILED:${String((error as Error)?.message || error)}`,
      null,
      { retryable_transport_error: true, transport_error_class: "TRANSIENT_TRANSPORT" },
    );
  }

  const receipt = await response.json().catch(() => null) as AnyRecord | null;
  if (!response.ok) {
    const retryable = AUTOMATION_TRANSIENT_HTTP_STATUSES.has(response.status);
    return blocked(
      requestBase(input),
      `CANONICAL_VERIFICATION_HTTP_${response.status}`,
      receipt,
      retryable ? { retryable_transport_error: true, transport_error_class: "TRANSIENT_TRANSPORT" } : {},
    );
  }

  if (noTradeReceiptMatches(receipt, input)) {
    return {
      ok: true,
      blocked: false,
      read_only: true,
      data_status: "NO_TRADE_CONFIRMED",
      market: "tw-stock",
      symbol: String(input.symbol),
      trade_date: String(input.trade_date),
      timeframe: String(input.timeframe),
      mode: "formal_research_blind_no_trade",
      source: "OHLC_IMMUTABLE_NO_TRADE_VERIFICATION_RECEIPT",
      source_sha: null,
      dataset_id: null,
      dataset_version: null,
      dataset_hash: null,
      row_count: 0,
      returned: 0,
      cutoff: receipt?.cutoff ?? null,
      leakage_validated: receipt?.cutoff?.leakage_validated === true,
      research_disposition: "NO_TRADE_CONFIRMED",
      research_sample_resolved: true,
      sample_accounted: true,
      tradable: false,
      formal_blind_eligible: false,
      formal_research_eligible: false,
      scorecard_eligible: false,
      eligibility_reason: "OFFICIAL_NO_TRADE_CONFIRMED",
      canonical_verification_receipt: receipt,
      retryable_transport_error: false,
      rows: [],
      bars: [],
      formal_reader_version: FORMAL_BLIND_OHLC_READER_VERSION,
    };
  }

  if (!tradableReceiptMatches(receipt, input)) {
    return blocked(
      requestBase(input),
      String(receipt?.eligibility_reason || receipt?.error || "CANONICAL_VERIFICATION_NOT_ELIGIBLE"),
      receipt,
    );
  }

  const fallback = await readResearchBlindOhlcFallback(env, input);
  const fallbackRecord = fallback as AnyRecord;
  if (fallbackRecord.ok !== true
      || fallbackRecord.leakage_validated !== true
      || fallbackRecord.cutoff?.prefix_completeness !== true) {
    const localReason = String(fallbackRecord.error || "LOCAL_CANONICAL_CUTOFF_NOT_ELIGIBLE");
    return blocked(fallbackRecord, localReason, receipt, { local_cutoff_error: localReason });
  }

  return {
    ...fallbackRecord,
    mode: "formal_research_blind",
    source: "GITHUB_CANONICAL_SERVER_SIDE_CUTOFF_PLUS_OHLC_CANONICAL_VERIFICATION",
    research_disposition: "TRADABLE_VERIFIED",
    research_sample_resolved: true,
    sample_accounted: true,
    tradable: true,
    formal_blind_eligible: true,
    formal_research_eligible: true,
    scorecard_eligible: true,
    eligibility_reason: "CANONICAL_OHLC_RESEARCH_GATE_VERIFIED",
    canonical_verification_receipt: receipt,
    retryable_transport_error: false,
    formal_reader_version: FORMAL_BLIND_OHLC_READER_VERSION,
  };
}

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

export function registerFormalBlindOhlcReaderTool(server: McpServer, env: Env) {
  server.registerTool("read_formal_blind_ohlc", {
    description: "正式 Blind OHLC 唯讀入口。先讀 immutable canonical verification disposition：VERIFIED_NO_TRADE 以 accounted/no-trade 語意保留樣本且不產生交易；可交易樣本再以 canonical GitHub 1m/5m 做 server-side decision_time cutoff 與稀疏事件 prefix 結構驗證。只有可交易且兩邊全部一致才具 FORMAL/scorecard 資格。",
    inputSchema: {
      symbol: z.string().trim().regex(/^\d{4,6}$/),
      trade_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      timeframe: z.enum(["1m", "5m"]),
      decision_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/),
      limit: z.number().int().min(1).max(2000).optional().default(300),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (args) => ok(await readFormalBlindOhlc(env, args)));
}
