import { normalizeSnapshotDate } from "./market-snapshot-date.ts";
import { loadMisBatchesWithRecovery } from "./mis-batch-recovery.ts";

export type IsinMarket = "tse"|"otc";
export type IsinCompany = {symbol:string;name:string;sector:string;isin:string};
export type IsinRoster = {market:IsinMarket;publication_date:string;rows:IsinCompany[]};
export const ISIN_ROOT="https://isin.twse.com.tw/isin/C_public.jsp?strMode=";
export const ISIN_MINIMUM={tse:1065,otc:881} as const;
export const ISIN_MAX_BYTES=12_000_000;
export const ISIN_COMPLETENESS=0.98;
const labels={tse:new Set(["上市","上市創新板","創新板上市","上市(創新板)","上市（創新板）"]),otc:new Set(["上櫃"])};
function cell(v:string){
  return v.replace(/<[^>]*>/g," ").replace(/&nbsp;|&#160;|&#xA0;/gi," ").replace(/&amp;/g,"&").replace(/\s+/g," ").trim();
}
const ordinary=(code:string,name:string)=>/^[1-9]\d{3}$/.test(code)&&!!name&&!/(ETF|ETN|指數|債券|債|權證|正2|反1|槓桿|特別股)/i.test(name);
export function parseOfficialIsin(html:string,market:IsinMarket,date:string,minimum=ISIN_MINIMUM[market]):IsinRoster{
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
    isins.add(isin);rows.set(symbol,{symbol,name,sector:cells[4],isin});
  }
  // An unrecognized market label is not silently excluded from the denominator.
  if(wrong.size)throw Error("ISIN_MARKET_LABEL:"+[...wrong].join(","));
  if(rows.size<minimum)throw Error("ISIN_COVERAGE:"+rows.size+"/"+minimum);
  return {market,publication_date:date,rows:[...rows.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol))};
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
export async function loadOfficialIsin(market:IsinMarket,date:string,fetcher:typeof fetch=fetch):Promise<IsinRoster>{
  const res=await fetcher(ISIN_ROOT+(market==="tse"?"2":"4"),{redirect:"manual",signal:AbortSignal.timeout(18_000),headers:{Accept:"text/html","Accept-Language":"zh-TW,zh;q=0.9","User-Agent":"taistock-mcp-stable-market/1.0"}});
  const bytes=await boundedBody(res,ISIN_MAX_BYTES);
  let html:string;
  try{html=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{html=new TextDecoder("big5",{fatal:true}).decode(bytes);}
  return parseOfficialIsin(html,market,date);
}
type Raw=Record<string,unknown>;
function number(v:unknown){const s=String(v??"").trim().replace(/,/g,"");if(!/^[+-]?\d+(?:\.\d+)?$/.test(s))return null;const n=Number(s);return Number.isFinite(n)?n:null;}
const positive=(v:unknown)=>{const n=number(v);return n!==null&&n>0?n:null;};
export function strictMisTrade(raw:Raw){
  const z=positive(raw.z),y=positive(raw.y),o=positive(raw.o),h=positive(raw.h),l=positive(raw.l),v=number(raw.v);
  if(z===null||y===null||h===null||l===null||h<l||z<l||z>h||v===null||v<=0||(o!==null&&(o<l||o>h)))return null;
  return {open:o,high:h,low:l,close:z,previous_close:y,change:z-y,change_percent:Math.round((z/y-1)*10000)/100,trade_volume:v*1000,trade_value:z*v*1000,trade_value_basis:"last_x_volume_estimate" as const};
}
export function inspectIsinMisRows(raw:Raw[],roster:IsinRoster){
  const meta=new Map(roster.rows.map(x=>[x.symbol,x]));const grouped=new Map<string,Raw[]>();const errors:string[]=[];
  for(const row of raw){
    const symbol=String(row.c??"");
    if(!meta.has(symbol)){errors.push("MIS_UNREQUESTED:"+symbol);continue;}
    const list=grouped.get(symbol)??[];list.push(row);grouped.set(symbol,list);
  }
  const rows:{raw:Raw;meta:IsinCompany}[]=[];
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
  if(rows.some(x=>!codes.includes(String(x.c??""))))throw Error("MIS_BATCH_UNREQUESTED");
  return rows;
}
export async function loadIsinMisRows(roster:IsinRoster,load=(market:IsinMarket,codes:string[],timeout:number)=>fetchOfficialMis(market,codes,timeout)){
  const batches:string[][]=[];for(let i=0;i<roster.rows.length;i+=100)batches.push(roster.rows.slice(i,i+100).map(x=>x.symbol));
  if(batches.length>15)throw Error("ISIN_MIS_REQUEST_BUDGET");
  const out=await loadMisBatchesWithRecovery<Raw>(batches,3,(codes,timeout)=>load(roster.market,codes,timeout));
  const raw=[...out.partialRows];const errors:string[]=[];
  out.results.forEach((r,i)=>{if(r.status==="fulfilled")raw.push(...r.value);else errors.push("MIS_BATCH_"+(i+1)+":"+String(r.reason));});
  const quality=inspectIsinMisRows(raw,roster);
  return {rows:quality.rows,errors:[...errors,...quality.errors],recovered:out.recovered,raw_count:raw.length,roster_count:roster.rows.length,publication_date:roster.publication_date};
}
