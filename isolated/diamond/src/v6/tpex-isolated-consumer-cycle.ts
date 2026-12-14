import {taipeiSnapshotDate,inspectMarketSnapshotDate} from "./market-snapshot-date.ts";
import {inspectMarketPriceQuality} from "./mis-price-identity.ts";
import {loadTpexMasterSnapshot,persistTpexMasterSnapshot,loadFreshTpexQuotes,
  type TpexMasterSnapshot} from "./tpex-company-master-store.ts";
import {readFamilyCanonicalOhlc} from "./family-ohlc-read-bridge.ts";

type Quote = Parameters<typeof inspectMarketPriceQuality>[0][number] & {symbol:string;last_updated:string|null};
type Master = Parameters<typeof persistTpexMasterSnapshot>[1];
type Target = {GITHUB_DATA_REPO?:string;GITHUB_DATA_BRANCH?:string};
type OfficialCloseRead={quotes:Quote[];source_receipts:{json_sha256:string|null;csv_sha256:string|null;json?:Record<string,unknown>;csv?:Record<string,unknown>};dual_source_qualified?:boolean;diagnostics?:{failure_class:string|null;[key:string]:unknown}};

export async function runTpexIsolatedConsumerCycle(
  env: Env & Target,
  target: {repository:string;branch:string},
  dependencies: {
    clock:()=>number;
    isOfficialTradingSession:(date:string)=>Promise<boolean>;
    loadMaster:(date:string)=>Promise<Master>;
    fetchMis:(rows:TpexMasterSnapshot["rows"])=>Promise<Quote[]>;
    fetchOfficialClose?:(rows:TpexMasterSnapshot["rows"],date:string)=>Promise<OfficialCloseRead>;
    sessionDate?:string;
    readOhlcEnv:Env;
  },
  symbol:string,
) {
  if (!target.repository || !target.branch || /^(main|master|market-data-relay)$/i.test(target.branch)
    || env.GITHUB_DATA_REPO!==target.repository || env.GITHUB_DATA_BRANCH!==target.branch) throw Error("TPEX_ISOLATED_TARGET");
  const now=dependencies.clock();
  const currentDate=taipeiSnapshotDate(now);
  const date=dependencies.sessionDate??currentDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>currentDate) throw Error("TPEX_CONSUMER_SESSION_DATE");
  if (!/^\d{4,6}$/.test(symbol)) throw Error("TPEX_CONSUMER_SYMBOL");
  if (!await dependencies.isOfficialTradingSession(date)) return {status:"SKIPPED_OFF_SESSION",date};

  // Completed-session reads may reuse the immutable identity snapshot for the
  // same officially resolved date. This does not relax quote freshness or any
  // MIS/live-source path; the store key still binds the exact session date.
  const masterMaxAgeMs=dependencies.fetchOfficialClose?30*24*60*60_000:undefined;
  const cached=await loadTpexMasterSnapshot(env,date,{now,minimum:900,maxAgeMs:masterMaxAgeMs});
  if (!cached) {
    const master=await dependencies.loadMaster(date);
    if (master.session_date!==date||master.rows.length!==900) throw Error("TPEX_CONSUMER_MASTER_SCOPE");
    await persistTpexMasterSnapshot(env,master,900);
  }
  const master=await loadTpexMasterSnapshot(env,date,{now:dependencies.clock(),minimum:900,maxAgeMs:masterMaxAgeMs});
  if (!master||master.rows.length!==900) throw Error("TPEX_CONSUMER_MASTER_READBACK");

  // The OHLC read is independent of price coverage and uses its own read-only binding.
  const source=dependencies.fetchOfficialClose?"TPEX_OFFICIAL_CLOSE":"MIS";
  const [prices,ohlc]=await Promise.allSettled([
    dependencies.fetchOfficialClose?dependencies.fetchOfficialClose(master.rows,date):loadFreshTpexQuotes(master,dependencies.fetchMis),
    readFamilyCanonicalOhlc(dependencies.readOhlcEnv,{symbol,as_of_date:date}),
  ]);
  const rows=prices.status==="fulfilled"?(Array.isArray(prices.value)?prices.value:(prices.value as OfficialCloseRead).quotes):[];
  const sourceReceipts=prices.status==="fulfilled"&&!Array.isArray(prices.value)?(prices.value as OfficialCloseRead).source_receipts:null;
  const identities=new Set(master.rows.map(row=>row.symbol));
  const unique=new Set(rows.map(row=>row.symbol));
  const exact=rows.length>0&&unique.size===rows.length&&rows.every(row=>identities.has(row.symbol))
    &&inspectMarketSnapshotDate(rows,date).current_date_eligible&&(dependencies.sessionDate===date||taipeiSnapshotDate(dependencies.clock())===date);
  // A dependency's TRADE_VERIFIED label is not sufficient by itself. Keep
  // the isolated 98% gate restricted to finite, positive actual-trade fields.
  const dualSourceQualified=source==="MIS"||(prices.status==="fulfilled"&&Array.isArray(prices.value)?true:(prices.status==="fulfilled"&&(prices.value as OfficialCloseRead).dual_source_qualified!==false));
  const strictRows=exact&&dualSourceQualified?rows.filter(row=>row.price_status==="TRADE_VERIFIED"
    && typeof row.close==="number"&&Number.isFinite(row.close)&&row.close>0
    && typeof row.change_percent==="number"&&Number.isFinite(row.change_percent)
    && typeof row.trade_volume==="number"&&Number.isFinite(row.trade_volume)&&row.trade_volume>0
    && typeof row.trade_value==="number"&&Number.isFinite(row.trade_value)&&row.trade_value>0):[];
  const verified=inspectMarketPriceQuality(strictRows,0.98,900).verified_price;
  return {status:"ISOLATED_CYCLE",date,master_content_hash:master.content_hash,
    verified_price:verified,threshold:882,price_eligible:verified>=882,
    price_source:source,
    source_receipts:sourceReceipts,
    source_diagnostics:source==="TPEX_OFFICIAL_CLOSE"&&prices.status==="fulfilled"&&!Array.isArray(prices.value)?(prices.value as OfficialCloseRead).diagnostics??null:null,
    price_status:!dualSourceQualified?(prices.status==="fulfilled"?(prices.value as OfficialCloseRead).diagnostics?.failure_class??"DUAL_SOURCE_UNQUALIFIED":"UNAVAILABLE"):exact?"EXACT_DATE":prices.status==="rejected"?"UNAVAILABLE":"IDENTITY_OR_DATE_UNVERIFIED",
    mis_status:source==="MIS"?(exact?"EXACT_DATE":prices.status==="rejected"?"UNAVAILABLE":"IDENTITY_OR_DATE_UNVERIFIED"):"NOT_CALLED",
    ohlc_status:ohlc.status==="fulfilled"?ohlc.value.status:"UNAVAILABLE",
    canonical_write_allowed:false};
}
