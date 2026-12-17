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
  let params = new URLSearchParams(await request.clone().text());
  if (params.get("grant_type") !== "refresh_token") return request;
  // Some public clients send Basic(client_id + ":") on refresh. Accept this
  // encoding only for an existing public client; the provider still verifies
  // the refresh token and its exact client binding.
  const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(request.headers.get("authorization") || "");
  if (basic && !params.has("client_secret")) {
    try {
      const decoded = atob(basic[1]);
      const colon = decoded.indexOf(":");
      const clientId = decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, " "));
      const postedId = params.get("client_id");
      if (colon > 0 && colon === decoded.length - 1 && /^[A-Za-z0-9._~-]{8,256}$/.test(clientId)
        && (!postedId || postedId === clientId)) {
        const client = await env.OAUTH_KV.get<{ clientId?: string; tokenEndpointAuthMethod?: string; clientSecret?: string }>(
          `client:${clientId}`, { type: "json" },
        );
        if (client?.clientId === clientId && client.tokenEndpointAuthMethod === "none" && !client.clientSecret) {
          params.set("client_id", clientId);
          const headers = new Headers(request.headers);
          headers.delete("authorization");
          headers.delete("content-length");
          request = new Request(request.url, { method: request.method, headers, body: params.toString() });
        }
      }
    } catch { /* Leave malformed or unavailable client records to the provider. */ }
  }
  if (!params.has("scope")) return request;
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

/**
 * The provider writes the grant only after authenticating the client and
 * verifying the refresh token. Intercept that specific write to remove the
 * former fixed lifetime. Never create a grant or bypass provider validation.
 */
export async function prepareGrantLifetimeMigration(request: Request, env: Env): Promise<Env> {
  if (request.method !== "POST" || !["/oauth/token", "/token"].includes(new URL(request.url).pathname)
    || !request.headers.get("content-type")?.toLowerCase().includes("application/x-www-form-urlencoded")) return env;
  const form = new URLSearchParams(await request.clone().text());
  if (form.get("grant_type") !== "refresh_token") return env;
  const parts = (form.get("refresh_token") || "").split(":");
  if (parts.length !== 3 || !["owner", "family"].includes(parts[0]) || !/^[A-Za-z0-9_-]{1,128}$/.test(parts[1])) return env;
  const key = `grant:${parts[0]}:${parts[1]}`;
  const required = parts[0] === "owner" ? "owner:full" : "family:read";
  const kv = env.OAUTH_KV;
  const binding = new Proxy(kv, {
    get(target, property) {
      if (property === "put") return async (name: string, value: string, options?: KVNamespacePutOptions) => {
        if (name !== key) return target.put(name, value, options);
        let grant: { userId?: string; scope?: string[]; expiresAt?: number };
        try { grant = JSON.parse(value); } catch { return target.put(name, value, options); }
        if (grant.userId !== parts[0] || !Array.isArray(grant.scope) || !grant.scope.includes(required)
          || typeof grant.expiresAt !== "number" || grant.expiresAt <= Math.floor(Date.now() / 1000) + 60) {
          return target.put(name, value, options);
        }
        delete grant.expiresAt;
        const { expiration: _expiration, expirationTtl: _ttl, ...rest } = options || {};
        await target.put(name, JSON.stringify(grant), rest);
        console.info("OAUTH_GRANT_LIFETIME_MIGRATED", parts[0]);
      };
      const member = Reflect.get(target, property, target);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  return { ...env, OAUTH_KV: binding };
}

/** Record only bounded error categories, never credentials or raw responses. */
export async function recordOAuthTokenFailure(request: Request, response: Response) {
  if (response.ok || !["/oauth/token", "/token"].includes(new URL(request.url).pathname)) return response;
  try {
    const body = await response.clone().json() as { error?: string; error_description?: string };
    const allowed = ["invalid_client", "invalid_grant", "invalid_scope", "invalid_target", "invalid_request", "temporarily_unavailable"];
    const code = allowed.includes(body.error || "") ? body.error : "other";
    const description = String(body.error_description || "").toLowerCase();
    const stage = code === "invalid_client" ? "client_auth"
      : code === "invalid_grant" && description.includes("expired") ? "grant_expired"
      : code === "invalid_grant" && description.includes("not found") ? "grant_missing"
      : code === "invalid_grant" && description.includes("mismatch") ? "client_grant_mismatch"
      : code === "invalid_grant" ? "grant_validation" : "token_exchange";
    console.warn("OAUTH_TOKEN_FAILURE", JSON.stringify({ status: response.status, code, stage }));
  } catch { console.warn("OAUTH_TOKEN_FAILURE", JSON.stringify({ status: response.status, code: "unclassified" })); }
  return response;
}

export async function recordOAuthResourceFailure(request: Request, response: Response) {
  if (response.status !== 403 || !["/my-mcp", "/mcp", "/family-mcp"].includes(new URL(request.url).pathname)) return response;
  try {
    const body = await response.clone().json() as { error?: string };
    if (["insufficient_owner_scope", "insufficient_family_scope"].includes(body.error || "")) {
      console.warn("OAUTH_RESOURCE_FAILURE", JSON.stringify({ status: 403, code: "insufficient_scope", stage: "resource_scope" }));
    }
  } catch { /* Do not log unstructured response bodies. */ }
  return response;
}

/**
 * A successful provider refresh proves the existing client/grant binding.
 * Remove a DCR expiry only for a still-present public client. This never
 * writes grants or secrets. KV has no conditional put, so confidential clients
 * are deliberately left untouched to avoid restoring a rotated credential.
 */
export async function finishPublicClientLifetimeMigration(request: Request, response: Response, env: Env) {
  if (!response.ok || request.method !== "POST" || !["/oauth/token", "/token"].includes(new URL(request.url).pathname)
    || !request.headers.get("content-type")?.toLowerCase().includes("application/x-www-form-urlencoded")) return response;
  try {
    const form = new URLSearchParams(await request.clone().text());
    if (form.get("grant_type") !== "refresh_token") return response;
    let clientId = form.get("client_id") || "";
    const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(request.headers.get("authorization") || "");
    if (basic) {
      const decoded = atob(basic[1]);
      const colon = decoded.indexOf(":");
      if (colon < 1) return response;
      clientId = decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, " "));
    }
    if (!/^[A-Za-z0-9._~-]{8,256}$/.test(clientId)) return response;
    const key = `client:${clientId}`;
    const listed = await env.OAUTH_KV.list({ prefix: key, limit: 1 });
    const entry = listed.keys.find(item => item.name === key);
    if (!entry?.expiration || entry.expiration <= Math.floor(Date.now() / 1000) + 60) return response;
    const current = await env.OAUTH_KV.getWithMetadata<{
      clientId?: string; tokenEndpointAuthMethod?: string; clientSecret?: string;
    }>(key, { type: "json" });
    if (!current.value || current.value.clientId !== clientId
      || current.value.tokenEndpointAuthMethod !== "none" || current.value.clientSecret) return response;
    await env.OAUTH_KV.put(key, JSON.stringify(current.value),
      current.metadata == null ? {} : { metadata: current.metadata });
    console.info("OAUTH_PUBLIC_CLIENT_LIFETIME_MIGRATED");
  } catch {
    console.warn("OAUTH_PUBLIC_CLIENT_LIFETIME_MIGRATION_DEFERRED");
  }
  return response;
}
