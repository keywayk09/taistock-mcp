import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {tpexOfficialCloseUrl,loadTpexOfficialClose,isVerifiedTpexCompletedSessionWindow} from "../src/v6/tpex-official-close.ts";
import {probeTpexDaily,qualifyTpexCompletedSession} from "../src/v6/tpex-official-daily-snapshot.ts";
import {classifyTpexSourceFailure,settleTpexOfficialCloseSources} from "../src/v6/tpex-official-close-consumer.ts";

const date="2026-12-14";
const now=Date.UTC(2026,11,15,1,0,0);
const proof={trading_date:date,source:"TWSE official historical holiday schedule",guessed_calendar_day_substitution:false};
const csvText="資料日期,代號,名稱,收盤,開盤,最高,最低,成交股數,成交金額,成交筆數,漲跌\n115/12/14,1234,測試公司,10,9,11,9,100,1000,1,1\n";
const jsonBody={stat:"ok",date:"115/12/14",tables:[{fields:["代號","名稱","開盤","最高","最低","收盤","成交股數","成交金額","漲跌"],
  data:[["1234","測試公司","9","11","9","10","100","1000","1"]]}]};

test("CSV URL carries the exact requested TPEx trading date",()=>{
  const url=new URL(tpexOfficialCloseUrl(date));
  assert.equal(url.searchParams.get("d"),"115/12/14");
  assert.throws(()=>tpexOfficialCloseUrl("2026-12-15x"),/TPEX_CLOSE_EXPECTED_DATE/);
});

test("CSV and JSON receipts retain independent response hashes and exact dates",async()=>{
  const csvBytes=new TextEncoder().encode(csvText);
  const csv=await loadTpexOfficialClose(date,["1234"],async input=>{
    const url=new URL(String(input));
    assert.equal(url.searchParams.get("d"),"115/12/14");
    return new Response(csvBytes,{status:200});
  },now,proof);
  assert.equal(csv.date,date);
  assert.equal(csv.bytes,csvBytes.byteLength);
  assert.equal(csv.source_sha256,createHash("sha256").update(csvBytes).digest("hex"));
  const json=await probeTpexDaily(date,async input=>{
    const url=new URL(String(input));
    assert.equal(url.searchParams.get("date"),"2026/12/14");
    return Response.json(jsonBody);
  },()=>now,proof);
  assert.equal(json.status,"OBSERVED");
  if(json.status!=="OBSERVED")return;
  assert.equal(json.date,date);
  const row=json.rows.get("1234");
  assert.equal(row?.classification,"VERIFIED");
  const qualified=qualifyTpexCompletedSession(csv,json.rows,
    [{symbol:"1234",name:"測試公司",sector:"01"}],date,now,1,proof,
    {json_sha256:json.sha256,csv_sha256:csv.source_sha256??null});
  assert.equal(qualified.source_receipts?.json_sha256,json.sha256);
  assert.equal(qualified.source_receipts?.csv_sha256,csv.source_sha256);
  assert.equal(qualified.verified_symbols[0],"1234");
  assert.equal(qualified.symbol_rows.length,1);
  assert.equal(isVerifiedTpexCompletedSessionWindow(date,now,proof),true);
});

test("a rejected source does not cancel the peer's settled receipt",async()=>{
  const settled=await settleTpexOfficialCloseSources(
    async()=>{throw new Error("TPEX_DAILY_HTTP_503");},
    async()=>({date,source_sha256:"b".repeat(64),rows:[{symbol:"1234",status:"CLOSE_VERIFIED"}]}),
  );
  assert.equal(settled.json.status,"rejected");
  assert.equal(settled.csv.status,"fulfilled");
  if(settled.csv.status==="fulfilled"){
    assert.equal(settled.csv.value.source_sha256,"b".repeat(64));
    assert.equal(settled.csv.value.rows.length,1);
  }
});

test("source failures retain specific classes",()=>{
  assert.equal(classifyTpexSourceFailure("TPEX_CLOSE_DATE"),"SOURCE_DATE_MISMATCH");
  assert.equal(classifyTpexSourceFailure("TPEX_DAILY_HTTP_503"),"SOURCE_HTTP_ERROR");
  assert.equal(classifyTpexSourceFailure("AbortError: timed out"),"SOURCE_TIMEOUT");
  assert.equal(classifyTpexSourceFailure("TPEX_CLOSE_HEADER"),"SOURCE_SCHEMA_ERROR");
});

test("same-day completed session uses official open-data URL and rejects stale rows",async()=>{
  const today=Date.UTC(2026,11,14,10,0,0);
  const sameDayFetcher=async input=>{
    const url=new URL(String(input));
    assert.equal(url.hostname,"www.tpex.org.tw");
    assert.equal(url.searchParams.get("d"),null);
    return new Response(csvText,{status:200});
  };
  const good=await loadTpexOfficialClose(date,["1234"],sameDayFetcher,today,proof);
  assert.equal(good.date,date);
  assert.equal(good.verified_close,1);
  await assert.rejects(loadTpexOfficialClose(date,["1234"],async()=>new Response(csvText.replace("115/12/14","115/12/11")),today,proof),/TPEX_CLOSE_DATE/);
});

test("official close requests run sequentially and preserve both results",async()=>{
  const order=[];
  const result=await settleTpexOfficialCloseSources(
    async()=>{order.push("json-start");await Promise.resolve();order.push("json-end");return 1;},
    async()=>{order.push("csv-start");await Promise.resolve();order.push("csv-end");return 2;},
  );
  assert.deepEqual(order,["json-start","json-end","csv-start","csv-end"]);
  assert.deepEqual(result,{json:{status:"fulfilled",value:1},csv:{status:"fulfilled",value:2}});
});
