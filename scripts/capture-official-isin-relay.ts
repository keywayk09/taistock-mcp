import {mkdir,readFile,writeFile,rename} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {execFile} from "node:child_process";
import {loadOfficialIsin,createIsinRelayEnvelope,parseIsinRelayEnvelope,ISIN_ROOT,ISIN_MAX_BYTES,type IsinMarket} from "../src/v6/official-isin-roster.ts";
import {taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";

// Hosted runner only. One request, same official URL, no redirects or retries.
// An incomplete body must never become a verified relay envelope.
export type IsinCurlRun=(args:string[],timeout:number,maxBuffer:number)=>Promise<Uint8Array>;
const runCurl:IsinCurlRun=(args,timeout,maxBuffer)=>new Promise((resolve,reject)=>{
  execFile("curl",args,{encoding:"buffer",timeout,maxBuffer},(error,stdout)=>{
    if(error){reject(Error("ISIN_CURL_TRANSFER_FAILED:"+String(error.code??error.name)));return;}
    resolve(Uint8Array.from(stdout));
  });
});
export function createHostedIsinFetcher(run:IsinCurlRun=runCurl):typeof fetch {
  return async(input)=>{
    const url=String(input);
    if(url!==ISIN_ROOT+"2"&&url!==ISIN_ROOT+"4")throw Error("ISIN_CURL_ENDPOINT");
    const args=["--silent","--show-error","--connect-timeout","4","--max-time","45",
      "--max-filesize",String(ISIN_MAX_BYTES),"--proto","=https","--compressed",
      "--user-agent","taistock-mcp-stable-market/1.0","--header","Accept: text/html",
      "--header","Accept-Language: zh-TW,zh;q=0.9","--write-out","\\n%{http_code}",url];
    const raw=await run(args,47_000,ISIN_MAX_BYTES+1024);
    const end=raw.length-4;
    const statusText=new TextDecoder().decode(raw.subarray(end+1));
    if(end<1||raw[end]!==10||!/^[1-5]\d{2}$/.test(statusText))throw Error("ISIN_CURL_HTTP_TRAILER");
    const status=Number(statusText);
    if(status!==200)throw Error("ISIN_HTTP_"+status);
    if(end>ISIN_MAX_BYTES)throw Error("ISIN_BODY_LIMIT");
    return new Response(Uint8Array.from(raw.subarray(0,end)),{status:200,headers:{"Content-Type":"text/html"}});
  };
}
const hostedFetcher=createHostedIsinFetcher();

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
  const roster=await origin(market,date,hostedFetcher,45_000);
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

// Read-only acceptance of independently verified identity metadata. No quotes,
// no trade permission, no second network fetch; a partial publication is not READY.
export async function verifyStagedIsinRosters(root:string,date:string,now=Date.now){
  const markets=await Promise.all((["tse","otc"] as const).map(async market=>{
    try{
      const roster=await parseIsinRelayEnvelope(JSON.parse(await readFile(join(root,date,"isin-"+market+"-v1.json"),"utf8")),market,date,undefined,now());
      return {market,ready:true,count:roster.rows.length};
    }catch(e){return {market,ready:false,count:0,error:e instanceof Error?e.message:String(e)};}
  }));
  return {date,ready:markets.every(m=>m.ready),markets,scope:"IDENTITY_METADATA_ONLY",decision_eligible:false as const};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=process.argv[2];if(!root)throw Error("relay root required");
  const date=taipeiSnapshotDate(),local=new Date(Date.now()+8*3600000);
  if(local.getUTCDay()===0||local.getUTCDay()===6){console.log("ISIN_RELAY_WEEKEND_SKIP",date);process.exit(0);}
  if(process.argv[3]==="--verify-only"){
    const result=await verifyStagedIsinRosters(root,date);
    console.log("ISIN_ROSTER_STAGED_VERIFICATION",JSON.stringify(result));
    if(process.env.ROSTER_STAGED_RECEIPT)await writeFile(process.env.ROSTER_STAGED_RECEIPT,JSON.stringify(result)+"\n","utf8");
    if(!result.ready)process.exitCode=1;
  }else for(const market of ["tse","otc"] as const){
    try{await captureIsinRoster(root,market,date);}
    catch(e){console.log("ISIN_RELAY_UNAVAILABLE",market,date,e instanceof Error?e.message:String(e));}
  }
}
