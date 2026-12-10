// Shared official daily JSON transport and normalization, completed-session research only.
import {normalizeSnapshotDate} from "./market-snapshot-date.ts";
import {isOrdinaryStock} from "./mis-price-identity.ts";
import {isTpexCloseWindow,compareTpexCompletedSession,loadTpexOfficialClose} from "./tpex-official-close.ts";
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

export async function probeTpexDaily(date:string,fetcher:typeof fetch=fetch,clock:()=>number=Date.now){
   if(!isTpexCloseWindow(date,clock()))return {status:"SKIP_NOT_AFTER_CLOSE"} as const;
   const [y,m,d]=date.split("-");
   const url=new URL("https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php");
   url.search=new URLSearchParams({l:"zh-tw",d:(Number(y)-1911)+"/"+m+"/"+d,se:"EW",o:"json"}).toString();
   const start=clock();
   try{
     const res=await fetcher(url,{redirect:"manual",signal:AbortSignal.timeout(8_000),headers:{Accept:"application/json"}});
     if(!res.ok)throw Error("TPEX_DAILY_HTTP_"+res.status);
     const reader=res.body?.getReader();if(!reader)throw Error("TPEX_DAILY_EMPTY");
     const chunks:Uint8Array[]=[];let size=0;
     try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4_000_000)throw Error("TPEX_DAILY_BODY_LIMIT");chunks.push(value);}}
     finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
     const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
     if(!isTpexCloseWindow(date,clock()))throw Error("TPEX_DAILY_DATE_ROLLOVER");
     const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join("");
     const rows=parseTpexDailyEvidence(JSON.parse(new TextDecoder().decode(bytes)),date);
     return {status:"OBSERVED",rows,date,url:String(url),bytes:size,sha256:hash,elapsed_ms:clock()-start} as const;
   }catch(e){return {status:"UNOBSERVABLE",url:String(url),error:String(e),elapsed_ms:clock()-start} as const;}
 }

// Keep the actual dual-format comparison and returned rows together. This
// candidate is never a live quote and cannot enable an automated decision.
export function qualifyTpexCompletedSession(csv:Awaited<ReturnType<typeof loadTpexOfficialClose>>,rows:ReadonlyMap<string,DailyEvidenceRow>,roster:readonly {symbol:string;name:string;sector:string}[],date:string,now=Date.now(),minimumRoster=881){
  if(roster.length<minimumRoster||roster.length>1500||roster.some(r=>!r.name||!isOrdinaryStock(r.symbol,r.name)))throw Error("TPEX_DAILY_ROSTER_COVERAGE_OR_IDENTITY");
  const comparison=compareTpexCompletedSession(csv,[...rows.values()].map(r=>r.row),roster,date,now);
  const rejected=new Set([...comparison.missing,...comparison.mismatched.map(r=>r.symbol)]);
  const accepted=roster.filter(r=>!rejected.has(r.symbol)).map(r=>({...rows.get(r.symbol)!.row,sector:r.sector}));
  if(accepted.length!==comparison.classified)throw Error("TPEX_DAILY_CLASSIFIED_COUNT");
  return {...comparison,rows:comparison.after_close_research_eligible?accepted:[],production_eligible:false as const,decision_eligible:false as const,intraday_eligible:false as const};
}
