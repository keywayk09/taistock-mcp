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
    loadMaster:async requested=>{
      const roster=await loadIsinRelayForOfficialTradingDate("otc",requested,fetcher,clock());
      if(roster.publication_date!==requested||roster.rows.length!==EXPECTED)throw Error("TPEX_OFFICIAL_CLOSE_MASTER_NOT_FULL_900");
      return {schema:TPEX_MASTER_SNAPSHOT_SCHEMA,session_date:requested,captured_at:new Date(clock()).toISOString(),source:"TWSE_ISIN_RELAY" as const,primary_error:null,
        rows:roster.rows.map(({symbol,name,sector})=>({symbol,name,sector}))};
    },
    // This branch is wholly independent from MIS. It accepts only the official
    // TPEx round-lot, non-fixed-price completed-session JSON+CSV agreement.
    fetchOfficialClose:async masterRows=>{
      const [json,csv]=await Promise.all([
        probeTpexDaily(date,fetcher,clock,proof),
        loadTpexOfficialClose(date,masterRows.map(row=>row.symbol),fetcher,clock(),proof),
      ]);
      if(json.status!=="OBSERVED"||json.date!==date)throw Error("TPEX_OFFICIAL_CLOSE_JSON_UNAVAILABLE");
      const qualified=qualifyTpexCompletedSession(csv,json.rows,masterRows,date,clock(),900,proof);
      if(qualified.expected_roster_count!==EXPECTED||!qualified.after_close_research_eligible||qualified.rows.length!==qualified.classified)throw Error("TPEX_OFFICIAL_CLOSE_COVERAGE_OR_SCOPE");
      const expectedIds=new Set(masterRows.map(row=>row.symbol));
      if(qualified.rows.some(row=>!expectedIds.has(row.symbol)))throw Error("TPEX_OFFICIAL_CLOSE_MASTER_IDENTITY");
      return {quotes:qualified.rows.map(row=>({
        symbol:row.symbol,source_market:"otc",last_updated:row.last_updated,close:row.close,
        change_percent:row.change_percent,trade_volume:row.trade_volume,
        trade_value:row.trade_value,price_status:row.price_status,
      })),source_receipts:qualified.source_receipts};
    },
    fetchMis:async()=>{throw Error("TPEX_OFFICIAL_CLOSE_MIS_MUST_NOT_BE_CALLED");},
    readOhlcEnv:options.readOhlcEnv??env,
  },symbol);
}
