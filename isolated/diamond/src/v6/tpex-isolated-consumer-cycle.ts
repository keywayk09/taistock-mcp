import {taipeiSnapshotDate,inspectMarketSnapshotDate} from "./market-snapshot-date.ts";
import {inspectMarketPriceQuality} from "./mis-price-identity.ts";
import {loadTpexMasterSnapshot,persistTpexMasterSnapshot,loadFreshTpexQuotes,
  type TpexMasterSnapshot} from "./tpex-company-master-store.ts";
import {readFamilyCanonicalOhlc} from "./family-ohlc-read-bridge.ts";

type Quote = Parameters<typeof inspectMarketPriceQuality>[0][number] & {symbol:string;last_updated:string|null};
type Master = Parameters<typeof persistTpexMasterSnapshot>[1];
type Target = {GITHUB_DATA_REPO?:string;GITHUB_DATA_BRANCH?:string};

export async function runTpexIsolatedConsumerCycle(
  env: Env & Target,
  target: {repository:string;branch:string},
  dependencies: {
    clock:()=>number;
    isOfficialTradingSession:(date:string)=>Promise<boolean>;
    loadMaster:(date:string)=>Promise<Master>;
    fetchMis:(rows:TpexMasterSnapshot["rows"])=>Promise<Quote[]>;
    readOhlcEnv:Env;
  },
  symbol:string,
) {
  if (!target.repository || !target.branch || /^(main|master|market-data-relay)$/i.test(target.branch)
    || env.GITHUB_DATA_REPO!==target.repository || env.GITHUB_DATA_BRANCH!==target.branch) throw Error("TPEX_ISOLATED_TARGET");
  const now=dependencies.clock();
  const currentDate=taipeiSnapshotDate(now);
  const date=dependencies.sessionDate??currentDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date>currentDate) throw Error("TPEX_CONSUMER_SESSION_DATE");
  if (!/^\d{4,6}$/.test(symbol)) throw Error("TPEX_CONSUMER_SYMBOL");
  if (!await dependencies.isOfficialTradingSession(date)) return {status:"SKIPPED_OFF_SESSION",date};

  const cached=await loadTpexMasterSnapshot(env,date,{now,minimum:900});
  if (!cached) {
    const master=await dependencies.loadMaster(date);
    if (master.session_date!==date||master.rows.length!==900) throw Error("TPEX_CONSUMER_MASTER_SCOPE");
    await persistTpexMasterSnapshot(env,master,900);
  }
  const master=await loadTpexMasterSnapshot(env,date,{now:dependencies.clock(),minimum:900});
  if (!master||master.rows.length!==900) throw Error("TPEX_CONSUMER_MASTER_READBACK");

  // The OHLC read is independent of price coverage and uses its own read-only binding.
  const [mis,ohlc]=await Promise.allSettled([
    loadFreshTpexQuotes(master,dependencies.fetchMis),
    readFamilyCanonicalOhlc(dependencies.readOhlcEnv,{symbol,as_of_date:date}),
  ]);
  const rows=mis.status==="fulfilled"?mis.value:[];
  const identities=new Set(master.rows.map(row=>row.symbol));
  const unique=new Set(rows.map(row=>row.symbol));
  const exact=rows.length>0&&unique.size===rows.length&&rows.every(row=>identities.has(row.symbol))
    &&inspectMarketSnapshotDate(rows,date).current_date_eligible&&(dependencies.sessionDate===date||taipeiSnapshotDate(dependencies.clock())===date);
  // A dependency's TRADE_VERIFIED label is not sufficient by itself. Keep
  // the isolated 98% gate restricted to finite, positive actual-trade fields.
  const strictRows=exact?rows.filter(row=>row.price_status==="TRADE_VERIFIED"
    && typeof row.close==="number"&&Number.isFinite(row.close)&&row.close>0
    && typeof row.change_percent==="number"&&Number.isFinite(row.change_percent)
    && typeof row.trade_volume==="number"&&Number.isFinite(row.trade_volume)&&row.trade_volume>0
    && typeof row.trade_value==="number"&&Number.isFinite(row.trade_value)&&row.trade_value>0):[];
  const verified=inspectMarketPriceQuality(strictRows,0.98,900).verified_price;
  const dateDiagnostics=inspectMarketSnapshotDate(rows,date);
  const misRowsReceived=rows.length;
  const misUniqueSymbols=unique.size;
  const misOutOfRosterRows=rows.filter(row=>!identities.has(row.symbol)).length;
  const misDuplicateSymbols=misRowsReceived-misUniqueSymbols;
  const misTradeVerifiedRows=rows.filter(row=>row.price_status==="TRADE_VERIFIED").length;
  return {status:"ISOLATED_CYCLE",date,master_content_hash:master.content_hash,
    mis_rows_received:misRowsReceived,mis_unique_symbols:misUniqueSymbols,
    mis_out_of_roster_rows:misOutOfRosterRows,mis_duplicate_symbols:misDuplicateSymbols,
    mis_date_status:dateDiagnostics.date_status,mis_observed_dates:dateDiagnostics.observed_dates,
    mis_undated_rows:dateDiagnostics.undated_rows,mis_trade_verified_rows:misTradeVerifiedRows,
    verified_price:verified,threshold:882,price_eligible:verified>=882,
    mis_status:exact?"EXACT_DATE":mis.status==="rejected"?"UNAVAILABLE":"IDENTITY_OR_DATE_UNVERIFIED",
    ohlc_status:ohlc.status==="fulfilled"?ohlc.value.status:"UNAVAILABLE",
    canonical_write_allowed:false};
}
