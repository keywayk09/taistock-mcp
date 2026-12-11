import {lstat,readFile} from "node:fs/promises";
import {parseIsinRelayEnvelope,type IsinMarket,type IsinRoster} from "../src/v6/official-isin-mis.ts";

export type PrIsinCacheResult={status:"NOT_PRESENT"}|{status:"VERIFIED";roster:IsinRoster;size:number};

/** A PR cache only optimizes transport. Absence is valid when a verified
 * publication supplied the roster; a present invalid cache still rejects.
 */
export async function inspectPrIsinCache(file:string,market:IsinMarket,date:string):Promise<PrIsinCacheResult>{
  let stat;
  try{stat=await lstat(file);}
  catch(error){if((error as NodeJS.ErrnoException)?.code==="ENOENT")return {status:"NOT_PRESENT"};throw error;}
  if(!stat.isFile()||stat.size>1_500_000)throw Error("PR_CACHE_FILE");
  const roster=await parseIsinRelayEnvelope(JSON.parse(await readFile(file,"utf8")),market,date);
  return {status:"VERIFIED",roster,size:stat.size};
}
