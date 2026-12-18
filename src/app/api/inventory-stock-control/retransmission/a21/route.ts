import { loadAuthoritativeInventoryStockReport } from "@/lib/inventoryStockAuthoritativeReport";
import { loadShoplingStockRetransmissionState, SHOPLING_STOCK_RETRANSMISSION_REQUEST_OPERATION_TYPE } from "@/lib/inventoryShoplingRetransmission";
import { storeInventoryOperationBatch } from "@/lib/inventoryStockBulkStore";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { loadProductMasterInventoryIdentities } from "@/lib/productMasterInventoryIdentity";
import { directStockCommandId, directStockJobId } from "@/lib/shoplingDirectCommand";
import { prepareShoplingStockBatch } from "@/lib/shopling/shoplingStockBatchService";
import { bindStockBatchPlans } from "@/lib/shoplingStockBatchPreflight";
import { verifyA21RecoveryProducts } from "@/lib/shoplingStockA21Recovery";
import { supportsStockMultiSearch } from "@/lib/shoplingStockLaunchPlan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function current() {
  const { report } = await loadAuthoritativeInventoryStockReport();
  if (report.state !== "READY") throw new Error("REPORT_UNAVAILABLE");
  return loadShoplingStockRetransmissionState(report);
}

export async function POST(request: Request) {
  if (!isSameOriginOpsRequest(request)) return Response.json({ ok: false }, { status: 401 });
  try {
    const body = await request.json();
    const { latest, a21Recovery: source } = await current();
    if (!source || !latest || !supportsStockMultiSearch(body.extensionVersion)
      || source.sourceRequestId !== body.sourceRequestId || source.batchId !== body.batchId
      || JSON.stringify(source.barcodes) !== JSON.stringify(body.barcodes)) throw new Error("SOURCE_CHANGED");

    const identities = await loadProductMasterInventoryIdentities(source.barcodes);
    if (identities.length !== latest.items.length || latest.items.some(item => !identities.some(identity =>
      identity.state === "READY" && identity.barcode === item.barcode && identity.modelNo === item.modelNo && identity.productKind === "SINGLE"))) {
      throw new Error("IDENTITY_CHANGED");
    }
    const requestId = directStockCommandId(source.batchId);
    const input = latest.items.map(({ barcode, modelNo, productName, desiredSince }) => ({
      jobId: directStockJobId(requestId, barcode, "SOLD_OUT"), barcode, modelNo, productName, desiredSince,
      desiredStatus: "SOLD_OUT" as const, productKind: "SINGLE" as const, mode: "REPLAY" as const,
      directOperatorCommand: true as const,
    }));
    const batch = await prepareShoplingStockBatch(input);
    verifyA21RecoveryProducts(source.targets, batch.products);
    const items = bindStockBatchPlans(input, batch);
    const command = {
      requestId, occurredAt: new Date().toISOString(), reportFingerprint: "DIRECT_OPERATOR_BCODE_COMMAND_V1",
      reason: "A21 검색 단계 중단 후 기존 품절 기준 유지 " + source.sourceRequestId, items,
    };
    if (JSON.stringify((await current()).a21Recovery) !== JSON.stringify(source)) throw new Error("STALE");
    const sourceEventId = "shopling-stock-retransmission:" + requestId;
    // Insert-only with a deterministic id. Never append another inventory reset.
    await storeInventoryOperationBatch([{
      operationType: SHOPLING_STOCK_RETRANSMISSION_REQUEST_OPERATION_TYPE,
      sourceEventId, correlationId: sourceEventId, snapshot: command,
    }], { requireNewCommand: true });
    const verified = (await current()).latest;
    if (verified?.requestId !== requestId || verified.items.length !== items.length || verified.items.some((it, i) =>
      it.state !== "PENDING" || it.jobId !== items[i].jobId || it.barcode !== items[i].barcode
      || it.desiredSince !== items[i].desiredSince || it.stockBatchPlan !== items[i].stockBatchPlan
      || it.desiredStatus !== "SOLD_OUT" || it.productKind !== "SINGLE" || !it.directOperatorCommand)) throw new Error("READBACK");
    return Response.json({
      ok: true, batchId: source.batchId, commandRequestId: requestId, stockPlanProducts: batch.products,
      jobs: items.map(item => ({
        ...item, retransmissionRequestId: requestId, goodsKeys: [], exactInventoryQuantity: 0,
        resetAt: item.desiredSince, route: ["SHOPLING_API_PRODUCT_STATUS", "A21_GOODS_KEY_PRODUCT_SALE_STATUS"],
      })),
      message: "기존 재고 이력을 유지하고 품절 " + items.length + "건의 마켓 전송만 시작합니다.",
    });
  } catch {
    return Response.json({ ok: false, message: "원본 작업과 현재 상품 상태 또는 대기 목록을 확인하지 못해 전송하지 않았습니다. 새로고침 후 최근 작업을 확인해 주세요." }, { status: 409 });
  }
}
