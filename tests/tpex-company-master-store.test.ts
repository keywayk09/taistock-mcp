import test from "node:test";
import assert from "node:assert/strict";
import { readCollectionIndex } from "../src/v6/github-data-store.ts";
import {
  loadFreshTpexQuotes,
  loadTpexMasterSnapshot,
  persistTpexMasterSnapshot,
  TPEX_MASTER_SNAPSHOT_COLLECTION,
} from "../src/v6/tpex-company-master-store.ts";

function rows(offset = 0) {
  return Array.from({ length: 881 }, (_, i) => ({
    symbol: String(1000 + i),
    name: "公司" + (i + offset),
    sector: "24",
  }));
}
function env(memory = new Map()) {
  return { __GITHUB_DATA_MEMORY: memory } as unknown as Env & { __GITHUB_DATA_MEMORY: Map<string, { sha: string; text: string }> };
}
const now = Date.parse("2026-12-13T10:00:00Z");
const record = (date = "2026-12-13", captured = new Date(now).toISOString(), r = rows()) => ({
  session_date: date, captured_at: captured, source: "MOPSFIN" as const, primary_error: null, rows: r,
});

test("cold start and a new isolate read only the same Taipei-session persisted snapshot", async () => {
  const memory = new Map();
  await persistTpexMasterSnapshot(env(memory), record());
  const afterRestart = await loadTpexMasterSnapshot(env(memory), "2026-12-13", { now });
  assert.equal(afterRestart?.rows.length, 881);
  assert.equal(await loadTpexMasterSnapshot(env(memory), "2026-12-14", { now }), null);
});

test("expired snapshot is not reused after the five-minute recovery bound", async () => {
  const memory = new Map();
  await persistTpexMasterSnapshot(env(memory), record("2026-12-13", new Date(now - 300_001).toISOString()));
  assert.equal(await loadTpexMasterSnapshot(env(memory), "2026-12-13", { now }), null);
});

test("damaged immutable content fails closed on hash validation", async () => {
  const memory = new Map();
  const e = env(memory);
  await persistTpexMasterSnapshot(e, record());
  const index = await readCollectionIndex(e, TPEX_MASTER_SNAPSHOT_COLLECTION);
  const path = index.records[0].path;
  const saved = memory.get(path);
  const corrupted = JSON.parse(saved.text);
  corrupted.rows[0].name = "tampered";
  memory.set(path, { ...saved, text: JSON.stringify(corrupted) });
  await assert.rejects(loadTpexMasterSnapshot(e, "2026-12-13", { now }), /TPEX_MASTER_SNAPSHOT_HASH_MISMATCH/);
});

test("immutable snapshots and CAS index merge retain two concurrent content versions", async () => {
  const memory = new Map();
  const e = env(memory);
  await Promise.all([
    persistTpexMasterSnapshot(e, record("2026-12-13", new Date(now).toISOString(), rows())),
    persistTpexMasterSnapshot(e, record("2026-12-13", new Date(now + 1000).toISOString(), rows(1))),
  ]);
  const index = await readCollectionIndex(e, TPEX_MASTER_SNAPSHOT_COLLECTION);
  assert.equal(index.records.length, 2);
  assert.equal(index.records.every(x => x.session_date === "2026-12-13"), true);
});

test("recovered identity metadata still requests fresh MIS quotes on every snapshot", async () => {
  const master = { rows: rows() };
  let quote = 100;
  let calls = 0;
  const fetchQuotes = async input => { calls++; return { count: input.length, price: quote++ }; };
  const first = await loadFreshTpexQuotes(master, fetchQuotes);
  const second = await loadFreshTpexQuotes(master, fetchQuotes);
  assert.equal(calls, 2);
  assert.notEqual(first.price, second.price);
  assert.equal(first.count, 881);
});
