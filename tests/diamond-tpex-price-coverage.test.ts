import test from "node:test";
import assert from "node:assert/strict";
import {marketPriceCoverage} from "../src/v6/market-price-coverage.ts";
import {parseTpexOfficialClose,compareTpexCompletedSession} from "../src/v6/tpex-official-close.ts";
const date="2026-12-10",afterClose=Date.parse("2026-12-10T14:30:00+08:00");
function csv(priceCount:number,noTradeCount:number){
 const symbols=Array.from({length:priceCount+noTradeCount},(_,i)=>String(1001+i));
 const lines=["日期,證券代號,證券名稱,收盤價,開盤價,最高價,最低價,成交股數,成交金額,成交筆數,漲跌價差"];
 for(let i=0;i<priceCount;i++)lines.push(date+","+symbols[i]+",S"+i+",10,10,10,10,1000,10000,10,0");
 for(let i=priceCount;i<symbols.length;i++)lines.push(date+","+symbols[i]+",S"+i+",-,-,-,-,0,0,0,");
 return {symbols,text:lines.join("\n")};
}
function closeRows(csvResult:ReturnType<typeof parseTpexOfficialClose>){
 return csvResult.rows.map(r=>r.status==="NO_TRADE"
  ?{symbol:r.symbol,name:r.name,market:"TPEx",last_updated:date,price_status:"NO_TRADE",close:null,trade_volume:0,trade_value:0}
  :{symbol:r.symbol,name:r.name,market:"TPEx",last_updated:date,price_status:"TRADE_VERIFIED",trade_value_basis:"official",close:r.close,open:r.open,high:r.high,low:r.low,trade_volume:r.trade_volume,trade_value:r.trade_value,change:0,change_percent:0,previous_close:10});
}
test("no-trade classifications do not count as actual trade-price coverage",()=>{
 const x=marketPriceCoverage({requested:100,verifiedPrice:97,noTrade:3});
 assert.equal(x.classification_coverage,1);assert.equal(x.trade_price_coverage,.97);assert.equal(x.trade_price_eligible,false);assert.equal(x.classification_eligible,true);
});
test("exact 98 percent trade-price gate remains eligible",()=>{
 const x=marketPriceCoverage({requested:100,verifiedPrice:98,noTrade:2});assert.equal(x.trade_price_coverage,.98);assert.equal(x.trade_price_eligible,true);
});
test("official close parser reports distinct coverage and blocks at 97 percent",()=>{
 const {symbols,text}=csv(97,3),x=parseTpexOfficialClose(text,date,symbols);
 assert.equal(x.actual_trade_price_coverage_of_requested,.97);assert.equal(x.classification_coverage_of_requested,1);assert.equal(x.classification_eligible,true);assert.equal(x.after_close_candidate_eligible,false);
});
test("official close parser keeps 98 percent actual-price threshold",()=>{
 const {symbols,text}=csv(98,2),x=parseTpexOfficialClose(text,date,symbols);
 assert.equal(x.actual_trade_price_coverage_of_requested,.98);assert.equal(x.classification_coverage_of_requested,1);assert.equal(x.after_close_candidate_eligible,true);
});
test("dual-source completed-session gate also uses actual price coverage",()=>{
 const {symbols,text}=csv(97,3),parsed=parseTpexOfficialClose(text,date,symbols);
 const roster=parsed.rows.map(r=>({symbol:r.symbol,name:r.name}));
 const x=compareTpexCompletedSession(parsed,closeRows(parsed),roster,date,afterClose);
 assert.equal(x.classification_coverage,1);assert.equal(x.actual_trade_price_coverage,.97);assert.equal(x.classification_eligible,true);assert.equal(x.after_close_research_eligible,false);
});
