import assert from "node:assert/strict";
import { buildCapitalContextUrl, fetchCapitalContext }
  from "../src/v6/capital-live-context-tool.ts";

const ENV = { CAPITAL_GATEWAY_URL: "https://gw.example", CAPITAL_GATEWAY_TOKEN: "test-token" };

// URL building + clamps
const u = buildCapitalContextUrl("https://gw.example", "2464", "20261228", 5000);
assert.ok(u.includes("symbol=2464") && u.includes("limit=1000") && u.includes("scope=owner"));
assert.throws(() => buildCapitalContextUrl("https://gw.example", "../etc"));
assert.throws(() => buildCapitalContextUrl("https://gw.example", "2464", "2026-12-28"));
assert.throws(() => buildCapitalContextUrl("http://gw.example", "2464"));
assert.throws(() => buildCapitalContextUrl("https://user:pass@gw.example", "2464"));

// Not configured -> fail closed, never fake live (URL/TOKEN double check)
for (const env of [{}, { CAPITAL_GATEWAY_URL: "https://gw.example" },
                   { CAPITAL_GATEWAY_TOKEN: "test-token" }]) {
  const r: any = await fetchCapitalContext(env, "2464");
  assert.equal(r.status, "unavailable"); assert.equal(r.is_realtime, false);
}

// Transport failure -> unavailable
let r: any = await fetchCapitalContext(ENV, "2464",
  undefined, undefined, async () => { throw new Error("down"); });
assert.equal(r.status, "unavailable");

// Pass-through preserves honest status from gateway
r = await fetchCapitalContext(ENV, "2464",
  "20261228", 10, async () => new Response(JSON.stringify({
    contract: "capital.live.v1", symbol: "2464", status: "historical",
    is_realtime: false, data: { quote: { last_price: 193 } } }),
    { status: 200, headers: { "content-type": "application/json" } }));
assert.equal(r.status, "historical"); assert.equal(r.is_realtime, false);

// Wrong contract rejected
r = await fetchCapitalContext(ENV, "2464",
  undefined, undefined, async () => new Response("{}", { status: 200 }));
assert.equal(r.status, "unavailable");

// Symbol echo mismatch rejected
r = await fetchCapitalContext(ENV, "2464",
  undefined, undefined, async () => new Response(JSON.stringify({
    contract: "capital.live.v1", symbol: "2330", status: "live",
    is_realtime: true, data: {} }),
    { status: 200, headers: { "content-type": "application/json" } }));
assert.equal(r.status, "unavailable");

// Dated query claiming realtime rejected as inconsistent
r = await fetchCapitalContext(ENV, "2464",
  "20261228", 10, async () => new Response(JSON.stringify({
    contract: "capital.live.v1", symbol: "2464", status: "live",
    is_realtime: true, data: {} }),
    { status: 200, headers: { "content-type": "application/json" } }));
assert.equal(r.status, "unavailable"); assert.equal(r.is_realtime, false);

console.log("diamond capital tool tests: ALL PASS");
