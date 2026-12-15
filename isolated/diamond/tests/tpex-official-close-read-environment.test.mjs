import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { resolveOhlcReadEnvironment, selectOhlcReadSettings } from "../src/v6/ohlc-read-environment.ts";

const root = new URL("../../../", import.meta.url);

test("official completed-session Consumer isolates the OHLC read token and pins source identity", async () => {
  const env = {
    GITHUB_DATA_REPO: "keywayk09/taistock-mcp",
    GITHUB_DATA_BRANCH: "codex/diamond-r12-ohlc-read-isolation-20261215",
    GITHUB_DATA_TOKEN: "diamond-write-token",
    GITHUB_TOKEN: "diamond-write-token",
    OHLC_READ_GITHUB_REPO: "keywayk09/tv-papertrader",
    OHLC_READ_GITHUB_BRANCH: "main",
    OHLC_READ_GITHUB_TOKEN: "dedicated-read-only-token",
  };
  const configured = resolveOhlcReadEnvironment(selectOhlcReadSettings(env));
  assert.equal(configured.ok, true);
  assert.deepEqual(configured.env, {
    GITHUB_DATA_REPO: "keywayk09/tv-papertrader",
    GITHUB_DATA_BRANCH: "main",
    GITHUB_DATA_TOKEN: "dedicated-read-only-token",
  });

  const consumer = await readFile(new URL("../src/v6/tpex-official-close-consumer.ts", import.meta.url), "utf8");
  assert.match(consumer, /resolveTpexOfficialCloseReadOhlcEnv\(env,\s*options\.readOhlcEnv\)/);
  assert.match(consumer, /readOhlcEnv:resolveTpexOfficialCloseReadOhlcEnv/);
});

test("official completed-session Consumer fails closed without its independent token", async () => {
  const env = {
    GITHUB_DATA_REPO: "keywayk09/taistock-mcp",
    GITHUB_DATA_BRANCH: "candidate",
    GITHUB_DATA_TOKEN: "diamond-write-token",
    GITHUB_TOKEN: "diamond-write-token",
    OHLC_READ_GITHUB_REPO: "keywayk09/tv-papertrader",
    OHLC_READ_GITHUB_BRANCH: "main",
  };
  const configured = resolveOhlcReadEnvironment(selectOhlcReadSettings(env));
  assert.deepEqual(configured, { ok: false, error: "OHLC_READ_TOKEN_NOT_CONFIGURED" });
  const consumer = await readFile(new URL("../src/v6/tpex-official-close-consumer.ts", import.meta.url), "utf8");
  assert.match(consumer, /OHLC_READ_CONFIG_ERROR:configured\.error/);
});

test("official Consumer Workflow wires only the dedicated read Secret to the source repo", async () => {
  const workflow = await readFile(new URL(".github/workflows/diamond-tpex-official-close-isolated.yml", root), "utf8");
  assert.ok(workflow.includes("OHLC_READ_GITHUB_REPO: keywayk09/tv-papertrader"));
  assert.ok(workflow.includes("OHLC_READ_GITHUB_BRANCH: main"));
  assert.ok(workflow.includes("OHLC_READ_GITHUB_TOKEN: ${{ secrets.OHLC_READ_GITHUB_TOKEN }}"));
  assert.ok(workflow.includes("  live-ohlc-read-acceptance:"));
  assert.ok(workflow.includes("needs.validate-ohlc-read-isolation.result == 'success'"));
  assert.ok(workflow.includes('run: test -n "${OHLC_READ_GITHUB_TOKEN:-}"'));
});
