import { randomUUID } from "node:crypto";
import { decideSupplier, supplierIdentity, supplierNameKey, type SupplierRegistry, type SupplierRule } from "../../public/product-launch-tracker-app/lib/supplier-identity.mjs";
import { createSupabaseAdminClient } from "./supabase/admin.ts";

const registryId = "1688-supplier-purchase-policy:v1";
const operation = "SUPPLIER_PURCHASE_POLICY";
export const supplierReasons = ["가송장", "배송지연", "미배송", "기타"] as const;

export class SupplierPolicyError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export function policyErrorResponse(error: unknown) {
  return error instanceof SupplierPolicyError
    ? Response.json({ ok: false, code: "SUPPLIER_PURCHASE_POLICY", message: error.message, externalOrderExecuted: false }, { status: error.status })
    : null;
}

function field(input: Record<string, unknown>, key: string, max: number) {
  const raw = input[key];
  if (raw == null) return "";
  if (typeof raw !== "string" || raw.length > max) throw new SupplierPolicyError("입력 형식과 길이를 확인하세요.");
  return raw.trim();
}

function isRegistry(value: unknown): value is SupplierRegistry {
  if (!value || typeof value !== "object") return false;
  const state = value as SupplierRegistry;
  return Array.isArray(state.rules) && Array.isArray(state.links) &&
    state.rules.every((r) => r && ["offer", "shop", "name"].includes(r.kind) &&
      [r.id, r.key, r.reason, r.createdAt].every((v) => typeof v === "string" && v.length > 0) &&
      typeof r.label === "string" && typeof r.note === "string" && (r.releasedAt === null || typeof r.releasedAt === "string")) &&
    state.links.every((l) => l && typeof l.offerId === "string" && /^\d+$/.test(l.offerId) &&
      typeof l.shop === "string" && supplierIdentity(l.shop).kind === "shop" && typeof l.name === "string" && typeof l.confirmedAt === "string");
}

async function database() {
  const db = await createSupabaseAdminClient();
  if (!db) throw new SupplierPolicyError("주문불가 목록 저장소를 연결할 수 없습니다.", 503);
  return db;
}

export async function readSupplierRegistry(): Promise<{ registry: SupplierRegistry; revision: string | null }> {
  const result = await (await database()).from("commerce_operation_runs").select("result_snapshot,updated_at")
    .eq("source_event_id", registryId).eq("operation_type", operation).limit(1);
  if (result.error || !Array.isArray(result.data)) throw new SupplierPolicyError("주문불가 목록을 조회하지 못했습니다. 잠시 후 다시 시도하세요.", 503);
  if (!result.data.length) return { registry: { rules: [], links: [] }, revision: null };
  const row = result.data[0];
  if (!isRegistry(row?.result_snapshot) || !row.updated_at) throw new SupplierPolicyError("저장된 주문불가 목록을 확인할 수 없습니다.", 503);
  return { registry: row.result_snapshot, revision: String(row.updated_at) };
}

export function applySupplierAction(current: SupplierRegistry, input: Record<string, unknown>, now: string): SupplierRegistry {
  const action = input.action;
  if (action === "release") {
    const id = field(input, "id", 100);
    if (!current.rules.some((rule) => rule.id === id && !rule.releasedAt)) throw new SupplierPolicyError("해제할 활성 항목을 찾지 못했습니다.", 409);
    return { ...current, rules: current.rules.map((rule) => rule.id === id ? { ...rule, releasedAt: now } : rule) };
  }
  const label = field(input, "name", 200);
  if (action === "link" || action === "unlink") {
    const offer = supplierIdentity(field(input, "offer", 4000));
    if (offer.kind !== "offer") throw new SupplierPolicyError("연결할 상품 상세주소 또는 상품번호를 입력하세요.");
    const prior = current.links.find((row) => row.offerId === offer.key);
    if (action === "unlink") {
      if (!prior) throw new SupplierPolicyError("해제할 상품 연결을 찾지 못했습니다.", 409);
      return { ...current, links: current.links.filter((link) => link.offerId !== offer.key) };
    }
    const shop = supplierIdentity(field(input, "shop", 4000));
    if (shop.kind !== "shop") throw new SupplierPolicyError("판매자 이름을 눌러 연 1688 상점 홈 주소를 입력하세요.");
    if (prior && prior.shop !== shop.key) throw new SupplierPolicyError("이미 다른 상점에 연결돼 있습니다. 기존 연결을 확인하고 해제하세요.", 409);
    if (prior) return current;
    return { ...current, links: [...current.links, { offerId: offer.key, shop: shop.key, name: label, confirmedAt: now }] };
  }
  if (action !== "block") throw new SupplierPolicyError("지원하지 않는 작업입니다.");
  const kind = input.kind;
  const value = field(input, "value", 4000);
  const identity = supplierIdentity(value);
  const key = kind === "name" ? supplierNameKey(value) : identity.key;
  if (!key || (kind !== "name" && (identity.kind !== kind || (kind !== "offer" && kind !== "shop"))) || (kind === "name" && value.length > 200)) {
    throw new SupplierPolicyError("선택한 범위와 입력한 상품번호·상점 주소·업체명을 확인하세요.");
  }
  const reason = supplierReasons.find((item) => item === input.reason);
  if (!reason) throw new SupplierPolicyError("주문불가 사유를 선택하세요.");
  if (current.rules.some((r) => r.kind === kind && r.key === key && !r.releasedAt)) throw new SupplierPolicyError("이미 등록된 항목입니다.", 409);
  const rule: SupplierRule = { id: randomUUID(), kind, key, label: kind === "name" ? value : label, reason,
    note: field(input, "note", 400), createdAt: now, releasedAt: null };
  let next = current;
  if (kind === "shop" && input.offers !== undefined) {
    if (!Array.isArray(input.offers) || input.offers.length > 100) throw new SupplierPolicyError("연결할 상품은 100개까지 지정하세요.");
    for (const offer of input.offers) next = applySupplierAction(next, { action: "link", offer, shop: key, name: label }, now);
  }
  return { ...next, rules: [...next.rules, rule] };
}

export async function changeSupplierRegistry(input: Record<string, unknown>, actor: string) {
  const current = await readSupplierRegistry();
  const conflict = () => new SupplierPolicyError("다른 변경이 먼저 저장됐습니다. 목록을 다시 불러온 뒤 확인하세요.", 409);
  if (input.revision !== current.revision) throw conflict();
  const now = new Date().toISOString();
  const registry = applySupplierAction(current.registry, input, now);
  if (registry === current.registry) return current;
  return writeSupplierRegistry(current, registry, actor, now);
}

async function writeSupplierRegistry(current: { revision: string | null }, registry: SupplierRegistry, actor: string, now: string): Promise<{ registry: SupplierRegistry; revision: string }> {
  const values = { result_snapshot: registry, actor_id: actor, finished_at: now };
  const db = (await database()).from("commerce_operation_runs");
  const result = current.revision
    ? await db.update(values).eq("source_event_id", registryId).eq("operation_type", operation).eq("updated_at", current.revision).select("result_snapshot,updated_at")
    : await db.insert({ ...values, operation_type: operation, status: "SUCCEEDED", source: "ops-center", source_event_id: registryId,
        correlation_id: registryId, actor_type: "OPS_OPERATOR" }).select("result_snapshot,updated_at");
  if (result.error?.code === "23505" || (!result.error && Array.isArray(result.data) && !result.data.length)) {
    throw new SupplierPolicyError("다른 변경이 먼저 저장됐습니다. 목록을 다시 불러온 뒤 확인하세요.", 409);
  }
  const row = Array.isArray(result.data) ? result.data[0] : null;
  if (result.error || !isRegistry(row?.result_snapshot) || !row.updated_at) throw new SupplierPolicyError("변경 결과를 확인하지 못했습니다. 목록을 다시 불러오세요.", 503);
  return { registry: row.result_snapshot, revision: String(row.updated_at) };
}

// Only the authenticated owner can publish a sighting. Manual links win on conflict.
export async function recordObservedSupplier(input: Record<string, unknown>, actor: string) {
  const offerId = field(input, "offerId", 20);
  const detailUrl = field(input, "detailUrl", 180);
  const shop = field(input, "shop", 120);
  const name = field(input, "name", 100);
  const store = supplierIdentity(shop);
  if (!/^\d{6,20}$/.test(offerId) || detailUrl.replace(/\/$/, "") !== `https://detail.1688.com/offer/${offerId}.html` ||
      (store.kind !== "shop" || store.key !== shop)) throw new SupplierPolicyError("상품번호와 판매자 카드의 상점 주소를 확인하세요.");

  for (let attempt = 0; ; attempt++) {
    const current = await readSupplierRegistry();
    const prior = current.registry.links.find((link) => link.offerId === offerId);
    if (prior && prior.shop !== shop) throw new SupplierPolicyError("기존에 확인한 상점과 다릅니다. 주문불가 관리에서 확인하세요.", 409);
    if (prior) return { decision: decideSupplier(current.registry, offerId), offerId, shop };
    const now = new Date().toISOString();
    const registry = { ...current.registry, links: [...current.registry.links,
      { offerId, shop, name, confirmedAt: now, source: "detail-seller-card" as const }] };
    try {
      const saved = await writeSupplierRegistry(current, registry, actor, now);
      if (saved.registry.links.find((link) => link.offerId === offerId)?.shop !== shop) {
        throw new SupplierPolicyError("판매 상점 저장 결과가 입력한 상품과 다릅니다.", 503);
      }
      return { decision: decideSupplier(saved.registry, offerId), offerId, shop };
    } catch (error) {
      if (!(error instanceof SupplierPolicyError) || error.status !== 409 || attempt >= 2) throw error;
    }
  }
}
