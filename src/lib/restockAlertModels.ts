import { loadProductMasterInventoryIdentities } from "./productMasterInventoryIdentity";
import { RestockInputError, type RestockModel } from "./restockAlertCore";
import { createSupabaseAdminClient } from "./supabase/admin";
import { shoplingAccountFingerprint } from "./shopling/shoplingBcodeIndex";
import { shoplingReadConfigFromEnv } from "./shopling/shoplingReadClient";

export async function restockModels(query: string) {
  const exact = /^B[A-Z]{1,2}\d+-\d+$/.test(query);
  if (query.length > 32 || (!exact && !/^B[A-Z]{1,2}\d+-?$/.test(query)))
    return { models: [], conflict: false };
  let codes = [query];
  if (!exact) {
    const db = await createSupabaseAdminClient();
    if (!db) throw new Error("DATABASE");
    const result = await db.rpc("restock_option_barcodes", {
      p_account: shoplingAccountFingerprint(
        shoplingReadConfigFromEnv(process.env),
      ),
      p_base: query.replace(/-$/, ""),
    });
    if (result.error || !Array.isArray(result.data))
      throw new Error("DATABASE");
    codes = result.data.map((r: { barcode: string }) => r.barcode);
  }
  const identities = await loadProductMasterInventoryIdentities(codes);
  const models: RestockModel[] = [];
  for (const row of identities) {
    if (row.state === "READY" && row.skuId && row.modelNo && row.productName)
      models.push({
        barcode: row.barcode,
        skuId: row.skuId,
        modelNo: row.modelNo,
        productName: row.productName,
        optionName: row.optionName || "",
      });
  }
  models.sort((a, b) =>
    a.barcode.localeCompare(b.barcode, "en", { numeric: true }),
  );
  return { models, conflict: identities.some((r) => r.state === "CONFLICT") };
}

export async function selectedRestockModel(
  barcode: string,
  selection: unknown,
) {
  if (selection == null) return undefined;
  const { models } = await restockModels(barcode);
  const model = models.find(
    (m) =>
      m.skuId === (selection as RestockModel).skuId && m.barcode === barcode,
  );
  if (!model || (selection as RestockModel).barcode !== barcode)
    throw new RestockInputError(
      "상품 원장의 모델 연결이 바뀌었습니다. B코드를 다시 조회해 선택해 주세요.",
    );
  return model;
}
