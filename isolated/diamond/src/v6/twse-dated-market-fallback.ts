import type { StableSnapshotRow, MarketSnapshot } from "./stable-market-tools.ts";
import { normalizeSnapshotDate, inspectMarketSnapshotDate, taipeiSnapshotDate } from "./market-snapshot-date.ts";

export const TWSE_MI_INDEX_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX";
type Meta = {symbol:string;name:string;sector:string};
const clean = (v:unknown) => String(v ?? "").replace(/<[^>]*>/g,"").replace(/\s+/g,"").trim();
function num(v:unknown) {
  const s=clean(v).replace(/,/g,"").replace(/[－—–]/g,"-");
  if(!s || !/^[+-]?\d+(?:\.\d+)?$/.test(s)) return null;
  const n=Number(s);return Number.isFinite(n)?n:null;
}
export function parseTwseDatedMarket(body:unknown,date:string,minimum:number,metadata:ReadonlyMap<string,Meta>) {
  const p=body as {stat?:unknown;date?:unknown;tables?:Array<{fields?:unknown[];data?:unknown[][];date?:unknown}>};
  if(!p || String(p.stat).toUpperCase()!=="OK" || normalizeSnapshotDate(p.date)!==date) throw Error("TWSE_MI_INDEX_DATE_OR_STATUS_MISMATCH");
  const required=["證券代號","證券名稱","開盤價","最高價","最低價","收盤價","成交股數","成交金額","漲跌(+/-)","漲跌價差"];
  const tables=(Array.isArray(p.tables)?p.tables:[]).filter(t=>Array.isArray(t?.fields)&&required.every(k=>t.fields!.map(clean).includes(k)));
  if(tables.length!==1) throw Error("TWSE_MI_INDEX_TABLE_CONTRACT");
  const table=tables[0];
  if(table.date && normalizeSnapshotDate(table.date)!==date) throw Error("TWSE_MI_INDEX_TABLE_DATE_MISMATCH");
  const index=new Map(table.fields!.map((f,i)=>[clean(f),i]));
  const rows:StableSnapshotRow[]=[];const seen=new Set<string>();
  for(const r of Array.isArray(table.data)?table.data:[]){
    if(!Array.isArray(r)) continue;
    const get=(k:string)=>r[index.get(k)!];
    const symbol=clean(get("證券代號")),name=clean(get("證券名稱"));
    if(!/^[1-9]\d{3}$/.test(symbol)||!name||/(ETF|ETN|指數|債券|債|權證|正2|反1|槓桿|特別股)/i.test(name)) continue;
    const open=num(get("開盤價")),high=num(get("最高價")),low=num(get("最低價")),close=num(get("收盤價"));
    const volume=num(get("成交股數")),value=num(get("成交金額")),changeMagnitude=num(get("漲跌價差"));
    const sign=clean(get("漲跌(+/-)"));
    if(close===null||close<=0||volume===null||volume<0||value===null||value<0||changeMagnitude===null||changeMagnitude<0) continue;
    if(open===null||high===null||low===null||open<=0||low<=0||high<Math.max(open,close)||low>Math.min(open,close)) continue;
    if(!["+","-","＋","－",""].includes(sign)||(!sign&&changeMagnitude!==0)) continue;
    const change=(sign==="-"||sign==="－"?-1:1)*changeMagnitude,previous=close-change;
    if(previous<=0) continue;
    if(seen.has(symbol)) throw Error("TWSE_MI_INDEX_DUPLICATE_SYMBOL:"+symbol);
    seen.add(symbol);
    rows.push({market:"TWSE",symbol,name,sector:metadata.get(symbol)?.sector??"",open,high,low,close,previous_close:previous,
      change,change_percent:Math.round((close/previous-1)*10000)/100,trade_volume:volume,trade_value:value,
      last_updated:date,source:"TWSE_MI_INDEX",trade_value_basis:"official"});
  }
  if(rows.length<minimum) throw Error("TWSE_MI_INDEX_COVERAGE:"+rows.length+"/"+minimum);
  return rows;
}
export async function loadTwseDatedMarket(date:string,minimum:number,metadata:ReadonlyMap<string,Meta>,fetcher:typeof fetch=fetch) {
  const url=new URL(TWSE_MI_INDEX_URL);url.searchParams.set("date",date.replaceAll("-",""));url.searchParams.set("type","ALLBUT0999");url.searchParams.set("response","json");
  const res=await fetcher(url,{redirect:"manual",headers:{Accept:"application/json","User-Agent":"Mozilla/5.0","Cache-Control":"no-cache"},signal:AbortSignal.timeout(5000)});
  if(!res.ok)throw Error("TWSE_MI_INDEX_HTTP_"+res.status);
  return parseTwseDatedMarket(await res.json(),date,minimum,metadata);
}


// Use the independently dated daily table only for a completed weekday.
// Before 14:00 or on weekends, it may improve historical display but cannot
// make a snapshot eligible for today's decision. Holidays must still prove the
// actual requested date through MI_INDEX; never guess or relabel returned rows.
export async function selectTwseDatedSnapshot(
  primary: MarketSnapshot, meta: ReadonlyMap<string, Meta>, minimumPrimaryCoverage: number, now = Date.now(),
  loader = loadTwseDatedMarket,
): Promise<MarketSnapshot> {
  const today = taipeiSnapshotDate(now);
  const clock = new Date(now + 8 * 3600000);
  const dateQuality = inspectMarketSnapshotDate(primary.rows, today);
  if (dateQuality.current_date_eligible) return primary;
  // Do not lower the existing coverage contract when the primary is incomplete.
  // For a valid stale baseline require >=98% of its ordinary-stock coverage.
  if (primary.errors.length || primary.normalized_count < minimumPrimaryCoverage || !dateQuality.historical_display_eligible) return primary;
  if (clock.getUTCHours() < 14) clock.setUTCDate(clock.getUTCDate() - 1);
  while (clock.getUTCDay() === 0 || clock.getUTCDay() === 6) clock.setUTCDate(clock.getUTCDate() - 1);
  const date = clock.toISOString().slice(0,10);
  // Do not spend a request on an equal or older snapshot.
  if (!dateQuality.source_date || date <= dateQuality.source_date) return primary;
  try {
    const minimum = Math.max(700, Math.ceil(primary.normalized_count * 0.98));
    const rows = await loader(date, minimum, meta);
    if (rows.length < minimum || !inspectMarketSnapshotDate(rows, date).current_date_eligible) throw Error("TWSE_MI_INDEX_FALLBACK_COVERAGE_OR_DATE");
    return { market:"TWSE",provider:"TWSE_MI_INDEX_EXACT_DATE",rows,raw_count:rows.length,normalized_count:rows.length,errors:[] };
  } catch (e) {
    return {...primary,fallback_errors:[e instanceof Error ? e.message : String(e)]};
  }
}

