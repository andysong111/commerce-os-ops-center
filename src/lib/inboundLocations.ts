export type InboundLocationKey = {barcode:string;modelNo:string;intakeId?:string;outboxId?:string};
export type InboundLocation = {sourceBarcode:string;barcode:string;modelNo:string;skuId:string|null;catalogBarcode:string|null};
export async function readInboundLocations(keys:InboundLocationKey[]) {
  const base=(process.env.PRODUCT_MASTER_BASE_URL || "https://commerce-os-product-master.vercel.app").trim();
  const url=new URL("/api/integrations/inbound-locations",base);
  const secret=process.env.PRODUCT_MASTER_INTEGRATION_SECRET?.trim();
  if (!secret || url.protocol !== "https:") throw new Error("INBOUND_LOCATION_CONNECTION");
  const response=await fetch(url,{method:"POST",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(45_000),
    headers:{"content-type":"application/json","x-commerce-os-integration-secret":secret},body:JSON.stringify({keys})});
  const result=await response.json();
  if (!response.ok || !result.ok || !Array.isArray(result.rows)) throw new Error(typeof result.code==="string" && /^INBOUND_[A-Z_]+$/.test(result.code)?result.code:"INBOUND_LOCATION_UNVERIFIED");
  const bySource=new Map<string,InboundLocation>(), targets=new Set<string>();
  for(const row of result.rows as InboundLocation[]){
    const key=keys.find(k=>k.barcode===row.sourceBarcode);
    if(!key || bySource.has(row.sourceBarcode) || targets.has(row.barcode) || !/^B[A-Z]{2}\d+-\d+$/.test(row.barcode) ||
       !row.modelNo || (key.modelNo!==key.barcode && key.modelNo!==row.modelNo) || (!row.skuId && !key.intakeId)) throw new Error("INBOUND_LOCATION_UNVERIFIED");
    bySource.set(row.sourceBarcode,row);targets.add(row.barcode);
  }
  if(bySource.size!==keys.length) throw new Error("INBOUND_LOCATION_UNVERIFIED");
  return bySource;
}
