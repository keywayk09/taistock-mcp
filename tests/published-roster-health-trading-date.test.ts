import assert from "node:assert/strict";
import {createPublishedRosterHealthReader} from "../src/v6/published-roster-health.ts";
import {ISIN_MINIMUM,ISIN_RELAY_ROOT,loadIsinRelayForOfficialTradingDate,parseIsinRelayEnvelope,parseIsinRelayEnvelopeForOfficialTradingDate,type IsinMarket,type IsinRoster} from "../src/v6/official-isin-roster.ts";
import {resetTwseTradingCalendarCacheForTests,resolveLatestTwseTradingDate} from "../src/v6/twse-trading-calendar-on-demand.ts";

const now=Date.parse("2026-12-13T12:00:00.000Z");
const calendar={as_of:"2026-12-13",trading_date:"2026-12-11",date_resolution:"PREVIOUS_OFFICIAL_TRADING_DAY" as const,calendar_sources:[{year:2026,mode:"LIVE_OFFICIAL" as const,source_url:"https://www.twse.com.tw/official"}],guessed_calendar_day_substitution:false as const};
const calendarFixture:typeof fetch=async(input)=>{
  const year=Number(new URL(String(input)).searchParams.get("queryYear"))+1911;
  return new Response(JSON.stringify({stat:"ok",queryYear:year,data:[[year+"-12-25","holiday"]]}),{status:200});
};
function rows(market:IsinMarket,count:number){
  return Array.from({length:count},(_,i)=>({symbol:String(1000+i),name:"測試公司"+i,sector:"一般",isin:"TW"+String(i).padStart(9,"0")+"0",listing_date:"2020-01-01",market_label:market==="tse"?"上市":"上櫃",cfi:"ESXXXX"}));
}
async function envelope(market:IsinMarket){
  const list=rows(market,ISIN_MINIMUM[market]);
  const payload=JSON.stringify(list);
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(payload));
  const sha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  return {schema:"TWSE_ISIN_ROSTER_RELAY_V1",source_owner:"TWSE",market,publication_date:"2026-12-11",endpoint:"https://isin.twse.com.tw/isin/C_public.jsp?strMode="+(market==="tse"?"2":"4"),captured_at_utc:"2026-12-11T05:00:00.000Z",row_count:list.length,payload,sha256};
}

for(const market of ["tse","otc"] as const){
  const raw=await envelope(market);
  await assert.rejects(parseIsinRelayEnvelope(raw,market,"2026-12-11",ISIN_MINIMUM[market],now),/ISIN_RELAY_CAPTURE_DATE/,"normal exact-date reader must reject stale relay");
  const parsed=await parseIsinRelayEnvelopeForOfficialTradingDate(raw,market,"2026-12-11",ISIN_MINIMUM[market],now);
  assert.equal(parsed.rows.length,ISIN_MINIMUM[market]);
  assert.equal(parsed.publication_date,"2026-12-11");
  let requested="";
  const loaded=await loadIsinRelayForOfficialTradingDate(market,"2026-12-11",async(input)=>{requested=String(input);return new Response(JSON.stringify(raw));},now);
  assert.equal(requested,ISIN_RELAY_ROOT+"/2026-12-11/isin-"+market+"-v1.json");
  assert.equal(loaded.rows.length,ISIN_MINIMUM[market]);
}

const fetches:IsinMarket[]=[];
const loader=async(market:IsinMarket,date:string):Promise<IsinRoster>=>{
  fetches.push(market);
  assert.equal(date,"2026-12-11");
  return {market,publication_date:date,rows:rows(market,ISIN_MINIMUM[market]),source:"VERIFIED_RELAY"};
};
resetTwseTradingCalendarCacheForTests();
const resolveWithOfficialCalendar=({as_of}:{as_of:string})=>resolveLatestTwseTradingDate({as_of,fetcher:calendarFixture});
const health=await createPublishedRosterHealthReader(loader,resolveWithOfficialCalendar,()=>now)();
assert.equal(health.status,"READY");
assert.equal(health.as_of,"2026-12-13");
assert.equal(health.date,"2026-12-11");
assert.equal(health.date_resolution,"PREVIOUS_OFFICIAL_TRADING_DAY");
assert.deepEqual(health.markets.map(m=>[m.market,m.rows]),[["tse",1065],["otc",881]]);
assert.equal(health.scope,"IDENTITY_METADATA_ONLY");
assert.equal(health.price_eligible,false);
assert.equal(health.decision_eligible,false);
assert.deepEqual(fetches,["tse","otc"]);

let shouldNotFetch=0;
const failClosed=await createPublishedRosterHealthReader(async()=>{shouldNotFetch++;throw Error("unexpected");},async({as_of})=>({...calendar,as_of,guessed_calendar_day_substitution:true}) as any,()=>now)();
assert.equal(failClosed.status,"UNAVAILABLE");
assert.equal(shouldNotFetch,0,"unverified calendar must not fall back to a prior publication");
assert.equal(failClosed.price_eligible,false);

let clock=now;
const rolloverLoader=async(market:IsinMarket,date:string):Promise<IsinRoster>=>{
  clock=now+24*60*60*1000;
  return {market,publication_date:date,rows:rows(market,ISIN_MINIMUM[market]),source:"VERIFIED_RELAY"};
};
const afterRollover=await createPublishedRosterHealthReader(rolloverLoader,async({as_of})=>({...calendar,as_of}),()=>clock)();
assert.equal(afterRollover.ready,false,"a Taipei-day rollover during the read must invalidate the receipt");
assert.ok(afterRollover.markets.every(m=>m.rows===0&&m.error==="ROSTER_CONSUMER_DATE_ROLLOVER"));
assert.equal(afterRollover.price_eligible,false);
console.log("Official-trading-date relay policy: strict ordinary reader + identity-only historical reader PASS");
console.log("Weekend roster health 2026-12-13 -> 2026-12-11 (TSE 1065 / OTC 881) PASS");
console.log("Unverified calendar fail-closed and price/decision eligibility remains false PASS");
