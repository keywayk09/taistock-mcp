import { normalizeSnapshotDate } from "./market-snapshot-date.ts";
import { loadMisBatchesWithRecovery, MIS_FIRST_TIMEOUT_MS, MIS_RETRY_TIMEOUT_MS, MIS_SPLIT_TIMEOUT_MS } from "./mis-batch-recovery.ts";
import { resolveMisPriceIdentity, isOrdinaryStock } from "./mis-price-identity.ts";
import type { MarketSnapshot, StableSnapshotRow } from "../../../../src/v6/stable-market-tools.ts";
import {isMisEmptyPlaceholder} from "./mis-row-identity-recovery.ts";

import {loadIsinRelay,loadOfficialIsin,ISIN_MINIMUM,ISIN_COMPLETENESS,validateCompactRows,boundedBody,ordinary,type IsinMarket,type IsinCompany,type IsinRoster} from "./official-isin-roster.ts";
export {parseOfficialIsin,loadOfficialIsin,createIsinRelayEnvelope,parseIsinRelayEnvelope,loadIsinRelay,ISIN_ROOT,ISIN_MINIMUM,ISIN_MAX_BYTES,ISIN_COMPLETENESS,ISIN_RELAY_ROOT,ISIN_RELAY_SCHEMA} from "./official-isin-roster.ts";
export type {IsinMarket,IsinCompany,IsinRoster} from "./official-isin-roster.ts";
// Candidate live evidence: 8/9 100-symbol batches timed out under 5s.
// Reduce concurrency without increasing request count or retry budget.
export const ISIN_MIS_CONCURRENCY=2;
export const ISIN_MIS_FIRST_TIMEOUT_MS=8_000;
export const ISIN_MIS_RETRY_TIMEOUT_MS=8_000;
export const ISIN_MIS_SPLIT_TIMEOUT_MS=6_000;
function candidateMisTimeout(timeout:number){
  if(timeout===MIS_FIRST_TIMEOUT_MS)return ISIN_MIS_FIRST_TIMEOUT_MS;
  if(timeout===MIS_RETRY_TIMEOUT_MS)return ISIN_MIS_RETRY_TIMEOUT_MS;
  if(timeout===MIS_SPLIT_TIMEOUT_MS)return ISIN_MIS_SPLIT_TIMEOUT_MS;
  throw Error("ISIN_MIS_UNKNOWN_PHASE");
}
// Only reuse previously validated identity metadata; never cache quotes.
// Fixed age from last successful validation, not from a failed refresh.
export const ISIN_ROSTER_FRESH_MS=5*60_000;
export const ISIN_ROSTER_RECOVERY_MAX_MS=30*60_000;
export const ISIN_ROSTER_RECOVERY_COOLDOWN_MS=30_000;
function rosterTransportFailure(error:unknown,relay=false){
  if(error instanceof Error&&["AbortError","TimeoutError","TypeError"].includes(error.name))return true;
  const message=error instanceof Error?error.message:String(error);
  return /^(?:ISIN|ISIN_RELAY)_HTTP_(?:429|5\d\d)$/.test(message)||(relay&&/^(?:ISIN_RELAY_HTTP_)?404$/.test(message));
}
export function createIsinRosterLoader(relay=loadIsinRelay,direct=loadOfficialIsin,now=Date.now){
  type Cached={date:string;at:number;roster:IsinRoster;retryAt:number;error?:string};
  const cache=new Map<IsinMarket,Cached>();
  const active=new Map<IsinMarket,{date:string;promise:Promise<IsinRoster>}>();
  const sameDay=(date:string)=>new Date(now()+8*3600000).toISOString().slice(0,10)===date;
  const clone=(r:IsinRoster)=>({...r,rows:r.rows.map(x=>({...x}))});
  const output=(c:Cached,status:NonNullable<IsinRoster["cache_status"]>):IsinRoster=>({...clone(c.roster),cache_status:status,cache_age_ms:now()-c.at,...(c.error?{refresh_error:c.error}:{})});
  return async(market:IsinMarket,date:string):Promise<IsinRoster>=>{
    if(!sameDay(date))throw Error("ISIN_REQUEST_DATE");
    const old=cache.get(market);
    if(old&&old.date!==date)cache.delete(market);
    const eligible=old?.date===date&&now()>=old.at&&now()-old.at<=ISIN_ROSTER_RECOVERY_MAX_MS?old:undefined;
    if(eligible&&now()-eligible.at<ISIN_ROSTER_FRESH_MS)return output(eligible,"REUSED");
    if(eligible&&eligible.error&&now()<eligible.retryAt)return output(eligible,"RECOVERY_COOLDOWN");
    const inFlight=active.get(market);if(inFlight?.date===date)return clone(await inFlight.promise);
    const promise=(async()=>{
      let roster:IsinRoster;let relayError:unknown;
      try{roster=await relay(market,date);}catch(error){
        relayError=error;
        try{roster=await direct(market,date);}catch(originError){
          const message="ISIN_RELAY:"+String(relayError)+"; ISIN_ORIGIN:"+String(originError);
          if(eligible&&sameDay(date)&&now()>=eligible.at&&now()-eligible.at<=ISIN_ROSTER_RECOVERY_MAX_MS&&rosterTransportFailure(relayError,true)&&rosterTransportFailure(originError)){
            eligible.error=message;eligible.retryAt=now()+ISIN_ROSTER_RECOVERY_COOLDOWN_MS;
            return output(eligible,"RECOVERY");
          }
          // Integrity or semantic failure invalidates the former reusable copy.
          if(cache.get(market)===old)cache.delete(market);
          throw Error(message);
        }
      }
      try{
        if(roster.market!==market||roster.publication_date!==date||!sameDay(date)||!["OFFICIAL_HTML","VERIFIED_RELAY"].includes(roster.source??""))throw Error("ISIN_ROSTER_CONTRACT");
        validateCompactRows(roster.rows,market,date,ISIN_MINIMUM[market]);
      }catch(error){if(cache.get(market)===old)cache.delete(market);throw error;}
      const value:Cached={date,at:now(),roster:clone(roster),retryAt:0};
      cache.set(market,value);return output(value,"FRESH");
    })();
    active.set(market,{date,promise});
    try{return clone(await promise);}finally{if(active.get(market)?.promise===promise)active.delete(market);}
  };
}
export const loadSharedOfficialIsin=createIsinRosterLoader();

type Raw=Record<string,unknown>;
type MisCompany=Pick<IsinCompany,"symbol"|"name"|"sector">;
type ListedMasterRoster={market:"tse";publication_date:string;rows:MisCompany[];source:"TWSE_DATED_COMPANY_JSON"};
type MisRoster=IsinRoster|ListedMasterRoster;
export const TWSE_DATED_COMPANY_JSON="https://openapi.twse.com.tw/v1/opendata/t187ap03_L";
// This is an independent official company master, not an ISIN publication.
// A stale or undated response is not eligible, even if every MIS quote is current.
export function parseDatedListedCompanyMaster(value:unknown,date:string,minimum:number=ISIN_MINIMUM.tse):ListedMasterRoster{
  if(normalizeSnapshotDate(date)!==date||!Array.isArray(value)||!value.length||value.length>1500)throw Error("LISTED_MASTER_SCHEMA");
  const rows=new Map<string,MisCompany>(),dates=new Set<string>();
  for(const raw of value){
    if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("LISTED_MASTER_ROW");
    const day=normalizeSnapshotDate(raw["出表日期"]);
    if(!day)throw Error("LISTED_MASTER_PUBLICATION_DATE_UNVERIFIED");
    dates.add(day);
    const symbol=String(raw["公司代號"]??"").trim(),name=String(raw["公司簡稱"]??"").trim();
    if(!symbol||!name)throw Error("LISTED_MASTER_IDENTITY");
    if(!ordinary(symbol,name))continue;
    const listed=normalizeSnapshotDate(raw["上市日期"]);
    if(!listed||listed>date)throw Error("LISTED_MASTER_LISTING_DATE:"+symbol);
    if(rows.has(symbol))throw Error("LISTED_MASTER_DUPLICATE:"+symbol);
    rows.set(symbol,{symbol,name,sector:String(raw["產業別"]??"").trim()});
  }
  if(dates.size!==1||!dates.has(date))throw Error("LISTED_MASTER_PUBLICATION_DATE:"+[...dates].sort().join(","));
  if(rows.size<minimum)throw Error("LISTED_MASTER_COVERAGE:"+rows.size+"/"+minimum);
  return {market:"tse",publication_date:date,source:"TWSE_DATED_COMPANY_JSON",rows:[...rows.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol))};
}
export async function loadDatedListedCompanyMaster(date:string,fetcher:typeof fetch=fetch):Promise<ListedMasterRoster>{
  const res=await fetcher(TWSE_DATED_COMPANY_JSON,{redirect:"manual",signal:AbortSignal.timeout(8_000),headers:{Accept:"application/json","User-Agent":"taistock-mcp-stable-market/1.0"}});
  if(!res.ok)throw Error("LISTED_MASTER_HTTP_"+res.status);
  return parseDatedListedCompanyMaster(JSON.parse(new TextDecoder().decode(await boundedBody(res,4_000_000))),date);
}

export function strictMisTrade(raw:Raw){
  const price=resolveMisPriceIdentity(raw);
  return price.price_status==="TRADE_VERIFIED"&&price.previous_close!==null?price:null;
}
export function inspectIsinMisRows(raw:Raw[],roster:MisRoster,quoteDate=roster.publication_date){
  if(normalizeSnapshotDate(quoteDate)!==quoteDate)throw Error("ISIN_QUOTE_DATE");
  const meta=new Map(roster.rows.map(x=>[x.symbol,x]));const grouped=new Map<string,Raw[]>();const errors:string[]=[];
  for(const row of raw){
    if(isMisEmptyPlaceholder(row))continue;
    const symbol=String(row.c??"");
    if(!meta.has(symbol)){errors.push("MIS_UNREQUESTED:"+symbol);continue;}
    const list=grouped.get(symbol)??[];list.push(row);grouped.set(symbol,list);
  }
  const rows:{raw:Raw;meta:MisCompany}[]=[];
  for(const [symbol,list] of grouped){
    if(list.length!==1){errors.push("MIS_DUPLICATE:"+symbol);continue;}
    const row=list[0];
    if(row.ex!==roster.market||normalizeSnapshotDate(row.d)!==quoteDate){errors.push("MIS_IDENTITY_OR_DATE:"+symbol);continue;}
    rows.push({raw:row,meta:meta.get(symbol)!});
  }
  const ratio=rows.length/roster.rows.length;
  if(ratio<ISIN_COMPLETENESS)errors.push("MIS_IDENTITY_COVERAGE:"+rows.length+"/"+roster.rows.length);
  return {rows,errors,ratio};
}
export async function fetchOfficialMis(market:IsinMarket,codes:string[],timeoutMs:number,fetcher:typeof fetch=fetch):Promise<Raw[]>{
  if(!codes.length||codes.length>100||codes.some(x=>!/^[1-9]\d{3}$/.test(x))||new Set(codes).size!==codes.length)throw Error("MIS_REQUEST_IDENTITY");
  const url=new URL("https://mis.twse.com.tw/stock/api/getStockInfo.jsp");
  url.searchParams.set("ex_ch",codes.map(c=>market+"_"+c+".tw").join("|"));url.searchParams.set("json","1");url.searchParams.set("delay","0");url.searchParams.set("_",String(Date.now()));
  const res=await fetcher(url.toString(),{redirect:"manual",signal:AbortSignal.timeout(timeoutMs),headers:{Accept:"application/json",Referer:"https://mis.twse.com.tw/stock/index.jsp","User-Agent":"taistock-mcp-stable-market/1.0"}});
  if(!res.ok)throw Error("TWSE MIS OTC HTTP "+res.status+": "+market);
  const body=JSON.parse(new TextDecoder().decode(await boundedBody(res,2_000_000))) as {rtcode?:unknown;msgArray?:unknown};
  if(String(body.rtcode??"")!=="0000"||!Array.isArray(body.msgArray)||body.msgArray.some(x=>!x||typeof x!=="object"||Array.isArray(x)))throw Error("MIS_RESPONSE_SCHEMA");
  const rows=body.msgArray as Raw[];
  if(rows.some(x=>!isMisEmptyPlaceholder(x)&&!codes.includes(String(x.c??""))))throw Error("MIS_BATCH_UNREQUESTED");
  return rows;
}
export async function loadIsinMisRows(roster:MisRoster,load=(market:IsinMarket,codes:string[],timeout:number)=>fetchOfficialMis(market,codes,timeout),quoteDate=roster.publication_date){
  if(normalizeSnapshotDate(quoteDate)!==quoteDate)throw Error("ISIN_QUOTE_DATE");
  const batches:string[][]=[];for(let i=0;i<roster.rows.length;i+=100)batches.push(roster.rows.slice(i,i+100).map(x=>x.symbol));
  if(batches.length>15)throw Error("ISIN_MIS_REQUEST_BUDGET");
  const out=await loadMisBatchesWithRecovery<Raw>(batches,ISIN_MIS_CONCURRENCY,async(codes,timeout)=>{
    const rows=await load(roster.market,codes,candidateMisTimeout(timeout));
    if(rows.some(x=>!isMisEmptyPlaceholder(x)&&!codes.includes(String(x.c??""))))throw Error("MIS_BATCH_UNREQUESTED");
    return rows;
  });
  const raw=[...out.partialRows];const errors:string[]=[];
  out.results.forEach((r,i)=>{if(r.status==="fulfilled")raw.push(...r.value);else errors.push("MIS_BATCH_"+(i+1)+":"+String(r.reason));});
  const quality=inspectIsinMisRows(raw,roster,quoteDate);
  return {rows:quality.rows,errors:[...errors,...quality.errors],recovered:out.recovered,raw_count:raw.length,roster_count:roster.rows.length,publication_date:roster.publication_date,quote_date:quoteDate};
}

export type IsinMisResult=Awaited<ReturnType<typeof loadIsinMisRows>>;
export function buildIsinMisSnapshot(roster:MisRoster,result:IsinMisResult,quoteDate=result.quote_date??roster.publication_date):MarketSnapshot{
  if(normalizeSnapshotDate(quoteDate)!==quoteDate)throw Error("ISIN_QUOTE_DATE");
  const market=roster.market==="tse"?"TWSE":"TPEx";
  const provider=roster.source==="TWSE_DATED_COMPANY_JSON"?"TWSE_DATED_COMPANY_JSON_MIS_TSE":roster.market==="tse"?"TWSE_ISIN_MIS_TSE":"TWSE_ISIN_MIS_OTC";
  const rows:StableSnapshotRow[]=[];
  const errors=[...result.errors];
  const meta=new Map(roster.rows.map(x=>[x.symbol,x]));
  const seen=new Set<string>();
  if(result.roster_count!==roster.rows.length||result.publication_date!==roster.publication_date||(result.quote_date!=null&&result.quote_date!==quoteDate))errors.push("ISIN_RESULT_IDENTITY");
  for(const item of result.rows){
    const symbol=String(item.raw.c??"");
    const company=meta.get(symbol);
    if(!company||seen.has(symbol)||item.raw.ex!==roster.market||normalizeSnapshotDate(item.raw.d)!==quoteDate){errors.push("ISIN_SNAPSHOT_IDENTITY:"+symbol);continue;}
    seen.add(symbol);
    const name=String(item.raw.n??item.raw.nf??company.name).trim();
    if(!isOrdinaryStock(symbol,name)){errors.push("ISIN_SNAPSHOT_NAME:"+symbol);continue;}
    const price=resolveMisPriceIdentity(item.raw);
    // Retain the explicit unknown-price/known-volume status from PR281.
    // Never synthesize last trade from previous close, pz, or an order book.
    if(price.close===null&&price.trade_volume===null)continue;
    rows.push({market,symbol,name,sector:company.sector,...price,
      last_updated:[item.raw.d,item.raw.t].filter(Boolean).join(" "),
      source:(roster.source==="TWSE_DATED_COMPANY_JSON"?"TWSE exact-date listed company JSON":"TWSE exact-date ISIN "+(roster.source??"OFFICIAL_HTML"))+" roster + TWSE MIS "+roster.market+" quotes"});
  }
  const expected=roster.rows.length;
  if(!expected||rows.length/expected<ISIN_COMPLETENESS)errors.push("ISIN_NORMALIZED_COVERAGE:"+rows.length+"/"+expected);
  return {market,provider:rows.length?provider:"UNAVAILABLE",rows,raw_count:result.raw_count,normalized_count:rows.length,
    expected_roster_count:expected,errors,fallback_errors:result.recovered};
}
export async function loadOfficialIsinSnapshot(market:IsinMarket,date:string,
  rosterLoader=loadSharedOfficialIsin,quoteLoader=loadIsinMisRows,listedLoader=loadDatedListedCompanyMaster,quoteDate=date):Promise<MarketSnapshot>{
  if(normalizeSnapshotDate(date)!==date||normalizeSnapshotDate(quoteDate)!==quoteDate)throw Error("ISIN_REQUEST_DATE");
  let roster:MisRoster;
  const diagnostics:string[]=[];
  try{roster=await rosterLoader(market,date);}
  catch(error){
    if(market!=="tse")throw error;
    diagnostics.push("ISIN_LISTED_ROSTER:"+String(error));
    // Only one MIS census. Recover the independent roster BEFORE requesting any quotes.
    try{roster=await listedLoader(date);}
    catch(failure){throw Error(diagnostics.join("; ")+"; DATED_LISTED_MASTER:"+String(failure));}
  }
  if(roster.market!==market||roster.publication_date!==date||roster.rows.length<ISIN_MINIMUM[market])throw Error("ISIN_ROSTER_CONTRACT");
  if("cache_status" in roster&&roster.cache_status&&roster.cache_status!=="FRESH"){
    diagnostics.push("ISIN_METADATA_"+roster.cache_status+":"+roster.cache_age_ms+"ms");
    if(roster.refresh_error)diagnostics.push(roster.refresh_error);
  }
  const result=buildIsinMisSnapshot(roster,await quoteLoader(roster,undefined,quoteDate),quoteDate);
  return {...result,fallback_errors:[...(result.fallback_errors??[]),...diagnostics]};
}
export async function selectListedIsinFallback(primary:MarketSnapshot,date:string,load:()=>Promise<MarketSnapshot>):Promise<MarketSnapshot>{
  if(!primary.errors.length&&primary.rows.length&&primary.rows.every(r=>normalizeSnapshotDate(r.last_updated)===date))return primary;
  try{
    const next=await load();
    if(next.market==="TWSE"&&next.errors.length===0&&next.expected_roster_count!==undefined&&next.normalized_count/next.expected_roster_count>=ISIN_COMPLETENESS&&next.rows.every(r=>normalizeSnapshotDate(r.last_updated)===date)){
      return {...next,fallback_errors:[...(next.fallback_errors??[]),...(primary.errors??[]),"TWSE_DAILY_NOT_CURRENT"]};
    }
    return {...primary,fallback_errors:[...(primary.fallback_errors??[]),...next.errors,"TWSE_ISIN_FALLBACK_INELIGIBLE"]};
  }catch(e){return {...primary,fallback_errors:[...(primary.fallback_errors??[]),"TWSE_ISIN_FALLBACK:"+(e instanceof Error?e.message:String(e))]};}
}

