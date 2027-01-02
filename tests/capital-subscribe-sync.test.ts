import assert from "node:assert/strict";
import { CapitalLiveCache, handleCapitalPull }
  from "../src/v6/capital-live-cache.ts";

// In-memory DO storage stand-in.
const store = new Map<string, any>();
const cache = new CapitalLiveCache({
  storage: {
    get: async (k: string) => store.get(k),
    put: async (k: string, v: any) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  },
} as any);
const env: any = {
  CAPITAL_GATEWAY_TOKEN: "test-token",
  CAPITAL_CACHE: {
    idFromName: (n: string) => n,
    get: () => ({ fetch: (url: string, init?: any) =>
      cache.fetch(new Request(url, init)) }),
  },
};
const AUTH = { authorization: "Bearer test-token",
               "content-type": "application/json" };

async function query(body: any, headers: any = AUTH) {
  const p = handleCapitalPull(new Request(
    "https://x/capital/query",
    { method: "POST", headers, body: JSON.stringify(body) }), env);
  // Act as the PC pull agent: take the queued request, reply with context.
  await new Promise(r => setTimeout(r, 50));
  const next = await handleCapitalPull(new Request(
    "https://x/capital/pull/next?wait=1", { headers: AUTH }), env);
  if (next.status === 200) {
    const req: any = await next.json();
    const ctx = { contract: "capital.live.v1", symbol: req.symbol,
      status: "live", is_realtime: true,
      data: { live_subscribed: ["TX01", req.symbol],
              subscribe_pending: req.subscribe ? req.symbol : null } };
    await handleCapitalPull(new Request("https://x/capital/pull/result",
      { method: "POST", headers: AUTH,
        body: JSON.stringify({ id: req.id, context: ctx }) }), env);
    return { res: await p, queued: req };
  }
  return { res: await p, queued: null };
}

// Unauthorized never reaches the queue.
let r = await handleCapitalPull(new Request("https://x/capital/query",
  { method: "POST", body: JSON.stringify({ symbol: "2330", subscribe: true }) }), env);
assert.equal(r.status, 401);

// Plain query: no subscription flags set (preview never subscribes).
let q = await query({ symbol: "2330" });
assert.equal(q.res.status, 200);
assert.equal(q.queued.subscribe, false);
assert.equal(q.queued.unsubscribe, false);

// Explicit subscribe flag is queued for the PC pull agent.
q = await query({ symbol: "2330", subscribe: true });
assert.equal(q.res.status, 200);
assert.equal(q.queued.subscribe, true);
const body: any = await q.res.json();
assert.deepEqual(body.data.live_subscribed, ["TX01", "2330"]);
assert.equal(body.data.subscribe_pending, "2330");

// Unsubscribe flag likewise.
q = await query({ symbol: "1802", unsubscribe: true });
assert.equal(q.queued.unsubscribe, true);
assert.equal(q.queued.subscribe, false);

// Both flags = 400, nothing queued.
r = await handleCapitalPull(new Request("https://x/capital/query",
  { method: "POST", headers: AUTH,
    body: JSON.stringify({ symbol: "2330", subscribe: true, unsubscribe: true }) }), env);
assert.equal(r.status, 400);

// Invalid symbol still rejected even with subscribe.
r = await handleCapitalPull(new Request("https://x/capital/query",
  { method: "POST", headers: AUTH,
    body: JSON.stringify({ symbol: "../etc", subscribe: true }) }), env);
assert.equal(r.status, 400);

console.log("capital subscribe sync tests: ALL PASS");
