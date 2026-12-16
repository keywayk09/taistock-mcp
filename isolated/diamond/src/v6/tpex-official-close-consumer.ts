import {loadIsinRelayForOfficialTradingDate} from "./official-isin-roster.ts";
import {TPEX_MASTER_SNAPSHOT_SCHEMA} from "./tpex-company-master-store.ts";
import {resolveLatestTwseTradingDate} from "./twse-trading-calendar-on-demand.ts";
import {probeTpexDaily,qualifyTpexCompletedSession} from "./tpex-official-daily-snapshot.ts";
import {loadTpexOfficialClose} from "./tpex-official-close.ts";
import {runTpexIsolatedConsumerCycle} from "./tpex-isolated-consumer-cycle.ts";

const EXPECTED=900;
/** Date upper bound for choosing a completed session, using Taipei's 14:00 close boundary. */
export function tpexCompletedSessionCalendarAsOf(now:number){
  const local=new Date(now+8*60*60_000);
  const offset=local.getUTCHours()<14?-1:0;
  return new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate()+offset)).toISOString().slice(0,10);
}
/** Keep each official representation observable even when its peer rejects. */
export async function settleTpexOfficialCloseSources<J,C>(loadJson:()=>Promise<J>,loadCsv:()=>Promise<C>){
  // The two transports share the official host. Serialize their bounded reads
  // to avoid simultaneous connection contention; still settle each independently.
  const [json]=await Promise.allSettled([Promise.resolve().then(loadJson)]);
  const [csv]=await Promise.allSettled([Promise.resolve().then(loadCsv)]);
  return {json,csv};
}
export function classifyTpexSourceFailure(error:unknown){
  const message=String(error);
  if(/DATE|SESSION_DATE|ROLLOVER/i.test(message))return "SOURCE_DATE_MISMATCH";
  if(/HTTP_\d{3}/i.test(message))return "SOURCE_HTTP_ERROR";
  if(/TIMEOUT|timed out|AbortError/i.test(message))return "SOURCE_TIMEOUT";
  if(/HEADER|SCHEMA|IDENTITY|ROW|BODY_LIMIT/i.test(message))return "SOURCE_SCHEMA_ERROR";
  if(/EMPTY|BODY/i.test(message))return "SOURCE_EMPTY_RESPONSE";
  return "SOURCE_REQUEST_ERROR";
}
export async function runTpexOfficialCloseConsumer(
  env:Env,
  target:{repository:string;branch:string},
  symbol:string,
  options:{clock?:()=>number;fetcher?:typeof fetch;readOhlcEnv?:Env}={},
) {
  const clock=options.clock??Date.now,fetcher=options.fetcher??fetch;
  const resolved=await resolveLatestTwseTradingDate({as_of:tpexCompletedSessionCalendarAsOf(clock()),fetcher});
  if(resolved.guessed_calendar_day_substitution!==false)throw Error("TPEX_COMPLETED_SESSION_CALENDAR_GUESS");
  const date=resolved.trading_date;
  const proof={trading_date:date,source:resolved.source,guessed_calendar_day_substitution:resolved.guessed_calendar_day_substitution} as const;
  return runTpexIsolatedConsumerCycle(env,target,{
    clock,sessionDate:date,
    isOfficialTradingSession:async requested=>requested===date,
    // Reuse the same-session immutable CAS record when present; cold-start
    // only from the existing exact-date, hash-verified official ISIN relay.
    loadMaster:async requested=>{
      if(requested!==date)throw Error("TPEX_COMPLETED_SESSION_MASTER_DATE");
      const roster=await loadIsinRelayForOfficialTradingDate("otc",requested,fetcher,clock());
      if(roster.publication_date!==requested||roster.rows.length!==EXPECTED)throw Error("TPEX_CONSUMER_MASTER_NOT_FULL_900");
      return {schema:TPEX_MASTER_SNAPSHOT_SCHEMA,session_date:requested,
        captured_at:new Date(clock()).toISOString(),source:"TWSE_ISIN_RELAY" as const,
        primary_error:null,rows:roster.rows.map(({symbol,name,sector})=>({symbol,name,sector}))};
    },
    // Each request is settled independently: one source failure must not erase
    // the successful source's digest, date, error state, or per-symbol coverage.
    fetchOfficialClose:async masterRows=>{
      const sourceResults=await settleTpexOfficialCloseSources(
        ()=>probeTpexDaily(date,fetcher,clock,proof),
        ()=>loadTpexOfficialClose(date,masterRows.map(row=>row.symbol),fetcher,clock(),proof),
      );
      const json=sourceResults.json.status==="fulfilled"?sourceResults.json.value:null;
      const csv=sourceResults.csv.status==="fulfilled"?sourceResults.csv.value:null;
      const jsonObserved=json?.status==="OBSERVED"&&json.date===date;
      const csvObserved=!!csv&&csv.date===date;
      const jsonError=sourceResults.json.status==="rejected"?String(sourceResults.json.reason)
        :json?.status==="UNOBSERVABLE"?json.error:!jsonObserved?String(json?.status??"JSON_SOURCE_UNAVAILABLE"):null;
      const csvError=sourceResults.csv.status==="rejected"?String(sourceResults.csv.reason)
        :!csvObserved?(!csv?"CSV_SOURCE_UNAVAILABLE":"CSV_SOURCE_DATE_MISMATCH"):null;
      const source_receipts={
        json_sha256:jsonObserved?json.sha256:null,
        csv_sha256:csvObserved?(csv.source_sha256??null):null,
        json:{status:jsonObserved?"OBSERVED":json?.status??"REJECTED",requested_date:date,source_date:json?.status==="OBSERVED"?json.date:null,
          url:json&&"url" in json?json.url:null,bytes:json&&"bytes" in json?json.bytes:null,
          sha256:jsonObserved?json.sha256:null,error_class:jsonError?classifyTpexSourceFailure(jsonError):null,error:jsonError},
        csv:{status:csvObserved?"OBSERVED":"REJECTED",requested_date:date,source_date:csv?.date??null,
          url:csv?.source_url??null,bytes:csv?.bytes??null,sha256:csvObserved?(csv.source_sha256??null):null,
          error_class:csvError?classifyTpexSourceFailure(csvError):null,error:csvError},
      };
      const jsonRows=jsonObserved?json.rows:new Map();
      const csvRows=csvObserved?new Map(csv.rows.map(row=>[row.symbol,row])):new Map();
      let qualified:ReturnType<typeof qualifyTpexCompletedSession>|null=null;
      let qualificationError:string|null=null;
      if(jsonObserved&&csvObserved){
        try{
          qualified=qualifyTpexCompletedSession(csv,jsonRows,masterRows,date,clock(),EXPECTED,proof,
            {json_sha256:json.sha256,csv_sha256:csv.source_sha256??null});
        }catch(error){qualificationError=String(error);}
      }
      const verifiedSymbols=new Set(qualified?.verified_symbols??[]);
      const noTradeSymbols=new Set(qualified?.no_trade_symbols??[]);
      const mismatched=new Map((qualified?.mismatched??[]).map(row=>[row.symbol,row.reason]));
      const missing=new Set(qualified?.missing??[]);
      const symbol_coverage=masterRows.map(row=>{
        const j=jsonRows.get(row.symbol),c=csvRows.get(row.symbol);
        const csvStatus=c?.status??(csv?.missing.includes(row.symbol)?"MISSING":csv?.invalid.includes(row.symbol)?"INVALID":csvObserved?"UNCLASSIFIED":"SOURCE_UNAVAILABLE");
        const dualStatus=verifiedSymbols.has(row.symbol)?"MATCHED_TRADE":noTradeSymbols.has(row.symbol)?"MATCHED_NO_TRADE":
          mismatched.has(row.symbol)?"MISMATCH:"+mismatched.get(row.symbol):missing.has(row.symbol)?"MISSING_SOURCE_ROW":
          jsonObserved&&csvObserved?"NOT_CLASSIFIED":"NOT_COMPARABLE";
        return {symbol:row.symbol,json_status:j?.classification??(jsonObserved?"MISSING":"SOURCE_UNAVAILABLE"),csv_status:csvStatus,dual_status:dualStatus};
      });
      const count=(values:string[],value:string)=>values.filter(x=>x===value).length;
      const source_coverage={
        expected:masterRows.length,
        json:{rows:jsonRows.size,verified:count(symbol_coverage.map(x=>x.json_status),"VERIFIED"),no_trade:count(symbol_coverage.map(x=>x.json_status),"NO_TRADE")},
        csv:{rows:csvRows.size,verified:count(symbol_coverage.map(x=>x.csv_status),"CLOSE_VERIFIED"),no_trade:count(symbol_coverage.map(x=>x.csv_status),"NO_TRADE")},
        dual:{verified:verifiedSymbols.size,no_trade:noTradeSymbols.size,missing:qualified?.missing.length??masterRows.length,
          mismatched:qualified?.mismatched.length??0,eligible:!!qualified?.after_close_research_eligible},
      };
      const failure_class=jsonError?source_receipts.json.error_class:csvError?source_receipts.csv.error_class:
        qualificationError?classifyTpexSourceFailure(qualificationError):qualified?.after_close_research_eligible?null:"COVERAGE_BELOW_882";
      const quotes=qualified?.symbol_rows.map(row=>({
        symbol:row.symbol,source_market:"otc",last_updated:row.last_updated,close:row.close,
        change_percent:row.change_percent,trade_volume:row.trade_volume,
        trade_value:row.trade_value,price_status:row.price_status,
      }))??[];
      return {quotes,source_receipts,dual_source_qualified:!!qualified,
        diagnostics:{date,expected_roster_count:masterRows.length,failure_class,source_coverage,symbol_coverage,
          // Preserve only actually matched rows for offline GPT analysis.
          // This diagnostic output never authorizes a production or live decision.
          matched_daily_rows:qualified?.symbol_rows??[],
          canonical_write_allowed:false as const,intraday_eligible:false as const,decision_eligible:false as const}};
    },
    fetchMis:async()=>{throw Error("TPEX_OFFICIAL_CLOSE_MIS_MUST_NOT_BE_CALLED");},
    readOhlcEnv:options.readOhlcEnv??env,
  },symbol);
}
