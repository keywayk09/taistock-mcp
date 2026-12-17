/**
 * Some ChatGPT clients send transport labels on refresh. Preserve the existing
 * internal grant scope only for that narrow compatibility case. The provider
 * still authenticates the client and refresh token and validates the audience.
 */
const TRANSPORT_SCOPES = new Set(["mcp:tools", "offline_access", "openid", "profile", "email"]);

export async function normalizeRefreshScope(request: Request, env: Env): Promise<Request> {
  const path = new URL(request.url).pathname;
  if (request.method !== "POST" || !["/oauth/token", "/token"].includes(path)
    || !request.headers.get("content-type")?.toLowerCase().includes("application/x-www-form-urlencoded")) return request;
  const params = new URLSearchParams(await request.clone().text());
  if (params.get("grant_type") !== "refresh_token" || !params.has("scope")) return request;
  const scopes = (params.get("scope") || "").trim().split(/\s+/).filter(Boolean);
  if (!scopes.includes("mcp:tools") || !scopes.every(scope => TRANSPORT_SCOPES.has(scope))) return request;
  const parts = (params.get("refresh_token") || "").split(":");
  if (parts.length !== 3 || !["owner", "family"].includes(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return request;
  const grant = await env.OAUTH_KV.get<{ userId?: string; scope?: string[] }>(`grant:${parts[0]}:${parts[1]}`, { type: "json" });
  const required = parts[0] === "owner" ? "owner:full" : "family:read";
  if (grant?.userId !== parts[0] || !Array.isArray(grant.scope) || !grant.scope.includes(required)) return request;
  // Never add authority absent from the stored grant. The provider verifies
  // the refresh credential before issuing a token with the selected scope.
  params.set("scope", [required, ...scopes.filter(scope => grant.scope!.includes(scope))].join(" "));
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request.url, { method: request.method, headers, body: params.toString() });
}
