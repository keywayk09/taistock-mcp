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

// The binding only changes the provider's post-validation grant write.
{
  const writes: { key: string; value: string; options: unknown }[] = [];
  const kv = { async put(key: string, value: string, options?: unknown) { writes.push({ key, value, options }); } };
  const testEnv = { OAUTH_KV: kv } as unknown as Env;
  const { prepareGrantLifetimeMigration } = await import("../src/v6/oauth-refresh-scope.ts");
  const req = new Request("https://example.com/oauth/token", {
    method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "family:grant456:secret" }),
  });
  const migrated = await prepareGrantLifetimeMigration(req, testEnv);
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const grant = { userId: "family", scope: ["family:read"], expiresAt, clientId: "existing" };
  await migrated.OAUTH_KV.put("grant:family:grant456", JSON.stringify(grant), { expiration: expiresAt });
  assert.equal(JSON.parse(writes[0].value).expiresAt, undefined);
  assert.equal((writes[0].options as KVNamespacePutOptions).expiration, undefined);
  await migrated.OAUTH_KV.put("grant:owner:other", JSON.stringify(grant), { expiration: expiresAt });
  assert.equal(JSON.parse(writes[1].value).expiresAt, expiresAt);
  await migrated.OAUTH_KV.put("grant:family:grant456", JSON.stringify({ ...grant, expiresAt: 1 }), { expiration: 1 });
  assert.equal(JSON.parse(writes[2].value).expiresAt, 1);
}

{
  const { finishPublicClientLifetimeMigration } = await import("../src/v6/oauth-refresh-scope.ts");
  const key = "client:public12345";
  const client = { clientId: "public12345", tokenEndpointAuthMethod: "none" };
  const writes: string[] = [];
  let value: typeof client | null = client;
  let expiration = Math.floor(Date.now() / 1000) + 3600;
  const kv = {
    async list() { return { keys: [{ name: key, expiration }] }; },
    async getWithMetadata() { return { value, metadata: null }; },
    async put(name: string) { writes.push(name); },
  };
  const testEnv = { OAUTH_KV: kv } as unknown as Env;
  const request = () => new Request("https://example.com/oauth/token", {
    method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", client_id: "public12345" }),
  });
  await finishPublicClientLifetimeMigration(request(), new Response(null, { status: 400 }), testEnv);
  assert.equal(writes.length, 0);
  await finishPublicClientLifetimeMigration(request(), new Response(null, { status: 200 }), testEnv);
  assert.deepEqual(writes, [key]);
  value = null;
  await finishPublicClientLifetimeMigration(request(), new Response(null, { status: 200 }), testEnv);
  assert.equal(writes.length, 1);
  value = client;
  expiration = 1;
  await finishPublicClientLifetimeMigration(request(), new Response(null, { status: 200 }), testEnv);
  assert.equal(writes.length, 1);
}
