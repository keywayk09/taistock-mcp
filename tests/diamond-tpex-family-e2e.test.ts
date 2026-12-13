import test from "node:test";
import assert from "node:assert/strict";
import { readCollectionIndex } from "../src/v6/github-data-store.ts";
import { loadFreshTpexQuotes, loadTpexMasterSnapshot, persistTpexMasterSnapshot, TPEX_MASTER_SNAPSHOT_COLLECTION } from "../src/v6/tpex-company-master-store.ts";
import { createCrossAccountReadService } from "../src/v6/cross-account-read-service.ts";
import { readFamilyCanonicalOhlc } from "../src/v6/family-ohlc-read-bridge.ts";
import { inspectMarketPriceQuality } from "../src/v6/mis-price-identity.ts";

const session="2026-12-11", now=Date.parse("2026-12-11T05:00:00Z");
function companies(){return Array.from({length:900},(_,i)=>({symbol:String(1000+i),name:`公司${1000+i}`,sector:"24"}));}
function env(memory=new Map()):any{return {GITHUB_DATA_REPO:"fixture/diamond",GITHUB_DATA_BRANCH:"test",GITHUB_DATA_TOKEN:"test-only-not-a-credential",__GITHUB_DATA_MEMORY:memory};}
// Synthetic fixture deliberately reproduces the 878/900 gate only; it is not live market evidence.
function quoteRows(roster,offset=0){return roster.map((row,i)=>i<878?{...row,close:10+offset,change_percent:1,trade_value:10000,trade_volume:10,price_status:"TRADE_VERIFIED"}:{...row,close:null,change_percent:null,trade_value:null,trade_volume:null,price_status:"UNKNOWN"});}

test("Diamond consumer E2E: immutable TPEx master recovery + fresh MIS quote cycles + read-only canonical OHLC",async()=>{
  const memory=new Map(),writer=env(memory),roster=companies();
  await persistTpexMasterSnapshot(writer,{session_date:session,captured_at:new Date(now).toISOString(),source:"MOPSFIN",primary_error:null,rows:roster});
  const index=await readCollectionIndex(writer,TPEX_MASTER_SNAPSHOT_COLLECTION);
  assert.equal(index.records.length,1);
  const cold=await loadTpexMasterSnapshot(env(memory),session,{now,minimum:881});
  assert.equal(cold?.rows.length,900);
  assert.equal(await loadTpexMasterSnapshot(env(memory),"2026-12-12",{now}),null,"date rotation cannot reuse yesterday's master");

  let misCycles=0;
  assert.ok(cold);
  const cycle1=await loadFreshTpexQuotes(cold,async input=>{misCycles++;assert.equal(input.length,900);return quoteRows(input);});
  const q1=inspectMarketPriceQuality(cycle1,0.98,900);
  assert.equal(q1.verified_price,878);assert.equal(q1.total,900);assert.equal(q1.price_eligible,false);
  assert.equal(q1.minimum,0.98,"98% threshold remains unchanged");
  // New isolate: recover the immutable master and fetch quotes again; master metadata
  // is durable while MIS is refreshed on every consumer cycle.
  const restarted=await loadTpexMasterSnapshot(env(memory),session,{now:now+1000,minimum:881});
  assert.ok(restarted);
  const cycle2=await loadFreshTpexQuotes(restarted,async input=>{misCycles++;return quoteRows(input,0.25);});
  assert.equal(misCycles,2);assert.equal(cycle2[0].close,10.25);
  assert.equal(await loadTpexMasterSnapshot(env(memory),session,{now:now+300_001,minimum:881}),null);

  const dailyPath="data/OHLC/tw/1d/2026/2375.csv";
  const intradayPath="data/OHLC/tw/5m/2026/12/11/2375.csv";
  const daily="date,symbol,open,high,low,close,volume\n2026-12-10,2375,99,101,98,100,1000\n2026-12-11,2375,100,103,99,102,1200\n";
  const intraday="bar_time_tw,symbol,open,high,low,close,volume\n2026-12-11 13:00:00,2375,101,102,100,101,100\n2026-12-11 13:05:00,2375,101,103,101,102,150\n";
  memory.set(dailyPath,{sha:"a".repeat(40),text:daily});memory.set(intradayPath,{sha:"b".repeat(40),text:intraday});
  const beforeReads=memory.size;
  const bridgeEnv:any={...env(memory),GITHUB_DATA_REPO:"keywayk09/tv-papertrader",GITHUB_DATA_BRANCH:"main",OHLC_READ_SERVICE:createCrossAccountReadService(env(memory))};
  const consumed=await readFamilyCanonicalOhlc(bridgeEnv,{symbol:"2375",as_of_date:session,question:"2375 技術位置與支撐",intent:"QUICK_STOCK_QUESTION"});
  assert.equal(consumed.status,"DISPLAY_ONLY");assert.equal(consumed.source,"OHLC_MCP_GITHUB_CANONICAL_READ");
  assert.equal(consumed.data_as_of,session);assert.equal(consumed.formal_research_eligible,false);
  assert.equal(consumed.daily?.rows.at(-1)?.close,102);assert.equal(consumed.intraday_5m?.rows.length,2);
  assert.equal(consumed.daily?.formal_research_eligible,false);
  const stale=await readFamilyCanonicalOhlc(bridgeEnv,{symbol:"2375",as_of_date:"2026-12-12",question:"2375 技術位置",intent:"QUICK_STOCK_QUESTION"});
  assert.equal(stale.data_as_of,session,"freshness reports the last available date instead of relabeling it as the request date");
  assert.equal(stale.formal_research_eligible,false);assert.equal(memory.size,beforeReads,"OHLC consumer performs no writes");
  memory.delete(dailyPath);
  const failed=await readFamilyCanonicalOhlc(bridgeEnv,{symbol:"2375",as_of_date:session,question:"2375 技術位置",intent:"QUICK_STOCK_QUESTION"});
  assert.equal(failed.status,"UNAVAILABLE");assert.equal(failed.formal_research_eligible,false,"missing canonical source fails closed");
  console.log("DIAMOND_TPEX_FAMILY_E2E "+JSON.stringify({master_rows:cold?.rows.length,immutable_records:index.records.length,cold_start_recovery:true,date_rotation_rejected:true,mis_quote_cycles:misCycles,fixture_verified_rows:878,fixture_roster:900,price_threshold:0.98,official_evidence_updated:false,price_eligible:q1.price_eligible,ohlc_source:"GITHUB_CANONICAL_READ_ONLY",ohlc_as_of:session,stale_data_as_of:stale.data_as_of,ohlc_readback_rows:consumed.daily?.rows.length,ohlc_writes:0,missing_source_fail_closed:true}));
});
