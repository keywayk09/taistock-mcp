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
