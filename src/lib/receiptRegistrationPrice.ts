import { buildInternalMallPriceTargets, internalPriceGroupTarget, normalizeInternalPriceGroup } from "./internalChinaPriceGroupPolicy.ts";
import { monthlyLiveProduct, monthlyMallPrices, monthlyMoney, type MonthlyObservation, type MonthlyPriceCandidate, type MonthlyPriceWrite } from "./monthlyPriceCore.ts";

export function registrationMarketPrice(candidate: MonthlyPriceCandidate, profile: string, market: string,
  rows: Record<string, unknown>[], observed: MonthlyObservation, fixed: ReadonlyMap<string,number>) {
  if (candidate.reason || candidate.pricingBasis !== "RECEIVED_COST" ||
      observed.goodsKey !== candidate.goodsKey || !normalizeInternalPriceGroup(profile) ||
      candidate.productGroup !== profile || rows.some(r=>r.prod_group && normalizeInternalPriceGroup(r.prod_group)!==profile)) {
    throw new Error("등록할 상품의 입고원가·옵션·등록 그룹을 확인하세요.");
  }
  const live=monthlyLiveProduct(candidate,rows);
  const byId=new Map(live.options.map(option=>[option.optionId,option]));
  const finalPrices=candidate.options.map(option=>{
    const cost=monthlyMoney(fixed.get(option.barcode) ?? option.currentCostKrw);
    const groupPrice=internalPriceGroupTarget({latestCostKrw:cost,unitsPerOrder:monthlyMoney(option.unitsPerOrder),productGroup:profile});
    const price=buildInternalMallPriceTargets({productGroup:profile,groupTargetPrice:groupPrice}).find(m=>m.mallKey===market);
    if (!price) throw new Error("등록 그룹에 해당 마켓의 가격정책이 없습니다.");
    return {target:monthlyMoney(price.targetPrice),add:byId.get(option.optionId)!.amount};
  });
  const bases=new Set(finalPrices.map(option=>option.target-option.add));
  if (bases.size!==1) throw new Error("입고 옵션별 정책가에 맞춰 공통 옵션 추가금을 먼저 저장해야 합니다.");
  const sellPrice=monthlyMoney([...bases][0]);
  const before=monthlyMallPrices(observed,market);
  const target={...before,sellPrice,consumerPrice:monthlyMoney(sellPrice*2)};
  const write:MonthlyPriceWrite={kind:"MALL_PRICE",mallKey:market,before,target,consumerPolicy:"DOUBLE_MALL_SELL_PRICE"};
  return {matches:before.sellPrice===target.sellPrice && before.consumerPrice===target.consumerPrice,write};
}
