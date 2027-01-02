/**
 * Diamond (taistock-mcp) extension: get_capital_live_context
 * Reads Capital Securities tick/best5/flow data from the user's quant PC via
 * the local read-only gateway, reached ONLY through the existing authenticated
 * channel (owner OAuth + approved tunnel/relay). This module adds no public
 * endpoint, no write path, and must be registered on the OWNER MCP only --
 * never FamilyMCP -- until quote licensing + user approval widen scope.
 * Fail-closed: any transport/config problem returns status:"unavailable"
 * with is_realtime:false instead of fabricated or stale-as-live data.
 *
 * Integration fixes 2026-12-29 (logic otherwise unchanged from
 * capital-diamond-tool-20261229.zip):
 * - inputSchema uses zod, matching every existing tool in this repo
 *   (MCP SDK registerTool expects zod raw shape, not plain JSON schema).
 * - URL and TOKEN are BOTH required (double check): a configured URL
 *   without a token must not send an unauthenticated request.
 * - Gateway URL must be https and carry no embedded credentials.
 * - Response contract consistency: contract id, symbol echo, status and
 *   is_realtime types are verified; a dated (historical) query claiming
 *   is_realtime:true is rejected as inconsistent instead of passed through.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { requestCapitalContext, type CapitalCacheEnv } from "./capital-live-cache";

declare global {
  interface Env {
    CAPITAL_GATEWAY_URL?: string;
    CAPITAL_GATEWAY_TOKEN?: string;
    CAPITAL_CACHE?: DurableObjectNamespace;
  }
}

export interface CapitalEnv extends CapitalCacheEnv {
  CAPITAL_GATEWAY_URL?: string;   // optional direct gateway (tunnel) fallback
  CAPITAL_GATEWAY_TOKEN?: string; // secret binding, never in code/GitHub
}

export function buildCapitalContextUrl(base: string, symbol: string,
    date?: string, limit?: number): string {
  if (!/^(\d{4,6}|TXF|TX(0[1-9]|1[0-2]))$/.test(symbol)) throw new Error("invalid symbol");
  const baseUrl = new URL(base);
  if (baseUrl.protocol !== "https:") throw new Error("gateway URL must be https");
  if (baseUrl.username || baseUrl.password) {
    throw new Error("gateway URL must not embed credentials");
  }
  const u = new URL("/v1/capital/context", baseUrl);
  u.searchParams.set("symbol", symbol);
  if (date) {
    if (!/^\d{8}$/.test(date)) throw new Error("invalid date");
    u.searchParams.set("date", date);
  }
  if (limit !== undefined) {
    u.searchParams.set("limit", String(Math.max(1, Math.min(1000, Math.trunc(limit)))));
  }
  u.searchParams.set("scope", "owner");
  return u.toString();
}

export function todayTaipei(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei",
    year: "numeric", month: "2-digit", day: "2-digit" })
    .format(now).replaceAll("-", "");
}
/** A dated query is historical only when date < today (Taipei). Today's
 * date must return the live context, not a contract error. */
export function datedRealtimeInconsistent(date?: string, isRealtime?: boolean): boolean {
  return !!date && !!isRealtime && date < todayTaipei();
}

export function unavailable(symbol: string, reason: string) {
  return {
    contract: "capital.live.v1", symbol, status: "unavailable",
    is_realtime: false, source: "capital-sidecar-v2 (quant PC)",
    notes: [reason], data: null,
  };
}

export async function fetchCapitalContext(env: CapitalEnv, symbol: string,
    date?: string, limit?: number,
    fetchFn: typeof fetch = fetch, cursor?: number, offset?: number): Promise<unknown> {
  // Primary channel (user directive 2026-12-29): on-demand pull. The PC
  // agent reads its local gateway only when this tool is queried; idle
  // periods carry no quote traffic. Timeout/offline -> unavailable.
  if (env.CAPITAL_CACHE && env.CAPITAL_GATEWAY_TOKEN) {
    const ctx = await requestCapitalContext(env, symbol, date, limit, 28000, cursor, offset);
    if (!ctx) return unavailable(symbol,
      "PC pull agent did not answer in time (agent offline or gateway down)");
    if (ctx.contract !== "capital.live.v1" || !(ctx.symbol === symbol || (symbol === "TXF" && /^TX(0[1-9]|1[0-2])$/.test(ctx.symbol)))
        || typeof ctx.status !== "string" || typeof ctx.is_realtime !== "boolean")
      return unavailable(symbol, "inconsistent pull contract fields");
    if (datedRealtimeInconsistent(date, ctx.is_realtime))
      return unavailable(symbol, "inconsistent pull contract: dated query marked realtime");
    return { ...ctx, transport: "on_demand_pull" };
  }
  // Direct-gateway fallback: OFF unless BOTH URL and TOKEN are configured.
  if (!env.CAPITAL_GATEWAY_URL || !env.CAPITAL_GATEWAY_TOKEN) {
    return unavailable(symbol,
      "capital channel not configured");
  }
  let url: string;
  try { url = buildCapitalContextUrl(env.CAPITAL_GATEWAY_URL, symbol, date, limit); }
  catch (e) { return unavailable(symbol, String(e)); }
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${env.CAPITAL_GATEWAY_TOKEN}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return unavailable(symbol, `gateway HTTP ${res.status}`);
    const body: any = await res.json();
    if (body?.contract !== "capital.live.v1") {
      return unavailable(symbol, "unexpected gateway contract");
    }
    if (!(body.symbol === symbol || (symbol === "TXF" && /^TX(0[1-9]|1[0-2])$/.test(body.symbol))) || typeof body.status !== "string"
        || typeof body.is_realtime !== "boolean") {
      return unavailable(symbol, "inconsistent gateway contract fields");
    }
    if (datedRealtimeInconsistent(date, body.is_realtime)) {
      return unavailable(symbol, "inconsistent gateway contract: dated query marked realtime");
    }
    return body; // status/is_realtime/completeness pass through untouched
  } catch (e) {
    return unavailable(symbol, `gateway unreachable: ${String(e)}`);
  }
}

/** Owner MCP only (MyMCP init in owner-content-handler.ts). Never FamilyMCP. */
export function registerCapitalLiveContextTool(server: McpServer, env: CapitalEnv) {
  server.registerTool("get_capital_live_context", {
    title: "Capital tick/best5/flow context (owner, read-only)",
    description:
      "TXF = near-month TX futures. Quant-PC Capital Securities data: last price, best5 snapshot, bounded " +
      "ticks (limit bounds tick list only), full-day big/small + inner/outer flow, " +
      "full-day 1m/5m bars, coverage status. date=today returns live context. " +
      "Check status/is_realtime before citing; historical best5 is a snapshot, " +
      "not a full-day order book; big/small side is a heuristic, not identity. " +
      "Owner private research only; on-demand pull from PC (Capital source, not Fugle); fail-closed when agent offline. Tools list refresh 2026-12-29.",
    inputSchema: {
      symbol: z.string().regex(/^(\d{4,6}|TXF|TX(0[1-9]|1[0-2]))$/)
        .describe("Taiwan symbol e.g. 2464, or TXF for near-month TX futures (auto TXMM)"),
      date: z.string().regex(/^\d{8}$/).optional()
        .describe("optional YYYYMMDD; default today; today = live"),
      limit: z.number().int().min(1).max(1000).optional()
        .describe("max ticks in tick list only (aggregates stay full-day), capped at 1000"),
      cursor: z.number().int().min(0).optional()
        .describe("full-day paging: 0=from open, then completeness.paging.next_cursor until has_more=false"),
      offset: z.number().int().min(0).optional()
        .describe("full-day paging by position (alternative to cursor)"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false,
      idempotentHint: true, openWorldHint: false },
  }, async ({ symbol, date, limit, cursor, offset }) => ({
    content: [{ type: "text" as const,
      text: JSON.stringify(await fetchCapitalContext(env, symbol, date, limit, fetch, cursor, offset), null, 2) }],
  }));
}
