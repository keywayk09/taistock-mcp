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

declare global {
  interface Env {
    CAPITAL_GATEWAY_URL?: string;
    CAPITAL_GATEWAY_TOKEN?: string;
  }
}

export interface CapitalEnv {
  CAPITAL_GATEWAY_URL?: string;   // set only after user approves remote channel
  CAPITAL_GATEWAY_TOKEN?: string; // secret binding, never in code/GitHub
}

export function buildCapitalContextUrl(base: string, symbol: string,
    date?: string, limit?: number): string {
  if (!/^\d{4,6}$/.test(symbol)) throw new Error("invalid symbol");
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

export function unavailable(symbol: string, reason: string) {
  return {
    contract: "capital.live.v1", symbol, status: "unavailable",
    is_realtime: false, source: "capital-sidecar-v2 (quant PC)",
    notes: [reason], data: null,
  };
}

export async function fetchCapitalContext(env: CapitalEnv, symbol: string,
    date?: string, limit?: number,
    fetchFn: typeof fetch = fetch): Promise<unknown> {
  // Double check: remote entry stays OFF unless BOTH are configured.
  // Licensing unconfirmed => neither is set => fail-closed unavailable.
  if (!env.CAPITAL_GATEWAY_URL || !env.CAPITAL_GATEWAY_TOKEN) {
    return unavailable(symbol,
      "capital gateway channel not configured (awaiting licensing + user approval for remote entry)");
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
    if (body.symbol !== symbol || typeof body.status !== "string"
        || typeof body.is_realtime !== "boolean") {
      return unavailable(symbol, "inconsistent gateway contract fields");
    }
    if (date && body.is_realtime) {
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
      "Quant-PC Capital Securities data: last price, best5 snapshot, bounded " +
      "ticks, big/small + inner/outer flow, 1m/5m bars, coverage status. " +
      "Check status/is_realtime before citing; historical best5 is a snapshot, " +
      "not a full-day order book; big/small side is a heuristic, not identity. " +
      "Fail-closed unavailable until quote licensing + remote channel approval.",
    inputSchema: {
      symbol: z.string().regex(/^\d{4,6}$/)
        .describe("4-6 digit Taiwan symbol, e.g. 2464"),
      date: z.string().regex(/^\d{8}$/).optional()
        .describe("optional YYYYMMDD; default today"),
      limit: z.number().int().min(1).max(1000).optional()
        .describe("max ticks, capped at 1000"),
    },
    annotations: { readOnlyHint: true, destructiveHint: false,
      idempotentHint: true, openWorldHint: false },
  }, async ({ symbol, date, limit }) => ({
    content: [{ type: "text" as const,
      text: JSON.stringify(await fetchCapitalContext(env, symbol, date, limit), null, 2) }],
  }));
}
