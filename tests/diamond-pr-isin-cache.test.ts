import assert from "node:assert/strict";
import {mkdir,mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {createIsinRelayEnvelope,type IsinCompany} from "../src/v6/official-isin-roster.ts";
import {inspectPrIsinCache} from "../scripts/pr-isin-cache.ts";
import {taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";

const root=await mkdtemp(join(process.cwd(),"validation-logs/pr-isin-cache-test-"));
try{
  const date=taipeiSnapshotDate(),now=Date.now(),file=join(root,date,"isin-otc-v1.json");
  assert.deepEqual(await inspectPrIsinCache(file,"otc",date),{status:"NOT_PRESENT"});
  await mkdir(join(root,date),{recursive:true});
  const rows:IsinCompany[]=Array.from({length:881},(_,i)=>({
    symbol:String(1000+i),name:"Company"+i,sector:"24",isin:"TW"+String(i).padStart(9,"0")+"0",
    listing_date:date,market_label:"上櫃",cfi:"ESVUFR",
  }));
  const envelope=await createIsinRelayEnvelope({market:"otc",publication_date:date,rows,source:"OFFICIAL_HTML"},undefined,now);
  await writeFile(file,JSON.stringify(envelope),"utf8");
  const verified=await inspectPrIsinCache(file,"otc",date);
  assert.equal(verified.status,"VERIFIED");
  if(verified.status==="VERIFIED"){assert.equal(verified.roster.rows.length,881);assert.equal(verified.size,(await (await import("node:fs/promises")).stat(file)).size);}
  await writeFile(file,"{}","utf8");
  await assert.rejects(inspectPrIsinCache(file,"otc",date),/ISIN_RELAY_IDENTITY/);
  console.log("PR roster cache optional absence, exact-date verification, and malformed-cache rejection: PASS");
}finally{await rm(root,{recursive:true,force:true});}
