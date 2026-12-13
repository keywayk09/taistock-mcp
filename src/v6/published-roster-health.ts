import {loadIsinRelayForOfficialTradingDate,ISIN_MINIMUM,type IsinMarket,type IsinRoster} from "./official-isin-roster.ts";
import {taipeiSnapshotDate} from "./market-snapshot-date.ts";
import {resolveLatestTwseTradingDate} from "./twse-trading-calendar-on-demand.ts";

type TradingDateResolution={as_of:string;trading_date:string;date_resolution:"SAME_DAY"|"PREVIOUS_OFFICIAL_TRADING_DAY";calendar_sources:Array<{year:number;mode:"LIVE_OFFICIAL"|"PUBLISHED_SCHEDULE_SNAPSHOT";source_url:string}>;guessed_calendar_day_substitution:false};
type Evidence={market:IsinMarket;ready:boolean;rows:number;source:"VERIFIED_RELAY"|"UNAVAILABLE";error?:string;checked_at:string;cache_status:"FRESH_READ"|"REUSED"|"SHARED_INFLIGHT"};
type ResolveTradingDate=(input:{as_of:string})=>Promise<TradingDateResolution>;
const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+"T00:00:00Z"))&&new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value;

// Identity metadata only. Never queries MIS, never enables prices or decisions.
// At most one read per market in each 30-second window for the resolved snapshot.
export function createPublishedRosterHealthReader(
  load:(market:IsinMarket,date:string)=>Promise<IsinRoster>=loadIsinRelayForOfficialTradingDate,
  resolve:ResolveTradingDate=(input)=>resolveLatestTwseTradingDate(input),
  now=Date.now,
){
  const cache=new Map<IsinMarket,{key:string;at:number;value:Evidence}>();
  const active=new Map<IsinMarket,{key:string;promise:Promise<Evidence>}>();
  async function read(market:IsinMarket,key:string,date:string):Promise<Evidence>{
    const old=cache.get(market),pending=active.get(market);
    if(old?.key===key&&now()-old.at>=0&&now()-old.at<30_000)return {...old.value,cache_status:"REUSED"};
    if(pending?.key===key)return {...await pending.promise,cache_status:"SHARED_INFLIGHT"};
    const p=(async():Promise<Evidence>=>{
      try{
        const roster=await load(market,date);
        if(roster.market!==market||roster.publication_date!==date||roster.source!=="VERIFIED_RELAY"||roster.rows.length<ISIN_MINIMUM[market])throw Error("ROSTER_CONSUMER_IDENTITY");
        return {market,ready:true,rows:roster.rows.length,source:"VERIFIED_RELAY",checked_at:new Date(now()).toISOString(),cache_status:"FRESH_READ"};
      }catch(e){return {market,ready:false,rows:0,source:"UNAVAILABLE",error:e instanceof Error?e.message:String(e),checked_at:new Date(now()).toISOString(),cache_status:"FRESH_READ"};}
    })();
    active.set(market,{key,promise:p});
    try{const value=await p;if(taipeiSnapshotDate(now())===key.split("|")[0])cache.set(market,{key,at:now(),value});return value;}
    finally{if(active.get(market)?.promise===p)active.delete(market);}
  }
  return async()=>{
    const as_of=taipeiSnapshotDate(now());
    let resolution:TradingDateResolution;
    try{
      resolution=await resolve({as_of});
      if(resolution.as_of!==as_of||!validDate(resolution.trading_date)||resolution.trading_date>as_of||resolution.guessed_calendar_day_substitution!==false)throw Error("ROSTER_TRADING_DATE_UNVERIFIED");
    }catch(e){
      const markets=(["tse","otc"] as const).map(m=>({market:m,ready:false,rows:0,source:"UNAVAILABLE" as const,error:"ROSTER_TRADING_DATE_UNAVAILABLE:"+String(e),checked_at:new Date(now()).toISOString(),cache_status:"FRESH_READ" as const}));
      return {status:"UNAVAILABLE" as const,as_of,date:null,scope:"IDENTITY_METADATA_ONLY" as const,ready:false,markets,decision_eligible:false as const,price_eligible:false as const};
    }
    const date=resolution.trading_date,key=as_of+"|"+date;
    const markets=await Promise.all((["tse","otc"] as const).map(m=>read(m,key,date)));
    const sameDate=taipeiSnapshotDate(now())===as_of;
    const safe=sameDate?markets:markets.map(m=>({...m,ready:false,rows:0,source:"UNAVAILABLE" as const,error:"ROSTER_CONSUMER_DATE_ROLLOVER"}));
    const ready=safe.every(m=>m.ready);
    return {status:ready?"READY":safe.some(m=>m.ready)?"PARTIAL":"UNAVAILABLE",as_of,date, date_resolution:resolution.date_resolution,calendar_sources:resolution.calendar_sources,scope:"IDENTITY_METADATA_ONLY",ready,markets:safe,decision_eligible:false as const,price_eligible:false as const};
  };
}
export const readPublishedRosterHealth=createPublishedRosterHealthReader();
