import { normalizeSnapshotDate } from "./market-snapshot-date.ts";

// Extracted unchanged from PR282 C47: public identity metadata only, no quote or trading dependencies.
export type IsinMarket = "tse"|"otc";
export type IsinCompany = {symbol:string;name:string;sector:string;isin:string;listing_date:string;market_label:string;cfi:string};
export type IsinRoster = {market:IsinMarket;publication_date:string;rows:IsinCompany[];source?:"OFFICIAL_HTML"|"VERIFIED_RELAY";cache_status?:"FRESH"|"REUSED"|"RECOVERY"|"RECOVERY_COOLDOWN";cache_age_ms?:number;refresh_error?:string};
export const ISIN_ROOT="https://isin.twse.com.tw/isin/C_public.jsp?strMode=";
export const ISIN_MINIMUM={tse:1065,otc:881} as const;
export const ISIN_MAX_BYTES=12_000_000;
export const ISIN_COMPLETENESS=0.98;
const labels={tse:new Set(["上市","上市臺灣創新板","創新板","上市創新板","創新板上市","上市(創新板)","上市（創新板）"]),otc:new Set(["上櫃"])};
function cell(v:string){
  return v.replace(/<[^>]*>/g," ").replace(/&nbsp;|&#160;|&#xA0;/gi," ").replace(/&amp;/g,"&").replace(/\s+/g," ").trim();
}
export const ordinary=(code:string,name:string)=>/^[1-9]\d{3}$/.test(code)&&!!name&&!/(ETF|ETN|指數|債券|債|權證|正2|反1|槓桿|特別股)/i.test(name);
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
export async function boundedBody(res:Response,limit:number){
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
export function validateCompactRows(value:unknown,market:IsinMarket,date:string,minimum:number):IsinCompany[]{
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
async function parseIsinRelayEnvelopeWithDatePolicy(value:unknown,market:IsinMarket,date:string,minimum:number,now:number,allowPublishedTradingDate:boolean):Promise<IsinRoster>{
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("ISIN_RELAY_SCHEMA");
  const b=value as Record<string,unknown>;
  if(b.schema!==ISIN_RELAY_SCHEMA||b.source_owner!=="TWSE"||b.market!==market||b.publication_date!==date||b.endpoint!==endpointFor(market))throw Error("ISIN_RELAY_IDENTITY");
  const stamp=Date.parse(String(b.captured_at_utc??""));
  const today=new Date(now+8*3600000).toISOString().slice(0,10);
  if(!Number.isFinite(stamp)||stamp>now||new Date(stamp+8*3600000).toISOString().slice(0,10)!==date||
    (allowPublishedTradingDate?date>today:today!==date))throw Error("ISIN_RELAY_CAPTURE_DATE");
  if(typeof b.payload!=="string"||b.payload.length>1_000_000||typeof b.sha256!=="string"||!/^[0-9a-f]{64}$/.test(b.sha256)||await sha256(b.payload)!==b.sha256)throw Error("ISIN_RELAY_SHA");
  const rows=validateCompactRows(JSON.parse(b.payload),market,date,minimum);
  if(b.row_count!==rows.length)throw Error("ISIN_RELAY_COUNT");
  return {market,publication_date:date,rows,source:"VERIFIED_RELAY"};
}
export async function parseIsinRelayEnvelope(value:unknown,market:IsinMarket,date:string,minimum:number=ISIN_MINIMUM[market],now=Date.now()):Promise<IsinRoster>{
  return parseIsinRelayEnvelopeWithDatePolicy(value,market,date,minimum,now,false);
}
// Historical reads are reserved for identity-only health receipts after the
// caller resolves the date through the official TWSE trading calendar.
export async function parseIsinRelayEnvelopeForOfficialTradingDate(value:unknown,market:IsinMarket,date:string,minimum:number=ISIN_MINIMUM[market],now=Date.now()):Promise<IsinRoster>{
  return parseIsinRelayEnvelopeWithDatePolicy(value,market,date,minimum,now,true);
}
export async function loadIsinRelay(market:IsinMarket,date:string,fetcher:typeof fetch=fetch){
  const res=await fetcher(ISIN_RELAY_ROOT+"/"+date+"/isin-"+market+"-v1.json",{redirect:"manual",signal:AbortSignal.timeout(3_000),headers:{Accept:"application/json"}});
  if(!res.ok)throw Error("ISIN_RELAY_HTTP_"+res.status);
  const raw=JSON.parse(new TextDecoder().decode(await boundedBody(res,1_500_000)));
  return parseIsinRelayEnvelope(raw,market,date);
}
export async function loadIsinRelayForOfficialTradingDate(market:IsinMarket,date:string,fetcher:typeof fetch=fetch,now=Date.now()){
  const res=await fetcher(ISIN_RELAY_ROOT+"/"+date+"/isin-"+market+"-v1.json",{redirect:"manual",signal:AbortSignal.timeout(3_000),headers:{Accept:"application/json"}});
  if(!res.ok)throw Error("ISIN_RELAY_HTTP_"+res.status);
  const raw=JSON.parse(new TextDecoder().decode(await boundedBody(res,1_500_000)));
  return parseIsinRelayEnvelopeForOfficialTradingDate(raw,market,date,ISIN_MINIMUM[market],now);
}

