import {normalizeSnapshotDate} from "./market-snapshot-date.ts";

export const TPEX_TRADE_STATUS_URL="https://www.tpex.org.tw/web/stock/aftertrading/cmode/chtm_result.php?l=zh-tw&o=data";
// The official endpoint's observed TLS+TTFB was 6.85 s from the Work runner.
// Keep this within the caller's 12 s repair-start budget while allowing the
// source its measured handshake and response time; over-limit remains fail-closed.
export const TPEX_TRADE_STATUS_TIMEOUT_MS=10_000;
const MAX_BYTES=262_144;
export type TpexTradeStatusEvidence={date:string;source:typeof TPEX_TRADE_STATUS_URL;row_count:number;suspended:string[]};

export function parseCsv(text:string){
  const rows:string[][]=[];let row:string[]=[],cell="",quoted=false,closed=false;
  const field=()=>{row.push(cell);cell="";closed=false;};
  const line=()=>{field();rows.push(row);row=[];};
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}
      else cell+=c;
    }else if(c===","){field();}
    else if(c==="\r"||c==="\n"){if(c==="\r"&&text[i+1]==="\n")i++;line();}
    else if(c==='"'&&!cell&&!closed)quoted=true;
    else if(closed){if(c!==" "&&c!=="\t")throw Error("TPEX_STATUS_CSV");}
    else if(c==='"')throw Error("TPEX_STATUS_CSV");
    else cell+=c;
  }
  if(quoted)throw Error("TPEX_STATUS_CSV");
  if(cell||row.length||closed)line();
  return rows;
}
const clean=(s:string)=>s.replace(/[\uFEFF\s]/g,"").trim();
const aliases=[["資料日期","日期"],["證券代號","股票代號","代號"],["證券名稱","股票名稱","名稱"],["停止交易","停止買賣"]];
export function parseTpexTradeStatus(csv:string,date:string):TpexTradeStatusEvidence{
  if(normalizeSnapshotDate(date)!==date)throw Error("TPEX_STATUS_EXPECTED_DATE");
  const rows=parseCsv(csv.replace(/^\uFEFF/,""));
  const header=rows.findIndex((r,i)=>i<20&&aliases.every(a=>a.some(x=>r.map(clean).includes(x))));
  if(header<0)throw Error("TPEX_STATUS_HEADER");
  const fields=rows[header].map(clean);
  const indices=aliases.map(a=>fields.flatMap((f,i)=>a.includes(f)?[i]:[]));
  if(indices.some(x=>x.length!==1))throw Error("TPEX_STATUS_HEADER_AMBIGUOUS");
  const [di,ci,ni,si]=indices.map(x=>x[0]);
  const seen=new Set<string>(),suspended:string[]=[];
  for(const r of rows.slice(header+1)){
    if(r.every(x=>!clean(x)))continue;
    if(r.length<=Math.max(di,ci,ni,si))throw Error("TPEX_STATUS_ROW");
    const code=clean(r[ci]),name=clean(r[ni]);
    if(!/^[0-9A-Z]{4,12}$/.test(code)||!name)throw Error("TPEX_STATUS_ROW_IDENTITY");
    if(normalizeSnapshotDate(clean(r[di]))!==date)throw Error("TPEX_STATUS_DATE");
    if(seen.has(code))throw Error("TPEX_STATUS_DUPLICATE:"+code);
    seen.add(code);
    const flag=clean(r[si]).normalize("NFKC");
    if(flag!==""&&flag!=="Y")throw Error("TPEX_STATUS_FLAG:"+flag);
    if(flag==="Y"&&/^[1-9]\d{3}$/.test(code))suspended.push(code);
  }
  if(!seen.size)throw Error("TPEX_STATUS_EMPTY");
  return {date,source:TPEX_TRADE_STATUS_URL,row_count:seen.size,suspended:suspended.sort()};
}
export async function loadTpexTradeStatus(date:string,fetcher:typeof fetch=fetch):Promise<TpexTradeStatusEvidence>{
  const r=await fetcher(TPEX_TRADE_STATUS_URL,{redirect:"manual",signal:AbortSignal.timeout(TPEX_TRADE_STATUS_TIMEOUT_MS),headers:{Accept:"text/csv,*/*","User-Agent":"taistock-mcp-stable-market/1.0"}});
  if(!r.ok)throw Error("TPEX_STATUS_HTTP_"+r.status);
  if(!r.body)throw Error("TPEX_STATUS_BODY");
  const reader=r.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BYTES)throw Error("TPEX_STATUS_BODY_LIMIT");chunks.push(value);}
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  let csv:string;
  try{csv=new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(bytes);}
  catch{csv=new TextDecoder("big5",{fatal:true,ignoreBOM:false}).decode(bytes);}
  return parseTpexTradeStatus(csv,date);
}

