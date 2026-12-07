/**
 * Read-only, bounded recovery of the same official company master.
 * No alternate universe, stale substitution, or relaxed coverage gate.
 */
export async function loadTpexCompanyMasterWithRetry<T>(
  load: () => Promise<T[]>,
  minimum: number,
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 250)),
): Promise<T[]> {
  const errors: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const rows = await load();
      if (rows.length < minimum) throw new Error(`ordinary-stock universe only ${rows.length}/${minimum}`);
      return rows;
    } catch (error) {
      errors.push(`attempt ${attempt}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (attempt === 1) await pause();
  }
  throw new Error(`MOPSFIN TPEx company master unavailable: ${errors.join("; ")}`);
}

import {normalizeSnapshotDate,taipeiSnapshotDate} from "./market-snapshot-date.ts";
export const TPEX_COMPANY_MASTER_JSON="https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O";
// Conservative fallback floor: 98% of the last proven live OTC coverage (898).
// This is not an assertion of full symbol-set identity; live preflight compares IDs.
export const TPEX_FALLBACK_MINIMUM=881;
export type TpexCompanyMeta={symbol:string;name:string;sector:string};
export function parseTpexCompanyMasterJson(body:unknown,expectedDate:string,minimum=TPEX_FALLBACK_MINIMUM):TpexCompanyMeta[]{
  if(!Array.isArray(body)||!body.length)throw Error("TPEX_MASTER_JSON_SCHEMA");
  const rows=new Map<string,TpexCompanyMeta>();
  for(const value of body){
    if(!value||typeof value!=="object"||Array.isArray(value))throw Error("TPEX_MASTER_JSON_ROW");
    const row=value as Record<string,unknown>;
    if(normalizeSnapshotDate(row.Date)!==expectedDate)throw Error("TPEX_MASTER_JSON_DATE_UNVERIFIED");
    const symbol=String(row.SecuritiesCompanyCode??"").trim();
    const name=String(row.CompanyAbbreviation??row.CompanyName??"").trim();
    if(!symbol||!name)throw Error("TPEX_MASTER_JSON_IDENTITY_MISSING");
    if(!/^[1-9]\d{3}$/.test(symbol)||/(ETF|ETN|指數|債券|債|權證|正2|反1|槓桿|特別股)/i.test(name))continue;
    if(rows.has(symbol))throw Error("TPEX_MASTER_JSON_DUPLICATE:"+symbol);
    rows.set(symbol,{symbol,name,sector:String(row.SecuritiesIndustryCode??"").trim()});
  }
  if(rows.size<minimum)throw Error("TPEX_MASTER_JSON_COVERAGE:"+rows.size+"/"+minimum);
  return [...rows.values()];
}
export async function loadTpexCompanyMasterJson(expectedDate=taipeiSnapshotDate(),fetcher:typeof fetch=fetch,timeoutMs=4_000){
  const response=await fetcher(TPEX_COMPANY_MASTER_JSON,{
    redirect:"manual",signal:AbortSignal.timeout(timeoutMs),
    headers:{Accept:"application/json","Accept-Language":"zh-TW,zh;q=0.9","User-Agent":"taistock-mcp-stable-market/1.0"},
  });
  if(!response.ok)throw Error("TPEX_MASTER_JSON_HTTP_"+response.status);
  return parseTpexCompanyMasterJson(await response.json(),expectedDate);
}
export async function loadTpexCompanyMasterWithFallback<T>(primary:()=>Promise<T[]>,fallback:()=>Promise<T[]>,minimum:number,relay?:()=>Promise<T[]>){
  try{
    const rows=await primary();
    if(rows.length<minimum)throw Error("ordinary-stock universe only "+rows.length+"/"+minimum);
    return {rows,source:"MOPSFIN" as const,primary_error:null};
  }catch(error){
    const primary_error=error instanceof Error?error.message:String(error);
    let relayError="";
    if(relay){
      try{
        const rows=await relay();
        if(rows.length<minimum)throw Error("relay ordinary-stock universe only "+rows.length+"/"+minimum);
        return {rows,source:"TPEX_RELAY" as const,primary_error};
      }catch(error){relayError="; official relay: "+(error instanceof Error?error.message:String(error));}
    }
    try{
      const rows=await fallback();
      if(rows.length<minimum)throw Error("fallback ordinary-stock universe only "+rows.length+"/"+minimum);
      return {rows,source:"TPEX_OPENAPI" as const,primary_error};
    }catch(failure){
      throw Error("MOPSFIN TPEx company master unavailable: "+primary_error+relayError+"; official fallback: "+(failure instanceof Error?failure.message:String(failure)));
    }
  }
}
// Shared successful snapshot only, never cache errors or wrong-date quotes.
export function createTpexSnapshotLoader<T>(load:()=>Promise<T>,usable:(value:T,date:string)=>boolean,ttlMs=15_000,now=Date.now){
  let cache:{at:number;date:string;value:T}|null=null;
  let active:{date:string;promise:Promise<T>}|null=null;
  return async (force=false):Promise<T>=>{
    const date=taipeiSnapshotDate(now());
    if(!force&&cache&&cache.date===date&&now()-cache.at<ttlMs)return cache.value;
    if(active?.date===date)return active.promise;
    const promise=Promise.resolve().then(load);
    active={date,promise};
    try{
      const value=await promise;
      if(taipeiSnapshotDate(now())===date&&usable(value,date))cache={at:now(),date,value};
      return value;
    }finally{if(active?.promise===promise)active=null;}
  };
}

export const TPEX_MASTER_RELAY_ROOT="https://raw.githubusercontent.com/keywayk09/taistock-mcp/market-data-relay/data/market-data/tpex-relay";
export async function parseTpexMasterRelay(body:unknown,date:string){
  if(!body||typeof body!=="object"||Array.isArray(body))throw Error("TPEX_MASTER_RELAY_SCHEMA");
  const b=body as Record<string,unknown>;
  if(b.schema!=="TPEX_COMPANY_MASTER_RELAY_V1"||b.source_owner!=="TPEx"||b.source_date!==date||b.endpoint!==TPEX_COMPANY_MASTER_JSON)throw Error("TPEX_MASTER_RELAY_IDENTITY");
  if(typeof b.payload!=="string"||typeof b.sha256!=="string"||!/^[0-9a-f]{64}$/.test(b.sha256))throw Error("TPEX_MASTER_RELAY_INTEGRITY");
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(b.payload)))).map(x=>x.toString(16).padStart(2,"0")).join("");
  if(hash!==b.sha256)throw Error("TPEX_MASTER_RELAY_SHA_MISMATCH");
  const raw=JSON.parse(b.payload);
  const rows=parseTpexCompanyMasterJson(raw,date);
  if(!Array.isArray(raw)||raw.length!==rows.length||b.row_count!==rows.length||b.csv_count!==rows.length||b.intersection_count!==rows.length)throw Error("TPEX_MASTER_RELAY_COUNT_MISMATCH");
  return rows;
}
export async function loadTpexCompanyMasterRelay(date=taipeiSnapshotDate(),fetcher:typeof fetch=fetch,timeoutMs=3_000){
  const res=await fetcher(TPEX_MASTER_RELAY_ROOT+"/"+date+"/company-master-v1.json",{
    redirect:"manual",signal:AbortSignal.timeout(timeoutMs),headers:{Accept:"application/json","User-Agent":"taistock-mcp-stable-market/1.0"},
  });
  if(!res.ok)throw Error("TPEX_MASTER_RELAY_HTTP_"+res.status);
  return parseTpexMasterRelay(await res.json(),date);
}
