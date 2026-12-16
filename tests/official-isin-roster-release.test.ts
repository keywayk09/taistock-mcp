import assert from "node:assert/strict";
import {parseOfficialIsin,loadOfficialIsin,createIsinRelayEnvelope,parseIsinRelayEnvelope,loadIsinRelay,ISIN_MINIMUM} from "../src/v6/official-isin-roster.ts";
import {captureIsinRoster,verifyStagedIsinRosters} from "../scripts/capture-official-isin-relay.ts";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
const date="2026-12-10",fixtureNow=Date.parse(date+"T03:00:00Z");
const resolveTradingDate=async({as_of}:{as_of:string})=>({
 as_of,trading_date:date,
 date_resolution:as_of===date?"SAME_DAY" as const:"PREVIOUS_OFFICIAL_TRADING_DAY" as const,
 calendar_sources:[{year:2026,mode:"LIVE_OFFICIAL" as const,source_url:"fixture://twse-calendar"}],
 guessed_calendar_day_substitution:false as const,
});
const line=(code:string,isin:string,market="上櫃")=>"<tr><td>"+code+"　測試</td><td>"+isin+"</td><td>2020/01/01</td><td>"+market+"</td><td>半導體</td><td>ESVUFR</td></tr>";
const page=(rows:string,day="2026/12/10")=>"<html>最近更新日期: "+day+"<table>"+rows+"</table></html>";
const a=line("5347","TW0005347001"),b=line("6488","TW0006488001");
const roster=parseOfficialIsin(page(a+b),"otc",date,2);
const listedRoster=parseOfficialIsin(page(line("2330","TW0002330008","上市")+line("1234","TW0001234001","上市創新板")),"tse",date,2);
assert.equal(roster.rows.length,2);
assert.throws(()=>parseOfficialIsin(page(a+b,"2026/12/09"),"otc",date,2),/PUBLICATION_DATE/);
assert.throws(()=>parseOfficialIsin(page(a+a),"otc",date,2),/DUPLICATE/);
assert.throws(()=>parseOfficialIsin(page(a+line("6488","TW0006488001","上市")),"otc",date,1),/MARKET_LABEL/);
assert.throws(()=>parseOfficialIsin(page(a),"otc",date,2),/COVERAGE/);
await assert.rejects(loadOfficialIsin("otc",date,async()=>new Response("blocked",{status:302})),/HTTP_302/);
const envelope=await createIsinRelayEnvelope(roster,2,fixtureNow);
assert.equal((await parseIsinRelayEnvelope(envelope,"otc",date,2,fixtureNow)).source,"VERIFIED_RELAY");
await assert.rejects(parseIsinRelayEnvelope({...envelope,sha256:"0".repeat(64)},"otc",date,2,fixtureNow),/SHA/);
await assert.rejects(parseIsinRelayEnvelope({...envelope,row_count:3},"otc",date,2,fixtureNow),/COUNT/);
await assert.rejects(parseIsinRelayEnvelope(envelope,"tse",date,2,fixtureNow),/IDENTITY/);
await assert.rejects(parseIsinRelayEnvelope(envelope,"otc",date,2,fixtureNow+86400000),/CAPTURE_DATE/);
await assert.rejects(loadIsinRelay("otc",date,async()=>new Response("",{status:404})),/HTTP_404/);
const large={...roster,rows:Array.from({length:ISIN_MINIMUM.otc},(_,i)=>({...roster.rows[0],symbol:String(1000+i),isin:"TW000"+String(1000+i)+"001"}))};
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


import {createPublishedRosterHealthReader} from "../src/v6/published-roster-health.ts";
{
 let time=fixtureNow, calls={tse:0,otc:0}, listedReady=false;
 const fullListed={...listedRoster,rows:Array.from({length:ISIN_MINIMUM.tse},(_,i)=>({...listedRoster.rows[0],symbol:String(1000+i),isin:"TW000"+String(1000+i)+"001"}))};
 const read=createPublishedRosterHealthReader(async(m,d)=>{
  calls[m]++;
  if(m==="tse"&&!listedReady)throw Error("ISIN_RELAY_HTTP_404");
  const source=m==="tse"?fullListed:large;
  const e=await createIsinRelayEnvelope({...source,publication_date:d},undefined,time);
  return parseIsinRelayEnvelope(e,m,d,undefined,time);
 },resolveTradingDate,()=>time);
 const [partial,shared]=await Promise.all([read(),read()]);
 assert.equal(partial.status,"PARTIAL");assert.equal(partial.markets[0].rows,0);assert.equal(partial.markets[1].rows,881);
 assert.equal(shared.markets[1].cache_status,"SHARED_INFLIGHT");assert.deepEqual(calls,{tse:1,otc:1});
 assert.equal((await read()).markets[1].cache_status,"REUSED");assert.deepEqual(calls,{tse:1,otc:1});
 listedReady=true;time+=30_001;
 const recovered=await read();assert.equal(recovered.ready,true);assert.equal(recovered.decision_eligible,false);assert.equal(recovered.price_eligible,false);assert.deepEqual(calls,{tse:2,otc:2});
 const newIsolate=createPublishedRosterHealthReader(async()=>{throw Error("COLD_START_RELAY_UNAVAILABLE")},resolveTradingDate,()=>time);
 assert.equal((await newIsolate()).ready,false);
 const wrong=createPublishedRosterHealthReader(async(m,d)=>({...large,market:m,publication_date:d,source:"OFFICIAL_HTML"}),resolveTradingDate,()=>time);
 assert.equal((await wrong()).status,"UNAVAILABLE");
 let tick=fixtureNow,rolloverLoads=0;
 const rollover=createPublishedRosterHealthReader(async(m,d)=>{
  const source=m==="tse"?fullListed:large;
  const envelope=await createIsinRelayEnvelope({...source,publication_date:d},undefined,fixtureNow);
  const parsed=await parseIsinRelayEnvelope(envelope,m,d,undefined,fixtureNow);
  rolloverLoads++;
  if(rolloverLoads===2)tick=fixtureNow+86400000;
  return parsed;
 },resolveTradingDate,()=>tick);
 const rolled=await rollover();
 assert.equal(rolloverLoads,2);
 assert.equal(rolled.ready,false);
 assert.equal(rolled.status,"UNAVAILABLE");
 assert.equal(rolled.markets.every(m=>m.rows===0&&m.source==="UNAVAILABLE"),true);
 console.log("Published roster Worker consumer partial, shared read, recovery, cold isolate, source and rollover gates: PASS");
}

import {assessRosterWorkerReadback,readRosterWorkerReceipt} from "../scripts/verify-published-roster-worker.ts";
{
 const at=new Date(fixtureNow).toISOString(),now=fixtureNow+2000;
 const staged={date,scope:"IDENTITY_METADATA_ONLY",ready:false,decision_eligible:false,markets:[{market:"tse" as const,ready:false,count:0},{market:"otc" as const,ready:true,count:881}]};
 const actual={date,scope:staged.scope,ready:false,status:"PARTIAL",decision_eligible:false,price_eligible:false,markets:[{market:"tse" as const,ready:false,rows:0,source:"UNAVAILABLE",cache_status:"FRESH_READ",checked_at:new Date(now).toISOString()},{market:"otc" as const,ready:true,rows:881,source:"VERIFIED_RELAY",cache_status:"FRESH_READ",checked_at:new Date(now).toISOString()}]};
 let calls=0;
 const partial=await readRosterWorkerReceipt(staged,at,async(url,init)=>{calls++;assert.match(String(url),/\/health\/market-roster$/);assert.equal(init?.redirect,"manual");return Response.json(actual,{status:503});},()=>now);
 assert.equal(calls,1);assert.equal(partial.status,"FRESH_PARTIAL_MATCH");assert.equal(partial.full_roster_readback,false);
 const both={...staged,ready:true,markets:[{market:"tse" as const,ready:true,count:1065},staged.markets[1]]};
 const recovered={...actual,status:"READY",ready:true,markets:[{...actual.markets[0],ready:true,rows:1065,source:"VERIFIED_RELAY"},actual.markets[1]]};
 const full=assessRosterWorkerReadback(both,recovered,200,at,now);assert.equal(full.status,"FRESH_FULL_MATCH");assert.equal(full.full_roster_readback,true);assert.equal(full.cold_isolate_proven,false);
 assert.equal(assessRosterWorkerReadback(both,actual,503,at,now).status,"NOT_CONVERGED");
 const reused={...recovered,markets:recovered.markets.map(m=>({...m,cache_status:"REUSED"}))};
 assert.equal(assessRosterWorkerReadback(both,reused,200,at,now).status,"MATCHED_NOT_FRESH");
 assert.throws(()=>assessRosterWorkerReadback(both,{...recovered,decision_eligible:true},200,at,now),/CONTRACT/);
 assert.throws(()=>assessRosterWorkerReadback(both,recovered,503,at,now),/STATUS/);
 assert.throws(()=>assessRosterWorkerReadback(both,recovered,200,at,now+86400000),/CONTRACT/);
 await assert.rejects(readRosterWorkerReceipt(staged,at,async()=>new Response("x".repeat(32769),{status:503}),()=>now),/BODY_LIMIT/);
 console.log("Autonomous Writer to Worker receipt: partial, full, cache, mismatch, date, bounded response and no decision eligibility PASS");
}
