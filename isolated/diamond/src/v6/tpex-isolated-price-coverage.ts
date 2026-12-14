import {normalizeSnapshotDate} from "./market-snapshot-date.ts";

type Quote = {symbol:string;source_market:string;last_updated:string|null;price_status?:string;close:number|null;change_percent:number|null;trade_volume:number|null;trade_value:number|null};
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>0;
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);

// Isolated TPEx coverage only. A duplicate disqualifies that symbol, not the batch.
// A no-trade classification is never counted toward the 882 actual-price gate.
export function classifyIsolatedTpexPrices<T extends Quote>(rows:readonly T[], roster:readonly string[], date:string, sessionValid:boolean) {
  if (roster.length!==900||new Set(roster).size!==900||roster.some(s=>! /^[1-9]\d{3}$/.test(s))) throw Error("TPEX_PRICE_ROSTER_INVALID");
  if (normalizeSnapshotDate(date)!==date) throw Error("TPEX_PRICE_SESSION_INVALID");
  const expected=new Set(roster), grouped=new Map<string,T[]>();
  let outOfRoster=0;
  for(const row of rows){
    if(!expected.has(row.symbol)){outOfRoster++;continue;}
    const group=grouped.get(row.symbol)??[];group.push(row);grouped.set(row.symbol,group);
  }
  const verified:T[]=[];
  const reasons:Record<string,string>=Object.create(null);
  const counts:Record<string,number>=Object.create(null);
  function mark(symbol:string, reason:string){reasons[symbol]=reason;counts[reason]=(counts[reason]??0)+1;}
  for(const symbol of roster){
    const group=grouped.get(symbol);
    if(!sessionValid){mark(symbol,"SESSION_INVALID");continue;}
    if(!group){mark(symbol,"MISSING");continue;}
    if(group.length!==1){mark(symbol,"DUPLICATE");continue;}
    const row=group[0];
    if(row.source_market!=="otc"){mark(symbol,"MARKET_INVALID");continue;}
    if(normalizeSnapshotDate(row.last_updated)!==date){mark(symbol,"DATE_INVALID");continue;}
    if(row.price_status==="NO_TRADE"&&row.trade_volume===0&&row.close===null&&row.trade_value===0){mark(symbol,"NO_TRADE");continue;}
    if(row.price_status==="TRADE_VERIFIED"&&positive(row.close)&&finite(row.change_percent)&&positive(row.trade_volume)&&positive(row.trade_value)){
      verified.push(row);mark(symbol,"TRADE_VERIFIED");continue;
    }
    mark(symbol,"PRICE_UNAVAILABLE_OR_INVALID");
  }
  return {verified,verified_price:verified.length,no_trade:counts.NO_TRADE??0,unknown_price:900-verified.length-(counts.NO_TRADE??0),price_eligible:verified.length>=882,counts,reasons,out_of_roster_rows:outOfRoster};
}
