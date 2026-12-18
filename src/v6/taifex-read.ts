const BASE = "https://www.taifex.com.tw/cht/3/";
const API = "https://openapi.taifex.com.tw/v1/";
const products: Record<string, string> = {
  "臺股期貨": "TX", "小型臺指期貨": "MTX", "微型臺指期貨": "TMF",
  "臺指選擇權": "TXO", "電子期貨": "TE", "金融期貨": "TF",
  "電子選擇權": "TEO", "金融選擇權": "TFO",
};
const categories = new Set(["自營商", "投信", "外資"]);
const clean = (s: string) => s.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").trim();
export function tableRows(html: string): string[][] {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(m =>
    [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(c => clean(c[1])));
}
function number(s: string): number {
  const v = s.replace(/,/g, "");
  if (!/^-?\d+$/.test(v)) throw new Error("INVALID_OFFICIAL_NUMBER");
  return Number(v);
}
export function institutionalRows(html: string, optionsBySide = false) {
  const date = html.match(/日期\s*(\d{4})\/(\d{2})\/(\d{2})/);
  if (!date) throw new Error("OFFICIAL_DATE_NOT_FOUND");
  const rows: any[] = [];
  let product = "", side: string | null = null;
  for (const raw of tableRows(html)) {
    let cells = [...raw];
    if (/^\d+$/.test(cells[0] ?? "") && cells.length >= 15) {
      product = cells[1]; side = null; cells = cells.slice(2);
    } else if (cells[0]?.endsWith("小計") || cells[0]?.includes("合計")) {
      product = ""; continue;
    }
    if (optionsBySide && (cells[0] === "買權" || cells[0] === "賣權")) {
      side = cells.shift()!;
    }
    if (!product || !categories.has(cells[0]) || cells.length !== 13) continue;
    const [tradingLong, , tradingShort, , tradingNet, , oiLong, , oiShort, , oiNet] = cells.slice(1).map(number);
    if (tradingLong - tradingShort !== tradingNet || oiLong - oiShort !== oiNet)
      throw new Error("OFFICIAL_NET_MISMATCH");
    rows.push({ product: products[product] ?? product, product_name: product, investor: cells[0],
      option_side: side, trading: { long: tradingLong, short: tradingShort, net: tradingNet },
      open_interest: { long: oiLong, short: oiShort, net: oiNet } });
  }
  if (!rows.length) throw new Error("OFFICIAL_ROWS_NOT_FOUND");
  return { date: date.slice(1).join("-"), rows };
}
export function putCallRows(html: string) {
  return tableRows(html).filter(r => r.length === 7 && /^\d{4}\/\d{1,2}\/\d{1,2}$/.test(r[0])).map(r => {
    const [y,m,d] = r[0].split("/");
    const putVolume = number(r[1]), callVolume = number(r[2]), putOi = number(r[4]), callOi = number(r[5]);
    return { date: [y,m.padStart(2,"0"),d.padStart(2,"0")].join("-"), put_volume: putVolume,
      call_volume: callVolume, put_oi: putOi, call_oi: callOi,
      volume_ratio_percent: callVolume ? 100 * putVolume / callVolume : null,
      oi_ratio_percent: callOi ? 100 * putOi / callOi : null };
  });
}
async function page(path: string, body?: URLSearchParams) {
  const response = await fetch(BASE + path, { method: body ? "POST" : "GET",
    ...(body ? { body, headers: { "content-type": "application/x-www-form-urlencoded" } } : {}),
    signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error("TAIFEX_HTTP_" + response.status);
  return response.text();
}
function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year:"numeric", month:"2-digit", day:"2-digit" }).format(new Date());
}
function requestedDate(args: Record<string, unknown>) {
  const raw = args.date ?? args.as_of ?? args.trade_date ?? args.end_date ?? today();
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw) ||
      !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0,10) !== raw)
    throw new Error("INVALID_DATE");
  return raw;
}
export function marketOi(html: string, code: string): number | null {
  const rows = tableRows(html).filter(r => r.length >= 15 && r[0] === code && /^\d{6}(W\d+)?$/.test(r[1]));
  if (!rows.length) return null;
  try { return rows.reduce((sum,r) => sum + number(r[12]), 0); } catch { return null; }
}
async function nonInstitutionalRatio(code: string, date: string, rows: ReturnType<typeof institutionalRows>["rows"]) {
  const inst = rows.filter(r => r.product === code && !r.option_side);
  if (inst.length !== 3) return null;
  const form = new URLSearchParams({ queryDate: date.replace(/-/g,"/"), commodity_idt: code,
    commodity_id: code, marketCode: "0", MarketCode: "0", doQuery: "1", queryType: "1" });
  const html = await page("futDailyMarketReport", form);
  const echoed = html.match(/name="queryDate"[^>]*value=["']([^"']+)/)?.[1]?.replace(/\//g,"-");
  const total = echoed === date ? marketOi(html, code) : null;
  if (!total) return null;
  const long = total - inst.reduce((n,r) => n + r.open_interest.long, 0);
  const short = total - inst.reduce((n,r) => n + r.open_interest.short, 0);
  if (long < 0 || short < 0 || long > total || short > total) return null;
  return { market_open_interest: total, non_institutional_long: long, non_institutional_short: short,
    net: long - short, net_percent_of_market_oi: 100 * (long - short) / total,
    long_short_ratio: short ? long / short : null,
    net_percent_of_non_institutional_sides: long + short ? 100 * (long - short) / (long + short) : null,
    definition: "非三大法人部位估計，非交易所直接公布的散戶身分資料" };
}
function filterRows(rows: any[], args: Record<string, unknown>) {
  const rawProduct = String(args.product ?? "").trim();
  const aliases: Record<string,string> = { TXF: "TX", MXF: "MTX", "大台": "TX", "小台": "MTX", "微台": "TMF", "選擇權": "TXO" };
  const product = aliases[rawProduct.toUpperCase()] ?? products[rawProduct] ?? rawProduct.toUpperCase();
  const who = String(args.who ?? "all");
  const investors: Record<string,string> = { foreign: "外資", trust: "投信", dealer: "自營商", "外資及陸資": "外資", "外資": "外資", "投信": "投信", "自營商": "自營商" };
  const investor = investors[who];
  if (who !== "all" && !investor) throw new Error("INVALID_INVESTOR");
  const side = String(args.side ?? "all").toUpperCase();
  if (!["ALL","CALL","PUT"].includes(side)) throw new Error("INVALID_OPTION_SIDE");
  return rows.filter(r => (!product || r.product === product || r.product_name === rawProduct) &&
    (!investor || r.investor === investor) &&
    (side === "ALL" || r.option_side === (side === "CALL" ? "買權" : "賣權")));
}
export async function readTaifex(tool: string, args: Record<string, unknown> = {}) {
  const date = requestedDate(args);
  const futures = tool.includes("futures"), options = tool.includes("options");
  const daily = tool.endsWith("_daily");
  if (daily) {
    const endpoint = futures ? "DailyMarketReportFut" : "DailyMarketReportOpt";
    const response = await fetch(API + endpoint, { signal: AbortSignal.timeout(18000) });
    if (!response.ok) throw new Error("TAIFEX_HTTP_" + response.status);
    const data = await response.json() as Record<string,string>[];
    const rows = data.filter(r => r.Date === date.replace(/-/g,"") && (futures ? ["TX","MTX","TMF"].includes(r.Contract) : r.Contract === "TXO"));
    if (rows.length) return { ok: true, status: "READY", date, source: API + endpoint,
      previous_day_substitution: false, rows };
    // The open-data feed can lag the exchange's date-specific report.
    const codes = futures ? ["TX", "MTX", "TMF"] : ["TXO"];
    const reports = await Promise.all(codes.map(async code => {
      const form = new URLSearchParams({ queryDate: date.replace(/-/g,"/"), commodity_idt: code,
        commodity_id: code, marketCode: "0", MarketCode: "0", doQuery: "1", queryType: "1" });
      const html = await page(futures ? "futDailyMarketReport" : "optDailyMarketReport", form);
      const echoed = html.match(/name="queryDate"[^>]*value=["']([^"']+)/)?.[1]?.replace(/\//g,"-");
      if (echoed !== date) return [];
      return tableRows(html).filter(r => r[0] === code && r.length >= (futures ? 15 : 16) &&
        /^\d{6}(W\d+)?$/.test(r[1])).map(r => futures
          ? { date, contract: code, month: r[1], open: r[2], high: r[3], low: r[4], close: r[5],
              after_hours_volume: r[8], regular_volume: r[9], total_volume: r[10], settlement: r[11], open_interest: r[12] }
          : { date, contract: code, month: r[1], expiry: r[2], strike: r[3], side: r[4], open: r[5],
              high: r[6], low: r[7], close: r[8], settlement: r[9], after_hours_volume: r[12],
              regular_volume: r[13], total_volume: r[14], open_interest: r[15] });
    }));
    const latest = reports.flat();
    const limit = typeof args.limit === "number" && Number.isInteger(args.limit) ? Math.max(1, Math.min(2500,args.limit)) : 100;
    return { ok: !!latest.length, status: latest.length ? "READY" : "DATE_UNAVAILABLE", date,
      source: BASE + (futures ? "futDailyMarketReport" : "optDailyMarketReport"),
      previous_day_substitution: false, total_rows: latest.length, rows: latest.slice(0,limit) };
  }
  const paths = tool.includes("general") ? ["futContractsDateExcel", "optContractsDateExcel", "callsAndPutsDateExcel"]
    : futures ? ["futContractsDateExcel"] : ["optContractsDateExcel", "callsAndPutsDateExcel"];
  const reports = await Promise.all(paths.map(async path => {
    const report = institutionalRows(await page(path), path === "callsAndPutsDateExcel");
    return { ...report, source: BASE + path };
  }));
  if (reports.some(r => r.date !== date)) return { ok: false, status: "DATE_UNAVAILABLE", requested_date: date,
    source_dates: reports.map(r => r.date), previous_day_substitution: false };
  const rows = reports.flatMap(r => r.rows);
  const errors: string[] = [];
  const ratios: Record<string,unknown> = {};
  if (!options && (futures || tool.includes("general"))) {
    const requestedProduct = String(args.product ?? "").trim().toUpperCase();
    const ratioCodes = requestedProduct ? (["MTX","MXF","小台","小型臺指期貨"].includes(requestedProduct) ? ["MTX"] : ["TMF","微台","微型臺指期貨"].includes(requestedProduct) ? ["TMF"] : []) : ["MTX","TMF"];
    await Promise.all(ratioCodes.map(async code => {
      try { ratios[code] = await nonInstitutionalRatio(code, date, rows); }
      catch { ratios[code] = null; errors.push(code + "_MARKET_OI_UNAVAILABLE"); }
    }));
  }
  let put_call_ratio: unknown = null;
  if (!futures) {
    try { put_call_ratio = putCallRows(await page("pcRatioExcel")).find(r => r.date === date) ?? null; }
    catch { errors.push("PUT_CALL_RATIO_UNAVAILABLE"); }
  }
  return { ok: true, status: errors.length ? "PARTIAL" : "READY", date, sources: reports.map(r => r.source),
    rows: filterRows(rows, args), non_institutional_ratios: ratios, put_call_ratio, partial_errors: errors,
    previous_day_substitution: false, persistence: "NONE" };
}
