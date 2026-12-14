import assert from "node:assert/strict";
import test from "node:test";
import { runTpexIsolatedConsumerWithOfficialSources } from "../src/v6/tpex-isolated-consumer-entrypoint.ts";
import { runTpexIsolatedConsumerCycle } from "../src/v6/tpex-isolated-consumer-cycle.ts";
import { resetTwseTradingCalendarCacheForTests } from "../src/v6/twse-trading-calendar-on-demand.ts";
import { createIsinRelayEnvelope } from "../src/v6/official-isin-roster.ts";
import { persistTpexMasterSnapshot } from "../src/v6/tpex-company-master-store.ts";

const DATE = "2026-12-14";
const NOW = Date.UTC(2026, 11, 14, 3, 0, 0);
const REPOSITORY = "keywayk09/taistock-mcp";
const BRANCH = "fix/diamond-tpex-master-session-cache-20261210";
const RELAY = await createIsinRelayEnvelope({market:"otc",publication_date:DATE,source:"OFFICIAL_HTML",rows:
  Array.from({length:900},(_,index)=>({symbol:String(1000+index),name:`測試公司${index}`,sector:"01",
    isin:`TW${String(100000000+index)}0`,listing_date:"2020-01-01",market_label:"上櫃",cfi:"ESXXXX"}))},881,NOW);

function makeFetch(options: { noTrade?: number; staleDate?: string } = {}): typeof fetch {
  const noTrade = options.noTrade ?? 0;
  const staleDate = options.staleDate;
  return async input => {
    const url = new URL(String(input));
    if (url.hostname === "www.twse.com.tw") {
      return Response.json({
        stat: "ok",
        queryYear: 2026,
        data: [["2026-01-01", "元旦休市"]],
      });
    }
    if (url.hostname === "raw.githubusercontent.com" && url.pathname.endsWith("/isin-otc-v1.json")) {
      return Response.json(RELAY);
    }
    if (url.hostname === "www.tpex.org.tw") {
      return Response.json(Array.from({ length: 900 }, (_, index) => ({
        Date: DATE,
        SecuritiesCompanyCode: String(1000 + index),
        CompanyAbbreviation: `測試公司${index}`,
        SecuritiesIndustryCode: "01",
      })));
    }
    if (url.hostname === "mis.twse.com.tw") {
      const requested = (url.searchParams.get("ex_ch") ?? "").split("|").filter(Boolean)
        .map(item => item.match(/^otc_(\d{4})\.tw$/)?.[1]).filter((item): item is string => !!item);
      const offset = Number(requested[0] ?? "1000") - 1000;
      return Response.json({
        rtcode: "0000",
        msgArray: requested.map((code, batchIndex) => {
          const index = offset + batchIndex;
          const isNoTrade = index >= 900 - noTrade;
          return {
            c: code,
            ex: "otc",
            d: staleDate ?? DATE,
            t: "13:30:00",
            o: "10.0",
            h: "11.0",
            l: "9.0",
            z: isNoTrade ? "-" : "10.5",
            y: "10.0",
            v: isNoTrade ? "0" : "1",
          };
        }),
      });
    }
    throw new Error(`unexpected integration-test URL: ${url.origin}${url.pathname}`);
  };
}

function makeEnv() {
  const memory = new Map<string, { sha: string; text: string }>();
  const env = {
    GITHUB_DATA_REPO: REPOSITORY,
    GITHUB_DATA_BRANCH: BRANCH,
    __GITHUB_DATA_MEMORY: memory,
  } as unknown as Env;
  return { env, memory };
}

async function run(options: { noTrade?: number; staleDate?: string } = {}) {
  resetTwseTradingCalendarCacheForTests();
  const { env, memory } = makeEnv();
  const result = await runTpexIsolatedConsumerWithOfficialSources(
    env,
    { repository: REPOSITORY, branch: BRANCH },
    "2330",
    { clock: () => NOW, fetcher: makeFetch(options) },
  );
  return { result, memory };
}

test("official-source adapter persists exact-date 900-row master and keeps writes isolated", async () => {
  const { result, memory } = await run();
  assert.equal(result.status, "ISOLATED_CYCLE");
  assert.equal(result.date, DATE);
  assert.equal(result.verified_price, 900);
  assert.equal(result.threshold, 882);
  assert.equal(result.price_eligible, true);
  assert.match(result.master_content_hash, /^[0-9a-f]{64}$/);
  assert.ok(memory.size > 0, "immutable CAS memory harness should contain master/index records");
  assert.equal(result.canonical_write_allowed, false);
});

test("no-trade rows do not count as prices and the 882/900 gate stays closed", async () => {
  const { result } = await run({ noTrade: 20 });
  assert.equal(result.verified_price, 880);
  assert.equal(result.price_eligible, false);
  assert.equal(result.canonical_write_allowed, false);
});

test("stale MIS dates are rejected by the exact-date gate", async () => {
  const { result } = await run({ staleDate: "2026-12-11" });
  assert.equal(result.verified_price, 0);
  assert.equal(result.price_eligible, false);
  assert.equal(result.mis_status, "IDENTITY_OR_DATE_UNVERIFIED");
  assert.equal(result.canonical_write_allowed, false);
});

test("official completed-session provider bypasses MIS and reports source receipts only", async()=>{
  const {env}=makeEnv();
  const seededRows=Array.from({length:900},(_,index)=>({symbol:String(1000+index),name:`測試公司${index}`,sector:"01"}));
  await persistTpexMasterSnapshot(env,{session_date:DATE,captured_at:new Date(NOW-2*60*60_000).toISOString(),
    source:"TPEX_OPENAPI",primary_error:null,rows:seededRows},900);
  const result=await runTpexIsolatedConsumerCycle(env,{repository:REPOSITORY,branch:BRANCH},{
    clock:()=>NOW,sessionDate:DATE,isOfficialTradingSession:async()=>true,
    loadMaster:async()=>{throw new Error("same-date persisted master must be reused");},
    fetchMis:async()=>{throw new Error("MIS must not be called");},
    fetchOfficialClose:async rows=>({quotes:rows.map(row=>({symbol:row.symbol,source_market:"otc",last_updated:DATE,
      close:10.5,change_percent:5,trade_volume:100,trade_value:1050,price_status:"TRADE_VERIFIED"})),
      source_receipts:{json_sha256:"a".repeat(64),csv_sha256:"b".repeat(64)}}),
    readOhlcEnv:env,
  },"2330");
  assert.equal(result.price_source,"TPEX_OFFICIAL_CLOSE");
  assert.equal(result.price_status,"EXACT_DATE");
  assert.equal(result.verified_price,900);
  assert.equal(result.price_eligible,true);
  assert.equal(result.mis_status,"NOT_CALLED");
  assert.equal(result.source_receipts.json_sha256,"a".repeat(64));
  assert.equal(result.canonical_write_allowed,false);
});

test("official no-trade rows do not qualify toward 882 real prices",async()=>{
  const {env}=makeEnv();
  const result=await runTpexIsolatedConsumerCycle(env,{repository:REPOSITORY,branch:BRANCH},{
    clock:()=>NOW,sessionDate:DATE,isOfficialTradingSession:async()=>true,
    loadMaster:async date=>({schema:"diamond-tpex-company-master-snapshot/v1",session_date:date,
      captured_at:new Date(NOW).toISOString(),source:"TPEX_OPENAPI",primary_error:null,
      rows:Array.from({length:900},(_,index)=>({symbol:String(1000+index),name:`測試公司${index}`,sector:"01"}))}),
    fetchMis:async()=>{throw new Error("MIS must not be called");},
    fetchOfficialClose:async rows=>({quotes:rows.map((row,index)=>index<19
      ?{symbol:row.symbol,source_market:"otc",last_updated:DATE,close:null,change_percent:null,trade_volume:0,trade_value:0,price_status:"NO_TRADE"}
      :{symbol:row.symbol,source_market:"otc",last_updated:DATE,close:10.5,change_percent:5,trade_volume:100,trade_value:1050,price_status:"TRADE_VERIFIED"}),
      source_receipts:{json_sha256:"c".repeat(64),csv_sha256:"d".repeat(64)}}),
    readOhlcEnv:env,
  },"2330");
  assert.equal(result.verified_price,881);
  assert.equal(result.price_eligible,false);
  assert.equal(result.canonical_write_allowed,false);
});
