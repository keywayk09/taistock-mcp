import {normalizeSnapshotDate,taipeiSnapshotDate} from "./market-snapshot-date.ts";
import {parseCsv} from "./tpex-trade-status.ts";

export const TPEX_OFFICIAL_CLOSE_URL="https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php?l=zh-tw&o=data&se=EW";
const MAX_BYTES=4_000_000;
const clean=(s:string)=>s.replace(/[\uFEFF\s]/g,"");
const aliases=[["資料日期","日期"],["代號","證券代號"],["名稱","證券名稱"],["收盤","收盤價"],["開盤","開盤價"],["最高","最高價"],["最低","最低價"],["成交股數"],["成交金額"],["成交筆數"]];
const absent=(s:string)=>s===""||/^-{1,4}$/.test(s);
function num(s:string){
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))return null;
  const v=Number(s.replace(/,/g,""));return Number.isFinite(v)?v:null;
}
export function isTpexCloseWindow(date:string,now=Date.now()){
  const clock=new Date(now+8*3600000);
  return date===taipeiSnapshotDate(now)&&clock.getUTCDay()>0&&clock.getUTCDay()<6&&clock.getUTCHours()>=14;
}
type CloseEvidenceRow={symbol:string;name:string;date:string;close:number|null;open:number|null;high:number|null;low:number|null;trade_volume:number;trade_value:number;trade_count:number;status:"CLOSE_VERIFIED"|"NO_TRADE"};
/** Daily close evidence only. A valid daily row must never imply a live trade. */
export function parseTpexOfficialClose(csv:string,date:string,requested:readonly string[]){
  if(normalizeSnapshotDate(date)!==date)throw Error("TPEX_CLOSE_EXPECTED_DATE");
  const roster=new Set(requested);
  if(!roster.size||roster.size!==requested.length||requested.some(c=>! /^[1-9]\d{3}$/.test(c)))throw Error("TPEX_CLOSE_ROSTER");
  const table=parseCsv(csv.replace(/^\uFEFF/,""));
  const headers=table.slice(0,20).map((r,i)=>({i,fields:r.map(clean)})).filter(h=>aliases.every(a=>h.fields.filter(f=>a.includes(f)).length===1));
  if(headers.length!==1)throw Error("TPEX_CLOSE_HEADER");
  const {i,fields}=headers[0],indices=aliases.map(a=>fields.findIndex(f=>a.includes(f)));
  const seen=new Set<string>(),rows:CloseEvidenceRow[]=[],invalid:string[]=[];
  const unpriced_evidence:Record<string,{close:string;open:string;high:string;low:string;shares:string;value:string;trades:string}>={};
  for(const r of table.slice(i+1)){
    if(r.every(x=>!clean(x)))continue;
    if(r.length<=Math.max(...indices))throw Error("TPEX_CLOSE_ROW");
    const [d,symbol,name,z,o,h,l,v,a,t]=indices.map(j=>clean(r[j]));
    if(normalizeSnapshotDate(d)!==date)throw Error("TPEX_CLOSE_DATE");
    if(!/^[0-9A-Z]{4,12}$/.test(symbol)||!name||seen.has(symbol))throw Error("TPEX_CLOSE_IDENTITY:"+symbol);
    seen.add(symbol);
    if(!roster.has(symbol))continue;
    const [close,open,high,low,volume,value,trades]=[z,o,h,l,v,a,t].map(num);
    if(close!==null&&open!==null&&high!==null&&low!==null&&volume!==null&&value!==null&&trades!==null&&
      low>0&&low<=Math.min(close,open)&&Math.max(close,open)<=high&&Number.isSafeInteger(volume)&&volume>0&&Number.isSafeInteger(trades)&&trades>0&&Number.isSafeInteger(value)&&value>0){
      rows.push({symbol,name,date,close,open,high,low,trade_volume:volume,trade_value:value,trade_count:trades,status:"CLOSE_VERIFIED"});
    }else{
      unpriced_evidence[symbol]={close:z,open:o,high:h,low:l,shares:v,value:a,trades:t};
      if(volume===0&&value===0&&trades===0&&[z,o,h,l].every(absent)){
        rows.push({symbol,name,date,close:null,open:null,high:null,low:null,trade_volume:0,trade_value:0,trade_count:0,status:"NO_TRADE"});
      }else invalid.push(symbol);
    }
  }
  if(!seen.size)throw Error("TPEX_CLOSE_EMPTY");
  const verified_close=rows.filter(r=>r.status==="CLOSE_VERIFIED").length;
  const explicit_no_trade=rows.filter(r=>r.status==="NO_TRADE").map(r=>r.symbol);
  const classified_of_requested=rows.length/requested.length;
  return {source:TPEX_OFFICIAL_CLOSE_URL,scope:"AFTER_CLOSE_ONLY" as const,date,header:fields,source_rows:seen.size,requested:requested.length,rows,verified_close,explicit_no_trade,missing:requested.filter(c=>!seen.has(c)),invalid,unpriced_evidence,classified_of_requested,after_close_candidate_eligible:classified_of_requested>=0.98,intraday_eligible:false as const,decision_eligible:false as const};
}
export function decodeTpexOfficialClose(bytes:Uint8Array){
  if(bytes.byteLength>MAX_BYTES)throw Error("TPEX_CLOSE_BODY_LIMIT");
  try{return new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(bytes);}
  catch{return new TextDecoder("big5",{fatal:true,ignoreBOM:false}).decode(bytes);}
}
export async function loadTpexOfficialClose(date:string,requested:readonly string[],fetcher:typeof fetch=fetch,now=Date.now()){
  if(!isTpexCloseWindow(date,now))throw Error("TPEX_CLOSE_WINDOW");
  const r=await fetcher(TPEX_OFFICIAL_CLOSE_URL,{redirect:"manual",signal:AbortSignal.timeout(10_000),headers:{Accept:"text/csv,*/*","User-Agent":"taistock-mcp-stable-market/1.0"}});
  if(!r.ok)throw Error("TPEX_CLOSE_HTTP_"+r.status);
  if(!r.body)throw Error("TPEX_CLOSE_BODY");
  const reader=r.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BYTES)throw Error("TPEX_CLOSE_BODY_LIMIT");chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return parseTpexOfficialClose(decodeTpexOfficialClose(bytes),date,requested);
}
