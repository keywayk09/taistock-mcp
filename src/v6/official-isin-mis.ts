import { normalizeSnapshotDate } from "./market-snapshot-date.ts";
import { loadMisBatchesWithRecovery, MIS_FIRST_TIMEOUT_MS, MIS_RETRY_TIMEOUT_MS, MIS_SPLIT_TIMEOUT_MS } from "./mis-batch-recovery.ts";
import { resolveMisPriceIdentity, isOrdinaryStock } from "./mis-price-identity.ts";
import type { MarketSnapshot, StableSnapshotRow } from "./stable-market-tools.ts";
import {isMisEmptyPlaceholder} from "./mis-row-identity-recovery.ts";

export type IsinMarket = "tse"|"otc";
export type IsinCompany = {symbol:string;name:string;sector:string;isin:string;listing_date:string;market_label:string;cfi:string};
export type IsinRoster = {market:IsinMarket;publication_date:string;rows:IsinCompany[];source?:"OFFICIAL_HTML"|"VERIFIED_RELAY";cache_status?:"FRESH"|"REUSED"|"RECOVERY"|"RECOVERY_COOLDOWN";cache_age_ms?:number;refresh_error?:string};
export const ISIN_ROOT="https://isin.twse.com.tw/isin/C_public.jsp?strMode=";
export const ISIN_MINIMUM={tse:1065,otc:881} as const;
export const ISIN_MAX_BYTES=12_000_000;
export const ISIN_COMPLETENESS=0.98;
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
const labels={tse:new Set(["上市","上市臺灣創新板","創新板","上市創新板","創新板上市","上市(創新板)","上市（創新板）"]),otc:new Set(["上櫃"])};
function cell(v:string){
  return v.replace(/<[^>]*>/g," ").replace(/&nbsp;|&#160;|&#xA0;/gi," ").replace(/&amp;/g,"&").replace(/\s+/g," ").trim();
}
const ordinary=(code:string,name:string)=>/^[1-9]\d{3}$/.test(code)&&!!name&&!/(ETF|ETN|指數|債券|債|權證|正2|反1|槓桿|特別股)/i.test(name);
export function parseOfficialIsin(html:string,market:IsinMarket,date:string,minimum:number=ISIN_MINIMUM[market]):IsinRoster{
  if(!html||html.length>ISIN_MAX_BYTES)throw Error("ISIN_BODY_LIMIT");
  const dates=new Set([...cell(html).matchAll(/(?:最近更新日期|更新日期)\s*[:：]?\s*(\d{4}\/\d{1,2}\/\d{1,2})/g)].map(x=>{
    const [y,m,d]=x[1].split("/");return y+"-"+m.padStart(2,"0")+"-"+d.padStart(2,"0");
  }));
  if(dates.size!==1||!dates.has(date)||normalizeSnapshotDate(date)!==date)throw Error("ISIN_PUBLICATION_DATE");
  const rows=new Map<string,IsinCompany>(),isins=new Set<string>();
  const wrong=new Set<string>();
  for(const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)){
    const cells=[...tr[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi)].map(x=>cell(x[1]));
    if(cells.length<6)continue;
    const match=cells[0].match(/^([1-9]\d{3})\s+(.+)$/);
    if(!match||!/^ES[A-Z0-9]{4}$/.test(cells[5])||!ordinary(match[1],match[2]))continue;
    if(!labels[market].has(cells[3])){wrong.add(cells[3]);continue;}
    const listed=normalizeSnapshotDate(cells[2]);
    if(!listed)throw Error("ISIN_LISTING_DATE");
    if(listed>date)continue;
    const [symbol,name]=[match[1],match[2]];
    const isin=cells[1];
    if(!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin))throw Error("ISIN_IDENTITY");
    if(rows.has(symbol)||isins.has(isin))throw Error("ISIN_DUPLICATE");
    isins.add(isin);rows.set(symbol,{symbol,name,sector:cells[4],isin,listing_date:listed,market_label:cells[3],cfi:cells[5]});
  }
  // An unrecognized market label is not silently excluded from the denominator.
  if(wrong.size)throw Error("ISIN_MARKET_LABEL:"+[...wrong].join(","));
  if(rows.size<minimum)throw Error("ISIN_COVERAGE:"+rows.size+"/"+minimum);
  return {market,publication_date:date,rows:[...rows.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol)),source:"OFFICIAL_HTML"};
}
async function boundedBody(res:Response,limit:number){
  if(!res.ok)throw Error("ISIN_HTTP_"+res.status);
  if(!res.body)throw Error("ISIN_EMPTY_BODY");
  const reader=res.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw Error("ISIN_BODY_LIMIT");chunks.push(value);}
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const out=new Uint8Array(size);let offset=0;for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.byteLength;}return out;
}
export async function loadOfficialIsin(market:IsinMarket,date:string,fetcher:typeof fetch=fetch,timeoutMs=18_000):Promise<IsinRoster>{
  const res=await fetcher(ISIN_ROOT+(market==="tse"?"2":"4"),{redirect:"manual",signal:AbortSignal.timeout(timeoutMs),headers:{Accept:"text/html","Accept-Language":"zh-TW,zh;q=0.9","User-Agent":"taistock-mcp-stable-market/1.0"}});
  const bytes=await boundedBody(res,ISIN_MAX_BYTES);
  let html:string;
  // Match the existing Worker charset transport: one body, bounded decoding, no second fetch.
  html=new TextDecoder("utf-8").decode(bytes);
  if(html.includes("\uFFFD"))html=new TextDecoder("big5").decode(bytes);
  if(html.includes("\uFFFD"))throw Error("ISIN_ENCODING_UNVERIFIED");
  return parseOfficialIsin(html,market,date);
}

export const ISIN_RELAY_ROOT="https://raw.githubusercontent.com/keywayk09/taistock-mcp/market-data-relay/data/market-data/tpex-relay";
export const ISIN_RELAY_SCHEMA="TWSE_ISIN_ROSTER_RELAY_V1";
const endpointFor=(market:IsinMarket)=>ISIN_ROOT+(market==="tse"?"2":"4");
const sha256=async(payload:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(payload)))).map(x=>x.toString(16).padStart(2,"0")).join("");
function validateCompactRows(value:unknown,market:IsinMarket,date:string,minimum:number):IsinCompany[]{
  if(!Array.isArray(value)||value.length<minimum||value.length>1500)throw Error("ISIN_RELAY_COVERAGE");
  const ids=new Set<string>(),isins=new Set<string>();
  for(const row of value){
    if(!row||typeof row!=="object"||typeof row.symbol!=="string"||typeof row.name!=="string"||typeof row.sector!=="string"||typeof row.isin!=="string"||typeof row.listing_date!=="string"||typeof row.market_label!=="string"||typeof row.cfi!=="string")throw Error("ISIN_RELAY_ROW");
    if(!ordinary(row.symbol,row.name)||!labels[market].has(row.market_label)||!/^ES[A-Z0-9]{4}$/.test(row.cfi)||!normalizeSnapshotDate(row.listing_date)||row.listing_date>date||!(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/).test(row.isin))throw Error("ISIN_RELAY_ROW_IDENTITY");
    if(ids.has(row.symbol)||isins.has(row.isin))throw Error("ISIN_RELAY_DUPLICATE");
    ids.add(row.symbol);isins.add(row.isin);
  }
  return value as IsinCompany[];
}
export async function createIsinRelayEnvelope(roster:IsinRoster,minimum:number=ISIN_MINIMUM[roster.market],now=Date.now()){
  if(roster.source!=="OFFICIAL_HTML"||normalizeSnapshotDate(roster.publication_date)!==roster.publication_date||new Date(now+8*3600000).toISOString().slice(0,10)!==roster.publication_date)throw Error("ISIN_RELAY_PUBLICATION_DATE");
  const rows=validateCompactRows(roster.rows,roster.market,roster.publication_date,minimum);
  const payload=JSON.stringify(rows);
  return {schema:ISIN_RELAY_SCHEMA,source_owner:"TWSE",market:roster.market,publication_date:roster.publication_date,endpoint:endpointFor(roster.market),captured_at_utc:new Date(now).toISOString(),row_count:rows.length,payload,sha256:await sha256(payload)};
}
export async function parseIsinRelayEnvelope(value:unknown,market:IsinMarket,date:string,minimum:number=ISIN_MINIMUM[market],now=Date.now()):Promise<IsinRoster>{
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("ISIN_RELAY_SCHEMA");
  const b=value as Record<string,unknown>;
  if(b.schema!==ISIN_RELAY_SCHEMA||b.source_owner!=="TWSE"||b.market!==market||b.publication_date!==date||b.endpoint!==endpointFor(market))throw Error("ISIN_RELAY_IDENTITY");
  const stamp=Date.parse(String(b.captured_at_utc??""));
  if(!Number.isFinite(stamp)||stamp>now||new Date(stamp+8*3600000).toISOString().slice(0,10)!==date||new Date(now+8*3600000).toISOString().slice(0,10)!==date)throw Error("ISIN_RELAY_CAPTURE_DATE");
  if(typeof b.payload!=="string"||b.payload.length>1_000_000||typeof b.sha256!=="string"||!/^[0-9a-f]{64}$/.test(b.sha256)||await sha256(b.payload)!==b.sha256)throw Error("ISIN_RELAY_SHA");
  const rows=validateCompactRows(JSON.parse(b.payload),market,date,minimum);
  if(b.row_count!==rows.length)throw Error("ISIN_RELAY_COUNT");
  return {market,publication_date:date,rows,source:"VERIFIED_RELAY"};
}
export async function loadIsinRelay(market:IsinMarket,date:string,fetcher:typeof fetch=fetch){
  const res=await fetcher(ISIN_RELAY_ROOT+"/"+date+"/isin-"+market+"-v1.json",{redirect:"manual",signal:AbortSignal.timeout(3_000),headers:{Accept:"application/json"}});
  if(!res.ok)throw Error("ISIN_RELAY_HTTP_"+res.status);
  const raw=JSON.parse(new TextDecoder().decode(await boundedBody(res,1_500_000)));
  return parseIsinRelayEnvelope(raw,market,date);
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
export function inspectIsinMisRows(raw:Raw[],roster:MisRoster){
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
    if(row.ex!==roster.market||normalizeSnapshotDate(row.d)!==roster.publication_date){errors.push("MIS_IDENTITY_OR_DATE:"+symbol);continue;}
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
export async function loadIsinMisRows(roster:MisRoster,load=(market:IsinMarket,codes:string[],timeout:number)=>fetchOfficialMis(market,codes,timeout)){
  const batches:string[][]=[];for(let i=0;i<roster.rows.length;i+=100)batches.push(roster.rows.slice(i,i+100).map(x=>x.symbol));
  if(batches.length>15)throw Error("ISIN_MIS_REQUEST_BUDGET");
  const out=await loadMisBatchesWithRecovery<Raw>(batches,ISIN_MIS_CONCURRENCY,async(codes,timeout)=>{
    const rows=await load(roster.market,codes,candidateMisTimeout(timeout));
    if(rows.some(x=>!isMisEmptyPlaceholder(x)&&!codes.includes(String(x.c??""))))throw Error("MIS_BATCH_UNREQUESTED");
    return rows;
  });
  const raw=[...out.partialRows];const errors:string[]=[];
  out.results.forEach((r,i)=>{if(r.status==="fulfilled")raw.push(...r.value);else errors.push("MIS_BATCH_"+(i+1)+":"+String(r.reason));});
  const quality=inspectIsinMisRows(raw,roster);
  return {rows:quality.rows,errors:[...errors,...quality.errors],recovered:out.recovered,raw_count:raw.length,roster_count:roster.rows.length,publication_date:roster.publication_date};
}

export type IsinMisResult=Awaited<ReturnType<typeof loadIsinMisRows>>;
export function buildIsinMisSnapshot(roster:MisRoster,result:IsinMisResult):MarketSnapshot{
  const market=roster.market==="tse"?"TWSE":"TPEx";
  const provider=roster.source==="TWSE_DATED_COMPANY_JSON"?"TWSE_DATED_COMPANY_JSON_MIS_TSE":roster.market==="tse"?"TWSE_ISIN_MIS_TSE":"TWSE_ISIN_MIS_OTC";
  const rows:StableSnapshotRow[]=[];
  const errors=[...result.errors];
  const meta=new Map(roster.rows.map(x=>[x.symbol,x]));
  const seen=new Set<string>();
  if(result.roster_count!==roster.rows.length||result.publication_date!==roster.publication_date)errors.push("ISIN_RESULT_IDENTITY");
  for(const item of result.rows){
    const symbol=String(item.raw.c??"");
    const company=meta.get(symbol);
    if(!company||seen.has(symbol)||item.raw.ex!==roster.market||normalizeSnapshotDate(item.raw.d)!==roster.publication_date){errors.push("ISIN_SNAPSHOT_IDENTITY:"+symbol);continue;}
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
  rosterLoader=loadSharedOfficialIsin,quoteLoader=loadIsinMisRows,listedLoader=loadDatedListedCompanyMaster):Promise<MarketSnapshot>{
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
  const result=buildIsinMisSnapshot(roster,await quoteLoader(roster));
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
