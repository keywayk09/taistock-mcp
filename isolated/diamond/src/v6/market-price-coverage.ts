export type MarketPriceCoverageInput = { requested: number; verifiedPrice: number; noTrade: number; threshold?: number };
export function marketPriceCoverage({requested,verifiedPrice,noTrade,threshold=0.98}:MarketPriceCoverageInput){
  if(!Number.isSafeInteger(requested)||requested<0||!Number.isSafeInteger(verifiedPrice)||verifiedPrice<0||!Number.isSafeInteger(noTrade)||noTrade<0||verifiedPrice+noTrade>requested||!Number.isFinite(threshold)||threshold<0||threshold>1)throw Error("MARKET_PRICE_COVERAGE_INPUT");
  const classified=verifiedPrice+noTrade;
  const trade_price_coverage=requested?verifiedPrice/requested:0;
  const classification_coverage=requested?classified/requested:0;
  return {requested,verified_price:verifiedPrice,no_trade:noTrade,classified,trade_price_coverage,classification_coverage,trade_price_eligible:trade_price_coverage>=threshold,classification_eligible:classification_coverage>=threshold};
}

