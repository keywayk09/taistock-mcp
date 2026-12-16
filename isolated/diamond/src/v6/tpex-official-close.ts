import {normalizeSnapshotDate,taipeiSnapshotDate} from "./market-snapshot-date.ts";
import {marketPriceCoverage} from "./market-price-coverage.ts";
import {parseCsv} from "./tpex-trade-status.ts";
import type {StableSnapshotRow} from "./stable-market-tools.ts";
import {isOrdinaryStock} from "./mis-price-identity.ts";

export const TPEX_OFFICIAL_CLOSE_URL="https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php?l=zh-tw&o=data&se=EW";
/** TPEx requires the target date as ROC year/month/day; a date-less URL silently returns the latest session. */
export function tpexOfficialCloseUrl(date:string){
  if(normalizeSnapshotDate(date)!==date)throw Error("TPEX_CLOSE_EXPECTED_DATE");
  const [,year,month,day]=date.match(/^(\d{4})-(\d{2})-(\d{2})$/)??[];
  if(!year)throw Error("TPEX_CLOSE_EXPECTED_DATE");
  const url=new URL(TPEX_OFFICIAL_CLOSE_URL);
  url.searchParams.set("d",`${Number(year)-1911}/${month}/${day}`);
  return String(url);
}
export type VerifiedTpexSessionDate={trading_date:string;source:"TWSE official historical holiday schedule";guessed_calendar_day_substitution:false};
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
/**
 * A previous session is eligible only when the official TWSE calendar resolver
 * attests the exact date. Today's session still requires the existing 14:00
 * close gate; future dates, weekends and unverified dates fail closed.
 */
export function isVerifiedTpexCompletedSessionWindow(date:string,now=Date.now(),proof?:VerifiedTpexSessionDate){
  if(!proof||proof.trading_date!==date||proof.source!=="TWSE official historical holiday schedule"||proof.guessed_calendar_day_substitution!==false)return false;
  if(normalizeSnapshotDate(date)!==date)return false;
  const local=new Date(now+8*3600000),today=taipeiSnapshotDate(now);
  const sessionWeekday=new Date(Date.parse(`${date}T00:00:00Z`)).getUTCDay();
  if(sessionWeekday===0||sessionWeekday===6||date>today)return false;
  return date<today||(date===today&&local.getUTCHours()>=14);
}
type CloseEvidenceRow={symbol:string;name:string;date:string;close:number|null;open:number|null;high:number|null;low:number|null;trade_volume:number;trade_value:number;trade_count:number;change:number|null;status:"CLOSE_VERIFIED"|"NO_TRADE"};
/** Daily close evidence only. 成交股數 is kept in shares, without lot conversion.
 * The source is the official "不含定價" daily report; separate broad quote,
 * odd-lot, fixed-price and block-trade feeds are never merged into this result.
 * A valid daily row must never imply a live trade.
 */
export function parseTpexOfficialClose(csv:string,date:string,requested:readonly string[]){
  if(normalizeSnapshotDate(date)!==date)throw Error("TPEX_CLOSE_EXPECTED_DATE");
  const roster=new Set(requested);
  if(!roster.size||roster.size!==requested.length||requested.some(c=>! /^[1-9]\d{3}$/.test(c)))throw Error("TPEX_CLOSE_ROSTER");
  const table=parseCsv(csv.replace(/^\uFEFF/,""));
  const headers=table.slice(0,20).map((r,i)=>({i,fields:r.map(clean)})).filter(h=>aliases.every(a=>h.fields.filter(f=>a.includes(f)).length===1));
  if(headers.length!==1)throw Error("TPEX_CLOSE_HEADER");
  const {i,fields}=headers[0],indices=aliases.map(a=>fields.findIndex(f=>a.includes(f)));
  const changeFields=fields.flatMap((f,j)=>["漲跌","漲跌價差"].includes(f)?[j]:[]);
  if(changeFields.length>1)throw Error("TPEX_CLOSE_CHANGE_HEADER");
  const seen=new Set<string>(),rows:CloseEvidenceRow[]=[],invalid:string[]=[],unexpectedOrdinary:string[]=[];
  const unpriced_evidence:Record<string,{close:string;open:string;high:string;low:string;shares:string;value:string;trades:string}>={};
  for(const r of table.slice(i+1)){
    if(r.every(x=>!clean(x)))continue;
    if(r.length<=Math.max(...indices))throw Error("TPEX_CLOSE_ROW");
    const [d,symbol,name,z,o,h,l,v,a,t]=indices.map(j=>clean(r[j]));
    if(normalizeSnapshotDate(d)!==date)throw Error("TPEX_CLOSE_DATE");
    if(!/^[0-9A-Z]{4,12}$/.test(symbol)||!name||seen.has(symbol))throw Error("TPEX_CLOSE_IDENTITY:"+symbol);
    seen.add(symbol);
    if(!roster.has(symbol)){if(isOrdinaryStock(symbol,name))unexpectedOrdinary.push(symbol);continue;}
    const [close,open,high,low,volume,value,trades]=[z,o,h,l,v,a,t].map(num);
    const rawChange=changeFields.length?clean(r[changeFields[0]]??"").replace(/[－−]/g,"-").replace(/＋/g,"+"):"";
    const magnitude=num(rawChange.replace(/^[+-]/,""));
    const change=magnitude!==null&&/^[+-]?\d/.test(rawChange)?(rawChange.startsWith("-")?-magnitude:magnitude):null;
    if(close!==null&&open!==null&&high!==null&&low!==null&&volume!==null&&value!==null&&trades!==null&&
      low>0&&low<=Math.min(close,open)&&Math.max(close,open)<=high&&Number.isSafeInteger(volume)&&volume>0&&Number.isSafeInteger(trades)&&trades>0&&Number.isSafeInteger(value)&&value>0){
      rows.push({symbol,name,date,close,open,high,low,trade_volume:volume,trade_value:value,trade_count:trades,change,status:"CLOSE_VERIFIED"});
    }else{
      unpriced_evidence[symbol]={close:z,open:o,high:h,low:l,shares:v,value:a,trades:t};
      if(volume===0&&value===0&&trades===0&&[z,o,h,l].every(absent)){
        rows.push({symbol,name,date,close:null,open:null,high:null,low:null,trade_volume:0,trade_value:0,trade_count:0,change:null,status:"NO_TRADE"});
      }else invalid.push(symbol);
    }
  }
  if(!seen.size)throw Error("TPEX_CLOSE_EMPTY");
  const verified_close=rows.filter(r=>r.status==="CLOSE_VERIFIED").length;
  const explicit_no_trade=rows.filter(r=>r.status==="NO_TRADE").map(r=>r.symbol);
  const priceCoverage=marketPriceCoverage({requested:requested.length,verifiedPrice:verified_close,noTrade:explicit_no_trade.length});
  const classified_of_requested=priceCoverage.classification_coverage;
  return {source:TPEX_OFFICIAL_CLOSE_URL,scope:"AFTER_CLOSE_ONLY" as const,date,header:fields,source_rows:seen.size,requested:requested.length,rows,verified_close,explicit_no_trade,missing:requested.filter(c=>!seen.has(c)),invalid,unexpected_ordinary:unexpectedOrdinary,unpriced_evidence,classified_of_requested,actual_trade_price_coverage_of_requested:priceCoverage.trade_price_coverage,classification_coverage_of_requested:priceCoverage.classification_coverage,classification_eligible:priceCoverage.classification_eligible,after_close_candidate_eligible:priceCoverage.trade_price_eligible,intraday_eligible:false as const,decision_eligible:false as const};
}
export type TpexOfficialCloseEvidence=ReturnType<typeof parseTpexOfficialClose>&{source_sha256?:string;source_url?:string;bytes?:number};
export function decodeTpexOfficialClose(bytes:Uint8Array){
  if(bytes.byteLength>MAX_BYTES)throw Error("TPEX_CLOSE_BODY_LIMIT");
  try{return new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(bytes);}
  catch{return new TextDecoder("big5",{fatal:true,ignoreBOM:false}).decode(bytes);}
}
export async function loadTpexOfficialClose(date:string,requested:readonly string[],fetcher:typeof fetch=fetch,now=Date.now(),proof?:VerifiedTpexSessionDate):Promise<TpexOfficialCloseEvidence>{
  if(proof?!isVerifiedTpexCompletedSessionWindow(date,now,proof):!isTpexCloseWindow(date,now))throw Error("TPEX_CLOSE_WINDOW");
  // The government open-data CSV URL is the same official close report.
  // Use it for today's calendar-proven session; every CSV row must still
  // match the requested date. Historical reads keep the dated URL.
  const source_url=proof&&date===taipeiSnapshotDate(now)?TPEX_OFFICIAL_CLOSE_URL:tpexOfficialCloseUrl(date);
  // The official legacy CSV endpoint can take longer than the live display budget.
  // Extend only the calendar-proven completed-session read; no extra requests.
  const r=await fetcher(source_url,{redirect:"manual",signal:AbortSignal.timeout(proof?25_000:10_000),headers:{Accept:"text/csv,*/*","User-Agent":"taistock-mcp-stable-market/1.0"}});
  if(!r.ok)throw Error("TPEX_CLOSE_HTTP_"+r.status);
  if(!r.body)throw Error("TPEX_CLOSE_BODY");
  const reader=r.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BYTES)throw Error("TPEX_CLOSE_BODY_LIMIT");chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return {...parseTpexOfficialClose(decodeTpexOfficialClose(bytes),date,requested),source_url,bytes:size,source_sha256:Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join("")};
}

// Both official representations must agree; this is an independent research
// qualification, never a live market or automated trading decision.
export function compareTpexCompletedSession(csv:ReturnType<typeof parseTpexOfficialClose>,jsonRows:readonly StableSnapshotRow[],roster:readonly {symbol:string;name:string}[],date:string,now=Date.now(),proof?:VerifiedTpexSessionDate){
  if((proof?!isVerifiedTpexCompletedSessionWindow(date,now,proof):!isTpexCloseWindow(date,now))||csv.date!==date)throw Error("TPEX_DUAL_CLOSE_DATE_OR_WINDOW");
  const ids=new Map(roster.map(r=>[r.symbol,r.name]));
  if(!ids.size||ids.size!==roster.length||ids.size!==csv.requested||roster.some(r=>!r.name||!/^[1-9]\d{3}$/.test(r.symbol)))throw Error("TPEX_DUAL_CLOSE_ROSTER");
  // A subset CSV diagnostic may omit other securities, but a full-roster dual-format
  // qualification cannot silently discard ordinary-stock identities outside the roster.
  if(csv.unexpected_ordinary.length)throw Error("TPEX_DUAL_CLOSE_CSV_UNEXPECTED:"+csv.unexpected_ordinary.join(","));
  const byCsv=new Map(csv.rows.map(r=>[r.symbol,r]));
  const byJson=new Map(jsonRows.map(r=>[r.symbol,r]));
  if(byCsv.size!==csv.rows.length||byJson.size!==jsonRows.length||csv.rows.some(r=>!ids.has(r.symbol)||r.date!==date)||jsonRows.some(r=>r.market!=="TPEx"||normalizeSnapshotDate(r.last_updated)!==date||!ids.has(r.symbol)))throw Error("TPEX_DUAL_CLOSE_IDENTITY");
  const same=(a:number|null,b:number|null)=>a!==null&&b!==null&&Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-8;
  const cleanName=(x:string)=>x.normalize("NFKC").replace(/\s/g,"");
  const verified:string[]=[],noTrade:string[]=[],missing:string[]=[],mismatched:{symbol:string;reason:string}[]=[];
  for(const [symbol,name] of ids){
    const c=byCsv.get(symbol),j=byJson.get(symbol);
    if(!c||!j){missing.push(symbol);continue;}
    if(cleanName(c.name)!==cleanName(j.name)||cleanName(c.name)!==cleanName(name)){mismatched.push({symbol,reason:"NAME"});continue;}
    if(c.status==="NO_TRADE"&&j.price_status==="NO_TRADE"&&j.close===null&&j.trade_volume===0&&j.trade_value===0){noTrade.push(symbol);continue;}
    if(c.status==="CLOSE_VERIFIED"&&j.price_status==="TRADE_VERIFIED"&&j.trade_value_basis==="official"&&
      same(c.close,j.close)&&same(c.open,j.open)&&same(c.high,j.high)&&same(c.low,j.low)&&same(c.trade_volume,j.trade_volume)&&same(c.trade_value,j.trade_value)&&same(c.change,j.change)&&
      c.close!==null&&c.change!==null&&c.close-c.change>0&&same(c.close-c.change,j.previous_close)&&j.change_percent!==null&&same(Math.round((c.close/(c.close-c.change)-1)*10000)/100,j.change_percent)){verified.push(symbol);continue;}
    mismatched.push({symbol,reason:"PRICE_VOLUME_VALUE_OR_CHANGE"});
  }
  const priceCoverage=marketPriceCoverage({requested:roster.length,verifiedPrice:verified.length,noTrade:noTrade.length});
  const classified=priceCoverage.classified,ratio=priceCoverage.classification_coverage;
  return {date,scope:"AFTER_CLOSE_RESEARCH_ONLY" as const,expected_roster_count:roster.length,verified_close:verified.length,explicit_no_trade:noTrade.length,verified_symbols:verified,no_trade_symbols:noTrade,classified,ratio,actual_trade_price_coverage:priceCoverage.trade_price_coverage,classification_coverage:priceCoverage.classification_coverage,classification_eligible:priceCoverage.classification_eligible,missing,mismatched,after_close_research_eligible:priceCoverage.trade_price_eligible,intraday_eligible:false as const,decision_eligible:false as const};
}

