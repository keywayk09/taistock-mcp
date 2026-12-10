import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {mkdtemp,rm,readFile,mkdir,lstat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {captureIsinRoster} from "./capture-official-isin-relay.ts";
import {loadTpexOfficialClose,compareTpexCompletedSession} from "../src/v6/tpex-official-close.ts";
import {loadOfficialIsinSnapshot,loadIsinRelay,parseIsinRelayEnvelope,ISIN_MINIMUM,type IsinMarket} from "../src/v6/official-isin-mis.ts";
import {loadTpexCompanyMasterRelay,parseTpexMasterRelay,type TpexCompanyMeta} from "../src/v6/tpex-company-master-recovery.ts";
import {inspectMarketPriceQuality,isOrdinaryStock,rankingRows} from "../src/v6/mis-price-identity.ts";
import type {StableSnapshotRow,MarketSnapshot} from "../src/v6/stable-market-tools.ts";
import {inspectMarketSnapshotDate,taipeiSnapshotDate,normalizeSnapshotDate} from "../src/v6/market-snapshot-date.ts";

// Execute the actual candidate code, not a separate parser or a previous-day
// master relabeled as current. No secret, writer, schedule or deployment.
const date=taipeiSnapshotDate();

 // Independent after-close price evidence only. The existing OHLC archive
 // verifier uses this official round-lot daily endpoint. Never promote this
 // research probe into the intraday source contract or bypass the MIS gate.
 type DailyEvidenceRow={symbol:string;classification:"VERIFIED"|"NO_TRADE"|"UNKNOWN";volume:number|null;row:StableSnapshotRow};
 const tidy=(v:unknown)=>String(v??"").replace(/<[^>]*>/g,"").replace(/\s/g,"");
 const numeric=(v:unknown)=>{const s=tidy(v).replace(/,/g,"");return /^\d+(?:\.\d+)?$/.test(s)&&Number.isFinite(Number(s))?Number(s):null;};
 const signed=(v:unknown)=>{const s=tidy(v).replace(/,/g,"").replace(/[－−]/g,"-").replace(/＋/g,"+");return /^[+-]?\d+(?:\.\d+)?$/.test(s)&&Number.isFinite(Number(s))?Number(s):null;};
 function parseTpexDailyEvidence(value:unknown,expected:string){
   if(!value||typeof value!=="object"||Array.isArray(value))throw Error("TPEX_DAILY_SCHEMA");
   const body=value as {stat?:unknown;date?:unknown;tables?:unknown};
   if(!["ok","success"].includes(String(body.stat).toLowerCase())||normalizeSnapshotDate(body.date)!==expected)throw Error("TPEX_DAILY_DATE_OR_STATUS:"+String(body.date));
   if(!Array.isArray(body.tables))throw Error("TPEX_DAILY_TABLES");
   const aliases=[["代號","證券代號"],["名稱","證券名稱"],["開盤","開盤價"],["最高","最高價"],["最低","最低價"],["收盤","收盤價"],["成交股數"],["成交金額","成交金額(元)","成交金額（元）"],["漲跌","漲跌價差"]];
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
     const [open,high,low,close,volume,amount]=indexes.slice(2,8).map(i=>numeric(raw[i]));
     const change=signed(raw[indexes[8]]);
     const knownVolume=volume!==null&&Number.isSafeInteger(volume)&&volume>=0?volume:null;
     const verified=knownVolume!==null&&knownVolume>0&&open!==null&&low!==null&&high!==null&&close!==null&&low>0&&high>=low&&open>=low&&open<=high&&close>=low&&close<=high;
     const previous=close!==null&&change!==null?close-change:null;
     const noTrade=knownVolume===0&&amount===0;
     const trade=verified&&amount!==null&&amount>0&&previous!==null&&previous>0;
     const classification=noTrade?"NO_TRADE":trade?"VERIFIED":"UNKNOWN";
     const row:StableSnapshotRow={market:"TPEx",symbol,name,sector:"",open:trade?open:null,high:trade?high:null,low:trade?low:null,close:trade?close:null,previous_close:trade?previous:null,change:trade?change:null,change_percent:trade?Math.round((close!/previous!-1)*10000)/100:null,trade_volume:knownVolume,trade_value:trade||noTrade?amount:null,trade_value_basis:trade?"official":noTrade?"no_trade":"unavailable",price_status:trade?"TRADE_VERIFIED":noTrade?"NO_TRADE":"TRADE_PRICE_UNAVAILABLE",last_updated:expected,source:"TPEx official exact-date round-lot daily close"};
     rows.set(symbol,{symbol,classification,volume:knownVolume,row});
   }
   return rows;
 }
 const dailyFixture={stat:"ok",date:"20261210",tables:[{fields:["代號","名稱","開盤","最高","最低","收盤","成交股數","成交金額(元)","漲跌"],data:[["5347","世界","100","105","99","103","1,000","102,000","+3"],["6488","環球晶","--","--","--","--","0","0","--"],["3105","穩懋","100","105","99","98","2,000","200,000","-2"],["0050","ETF","100","105","99","103","1,000","102,000","+3"]]}]};
 {
   const r=parseTpexDailyEvidence(dailyFixture,"2026-12-10");
   assert.equal(r.size,3);assert.equal(r.get("5347")?.classification,"VERIFIED");
   assert.equal(r.get("6488")?.classification,"NO_TRADE");assert.equal(r.get("3105")?.classification,"UNKNOWN");
   assert.throws(()=>parseTpexDailyEvidence(dailyFixture,"2026-12-09"),/DATE_OR_STATUS/);
   assert.throws(()=>parseTpexDailyEvidence({...dailyFixture,tables:[...dailyFixture.tables,...dailyFixture.tables]},"2026-12-10"),/TABLE_IDENTITY/);
   assert.throws(()=>parseTpexDailyEvidence({...dailyFixture,tables:[{...dailyFixture.tables[0],data:[...dailyFixture.tables[0].data,dailyFixture.tables[0].data[0]]}]},"2026-12-10"),/DUPLICATE/);
   assert.throws(()=>parseTpexDailyEvidence({...dailyFixture,tables:[{...dailyFixture.tables[0],date:"20261209"}]},"2026-12-10"),/TABLE_DATE/);
   const missing=parseTpexDailyEvidence({...dailyFixture,tables:[{...dailyFixture.tables[0],data:[["5347","世界","100","105","99","103","--","102,000","+3"]]}]},"2026-12-10");
   assert.equal(missing.get("5347")?.classification,"UNKNOWN");
   assert.equal(r.get("5347")?.row.previous_close,100);
   assert.equal(r.get("5347")?.row.trade_value,102000);
   assert.equal(r.get("5347")?.row.change_percent,3);
   assert.equal(r.get("6488")?.row.close,null);
   const special=parseTpexDailyEvidence({...dailyFixture,tables:[{...dailyFixture.tables[0],data:[["5347","世界","100","105","99","103","1,000","102,000","X0.00"],["6488","環球晶","--","--","--","--","0","5","--"]]}]},"2026-12-10");
   assert.equal(special.get("5347")?.classification,"UNKNOWN");
   assert.equal(special.get("6488")?.classification,"UNKNOWN");
   console.log("Independent TPEx full daily snapshot exact date, identity, signed change, official value and no-trade fixture PASS");
 }
 const observedOtcRoster=new Map<string,{symbol:string;name:string;sector:string}>();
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

 // After-close research can use the EXISTING double-source TPEx master
 // envelope, verified with the production reader. It is not an ISIN roster.
 // No previous-date reuse, no denominator derived from the quote table.
 type DailyRosterSource="ISIN_OBSERVED"|"TPEX_DUAL_SOURCE_PUBLISHED"|"TPEX_DUAL_SOURCE_LOCAL_READBACK";
 async function resolveAfterCloseRoster(existing:ReadonlyMap<string,TpexCompanyMeta>,expected:string,
   published:(d:string)=>Promise<TpexCompanyMeta[]>,local:(d:string)=>Promise<TpexCompanyMeta[]>,
   today=()=>taipeiSnapshotDate(),minimum:number=ISIN_MINIMUM.otc){
   const verify=(rows:readonly TpexCompanyMeta[])=>{
     if(today()!==expected||rows.length<minimum||rows.length>1500)throw Error("DAILY_ROSTER_DATE_OR_COVERAGE");
     const ids=new Set<string>();
     for(const r of rows){
       if(!r.name||!isOrdinaryStock(r.symbol,r.name)||ids.has(r.symbol))throw Error("DAILY_ROSTER_IDENTITY");
       ids.add(r.symbol);
     }
     return [...rows];
   };
   if(existing.size)return {source:"ISIN_OBSERVED" as DailyRosterSource,rows:verify([...existing.values()]),diagnostics:[] as string[]};
   const diagnostics:string[]=[];
   try{return {source:"TPEX_DUAL_SOURCE_PUBLISHED" as DailyRosterSource,rows:verify(await published(expected)),diagnostics};}
   catch(e){diagnostics.push("PUBLISHED:"+String(e));}
   if(today()!==expected)throw Error("DAILY_ROSTER_DATE_ROLLOVER");
   try{return {source:"TPEX_DUAL_SOURCE_LOCAL_READBACK" as DailyRosterSource,rows:verify(await local(expected)),diagnostics};}
   catch(e){throw Error(diagnostics.join("; ")+"; LOCAL:"+String(e));}
 }
 async function captureDualSourceForResearch(root:string,expected:string){
   // Same writer and exact-date argument as existing CLI. A warning/exit 0
   // is NOT a receipt: read back and verify exact bytes with the actual reader.
   await new Promise<void>((resolve,reject)=>execFile("python3",["scripts/capture-tpex-company-master-relay.py",root,expected],{timeout:37_000,maxBuffer:64_000},(err,stdout,stderr)=>{
     if(stdout)console.log("DAILY_ROSTER_WRITER",stdout.trim());
     if(err){reject(Error("DAILY_ROSTER_WRITER_FAILED:"+String(err.code??err.name)));return;}
     if(stderr)console.log("DAILY_ROSTER_WRITER_DIAGNOSTIC",stderr.trim().slice(0,1000));
     resolve();
   }));
   const payload=JSON.parse(await readFile(join(root,expected,"company-master-v1.json"),"utf8"));
   return parseTpexMasterRelay(payload,expected);
 }
 {
   const sample=[{symbol:"5347",name:"世界",sector:"24"},{symbol:"6488",name:"環球晶",sector:"24"}];
   const forbidden=async()=>{throw Error("unexpected network call")};
   const observed=await resolveAfterCloseRoster(new Map(sample.map(r=>[r.symbol,r])),"2026-12-10",forbidden,forbidden,()=>"2026-12-10",2);
   assert.equal(observed.source,"ISIN_OBSERVED");
   const published=await resolveAfterCloseRoster(new Map(),"2026-12-10",async()=>sample,forbidden,()=>"2026-12-10",2);
   assert.equal(published.source,"TPEX_DUAL_SOURCE_PUBLISHED");
   const local=await resolveAfterCloseRoster(new Map(),"2026-12-10",async()=>{throw Error("404")},async()=>sample,()=>"2026-12-10",2);
   assert.equal(local.source,"TPEX_DUAL_SOURCE_LOCAL_READBACK");
   assert.match(local.diagnostics[0],/404/);
   await assert.rejects(resolveAfterCloseRoster(new Map(),"2026-12-10",async()=>[sample[0],sample[0]],async()=>sample.slice(0,1),()=>"2026-12-10",2),/IDENTITY.*COVERAGE/);
   await assert.rejects(resolveAfterCloseRoster(new Map(),"2026-12-10",async()=>sample,forbidden,()=>"2026-12-11",2),/ROLLOVER/);
   const raw=Array.from({length:881},(_,i)=>({Date:"1151210",SecuritiesCompanyCode:String(1000+i),CompanyAbbreviation:"測試",SecuritiesIndustryCode:"24"}));
   const bytes=JSON.stringify(raw);
   const envelope={schema:"TPEX_COMPANY_MASTER_RELAY_V1",source_owner:"TPEx",source_date:"2026-12-10",endpoint:"https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O",row_count:881,csv_count:881,intersection_count:881,payload:bytes,sha256:createHash("sha256").update(bytes).digest("hex")};
   assert.equal((await parseTpexMasterRelay(envelope,"2026-12-10")).length,881);
   await assert.rejects(parseTpexMasterRelay({...envelope,intersection_count:880},"2026-12-10"),/COUNT/);
   await assert.rejects(parseTpexMasterRelay({...envelope,sha256:"0".repeat(64)},"2026-12-10"),/SHA/);
   await assert.rejects(parseTpexMasterRelay(envelope,"2026-12-11"),/IDENTITY/);
   console.log("Independent daily roster dual-source readback, SHA, exact date, duplicate and fallback gates PASS");
 }

 const dailyEvidence=probeTpexDaily(date);
 
// Revalidate the compact TDCC diagnostic independently; never substitute it
// into the authorized MIS roster contract. No extra full-market quote census.
type TdccResearchRow={symbol:string;name:string;row_update_date:string};
async function readTdccResearch(date:string){
  const file=process.env.DIAMOND_TDCC_RESEARCH_FILE;
  if(!file)throw Error("TDCC_RESEARCH_DISABLED");
  if(resolve(file)!==resolve(process.env.RUNNER_TEMP??tmpdir(),"diamond-tdcc-research.json"))throw Error("TDCC_RESEARCH_PATH");
  const st=await lstat(file);if(!st.isFile()||st.size>1_000_000)throw Error("TDCC_RESEARCH_FILE");
  const e=JSON.parse(await readFile(file,"utf8"));
  if(e.schema!=="TDCC_ROSTER_RESEARCH_V1"||e.source!=="https://opendata.tdcc.com.tw/getOD.ashx?id=1-1"||e.date!==date||taipeiSnapshotDate()!==date||e.production_eligible!==false||typeof e.payload!=="string"||!(/^[a-f0-9]{64}$/).test(e.raw_sha256)||createHash("sha256").update(e.payload).digest("hex")!==e.sha256)throw Error("TDCC_RESEARCH_IDENTITY");
  const groups=JSON.parse(e.payload) as Record<IsinMarket,TdccResearchRow[]>;
  const all=new Set<string>();
  for(const m of ["tse","otc"] as const){
    const rs=groups[m];
    if(!Array.isArray(rs)||rs.length<ISIN_MINIMUM[m]||rs.length>1500)throw Error("TDCC_RESEARCH_COUNT");
    for(const r of rs){
      if(!r||typeof r.name!=="string"||!r.name||typeof r.symbol!=="string"||!isOrdinaryStock(r.symbol,r.name)||r.row_update_date!==date||all.has(r.symbol))throw Error("TDCC_RESEARCH_ROW");
      all.add(r.symbol);
    }
  }
  return groups;
}
const tdcc=await readTdccResearch(date).catch(e=>{console.log("TDCC_COMPACT_UNAVAILABLE",String(e));return null;});
const nameKey=(s:string)=>s.normalize("NFKC").replace(/\s/g,"");
function compareTdccRoster(market:IsinMarket,rows:readonly {symbol:string;name:string}[]){
  if(!tdcc)return;
  const official=new Map(rows.map(r=>[r.symbol,r.name]));
  const candidates=new Map(tdcc[market].map(r=>[r.symbol,r.name]));
  const missing=[...official.keys()].filter(c=>!candidates.has(c));
  const extra=[...candidates.keys()].filter(c=>!official.has(c));
  const names=[...official].filter(([c,n])=>candidates.has(c)&&nameKey(n)!==nameKey(candidates.get(c)!)).map(([c,n])=>({symbol:c,isin:n,tdcc:candidates.get(c)}));
  console.log("TDCC_ISIN_IDENTITY_COMPARISON",JSON.stringify({market,date,isin_count:official.size,tdcc_count:candidates.size,intersection:official.size-missing.length,missing,extra,name_mismatches:names,exact_identity:!missing.length&&!extra.length&&!names.length,production_eligible:false}));
}
const failures:string[]=[];
// The optional PR-scoped cache contains public roster envelopes only, never
// quotes, code, credentials or production relay writes. Exact date, schema and
// digest are revalidated on every read; cache transport is not source proof.
const requestedStage=process.env.DIAMOND_ISIN_PR_CACHE==="1"?process.env.DIAMOND_ISIN_PR_ROOT:undefined;
const permittedStage=resolve(process.env.RUNNER_TEMP??tmpdir(),"diamond-isin-pr");
if(requestedStage&&(resolve(requestedStage)!==permittedStage||process.env.DIAMOND_ISIN_PR_DATE!==date||process.env.GITHUB_EVENT_NAME!=="pull_request"))throw Error("PR_CACHE_SCOPE");
const stage=requestedStage?permittedStage:await mkdtemp(join(tmpdir(),"diamond-isin-read-only-"));
await mkdir(stage,{recursive:true});
async function readPrRoster(market:IsinMarket){
  if(!requestedStage)throw Error("PR_CACHE_DISABLED");
  const path=join(stage,date,"isin-"+market+"-v1.json");
  const st=await lstat(path);
  if(!st.isFile()||st.size>1_500_000)throw Error("PR_CACHE_FILE");
  return parseIsinRelayEnvelope(JSON.parse(await readFile(path,"utf8")),market,date);
}
async function preflightRoster(market:IsinMarket,date:string){
  try{
    const roster=await loadIsinRelay(market,date);
    console.log("PREFLIGHT_ROSTER",market,"PUBLISHED_RELAY",roster.rows.length);
    compareTdccRoster(market,roster.rows);
    if(market==="otc")for(const row of roster.rows)observedOtcRoster.set(row.symbol,row);
    return roster;
  }catch(e){
    console.log("PREFLIGHT_RELAY_UNAVAILABLE",market,e instanceof Error?e.message:String(e));
    let roster;
    try{
      roster=await readPrRoster(market);
      console.log("PREFLIGHT_ROSTER",market,"PR_CACHE_REVALIDATED_NOT_PUBLISHED",roster.rows.length);
    }catch(cacheError){
      console.log("PR_ROSTER_CACHE_MISS",market,String(cacheError));
      roster=await captureIsinRoster(stage,market,date);
      console.log("PREFLIGHT_ROSTER",market,"LOCAL_WRITER_READBACK_NOT_PUBLISHED",roster.rows.length);
    }
    compareTdccRoster(market,roster.rows);
    if(market==="otc")for(const row of roster.rows)observedOtcRoster.set(row.symbol,row);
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
   let rosterSource:DailyRosterSource|null=null;
   try{
     const resolved=await resolveAfterCloseRoster(observedOtcRoster,date,loadTpexCompanyMasterRelay,d=>captureDualSourceForResearch(stage,d));
     observedOtcRoster.clear();
     for(const row of resolved.rows)observedOtcRoster.set(row.symbol,row);
     rosterSource=resolved.source;
     console.log("DAILY_ROSTER_EVIDENCE",JSON.stringify({date,source:resolved.source,count:resolved.rows.length,diagnostics:resolved.diagnostics,production_write:false}));
   }catch(e){
     observedOtcRoster.clear();
     console.log("DAILY_ROSTER_UNOBSERVABLE",String(e));
   }
   const all=[...rows.values()];
   const matched=all.filter(r=>observedOtcRoster.has(r.symbol));
   const unexpected=all.filter(r=>!observedOtcRoster.has(r.symbol)).map(r=>r.symbol);
   const missing=[...observedOtcRoster.keys()].filter(s=>!rows.has(s));
   const count=(rs:DailyEvidenceRow[])=>({rows:rs.length,verified:rs.filter(r=>r.classification==="VERIFIED").length,no_trade:rs.filter(r=>r.classification==="NO_TRADE").length,unknown:rs.filter(r=>r.classification==="UNKNOWN").length,known_volume:rs.filter(r=>r.volume!==null).length});
   const snapshot:MarketSnapshot={market:"TPEx",provider:"TPEX_OFFICIAL_DAILY_RESEARCH",rows:matched.map(r=>({...r.row,sector:observedOtcRoster.get(r.symbol)!.sector})),raw_count:all.length,normalized_count:matched.length,expected_roster_count:observedOtcRoster.size,errors:[]};
   const quality=inspectMarketPriceQuality(snapshot.rows,0.98,observedOtcRoster.size);
   const dateQuality=inspectMarketSnapshotDate(snapshot.rows,date);
   const candidateReady=rosterSource!==null&&observedOtcRoster.size>=ISIN_MINIMUM.otc&&matched.length/observedOtcRoster.size>=0.98&&unexpected.length===0&&quality.price_eligible&&quality.volume_eligible&&dateQuality.current_date_eligible;
   const ranks=Object.fromEntries((["gainers","losers","volume","value"] as const).map(metric=>[metric,rankingRows(snapshot.rows,metric,3)]));
   // Keep both prior single-source receipts. Only an independently validated
   // roster permits a whole-market dual-format comparison; never infer roster
   // identity from either daily quote table.
   if(rosterSource!==null){
     try{
       const roster=[...observedOtcRoster.values()];
       const csv=await loadTpexOfficialClose(date,roster.map(r=>r.symbol));
       // Pass all ordinary-stock JSON rows, not the already filtered intersection.
       const joint=compareTpexCompletedSession(csv,all.map(r=>r.row),roster,date);
       console.log("CANDIDATE_TPEX_DUAL_CLOSE",JSON.stringify({...joint,roster_source:rosterSource,production_eligible:false}));
     }catch(e){console.log("CANDIDATE_TPEX_DUAL_CLOSE_UNOBSERVABLE",String(e));}
   }else console.log("CANDIDATE_TPEX_DUAL_CLOSE_BLOCKED","INDEPENDENT_ROSTER_UNAVAILABLE");
   console.log("CANDIDATE_TPEX_DAILY_FULL_SNAPSHOT",JSON.stringify({date,source:snapshot.provider,roster_source:rosterSource,candidate_ready:candidateReady,missing,unexpected:observedOtcRoster.size?unexpected:null,price_quality:quality,date_quality:dateQuality,ranks,production_eligible:false}));
   console.log("CANDIDATE_TPEX_DAILY_EVIDENCE",JSON.stringify({...receipt,scope:"AFTER_CLOSE_ROUND_LOT_RESEARCH_ONLY",roster_source:rosterSource,all:count(all),independent_roster_count:observedOtcRoster.size||null,matched:observedOtcRoster.size?count(matched):null,identity_ratio:observedOtcRoster.size?matched.length/observedOtcRoster.size:null,price_ratio:observedOtcRoster.size?matched.filter(r=>r.classification!=="UNKNOWN").length/observedOtcRoster.size:null,volume_ratio:observedOtcRoster.size?matched.filter(r=>r.volume!==null).length/observedOtcRoster.size:null,production_eligible:false}));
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
if(requestedStage){
  for(const market of ["tse","otc"] as const){
    try{
      const roster=await readPrRoster(market);
      console.log("PR_ROSTER_CACHE_VERIFIED",market,roster.rows.length);
    }catch(e){console.log("PR_ROSTER_CACHE_NOT_SAVED",market,String(e));}
  }
}else await rm(stage,{recursive:true,force:true});
console.log("CANDIDATE_RECOVERY_GATE",JSON.stringify(failures));
if(failures.length)process.exitCode=1;
