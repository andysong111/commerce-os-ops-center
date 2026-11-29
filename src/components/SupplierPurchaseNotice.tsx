"use client";

import { createElement } from "react";
import "../../public/product-launch-tracker-app/lib/supplier-notice.mjs";

export function SupplierPurchaseNotice({ value, name = "" }: { value: string; name?: string }) {
  return createElement("supplier-purchase-notice", { link: value, supplier: name });
}
