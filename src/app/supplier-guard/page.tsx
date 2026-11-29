import SupplierGuardManager from "./SupplierGuardManager";

export default async function SupplierGuardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const field = (key: string) => typeof query[key] === "string" ? query[key] : "";
  return <SupplierGuardManager initialOffer={field("offer")} initialShop={field("shop")} initialName={field("name")} />;
}
