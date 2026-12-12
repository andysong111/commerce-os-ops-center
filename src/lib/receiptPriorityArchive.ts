import { createHash } from "node:crypto";
import type { StorefrontLink } from "./receiptMarketObservation";

export function listingIdentity(r:StorefrontLink) { return JSON.stringify([r.id,r.key,r.mall,r.account,r.code]); }
export function pickFingerprint(key:string){return createHash("sha256").update("receipt-pick-v1:"+key).digest("hex");}
export type ArchivedPriority = { identities:string[]; picks:{key:string;barcode:string}[]; priceWatch:string[] };
