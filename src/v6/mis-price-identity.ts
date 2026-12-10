import type { StableSnapshotRow } from "./stable-market-tools.ts";

// MIS z is the reported transaction price; y is yesterday's close.
// Positive cumulative volume does not imply a transaction price is present.
// Never substitute y, an unverified pz, or an order book indication for z.
export type MisPriceStatus = "TRADE_VERIFIED" | "TRADE_PRICE_UNAVAILABLE" | "NO_TRADE" | "PRICE_IDENTITY_INVALID";
type Raw = Record<string,unknown>;
function num(value:unknown):number|null {
  const s=String(value??"").trim().replace(/,/g,"");
  if(!/^[+-]?\d+(?:\.\d+)?$/.test(s))return null;
  const n=Number(s);return Number.isFinite(n)?n:null;
}
const positive=(v:unknown)=>{const n=num(v);return n!==null&&n>0?n:null};
export function resolveMisPriceIdentity(raw:Raw) {
  const open=positive(raw.o),high=positive(raw.h),low=positive(raw.l),previous_close=positive(raw.y);
  const lots=num(raw.v);
  const trade_volume=lots!==null&&lots>=0?lots*1000:null;
  const candidate=positive(raw.z);
  let price_status:MisPriceStatus="TRADE_PRICE_UNAVAILABLE";
  let close:number|null=null;
  if(trade_volume===0)price_status="NO_TRADE";
  else if(candidate!==null){
    if(trade_volume!==null&&trade_volume>0&&high!==null&&low!==null&&high>=low&&candidate>=low&&candidate<=high&&
        (open===null||(open>=low&&open<=high))){
      close=candidate;price_status="TRADE_VERIFIED";
    }else price_status="PRICE_IDENTITY_INVALID";
  }
  const change=close!==null&&previous_close!==null?close-previous_close:null;
  const change_percent=close!==null&&previous_close!==null?Math.round((close/previous_close-1)*10000)/100:null;
  const trade_value=close!==null&&trade_volume!==null?close*trade_volume:trade_volume===0?0:null;
  const trade_value_basis=close!==null?"last_x_volume_estimate" as const:trade_volume===0?"no_trade" as const:"unavailable" as const;
  return {open,high,low,close,previous_close,change,change_percent,trade_volume,trade_value,trade_value_basis,price_status};
}
type QualityRow={close:number|null;change_percent:number|null;trade_volume:number|null;trade_value:number|null;price_status?:MisPriceStatus};
export function inspectMarketPriceQuality(rows:readonly QualityRow[],minimum=0.98,expectedRosterCount=rows.length){
  const total=Math.max(rows.length,expectedRosterCount);
  const knownVolume=rows.filter(r=>r.trade_volume!==null&&Number.isFinite(r.trade_volume)&&r.trade_volume>=0).length;
  const noTrade=rows.filter(r=>r.price_status==="NO_TRADE"&&r.trade_volume===0).length;
  const verified=rows.filter(r=>r.close!==null&&r.close>0&&r.change_percent!==null&&r.trade_value!==null&&
    (r.price_status===undefined||r.price_status==="TRADE_VERIFIED")).length;
  const classified=verified+noTrade;
  const priceRatio=total?classified/total:0,volumeRatio=total?knownVolume/total:0;
  return {total,verified_price:verified,no_trade:noTrade,unknown_price:total-classified,known_volume:knownVolume,
    price_ratio:priceRatio,volume_ratio:volumeRatio,minimum,price_eligible:total>0&&priceRatio>=minimum,volume_eligible:total>0&&volumeRatio>=minimum};
}

export function isOrdinaryStock(symbol: string, name: string) {
  if (!/^[1-9]\d{3}$/.test(symbol.trim())) return false;
  return !/(ETF|ETN|指數|債券|債|權證|正2|反1|槓桿|特別股)/i.test(name);
}

export function normalizeMisOtcRow(raw: Raw, fallback: {symbol:string;name:string;sector:string}): StableSnapshotRow | null {
  const symbol = String(raw.c ?? "").trim();
  const name = String(raw.n ?? raw.nf ?? fallback.name ?? "").trim();
  if (symbol !== fallback.symbol || !isOrdinaryStock(symbol, name)) return null;
  if (raw.ex != null && String(raw.ex).toLowerCase() !== "otc") return null;
  const price=resolveMisPriceIdentity(raw);
  if(price.close===null && price.trade_volume===null)return null;
  return {
    market: "TPEx", symbol, name, sector: fallback.sector,
    ...price,
    last_updated: [raw.d, raw.t].filter(Boolean).join(" ") || null,
    source: "MOPSFIN TPEx company master + TWSE MIS OTC quotes",
  };
}

function toLegacyRow(row: StableSnapshotRow) {
  return {
    symbol: row.symbol,
    name: row.name,
    type: "COMMONSTOCK",
    open: (row.market==="TPEx"||row.price_status!==undefined)?row.open:row.open??0,
    high: (row.market==="TPEx"||row.price_status!==undefined)?row.high:row.high??0,
    low: (row.market==="TPEx"||row.price_status!==undefined)?row.low:row.low??0,
    close: row.close,
    change: (row.market==="TPEx"||row.price_status!==undefined)?row.change:row.change??0,
    change_percent: (row.market==="TPEx"||row.price_status!==undefined)?row.change_percent:row.change_percent??0,
    trade_volume: (row.market==="TPEx"||row.price_status!==undefined)?row.trade_volume:row.trade_volume??0,
    ...(row.price_status?{price_status:row.price_status,price_identity_eligible:row.price_status==="TRADE_VERIFIED"&&row.change_percent!==null}:{}),
    trade_value: row.trade_value,
    last_updated: row.last_updated,
    market: row.market,
    sector: row.sector,
    provider: row.source,
    trade_value_basis: row.trade_value_basis,
  };
}

export function rankingRows(rows: StableSnapshotRow[], ranking: "gainers" | "losers" | "volume" | "value", topN: number) {
  const copy = rows.filter(row=>ranking==="volume"?row.trade_volume!==null&&row.trade_volume>=0:
    row.close!==null&&row.close>0&&(ranking==="value"?row.trade_value!==null:row.change_percent!==null));
  if (ranking === "gainers") copy.sort((a, b) => Number(b.change_percent ?? -Infinity) - Number(a.change_percent ?? -Infinity));
  else if (ranking === "losers") copy.sort((a, b) => Number(a.change_percent ?? Infinity) - Number(b.change_percent ?? Infinity));
  else if (ranking === "volume") copy.sort((a, b) => Number(b.trade_volume ?? 0) - Number(a.trade_volume ?? 0));
  else copy.sort((a, b) => (b.trade_value ?? 0) - (a.trade_value ?? 0));
  return copy.slice(0, topN).map(toLegacyRow);
}

