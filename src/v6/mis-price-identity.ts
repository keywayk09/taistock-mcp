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
// Describe why a raw, identity-checked quote cannot qualify. No inference
// from pz, yesterday's close, an order book or the completed-session close.
export function inspectMisPriceEvidence(raw:Raw){
  const p=resolveMisPriceIdentity(raw);
  const z=positive(raw.z),pz=positive(raw.pz);
  const reason=p.price_status==="NO_TRADE"?"NO_TRADE":
    p.trade_volume===null?"VOLUME_UNAVAILABLE":
    z===null?(String(raw.z??"").trim()===""||/^-+$/.test(String(raw.z).trim())?"Z_MISSING":"Z_INVALID"):
    p.price_status==="PRICE_IDENTITY_INVALID"?"Z_OR_OHLC_INVALID":
    p.previous_close===null?"REFERENCE_PRICE_UNAVAILABLE":"VERIFIED";
  return {symbol:String(raw.c??""),reason,price_status:p.price_status,volume:p.trade_volume,
    z,pz,previous_close:p.previous_close,open:p.open,high:p.high,low:p.low,
    raw_z:String(raw.z??"").slice(0,32),raw_pz:String(raw.pz??"").slice(0,32),quote_time:String(raw.t??"").slice(0,32),
    pz_used_as_trade:false as const};
}
export function compareMisPriceEvidenceToCompletedSession(evidence:readonly ReturnType<typeof inspectMisPriceEvidence>[],qualified:readonly StableSnapshotRow[]){
  const byId=new Map(qualified.map(r=>[r.symbol,r]));
  if(byId.size!==qualified.length||qualified.some(r=>r.market!=="TPEx"||r.trade_value_basis!=="official"&&r.trade_value_basis!=="no_trade"))throw Error("MIS_DIAGNOSTIC_CLOSE_IDENTITY");
  const unknown=evidence.filter(r=>r.reason!=="VERIFIED"&&r.reason!=="NO_TRADE");
  const seen=new Set<string>();const counts:Record<string,number>={};
  const samples:object[]=[];
  for(const r of unknown){
    if(!r.symbol||seen.has(r.symbol))throw Error("MIS_DIAGNOSTIC_DUPLICATE");
    seen.add(r.symbol);
    const c=byId.get(r.symbol);
    const sameVolume=c?.trade_volume!==null&&c?.trade_volume!==undefined&&r.volume===c.trade_volume;
    const observedClose=c?.price_status==="TRADE_VERIFIED"&&c.close!==null?c.close:null;
    const key=observedClose===null?"NO_QUALIFIED_CLOSE":!sameVolume?"CUMULATIVE_VOLUME_DIFFERS":r.pz===null?"NO_PZ":Math.abs(r.pz-observedClose)<1e-8?"PZ_EQUALS_CLOSE":"PZ_DIFFERS_FROM_CLOSE";
    counts[key]=(counts[key]??0)+1;
    if(samples.length<12)samples.push({...r,completed_session_close:observedClose,completed_session_volume:c?.trade_volume??null,comparison:key});
  }
  return {unknown_observed:unknown.length,comparison_counts:counts,samples,scope:"COMPLETED_SESSION_DIAGNOSTIC_ONLY" as const,pz_used_as_trade:false as const,decision_eligible:false as const};
}
type QualityRow={close:number|null;change_percent:number|null;trade_volume:number|null;trade_value:number|null;price_status?:MisPriceStatus};
export function hasVerifiedMarketPrice(r:QualityRow){
  return r.close!==null&&r.close>0&&r.change_percent!==null&&r.trade_value!==null&&(r.price_status===undefined||r.price_status==="TRADE_VERIFIED");
}
export function inspectMarketPriceQuality(rows:readonly QualityRow[],minimum=0.98,expectedRosterCount=rows.length){
  const total=Math.max(rows.length,expectedRosterCount);
  const knownVolume=rows.filter(r=>r.trade_volume!==null&&Number.isFinite(r.trade_volume)&&r.trade_volume>=0).length;
  const noTrade=rows.filter(r=>r.price_status==="NO_TRADE"&&r.trade_volume===0).length;
  const verified=rows.filter(hasVerifiedMarketPrice).length;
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

