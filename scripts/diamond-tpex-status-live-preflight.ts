import {loadTpexTradeStatus} from "../src/v6/tpex-trade-status.ts";
import {taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";
import {resolveLatestTwseTradingDate} from "../src/v6/twse-trading-calendar-on-demand.ts";
import {loadMisRowsWithIdentityRecovery} from "../src/v6/mis-row-identity-recovery.ts";
import {normalizeMisOtcRow} from "../src/v6/mis-price-identity.ts";
const asOf=taipeiSnapshotDate();
const dateResolution=await resolveLatestTwseTradingDate({as_of:asOf});
const date=dateResolution.trading_date;
const evidence=await loadTpexTradeStatus(date);
console.log("CANDIDATE_TPEX_DATE_RESOLUTION",JSON.stringify(dateResolution));
console.log("CANDIDATE_TPEX_STATUS",JSON.stringify(evidence));
if(!evidence.suspended.includes("4804"))throw Error("4804_NOT_CURRENTLY_CONFIRMED_SUSPENDED");
// Actual official status + captured missing-row shape replay, not live MIS.
const codes=["3624","4804"];
const result=await loadMisRowsWithIdentityRecovery([codes],1,async c=>{
  if(c.length!==2)throw Error("UNEXPECTED_RETRY");
  return [{c:"3624",ex:"otc",d:date.replaceAll("-",""),z:"-",v:"100"},{c:"",z:"-"}];
},r=>normalizeMisOtcRow(r,{symbol:String(r.c),name:"Fixture",sector:""}),"otc",date,Date.now,async()=>evidence);
console.log("CANDIDATE_TPEX_STATUS_REPLAY",JSON.stringify({calls:result.calls,rows:result.rows.length,remaining:result.remaining,official_suspended_missing:result.official_suspended_missing,unknown_missing:result.unknown_missing,denominator:codes.length,fixture_only:true}));
if(result.calls!==1||result.rows.length!==1||result.official_suspended_missing.join(",")!=="4804"||result.remaining.join(",")!=="4804")throw Error("STATUS_INTEGRATION");
