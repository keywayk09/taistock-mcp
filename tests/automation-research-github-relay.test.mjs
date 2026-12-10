import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BRIDGE_BASE,
  REQUEST_SCHEMA,
  processRelayRequest,
} from '../scripts/automation-research-github-relay-v2.mjs';

async function tempRepo() {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'automation-research-relay-'));
  await fs.mkdir(path.join(cwd, 'runtime/automation-research-relay/requests'), { recursive: true });
  return cwd;
}

async function writeRequest(cwd, request) {
  const relative = `runtime/automation-research-relay/requests/${request.request_id}.json`;
  await fs.writeFile(path.join(cwd, relative), `${JSON.stringify(request, null, 2)}\n`, 'utf8');
  return relative;
}

test('health relay calls only fixed Production bridge and writes read-only response', async () => {
  const cwd = await tempRepo();
  const request = { schema: REQUEST_SCHEMA, request_id: 'health-test-0001', kind: 'health' };
  const relative = await writeRequest(cwd, request);
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), method: init?.method });
    return new Response(JSON.stringify({ ok: true, read_only: true, writer_routes: false }), { status: 200 });
  };
  try {
    const result = await processRelayRequest(relative, cwd);
    assert.equal(result.index.status, 'PASS');
    assert.equal(result.index.read_only, true);
    assert.equal(result.index.writer_routes, false);
    assert.deepEqual(seen, [{ url: `${BRIDGE_BASE}/health`, method: 'GET' }]);
    const written = JSON.parse(await fs.readFile(path.join(cwd, 'runtime/automation-research-relay/responses/health-test-0001/index.json'), 'utf8'));
    assert.equal(written.request_id, 'health-test-0001');
    assert.equal(written.status, 'PASS');
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('formal blind batch stays bounded and ignores arbitrary URL fields', async () => {
  const cwd = await tempRepo();
  const request = {
    schema: REQUEST_SCHEMA,
    request_id: 'blind-test-0001',
    kind: 'formal_blind_batch',
    arbitrary_url: 'https://example.com/should-never-be-used',
    items: [{ id: 's2426-1000', symbol: '2426', trade_date: '2026-08-27', timeframe: '1m', decision_time: '10:00:00', limit: 300 }],
  };
  const relative = await writeRequest(cwd, request);
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return new Response(JSON.stringify({
      ok: true,
      formal_blind_eligible: true,
      formal_research_eligible: true,
      leakage_validated: true,
      scorecard_eligible: true,
      research_disposition: 'TRADABLE_VERIFIED',
      research_sample_resolved: true,
      sample_accounted: true,
      tradable: true,
      returned: 60,
      rows: [{ ts: 1 }],
    }), { status: 200 });
  };
  try {
    const result = await processRelayRequest(relative, cwd);
    assert.equal(result.index.status, 'PASS');
    assert.equal(result.index.item_count, 1);
    assert.equal(result.index.accounted_count, 1);
    assert.equal(result.index.no_trade_count, 0);
    assert.equal(seen.length, 1);
    assert.match(seen[0], /^https:\/\/taistock-mcp\.keywayk09\.workers\.dev\/research\/automation\/formal-blind\?/);
    assert.doesNotMatch(seen[0], /example\.com/);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('verified no-trade Blind member is accounted without becoming tradable or scorecard eligible', async () => {
  const cwd = await tempRepo();
  const request = {
    schema: REQUEST_SCHEMA,
    request_id: 'blind-no-trade-0001',
    kind: 'formal_blind_batch',
    items: [{ id: 's5371-0935', symbol: '5371', trade_date: '2026-09-03', timeframe: '5m', decision_time: '09:35:00', limit: 300 }],
  };
  const relative = await writeRequest(cwd, request);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    blocked: false,
    data_status: 'NO_TRADE_CONFIRMED',
    research_disposition: 'NO_TRADE_CONFIRMED',
    research_sample_resolved: true,
    sample_accounted: true,
    tradable: false,
    leakage_validated: true,
    formal_blind_eligible: false,
    formal_research_eligible: false,
    scorecard_eligible: false,
    eligibility_reason: 'OFFICIAL_NO_TRADE_CONFIRMED',
    returned: 0,
    rows: [],
  }), { status: 200 });
  try {
    const result = await processRelayRequest(relative, cwd);
    assert.equal(result.index.status, 'PASS');
    assert.equal(result.index.item_count, 1);
    assert.equal(result.index.accounted_count, 1);
    assert.equal(result.index.no_trade_count, 1);
    assert.equal(result.index.items[0].status, 'ACCOUNTED_NO_TRADE');
    assert.equal(result.index.items[0].sample_accounted, true);
    assert.equal(result.index.items[0].research_disposition, 'NO_TRADE_CONFIRMED');
    assert.equal(result.index.items[0].returned, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('market snapshot pins one immutable revision and uses one compact export per prefix', async () => {
  const cwd = await tempRepo();
  const request = { schema: REQUEST_SCHEMA, request_id: 'market-test-0001', kind: 'market_snapshot' };
  const relative = await writeRequest(cwd, request);
  const revision = 'a'.repeat(40);
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const value = String(url);
    seen.push(value);
    if (value === `${BRIDGE_BASE}/market-latest`) {
      return new Response(`<p>formal_research_eligible=true</p><p>as_of=2026-08-28</p><p>source_revision=${revision}</p><p>manifest_sha=${'b'.repeat(40)}</p>`, { status: 200 });
    }
    const parsed = new URL(value);
    assert.equal(parsed.pathname, '/research/automation/market-export');
    assert.equal(parsed.searchParams.get('source_revision'), revision);
    assert.equal(parsed.searchParams.get('as_of'), '2026-08-28');
    const prefix = parsed.searchParams.get('prefix');
    assert.match(prefix ?? '', /^[0-9]$/);
    return new Response(JSON.stringify({
      ok: true,
      formal_research_eligible: true,
      source_revision: revision,
      prefix,
      symbols: [{ symbol: `${prefix}001`, institutional: { net_1d: 1 } }],
    }), { status: 200 });
  };
  try {
    const result = await processRelayRequest(relative, cwd);
    assert.equal(result.index.status, 'PASS');
    assert.equal(result.index.as_of, '2026-08-28');
    assert.equal(result.index.source_revision, revision);
    assert.equal(result.index.prefixes.length, 10);
    assert.equal(seen.length, 11, 'one latest call plus exactly ten prefix exports');
    const prefix2 = JSON.parse(await fs.readFile(path.join(cwd, 'runtime/automation-research-relay/responses/market-test-0001/market/prefix-2.json'), 'utf8'));
    assert.equal(prefix2.source_revision, revision);
    assert.equal(prefix2.prefix, '2');
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('transient 503 is retried but remains bounded', async () => {
  const cwd = await tempRepo();
  const request = { schema: REQUEST_SCHEMA, request_id: 'retry-test-0001', kind: 'health' };
  const relative = await writeRequest(cwd, request);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return new Response('busy', { status: 503 });
    return new Response(JSON.stringify({ ok: true, read_only: true, writer_routes: false }), { status: 200 });
  };
  try {
    const result = await processRelayRequest(relative, cwd);
    assert.equal(result.index.status, 'PASS');
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('invalid request kind fails before any network call', async () => {
  const cwd = await tempRepo();
  const request = { schema: REQUEST_SCHEMA, request_id: 'invalid-test-01', kind: 'arbitrary_http', url: 'https://example.com' };
  const relative = await writeRequest(cwd, request);
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error('must not run'); };
  try {
    await assert.rejects(() => processRelayRequest(relative, cwd), /INVALID_REQUEST_KIND/);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('pending queue isolates obsolete and ambiguous requests without blocking valid work or replaying receipts', async () => {
  const { scanRelayQueue } = await import('../scripts/automation-research-relay-pending.mjs');
  const { createHash } = await import('node:crypto');
  const cwd = await tempRepo();
  try {
    const make = id => ({schema:REQUEST_SCHEMA,request_id:id,kind:'health'});
    const old = await writeRequest(cwd,make('older-0001'));
    const newest = await writeRequest(cwd,make('newest-0002'));
    const done = await writeRequest(cwd,make('done-00003'));
    const legacy = await writeRequest(cwd,{schema:REQUEST_SCHEMA,request_id:'legacy-0001',request_kind:'market_snapshot',as_of:'2026-09-01'});
    const root = path.join(cwd,'runtime/automation-research-relay/responses');
    await fs.mkdir(path.join(root,'done-00003'),{recursive:true});
    const raw = await fs.readFile(path.join(cwd,done),'utf8');
    const receipt = {schema:'AUTOMATION_RESEARCH_RELAY_RESPONSE_V1',request_id:'done-00003',request_sha256:createHash('sha256').update(raw).digest('hex'),read_only:true,writer_routes:false,status:'ERROR'};
    await fs.writeFile(path.join(root,'done-00003','index.json'),JSON.stringify(receipt));
    const first = await scanRelayQueue(cwd,[old,newest,done,old,legacy]);
    assert.deepEqual(first.pending,[newest,old].sort());
    assert.deepEqual(first.completed,[done]);
    assert.deepEqual(first.held,[{file:legacy,reason:'RELAY_QUEUE_INVALID_REQUEST_KIND'}]);
    await fs.mkdir(path.join(root,'older-0001'),{recursive:true});
    const second = await scanRelayQueue(cwd,[old,newest,done,legacy]);
    assert.deepEqual(second.pending,[newest]);
    assert.equal(second.held.find(x=>x.file===old)?.reason,'RELAY_QUEUE_UNKNOWN_PARTIAL');
    await fs.writeFile(path.join(root,'done-00003','index.json'),JSON.stringify({...receipt,request_sha256:'wrong'}));
    const third = await scanRelayQueue(cwd,[old,newest,done,legacy,'runtime/automation-research-relay/requests/../bad.json']);
    assert.deepEqual(third.pending,[newest]);
    assert.equal(third.held.find(x=>x.file===done)?.reason,'RELAY_QUEUE_RECEIPT_MISMATCH');
    assert.equal(third.held.length,4);
    assert.equal(await fs.readFile(path.join(cwd,legacy),'utf8'),JSON.stringify({schema:REQUEST_SCHEMA,request_id:'legacy-0001',request_kind:'market_snapshot',as_of:'2026-09-01'},null,2)+'\n');
  } finally { await fs.rm(cwd,{recursive:true,force:true}); }
});
