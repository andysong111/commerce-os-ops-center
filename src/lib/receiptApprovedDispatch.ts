import type { CatalogHit } from "./receiptUniverseCore";
type Proof = {goods:string; options:{opt:string;label:string;parts:{barcode:string;quantity:number}[]}[]};
const label=(s:string)=>s.normalize("NFKC").split(":").at(-1)?.trim();
export function approvedDispatchUnits(hits:CatalogHit[], proof?:Proof) {
  const units=new Map<string,number>();
  if(!proof || !hits.length || proof.options.length!==hits.length) return units;
  for(const h of hits){
    const matches=proof.options.filter(o=>o.opt===h.optionId);
    const option=matches[0],part=option?.parts?.[0];
    if(h.proof!=="option" || h.goodsKey!==proof.goods || units.has(h.optionId) || matches.length!==1 ||
       !part || option.parts.length!==1 || part.barcode!==h.barcode || !Number.isSafeInteger(part.quantity) || part.quantity<1 ||
       !h.optionName || label(h.optionName)!==option.label) return new Map<string,number>();
    units.set(h.optionId,part.quantity);
  }
  return units;
}
export type { Proof as DispatchProof };
