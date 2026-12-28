import { unstable_cache } from "next/cache";
import { loadLegacySeoInventoryCatalog } from "./legacySeoInventoryCatalog";
import type { Product } from "./partnerCatalog";

// Only public master photos may leave the server. Never forward a signed URL,
// a supplier link or any other field of the inventory response to a member.
export function publicPhoto(value:string) {
  try {
    const url=new URL(value);
    if (!["http:","https:"].includes(url.protocol) || url.port || url.username || url.password || url.hash) return;
    const host=url.hostname, path=url.pathname;
    const storage=host.endsWith(".supabase.co") && path.startsWith("/storage/v1/object/public/product-launch-assets/");
    if (!(storage || (host==="img.shopling.co.kr" && path.startsWith("/prodImg/")) ||
      ["ai.esmplus.com","gi.esmplus.com"].includes(host) ||
      (host==="ai-saurus.com" && /^\/api\/saas\/(public|marketplace)-assets\//.test(path)))) return;
    if (url.search && !(storage && /^\?v=[\w.-]+$/.test(url.search))) return;
    url.protocol="https:";
    return url.href;
  } catch { return }
}

// Cache only model/image pairs. Membership, sale status and documents are never cached.
const photos=unstable_cache(async (models:string[])=>{
  const requested=new Set(models);
  const images:Record<string,string>={};
  const seen=new Set<string>();
  for (const row of await loadLegacySeoInventoryCatalog(models, AbortSignal.timeout(6000))) {
    const model=row.modelNo.trim().toUpperCase();
    if (!requested.has(model)) continue;
    const image=publicPhoto(row.mainImageUrl);
    if (image && !seen.has(model)) images[model]=image;
    else delete images[model];
    seen.add(model);
  }
  return images;
},["partner-catalog-photos-v1"],{revalidate:3600});

export async function withCatalogImages(items:Product[]) {
  const models=items.map(p=>p.model).sort();
  const images:Record<string,string>={};
  for (let i=0;i<models.length;i+=300) {
    try { Object.assign(images,await photos(models.slice(i,i+300))) }
    catch { console.warn("[partner-catalog] product photos unavailable") }
  }
  return items.map(p=>({...p,image:images[p.model]}));
}
