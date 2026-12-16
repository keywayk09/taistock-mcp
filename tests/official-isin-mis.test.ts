import assert from "node:assert/strict";
import {parseOfficialIsin,loadOfficialIsin,inspectIsinMisRows,strictMisTrade,loadIsinMisRows,buildIsinMisSnapshot,selectListedIsinFallback} from "../src/v6/official-isin-mis.ts";
const date="2026-12-10";
const line=(code:string,isin:string,market="上櫃",listed="2020/01/01",cfi="ESVUFR")=>"<tr><td>"+code+"　測試</td><td>"+isin+"</td><td>"+listed+"</td><td>"+market+"</td><td>半導體</td><td>"+cfi+"</td></tr>";
const page=(rows:string,day="2026/12/10")=>"<html>最近更新日期: "+day+"<table>"+rows+"</table></html>";
const a=line("5347","TW0005347001"),b=line("6488","TW0006488001");
const roster=parseOfficialIsin(page(a+b),"otc",date,2);
assert.equal(roster.rows.length,2);
assert.throws(()=>parseOfficialIsin(page(a+b,"2026/12/09"),"otc",date,2),/PUBLICATION_DATE/);
assert.throws(()=>parseOfficialIsin(page(a+a),"otc",date,2),/DUPLICATE/);
assert.throws(()=>parseOfficialIsin(page(a+line("6488","TW0006488001","上市")),"otc",date,1),/MARKET_LABEL/);
assert.throws(()=>parseOfficialIsin(page(a+line("6488","TW0006488001","上櫃","2026/12/11")),"otc",date,2),/COVERAGE/);
assert.throws(()=>parseOfficialIsin(page(a),"otc",date,2),/COVERAGE/);
assert.equal(parseOfficialIsin(page(line("2330","TW0002330008","上市")+line("1234","TW0001234001","上市創新板")),"tse",date,2).rows.length,2);
const row={c:"5347",ex:"otc",d:"20261210",z:"102",y:"100",o:"101",h:"103",l:"99",v:"12"};
assert.equal(strictMisTrade(row)?.trade_volume,12000);
for(const bad of [{z:"-"},{z:"98"},{v:"0"},{y:"-"},{z:"-",pz:"102"}])assert.equal(strictMisTrade({...row,...bad}),null);
assert.equal(inspectIsinMisRows([row,{...row,c:"6488"}],roster).ratio,1);
const historicalMis=await loadIsinMisRows(roster,async(m,c)=>c.map(x=>({...row,c:x,ex:m,d:"20261209"})),"2026-12-09");
assert.equal(historicalMis.rows.length,2);assert.deepEqual(historicalMis.errors,[]);
assert.equal(buildIsinMisSnapshot(roster,historicalMis).rows[0].last_updated?.startsWith("20261209"),true);
assert.match(inspectIsinMisRows([{...row,d:"20261209"}],roster).errors.join(","),/IDENTITY_OR_DATE/);
assert.match(inspectIsinMisRows([row,row],roster).errors.join(","),/DUPLICATE/);
assert.match(inspectIsinMisRows([row,{...row,c:"6488",d:"20261209"}],roster).errors.join(","),/IDENTITY_OR_DATE/);
assert.match(inspectIsinMisRows([row,{...row,c:"9999"}],roster).errors.join(","),/UNREQUESTED/);
const out=await loadIsinMisRows(roster,async(m,c)=>c.map(x=>({...row,c:x,ex:m})));
assert.equal(out.rows.length,2);assert.deepEqual(out.errors,[]);
await assert.rejects(loadOfficialIsin("otc",date,async()=>new Response("blocked",{status:302})),/HTTP_302/);
console.log("Official ISIN date, market, identity, strict MIS trade and coverage gates: PASS");

import {inspectMarketPriceQuality} from "../src/v6/mis-price-identity.ts";
const snapshot=buildIsinMisSnapshot(roster,out);
assert.equal(snapshot.provider,"TWSE_ISIN_MIS_OTC");
assert.equal(snapshot.expected_roster_count,2);
assert.equal(inspectMarketPriceQuality(snapshot.rows,0.98,snapshot.expected_roster_count).price_eligible,true);
const unknown=await loadIsinMisRows(roster,async(m,c)=>c.map(x=>({...row,c:x,ex:m,z:"-",v:"12"})));
const partial=buildIsinMisSnapshot(roster,unknown);
assert.equal(partial.normalized_count,2);
assert.equal(partial.rows[0].close,null);
assert.equal(inspectMarketPriceQuality(partial.rows,0.98,2).price_eligible,false);
assert.equal(inspectMarketPriceQuality(partial.rows,0.98,2).volume_eligible,true);
assert.equal(inspectMarketPriceQuality(snapshot.rows,0.98,3).price_eligible,false);
const listedRoster=parseOfficialIsin(page(line("2330","TW0002330008","上市")+line("1234","TW0001234001","上市創新板")),"tse",date,2);
const listed=buildIsinMisSnapshot(listedRoster,await loadIsinMisRows(listedRoster,async(m,c)=>c.map(x=>({...row,c:x,ex:m}))));
assert.equal(listed.provider,"TWSE_ISIN_MIS_TSE");
const stale={...listed,provider:"OLD_DAILY",rows:listed.rows.map(r=>({...r,last_updated:"2026-12-09"}))};
assert.equal((await selectListedIsinFallback(stale,date,async()=>listed)).provider,"TWSE_ISIN_MIS_TSE");
assert.equal((await selectListedIsinFallback(stale,date,async()=>({...listed,errors:["PARTIAL"]}))).provider,"OLD_DAILY");
assert.equal((await selectListedIsinFallback(listed,date,async()=>{throw Error("unexpected fallback")})).provider,"TWSE_ISIN_MIS_TSE");
console.log("Official ISIN production snapshot, full roster price gate, listed arbitration: PASS");

import {createIsinRelayEnvelope,parseIsinRelayEnvelope,loadIsinRelay,createIsinRosterLoader,ISIN_MINIMUM} from "../src/v6/official-isin-mis.ts";
const fixtureNow=Date.parse("2026-12-10T03:00:00Z");
const envelope=await createIsinRelayEnvelope(roster,2,fixtureNow);
assert.equal((await parseIsinRelayEnvelope(envelope,"otc",date,2,fixtureNow)).source,"VERIFIED_RELAY");
await assert.rejects(parseIsinRelayEnvelope({...envelope,sha256:"0".repeat(64)},"otc",date,2,fixtureNow),/SHA/);
await assert.rejects(parseIsinRelayEnvelope({...envelope,row_count:3},"otc",date,2,fixtureNow),/COUNT/);
await assert.rejects(parseIsinRelayEnvelope(envelope,"tse",date,2,fixtureNow),/IDENTITY/);
await assert.rejects(parseIsinRelayEnvelope(envelope,"otc","2026-12-11",2,fixtureNow),/IDENTITY/);
await assert.rejects(parseIsinRelayEnvelope(envelope,"otc",date,2,fixtureNow-1),/CAPTURE_DATE/);
await assert.rejects(parseIsinRelayEnvelope(envelope,"otc",date,2,fixtureNow+86400000),/CAPTURE_DATE/);
await assert.rejects(loadIsinRelay("otc",date,async()=>new Response("",{status:404})),/HTTP_404/);
const large={...roster,rows:Array.from({length:ISIN_MINIMUM.otc},(_,i)=>({...roster.rows[0],symbol:String(1000+i),isin:"TW000"+String(1000+i)+"001"}))};
let relayCalls=0,originCalls=0,clock=fixtureNow;
const cached=createIsinRosterLoader(async()=>{relayCalls++;throw Error("404")},async()=>{originCalls++;return large},()=>clock);
assert.equal((await cached("otc",date)).rows.length,ISIN_MINIMUM.otc);
await Promise.all([cached("otc",date),cached("otc",date)]);
assert.equal(relayCalls,1);assert.equal(originCalls,1);
clock+=5*60_000;await cached("otc",date);assert.equal(originCalls,2);
clock+=86400000;await assert.rejects(cached("otc",date),/REQUEST_DATE/);
console.log("Compact exact-date ISIN relay integrity and same-date cache: PASS");

import {captureIsinRoster,verifyStagedIsinRosters} from "../scripts/capture-official-isin-relay.ts";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
const staging=await mkdtemp(join(tmpdir(),"isin-writer-fixture-"));
try{
  let originCount=0;
  const first=await captureIsinRoster(staging,"otc",date,async(m,d,f,timeout)=>{
    assert.equal(timeout,45_000);originCount++;return large;
  },()=>fixtureNow);
  assert.equal(first.source,"VERIFIED_RELAY");
  assert.equal(first.rows.length,881);
  const path=join(staging,date,"isin-otc-v1.json");
  const bytes=await readFile(path,"utf8");
  assert.equal((await parseIsinRelayEnvelope(JSON.parse(bytes),"otc",date,undefined,fixtureNow)).rows.length,881);
  await captureIsinRoster(staging,"otc",date,async()=>{throw Error("valid envelope must not refetch")},()=>fixtureNow);
  assert.equal(await readFile(path,"utf8"),bytes);
  assert.equal(originCount,1);
  await assert.rejects(captureIsinRoster(staging,"tse",date,async()=>{throw Error("ORIGIN_DOWN")},()=>fixtureNow),/ORIGIN_DOWN/);
  await assert.rejects(readFile(join(staging,date,"isin-tse-v1.json"),"utf8"),/ENOENT/);
  await assert.rejects(captureIsinRoster(staging,"otc",date,async()=>large,()=>fixtureNow+86400000),/REQUEST_DATE/);
  assert.equal(await readFile(path,"utf8"),bytes);
  const partialReceipt=await verifyStagedIsinRosters(staging,date,()=>fixtureNow);
  assert.equal(partialReceipt.ready,false);assert.equal(partialReceipt.markets[0].ready,false);assert.equal(partialReceipt.markets[1].ready,true);
  const fullListed={...listedRoster,rows:Array.from({length:ISIN_MINIMUM.tse},(_,i)=>({...listedRoster.rows[0],symbol:String(1000+i),isin:"TW000"+String(1000+i)+"001"}))};
  await captureIsinRoster(staging,"tse",date,async()=>fullListed,()=>fixtureNow);
  const complete=await verifyStagedIsinRosters(staging,date,()=>fixtureNow);
  assert.equal(complete.ready,true);assert.equal(complete.decision_eligible,false);
  assert.equal((await verifyStagedIsinRosters(staging,date,()=>fixtureNow+86400000)).ready,false);
  console.log("Independent staged roster receipt partial, recovery, date rollover and no decision eligibility: PASS");
}finally{await rm(staging,{recursive:true,force:true});}
console.log("Actual compact writer temporary capture, byte readback, retention and no invalid publish: PASS");

import {ISIN_MIS_CONCURRENCY,ISIN_MIS_FIRST_TIMEOUT_MS,ISIN_MIS_RETRY_TIMEOUT_MS} from "../src/v6/official-isin-mis.ts";
// Exact market label observed on the official listed ISIN page in run 48471288249.
const innovation=parseOfficialIsin(page(line("2330","TW0002330008","上市")+line("1234","TW0001234001","上市臺灣創新板")),"tse",date,2);
assert.equal(innovation.rows.length,2);
assert.equal(innovation.rows[0].market_label,"上市臺灣創新板");
assert.throws(()=>parseOfficialIsin(page(line("1234","TW0001234001","上市臺灣創新板")),"otc",date,1),/MARKET_LABEL/);
{
  const full={...large,rows:Array.from({length:900},(_,i)=>({...roster.rows[0],symbol:String(1000+i),isin:"TW000"+String(1000+i)+"001"}))};
  let active=0,peak=0,calls=0;
  const result=await loadIsinMisRows(full,async(m,c,timeout)=>{
    calls++;active++;peak=Math.max(peak,active);
    try{assert.equal(c.length,100);assert.equal(timeout,ISIN_MIS_FIRST_TIMEOUT_MS);
      await new Promise<void>(resolve=>setTimeout(resolve,1));
      return c.map(x=>({...row,c:x,ex:m}));
    }finally{active--;}
  });
  assert.equal(calls,9);assert.equal(peak,ISIN_MIS_CONCURRENCY);
  assert.equal(result.rows.length,900);assert.deepEqual(result.errors,[]);
  let outageCalls=0;
  const outage=await loadIsinMisRows(full,async(m,c,timeout)=>{
    outageCalls++;assert.equal(timeout,ISIN_MIS_FIRST_TIMEOUT_MS);
    if(c[0]==="1600")return c.map(x=>({...row,c:x,ex:m}));
    throw new DOMException("timed out","TimeoutError");
  });
  assert.equal(outageCalls,9,"do not repeat the market during broad outage");
  assert.equal(outage.rows.length,100);
  assert.match(outage.errors.join(","),/MIS_IDENTITY_COVERAGE:100\/900/);
  const attempts=new Map<string,number>();
  const recovered=await loadIsinMisRows(full,async(m,c,timeout)=>{
    const key=c[0],n=(attempts.get(key)??0)+1;attempts.set(key,n);
    if(key==="1000"&&n===1){assert.equal(timeout,ISIN_MIS_FIRST_TIMEOUT_MS);throw new DOMException("timed out","TimeoutError");}
    assert.equal(timeout,n===1?ISIN_MIS_FIRST_TIMEOUT_MS:ISIN_MIS_RETRY_TIMEOUT_MS);
    return c.map(x=>({...row,c:x,ex:m}));
  });
  assert.equal([...attempts.values()].reduce((a,b)=>a+b,0),10);
  assert.equal(recovered.rows.length,900);assert.deepEqual(recovered.errors,[]);
}
console.log("Observed Taiwan Innovation Board label and bounded MIS concurrency/transport/no broad retries: PASS");

import {createHostedIsinFetcher} from "../scripts/capture-official-isin-relay.ts";
import {ISIN_ROOT,ISIN_MAX_BYTES} from "../src/v6/official-isin-mis.ts";
{
  let calls=0;
  const transport=createHostedIsinFetcher(async(args,timeout,maxBuffer)=>{
    calls++;
    assert.equal(args.at(-1),ISIN_ROOT+"4");
    assert.equal(args[args.indexOf("--max-time")+1],"45");
    assert.equal(args[args.indexOf("--connect-timeout")+1],"4");
    assert.equal(args[args.indexOf("--max-filesize")+1],String(ISIN_MAX_BYTES));
    assert.equal(timeout,47000);
    assert.equal(maxBuffer,ISIN_MAX_BYTES+1024);
    assert.ok(!args.includes("--location")&&!args.includes("--retry"));
    return new TextEncoder().encode(page(a+b)+"\n200");
  });
  assert.equal(await (await transport(ISIN_ROOT+"4")).text(),page(a+b));
  assert.equal(calls,1);
  await assert.rejects(transport("https://example.com/"),/ENDPOINT/);
  assert.equal(calls,1);
  for(const [raw,reason] of [["blocked\n302",/HTTP_302/],["partial",/TRAILER/],["\n200",/TRAILER/]] as const){
    await assert.rejects(createHostedIsinFetcher(async()=>new TextEncoder().encode(raw))(ISIN_ROOT+"4"),reason);
  }
  await assert.rejects(createHostedIsinFetcher(async()=>{throw Error("ISIN_CURL_TRANSFER_FAILED:28")})(ISIN_ROOT+"4"),/TRANSFER_FAILED/);
}
console.log("Hosted ISIN bounded curl transport, no redirect/retry, exact HTTP trailer: PASS");

import {parseDatedListedCompanyMaster,loadDatedListedCompanyMaster,loadOfficialIsinSnapshot,TWSE_DATED_COMPANY_JSON} from "../src/v6/official-isin-mis.ts";
{
  const item=(symbol:string,day="1151210",listed="20200101")=>({"出表日期":day,"公司代號":symbol,"公司簡稱":"測試","產業別":"24","上市日期":listed});
  const mini=[item("2330"),item("2317")];
  const direct=parseDatedListedCompanyMaster(mini,date,2);
  assert.equal(direct.source,"TWSE_DATED_COMPANY_JSON");assert.equal(direct.rows.length,2);
  assert.throws(()=>parseDatedListedCompanyMaster([item("2330","1151209"),mini[1]],date,2),/PUBLICATION_DATE/);
  assert.throws(()=>parseDatedListedCompanyMaster(mini.map(x=>({...x,"出表日期":"1151209"})),date,2),/PUBLICATION_DATE:2026-12-09/);
  assert.throws(()=>parseDatedListedCompanyMaster([item("2330",""),mini[1]],date,2),/PUBLICATION_DATE_UNVERIFIED/);
  assert.throws(()=>parseDatedListedCompanyMaster([mini[0],mini[0]],date,2),/DUPLICATE/);
  assert.throws(()=>parseDatedListedCompanyMaster([item("2330","1151210","20261211"),mini[1]],date,2),/LISTING_DATE/);
  assert.throws(()=>parseDatedListedCompanyMaster([mini[0]],date,2),/COVERAGE/);
  const full=Array.from({length:1086},(_,i)=>item(String(1000+i)));
  const loader=async(d:string)=>loadDatedListedCompanyMaster(d,async(input,init)=>{
    assert.equal(String(input),TWSE_DATED_COMPANY_JSON);assert.equal(init?.redirect,"manual");
    assert.ok(init?.signal);return new Response(JSON.stringify(full));
  });
  let quotes=0;
  const quoteLoader:typeof loadIsinMisRows=async(r)=>{quotes++;return loadIsinMisRows(r,async(m,c)=>c.map(x=>({...row,c:x,ex:m})));};
  const unavailable=async()=>{throw Error("ISIN_ORIGIN_TIMEOUT")};
  const snap=await loadOfficialIsinSnapshot("tse",date,unavailable,quoteLoader,loader);
  assert.equal(snap.provider,"TWSE_DATED_COMPANY_JSON_MIS_TSE");assert.equal(snap.expected_roster_count,1086);
  assert.equal(snap.normalized_count,1086);assert.deepEqual(snap.errors,[]);assert.equal(quotes,1);
  assert.match(snap.fallback_errors!.join(","),/ISIN_ORIGIN_TIMEOUT/);
  assert.equal(inspectMarketPriceQuality(snap.rows,0.98,1086).price_eligible,true);
  assert.ok(snap.rows.every(x=>!x.source.includes("ISIN")));
  await assert.rejects(loadOfficialIsinSnapshot("tse",date,unavailable,quoteLoader,async()=>{throw Error("LISTED_MASTER_PUBLICATION_DATE:2026-12-09")}),/DATED_LISTED_MASTER.*2026-12-09/);
  await assert.rejects(loadOfficialIsinSnapshot("otc",date,unavailable,quoteLoader,loader),/ISIN_ORIGIN_TIMEOUT/);
  assert.equal(quotes,1,"no quote census when no eligible roster");
}
console.log("Independent exact-date listed company JSON fallback, provenance, stale rejection and single MIS census: PASS");

{
  const full={...large,rows:Array.from({length:900},(_,i)=>({...roster.rows[0],symbol:String(1000+i),isin:"TW000"+String(1000+i)+"001"}))};
  let calls=0;
  const result=await loadIsinMisRows(full,async(m,c)=>{
    calls++;
    return c.map(x=>x==="1300"||x==="1800"?{c:"",z:"-"}:{...row,c:x,ex:m});
  });
  assert.equal(calls,9);assert.equal(result.raw_count,900);assert.equal(result.rows.length,898);assert.deepEqual(result.errors,[]);
  const snap=buildIsinMisSnapshot(full,result);
  assert.equal(snap.expected_roster_count,900);
  assert.equal(inspectMarketPriceQuality(snap.rows,0.98,900).price_ratio,898/900);
  const foreign=await loadIsinMisRows(full,async(m,c)=>c.map(x=>x==="1300"?{...row,c:"1800",ex:m}:{...row,c:x,ex:m}));
  assert.match(foreign.errors.join(","),/MIS_BATCH_UNREQUESTED/);
  assert.equal(foreign.rows.length,800);
  const malformed=await loadIsinMisRows(full,async(m,c)=>c.map(x=>x==="1300"?{c:"",z:"123"}:{...row,c:x,ex:m}));
  assert.match(malformed.errors.join(","),/MIS_BATCH_UNREQUESTED/);
}
console.log("ISIN shared blank placeholder isolation preserves valid batch rows and rejects nonblank foreign identity: PASS");

import {ISIN_ROSTER_FRESH_MS,ISIN_ROSTER_RECOVERY_MAX_MS,ISIN_ROSTER_RECOVERY_COOLDOWN_MS} from "../src/v6/official-isin-mis.ts";
{
 let now=fixtureNow,relayCount=0,originCount=0,mode:"ok"|"timeout"|"semantic"="ok";
 const loader=createIsinRosterLoader(async()=>{relayCount++;throw Error("ISIN_RELAY_HTTP_404");},async()=>{
   originCount++;if(mode==="timeout")throw new DOMException("timeout","TimeoutError");
   if(mode==="semantic")throw Error("ISIN_PUBLICATION_DATE");return large;
 },()=>now);
 const first=await loader("otc",date);assert.equal(first.cache_status,"FRESH");
 first.rows[0].name="mutated";
 assert.notEqual((await loader("otc",date)).rows[0].name,"mutated");
 assert.equal(originCount,1);
 mode="timeout";now=fixtureNow+ISIN_ROSTER_FRESH_MS;
 const recovered=await loader("otc",date);assert.equal(recovered.cache_status,"RECOVERY");
 assert.equal(recovered.cache_age_ms,ISIN_ROSTER_FRESH_MS);assert.equal(recovered.rows.length,881);
 assert.match(recovered.refresh_error!,/TimeoutError/);
 const cool=await loader("otc",date);assert.equal(cool.cache_status,"RECOVERY_COOLDOWN");assert.equal(originCount,2);
 now+=ISIN_ROSTER_RECOVERY_COOLDOWN_MS;
 const again=await loader("otc",date);assert.equal(again.cache_status,"RECOVERY");
 assert.equal(again.cache_age_ms,ISIN_ROSTER_FRESH_MS+ISIN_ROSTER_RECOVERY_COOLDOWN_MS);
 assert.equal(relayCount,3);assert.equal(originCount,3);
 now=fixtureNow+ISIN_ROSTER_RECOVERY_MAX_MS+1;
 await assert.rejects(loader("otc",date),/ISIN_ORIGIN/);
 const cold=createIsinRosterLoader(async()=>{throw Error("ISIN_RELAY_HTTP_404")},async()=>{throw new DOMException("timeout","TimeoutError")},()=>now);
 await assert.rejects(cold("otc",date),/ISIN_ORIGIN/);
 mode="ok";now=fixtureNow;await loader("otc",date);
 mode="semantic";now+=ISIN_ROSTER_FRESH_MS;await assert.rejects(loader("otc",date),/ISIN_PUBLICATION_DATE/);
 mode="timeout";await assert.rejects(loader("otc",date),/ISIN_ORIGIN/);
 now=fixtureNow+86400000;await assert.rejects(loader("otc",date),/REQUEST_DATE/);
 let quoteCalls=0;
 now=fixtureNow;mode="ok";await loader("otc",date);now+=ISIN_ROSTER_FRESH_MS;mode="timeout";
 const quoteLoader:typeof loadIsinMisRows=async(r)=>{quoteCalls++;return loadIsinMisRows(r,async(m,c)=>c.map(x=>({...row,c:x,ex:m})));};
 const snap=await loadOfficialIsinSnapshot("otc",date,loader,quoteLoader);
 assert.equal(quoteCalls,1);assert.equal(snap.expected_roster_count,881);
 assert.match(snap.fallback_errors!.join(","),/ISIN_METADATA_RECOVERY/);
 const second=await loadOfficialIsinSnapshot("otc",date,loader,quoteLoader);
 assert.equal(quoteCalls,2);assert.match(second.fallback_errors!.join(","),/RECOVERY_COOLDOWN/);
}
console.log("ISIN bounded same-day metadata recovery, immutable cache, semantic rejection and independent fresh quotes: PASS");

import {inspectMisPriceEvidence,compareMisPriceEvidenceToCompletedSession} from "../src/v6/mis-price-identity.ts";
{
 const raw={c:"1815",z:"-",pz:"113",o:"116",h:"118.5",l:"112",v:"12",y:"110",t:"13:30:00"};
 const missing=inspectMisPriceEvidence(raw);
 assert.equal(missing.reason,"Z_MISSING");
 assert.equal(missing.z,null);assert.equal(missing.pz,113);assert.equal(missing.pz_used_as_trade,false);
 assert.equal(inspectMisPriceEvidence({...raw,z:"113"}).reason,"VERIFIED");
 assert.equal(inspectMisPriceEvidence({...raw,z:"119"}).reason,"Z_OR_OHLC_INVALID");
 assert.equal(inspectMisPriceEvidence({...raw,z:"113",y:"-"}).reason,"REFERENCE_PRICE_UNAVAILABLE");
 assert.equal(inspectMisPriceEvidence({...raw,v:"-"}).reason,"VOLUME_UNAVAILABLE");
 assert.equal(inspectMisPriceEvidence({...raw,v:"0"}).reason,"NO_TRADE");
 const close:import("../src/v6/stable-market-tools.ts").StableSnapshotRow={market:"TPEx",symbol:"1815",name:"富喬",sector:"",open:116,high:118.5,low:112,close:113,previous_close:110,change:3,change_percent:2.73,trade_volume:12000,trade_value:1356000,trade_value_basis:"official",price_status:"TRADE_VERIFIED",last_updated:"2026-12-10",source:"official dual"};
 const out=compareMisPriceEvidenceToCompletedSession([missing],[close]);
 assert.equal(out.comparison_counts.PZ_EQUALS_CLOSE,1);assert.equal(out.decision_eligible,false);
 assert.equal(compareMisPriceEvidenceToCompletedSession([missing],[{...close,trade_volume:13000}]).comparison_counts.CUMULATIVE_VOLUME_DIFFERS,1);
 assert.equal(compareMisPriceEvidenceToCompletedSession([missing],[{...close,close:112}]).comparison_counts.PZ_DIFFERS_FROM_CLOSE,1);
 assert.equal(compareMisPriceEvidenceToCompletedSession([missing],[]).comparison_counts.NO_QUALIFIED_CLOSE,1);
 assert.throws(()=>compareMisPriceEvidenceToCompletedSession([missing,missing],[close]),/DUPLICATE/);
 assert.throws(()=>compareMisPriceEvidenceToCompletedSession([missing],[{...close,trade_value_basis:"last_x_volume_estimate"}]),/IDENTITY/);
}
console.log("MIS unknown-price evidence causes and completed-session comparison without price substitution: PASS");
