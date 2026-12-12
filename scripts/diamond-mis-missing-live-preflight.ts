import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {loadMisRowsWithIdentityRecovery} from "../src/v6/mis-row-identity-recovery.ts";
import {normalizeMisOtcRow,inspectMarketPriceQuality} from "../src/v6/mis-price-identity.ts";
import {inspectMarketSnapshotDate,taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";
import {marketPriceCoverage} from "../src/v6/market-price-coverage.ts";
import {loadTpexTradeStatus} from "../src/v6/tpex-trade-status.ts";
import {resolveLatestTwseTradingDate} from "../src/v6/twse-trading-calendar-on-demand.ts";

const run=promisify(execFile);
const asOf=taipeiSnapshotDate();
const dateResolution=await resolveLatestTwseTradingDate({as_of:asOf});
const date=dateResolution.trading_date;
console.log("CANDIDATE_MIS_DATE_RESOLUTION",JSON.stringify(dateResolution));
// Exact 100 symbols from original run 48470477786, including its missing 4804.
const symbols="1240 1570 1777 1815 2035 2221 2724 2751 2938 3073 3105 3115 3162 3206 3226 3264 3289 3317 3357 3402 3467 3498 3523 3551 3580 3624 3664 3693 4109 4127 4157 4174 4304 4420 4513 4541 4563 4711 4743 4804 4924 4971 5013 5211 5251 5299 5324 5356 5426 5460 5487 5516 5601 5902 6026 6121 6134 6151 6170 6187 6207 6222 6237 6263 6274 6290 6425 6474 6506 6530 6560 6584 6613 6642 6679 6708 6733 6767 6825 6859 6895 6925 6982 7642 7717 7751 7794 7828 8034 8050 8074 8088 8109 8234 8299 8409 8433 8472 8924 8936".split(" ");
/* The list is deliberately pinned to the original 100-stock experiment.
 * Guard the exact population rather than silently changing the sample. */
if(symbols.length!==100||new Set(symbols).size!==100)throw Error("SAMPLE_IDENTITY");
const batches=Array.from({length:4},(_,i)=>symbols.slice(i*25,(i+1)*25));
type Raw=Record<string,unknown>;
const attempts:{symbols:string[];timeout_ms:number;elapsed_ms:number;rows?:number;empty?:number;error?:string}[]=[];
async function load(codes:string[],timeout:number):Promise<Raw[]>{
  const start=Date.now(),entry={symbols:[...codes],timeout_ms:timeout,elapsed_ms:0} as typeof attempts[number];
  attempts.push(entry);
  try{
    const url=new URL("https://mis.twse.com.tw/stock/api/getStockInfo.jsp");
    url.searchParams.set("ex_ch",codes.map(c=>"otc_"+c+".tw").join("|"));
    url.searchParams.set("json","1");url.searchParams.set("delay","0");url.searchParams.set("_",String(Date.now()));
    const {stdout}=await run("curl",["--silent","--show-error","--max-time",String(timeout/1000),"--max-filesize","2000000","--header","Accept: application/json,text/plain,*/*","--header","Accept-Language: zh-TW,zh;q=0.9,en;q=0.8","--referer","https://mis.twse.com.tw/stock/index.jsp","--user-agent","taistock-mcp-stable-market/1.0 (+https://github.com/keywayk09/taistock-mcp)","--write-out","\n%{http_code}",url.toString()],{maxBuffer:2_100_000,timeout:timeout+1000});
    const end=stdout.lastIndexOf("\n");
    const status=Number(stdout.slice(end+1));
    if(status!==200)throw Error("TWSE MIS OTC HTTP "+status+": preflight");
    const body=JSON.parse(stdout.slice(0,end));
    if(String(body?.rtcode??"")!=="0000"||!Array.isArray(body.msgArray)||body.msgArray.some((r:unknown)=>!r||typeof r!=="object"||Array.isArray(r)))throw Error("MIS_SCHEMA");
    // Retain public price identity fields of the SAME bounded response, no extra request.
    // Missing keys stay absent; string/number/null values are not normalized.
    const keys=["c","ch","ex","d","t","z","pz","y","o","h","l","v","tv","a","b"] as const;
    const rawRows=body.msgArray.map((row:Raw)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]])));
    const evidence=JSON.stringify({requested:codes,received_at:new Date().toISOString(),http_status:status,body_sha256:createHash("sha256").update(stdout.slice(0,end),"utf8").digest("hex"),rows:rawRows});
    if(rawRows.length<=50 && Buffer.byteLength(evidence,"utf8")<=65536)console.log("CANDIDATE_MIS_RAW_PRICE_FIELDS",evidence);
    else console.log("CANDIDATE_MIS_RAW_PRICE_FIELDS_HOLD",JSON.stringify({requested:codes,row_count:rawRows.length,reason:"EVIDENCE_SIZE_LIMIT"}));
    entry.rows=body.msgArray.length;
    entry.empty=body.msgArray.filter((r:Raw)=>String(r.c??"").trim()==="").length;
    return body.msgArray;
  }catch(e){
    entry.error=e instanceof Error?e.message.slice(0,180):String(e).slice(0,180);
    if((e as {code?:unknown})?.code===28)throw new DOMException("curl timeout","TimeoutError");
    throw e;
  }finally{entry.elapsed_ms=Date.now()-start;}
}
const result=await loadMisRowsWithIdentityRecovery(batches,2,load,r=>normalizeMisOtcRow(r,{symbol:String(r.c??""),name:String(r.n??r.nf??""),sector:""}),"otc",date,Date.now,loadTpexTradeStatus);
const dateQuality=inspectMarketSnapshotDate(result.rows,date);
const priceQuality=inspectMarketPriceQuality(result.rows);
const ratio=result.rows.length/symbols.length;
const volumeCount=result.rows.filter(r=>r.trade_volume!==null).length;
const priceCoverage=marketPriceCoverage({requested:symbols.length,verifiedPrice:priceQuality.verified_price,noTrade:priceQuality.no_trade});
const coverageReady=result.errors.length===0&&ratio>=0.98&&dateQuality.current_date_eligible&&volumeCount/symbols.length>=0.98;
const priceReady=coverageReady&&priceCoverage.trade_price_eligible;
console.log("CANDIDATE_MIS_ATTEMPTS",JSON.stringify(attempts));
console.log("CANDIDATE_MIS_RECOVERY",JSON.stringify({date,requested:symbols.length,accepted:result.rows.length,ratio,raw_count:result.raw_count,calls:result.calls,remaining:result.remaining,errors:result.errors,diagnostics:result.fallback_errors,date_quality:dateQuality,price_quality:priceQuality,price_ratio_of_requested:priceCoverage.trade_price_coverage,trade_price_coverage:priceCoverage.trade_price_coverage,classification_coverage:priceCoverage.classification_coverage,price_coverage_counts:{verified_trade_price:priceCoverage.verified_price,no_trade:priceCoverage.no_trade,classified:priceCoverage.classified},volume_ratio_of_requested:volumeCount/symbols.length,coverage_eligible:coverageReady,price_eligible:priceReady,missing_4804:result.remaining.includes("4804"),official_suspended_missing:result.official_suspended_missing,unknown_missing:result.unknown_missing,trade_status_date:result.trade_status_date,scope:"100 fixed symbols; actual candidate logic via GitHub runner, not Worker deployment"}));
if(!coverageReady||!priceReady)process.exitCode=1;
