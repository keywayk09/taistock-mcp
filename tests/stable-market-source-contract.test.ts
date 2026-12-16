import "./finmind-auth-fallback.test.ts";
import "./first-party-intelligence-sources.test.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const stable = readFileSync("src/v6/stable-market-tools.ts", "utf8");
const swing = readFileSync("src/v6/stable-swing-screen.ts", "utf8");
const entry = readFileSync("src/index-v6.ts", "utf8");
const ownerContent = readFileSync("src/v6/owner-content-handler.ts", "utf8");

assert.match(stable, /tw-full-market-source-contract\/v1\.0\.0/);
assert.match(stable, /exchangeReport\/STOCK_DAY_ALL/);
assert.match(stable, /mopsfin\.twse\.com\.tw\/opendata\/t187ap03_O\.csv/);
assert.match(stable, /mis\.twse\.com\.tw\/stock\/api\/getStockInfo\.jsp/);
assert.match(stable, /MOPSFIN_COMPANY_MASTER_MIS_OTC/);
assert.match(stable, /const MIS_MAX_CONCURRENCY = 5/);
assert.match(stable, /loadMisRowsWithIdentityRecovery<Obj,StableSnapshotRow>\(batches,MIS_MAX_CONCURRENCY,fetchMisOtcBatch/);
const misRowRecoverySource=readFileSync("src/v6/mis-row-identity-recovery.ts","utf8");
assert.match(misRowRecoverySource,/loadMisBatchesWithRecovery<T>\(batches,concurrency,checked\)/);
assert.match(stable, /const MIN_TPEX_COMPLETENESS_RATIO = 0\.98/);
assert.match(stable, /completenessRatio < MIN_TPEX_COMPLETENESS_RATIO/);
assert.match(stable, /twse\.errors\.length === 0/);
assert.match(stable, /tpex\.errors\.length === 0/);
assert.match(stable, /const breadth = universe\?\.usable && stableUniverseDateQuality\(universe\)\.current_date_eligible && priceQuality\?\.price_eligible \? aggregateMarket\(universe\.rows\) : null/);

// Permanent regression guard: these historically blocked Cloudflare egress or
// required a broken token. They may remain elsewhere for optional/individual
// tools, but they must never return to the frozen market-wide module.
assert.doesNotMatch(stable, /fugle\(env,\s*["'`]\/snapshot\/(?:quotes|movers|actives)/);
assert.doesNotMatch(stable, /finmind\(env,/);
assert.doesNotMatch(stable, /www\.tpex\.org\.tw\/openapi\/v1\/tpex_mainboard_quotes/);

// The whole-market swing selector must consume the same frozen universe and may
// deepen only through per-symbol Fugle historical candles. FinMind and Fugle
// market-wide snapshot/ranking must not become required again.
assert.match(swing, /loadStableMarketUniverse\(\)/);
assert.match(swing, /\/historical\/candles\/\$\{symbol\}/);
assert.doesNotMatch(swing, /finmind\(env,/);
assert.doesNotMatch(swing, /\/snapshot\/(?:quotes|movers|actives)/);
assert.match(swing, /screen_family_swing_candidates/);

for (const name of [
  "get_market_rankings",
  "get_market_regime",
  "get_macro_risk_dashboard",
  "get_data_health",
  "screen_family_swing_candidates",
]) {
  assert.ok(ownerContent.includes(`"${name}"`), `${name} must be explicitly suppressed from legacy registration`);
}
assert.match(ownerContent, /registerStableMarketTools\(this\.server, this\.env\)/);
assert.match(ownerContent, /registerStableSwingScreenTool\(this\.server, this\.env\)/);
assert.match(entry, /full_market_scan_policy: "FROZEN_TWSE_OPENAPI_PLUS_MOPSFIN_TWSE_MIS; NO_FUGLE_RANKING; NO_FINMIND_REQUIRED; NO_DIRECT_TPEX_QUOTES"/);
assert.match(entry, /swing_screen_policy: "FROZEN_FULL_MARKET_PREFILTER_PLUS_FUGLE_PER_SYMBOL_HISTORY; NO_FINMIND_REQUIRED"/);

// The live health endpoint is retried by the canonical Production smoke. It must
// reuse the stable universe cache/in-flight request instead of forcing every
// retry to fan out to all MIS batches again.
const fullMarketHealthRoute = entry.slice(
  entry.indexOf('url.pathname === "/health/full-market"'),
  entry.indexOf('url.pathname === "/health/formal-blind"'),
);
assert.match(fullMarketHealthRoute, /loadStableMarketUniverse\(\)/);
assert.doesNotMatch(fullMarketHealthRoute, /loadStableMarketUniverse\(true\)/);

console.log("stable market + swing source contracts locked");


import { loadTpexCompanyMasterWithRetry } from "../src/v6/tpex-company-master-recovery.ts";

{
  let calls = 0;
  const rows = await loadTpexCompanyMasterWithRetry(async () => {
    calls++;
    if (calls === 1) throw new Error("HTTP 503");
    return [1, 2, 3];
  }, 3, async () => {});
  assert.deepEqual(rows, [1, 2, 3]);
  assert.equal(calls, 2);
}
{
  let calls = 0;
  await assert.rejects(loadTpexCompanyMasterWithRetry(async () => {
    calls++;
    if (calls === 1) throw new Error("HTTP 302 redirect blocked");
    return [];
  }, 3, async () => {}), /attempt 1: HTTP 302 redirect blocked; attempt 2: ordinary-stock universe only 0\/3/);
  assert.equal(calls, 2);
}
{
  let calls = 0;
  assert.deepEqual(await loadTpexCompanyMasterWithRetry(async () => {
    calls++;
    return [1, 2, 3];
  }, 3, async () => {}), [1, 2, 3]);
  assert.equal(calls, 1);
}
assert.match(stable, /loadTpexCompanyMasterWithFallback\(/);
assert.match(stable, /loadSharedTpexSnapshot\(force\)/);
assert.match(stable, /return loadSharedTpexSnapshot\(\)/);
assert.match(stable, /if \(inflightUniverse\) return inflightUniverse/);
assert.match(stable, /const stablePromise = loadStableMarketUniverse\(\);\s*await stablePromise\.catch/);
console.log("TPEx bounded retry and source error retention: PASS");


import { resolveScopedMarketRankings } from "../src/v6/scoped-market-ranking.ts";
assert.match(stable, /resolveScopedMarketRankings\(markets, MIN_COVERAGE, async market=>\{\s*const snapshot=await loader\(market\);\s*qualityByMarket.set\(market,inspectMarketPriceQuality\(snapshot.rows,0\.98,snapshot.expected_roster_count\)\);\s*return snapshot;/);
assert.match(stable, /await loadScopedMarketRankings\(markets, ranking, top_n\)/);
{
  const calls: string[] = [];
  const load = async (market: "TSE" | "OTC") => {
    calls.push(market);
    if (market === "OTC") throw new Error("TPEx unavailable");
    const rows = Array.from({length:400},(_,i)=>({market:"TWSE" as const,symbol:String(1000+i),name:"Fixture",sector:"",open:10,high:10,low:10,close:10,previous_close:9,change:1,change_percent:1,trade_volume:100,trade_value:1000,last_updated:"1151207",source:"fixture",trade_value_basis:"official" as const}));
    return {market:"TWSE" as const,provider:"fixture",rows,raw_count:rows.length,normalized_count:rows.length,errors:[]};
  };
  const only = await resolveScopedMarketRankings(["TSE"],{TWSE:400,TPEx:250},load,rows=>rows.slice(0,3),"2026-12-07");
  assert.deepEqual(calls,["TSE"],"do not fetch an unrequested market");
  assert.equal(only.status,"READY");
  assert.equal(only.full_market_usable,false);
  assert.equal(only.results[0].data?.length,3);
  calls.length=0;
  const both = await resolveScopedMarketRankings(["TSE","OTC"],{TWSE:400,TPEx:250},load,rows=>rows.slice(0,3),"2026-12-07");
  assert.equal(both.status,"PARTIAL");
  assert.equal(both.full_market_usable,false);
  assert.equal(both.results[0].status,"READY");
  assert.equal(both.results[1].status,"UNAVAILABLE");
  assert.equal(both.results[1].data,null);
  const failed = await resolveScopedMarketRankings(["OTC"],{TWSE:400,TPEx:250},load,rows=>rows.slice(0,3),"2026-12-07");
  assert.equal(failed.status,"UNAVAILABLE");
  assert.equal(failed.results[0].data,null);
}
console.log("Requested market isolation and explicit partial ranking output: PASS");

import { normalizeSnapshotDate, inspectMarketSnapshotDate } from "../src/v6/market-snapshot-date.ts";
assert.equal(normalizeSnapshotDate("1151204"),"2026-12-04");
assert.equal(normalizeSnapshotDate("20261207 13:30:00"),"2026-12-07");
assert.equal(normalizeSnapshotDate("20260230"),null);
assert.equal(inspectMarketSnapshotDate([{last_updated:"1151204"}],"2026-12-07").date_status,"HISTORICAL_SNAPSHOT");
assert.equal(inspectMarketSnapshotDate([{last_updated:"1151207"},{last_updated:"1151204"}],"2026-12-07").date_status,"MIXED_DATES");
assert.equal(inspectMarketSnapshotDate([{last_updated:null}],"2026-12-07").date_status,"DATE_UNVERIFIED");
assert.equal(inspectMarketSnapshotDate([{last_updated:"1151208"}],"2026-12-07").date_status,"FUTURE_DATE_INVALID");
{
  const snapshot=(date:string)=>({market:"TWSE" as const,provider:"fixture",normalized_count:1,rows:[{last_updated:date}],errors:[]});
  const old=await resolveScopedMarketRankings(["TSE"],{TWSE:1,TPEx:1},async()=>snapshot("1151204"),rows=>rows,"2026-12-07");
  assert.equal(old.status,"HISTORICAL_ONLY");assert.equal(old.results[0].data,null);assert.equal(old.results[0].historical_data?.length,1);assert.equal(old.results[0].decision_eligible,false);
  const slow=await resolveScopedMarketRankings(["TSE"],{TWSE:1,TPEx:1},()=>new Promise<ReturnType<typeof snapshot>>(()=>{}),rows=>rows,"2026-12-07",5);
  assert.equal(slow.status,"UNAVAILABLE");assert.match(slow.results[0].errors[0],/DEADLINE_EXCEEDED/);
}
console.log("Market date identity and ranking response deadline: PASS");


import { parseTwseDatedMarket, loadTwseDatedMarket } from "../src/v6/twse-dated-market-fallback.ts";
{
  const day="2026-12-07";
  const fields=["證券代號","證券名稱","成交股數","成交金額","開盤價","最高價","最低價","收盤價","漲跌(+/-)","漲跌價差"];
  const row=["2330","台積電","10,000","1,010,000","100","103","99","101","<p style='color:red'>+</p>","1.00"];
  const body={stat:"OK",date:"20261207",tables:[{fields,data:[row]}]};
  const parsed=parseTwseDatedMarket(body,day,1,new Map());
  assert.equal(parsed[0].trade_volume,10000);
  assert.equal(parsed[0].trade_value,1010000);
  assert.equal(parsed[0].change_percent,1);
  assert.equal(parsed[0].last_updated,day);
  assert.equal(parsed[0].source,"TWSE_MI_INDEX");
  assert.throws(()=>parseTwseDatedMarket({...body,date:"20261204"},day,1,new Map()),/DATE_OR_STATUS/);
  assert.throws(()=>parseTwseDatedMarket(body,day,2,new Map()),/COVERAGE/);
  assert.throws(()=>parseTwseDatedMarket({...body,tables:[{fields,data:[row,row]}]},day,1,new Map()),/DUPLICATE/);
  assert.throws(()=>parseTwseDatedMarket({...body,tables:[{fields,data:[row],date:"20261204"}]},day,1,new Map()),/TABLE_DATE/);
  const down=[...row];down[8]="<span>-</span>";down[9]="1";
  assert.equal(parseTwseDatedMarket({...body,tables:[{fields,data:[down]}]},day,1,new Map())[0].previous_close,102);
  const bad=[...row];bad[6]="102";
  assert.throws(()=>parseTwseDatedMarket({...body,tables:[{fields,data:[bad]}]},day,1,new Map()),/COVERAGE/);
  const fetcher=async(url:RequestInfo|URL,init?:RequestInit)=>{assert.match(String(url),/date=20261207/);assert.equal(init?.redirect,"manual");assert.ok(init?.signal);return new Response(JSON.stringify(body),{status:200});};
  assert.equal((await loadTwseDatedMarket(day,1,new Map(),fetcher as typeof fetch))[0].symbol,"2330");
  await assert.rejects(loadTwseDatedMarket(day,1,new Map(),(async()=>new Response("",{status:302})) as typeof fetch),/HTTP_302/);
}
assert.match(stable,/selectTwseOfficialSnapshot\(await loadTwseOpenApi\(meta\), meta\)/);
assert.match(stable,/return selectTwseDatedSnapshot\(primary, meta, MIN_COVERAGE\.TWSE, now, loader\);/);
assert.match(readFileSync("src/v6/twse-dated-market-fallback.ts", "utf8"),/Math\.max\(700, Math\.ceil\(primary\.normalized_count \* 0\.98\)\)/);
console.log("TWSE dated official fallback parser and stale-date rejection: PASS");

import { SourceTransportBreaker, isSourceTransportFailure } from "../src/v6/source-transport-breaker.ts";
{
  let clock=0,calls=0;
  const circuit=new SourceTransportBreaker(2,60_000,()=>clock);
  const failed=async()=>{calls++;throw Error("TPEX_3INSTI_OPENAPI_redirect_302:https://www.tpex.org.tw/errors")};
  await assert.rejects(circuit.read("institutional",failed,isSourceTransportFailure),/redirect_302/);
  await assert.rejects(circuit.read("institutional",failed,isSourceTransportFailure),/redirect_302/);
  await assert.rejects(circuit.read("institutional",failed,isSourceTransportFailure),/SOURCE_CIRCUIT_OPEN/);
  assert.equal(calls,2);
  assert.equal(await circuit.read("margin",async()=>123,isSourceTransportFailure),123);
  clock=60_000;
  let release!:(value:number)=>void;
  const probe=circuit.read("institutional",()=>new Promise<number>(resolve=>{release=resolve}),isSourceTransportFailure);
  await assert.rejects(circuit.read("institutional",failed,isSourceTransportFailure),/SOURCE_CIRCUIT_OPEN/);
  release(42);assert.equal(await probe,42);
  assert.equal(await circuit.read("institutional",async()=>43,isSourceTransportFailure),43);
  for(let i=0;i<4;i++)await assert.rejects(circuit.read("semantic",async()=>{throw Error("source_date_mismatch")},isSourceTransportFailure),/source_date_mismatch/);
  assert.equal(await circuit.read("semantic",async()=>7,isSourceTransportFailure),7);
  await assert.rejects(circuit.read("retry",failed,isSourceTransportFailure),/redirect/);
  await assert.rejects(circuit.read("retry",failed,isSourceTransportFailure),/redirect/);
  clock+=60_000;
  await assert.rejects(circuit.read("retry",failed,isSourceTransportFailure),/redirect/);
  await assert.rejects(circuit.read("retry",failed,isSourceTransportFailure),/SOURCE_CIRCUIT_OPEN/);
  assert.equal(isSourceTransportFailure(Error("TPEX_RELAY_MANIFEST_http_404:Not Found")),false);
  assert.equal(isSourceTransportFailure(Error("TPEX_http_429:rate limit")),true);
  assert.equal(isSourceTransportFailure(new DOMException("timeout","TimeoutError")),true);
}
{
  const fields=["證券代號","證券名稱","成交股數","成交金額","開盤價","最高價","最低價","收盤價","漲跌(+/-)","漲跌價差"];
  const row=["2330","台積電","10000","1010000","100","103","99","101","+","1"];
  const etf=[...row];etf[0]="0050";etf[1]="元大台灣50";
  const rows=parseTwseDatedMarket({stat:"OK",date:"20261207",tables:[{fields,data:[row,etf]}]},"2026-12-07",1,new Map());
  assert.deepEqual(rows.map(r=>r.symbol),["2330"]);
}
{
  let clock=0;
  const circuit=new SourceTransportBreaker(2,60_000,()=>clock);
  const bad=async()=>{throw new Error("TPEX_http_503:fixture")};
  let oldSuccess!:(v:number)=>void,oldFailure!:(e:Error)=>void;
  const slow=circuit.read("race",()=>new Promise<number>(r=>{oldSuccess=r}),isSourceTransportFailure);
  const late=circuit.read("race",()=>new Promise<number>((_,r)=>{oldFailure=r}),isSourceTransportFailure);
  const lateCheck=assert.rejects(late,/503/);
  await assert.rejects(circuit.read("race",bad,isSourceTransportFailure),/503/);
  await assert.rejects(circuit.read("race",bad,isSourceTransportFailure),/503/);
  oldSuccess(1);assert.equal(await slow,1);
  await assert.rejects(circuit.read("race",async()=>2,isSourceTransportFailure),/SOURCE_CIRCUIT_OPEN/);
  clock=60_000;
  let release!:(v:number)=>void;
  const probe=circuit.read("race",()=>new Promise<number>(r=>{release=r}),isSourceTransportFailure);
  oldFailure(new Error("TPEX_http_503:late"));await lateCheck;
  await assert.rejects(circuit.read("race",async()=>3,isSourceTransportFailure),/SOURCE_CIRCUIT_OPEN/);
  release(4);assert.equal(await probe,4);
  assert.equal(await circuit.read("race",async()=>5,isSourceTransportFailure),5);
}
console.log("TPEx transport circuit isolation, half-open recovery and ETF exclusion: PASS");
console.log("TPEx stale in-flight completion cannot reset or extend circuit: PASS");

import {parseTpexCompanyMasterJson,loadTpexCompanyMasterWithFallback,createTpexSnapshotLoader,TPEX_FALLBACK_MINIMUM} from "../src/v6/tpex-company-master-recovery.ts";
{
 const day="2026-12-07";
 const row={Date:"1151207",SecuritiesCompanyCode:"5347",CompanyAbbreviation:"世界",SecuritiesIndustryCode:"24"};
 assert.deepEqual(parseTpexCompanyMasterJson([row,{...row,SecuritiesCompanyCode:"0050"}],day,1),[{symbol:"5347",name:"世界",sector:"24"}]);
 assert.throws(()=>parseTpexCompanyMasterJson([row,row],day,1),/DUPLICATE/);
 assert.throws(()=>parseTpexCompanyMasterJson([{...row,Date:"1151204"}],day,1),/DATE_UNVERIFIED/);
 assert.throws(()=>parseTpexCompanyMasterJson([row],day),/COVERAGE/);
 assert.equal(TPEX_FALLBACK_MINIMUM,881);
 let primary=0,backup=0;
 const recovered=await loadTpexCompanyMasterWithFallback(async()=>{primary++;throw Error("timeout")},async()=>{backup++;return [row]},1);
 assert.equal(recovered.source,"TPEX_OPENAPI");assert.equal(recovered.primary_error,"timeout");
 assert.equal(primary,1);assert.equal(backup,1);
 assert.equal((await loadTpexCompanyMasterWithFallback(async()=>[row],async()=>{throw Error("unused")},1)).source,"MOPSFIN");
 await assert.rejects(loadTpexCompanyMasterWithFallback(async()=>[],async()=>{throw Error("bad date")},1),/ordinary-stock universe.*bad date/);
 let clock=Date.parse(day+"T00:00:00Z"),calls=0;
 const shared=createTpexSnapshotLoader(async()=>{calls++;return {ok:true}},v=>v.ok,15_000,()=>clock);
 await Promise.all([shared(),shared(true),shared()]);assert.equal(calls,1);
 await shared();assert.equal(calls,1);
 clock+=15_001;await shared();assert.equal(calls,2);
 clock+=86_400_000;await shared();assert.equal(calls,3);
 let badCalls=0;const failed=createTpexSnapshotLoader(async()=>{badCalls++;return {ok:false}},v=>v.ok);
 await failed();await failed();assert.equal(badCalls,2);
 const limits=await resolveScopedMarketRankings(["TSE","OTC"],{TWSE:1,TPEx:1},async market=>{
   await new Promise(r=>setTimeout(r,20));return {market:market==="TSE"?"TWSE" as const:"TPEx" as const,provider:"fixture",rows:[{last_updated:day}],normalized_count:1,errors:[]};
 },rows=>rows,day,{TSE:5,OTC:100});
 assert.equal(limits.results[0].status,"UNAVAILABLE");assert.equal(limits.results[1].status,"READY");
}
console.log("TPEx alternate official company master, date/identity gates, shared snapshot and market deadline: PASS");

import {loadMisBatchesWithRecovery,MIS_FIRST_TIMEOUT_MS,MIS_RETRY_TIMEOUT_MS} from "../src/v6/mis-batch-recovery.ts";
{
 const batches=Array.from({length:9},(_,i)=>Array.from({length:100},(_,j)=>String(1000+100*i+j)));
 const calls=new Map<string,number>();let active=0,peak=0;
 const good=await loadMisBatchesWithRecovery(batches,5,async(symbols,timeout)=>{
   const key=symbols[0],n=(calls.get(key)??0)+1;calls.set(key,n);
   assert.equal(timeout,n===1?MIS_FIRST_TIMEOUT_MS:MIS_RETRY_TIMEOUT_MS);
   active++;peak=Math.max(peak,active);await Promise.resolve();active--;
   if(key==="1200"&&n===1)throw new DOMException("fixture timeout","TimeoutError");
   return symbols;
 });
 assert.equal(peak,5);assert.equal(calls.size,9);assert.equal([...calls.values()].reduce((a,b)=>a+b,0),10);
 assert.equal(calls.get("1200"),2);assert.equal(good.recovered.length,1);
 assert.equal(good.results.flatMap(r=>r.status==="fulfilled"?r.value:[]).length,900);
 const both=await loadMisBatchesWithRecovery(batches,5,async symbols=>{
   if(symbols[0]==="1200")throw new DOMException("persistent","TimeoutError");return symbols;
 });
 assert.equal(both.results[2].status,"rejected");
 if(both.results[2].status==="rejected")assert.match(String(both.results[2].reason),/initial: persistent; retry: persistent/);
 let semantic=0;
 const invalid=await loadMisBatchesWithRecovery(batches,5,async symbols=>{
   if(symbols[0]==="1200"){semantic++;throw Error("TWSE MIS OTC returned invalid JSON");}return symbols;
 });
 assert.equal(semantic,1);assert.equal(invalid.results[2].status,"rejected");
 let outage=0;
 const down=await loadMisBatchesWithRecovery(batches,5,async()=>{outage++;throw new DOMException("down","TimeoutError")});
 assert.equal(outage,9);assert.equal(down.recovered.length,0);
 assert.ok(down.results.every(r=>r.status==="rejected"));
}
console.log("MIS targeted failed-batch recovery, concurrency bound and broad outage fail-closed: PASS");

{
  // Replay the observed 5/9 transient failures, with 395 initially valid rows.
  // Fixture only: no claim of live source recovery.
  const batches=Array.from({length:9},(_,i)=>Array.from({length:100},(_,j)=>String(1000+100*i+j)));
  const failed=new Set(["1000","1200","1400","1500","1800"]);
  let calls=0,splitCalls=0,splitActive=0,splitPeak=0;
  const recovered=await loadMisBatchesWithRecovery(batches,5,async(symbols,timeout)=>{
    calls++;
    if(symbols.length===100){
      if(failed.has(symbols[0]))throw new DOMException("initial timeout","TimeoutError");
      return symbols[0]==="1100"?symbols.slice(0,95):symbols;
    }
    assert.equal(symbols.length,50);assert.equal(timeout,4_000);
    assert.ok(failed.has(String(Math.floor(Number(symbols[0])/100)*100)));
    splitCalls++;splitActive++;splitPeak=Math.max(splitPeak,splitActive);
    await Promise.resolve();splitActive--;
    return symbols;
  });
  const rows=recovered.results.flatMap(r=>r.status==="fulfilled"?r.value:[]);
  assert.equal(calls,19);assert.equal(splitCalls,10);assert.equal(splitPeak,3);
  assert.equal(rows.length,895);assert.equal(new Set(rows).size,895);
  assert.equal(recovered.recovered.length,5);assert.equal(recovered.partialRows.length,0);
  const partial=await loadMisBatchesWithRecovery(batches,5,async symbols=>{
    if(symbols.length===100&&failed.has(symbols[0]))throw new DOMException("initial timeout","TimeoutError");
    if(symbols[0]==="1050")throw new DOMException("split timeout","TimeoutError");
    return symbols;
  });
  assert.equal(partial.results[0].status,"rejected");
  assert.equal(partial.partialRows.length,50);
  assert.equal(partial.recovered.length,4);
  assert.equal(partial.results.flatMap(r=>r.status==="fulfilled"?r.value:[]).length+partial.partialRows.length,850);
  let semanticCalls=0;
  const mixed=await loadMisBatchesWithRecovery(batches,5,async symbols=>{
    if(symbols[0]==="1000"){semanticCalls++;throw Error("TWSE MIS OTC returned invalid JSON");}
    if(symbols.length===100&&failed.has(symbols[0]))throw new DOMException("initial timeout","TimeoutError");
    return symbols;
  });
  assert.equal(semanticCalls,1);assert.equal(mixed.results[0].status,"rejected");
  assert.equal(mixed.recovered.length,4);
  let broadCalls=0;
  const broad=await loadMisBatchesWithRecovery(batches,5,async symbols=>{
    broadCalls++;if(Number(symbols[0])<1600)throw new DOMException("broad outage","TimeoutError");
    return symbols;
  });
  assert.equal(broadCalls,9);assert.equal(broad.recovered.length,0);
}
assert.match(misRowRecoverySource,/const raw:T\[\]=\[\.\.\.partialRows\]/);
console.log("MIS five-failure split recovery, partial preservation and bounded outage: PASS");


import {parseTpexMasterRelay,loadTpexCompanyMasterRelay,TPEX_COMPANY_MASTER_JSON} from "../src/v6/tpex-company-master-recovery.ts";
{
 const day="2026-12-07";
 const payload=JSON.stringify(Array.from({length:900},(_,i)=>({Date:"1151207",SecuritiesCompanyCode:String(1000+i),CompanyAbbreviation:"fixture",SecuritiesIndustryCode:"24"})));
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(payload)))).map(x=>x.toString(16).padStart(2,"0")).join("");
 const envelope={schema:"TPEX_COMPANY_MASTER_RELAY_V1",source_owner:"TPEx",source_date:day,endpoint:TPEX_COMPANY_MASTER_JSON,row_count:900,csv_count:900,intersection_count:900,sha256:hash,payload};
 assert.equal((await parseTpexMasterRelay(envelope,day)).length,900);
 await assert.rejects(parseTpexMasterRelay({...envelope,source_date:"2026-12-04"},day),/IDENTITY/);
 await assert.rejects(parseTpexMasterRelay({...envelope,payload:payload+" "},day),/SHA_MISMATCH/);
 await assert.rejects(parseTpexMasterRelay({...envelope,intersection_count:899},day),/COUNT_MISMATCH/);
 const loader:typeof fetch=async input=>{assert.match(String(input),/2026-12-07\/company-master-v1\.json$/);return Response.json(envelope)};
 assert.equal((await loadTpexCompanyMasterRelay(day,loader)).length,900);
 let direct=0;
 const recovered=await loadTpexCompanyMasterWithFallback(async()=>{throw Error("timeout")},async()=>{direct++;return []},881,()=>loadTpexCompanyMasterRelay(day,loader));
 assert.equal(recovered.source,"TPEX_RELAY");assert.equal(direct,0);
 await assert.rejects(loadTpexCompanyMasterWithFallback(async()=>{throw Error("timeout")},async()=>{throw Error("302")},881,async()=>{throw Error("bad hash")}),/timeout.*bad hash.*302/);
}
console.log("TPEx company master exact-date relay, integrity and fallback order: PASS");

import { aggregateMarket, regimeFromAggregate } from "../src/v6/market-breadth.ts";
import type { StableSnapshotRow } from "../src/v6/stable-market-tools.ts";
assert.match(stable, /import \{ aggregateMarket, regimeFromAggregate \} from "\.\/market-breadth"/);
{
  const fixture = (values: Array<number | null>): StableSnapshotRow[] => values.map((change_percent, i) => ({
    market:"TWSE", symbol:String(1000+i), name:"Fixture", sector:"", open:10, high:10, low:10, close:10, previous_close:10,
    change:0, change_percent, trade_volume:100, trade_value:1000, last_updated:"1151209", source:"fixture", trade_value_basis:"official"
  }));
  const aggregate = (values: Array<number | null>) => aggregateMarket(fixture(values));
  assert.equal(aggregate([-1,2]).median_change_percent,0.5);
  assert.equal(aggregate([-2,-1,3,4]).median_change_percent,1);
  assert.equal(aggregate([-2,1,4]).median_change_percent,1);
  assert.equal(aggregate([1]).median_change_percent,1);
  assert.equal(aggregate([]).median_change_percent,0);
  assert.equal(aggregate([null,1]).stocks,1);
  assert.equal(aggregate([1,2]).advance_decline_ratio,null);
  assert.equal(regimeFromAggregate(aggregate([1,2])),"risk_on");
  assert.equal(regimeFromAggregate(aggregate([0.5,0.5])),"mixed");
  assert.equal(regimeFromAggregate(aggregate([0,0])),"mixed");
  assert.equal(regimeFromAggregate(aggregate([])),"mixed");
  assert.equal(regimeFromAggregate(aggregate([-1,-2])),"risk_off");
  assert.equal(regimeFromAggregate(aggregate([-1,1])),"mixed");
  assert.equal(regimeFromAggregate(aggregate([-1,1,2])),"risk_on");
  assert.equal(regimeFromAggregate(aggregate([-2,-1,1])),"risk_off");
  const result=aggregate([2,-1,0]);
  assert.equal(result.advancers+result.decliners+result.unchanged,result.stocks);
  assert.equal(result.total_trade_value,3000);
  assert.equal(result.top_gainers[0].change_percent,2);
  assert.equal(result.top_losers[0].change_percent,-1);
  assert.equal(JSON.parse(JSON.stringify(aggregate([1,2]))).advance_decline_ratio,null);
}
console.log("Market breadth median and zero-decliner regime boundary: PASS");


import { selectTwseDatedSnapshot } from "../src/v6/twse-dated-market-fallback.ts";
{
  const rowsFor=(day:string,n=1083):StableSnapshotRow[]=>Array.from({length:n},(_,i)=>({market:"TWSE",symbol:String(1000+i),name:"Fixture",sector:"",open:10,high:11,low:9,close:10,previous_close:9,change:1,change_percent:11.11,trade_volume:1000,trade_value:10000,last_updated:day,source:"fixture",trade_value_basis:"official"}));
  const primary=(day:string,n=1083)=>({market:"TWSE" as const,provider:"TWSE_OPENAPI_STOCK_DAY_ALL",rows:rowsFor(day,n),raw_count:n,normalized_count:n,errors:[] as string[]});
  const cases=[
    {clock:"2026-12-10T01:23:48+08:00",source:"2026-12-08",target:"2026-12-09"},
    {clock:"2026-12-10T09:30:00+08:00",source:"2026-12-08",target:"2026-12-09"},
    {clock:"2026-12-10T13:59:59+08:00",source:"2026-12-09",target:null},
    {clock:"2026-12-10T14:00:00+08:00",source:"2026-12-09",target:"2026-12-10"},
    {clock:"2026-12-10T14:00:00+08:00",source:"2026-12-10",target:null},
    {clock:"2026-12-12T10:00:00+08:00",source:"2026-12-10",target:"2026-12-11"},
    {clock:"2026-12-13T18:00:00+08:00",source:"2026-12-11",target:null},
    {clock:"2026-12-14T09:00:00+08:00",source:"2026-12-10",target:"2026-12-11"},
  ];
  for(const c of cases){
    const calls:string[]=[];
    const p=primary(c.source);
    const result=await selectTwseDatedSnapshot(p,new Map(),400,Date.parse(c.clock),async(day,minimum)=>{
      calls.push(day);assert.equal(minimum,1062);return rowsFor(day,1083);
    });
    assert.deepEqual(calls,c.target?[c.target]:[],c.clock);
    assert.equal(result.rows[0].last_updated,c.target??c.source);
    if(c.target)assert.equal(result.provider,"TWSE_MI_INDEX_EXACT_DATE");
    else assert.equal(result,p);
  }
  const p=primary("2026-12-08"),now=Date.parse("2026-12-10T01:23:48+08:00");
  const improved=await selectTwseDatedSnapshot(p,new Map(),400,now,async(day)=>rowsFor(day));
  const ranked=await resolveScopedMarketRankings(["TSE"],{TWSE:400,TPEx:250},async()=>improved,rows=>rows.slice(0,3),"2026-12-10");
  assert.equal(ranked.status,"HISTORICAL_ONLY");
  assert.equal(ranked.results[0].source_date,"2026-12-09");
  assert.equal(ranked.results[0].data,null);
  assert.equal(ranked.results[0].decision_eligible,false);
  for(const loader of [
    async()=>rowsFor("2026-12-08"),
    async()=>rowsFor("2026-12-09",1061),
    async()=>{throw Error("HOLIDAY_OR_TRANSPORT_UNAVAILABLE");},
  ]){
    const result=await selectTwseDatedSnapshot(p,new Map(),400,now,loader);
    assert.equal(result.provider,p.provider);assert.equal(result.rows,p.rows);assert.ok(result.fallback_errors?.length);
  }
  const invalid=primary("2026-12-08",399);
  assert.equal(await selectTwseDatedSnapshot(invalid,new Map(),400,now,async()=>{throw Error("unexpected");}),invalid);
  console.log("TWSE latest completed historical display, 98% coverage and no current-date promotion: PASS");
}

import {resolveMisPriceIdentity,inspectMarketPriceQuality} from "../src/v6/mis-price-identity.ts";
import {normalizeMisOtcRow,rankingRows} from "../src/v6/mis-price-identity.ts";
{
  // Fixed public MIS observation 2026-12-10 11:44 Taipei.
  const raw=[
    {c:"1815",z:"-",pz:"-",y:"110.0000",o:"116.0000",h:"118.5000",l:"112.0000",v:"56017"},
    {c:"3105",z:"-",pz:"-",y:"561.0000",o:"600.0000",h:"602.0000",l:"555.0000",v:"30006"},
    {c:"6274",z:"-",pz:"-",y:"651.0000",o:"681.0000",h:"716.0000",l:"652.0000",v:"15079"},
  ];
  const rows=raw.map(resolveMisPriceIdentity);
  for(const r of rows){
    assert.equal(r.close,null);assert.equal(r.change,null);assert.equal(r.change_percent,null);
    assert.equal(r.trade_value,null);assert.equal(r.price_status,"TRADE_PRICE_UNAVAILABLE");
    assert.ok(r.trade_volume!==null&&r.trade_volume>0);
  }
  assert.equal(rows[0].trade_volume,56017000);
  const q=inspectMarketPriceQuality(rows);
  assert.equal(q.volume_eligible,true);assert.equal(q.price_eligible,false);assert.equal(q.unknown_price,3);
  const real=resolveMisPriceIdentity({...raw[0],z:"116.5000"});
  assert.equal(real.close,116.5);assert.equal(real.change,6.5);assert.equal(real.change_percent,5.91);
  assert.equal(real.price_status,"TRADE_VERIFIED");
  const bad=resolveMisPriceIdentity({...raw[0],z:"110.0000"});
  assert.equal(bad.close,null);assert.equal(bad.price_status,"PRICE_IDENTITY_INVALID");
  const unverified=resolveMisPriceIdentity({...raw[0],pz:"116.5000"});
  assert.equal(unverified.close,null);
  const noTrade=resolveMisPriceIdentity({...raw[0],v:"0",z:"116.5"});
  assert.equal(noTrade.close,null);assert.equal(noTrade.trade_value,0);assert.equal(noTrade.price_status,"NO_TRADE");
  assert.equal(inspectMarketPriceQuality([real,noTrade]).price_eligible,true);
  assert.equal(inspectMarketPriceQuality([...Array(97).fill(real),...Array(3).fill(rows[0])]).price_eligible,false);
  assert.equal(inspectMarketPriceQuality([...Array(98).fill(real),...Array(2).fill(rows[0])]).price_eligible,true);
  const normalized=raw.map(r=>normalizeMisOtcRow({...r,ex:"otc",d:"20261210",t:"11:44:24"},{symbol:r.c,name:"Fixture",sector:""}));
  assert.ok(normalized.every(r=>r!==null));
  const validRows=normalized.filter((r):r is StableSnapshotRow=>r!==null);
  assert.equal(rankingRows(validRows,"volume",3).length,3);
  assert.equal(rankingRows(validRows,"volume",3)[0].close,null);
  assert.equal(rankingRows(validRows,"gainers",3).length,0);
  assert.equal(rankingRows(validRows,"value",3).length,0);
  assert.equal(aggregateMarket(validRows).stocks,0);
}
const misPriceSource=readFileSync("src/v6/mis-price-identity.ts","utf8");
assert.doesNotMatch(stable+misPriceSource,/numberValue\(raw.z\)\s*\?\?\s*numberValue\(raw.pz\)/);
assert.match(misPriceSource,/const candidate=positive\(raw.z\)/);
assert.match(stable,/normalizeMisOtcRow\(item,\s*fallback\)/);
assert.match(stable,/RANKING_METRIC_COVERAGE_INCOMPLETE/);
console.log("MIS observed missing trade prices, retained volume and independent coverage gates: PASS");

import {createTpexMasterSessionLoader,MASTER_FRESH_MS,MASTER_MAX_AGE_MS,MASTER_RECOVERY_COOLDOWN_MS} from "../src/v6/tpex-company-master-recovery.ts";
{
  const initial=Date.parse("2026-12-10T11:00:00+08:00");
  const metadata=Array.from({length:900},(_,i)=>({symbol:String(1000+i),name:"Company"+i,sector:"24"}));
  const master={rows:metadata,source:"MOPSFIN" as const,primary_error:null};
  const outage="MOPSFIN TPEx company master unavailable: The operation was aborted due to timeout; official relay: TPEX_MASTER_RELAY_HTTP_404; official fallback: TPEX_MASTER_JSON_HTTP_302";
  const productionCsv503="MOPSFIN TPEx company master unavailable: MOPSFIN TPEx company CSV HTTP 503: upstream unavailable; official relay: TPEX_MASTER_RELAY_HTTP_404; official fallback: TPEX_MASTER_JSON_HTTP_302";
  let clock=initial,calls=0,mode:"ok"|"transport"|"identity"="ok";
  const read=createTpexMasterSessionLoader(async date=>{
    calls++;assert.match(date,/2026-12-1[01]/);
    if(mode==="transport")throw Error(outage);
    if(mode==="identity")throw Error("MOPSFIN TPEx company master unavailable: timeout; official relay: TPEX_MASTER_RELAY_SHA_MISMATCH; official fallback: TPEX_MASTER_JSON_HTTP_302");
    return master;
  },881,()=>clock);
  const first=await read();assert.equal(first.cache_status,"FRESH");assert.equal(first.rows.length,900);
  first.rows[0].name="mutation";
  clock+=10_000;
  const fresh=await read();assert.equal(fresh.cache_status,"REUSED");assert.equal(calls,1);assert.equal(fresh.rows[0].name,"Company0");
  mode="transport";clock=initial+MASTER_FRESH_MS;
  const recovered=await read();assert.equal(recovered.cache_status,"RECOVERY");assert.equal(calls,2);assert.equal(recovered.refresh_error,outage);
  clock+=MASTER_RECOVERY_COOLDOWN_MS-1;
  assert.equal((await read()).cache_status,"RECOVERY_COOLDOWN");assert.equal(calls,2);
  clock=initial+MASTER_MAX_AGE_MS+1;
  await assert.rejects(read(),/company master unavailable/);assert.equal(calls,3);
  mode="ok";await read();mode="identity";clock+=MASTER_FRESH_MS;
  await assert.rejects(read(),/SHA_MISMATCH/);
  mode="transport";await assert.rejects(read(),/company master unavailable/);
  let productionOutage=false;
  const productionFormat=createTpexMasterSessionLoader(async()=>{
    if(!productionOutage)return master;
    throw Error(productionCsv503);
  },881,()=>clock);
  const productionFresh=await productionFormat();assert.equal(productionFresh.cache_status,"FRESH");
  clock+=MASTER_FRESH_MS;productionOutage=true;
  const productionRecovery=await productionFormat();
  assert.equal(productionRecovery.cache_status,"RECOVERY");
  assert.equal(productionRecovery.refresh_error,productionCsv503);
  productionOutage=false;
  const redirectFormat=createTpexMasterSessionLoader(async()=>{
    throw Error("MOPSFIN TPEx company master unavailable: MOPSFIN TPEx company CSV HTTP 302 redirect blocked -> https://unexpected.example/; official relay: TPEX_MASTER_RELAY_HTTP_404; official fallback: TPEX_MASTER_JSON_HTTP_302");
  },881,()=>clock);
  clock+=MASTER_FRESH_MS;
  await assert.rejects(redirectFormat(),/HTTP 302 redirect blocked/);
  mode="ok";clock=Date.parse("2026-12-10T23:59:30+08:00");await read();
  mode="transport";clock=Date.parse("2026-12-11T00:00:00+08:00");await assert.rejects(read(),/company master unavailable/);
  const cold=createTpexMasterSessionLoader(async()=>{throw Error(outage)},881,()=>initial);
  await assert.rejects(cold(),/company master unavailable/);
  const short=createTpexMasterSessionLoader(async()=>({...master,rows:metadata.slice(0,880)}),881,()=>initial);
  await assert.rejects(short(),/MASTER_CACHE_IDENTITY_OR_COVERAGE/);
  const duplicate=createTpexMasterSessionLoader(async()=>({...master,rows:[...metadata,metadata[0]]}),881,()=>initial);
  await assert.rejects(duplicate(),/MASTER_CACHE_IDENTITY_OR_COVERAGE/);
  let sharedCalls=0;
  const shared=createTpexMasterSessionLoader(async()=>{sharedCalls++;await Promise.resolve();return master;},881,()=>initial);
  await Promise.all([shared(),shared(),shared()]);assert.equal(sharedCalls,1);
}
assert.match(stable,/const master=await loadSharedTpexMaster\(\)/);
assert.match(stable,/persistTpexMasterSnapshot\(env,/);
assert.ok(stable.includes("loadFreshTpexQuotes(master, loadTpexMopsMis)"));
console.log("TPEx same-session company metadata cache, bounded recovery, cold start and identity boundaries: PASS");

import {inspectMisBatchIdentity,loadMisRowsWithIdentityRecovery,MIS_MISSING_TIMEOUT_MS} from "../src/v6/mis-row-identity-recovery.ts";
{
  const date="2026-12-10";
  const codes="3624 3664 3693 4109 4127 4157 4174 4304 4420 4513 4541 4563 4711 4743 4804 4924 4971 5013 5211 5251 5299 5324 5356 5426 5460".split(" ");
  const blank={c:"",z:"-"};
  const quote=(c:string,d="20261210",ex="otc")=>({c,d,ex,ch:c+".tw",z:"-",v:"100"});
  const fixture=[...codes.filter(c=>c!=="4804").map(c=>quote(c)),blank];
  const inspect=inspectMisBatchIdentity(fixture,codes,"otc",date);
  assert.equal(inspect.rows.length,24);assert.equal(inspect.placeholders,1);assert.deepEqual(inspect.issues,[]);
  const normalize=(r:Record<string,unknown>)=>normalizeMisOtcRow(r,{symbol:String(r.c),name:"Fixture",sector:"24"});
  const calls:string[][]=[];
  const repaired=await loadMisRowsWithIdentityRecovery([codes],2,async(c,timeout)=>{
    calls.push(c);
    if(c.length===25)return fixture;
    assert.equal(timeout,MIS_MISSING_TIMEOUT_MS);assert.deepEqual(c,["4804"]);return [quote("4804")];
  },normalize,"otc",date,()=>0);
  assert.equal(repaired.rows.length,25);assert.deepEqual(repaired.remaining,[]);assert.equal(repaired.calls,2);
  assert.equal(repaired.raw_count,26);assert.equal(repaired.errors.length,0);
  assert.deepEqual(calls,[codes,["4804"]]);assert.equal(repaired.rows[0].close,null);
  const notRecovered=await loadMisRowsWithIdentityRecovery([codes],2,async c=>c.length===25?fixture:[blank],normalize,"otc",date,()=>0);
  assert.equal(notRecovered.rows.length,24);assert.deepEqual(notRecovered.remaining,["4804"]);assert.equal(notRecovered.calls,2);
  const invalid=await loadMisRowsWithIdentityRecovery([codes],2,async()=>[...fixture,quote("9999")],normalize,"otc",date,()=>0);
  assert.equal(invalid.calls,1);assert.equal(invalid.rows.length,24);assert.match(invalid.errors.join(","),/MIS_UNREQUESTED:9999/);
  const duplicate=inspectMisBatchIdentity([...fixture,quote("3624")],codes,"otc",date);
  assert.equal(duplicate.rows.length,23);assert.match(duplicate.issues.join(","),/MIS_DUPLICATE:3624/);
  assert.match(inspectMisBatchIdentity([quote("3624","20261211")],codes,"otc",date).issues.join(","),/MIS_IDENTITY_OR_DATE/);
  assert.match(inspectMisBatchIdentity([quote("3624","20261210","tse")],codes,"otc",date).issues.join(","),/MIS_IDENTITY_OR_DATE/);
  assert.match(inspectMisBatchIdentity([{c:"",v:"100"}],codes,"otc",date).issues.join(","),/MIS_UNREQUESTED/);
  const old=await loadMisRowsWithIdentityRecovery([codes],2,async()=>fixture.map(r=>r.c?{...r,d:"20261209"}:r),normalize,"otc",date,()=>0);
  assert.equal(old.calls,1);assert.equal(old.rows.length,24);
  let clock=0;const late=await loadMisRowsWithIdentityRecovery([codes],2,async()=>{clock=13_000;return fixture},normalize,"otc",date,()=>clock);
  assert.equal(late.calls,1);
  const broad=Array.from({length:9},(_,i)=>Array.from({length:100},(_,j)=>String(1000+i*100+j)));
  const unavailable=await loadMisRowsWithIdentityRecovery(broad,5,async c=>{if(c[0]!=="1700")throw new DOMException("timeout","TimeoutError");return c.map(s=>quote(s))},normalize,"otc",date,()=>0);
  assert.equal(unavailable.calls,9);assert.equal(unavailable.rows.length,100);assert.equal(unavailable.errors.length,8);
  const tooMany=await loadMisRowsWithIdentityRecovery([broad[0]],5,async c=>c.slice(0,49).map(s=>quote(s)),normalize,"otc",date,()=>0);
  assert.equal(tooMany.calls,1);assert.equal(tooMany.remaining.length,51);
  const large=await loadMisRowsWithIdentityRecovery(broad,5,async c=>c.length===100?c.slice(0,c[0]==="1000"?50:100).map(s=>quote(s)):c.map(s=>quote(s)),normalize,"otc",date,()=>0);
  assert.equal(large.calls,11);assert.equal(large.rows.length,900);
}
console.log("MIS exact missing-symbol repair, observed blank row, identity quarantine and bounded outage: PASS");

import {parseTpexTradeStatus,loadTpexTradeStatus,TPEX_TRADE_STATUS_URL,TPEX_TRADE_STATUS_TIMEOUT_MS} from "../src/v6/tpex-trade-status.ts";
{
  assert.equal(TPEX_TRADE_STATUS_TIMEOUT_MS,10_000);
  const date="2026-12-10";
  const header="資料日期,證券代號,證券名稱,分盤交易,停止交易";
  const csv="\uFEFF"+header+"\r\n115/12/10,4804,大略-KY,,Ｙ\r\n115/12/10,3624,\"光頡,測試\",Ｙ,\r\n";
  const evidence=parseTpexTradeStatus(csv,date);
  assert.deepEqual(evidence.suspended,["4804"]);assert.equal(evidence.row_count,2);
  assert.throws(()=>parseTpexTradeStatus(csv.replace("115/12/10","115/12/09"),date),/TPEX_STATUS_DATE/);
  assert.throws(()=>parseTpexTradeStatus(csv+"115/12/10,4804,大略-KY,,Y\r\n",date),/TPEX_STATUS_DUPLICATE/);
  assert.throws(()=>parseTpexTradeStatus(csv.replace(",,Ｙ",",,N"),date),/TPEX_STATUS_FLAG/);
  assert.throws(()=>parseTpexTradeStatus(header+"\n",date),/TPEX_STATUS_EMPTY/);
  assert.throws(()=>parseTpexTradeStatus(csv.replace("停止交易","其他"),date),/TPEX_STATUS_HEADER/);
  const fetched=await loadTpexTradeStatus(date,async(url,init)=>{
    assert.equal(url,TPEX_TRADE_STATUS_URL);assert.equal(init?.redirect,"manual");assert.ok(init?.signal);
    return new Response(csv);
  });assert.deepEqual(fetched,evidence);
  await assert.rejects(loadTpexTradeStatus(date,async()=>new Response("",{status:302})),/TPEX_STATUS_HTTP_302/);

  // Big5 bytes of an independently encoded official-shaped CSV fixture.
  const big5=Uint8Array.from([184,234,174,198,164,233,180,193,44,195,210,168,233,165,78,184,185,44,195,210,168,233,166,87,186,217,44,176,177,164,238,165,230,169,246,10,49,49,53,47,49,50,47,49,48,44,52,56,48,52,44,164,106,178,164,45,75,89,44,162,231,10]);
  const big5Evidence=await loadTpexTradeStatus(date,async()=>new Response(big5));
  assert.deepEqual(big5Evidence.suspended,["4804"]);assert.equal(big5Evidence.row_count,1);
  // A dangling lead byte is invalid in both UTF-8 and Big5; never accept replacement decoding.
  await assert.rejects(loadTpexTradeStatus(date,async()=>new Response(Uint8Array.from([0x81]))),TypeError);

  const codes=["3624","4804","4805"];
  const q=(c:string)=>({c,ex:"otc",d:"20261210",z:"-",v:"100"});
  const norm=(r:Record<string,unknown>)=>normalizeMisOtcRow(r,{symbol:String(r.c),name:"Fixture",sector:""});
  const calls:string[][]=[];let statusCalls=0;
  const classified=await loadMisRowsWithIdentityRecovery([codes],2,async c=>{
    calls.push(c);return c.length===3?[q("3624"),{c:"",z:"-"}]:c.map(q);
  },norm,"otc",date,()=>0,async()=>{statusCalls++;return evidence;});
  assert.equal(statusCalls,1);assert.deepEqual(calls,[codes,["4805"]]);
  assert.equal(classified.rows.length,2);assert.deepEqual(classified.remaining,["4804"]);
  assert.deepEqual(classified.official_suspended_missing,["4804"]);assert.deepEqual(classified.unknown_missing,[]);
  assert.equal(classified.trade_status_date,date);assert.equal(classified.rows.length/codes.length,2/3);
  assert.ok(!classified.rows.some(r=>r.symbol==="4804"));
  const failed=await loadMisRowsWithIdentityRecovery([codes],2,async c=>c.length===3?[q("3624")]:c.map(q),norm,"otc",date,()=>0,async()=>{throw Error("offline");});
  assert.equal(failed.calls,2);assert.equal(failed.rows.length,3);assert.deepEqual(failed.official_suspended_missing,[]);
  const stale=await loadMisRowsWithIdentityRecovery([codes],2,async c=>c.length===3?[q("3624")]:c.map(q),norm,"otc",date,()=>0,async()=>({...evidence,date:"2026-12-09"}));
  assert.equal(stale.rows.length,3);assert.equal(stale.trade_status_date,null);
  let neverCalled=0;
  const down=await loadMisRowsWithIdentityRecovery([codes],2,async()=>{throw new DOMException("timeout","TimeoutError");},norm,"otc",date,()=>0,async()=>{neverCalled++;return evidence;});
  // A single transient transport failure retains the existing one bounded retry.
  assert.equal(down.calls,2);assert.equal(down.rows.length,0);assert.equal(down.errors.length,1);assert.equal(neverCalled,0);
  // Four failed initial batches are a broad outage, not a missing-symbol repair.
  const broadBatches=[["3624"],["4804"],["4805"],["6274"]];
  const broad=await loadMisRowsWithIdentityRecovery(broadBatches,2,async()=>{throw new DOMException("timeout","TimeoutError");},norm,"otc",date,()=>0,async()=>{neverCalled++;return evidence;});
  assert.equal(broad.calls,4);assert.equal(broad.rows.length,0);assert.equal(broad.errors.length,4);
  assert.deepEqual(broad.remaining,broadBatches.flat());assert.equal(neverCalled,0);
  let clock=0;
  const late=await loadMisRowsWithIdentityRecovery([codes],2,async()=>[q("3624")],norm,"otc",date,()=>clock,async()=>{clock=13_000;return evidence;});
  assert.equal(late.calls,1);assert.deepEqual(late.official_suspended_missing,["4804"]);assert.deepEqual(late.unknown_missing,["4805"]);
}
assert.match(stable,/taipeiSnapshotDate\(\),Date.now,loadTpexTradeStatus/);
console.log("Official TPEx exact-date suspension classification, missing-only repair and unchanged denominator: PASS");

import {parseTpexOfficialClose,loadTpexOfficialClose,isTpexCloseWindow,TPEX_OFFICIAL_CLOSE_URL} from "../src/v6/tpex-official-close.ts";
{
 const date="2026-12-10",after=Date.parse(date+"T06:00:00Z");
 const head="資料日期,代號,名稱,收盤,開盤,最高,最低,成交股數,成交金額,成交筆數\n";
 const traded="115/12/10,1815,富喬,113,116,118.5,112,\"77,126,000\",8892195500,100\n";
 const zero=(code:string)=>"115/12/10,"+code+",Fixture,----,----,----,----,0,0,0\n";
 const roster=["1815","3115","5601","4804"];
 const csv=head+traded+zero("3115")+zero("5601");
 const r=parseTpexOfficialClose(csv,date,roster);
 assert.equal(r.verified_close,1);assert.deepEqual(r.explicit_no_trade,["3115","5601"]);
 assert.deepEqual(r.missing,["4804"]);assert.equal(r.rows[1].close,null);
 assert.equal(r.classified_of_requested,0.75);assert.equal(r.after_close_candidate_eligible,false);
 assert.equal(r.intraday_eligible,false);assert.equal(r.decision_eligible,false);
 assert.equal(r.rows[0].trade_volume,77126000);
 const ninetyNine=Array.from({length:99},(_,i)=>String(1000+i));
 const full=parseTpexOfficialClose(head+ninetyNine.map(zero).join(""),date,[...ninetyNine,"4804"]);
 assert.equal(full.classified_of_requested,0.99);assert.equal(full.classification_eligible,true);
 assert.equal(full.actual_trade_price_coverage_of_requested,0);assert.equal(full.after_close_candidate_eligible,false);assert.equal(full.intraday_eligible,false);
 assert.equal(parseTpexOfficialClose(csv.replace("----,----,----,----,0,0,0","113,----,----,----,0,0,0"),date,roster).invalid[0],"3115");
 assert.equal(parseTpexOfficialClose(csv.replace("----,----,----,----,0,0,0","----,----,----,----,0,0,1"),date,roster).invalid[0],"3115");
 assert.throws(()=>parseTpexOfficialClose(csv+zero("3115"),date,roster),/IDENTITY/);
 assert.throws(()=>parseTpexOfficialClose(csv.replace("115/12/10","115/12/09"),date,roster),/DATE/);
 assert.throws(()=>parseTpexOfficialClose(csv,date,["1815","1815"]),/ROSTER/);
 assert.equal(isTpexCloseWindow(date,after-1),false);assert.equal(isTpexCloseWindow(date,after),true);
 let calls=0;
 const fetcher:typeof fetch=async(url,init)=>{calls++;assert.equal(url,TPEX_OFFICIAL_CLOSE_URL);assert.equal(init?.redirect,"manual");assert.ok(init?.signal);return new Response(csv);};
 await assert.rejects(loadTpexOfficialClose(date,roster,fetcher,after-1),/WINDOW/);
 assert.equal(calls,0);assert.equal((await loadTpexOfficialClose(date,roster,fetcher,after)).verified_close,1);
 await assert.rejects(loadTpexOfficialClose(date,roster,async()=>new Response("",{status:302}),after),/HTTP_302/);
}
console.log("TPEx official after-close exact roster, four-dash zero-trade classification and live decision isolation: PASS");

assert.match(stable,/loadOfficialIsinSnapshot\("otc",taipeiSnapshotDate\(\)\)/);
assert.match(stable,/loadOfficialIsinSnapshot\("tse",date\)/);
assert.match(stable,/await otcPromise/);
assert.match(entry,/full_market_scan_authorized_extension: "EXACT_DATE_TWSE_ISIN_MIS_BACKUP/);

assert.match(stable,/expected_roster_count: universe.length/);
console.log("Combined legacy and ISIN roster denominator: PASS");

import {compareTpexCompletedSession} from "../src/v6/tpex-official-close.ts";
{
 const date="2026-12-10",after=Date.parse(date+"T06:00:00Z");
 const roster=[{symbol:"1815",name:"富喬"},{symbol:"3115",name:"富榮綱"}];
 const header="資料日期,代號,名稱,收盤,漲跌,開盤,最高,最低,成交股數,成交金額,成交筆數\n";
 const csv=parseTpexOfficialClose(header+"115/12/10,1815,富喬,113,+3,116,118.5,112,1000,113000,1\n115/12/10,3115,富榮綱,----,----,----,----,----,0,0,0\n",date,roster.map(x=>x.symbol));
 const trade:import("../src/v6/stable-market-tools.ts").StableSnapshotRow={market:"TPEx",symbol:"1815",name:"富喬",sector:"",open:116,high:118.5,low:112,close:113,previous_close:110,change:3,change_percent:2.73,trade_volume:1000,trade_value:113000,last_updated:date,source:"official JSON",trade_value_basis:"official",price_status:"TRADE_VERIFIED"};
 const zero:typeof trade={...trade,symbol:"3115",name:"富榮綱",open:null,high:null,low:null,close:null,previous_close:null,change:null,change_percent:null,trade_volume:0,trade_value:0,trade_value_basis:"no_trade",price_status:"NO_TRADE"};
 const pass=compareTpexCompletedSession(csv,[trade,zero],roster,date,after);
 assert.equal(pass.ratio,1);assert.equal(pass.classification_coverage,1);assert.equal(pass.actual_trade_price_coverage,0.5);
 assert.equal(pass.after_close_research_eligible,false);assert.equal(pass.intraday_eligible,false);assert.equal(pass.decision_eligible,false);
 const mismatch=compareTpexCompletedSession(csv,[{...trade,change:2},zero],roster,date,after);
 assert.equal(mismatch.ratio,0.5);assert.equal(mismatch.after_close_research_eligible,false);
 assert.equal(compareTpexCompletedSession(csv,[trade],roster,date,after).ratio,0.5);
 assert.equal(compareTpexCompletedSession(csv,[trade,{...zero,name:"Wrong"}],roster,date,after).mismatched[0].reason,"NAME");
 assert.throws(()=>compareTpexCompletedSession(csv,[trade,{...zero,last_updated:"2026-12-09"}],roster,date,after),/IDENTITY/);
 assert.throws(()=>compareTpexCompletedSession(csv,[trade,zero],roster,date,after-1),/WINDOW/);
 const foreign={...trade,symbol:"9999",name:"外部普通股"};
 assert.throws(()=>compareTpexCompletedSession(csv,[trade,zero,foreign],roster,date,after),/IDENTITY/);
 const foreignCsv=parseTpexOfficialClose(header+"115/12/10,1815,富喬,113,+3,116,118.5,112,1000,113000,1\n115/12/10,3115,富榮綱,----,----,----,----,----,0,0,0\n115/12/10,9999,外部普通股,113,+3,116,118.5,112,1000,113000,1\n",date,roster.map(x=>x.symbol));
 assert.equal(foreignCsv.classified_of_requested,1);
 assert.deepEqual(foreignCsv.unexpected_ordinary,["9999"]);
 assert.throws(()=>compareTpexCompletedSession(foreignCsv,[trade,zero],roster,date,after),/CSV_UNEXPECTED/);
 const etfCsv=parseTpexOfficialClose(header+"115/12/10,1815,富喬,113,+3,116,118.5,112,1000,113000,1\n115/12/10,3115,富榮綱,----,----,----,----,----,0,0,0\n115/12/10,0050,ETF,113,+3,116,118.5,112,1000,113000,1\n",date,roster.map(x=>x.symbol));
 assert.deepEqual(etfCsv.unexpected_ordinary,[]);
 const etfCompare=compareTpexCompletedSession(etfCsv,[trade,zero],roster,date,after);
 assert.equal(etfCompare.classification_coverage,1);assert.equal(etfCompare.actual_trade_price_coverage,0.5);assert.equal(etfCompare.after_close_research_eligible,false);
}
console.log("TPEx dual official representation signed change, volume, value, roster identity and after-close isolation: PASS");

import {qualifyTpexCompletedSession,parseTpexDailyEvidence,parseCompletedSessionRelay} from "../src/v6/tpex-official-daily-snapshot.ts";
import {buildPartialMarketRegime,stableUniverseDateQuality,stableUniversePriceQuality} from "../src/v6/stable-market-tools.ts";
{
 const date="2026-12-10",now=Date.parse(date+"T06:01:00Z");
 const roster=[{symbol:"1815",name:"富喬",sector:"電子"},{symbol:"3115",name:"富榮綱",sector:"其他"}];
 const fields=["代號","名稱","開盤","最高","最低","收盤","成交股數","成交金額","漲跌"];
 const raw={stat:"ok",date:"20261210",tables:[{fields,data:[["1815","富喬","116","118.5","112","113","1000","113000","+3"],["3115","富榮綱","--","--","--","--","0","0","--"]]}]};
 const rows=parseTpexDailyEvidence(raw,date);
 const header="資料日期,代號,名稱,收盤,漲跌,開盤,最高,最低,成交股數,成交金額,成交筆數\n";
 const csv=parseTpexOfficialClose(header+"115/12/10,1815,富喬,113,+3,116,118.5,112,1000,113000,1\n115/12/10,3115,富榮綱,----,----,----,----,----,0,0,0\n",date,roster.map(r=>r.symbol));
 const q=qualifyTpexCompletedSession(csv,rows,roster,date,now,2);
 const originalCsv=header+"115/12/10,1815,富喬,113,+3,116,118.5,112,1000,113000,1\n115/12/10,3115,富榮綱,----,----,----,----,----,0,0,0\n";
 const pack=async(body:string,endpoint:string)=>{
  const bytes=new TextEncoder().encode(body);
  return {endpoint,bytes:bytes.length,sha256:Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join(""),base64:Buffer.from(bytes).toString("base64")};
 };
 const envelope={schema:"TPEX_COMPLETED_SESSION_RAW_RELAY",trade_date:date,source_owner:"TPEx",sources:{json:await pack(JSON.stringify(raw),"https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=2026%2F12%2F10&type=EW&response=json"),csv:await pack(originalCsv,TPEX_OFFICIAL_CLOSE_URL)}};
 const relay=await parseCompletedSessionRelay(envelope,date,roster,now,2);
 assert.equal(relay.display_rows.length,2);assert.equal(relay.rows.length,0);assert.equal(relay.after_close_research_eligible,false);
 await assert.rejects(parseCompletedSessionRelay({...envelope,sources:{...envelope.sources,csv:{...envelope.sources.csv,sha256:"0".repeat(64)}}},date,roster,now,2),/RELAY_SHA/);
 const listed={...q.display_rows[0],market:"TWSE" as const,symbol:"2330",name:"台積電",price_status:undefined};
 const otcObserved=q.display_rows.slice(0,1);
 const snapshot=(market:"TWSE"|"TPEx",rows:StableSnapshotRow[],expected_roster_count:number)=>({market,provider:"fixture",rows,raw_count:rows.length,normalized_count:rows.length,expected_roster_count,errors:[]});
 const universe={version:"fixture",source_contract:"fixture",retrieved_at:date,TWSE:snapshot("TWSE",[listed],1),TPEx:snapshot("TPEx",otcObserved,2),rows:[listed,...otcObserved],usable:true,optional_metadata_errors:[]};
 const summary=await buildPartialMarketRegime(universe,stableUniverseDateQuality(universe,date),stableUniversePriceQuality(universe),false,3,1000,async()=>relay,()=>now);
 assert.equal(summary.listed_display?.market.stocks,1);
 assert.equal(summary.otc_completed_session_display?.status,"COMPLETED_SESSION_DISPLAY_ONLY");
 assert.equal(summary.decision_eligible,false);
 assert.equal(q.display_rows.length,2);
 const readOnlyLoader=createCompletedSessionLoader(async()=>q,()=>now,true);
 const readOnly=await optionalCompletedSessionRanking(date,"value",20,false,readOnlyLoader,()=>now);
 assert.equal(readOnly?.status,"COMPLETED_SESSION_DISPLAY_ONLY");
 assert.equal(readOnly?.data?.length,1);
 assert.equal(readOnly?.formal_research_eligible,false);
 assert.equal(readOnly?.decision_eligible,false);
 assert.equal(readOnly?.after_close_research_eligible,false);
 await assert.rejects(createCompletedSessionLoader(async()=>q,()=>now)(date),/CACHE_CONTRACT/);
 assert.equal(q.classification_coverage,1);assert.equal(q.actual_trade_price_coverage,0.5);
 assert.equal(q.rows.length,0);assert.equal(q.after_close_research_eligible,false);assert.equal(q.decision_eligible,false);assert.equal(q.production_eligible,false);assert.equal(q.intraday_eligible,false);
 const bad=parseTpexDailyEvidence({...raw,tables:[{fields,data:[["1815","富喬","116","118.5","112","114","1000","113000","+3"],raw.tables[0].data[1]]} ]},date);
 assert.equal(qualifyTpexCompletedSession(csv,bad,roster,date,now,2).rows.length,0);
 assert.equal(qualifyTpexCompletedSession(csv,bad,roster,date,now,2).display_rows.length,0);
 assert.throws(()=>qualifyTpexCompletedSession(csv,rows,roster,date,now),/ROSTER_COVERAGE/);
 assert.throws(()=>qualifyTpexCompletedSession(csv,rows,roster,date,now-120000,2),/WINDOW/);
}
console.log("Reusable TPEx after-close candidate returns only dual-verified rows and never authorizes decisions: PASS");

import {createCompletedSessionLoader,optionalCompletedSessionRanking} from "../src/v6/tpex-official-daily-snapshot.ts";
{
 const date="2026-12-10";let now=Date.parse(date+"T06:01:00Z"),calls=0;
 const roster=[{symbol:"1815",name:"富喬",sector:"電子"},{symbol:"3115",name:"富榮綱",sector:"其他"}];
 const fields=["代號","名稱","開盤","最高","最低","收盤","成交股數","成交金額","漲跌"];
 const rows=parseTpexDailyEvidence({stat:"ok",date:"20261210",tables:[{fields,data:[["1815","富喬","116","118.5","112","113","1000","113000","+3"],["3115","富榮綱","10","11","9","10","1000","10000","0"]]}]},date);
 const header="資料日期,代號,名稱,收盤,漲跌,開盤,最高,最低,成交股數,成交金額,成交筆數\n";
 const csv=parseTpexOfficialClose(header+"115/12/10,1815,富喬,113,+3,116,118.5,112,1000,113000,1\n115/12/10,3115,富榮綱,10,0,10,11,9,1000,10000,1\n",date,roster.map(r=>r.symbol));
 const q=qualifyTpexCompletedSession(csv,rows,roster,date,now,2);
 const loader=createCompletedSessionLoader(async()=>{calls++;return q;},()=>now);
 const result=await optionalCompletedSessionRanking(date,"gainers",20,false,loader,()=>now);
 assert.equal(result?.status,"COMPLETED_SESSION_DISPLAY_ONLY");assert.equal(result?.decision_eligible,false);assert.equal(result?.data?.length,2);
 const [a,b]=await Promise.all([loader(date),loader(date)]);assert.equal(calls,1);a.rows[0].name="mutated";assert.notEqual(b.rows[0].name,"mutated");
 assert.equal(await optionalCompletedSessionRanking(date,"gainers",20,true,loader,()=>now),null);
 now-=120000;assert.equal(await optionalCompletedSessionRanking(date,"gainers",20,false,loader,()=>now),null);assert.equal(calls,1);
 now+=120000;let failed=0;
 const bad=createCompletedSessionLoader(async()=>{failed++;throw Error("SOURCE");},()=>now);
 assert.equal((await optionalCompletedSessionRanking(date,"gainers",20,false,bad,()=>now))?.status,"UNAVAILABLE");
 assert.equal((await optionalCompletedSessionRanking(date,"gainers",20,false,bad,()=>now))?.status,"UNAVAILABLE");assert.equal(failed,1);
 now+=30001;await optionalCompletedSessionRanking(date,"gainers",20,false,bad,()=>now);assert.equal(failed,2);
 // Exhausted primary response budget must not start another network read.
 let slowCalls=0;let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 const slow=createCompletedSessionLoader(async()=>{slowCalls++;await pending;return q;},()=>now);
 const exhausted=await optionalCompletedSessionRanking(date,"volume",20,false,slow,()=>now,0);
 assert.equal(exhausted?.status,"UNAVAILABLE");assert.equal(exhausted?.data,null);assert.equal(slowCalls,0);
 const timed=await optionalCompletedSessionRanking(date,"volume",20,false,slow,()=>now,5);
 assert.equal(timed?.status,"UNAVAILABLE");assert.equal(timed?.decision_eligible,false);assert.equal(slowCalls,1);
 const next=optionalCompletedSessionRanking(date,"volume",20,false,slow,()=>now,1000);
 release();assert.equal((await next)?.status,"COMPLETED_SESSION_DISPLAY_ONLY");assert.equal(slowCalls,1);
 assert.equal((await optionalCompletedSessionRanking(date,"volume",20,false,slow,()=>now,1000))?.status,"COMPLETED_SESSION_DISPLAY_ONLY");assert.equal(slowCalls,1);
 assert.match(stable,/remainingDisplayBudget=responseBudget-\(performance.now\(\)-requestStarted\)/);
 console.log("Completed-session optional response budget, zero-call exhaustion and late single-flight recovery: PASS");
 assert.match(stable,/otc_completed_session_display:completedSession/);
 assert.match(stable,/full_market_usable:results.length===2&&results.every\(row=>row.decision_eligible\)/);
}
console.log("Automatic isolated completed-session display, same-date single flight, cache and failure cooldown: PASS");

import {loadTpexCompanyMasterJson} from "../src/v6/tpex-company-master-recovery.ts";
{
 const date="2026-12-11";
 const rows=Array.from({length:900},(_,i)=>({Date:"1151211",SecuritiesCompanyCode:String(1000+i),CompanyAbbreviation:"fixture",SecuritiesIndustryCode:"24"}));
 const calls:{url:string;redirect:string|undefined}[]=[];
 const followed:typeof fetch=async(input,init)=>{
  calls.push({url:String(input),redirect:init?.redirect});
  if(calls.length===1)return new Response("",{status:302,headers:{location:"/openapi/v1/mopsfin_t187ap03_O?source=official"}});
  return Response.json(rows);
 };
 assert.equal((await loadTpexCompanyMasterJson(date,followed)).length,900);
 assert.equal(calls.length,2);
 assert.equal(calls[0].url,TPEX_COMPANY_MASTER_JSON);
 assert.equal(calls[1].url,"https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O?source=official");
 assert.deepEqual(calls.map(x=>x.redirect),["manual","manual"]);
 let externalCalls=0;
 const external:typeof fetch=async(_input,init)=>{externalCalls++;assert.equal(init?.redirect,"manual");return new Response("",{status:302,headers:{location:"https://example.com/collect"}});};
 await assert.rejects(loadTpexCompanyMasterJson(date,external),/REDIRECT_ORIGIN_REJECTED/);
 assert.equal(externalCalls,1);
 let httpCalls=0;
 const insecure:typeof fetch=async()=>{httpCalls++;return new Response("",{status:302,headers:{location:"http://www.tpex.org.tw/unsafe"}});};
 await assert.rejects(loadTpexCompanyMasterJson(date,insecure),/REDIRECT_ORIGIN_REJECTED/);
 assert.equal(httpCalls,1);
 let loopCalls=0;
 const loop:typeof fetch=async(input)=>{
  loopCalls++;
  const url=new URL(String(input));
  return new Response("",{status:302,headers:{location:"/loop"+loopCalls}});
 };
 await assert.rejects(loadTpexCompanyMasterJson(date,loop),/REDIRECT_LIMIT/);
 assert.equal(loopCalls,3);
}
console.log("TPEx official master safe HTTPS same-origin redirect, hop limit and external redirect rejection: PASS");
