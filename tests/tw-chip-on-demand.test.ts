import assert from "node:assert/strict";
import { getTwChipOnDemandSnapshot, resetTwChipOnDemandCacheForTests } from "../src/v6/tw-chip-on-demand.ts";

const date = "2026-09-03";

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function fixtures(t86Date = "20260903") {
  return {
    t86: {
      date: t86Date,
      fields: ["證券代號", "證券名稱", "外陸資買賣超股數(不含外資自營商)", "投信買賣超股數", "自營商買賣超股數", "三大法人買賣超股數"],
      data: [["2330", "台積電", "1000", "200", "-100", "1100"]],
    },
    margin: {
      date: "20260903",
      tables: [{
        title: "融資融券彙總 (全部)",
        fields: ["證券代號", "證券名稱", "前日餘額", "買進", "賣出", "現金償還", "今日餘額", "前日餘額", "賣出", "買進", "現券償還", "今日餘額"],
        data: [["2330", "台積電", "10000", "500", "300", "0", "10200", "100", "20", "10", "0", "110"]],
      }],
    },
    lending: {
      date: "20260903",
      fields: ["證券代號", "證券名稱", "市場別", "前日借券餘額(1)股", "本日異動股借券(2)", "本日異動股還券(3)", "本日借券餘額股(4)=(1)+(2)-(3)", "本日收盤價(5)單位：元", "借券餘額市值單位：元(6)=(4)*(5)"],
      data: [["2330", "台積電", "上市", "100000", "10000", "5000", "105000", "2300", "241500000"]],
    },
    sbl: {
      date: "20260903",
      fields: Array.from({ length: 14 }, (_, i) => `F${i}`),
      data: [["2330", "台積電", 0, 0, 0, 0, 0, 0, "50000", "8000", "3000", "0", "55000", "120000"]],
    },
  };
}

function makeFetcher(t86Date = "20260903") {
  const data = fixtures(t86Date);
  let calls = 0;
  const fetcher: typeof fetch = async (input) => {
    calls += 1;
    const url = String(input);
    if (url.includes("/fund/T86")) return jsonResponse(data.t86);
    if (url.includes("/marginTrading/MI_MARGN")) return jsonResponse(data.margin);
    if (url.includes("/exchangeReport/TWT72U")) return jsonResponse(data.lending);
    if (url.includes("/marginTrading/TWT93U")) return jsonResponse(data.sbl);
    // OTC official exact-date datasets contain other stocks, not 2330.
    if (url.includes("tpex_3insti_daily_trading") || url.includes("tpex_mainboard_margin_balance")) {
      return jsonResponse([{ Date: date, "證券代號": "5347", "證券名稱": "世界" }]);
    }
    if (url.includes("tpex_margin_sbl") || url.includes("tpex_short_sell")) return jsonResponse([{Date:date,SecuritiesCompanyCode:"5347"}]);
    return jsonResponse([]);
  };
  return { fetcher, calls: () => calls };
}

resetTwChipOnDemandCacheForTests();
{
  const mock = makeFetcher();
  const first = await getTwChipOnDemandSnapshot({ symbol: "2330", as_of: date, fetcher: mock.fetcher });
  assert.equal(first.market, "listed");
  assert.equal(first.status, "READY");
  assert.equal(first.persistence, "NONE");
  assert.equal(first.previous_day_substitution, false);
  assert.equal(first.layers.margin_short.status, "READY");
  assert.equal(first.layers.margin_short.latest?.margin_balance_lots, 10200);
  assert.equal(first.layers.margin_short.latest?.short_balance_lots, 110);
  assert.equal(first.layers.securities_lending.latest?.balance_shares, 105000);
  assert.equal(first.layers.sbl_short_sale.latest?.balance_shares, 55000);

  const second = await getTwChipOnDemandSnapshot({ symbol: "2330", as_of: date, fetcher: mock.fetcher });
  assert.equal(second.status, "READY");
  assert.equal(mock.calls(), 8, "same-date full-market source responses must be reused inside the Worker isolate cache");
}

resetTwChipOnDemandCacheForTests();
{
  const mock = makeFetcher("20260902");
  const result = await getTwChipOnDemandSnapshot({ symbol: "2330", as_of: date, fetcher: mock.fetcher });
  assert.equal(result.market, "listed");
  assert.equal(result.layers.institutional.status, "PENDING");
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.previous_day_substitution, false);
  const t86 = result.source_health.find((source) => source.source_id === "twse_institutional_t86");
  assert.equal(t86?.source_date, "2026-09-02");
  assert.equal(t86?.source_date_verified, false);
}

console.log("TW chip on-demand exact-date tests passed");

resetTwChipOnDemandCacheForTests();
{
  let modernCalls = 0;
  const listed = makeFetcher();
  const row = Array(24).fill("0");
  row[0] = "5347"; row[1] = "世界"; row[10] = "1200000"; row[13] = "100000"; row[22] = "5000"; row[23] = "1305000";
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("tpex_3insti_daily_trading")) {
      assert.equal(init?.redirect, "manual");
      assert.ok(init?.signal);
      return new Response("", { status: 302, headers: {location:"https://www.tpex.org.tw/errors"} });
    }
    if (url.includes("/market-data/tpex-relay/")) return new Response("missing", {status:404});
    if (url.includes("/www/zh-tw/insti/dailyTrade")) {
      modernCalls++;
      return jsonResponse({date:"20260903", tables:[{date:"115/09/03", data:[row]}]});
    }
    return listed.fetcher(input, init);
  };
  const result = await getTwChipOnDemandSnapshot({symbol:"5347",as_of:date,fetcher});
  assert.equal(modernCalls,1);
  assert.equal(result.market,"otc");
  assert.equal(result.layers.institutional.status,"READY");
  assert.equal(result.layers.institutional.source_date_verified,true);
  assert.equal(result.previous_day_substitution,false);
  const oldDate = await getTwChipOnDemandSnapshot({symbol:"5347",as_of:"2026-09-02",fetcher});
  assert.equal(modernCalls,2,"exact-date cache must not cross dates");
  assert.notEqual(oldDate.layers.institutional.status,"READY");
}
resetTwChipOnDemandCacheForTests();
{
  const listed=makeFetcher();
  const fetcher: typeof fetch=async (input,init)=>{
    if(String(input).includes("tpex.org.tw") || String(input).includes("/market-data/tpex-relay/")) {
      return new Response("blocked",{status:503});
    }
    return listed.fetcher(input,init);
  };
  const result=await getTwChipOnDemandSnapshot({symbol:"2330",as_of:date,fetcher});
  assert.equal(result.status,"READY","OTC transport failure cannot block verified listed chip data");
  assert.equal(result.layers.institutional.status,"READY");
  assert.equal(result.layers.margin_short.status,"READY");
  assert.equal(result.source_health.find(s=>s.source_id==="tpex_institutional_daily")?.status,"ERROR");
}
console.log("TPEx exact-date failover, cache isolation and cross-market failure containment: PASS");


import { boundedOptionalRead } from "../src/v6/bounded-optional-read.ts";
{
  const optional = await Promise.all([
    boundedOptionalRead(async () => 123, 50, reason => reason),
    boundedOptionalRead(async () => { throw new Error("archive failed"); }, 50, reason => reason),
    boundedOptionalRead(() => new Promise<never>(()=>{}), 5, reason => reason),
  ]);
  assert.equal(optional[0],123);
  assert.match(String(optional[1]),/OPTIONAL_READ_FAILED:archive failed/);
  assert.equal(optional[2],"OPTIONAL_READ_DEADLINE_EXCEEDED");
}
resetTwChipOnDemandCacheForTests();
{
  const calls:string[]=[];
  const mock=makeFetcher();
  const fetcher:typeof fetch=async(input,init)=>{
    const url=String(input); calls.push(url);
    if (!url.includes("/fund/T86") && !url.includes("tpex_3insti_daily_trading")) throw new Error("unrelated layer must not be called");
    return mock.fetcher(input,init);
  };
  const r=await getTwChipOnDemandSnapshot({symbol:"2330",as_of:date,fetcher,only_layer:"institutional"});
  assert.equal(r.layers.institutional.status,"READY");
  assert.equal(r.status,"READY");
  assert.equal(calls.length,2);
  assert.deepEqual(r.requested_layers,["institutional"]);
  assert.equal(r.source_health.length,2);
}
console.log("Optional read deadlines and focused institutional query isolation: PASS");


import { describeChipEvidenceAvailability } from "../src/v6/chip-evidence-availability.ts";
import { readFileSync } from "node:fs";
{
  const cases = [
    { current: true, history: true, scope: "CURRENT_AND_HISTORY" },
    { current: true, history: false, scope: "CURRENT_ONLY" },
    { current: false, history: true, scope: "HISTORY_ONLY" },
    { current: false, history: false, scope: "NONE" },
  ] as const;
  for (const c of cases) {
    const actual = describeChipEvidenceAvailability(c.current, c.history, date);
    assert.equal(actual.ok, c.current || c.history);
    assert.equal(actual.ok_scope, c.scope);
    assert.equal(actual.current_usable, c.current);
    assert.equal(actual.current_data_as_of, c.current ? date : null);
    assert.equal(actual.history_available, c.history);
  }
  for (const path of ["src/v6/tw-market-chip-on-demand-facade.ts", "src/v6/tw-market-data-tools.ts"]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /\.\.\.describeChipEvidenceAvailability\(currentUsable,/);
  }
}
console.log("Current versus historical chip evidence availability: PASS");


import { createHash } from "node:crypto";
import { getTpexSblPayload } from "../src/v6/tpex-cloudflare-transport.ts";
import { runFamilyCreditSblQueryFastPath, resetTwCreditSblFastPathCacheForTests } from "../src/v6/tw-credit-sbl-query-fast-path.ts";
{
  // Values read from the independently verified 2026-12-09 relay; reduced
  // one-symbol fixture (not a live transport or full-market test).
  const day="2026-12-09";
  const balance={AvailableVolumesForSBLShortSale:"148,524",CompanyName:"世界",Date:day,SecuritiesBorrowingAdjustment:"0",SecuritiesBorrowingBalanceOfTheMarketDay:"40,561,886",SecuritiesBorrowingBalancePreviousDay:"40,544,886",SecuritiesBorrowingReturn:"0",SecuritiesBorrowingSale:"17,000",SecuritiesCompanyCode:"5347"};
  const volume={CompanyName:"世界",Date:day,SBLAmount:null,SBLVolume:17,SecuritiesCompanyCode:"5347"};
  const margin={Date:day,"證券代號":"5347","證券名稱":"世界","融資前日餘額":"100","融資今日餘額":"110","融券前日餘額":"10","融券今日餘額":"11"};
  let mode:"relay"|"mixed"|"undated"|"tamper"|"modern"|"direct"="relay";
  let calls=0;
  const fetcher:typeof fetch=async(input)=>{
    calls++;
    const url=String(input);
    if(url.includes("tpex_mainboard_margin_balance")) return new Response("",{status:302,headers:{location:"https://www.tpex.org.tw/errors"}});
    if(url.includes("tpex_margin_sbl")||url.includes("tpex_short_sell")){
      if(mode==="direct")return jsonResponse([url.includes("tpex_margin_sbl")?balance:volume]);
      return new Response("",{status:302,headers:{location:"https://www.tpex.org.tw/errors"}});
    }
    const balances=[balance],volumes=mode==="mixed"?[volume,{...volume,Date:"2026-12-08"}]:mode==="undated"?[{...volume,Date:undefined}]:[volume];
    const payloads={sbl_balance:JSON.stringify(balances),sbl_volume:JSON.stringify(volumes),margin:JSON.stringify([margin])};
    if(url.includes("/market-data/tpex-relay/")){
      if(mode==="modern")return new Response("missing",{status:404});
      if(url.endsWith("/manifest.json"))return jsonResponse({schema:"TPEX_OFFICIAL_RELAY_V2",trade_date:day,source_owner:"TPEx",datasets:Object.fromEntries(Object.entries(payloads).map(([k,p])=>[k,{source_date:day,row_count:JSON.parse(p).length,sha256:createHash("sha256").update(p).digest("hex"),file:k+".json"}]))});
      const p=url.endsWith("/margin.json")?payloads.margin:url.endsWith("/sbl_balance.json")?payloads.sbl_balance:payloads.sbl_volume;
      return new Response(mode==="tamper"?p.replace("17,000","18,000").replace('"SBLVolume":17','"SBLVolume":18'):p);
    }
    if(url.includes("/www/zh-tw/margin/sbl")&&mode==="modern"){
      const row=Array(14).fill("0");row[0]="5347";row[1]="世界";row[8]="40,544,886";row[9]="17,000";row[12]="40,561,886";row[13]="148,524";
      return jsonResponse({date:"20261209",tables:[{date:"115/12/09",data:[row]}]});
    }
    return new Response("missing",{status:404});
  };
  resetTwChipOnDemandCacheForTests();
  const first=await getTwChipOnDemandSnapshot({symbol:"5347",as_of:day,only_layer:"sbl_short_sale",fetcher});
  assert.equal(first.market,"otc");
  assert.equal(first.layers.sbl_short_sale.status,"READY");
  assert.equal(first.layers.sbl_short_sale.source_date_verified,true);
  assert.equal(first.layers.sbl_short_sale.latest?.sold_shares,17000);
  assert.equal(first.layers.sbl_short_sale.latest?.sold_volume_shares,17000);
  assert.equal(first.layers.sbl_short_sale.latest?.balance_shares,40561886);
  assert.equal(first.layers.sbl_short_sale.latest?.sold_amount,null);
  const initial=calls;
  await getTwChipOnDemandSnapshot({symbol:"5347",as_of:day,only_layer:"sbl_short_sale",fetcher});
  // TWSE failed requests are not cached; the successful OTC pair is cached.
  assert.equal(calls-initial,1);
  const prior=await getTwChipOnDemandSnapshot({symbol:"5347",as_of:"2026-12-08",only_layer:"sbl_short_sale",fetcher});
  assert.notEqual(prior.layers.sbl_short_sale.status,"READY");
  for(const bad of ["mixed","undated","tamper"] as const){
    mode=bad;
    await assert.rejects(()=>getTpexSblPayload(day,fetcher),/TPEX_SBL_PAIR_ALL_TRANSPORTS_FAILED/);
  }
  mode="modern";
  const recovered=await getTpexSblPayload(day,fetcher);
  assert.equal(recovered.volume[0].SBLVolume,17);
  assert.equal(recovered.volume[0].SBLAmount,null);
  mode="direct";
  const direct=await getTpexSblPayload(day,fetcher);
  assert.equal(direct.balance[0].Date,day);
  console.log("TPEx SBL on-demand exact-date paired relay, date cache and fail-closed: PASS");
  mode="relay";
  resetTwCreditSblFastPathCacheForTests();
  const history = {margin:[],sbl_short_sale:[],securities_lending:[],datasets:[]};
  const request = {symbol:"5347",query:"融資融券 借券賣出 1日",as_of:"2026-12-10",implicit_candidate_date:day};
  const deps = {fetcher,history_reader:async()=>history,window_resolver:async (x:{as_of:string;trading_days:number})=>({start_date:x.as_of,end_date:x.as_of,trading_days:x.trading_days})};
  const fast:any=await runFamilyCreditSblQueryFastPath({} as Env, request,deps);
  assert.equal(fast.requested_as_of,"2026-12-10");
  assert.equal(fast.resolved_as_of,day);
  assert.equal(fast.previous_day_substitution,false);
  assert.equal(fast.market,"otc");
  assert.equal(fast.layers.margin_short.current_status,"READY");
  assert.equal(fast.layers.sbl_short_sale.current_status,"READY");
  assert.equal(fast.layers.sbl_short_sale.latest.sold_shares,17000);
  assert.equal(fast.layers.sbl_short_sale.latest.balance_shares,40561886);
  assert.equal(fast.layers.sbl_short_sale.latest.sold_amount,null);
  assert.equal(fast.diagnostics.tpex_exact_date_gateway_calls,2);
  const before=calls;
  await runFamilyCreditSblQueryFastPath({} as Env,request,deps);
  assert.equal(calls-before,1,"only failed TWSE read repeats; verified exact-date OTC payloads are cached");
  // Fail both SBL relay and official routes; an older row is history only.
  resetTwCreditSblFastPathCacheForTests();
  mode="tamper";
  const broken:any=await runFamilyCreditSblQueryFastPath({} as Env,request,{...deps,history_reader:async()=>({...history,sbl_short_sale:[{...fast.layers.sbl_short_sale.latest,trade_date:"2026-12-08"}]})});
  assert.equal(broken.layers.sbl_short_sale.current_status,"ERROR");
  assert.equal(broken.layers.sbl_short_sale.latest,null);
  assert.equal(broken.layers.sbl_short_sale.rows[0].trade_date,"2026-12-08");
  assert.equal(broken.layers.margin_short.current_status,"READY");
  assert.match(broken.layers.sbl_short_sale.current_error,/TPEX_SBL_PAIR_ALL_TRANSPORTS_FAILED/);
  console.log("Credit fast path exact-date TPEx recovery, completed-session candidate and isolated failures: PASS");
  // Historical relay fixtures are synthetic, not live published totals.
  resetTwCreditSblFastPathCacheForTests();
  mode="relay";
  const sessions=["2026-12-03","2026-12-04","2026-12-07","2026-12-08",day];
  const historicalRequests:string[]=[];
  let badHistory=false;
  const recoveryFetcher:typeof fetch=async(input,init)=>{
    const url=String(input);
    const match=url.match(/\/tpex-relay\/(2026-12-\d{2})\/([^/]+)$/);
    if(!match || match[1]===day)return fetcher(input,init);
    const d=match[1],file=match[2];
    historicalRequests.push(d+"/"+file);
    const historicalPayloads:Record<string,string>={
      margin:JSON.stringify([{...margin,Date:d}]),
      sbl_balance:JSON.stringify([{...balance,Date:d}]),
      sbl_volume:JSON.stringify([{...volume,Date:d}]),
    };
    if(file==="manifest.json")return jsonResponse({schema:"TPEX_OFFICIAL_RELAY_V2",trade_date:d,source_owner:"TPEx",datasets:Object.fromEntries(Object.entries(historicalPayloads).map(([k,p])=>[k,{source_date:d,row_count:1,sha256:createHash("sha256").update(p).digest("hex"),file:k+".json"}]))});
    const p=historicalPayloads[file.replace(".json","")];
    if(!p)return new Response("missing",{status:404});
    return new Response(badHistory&&d==="2026-12-04"&&file==="sbl_volume.json"?p.replace('"SBLVolume":17','"SBLVolume":18'):p);
  };
  const historyDeps={...deps,fetcher:recoveryFetcher,window_resolver:async(x:{as_of:string;trading_days:number})=>{
    const dates=sessions.slice(-x.trading_days);
    return {start_date:dates[0],end_date:x.as_of,trading_days:x.trading_days,trading_dates:dates};
  }};
  const historyRequest={...request,query:"融資融券 借券賣出 5日"};
  const recoveredHistory:any=await runFamilyCreditSblQueryFastPath({} as Env,historyRequest,historyDeps);
  assert.equal(recoveredHistory.layers.margin_short.windows["5D"].status,"READY");
  assert.equal(recoveredHistory.layers.sbl_short_sale.windows["5D"].status,"READY");
  assert.deepEqual(recoveredHistory.layers.sbl_short_sale.rows.map((x:any)=>x.trade_date),sessions);
  assert.equal(recoveredHistory.layers.sbl_short_sale.latest.trade_date,day);
  assert.equal(recoveredHistory.layers.sbl_short_sale.rows[0].source,"TPEX_VERIFIED_RELAY_HISTORY_SBL");
  assert.equal(historicalRequests.length,16,"four prior sessions, one manifest and three files each");
  assert.equal(recoveredHistory.history_context.verified_relay_history.errors.length,0);
  await runFamilyCreditSblQueryFastPath({} as Env,historyRequest,historyDeps);
  assert.equal(historicalRequests.length,16,"verified historical payloads reused");
  resetTwCreditSblFastPathCacheForTests();
  badHistory=true;
  const partial:any=await runFamilyCreditSblQueryFastPath({} as Env,historyRequest,historyDeps);
  assert.equal(partial.layers.margin_short.windows["5D"].status,"READY");
  assert.equal(partial.layers.sbl_short_sale.windows["5D"].status,"PARTIAL");
  assert.equal(partial.layers.sbl_short_sale.windows["5D"].observed_days,4);
  assert.equal(partial.layers.sbl_short_sale.latest.trade_date,day);
  assert.match(partial.history_context.verified_relay_history.errors.join(";"),/2026-12-04:.*sha_mismatch/);
  console.log("Bounded OTC credit history relay, five-session recovery, cache and independent hash rejection: PASS");
}
