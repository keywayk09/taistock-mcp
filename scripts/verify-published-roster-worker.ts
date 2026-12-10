import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
const URL="https://taistock-mcp.keywayk09.workers.dev/health/market-roster";
const markets=["tse","otc"] as const;
type Market=typeof markets[number];
type Staged={date:string;scope:string;ready:boolean;decision_eligible:boolean;markets:{market:Market;ready:boolean;count:number}[]};
type Actual={date:string;scope:string;ready:boolean;decision_eligible:boolean;price_eligible:boolean;status:string;markets:{market:Market;ready:boolean;rows:number;source:string;cache_status:string;checked_at:string}[]};
const day=(n:number)=>new Date(n+8*3600000).toISOString().slice(0,10);
const floor={tse:1065,otc:881};
export function assessRosterWorkerReadback(staged:Staged,actual:Actual,http:number,publishedAt:string,now=Date.now()){
  const ts=Date.parse(publishedAt);
  if(!Number.isFinite(ts)||ts>now||day(ts)!==staged.date||day(now)!==staged.date||
    staged.scope!=="IDENTITY_METADATA_ONLY"||staged.decision_eligible!==false||actual.date!==staged.date||
    actual.scope!==staged.scope||actual.decision_eligible!==false||actual.price_eligible!==false)throw Error("ROSTER_RECEIPT_CONTRACT");
  if(!Array.isArray(staged.markets)||!Array.isArray(actual.markets)||staged.markets.length!==2||actual.markets.length!==2||
    staged.markets.some((m,i)=>m.market!==markets[i])||actual.markets.some((m,i)=>m.market!==markets[i]))throw Error("ROSTER_RECEIPT_MARKETS");
  const checks=markets.map((market,i)=>{
    const s=staged.markets[i],a=actual.markets[i],stamp=Date.parse(a.checked_at);
    if(typeof s.ready!=="boolean"||typeof a.ready!=="boolean"||!Number.isInteger(s.count)||!Number.isInteger(a.rows)||
      (s.ready?s.count<floor[market]:s.count!==0)||(a.ready?a.rows<floor[market]||a.source!=="VERIFIED_RELAY":a.rows!==0||a.source!=="UNAVAILABLE")||
      !["FRESH_READ","REUSED","SHARED_INFLIGHT"].includes(a.cache_status)||!Number.isFinite(stamp)||stamp>now||day(stamp)!==staged.date)throw Error("ROSTER_RECEIPT_MARKET_CONTRACT:"+market);
    return {market,expected_count:s.count,observed_count:a.rows,expected_ready:s.ready,observed_ready:a.ready,match:s.ready===a.ready&&s.count===a.rows,
      fresh_after_publication:a.cache_status==="FRESH_READ"&&stamp>=ts,cache_status:a.cache_status,checked_at:a.checked_at};
  });
  const ready=actual.markets.every(m=>m.ready);
  if(staged.ready!==staged.markets.every(m=>m.ready)||actual.ready!==ready||http!==(ready?200:503)||
    actual.status!==(ready?"READY":actual.markets.some(m=>m.ready)?"PARTIAL":"UNAVAILABLE"))throw Error("ROSTER_RECEIPT_STATUS");
  const converged=checks.every(c=>c.match),fresh=checks.every(c=>c.fresh_after_publication);
  return {date:staged.date,status:!converged?"NOT_CONVERGED":!fresh?"MATCHED_NOT_FRESH":ready?"FRESH_FULL_MATCH":actual.markets.some(m=>m.ready)?"FRESH_PARTIAL_MATCH":"FRESH_UNAVAILABLE_MATCH",http_status:http,checks,converged,fresh_after_publication:fresh,
    full_roster_readback:converged&&fresh&&ready,scope:"IDENTITY_METADATA_ONLY",decision_eligible:false,price_eligible:false,cold_isolate_proven:false};
}
export async function readRosterWorkerReceipt(staged:Staged,publishedAt:string,fetcher:typeof fetch=fetch,clock=Date.now){
  // One bounded read of the fixed public Worker endpoint, no quote request or retry.
  const res=await fetcher(URL,{redirect:"manual",signal:AbortSignal.timeout(12_000)});
  if(![200,503].includes(res.status)||!res.body)throw Error("ROSTER_RECEIPT_HTTP_"+res.status);
  const reader=res.body.getReader();let bytes=0;const chunks:Uint8Array[]=[];
  try{while(true){const r=await reader.read();if(r.done)break;bytes+=r.value.length;if(bytes>32_768)throw Error("ROSTER_RECEIPT_BODY_LIMIT");chunks.push(r.value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const body=new Uint8Array(bytes);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length;}
  return assessRosterWorkerReadback(staged,JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body)),res.status,publishedAt,clock());
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const sha=process.env.ROSTER_RELAY_SHA??"",publishedAt=process.env.ROSTER_PUBLISHED_AT??"";
    if(!/^[a-f0-9]{40}$/.test(sha))throw Error("ROSTER_RECEIPT_RELAY_SHA");
    const staged=JSON.parse(await readFile(process.argv[2],"utf8")) as Staged;
    const result=await readRosterWorkerReceipt(staged,publishedAt);
    console.log("AUTONOMOUS_ROSTER_WORKER_RECEIPT",JSON.stringify({relay_sha:sha,published_at:publishedAt,run_id:process.env.GITHUB_RUN_ID,event:process.env.GITHUB_EVENT_NAME,...result}));
    if(!result.full_roster_readback)process.exitCode=1;
  }catch(e){console.log("AUTONOMOUS_ROSTER_WORKER_UNVERIFIED",e instanceof Error?e.message:String(e));process.exitCode=1;}
}
