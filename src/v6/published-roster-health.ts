import {loadIsinRelay,ISIN_MINIMUM,type IsinMarket,type IsinRoster} from "./official-isin-roster.ts";
import {taipeiRosterSnapshotDate,taipeiSnapshotDate} from "./market-snapshot-date.ts";

type Evidence={market:IsinMarket;ready:boolean;rows:number;source:"VERIFIED_RELAY"|"UNAVAILABLE";error?:string;checked_at:string;cache_status:"FRESH_READ"|"REUSED"|"SHARED_INFLIGHT"};
// Identity metadata only. Never queries MIS, never enables prices or decisions.
// At most one read per market per isolate in each 30-second window.
export function createPublishedRosterHealthReader(load:(market:IsinMarket,date:string)=>Promise<IsinRoster>=loadIsinRelay,now=Date.now){
  const cache=new Map<IsinMarket,{date:string;at:number;value:Evidence}>();
  const active=new Map<IsinMarket,{date:string;promise:Promise<Evidence>}>();
  async function read(market:IsinMarket,date:string):Promise<Evidence>{
    const old=cache.get(market),pending=active.get(market);
    if(old?.date===date&&now()-old.at>=0&&now()-old.at<30_000)return {...old.value,cache_status:"REUSED"};
    if(pending?.date===date)return {...await pending.promise,cache_status:"SHARED_INFLIGHT"};
    const p=(async():Promise<Evidence>=>{
      try{
        const roster=await load(market,date);
        if(taipeiRosterSnapshotDate(now())!==date||roster.market!==market||roster.publication_date!==date||roster.source!=="VERIFIED_RELAY"||roster.rows.length<ISIN_MINIMUM[market])throw Error("ROSTER_CONSUMER_IDENTITY");
        return {market,ready:true,rows:roster.rows.length,source:"VERIFIED_RELAY",checked_at:new Date(now()).toISOString(),cache_status:"FRESH_READ"};
      }catch(e){return {market,ready:false,rows:0,source:"UNAVAILABLE",error:e instanceof Error?e.message:String(e),checked_at:new Date(now()).toISOString(),cache_status:"FRESH_READ"};}
    })();
    active.set(market,{date,promise:p});
    try{const value=await p;if(taipeiRosterSnapshotDate(now())===date)cache.set(market,{date,at:now(),value});return value;}
    finally{if(active.get(market)?.promise===p)active.delete(market);}
  }
  return async()=>{
    const requestedDate=taipeiSnapshotDate(now());
    const date=taipeiRosterSnapshotDate(now());
    const markets=await Promise.all((["tse","otc"] as const).map(m=>read(m,date)));
    const sameDate=taipeiRosterSnapshotDate(now())===date;
    const safe= sameDate?markets:markets.map(m=>({...m,ready:false,rows:0,source:"UNAVAILABLE" as const,error:"ROSTER_CONSUMER_DATE_ROLLOVER"}));
    const ready=safe.every(m=>m.ready);
    return {status:ready?"READY":safe.some(m=>m.ready)?"PARTIAL":"UNAVAILABLE",date,requested_date:requestedDate,date_rule:requestedDate===date?"EXACT_TAIPEI_DATE":"PREVIOUS_WEEKDAY_ON_WEEKEND",scope:"IDENTITY_METADATA_ONLY",ready,markets:safe,decision_eligible:false as const,price_eligible:false as const};
  };
}
export const readPublishedRosterHealth=createPublishedRosterHealthReader();
