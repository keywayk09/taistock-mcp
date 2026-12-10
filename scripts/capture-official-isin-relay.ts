import {mkdir,readFile,writeFile,rename} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {loadOfficialIsin,createIsinRelayEnvelope,parseIsinRelayEnvelope,type IsinMarket} from "../src/v6/official-isin-mis.ts";
import {taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";

// Same implementation in the sole scheduled publisher and read-only CI staging.
// This function writes only under the caller's root, never pushes or dispatches.
export async function captureIsinRoster(root:string,market:IsinMarket,date:string,origin=loadOfficialIsin,now=Date.now){
  if(taipeiSnapshotDate(now())!==date)throw Error("ISIN_CAPTURE_REQUEST_DATE");
  const out=join(root,date),path=join(out,"isin-"+market+"-v1.json");
  try{
    const old=await parseIsinRelayEnvelope(JSON.parse(await readFile(path,"utf8")),market,date,undefined,now());
    console.log("ISIN_RELAY_RETAINED",market,date,old.rows.length);
    return old;
  }catch{}
  const roster=await origin(market,date,fetch,45_000);
  const envelope=await createIsinRelayEnvelope(roster,undefined,now());
  await parseIsinRelayEnvelope(envelope,market,date,undefined,now());
  await mkdir(out,{recursive:true});
  await writeFile(path+".tmp",JSON.stringify(envelope)+"\n","utf8");
  await rename(path+".tmp",path);
  // Read back the exact bytes produced by the real writer, not in-memory data.
  const verified=await parseIsinRelayEnvelope(JSON.parse(await readFile(path,"utf8")),market,date,undefined,now());
  console.log("ISIN_RELAY_CAPTURED",market,date,envelope.row_count,envelope.sha256);
  return verified;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=process.argv[2];if(!root)throw Error("relay root required");
  const date=taipeiSnapshotDate(),local=new Date(Date.now()+8*3600000);
  if(local.getUTCDay()===0||local.getUTCDay()===6){console.log("ISIN_RELAY_WEEKEND_SKIP",date);process.exit(0);}
  for(const market of ["tse","otc"] as const){
    try{await captureIsinRoster(root,market,date);}
    catch(e){console.log("ISIN_RELAY_UNAVAILABLE",market,date,e instanceof Error?e.message:String(e));}
  }
}
