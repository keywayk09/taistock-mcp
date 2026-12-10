import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {captureIsinRoster} from "./capture-official-isin-relay.ts";
import {loadOfficialIsinSnapshot,loadIsinRelay,ISIN_MINIMUM,type IsinMarket} from "../src/v6/official-isin-mis.ts";
import {inspectMarketPriceQuality} from "../src/v6/mis-price-identity.ts";
import {inspectMarketSnapshotDate,taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";

// Execute the actual candidate code, not a separate parser or a previous-day
// master relabeled as current. No secret, writer, schedule or deployment.
const date=taipeiSnapshotDate();
const failures:string[]=[];
const stage=await mkdtemp(join(tmpdir(),"diamond-isin-read-only-"));
async function preflightRoster(market:IsinMarket,date:string){
  try{
    const roster=await loadIsinRelay(market,date);
    console.log("PREFLIGHT_ROSTER",market,"PUBLISHED_RELAY",roster.rows.length);
    return roster;
  }catch(e){
    console.log("PREFLIGHT_RELAY_UNAVAILABLE",market,e instanceof Error?e.message:String(e));
    const roster=await captureIsinRoster(stage,market,date);
    console.log("PREFLIGHT_ROSTER",market,"LOCAL_WRITER_READBACK_NOT_PUBLISHED",roster.rows.length);
    return roster;
  }
}
const candidates=await Promise.allSettled((["tse","otc"] as const).map(async market=>{
  const snapshot=await loadOfficialIsinSnapshot(market,date,preflightRoster);
  const expected=snapshot.expected_roster_count??0;
  const dateQuality=inspectMarketSnapshotDate(snapshot.rows,date);
  const priceQuality=inspectMarketPriceQuality(snapshot.rows,0.98,expected);
  const ready=snapshot.errors.length===0&&expected>=ISIN_MINIMUM[market]&&snapshot.normalized_count/expected>=0.98&&dateQuality.current_date_eligible&&priceQuality.price_eligible&&priceQuality.volume_eligible;
  console.log("CANDIDATE_ISIN_MIS",JSON.stringify({market,date,provider:snapshot.provider,expected_roster_count:expected,normalized_count:snapshot.normalized_count,raw_count:snapshot.raw_count,date_quality:dateQuality,price_quality:priceQuality,errors:snapshot.errors,fallback_errors:snapshot.fallback_errors,decision_eligible:ready}));
  return {market,ready};
}));
for(let i=0;i<candidates.length;i++){
  const result=candidates[i];
  const market=i===0?"tse":"otc";
  if(result.status==="rejected"){
    console.log("CANDIDATE_ISIN_MIS_ERROR",market,result.reason instanceof Error?result.reason.message:String(result.reason));
    failures.push(market+":UNOBSERVABLE");
  }else if(!result.value.ready)failures.push(market+":NOT_ELIGIBLE");
}
// Independently record the deployed version's baseline. It is not evidence
// that this unmerged branch has been deployed or that its candidate passed.
for(const path of ["/health","/health/full-market"]){
  try{
    const r=await fetch("https://taistock-mcp.keywayk09.workers.dev"+path,{signal:AbortSignal.timeout(22_000),redirect:"manual"});
    const p=await r.json();
    console.log("DEPLOYED_BASELINE",JSON.stringify({path,http_status:r.status,status:p.status,usable:p.usable,listed:p.listed,otc:p.otc,date_quality:p.date_quality,price_quality:p.price_quality,decision_eligible:p.decision_eligible}));
  }catch(e){console.log("DEPLOYED_BASELINE_ERROR",path,e instanceof Error?e.message:String(e));}
}
await rm(stage,{recursive:true,force:true});
console.log("CANDIDATE_RECOVERY_GATE",JSON.stringify(failures));
if(failures.length)process.exitCode=1;
