import {mkdir,readFile,writeFile,rename} from "node:fs/promises";
import {join} from "node:path";
import {loadOfficialIsin,createIsinRelayEnvelope,parseIsinRelayEnvelope} from "../src/v6/official-isin-mis.ts";
import {taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";

const root=process.argv[2];if(!root)throw Error("relay root required");
const date=taipeiSnapshotDate();
const local=new Date(Date.now()+8*3600000);
if(local.getUTCDay()===0||local.getUTCDay()===6){console.log("ISIN_RELAY_WEEKEND_SKIP",date);process.exit(0);}
const out=join(root,date);
for(const market of ["tse","otc"] as const){
  const path=join(out,"isin-"+market+"-v1.json");
  try{
    try{
      const old=await parseIsinRelayEnvelope(JSON.parse(await readFile(path,"utf8")),market,date);
      console.log("ISIN_RELAY_RETAINED",market,date,old.rows.length);continue;
    }catch{}
    // Hosted writer has a separate bounded 45s transport budget. Same parser
    // as production; never derive date from this job's clock instead of HTML.
    const roster=await loadOfficialIsin(market,date,fetch,45_000);
    const envelope=await createIsinRelayEnvelope(roster);
    await parseIsinRelayEnvelope(envelope,market,date);
    await mkdir(out,{recursive:true});
    await writeFile(path+".tmp",JSON.stringify(envelope)+"\n","utf8");
    await rename(path+".tmp",path);
    console.log("ISIN_RELAY_CAPTURED",market,date,envelope.row_count,envelope.sha256);
  }catch(e){console.log("ISIN_RELAY_UNAVAILABLE",market,date,e instanceof Error?e.message:String(e));}
}
