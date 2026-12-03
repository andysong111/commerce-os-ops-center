import {
  INVENTORY_STOCKOUT_RESET_OPERATION_TYPE,
  normalizeStockoutResetInput,
} from "@/lib/inventoryStockControl";
import { type InventoryBulkOperationInput, storeInventoryOperationBatch } from "@/lib/inventoryStockBulkStore";
import { directStockCommandId, directStockJobId } from "@/lib/shoplingDirectCommand";
import {
  INVENTORY_MANUAL_ON_SALE_OPERATION_TYPE,
  normalizeInventoryManualOnSaleInput,
} from "@/lib/inventoryManualOnSale";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import {
  loadProductMasterInventoryIdentities,
  normalizeInventoryBarcode,
} from "@/lib/productMasterInventoryIdentity";
import {
  INVENTORY_STOCKTAKE_BASELINE_OPERATION_TYPE,
  normalizeInventoryStocktakeBaselineInput,
} from "@/lib/inventoryStocktakeBaselines";
import {
  INVENTORY_STOCK_ESTIMATE_BASELINE_OPERATION_TYPE,
  normalizeInventoryStockEstimateInput,
} from "@/lib/inventoryStockEstimateBaselines";
import {
  SHOPLING_STOCK_RETRANSMISSION_REQUEST_OPERATION_TYPE,
  type ShoplingStockRetransmissionRequest,
} from "@/lib/inventoryShoplingRetransmission";

import { prepareShoplingStockBatch } from "@/lib/shopling/shoplingStockBatchService";
import { bindStockBatchPlans, type StockBatchPlanFields } from "@/lib/shoplingStockBatchPreflight";



type RawStocktakeItem = {
  barcode?: unknown;
  baselineQuantity?: unknown;
};

type RawStockEstimateItem = {
  barcode?: unknown;
  estimatedQuantity?: unknown;
  stockBand?: unknown;
};

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").trim();
}

function unauthorized() {
  return Response.json(
    {
      ok: false,
      code: "INVENTORY_UNIFIED_BATCH_UNAUTHORIZED",
      message: "통합 재고 작업을 실행할 권한이 필요합니다.",
    },
    { status: 401, headers: { "cache-control": "no-store" } },
  );
}

function directJob(
  requestId: string,
  event: {
    barcode: string;
    productKind: "OPTION" | "SINGLE";
    modelNo: string | null;
    occurredAt: string;
  },
  identity: {
    productName?: string | null;
    optionName?: string | null;
  },
  desiredStatus: "SOLD_OUT" | "ON_SALE",
  manualStatusOnly = false,
) {
  return {
    jobId: directStockJobId(requestId, event.barcode, desiredStatus),
    retransmissionRequestId: requestId,
    barcode: event.barcode,
    productName:
      identity.productName || identity.optionName || event.barcode,
    productKind: event.productKind,
    modelNo: event.modelNo,
    goodsKeys: [] as string[],
    desiredStatus,
    desiredSince: event.occurredAt,
    exactInventoryQuantity: 0,
    ...(manualStatusOnly
      ? { inventoryQuantityKnown: false as const, manualStatusOnly: true as const }
      : {}),
    resetAt: event.occurredAt,
    route:
      event.productKind === "OPTION"
        ? ["SHOPLING_API_OPTION_STATUS", "A21_GOODS_KEY_OPTION_SEND"]
        : ["SHOPLING_API_PRODUCT_STATUS", "A21_GOODS_KEY_PRODUCT_SALE_STATUS"],
    directOperatorCommand: true as const,
  };
}

export async function handleUnifiedInventoryRequest(request: Request) {
  if (!isSameOriginOpsRequest(request)) return unauthorized();

  try {
    return await processUnifiedInventoryBatch(await request.json());
  } catch {
    return Response.json({ ok: false, message: "입력 내용을 확인해 주세요." }, { status: 400 });
  }
}

export async function processUnifiedInventoryBatch(
  body: Record<string, unknown>,
  pickingWrite?: (rows: InventoryBulkOperationInput[], jobs: ReturnType<typeof directJob>[]) => Promise<Awaited<ReturnType<typeof storeInventoryOperationBatch>>>,
  pickingModels?: ReadonlyMap<string, string[]>,
) {
  try {
    const batchId = text(body.batchId);
    const rawStockout = Array.isArray(body.stockoutBarcodes)
      ? body.stockoutBarcodes
      : [];
    const rawOnSale = Array.isArray(body.onSaleBarcodes)
      ? body.onSaleBarcodes
      : [];
    const rawStocktake = Array.isArray(body.stocktakeItems)
      ? (body.stocktakeItems as RawStocktakeItem[])
      : [];
    const rawStockEstimate = Array.isArray(body.stockEstimateItems)
      ? (body.stockEstimateItems as RawStockEstimateItem[])
      : [];
    if (!batchId) throw new Error("INVENTORY_UNIFIED_BATCH_ID_REQUIRED");
    if (batchId.length > 160) throw new Error("INVENTORY_UNIFIED_BATCH_ID_TOO_LONG");

    const invalidBarcodes = [...rawStockout, ...rawOnSale].filter(
      (value) => !normalizeInventoryBarcode(value),
    );
    const stockoutBarcodes = rawStockout.map(normalizeInventoryBarcode);
    const onSaleBarcodes = rawOnSale.map(normalizeInventoryBarcode);
    const stocktakeItems = rawStocktake.map((item) => ({
      barcode: normalizeInventoryBarcode(item?.barcode),
      baselineQuantity: Number(item?.baselineQuantity),
    }));
    const invalidStocktake = stocktakeItems.filter(
      (item) =>
        !item.barcode ||
        !Number.isInteger(item.baselineQuantity) ||
        item.baselineQuantity < (pickingWrite ? 0 : 1) ||
        item.baselineQuantity > 1_000_000,
    );
    const stockEstimateItems = rawStockEstimate.map((item) => ({
      barcode: normalizeInventoryBarcode(item?.barcode),
      stockBand: text(item?.stockBand).toUpperCase(),
      estimatedQuantity:
        item?.estimatedQuantity === undefined
          ? null
          : Number(item.estimatedQuantity),
    }));
    const invalidStockEstimate = stockEstimateItems.filter(
      (item) =>
        !item.barcode ||
        (!(["OUT", "LOW", "NORMAL", "HIGH"].includes(item.stockBand)) &&
          (!Number.isInteger(item.estimatedQuantity) ||
            Number(item.estimatedQuantity) < 0 ||
            Number(item.estimatedQuantity) > 1_000_000)),
    );
    if (invalidBarcodes.length || invalidStocktake.length || invalidStockEstimate.length) {
      return Response.json(
        {
          ok: false,
          code: "INVENTORY_UNIFIED_BATCH_INPUT_INVALID",
          message: "형식이 잘못된 B코드 또는 재고수량이 있어 전체 작업을 시작하지 않았습니다.",
        },
        { status: 400, headers: { "cache-control": "no-store" } },
      );
    }

    const allBarcodes = [
      ...stockoutBarcodes,
      ...onSaleBarcodes,
      ...stocktakeItems.map((item) => item.barcode),
      ...stockEstimateItems.map((item) => item.barcode),
    ];
    if (!allBarcodes.length || allBarcodes.length > 50) {
      throw new Error("INVENTORY_UNIFIED_BATCH_SIZE_INVALID");
    }
    const duplicates = [
      ...new Set(
        allBarcodes.filter(
          (barcode, index) => allBarcodes.indexOf(barcode) !== index,
        ),
      ),
    ];
    if (duplicates.length) {
      return Response.json(
        {
          ok: false,
          code: "INVENTORY_UNIFIED_BATCH_BARCODE_CONFLICT",
          conflicts: duplicates,
          message: `같은 B코드가 둘 이상의 작업에 입력되었습니다: ${duplicates.join(", ")}`,
        },
        { status: 409, headers: { "cache-control": "no-store" } },
      );
    }

    if (stockEstimateItems.length) {
      const { loadReceiptStockHeads } = await import("./receiptStockStore");
      const exact = await loadReceiptStockHeads(stockEstimateItems.map(item => item.barcode));
      if (exact.size) return Response.json({ ok: false, message: [...exact.keys()].join(", ") + "는 실입고 기준 정확재고를 사용합니다. 수량 정정은 실사로 입력해 주세요." }, { status: 409 });
    }
    const identities = await loadProductMasterInventoryIdentities(allBarcodes);
    const blocked = identities.filter(
      (identity) => identity.state !== "READY" || !identity.productKind,
    );
    if (blocked.length) {
      return Response.json(
        {
          ok: false,
          code: "INVENTORY_UNIFIED_BATCH_IDENTITY_BLOCKED",
          blocked,
          message:
            "Product Master에서 정확히 식별되지 않는 B코드가 있어 전체 작업을 저장하지 않았습니다.",
        },
        { status: 409, headers: { "cache-control": "no-store" } },
      );
    }

    const identityByBarcode = new Map(
      identities.map((identity) => [identity.barcode, identity] as const),
    );
    if (identities.length !== allBarcodes.length || allBarcodes.some((code) => !identityByBarcode.has(code)) || identityByBarcode.size !== allBarcodes.length) {
      throw new Error("Product Master의 B코드와 입력 항목이 일치하지 않습니다.");
    }
    if (pickingModels) {
      for (const identity of identities) {
        const models = pickingModels.get(identity.barcode);
        if (!models || (models.length > 0 && (models.length !== 1 || models[0] !== identity.modelNo?.toUpperCase()))) {
          throw new Error(identity.barcode + "의 피킹 목록과 Product Master 모델번호가 일치하지 않습니다.");
        }
      }
    }
    const occurredAt = text(body.occurredAt) || new Date().toISOString();
    const stockoutEvents = stockoutBarcodes.map((barcode) => {
      const identity = identityByBarcode.get(barcode);
      if (!identity?.productKind) {
        throw new Error(`INVENTORY_UNIFIED_IDENTITY_MISSING:${barcode}`);
      }
      return normalizeStockoutResetInput({
        eventId: `unified-stockout:${batchId}:${barcode}`,
        barcode,
        productKind: identity.productKind,
        modelNo: identity.modelNo,
        occurredAt,
        note: "통합 입력 · 창고 실물 품절 확인",
      });
    });
    const onSaleEvents = onSaleBarcodes.map((barcode) => {
      const identity = identityByBarcode.get(barcode);
      if (!identity?.productKind) {
        throw new Error(`INVENTORY_UNIFIED_IDENTITY_MISSING:${barcode}`);
      }
      return normalizeInventoryManualOnSaleInput({
        eventId: `unified-on-sale:${batchId}:${barcode}`,
        barcode,
        productKind: identity.productKind,
        modelNo: identity.modelNo,
        occurredAt,
        note: "통합 입력 · 재고수량 미확정 판매중 전환",
      });
    });
    const stocktakeEvents = stocktakeItems.map((item) => {
      const identity = identityByBarcode.get(item.barcode);
      if (!identity?.productKind) {
        throw new Error(`INVENTORY_UNIFIED_IDENTITY_MISSING:${item.barcode}`);
      }
      return normalizeInventoryStocktakeBaselineInput({
        eventId: `unified-stocktake:${batchId}:${item.barcode}`,
        barcode: item.barcode,
        productKind: identity.productKind,
        modelNo: identity.modelNo,
        baselineQuantity: item.baselineQuantity,
        occurredAt,
        note: pickingWrite ? "모바일 피킹 · 피킹 후 남은 실사 수량" : "통합 입력 · 창고 실물수량 확인",
        allowZero: Boolean(pickingWrite),
      });
    });
    const stockEstimateEvents = stockEstimateItems.map((item) => {
      const identity = identityByBarcode.get(item.barcode);
      if (!identity?.productKind) {
        throw new Error(`INVENTORY_UNIFIED_IDENTITY_MISSING:${item.barcode}`);
      }
      return normalizeInventoryStockEstimateInput({
        eventId: `unified-stock-estimate:${batchId}:${item.barcode}`,
        barcode: item.barcode,
        productKind: identity.productKind,
        modelNo: identity.modelNo,
        estimatedQuantity: item.estimatedQuantity,
        stockBand: item.stockBand,
        occurredAt,
        note: "통합 입력 · 운영자 대략 재고상태 · 발주계산용",
      });
    });

    const requestId = directStockCommandId(batchId);
    const inputJobs = [
      ...stockoutEvents.map((event) =>
        directJob(
          requestId,
          event,
          identityByBarcode.get(event.barcode) || {},
          "SOLD_OUT",
        ),
      ),
      ...onSaleEvents.map((event) =>
        directJob(
          requestId,
          event,
          identityByBarcode.get(event.barcode) || {},
          "ON_SALE",
          true,
        ),
      ),
    ];
    const stockBatch = inputJobs.length && body.stockPlanVersion === 1
      ? await prepareShoplingStockBatch(inputJobs).catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : "샵플링 응답 확인 필요";
          throw new Error(`품절·판매중 입력을 저장하기 전 상품·옵션 조회에서 중단했습니다. B코드의 상품 연결과 옵션 상태를 확인해 주세요. (${reason})`);
        })
      : null;
    const jobs: (typeof inputJobs[number] & StockBatchPlanFields)[] = stockBatch ? bindStockBatchPlans(inputJobs, stockBatch) : inputJobs;
    const commandRequest: ShoplingStockRetransmissionRequest | null = jobs.length
      ? {
          requestId,
          occurredAt,
          reportFingerprint: "DIRECT_OPERATOR_BCODE_COMMAND_V1",
          reason:
            "통합 입력에서 사용자가 B코드별로 명시한 Shopling 품절·판매중 지시",
          items: jobs.map((job) => ({
            jobId: job.jobId,
            barcode: job.barcode,
            productName: job.productName,
            modelNo: job.modelNo,
            productKind: job.productKind,
            desiredStatus: job.desiredStatus,
            desiredSince: job.desiredSince,
            ...(stockBatch && "stockBatchPlan" in job ? {
              stockBatchPlan: job.stockBatchPlan,
              stockBatchDependencies: job.stockBatchDependencies,
            } : {}),
            mode: "REPLAY" as const,
            directOperatorCommand: true,
          })),
        }
      : null;

    const rows: InventoryBulkOperationInput[] = [
      ...stockoutEvents.map((event) => ({
        operationType: INVENTORY_STOCKOUT_RESET_OPERATION_TYPE,
        sourceEventId: `inventory-stockout-reset:${encodeURIComponent(event.eventId)}`,
        correlationId: `inventory-stock:${event.barcode}`,
        snapshot: event,
      })),
      ...onSaleEvents.map((event) => ({
        operationType: INVENTORY_MANUAL_ON_SALE_OPERATION_TYPE,
        sourceEventId: `inventory-manual-on-sale:${encodeURIComponent(event.eventId)}`,
        correlationId: `inventory-stock:${event.barcode}`,
        snapshot: event,
      })),
      ...stocktakeEvents.map((event) => ({
        operationType: INVENTORY_STOCKTAKE_BASELINE_OPERATION_TYPE,
        sourceEventId: `inventory-stocktake:${encodeURIComponent(event.eventId)}`,
        correlationId: `inventory-stock:${event.barcode}`,
        snapshot: event,
      })),
      ...stockEstimateEvents.map((event) => ({
        operationType: INVENTORY_STOCK_ESTIMATE_BASELINE_OPERATION_TYPE,
        sourceEventId: `inventory-stock-estimate:${encodeURIComponent(event.eventId)}`,
        correlationId: `inventory-stock:${event.barcode}`,
        snapshot: event,
      })),
      ...(commandRequest
        ? [
            {
              operationType:
                SHOPLING_STOCK_RETRANSMISSION_REQUEST_OPERATION_TYPE,
              sourceEventId: `shopling-stock-retransmission:${commandRequest.requestId}`,
              correlationId: `shopling-stock-retransmission:${commandRequest.requestId}`,
              snapshot: commandRequest,
            },
          ]
        : []),
    ];
    const storage = pickingWrite
      ? await pickingWrite(rows, jobs)
      : await storeInventoryOperationBatch(rows, {requireNewCommand: Boolean(commandRequest)});
    return Response.json(
      {
        ok: true,
        batchId,
        savedCount: allBarcodes.length,
        counts: {
          stockout: stockoutEvents.length,
          onSale: onSaleEvents.length,
          stocktake: stocktakeEvents.length,
          stockEstimate: stockEstimateEvents.length,
        },
        identities,
        jobs,
        commandRequestId: commandRequest?.requestId ?? null,
        stockPlanProducts: stockBatch?.products ?? [],
        storage,
        message:
          `통합 재고 작업 ${allBarcodes.length}건을 저장했습니다. ` +
          `품절 ${stockoutEvents.length}건과 판매중 ${onSaleEvents.length}건은 Shopling 즉시 전송하며 ` +
          `정확 재고 ${stocktakeEvents.length}건은 새 기준점으로 확정하고, 대략 재고 ${stockEstimateEvents.length}건은 발주계산용 추정치로 저장했습니다.`,
      },
      {
        status: storage.insertedCount > 0 ? 201 : 200,
        headers: { "cache-control": "no-store" },
      },
    );
  } catch (error) {
    if (error instanceof Error && error.message === "INVENTORY_COMMAND_ALREADY_STORED") {
      return Response.json({
        ok: false, code: error.message,
        message: "이 실행번호로 저장된 작업이 있습니다. 중복 전송을 막기 위해 이번 호출을 중단했습니다. 기존 실행 기록을 확인해 주세요.",
      }, {status: 409, headers: {"cache-control": "no-store"}});
    }
    return Response.json(
      {
        ok: false,
        code: "INVENTORY_UNIFIED_BATCH_FAILED",
        message:
          error instanceof Error
            ? error.message
            : "통합 재고 작업을 저장하지 못했습니다.",
      },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
}
