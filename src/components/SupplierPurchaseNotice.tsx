"use client";

import { createElement } from "react";
export { checkNewPurchaseLinks } from "../../public/product-launch-tracker-app/lib/supplier-notice.mjs";

export function SupplierPurchaseNotice({ value, name = "", checkPreview = false }: { value: string; name?: string; checkPreview?: boolean }) {
  return createElement("supplier-purchase-notice", { link: value, supplier: name, "check-preview": checkPreview ? "" : undefined });
}
