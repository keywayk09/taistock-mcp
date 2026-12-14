import {loadMisBatchesWithRecovery} from "./mis-batch-recovery.ts";
import {normalizeSnapshotDate} from "./market-snapshot-date.ts";
import {TPEX_TRADE_STATUS_URL,type TpexTradeStatusEvidence} from "./tpex-trade-status.ts";

type Raw=Record<string,unknown>;
type QuoteRow={symbol:string;last_updated:string|null};
export const MIS_MISSING_MAX_SYMBOLS=50;
export const MIS_MISSING_BATCH_SIZE=25;
export const MIS_MISSING_TIMEOUT_MS=4_000;
export const MIS_TOTAL_CALL_LIMIT=19;
export const MIS_MISSING_START_DEADLINE_MS=12_000;

function text(v:unknown){return String(v??"").trim();}
function absent(v:unknown){return v==null||["","-","--"].includes(text(v));}
export function isMisEmptyPlaceholder(row:Raw){
  return ["c","ch","ex","d","t","n","nf","z","pz","y","o","h","l","v","tv","a","b"].every(k=>absent(row[k]));
}

/** Validate identity against each exact requested subset. Blank provider
 * placeholders are isolated as missing data, not treated as a real stock.
 * Duplicate, foreign-market, future-date and nonblank unrequested rows
 * remain hard errors, even when the aggregate coverage would pass.
 */
export function inspectMisBatchIdentity<T extends Raw>(raw:T[],symbols:string[],market:"otc"|"tse",expectedDate:string){
  const requested=new Set(symbols),grouped=new Map<string,T[]>();
  const issues:string[]=[];let placeholders=0;
  for(const row of raw){
    const symbol=text(row.c);
    if(isMisEmptyPlaceholder(row)){placeholders++;continue;}
    if(!requested.has(symbol)){issues.push("MIS_UNREQUESTED:"+symbol);continue;}
    const list=grouped.get(symbol)??[];list.push(row);grouped.set(symbol,list);
  }
  const rows:T[]=[];
  for(const [symbol,list] of grouped){
    if(list.length!==1){issues.push("MIS_DUPLICATE:"+symbol);continue;}
    const row=list[0],date=normalizeSnapshotDate(row.d);
    if(text(row.ex)!==market||(row.ch!=null&&text(row.ch)!==symbol+".tw")||date===null||date>expectedDate){
      issues.push("MIS_IDENTITY_OR_DATE:"+symbol);continue;
    }
    rows.push(row);
  }
  return {rows,issues,placeholders};
}

/** Preserve original bounded transport recovery. Only after all transport
 * batches finish without error, and the accepted rows share today's date,
 * attempt the exact missing identities once (<=50 symbols, <=2 calls).
 * Never retry a semantic identity failure or replace an accepted quote.
 */
export async function loadMisRowsWithIdentityRecovery<T extends Raw,R extends QuoteRow>(
  batches:string[][],concurrency:number,load:(symbols:string[],timeoutMs:number)=>Promise<T[]>,
  normalize:(raw:T)=>R|null,market:"otc"|"tse",expectedDate:string,now=Date.now,
  loadTradeStatus?:(date:string)=>Promise<TpexTradeStatusEvidence>,
){
  const start=now(),symbols=batches.flat(),expected=new Set(symbols);
  if(expected.size!==symbols.length||symbols.some(c=>! /^[1-9]\d{3}$/.test(c)))throw Error("MIS_REQUEST_IDENTITY");
  let calls=0,raw_count=0,placeholders=0;
  const issues:string[]=[];
  const checked=async (codes:string[],timeout:number)=>{
    if(calls>=MIS_TOTAL_CALL_LIMIT)throw Error("MIS_REQUEST_BUDGET");
    calls++;
    const raw=await load(codes,timeout);raw_count+=raw.length;
    const result=inspectMisBatchIdentity(raw,codes,market,expectedDate);
    placeholders+=result.placeholders;issues.push(...result.issues);
    return result.rows;
  };
  const {results,recovered,partialRows}=await loadMisBatchesWithRecovery<T>(batches,concurrency,checked);
  const raw:T[]=[...partialRows];
  const errors:string[]=[];
  results.forEach((result,index)=>{
    if(result.status==="fulfilled")raw.push(...result.value);
    else errors.push("MIS batch "+(index+1)+"/"+batches.length+": "+(result.reason instanceof Error?result.reason.message:String(result.reason)));
  });
  const accepted=new Map<string,R>();
  function add(items:T[]){
    for(const item of items){
      const row=normalize(item);
      if(!row)continue;
      if(!expected.has(row.symbol)||row.symbol!==text(item.c)||accepted.has(row.symbol)){
        issues.push("MIS_NORMALIZED_IDENTITY:"+row.symbol);continue;
      }
      accepted.set(row.symbol,row);
    }
  }
  add(raw);
  const missing=symbols.filter(s=>!accepted.has(s));
  const diagnostics=[...recovered];
  if(placeholders)diagnostics.push("MIS_EMPTY_PLACEHOLDERS:"+placeholders);
  const sameDate=accepted.size>0&&[...accepted.values()].every(r=>normalizeSnapshotDate(r.last_updated)===expectedDate);
  const chunks:string[][]=[];
  let suspendedMissing:string[]=[],statusDate:string|null=null;
  const canRepair=!errors.length&&!issues.length&&sameDate&&missing.length>0&&missing.length<=MIS_MISSING_MAX_SYMBOLS&&now()-start<=MIS_MISSING_START_DEADLINE_MS;
  if(canRepair&&market==="otc"&&loadTradeStatus){
    try{
      const evidence=await loadTradeStatus(expectedDate);
      if(evidence.date!==expectedDate||evidence.source!==TPEX_TRADE_STATUS_URL||!Number.isInteger(evidence.row_count)||evidence.row_count<1||
        !Array.isArray(evidence.suspended)||evidence.suspended.length>evidence.row_count||new Set(evidence.suspended).size!==evidence.suspended.length||
        evidence.suspended.some(c=>! /^[1-9]\d{3}$/.test(c)))throw Error("TPEX_STATUS_EVIDENCE");
      statusDate=evidence.date;
      const stopped=new Set(evidence.suspended);
      suspendedMissing=missing.filter(c=>stopped.has(c));
      if(suspendedMissing.length)diagnostics.push("MIS_OFFICIAL_SUSPENDED_MISSING:"+suspendedMissing.join(","));
    }catch(e){diagnostics.push("MIS_TRADE_STATUS_UNAVAILABLE:"+String(e instanceof Error?e.message:e));}
  }
  const suspendedSet=new Set(suspendedMissing);
  const repairable=missing.filter(c=>!suspendedSet.has(c));
  if(canRepair&&repairable.length>0&&now()-start<=MIS_MISSING_START_DEADLINE_MS){
    for(let i=0;i<repairable.length;i+=MIS_MISSING_BATCH_SIZE)chunks.push(repairable.slice(i,i+MIS_MISSING_BATCH_SIZE));
    if(calls+chunks.length<=MIS_TOTAL_CALL_LIMIT){
      const before=accepted.size;
      const repairs=await Promise.allSettled(chunks.map(c=>checked(c,MIS_MISSING_TIMEOUT_MS)));
      repairs.forEach((r,i)=>{
        if(r.status==="fulfilled")add(r.value);
        else diagnostics.push("MIS_MISSING_RETRY_FAILED:"+chunks[i].join(",")+":"+String(r.reason));
      });
      diagnostics.push("MIS_MISSING_REPAIR:"+String(accepted.size-before)+"/"+repairable.length);
    }else diagnostics.push("MIS_MISSING_REPAIR_BUDGET");
  }
  // New placeholders can occur in repair; original accepted rows are never replaced.
  if(issues.length)errors.push(...issues);
  const remaining=symbols.filter(s=>!accepted.has(s));
  if(remaining.length)diagnostics.push("MIS_MISSING_SYMBOLS:"+remaining.join(","));
  return {rows:[...accepted.values()],raw_count,errors,fallback_errors:diagnostics,remaining,calls,trade_status_date:statusDate,official_suspended_missing:suspendedMissing,unknown_missing:remaining.filter(c=>!suspendedSet.has(c))};
}

