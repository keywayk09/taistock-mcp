import assert from "node:assert/strict";
import { normalizeRefreshScope } from "../src/v6/oauth-refresh-scope.ts";

const grants = new Map([
  ["grant:owner:grant123", { userId: "owner", scope: ["owner:full", "mcp:tools", "offline_access"] }],
  ["grant:family:grant456", { userId: "family", scope: ["family:read"] }],
]);
const env = { OAUTH_KV: { get: async (key: string) => grants.get(key) ?? null } } as unknown as Env;
async function normalize(token: string, scope?: string) {
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: token });
  if (scope !== undefined) body.set("scope", scope);
  const req = new Request("https://example.com/oauth/token", { method: "POST", body });
  return new URLSearchParams(await (await normalizeRefreshScope(req, env)).text()).get("scope");
}
assert.equal(await normalize("owner:grant123:secret", "mcp:tools offline_access"), "owner:full mcp:tools offline_access");
assert.equal(await normalize("family:grant456:secret", "mcp:tools offline_access"), "family:read");
assert.equal(await normalize("owner:grant123:secret"), null);
assert.equal(await normalize("owner:grant123:secret", "family:read mcp:tools"), "family:read mcp:tools");
assert.equal(await normalize("owner:missing:secret", "mcp:tools"), "mcp:tools");
assert.equal(await normalize("owner:grant123:secret", "mcp:tools unknown"), "mcp:tools unknown");
console.log("OAuth refresh scope compatibility passed");
