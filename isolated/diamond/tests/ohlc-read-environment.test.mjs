import assert from "node:assert/strict";
import test from "node:test";
import { resolveOhlcReadEnvironment } from "../src/v6/ohlc-read-environment.ts";
import { readFamilyCanonicalOhlc } from "../src/v6/family-ohlc-read-bridge.ts";
import { createCrossAccountReadService } from "../src/v6/cross-account-read-service.ts";

const valid = {
  OHLC_READ_GITHUB_REPO: "keywayk09/tv-papertrader",
  OHLC_READ_GITHUB_BRANCH: "main",
  OHLC_READ_GITHUB_TOKEN: "read-only-token",
  GITHUB_DATA_REPO: "keywayk09/taistock-mcp",
  GITHUB_DATA_BRANCH: "codex/diamond-r12-isolated-remote-e2e-20261215",
  GITHUB_DATA_TOKEN: "diamond-write-token",
  GITHUB_TOKEN: "diamond-write-token",
};

test("missing dedicated OHLC settings never fall back to Diamond repository or token", () => {
  const result = resolveOhlcReadEnvironment({
    GITHUB_DATA_REPO: "keywayk09/taistock-mcp",
    GITHUB_DATA_BRANCH: "codex/diamond-r12-isolated-remote-e2e-20261215",
    GITHUB_DATA_TOKEN: "diamond-write-token",
    GITHUB_TOKEN: "diamond-write-token",
  });
  assert.deepEqual(result, { ok: false, error: "OHLC_READ_REPO_NOT_CONFIGURED" });
});

test("family bridge reports missing dedicated config without reading Diamond's repo", async () => {
  const result = await readFamilyCanonicalOhlc({
    GITHUB_DATA_REPO: "keywayk09/taistock-mcp",
    GITHUB_DATA_BRANCH: "codex/diamond-r12-isolated-remote-e2e-20261215",
    GITHUB_DATA_TOKEN: "diamond-write-token",
    GITHUB_TOKEN: "diamond-write-token",
  }, { symbol: "2330", as_of_date: "2026-12-14" });
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.error, "OHLC_READ_REPO_NOT_CONFIGURED");
  assert.equal(result.provenance, null);
});

test("repository and branch identity are exact", () => {
  assert.equal(resolveOhlcReadEnvironment({ ...valid, OHLC_READ_GITHUB_REPO: "keywayk09/taistock-mcp" }).error,
    "OHLC_READ_REPOSITORY_IDENTITY_MISMATCH");
  assert.equal(resolveOhlcReadEnvironment({ ...valid, OHLC_READ_GITHUB_BRANCH: "codex/diamond-r12-isolated-remote-e2e-20261215" }).error,
    "OHLC_READ_BRANCH_IDENTITY_MISMATCH");
});

test("missing independent read token is classified", () => {
  const { OHLC_READ_GITHUB_TOKEN, ...withoutToken } = valid;
  assert.equal(resolveOhlcReadEnvironment(withoutToken).error, "OHLC_READ_TOKEN_NOT_CONFIGURED");
});

test("an explicitly injected read service remains supported without GitHub credentials", () => {
  const readOhlc = async () => ({ ok: false, blocked: true, error: "fixture" });
  const result = resolveOhlcReadEnvironment({ OHLC_READ_SERVICE: { readOhlc } });
  assert.equal(result.ok, true);
  assert.equal(result.env.OHLC_READ_SERVICE.readOhlc, readOhlc);
  assert.equal("GITHUB_DATA_TOKEN" in result.env, false);
});

test("Diamond write token cannot be reused for OHLC reads", () => {
  assert.equal(resolveOhlcReadEnvironment({ ...valid, OHLC_READ_GITHUB_TOKEN: "diamond-write-token" }).error,
    "OHLC_READ_TOKEN_REUSES_DIAMOND_TOKEN");
});

test("resolved environment pins the canonical OHLC source and carries no Diamond write token", () => {
  const result = resolveOhlcReadEnvironment({ ...valid, FUGLE_API_KEY: "fugle-read-key" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.env, {
    GITHUB_DATA_REPO: "keywayk09/tv-papertrader",
    GITHUB_DATA_BRANCH: "main",
    GITHUB_DATA_TOKEN: "read-only-token",
    FUGLE_API_KEY: "fugle-read-key",
  });
  assert.equal("GITHUB_TOKEN" in result.env, false);
});

test("resolved read environment survives the Consumer to bridge handoff", async () => {
  const memory = new Map();
  const resolved = resolveOhlcReadEnvironment({ ...valid, __GITHUB_DATA_MEMORY: memory });
  assert.equal(resolved.ok, true);
  const result = await readFamilyCanonicalOhlc(resolved.env, {
    symbol: "2330",
    as_of_date: "2026-12-14",
  });
  assert.equal(result.error, "GITHUB_READ_CONTENTS_404_OR_SCOPE_MASKED");
  assert.equal(result.provenance.repository, "keywayk09/tv-papertrader");
  assert.equal(result.provenance.branch, "main");
});

test("cross-account GitHub failures retain exact auth and availability classes", async () => {
  const previousFetch = globalThis.fetch;
  try {
    for (const [httpStatus, expected] of [
      [401, "GITHUB_READ_UNAUTHORIZED"],
      [403, "GITHUB_READ_FORBIDDEN"],
      [429, "GITHUB_READ_RATE_LIMITED"],
      [503, "GITHUB_READ_UPSTREAM_FAILURE"],
    ]) {
      globalThis.fetch = async () => new Response(JSON.stringify({ message: "controlled test response" }), {
        status: httpStatus,
        headers: { "content-type": "application/json" },
      });
      const result = await createCrossAccountReadService({
        GITHUB_DATA_REPO: "keywayk09/tv-papertrader",
        GITHUB_DATA_BRANCH: "main",
        GITHUB_DATA_TOKEN: "scoped-read-token",
      }).readOhlc({ symbol: "2330", timeframe: "1d", from: "2026-12-14", to: "2026-12-14", limit: 1 });
      assert.equal(result.error, expected, `HTTP ${httpStatus}`);
      assert.equal(result.blocked, true);
    }

    globalThis.fetch = async () => new Response(JSON.stringify({ message: "Not Found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
    const missing = await createCrossAccountReadService({
      GITHUB_DATA_REPO: "keywayk09/tv-papertrader",
      GITHUB_DATA_BRANCH: "main",
      GITHUB_DATA_TOKEN: "scoped-read-token",
    }).readOhlc({ symbol: "2330", timeframe: "1d", from: "2026-12-14", to: "2026-12-14", limit: 1 });
    assert.equal(missing.error, "GITHUB_READ_CONTENTS_404_OR_SCOPE_MASKED");
    assert.equal(missing.blocked, true);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
