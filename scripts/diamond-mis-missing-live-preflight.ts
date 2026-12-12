import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {loadMisRowsWithIdentityRecovery} from "../src/v6/mis-row-identity-recovery.ts";
import {normalizeMisOtcRow,inspectMarketPriceQuality} from "../src/v6/mis-price-identity.ts";
import {inspectMarketSnapshotDate,taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";
import {marketPriceCoverage} from "../src/v6/market-price-coverage.ts";
import {loadTpexTradeStatus} from "../src/v6/tpex-trade-status.ts";
import {resolveLatestTwseTradingDate} from "../src/v6/twse-trading-calendar-on-demand.ts";
import {TPEX_OFFICIAL_CLOSE_URL,decodeTpexOfficialClose,parseTpexOfficialClose} from "../src/v6/tpex-official-close.ts";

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
const rawBySymbol=new Map<string,Raw>();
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
    for(const row of rawRows)if(String(row.c??"").trim())rawBySymbol.set(String(row.c).trim(),row);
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
const closeResponse=await fetch(TPEX_OFFICIAL_CLOSE_URL,{redirect:"manual",signal:AbortSignal.timeout(10_000),headers:{Accept:"text/csv,*/*","User-Agent":"taistock-mcp-stable-market/1.0"}});
if(closeResponse.status!==200||!closeResponse.body)throw Error("TPEX_HISTORICAL_CLOSE_HTTP_"+closeResponse.status);
const closeReader=closeResponse.body.getReader(),closeChunks:Uint8Array[]=[];let closeBytes=0;
try{while(true){const {done,value}=await closeReader.read();if(done)break;closeBytes+=value.byteLength;if(closeBytes>4_000_000)throw Error("TPEX_HISTORICAL_CLOSE_BODY_LIMIT");closeChunks.push(value);}}
finally{await closeReader.cancel().catch(()=>{});closeReader.releaseLock();}
const closeRaw=new Uint8Array(closeBytes);let closeOffset=0;for(const chunk of closeChunks){closeRaw.set(chunk,closeOffset);closeOffset+=chunk.byteLength;}
const closeEvidence=parseTpexOfficialClose(decodeTpexOfficialClose(closeRaw),date,symbols);
const misVerified=new Set(result.rows.filter(r=>r.price_status==="TRADE_VERIFIED").map(r=>r.symbol));
const officialCloseVerified=new Set(closeEvidence.rows.filter(r=>r.status==="CLOSE_VERIFIED").map(r=>r.symbol));
const suspendedSet=new Set(result.official_suspended_missing);
const eligiblePriceDenominator=symbols.length-suspendedSet.size;
const historicalPriceSymbols=new Set([...misVerified,...officialCloseVerified].filter(s=>!suspendedSet.has(s)));
const historicalPriceCoverage=eligiblePriceDenominator?historicalPriceSymbols.size/eligiblePriceDenominator:0;
const misUnknown=result.rows.filter(r=>!misVerified.has(r.symbol)).map(r=>({symbol:r.symbol,mis_price_status:r.price_status,mis_z:String(rawBySymbol.get(r.symbol)?.z??""),mis_volume:rawBySymbol.get(r.symbol)?.v??null,official_close:closeEvidence.rows.find(c=>c.symbol===r.symbol)?.close??null,official_close_status:closeEvidence.rows.find(c=>c.symbol===r.symbol)?.status??"MISSING"}));
const historicalPriceEvidenceReady=historicalPriceCoverage>=0.98;
const snapshotDateQuality=inspectMarketSnapshotDate(result.rows,date);
const dateQuality={...snapshotDateQuality,as_of_date:asOf,official_trading_date:date,historical_session:date!==asOf,expected_trade_date_match:snapshotDateQuality.date_status==="EXACT_DATE",current_date_eligible:date===asOf&&snapshotDateQuality.date_status==="EXACT_DATE"};
const priceQuality=inspectMarketPriceQuality(result.rows);
const ratio=result.rows.length/symbols.length;
const volumeCount=result.rows.filter(r=>r.trade_volume!==null).length;
const priceCoverage=marketPriceCoverage({requested:symbols.length,verifiedPrice:priceQuality.verified_price,noTrade:priceQuality.no_trade});
const coverageReady=result.errors.length===0&&ratio>=0.98&&dateQuality.expected_trade_date_match&&volumeCount/symbols.length>=0.98;
const livePriceReady=coverageReady&&dateQuality.current_date_eligible&&priceCoverage.trade_price_eligible;
console.log("CANDIDATE_MIS_ATTEMPTS",JSON.stringify(attempts));
console.log("CANDIDATE_MIS_RECOVERY",JSON.stringify({date,requested:symbols.length,accepted:result.rows.length,ratio,raw_count:result.raw_count,calls:result.calls,remaining:result.remaining,errors:result.errors,diagnostics:result.fallback_errors,date_quality:dateQuality,price_quality:priceQuality,price_ratio_of_requested:priceCoverage.trade_price_coverage,trade_price_coverage:priceCoverage.trade_price_coverage,classification_coverage:priceCoverage.classification_coverage,price_coverage_counts:{verified_trade_price:priceCoverage.verified_price,no_trade:priceCoverage.no_trade,classified:priceCoverage.classified},volume_ratio_of_requested:volumeCount/symbols.length,coverage_eligible:coverageReady,live_price_eligible:livePriceReady,official_close_sha256:createHash("sha256").update(closeRaw).digest("hex"),official_close_source:TPEX_OFFICIAL_CLOSE_URL,official_close_date:closeEvidence.date,official_close_verified:closeEvidence.verified_close,official_close_no_trade:closeEvidence.explicit_no_trade.length,official_close_missing:closeEvidence.missing,official_close_invalid:closeEvidence.invalid,historical_price_denominator:eligiblePriceDenominator,historical_price_verified:historicalPriceSymbols.size,historical_price_coverage:historicalPriceCoverage,historical_price_evidence_eligible:historicalPriceEvidenceReady,historical_price_scope:"EXPLICIT_COMPLETED_SESSION_ONLY; not live eligibility",mis_unknown_symbol_evidence:misUnknown,missing_4804:result.remaining.includes("4804"),official_suspended_missing:result.official_suspended_missing,unknown_missing:result.unknown_missing,trade_status_date:result.trade_status_date,scope:"100 fixed symbols; actual MIS + official historical TPEx completed-session prices; no Worker deployment"}));
if(!coverageReady||!historicalPriceEvidenceReady)process.exitCode=1;
