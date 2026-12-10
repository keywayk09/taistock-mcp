import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {captureIsinRoster} from "./capture-official-isin-relay.ts";
import {loadOfficialIsinSnapshot,loadIsinRelay,ISIN_MINIMUM,type IsinMarket} from "../src/v6/official-isin-mis.ts";
import {inspectMarketPriceQuality,isOrdinaryStock} from "../src/v6/mis-price-identity.ts";
import {inspectMarketSnapshotDate,taipeiSnapshotDate,normalizeSnapshotDate} from "../src/v6/market-snapshot-date.ts";

// Execute the actual candidate code, not a separate parser or a previous-day
// master relabeled as current. No secret, writer, schedule or deployment.
const date=taipeiSnapshotDate();

 // Independent after-close price evidence only. The existing OHLC archive
 // verifier uses this official round-lot daily endpoint. Never promote this
 // research probe into the intraday source contract or bypass the MIS gate.
 type DailyEvidenceRow={symbol:string;classification:"VERIFIED"|"NO_TRADE"|"UNKNOWN";volume:number|null};
 const tidy=(v:unknown)=>String(v??"").replace(/<[^>]*>/g,"").replace(/\s/g,"");
 const numeric=(v:unknown)=>{const s=tidy(v).replace(/,/g,"");return /^\d+(?:\.\d+)?$/.test(s)&&Number.isFinite(Number(s))?Number(s):null;};
 function parseTpexDailyEvidence(value:unknown,expected:string){
   if(!value||typeof value!=="object"||Array.isArray(value))throw Error("TPEX_DAILY_SCHEMA");
   const body=value as {stat?:unknown;date?:unknown;tables?:unknown};
   if(!["ok","success"].includes(String(body.stat).toLowerCase())||normalizeSnapshotDate(body.date)!==expected)throw Error("TPEX_DAILY_DATE_OR_STATUS:"+String(body.date));
   if(!Array.isArray(body.tables))throw Error("TPEX_DAILY_TABLES");
   const aliases=[["代號","證券代號"],["名稱","證券名稱"],["開盤","開盤價"],["最高","最高價"],["最低","最低價"],["收盤","收盤價"],["成交股數"]];
   const matching=body.tables.flatMap(t=>{
     if(!t||!Array.isArray(t.fields)||!Array.isArray(t.data))return [];
     const fields=t.fields.map(tidy);
     const hits=aliases.map(a=>fields.map((v:string,i:number)=>a.includes(v)?i:-1).filter((i:number)=>i>=0));
     return hits.every(h=>h.length===1)?[{table:t,indexes:hits.map(h=>h[0])}]:[];
   });
   if(matching.length!==1)throw Error("TPEX_DAILY_TABLE_IDENTITY");
   const {table,indexes}=matching[0];
   if(table.date!=null&&normalizeSnapshotDate(table.date)!==expected)throw Error("TPEX_DAILY_TABLE_DATE");
   if(table.data.length<1||table.data.length>1500)throw Error("TPEX_DAILY_TABLE_SIZE");
   const rows=new Map<string,DailyEvidenceRow>();
   for(const raw of table.data){
     if(!Array.isArray(raw)||raw.length<=Math.max(...indexes))throw Error("TPEX_DAILY_ROW_SHAPE");
     const [symbol,name]=indexes.slice(0,2).map(i=>tidy(raw[i]));
     if(!name||!isOrdinaryStock(symbol,name))continue;
     if(rows.has(symbol))throw Error("TPEX_DAILY_DUPLICATE:"+symbol);
     const [open,high,low,close,volume]=indexes.slice(2).map(i=>numeric(raw[i]));
     const knownVolume=volume!==null&&Number.isSafeInteger(volume)&&volume>=0?volume:null;
     const verified=knownVolume!==null&&knownVolume>0&&open!==null&&low!==null&&high!==null&&close!==null&&low>0&&high>=low&&open>=low&&open<=high&&close>=low&&close<=high;
     rows.set(symbol,{symbol,classification:knownVolume===0?"NO_TRADE":verified?"VERIFIED":"UNKNOWN",volume:knownVolume});
   }
   return rows;
 }
 const dailyFixture={stat:"ok",date:"20261210",tables:[{fields:["代號","名稱","開盤","最高","最低","收盤","成交股數"],data:[["5347","世界","100","105","99","103","1,000"],["6488","環球晶","--","--","--","--","0"],["3105","穩懋","100","105","99","98","2,000"],["0050","ETF","100","105","99","103","1,000"]]}]};
 {
   const r=parseTpexDailyEvidence(dailyFixture,"2026-12-10");
   assert.equal(r.size,3);assert.equal(r.get("5347")?.classification,"VERIFIED");
   assert.equal(r.get("6488")?.classification,"NO_TRADE");assert.equal(r.get("3105")?.classification,"UNKNOWN");
   assert.throws(()=>parseTpexDailyEvidence(dailyFixture,"2026-12-09"),/DATE_OR_STATUS/);
   assert.throws(()=>parseTpexDailyEvidence({...dailyFixture,tables:[...dailyFixture.tables,...dailyFixture.tables]},"2026-12-10"),/TABLE_IDENTITY/);
   assert.throws(()=>parseTpexDailyEvidence({...dailyFixture,tables:[{...dailyFixture.tables[0],data:[...dailyFixture.tables[0].data,dailyFixture.tables[0].data[0]]}]},"2026-12-10"),/DUPLICATE/);
   assert.throws(()=>parseTpexDailyEvidence({...dailyFixture,tables:[{...dailyFixture.tables[0],date:"20261209"}]},"2026-12-10"),/TABLE_DATE/);
   const missing=parseTpexDailyEvidence({...dailyFixture,tables:[{...dailyFixture.tables[0],data:[["5347","世界","100","105","99","103","--"]]}]},"2026-12-10");
   assert.equal(missing.get("5347")?.classification,"UNKNOWN");
   console.log("Independent TPEx daily evidence exact date, schema, identity and price fixture PASS");
 }
 const observedOtcRoster=new Set<string>();
 async function probeTpexDaily(date:string){
   const now=new Date(Date.now()+8*3600000);
   if(now.getUTCDay()===0||now.getUTCDay()===6||now.getUTCHours()<14)return {status:"SKIP_NOT_AFTER_CLOSE"} as const;
   const [y,m,d]=date.split("-");
   const url=new URL("https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php");
   url.search=new URLSearchParams({l:"zh-tw",d:(Number(y)-1911)+"/"+m+"/"+d,se:"EW",o:"json"}).toString();
   const start=Date.now();
   try{
     const res=await fetch(url,{redirect:"manual",signal:AbortSignal.timeout(8_000),headers:{Accept:"application/json"}});
     if(!res.ok)throw Error("TPEX_DAILY_HTTP_"+res.status);
     const reader=res.body?.getReader();if(!reader)throw Error("TPEX_DAILY_EMPTY");
     const chunks:Uint8Array[]=[];let size=0;
     try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4_000_000)throw Error("TPEX_DAILY_BODY_LIMIT");chunks.push(value);}}
     finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
     const bytes=Buffer.concat(chunks);
     const rows=parseTpexDailyEvidence(JSON.parse(new TextDecoder().decode(bytes)),date);
     return {status:"OBSERVED",rows,date,url:String(url),bytes:size,sha256:createHash("sha256").update(bytes).digest("hex"),elapsed_ms:Date.now()-start} as const;
   }catch(e){return {status:"UNOBSERVABLE",url:String(url),error:String(e),elapsed_ms:Date.now()-start} as const;}
 }
 const dailyEvidence=probeTpexDaily(date);
 
const failures:string[]=[];
const stage=await mkdtemp(join(tmpdir(),"diamond-isin-read-only-"));
async function preflightRoster(market:IsinMarket,date:string){
  try{
    const roster=await loadIsinRelay(market,date);
    console.log("PREFLIGHT_ROSTER",market,"PUBLISHED_RELAY",roster.rows.length);
    if(market==="otc")for(const row of roster.rows)observedOtcRoster.add(row.symbol);
    return roster;
  }catch(e){
    console.log("PREFLIGHT_RELAY_UNAVAILABLE",market,e instanceof Error?e.message:String(e));
    const roster=await captureIsinRoster(stage,market,date);
    console.log("PREFLIGHT_ROSTER",market,"LOCAL_WRITER_READBACK_NOT_PUBLISHED",roster.rows.length);
    if(market==="otc")for(const row of roster.rows)observedOtcRoster.add(row.symbol);
    return roster;
  }
}
const candidates=await Promise.allSettled((["tse","otc"] as const).map(async market=>{
  const snapshot=await loadOfficialIsinSnapshot(market,date,preflightRoster);
  const expected=snapshot.expected_roster_count??0;
  const dateQuality=inspectMarketSnapshotDate(snapshot.rows,date);
  const priceQuality=inspectMarketPriceQuality(snapshot.rows,0.98,expected);
  const ready=snapshot.errors.length===0&&expected>=ISIN_MINIMUM[market]&&snapshot.normalized_count/expected>=0.98&&dateQuality.current_date_eligible&&priceQuality.price_eligible&&priceQuality.volume_eligible;
  console.log("CANDIDATE_ISIN_MIS",JSON.stringify({market,date,provider:snapshot.provider,expected_roster_count:expected,normalized_count:snapshot.normalized_count,raw_count:snapshot.raw_count,date_quality:dateQuality,price_quality:priceQuality,errors:snapshot.errors,fallback_errors:snapshot.fallback_errors,decision_eligible:ready}));
  return {market,ready};
}));
for(let i=0;i<candidates.length;i++){
  const result=candidates[i];
  const market=i===0?"tse":"otc";
  if(result.status==="rejected"){
    console.log("CANDIDATE_ISIN_MIS_ERROR",market,result.reason instanceof Error?result.reason.message:String(result.reason));
    failures.push(market+":UNOBSERVABLE");
  }else if(!result.value.ready)failures.push(market+":NOT_ELIGIBLE");
}
const evidence=await dailyEvidence;
 if(evidence.status==="OBSERVED"){
   const {rows,...receipt}=evidence;
   const all=[...rows.values()];
   const matched=all.filter(r=>observedOtcRoster.has(r.symbol));
   const count=(rs:DailyEvidenceRow[])=>({rows:rs.length,verified:rs.filter(r=>r.classification==="VERIFIED").length,no_trade:rs.filter(r=>r.classification==="NO_TRADE").length,unknown:rs.filter(r=>r.classification==="UNKNOWN").length,known_volume:rs.filter(r=>r.volume!==null).length});
   console.log("CANDIDATE_TPEX_DAILY_EVIDENCE",JSON.stringify({...receipt,scope:"AFTER_CLOSE_ROUND_LOT_RESEARCH_ONLY",all:count(all),independent_roster_count:observedOtcRoster.size||null,matched:observedOtcRoster.size?count(matched):null,identity_ratio:observedOtcRoster.size?matched.length/observedOtcRoster.size:null,price_ratio:observedOtcRoster.size?matched.filter(r=>r.classification!=="UNKNOWN").length/observedOtcRoster.size:null,volume_ratio:observedOtcRoster.size?matched.filter(r=>r.volume!==null).length/observedOtcRoster.size:null,production_eligible:false}));
 }else console.log("CANDIDATE_TPEX_DAILY_EVIDENCE",JSON.stringify(evidence));
 
// Independently record the deployed version's baseline. It is not evidence
// that this unmerged branch has been deployed or that its candidate passed.
for(const path of ["/health","/health/full-market"]){
  try{
    const r=await fetch("https://taistock-mcp.keywayk09.workers.dev"+path,{signal:AbortSignal.timeout(22_000),redirect:"manual"});
    const p=await r.json();
    console.log("DEPLOYED_BASELINE",JSON.stringify({path,http_status:r.status,status:p.status,usable:p.usable,listed:p.listed,otc:p.otc,date_quality:p.date_quality,price_quality:p.price_quality,decision_eligible:p.decision_eligible}));
  }catch(e){console.log("DEPLOYED_BASELINE_ERROR",path,e instanceof Error?e.message:String(e));}
}
await rm(stage,{recursive:true,force:true});
console.log("CANDIDATE_RECOVERY_GATE",JSON.stringify(failures));
if(failures.length)process.exitCode=1;
