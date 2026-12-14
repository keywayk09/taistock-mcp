// Shared official daily JSON transport and normalization, completed-session research only.
import {boundedOptionalRead} from "./bounded-optional-read.ts";
import {normalizeSnapshotDate} from "./market-snapshot-date.ts";
import {isOrdinaryStock,rankingRows} from "./mis-price-identity.ts";
import {loadSharedOfficialIsin,ISIN_MINIMUM} from "./official-isin-mis.ts";
import {isTpexCloseWindow,isVerifiedTpexCompletedSessionWindow,compareTpexCompletedSession,loadTpexOfficialClose,type VerifiedTpexSessionDate} from "./tpex-official-close.ts";
import type {StableSnapshotRow} from "./stable-market-tools.ts";
export type DailyEvidenceRow={symbol:string;classification:"VERIFIED"|"NO_TRADE"|"UNKNOWN";volume:number|null;row:StableSnapshotRow};
 const tidy=(v:unknown)=>String(v??"").replace(/<[^>]*>/g,"").replace(/\s/g,"");
 const numeric=(v:unknown)=>{const s=tidy(v).replace(/,/g,"");return /^\d+(?:\.\d+)?$/.test(s)&&Number.isFinite(Number(s))?Number(s):null;};
 const signed=(v:unknown)=>{const s=tidy(v).replace(/,/g,"").replace(/[－−]/g,"-").replace(/＋/g,"+");return /^[+-]?\d+(?:\.\d+)?$/.test(s)&&Number.isFinite(Number(s))?Number(s):null;};
export function parseTpexDailyEvidence(value:unknown,expected:string){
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

export async function probeTpexDaily(date:string,fetcher:typeof fetch=fetch,clock:()=>number=Date.now,proof?:VerifiedTpexSessionDate){
   if(proof?!isVerifiedTpexCompletedSessionWindow(date,clock(),proof):!isTpexCloseWindow(date,clock()))return {status:"SKIP_NOT_AFTER_CLOSE"} as const;
   // Same-date round-lot report on the current TPEx web transport. Keep the
   // existing strict JSON identity, response-size and completed-session gates.
   const url=new URL("https://www.tpex.org.tw/www/zh-tw/afterTrading/otc");
   url.search=new URLSearchParams({date:date.replaceAll("-","/"),type:"EW",response:"json"}).toString();
   const start=clock();
   try{
     const res=await fetcher(url,{redirect:"manual",signal:AbortSignal.timeout(8_000),headers:{Accept:"application/json"}});
     if(!res.ok)throw Error("TPEX_DAILY_HTTP_"+res.status);
     const reader=res.body?.getReader();if(!reader)throw Error("TPEX_DAILY_EMPTY");
     const chunks:Uint8Array[]=[];let size=0;
     try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4_000_000)throw Error("TPEX_DAILY_BODY_LIMIT");chunks.push(value);}}
     finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
     const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
     if(proof?!isVerifiedTpexCompletedSessionWindow(date,clock(),proof):!isTpexCloseWindow(date,clock()))throw Error("TPEX_DAILY_DATE_ROLLOVER");
     const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join("");
     const rows=parseTpexDailyEvidence(JSON.parse(new TextDecoder().decode(bytes)),date);
     return {status:"OBSERVED",rows,date,url:String(url),bytes:size,sha256:hash,elapsed_ms:clock()-start} as const;
   }catch(e){return {status:"UNOBSERVABLE",url:String(url),error:String(e),elapsed_ms:clock()-start} as const;}
 }

// Keep the actual dual-format comparison and returned rows together. This
// candidate is never a live quote and cannot enable an automated decision.
export function qualifyTpexCompletedSession(csv:Awaited<ReturnType<typeof loadTpexOfficialClose>>,rows:ReadonlyMap<string,DailyEvidenceRow>,roster:readonly {symbol:string;name:string;sector:string}[],date:string,now=Date.now(),minimumRoster=881,proof?:VerifiedTpexSessionDate,sourceReceipts?:{json_sha256:string|null;csv_sha256:string|null}){
  if(roster.length<minimumRoster||roster.length>1500||roster.some(r=>!r.name||!isOrdinaryStock(r.symbol,r.name)))throw Error("TPEX_DAILY_ROSTER_COVERAGE_OR_IDENTITY");
  const comparison=compareTpexCompletedSession(csv,[...rows.values()].map(r=>r.row),roster,date,now,proof);
  const rejected=new Set([...comparison.missing,...comparison.mismatched.map(r=>r.symbol)]);
  const accepted=roster.filter(r=>!rejected.has(r.symbol)).map(r=>({...rows.get(r.symbol)!.row,sector:r.sector}));
  if(accepted.length!==comparison.classified)throw Error("TPEX_DAILY_CLASSIFIED_COUNT");
  return {...comparison,rows:comparison.after_close_research_eligible?accepted:[],symbol_rows:accepted,source_receipts:sourceReceipts??null,production_eligible:false as const,decision_eligible:false as const,intraday_eligible:false as const};
}

/**
 * Completed-session loader for a prior official trading date. The proof must
 * come from resolveLatestTwseTradingDate; the old same-day 14:00 gate remains
 * unchanged for all existing display and live-market call sites.
 */
export async function loadTpexCompletedSessionForVerifiedDate(
  date:string,
  proof:VerifiedTpexSessionDate,
  rosterLoader=loadSharedOfficialIsin,
  jsonLoader=probeTpexDaily,
  csvLoader=loadTpexOfficialClose,
  clock=Date.now,
  fetcher:typeof fetch=fetch,
){
  if(!isVerifiedTpexCompletedSessionWindow(date,clock(),proof))throw Error("TPEX_COMPLETED_SESSION_PROOF_OR_WINDOW");
  const roster=await rosterLoader("otc",date);
  if(roster.market!=="otc"||roster.publication_date!==date||!["OFFICIAL_HTML","VERIFIED_RELAY"].includes(roster.source??"")||roster.rows.length<ISIN_MINIMUM.otc)throw Error("TPEX_COMPLETED_SESSION_ROSTER");
  const [json,csv]=await Promise.all([
    jsonLoader(date,fetcher,()=>clock(),proof),
    csvLoader(date,roster.rows.map(r=>r.symbol),fetcher,clock(),proof),
  ]);
  if(json.status!=="OBSERVED"||json.date!==date)throw Error("TPEX_COMPLETED_SESSION_JSON_UNAVAILABLE");
  return {...qualifyTpexCompletedSession(csv,json.rows,roster.rows,date,clock(),ISIN_MINIMUM.otc,proof),
    source_receipts:{json_sha256:json.sha256,csv_sha256:csv.source_sha256??null},
    source_scope:"TPEx official daily close excluding fixed-price report; shares; no intraday eligibility" as const};
}

type CompletedSession=ReturnType<typeof qualifyTpexCompletedSession>;
type CompletedSessionRanking="gainers"|"losers"|"volume"|"value";
export async function loadQualifiedTpexCompletedSession(date:string,rosterLoader=loadSharedOfficialIsin,jsonLoader=probeTpexDaily,csvLoader=loadTpexOfficialClose,clock=Date.now){
  if(!isTpexCloseWindow(date,clock()))throw Error("TPEX_COMPLETED_SESSION_WINDOW");
  const roster=await rosterLoader("otc",date);
  if(roster.market!=="otc"||roster.publication_date!==date||!["OFFICIAL_HTML","VERIFIED_RELAY"].includes(roster.source??"")||roster.rows.length<ISIN_MINIMUM.otc)throw Error("TPEX_COMPLETED_SESSION_ROSTER");
  if(!isTpexCloseWindow(date,clock()))throw Error("TPEX_COMPLETED_SESSION_DATE_ROLLOVER");
  const [json,csv]=await Promise.all([jsonLoader(date),csvLoader(date,roster.rows.map(r=>r.symbol))]);
  if(json.status!=="OBSERVED"||json.date!==date)throw Error("TPEX_COMPLETED_SESSION_JSON_UNAVAILABLE");
  const result=qualifyTpexCompletedSession(csv,json.rows,roster.rows,date,clock(),ISIN_MINIMUM.otc);
  if(!result.after_close_research_eligible)throw Error("TPEX_COMPLETED_SESSION_COVERAGE");
  return result;
}
// A per-isolate single flight and short cooldown keep optional display requests
// from multiplying source calls. Only valid same-date completed rows are cached.
export function createCompletedSessionLoader(load=loadQualifiedTpexCompletedSession,clock=Date.now){
  let cache:{date:string;at:number;value:CompletedSession}|null=null;
  let active:{date:string;promise:Promise<CompletedSession>}|null=null;
  let failure:{date:string;at:number;reason:string}|null=null;
  return async(date:string):Promise<CompletedSession>=>{
    if(!isTpexCloseWindow(date,clock()))throw Error("TPEX_COMPLETED_SESSION_WINDOW");
    if(cache?.date===date&&clock()-cache.at>=0&&clock()-cache.at<60000)return structuredClone(cache.value);
    if(active?.date===date)return structuredClone(await active.promise);
    if(failure?.date===date&&clock()-failure.at>=0&&clock()-failure.at<30000)throw Error("TPEX_COMPLETED_SESSION_COOLDOWN:"+failure.reason);
    const promise=load(date).then(value=>{
      if(!isTpexCloseWindow(date,clock())||value.date!==date||!value.after_close_research_eligible||value.rows.length!==value.classified||value.decision_eligible!==false||value.intraday_eligible!==false||value.production_eligible!==false)throw Error("TPEX_COMPLETED_SESSION_CACHE_CONTRACT");
      cache={date,at:clock(),value:structuredClone(value)};failure=null;return value;
    }).catch(e=>{failure={date,at:clock(),reason:String(e)};throw e;});
    active={date,promise};
    try{return structuredClone(await promise)}finally{if(active?.promise===promise)active=null;}
  };
}
export const loadSharedCompletedSession=createCompletedSessionLoader();
// Separate display field only: never changes READY, current_date_eligible,
// decision_eligible or full_market_usable of the current-quote path.
export const COMPLETED_SESSION_DISPLAY_MAX_WAIT_MS=12_000;
export async function optionalCompletedSessionRanking(date:string,ranking:CompletedSessionRanking,topN:number,currentRankingEligible:boolean,loader=loadSharedCompletedSession,clock=Date.now,remainingMs=COMPLETED_SESSION_DISPLAY_MAX_WAIT_MS){
  if(currentRankingEligible||!isTpexCloseWindow(date,clock()))return null;
  const unavailable=(reason:string)=>({date,status:"UNAVAILABLE" as const,reason,data:null,decision_eligible:false as const,intraday_eligible:false as const,production_eligible:false as const});
  const budget=Math.min(COMPLETED_SESSION_DISPLAY_MAX_WAIT_MS,Math.floor(remainingMs));
  if(!Number.isFinite(budget)||budget<=0)return unavailable("COMPLETED_SESSION_RESPONSE_BUDGET_EXHAUSTED");
  try{
    // Bound response wait, not transport lifetime. The shared loader retains
    // its single flight and may finish in the background within source limits.
    const result=await boundedOptionalRead(async()=>({value:await loader(date)}),budget,reason=>({reason}));
    if("reason" in result)return unavailable(result.reason);
    const value=result.value;
    if(!isTpexCloseWindow(date,clock())||value.date!==date||!value.after_close_research_eligible||value.rows.length!==value.classified||value.decision_eligible!==false||value.intraday_eligible!==false||value.production_eligible!==false)throw Error("TPEX_COMPLETED_SESSION_DISPLAY_CONTRACT");
    const {rows,...receipt}=value;
    return {...receipt,status:"COMPLETED_SESSION_DISPLAY_ONLY" as const,data:rankingRows(rows,ranking,topN),decision_eligible:false as const,intraday_eligible:false as const};
  }catch(e){return {date,status:"UNAVAILABLE" as const,reason:String(e),data:null,decision_eligible:false as const,intraday_eligible:false as const,production_eligible:false as const};}
}

